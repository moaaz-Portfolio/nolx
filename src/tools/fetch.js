'use strict';
// قراءة صفحة. الترتيب: DeepSeek Fetch API (Markdown نضيف) → fetch عادي + تحويل HTML لنص.
// لو الصفحة محجوبة، بترجع للموديل إنها محجوبة وتقترح المتصفح أو ask_user.
const { htmlToText, truncate } = require('../utils/text');
const { isPdfBuffer, pdfToText } = require('../utils/pdf');
const hosts = require('../security/hosts');
const preview = require('../sites/preview');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveSafe, ensureDir } = require('../security/sandbox');

const BLOCK_PATTERNS = [
  /just a moment/i, /attention required/i, /verify you are human/i, /unusual traffic/i,
  /are you a robot/i, /access denied/i, /enable javascript and cookies/i, /cf-challenge/i,
  /checking your browser/i, /ddos protection/i
];

function looksBlocked(status, html) {
  if (status === 429) return true;
  if (status === 403) {
    const head = String(html || '').slice(0, 6000);
    return /cloudflare|akamai|perimeterx|datadome|incapsula|cf-challenge|sucuri/i.test(head) ||
      BLOCK_PATTERNS.some((re) => re.test(head));
  }
  const head = String(html || '').slice(0, 6000);
  return BLOCK_PATTERNS.some((re) => re.test(head));
}

async function fetchDeepSeek({ url, ctx }) {
  const key = ctx.config.search.deepseekKey || (String(ctx.config.model.baseUrl).includes('deepseek') ? ctx.config.model.apiKey : '');
  if (!key) throw new Error('مفيش مفتاح DeepSeek');
  const base = String(ctx.config.search.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const res = await fetch(`${base}/v1/tools/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ url }),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Fetch API: HTTP ${res.status} ${text.slice(0, 150)}`);
    const json = JSON.parse(text);
    if (!json || typeof json.content !== 'string') throw new Error('Fetch API: رد غير متوقع');
    if (ctx.cost) ctx.cost.record({ taskId: ctx.task.id, kind: 'fetch', model: 'deepseek-fetch' });
    return { title: json.title || '', text: json.content, via: 'deepseek-fetch' };
  } finally {
    clearTimeout(timer);
  }
}


// قراءة جسم الرد بسقف، بنفس التلاتة: content-length، عدّاد على المتدفق،
// وفحص أخير بعد التجميع. read_url (بلا save) كان بيقرا الجسم كله في الرام
// من غير سقف — وأداة متاحة لعضو في جروب بخطورة ٠، فرابط لملف ضخم بيقتل
// العملية.
const MAX_READ_BYTES = 10 * 1024 * 1024;

async function readCapped(res, maxBytes, tooBig) {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooBig(declared);
  let buf;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value && value.length ? value.length : 0;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) {}
        throw tooBig(total);
      }
      chunks.push(Buffer.from(value));
    }
    buf = Buffer.concat(chunks, total);
  } else {
    buf = Buffer.from(await res.arrayBuffer());
  }
  if (buf.length > maxBytes) throw tooBig(buf.length);
  return buf;
}

async function fetchPlain({ url, allowedHosts = [], maxBytes = null }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ar,en;q=0.8'
      }
    });
    // أي تحويل بيتفحص بنفس القاعدة: مفيش redirect بيودينا على localhost
    // أو على عنوان داخلي
    if (res.url && res.url !== url) {
      const hop = hosts.checkDestination(res.url, { allowedHosts });
      if (!hop.ok) {
        const err = new Error(`التحويل اترفض: ${hop.reason}`);
        err.blocked = true;
        throw err;
      }
    }
    const readCap = Number(maxBytes) || MAX_READ_BYTES;
    const buf = await readCapped(res, readCap, (size) => {
      const err = new Error(`الصفحة أكبر من سقف القراءة: ${size} بايت (الحد ${readCap})`);
      err.tooBig = true;
      return err;
    });
    const type = res.headers.get('content-type') || '';
    // ملف PDF: مش HTML ومش نص. من غير المسار ده الموديل بياخد بايتات الملف
    // زي ما هي ومش يقدر يقرا حاجة.
    if (isPdfBuffer(buf, type)) {
      const text = pdfToText(buf);
      if (text.length < 20) {
        const err = new Error('الملف PDF بس مفيش نص مستخرج منه — يمكن صور ممسوحة (سكانر)');
        err.pdfNoText = true;
        throw err;
      }
      return { title: '', text, via: 'pdf-text', pdf: true };
    }
    const body = buf.toString('utf8');
    if (looksBlocked(res.status, body)) {
      const err = new Error(`الصفحة رجّعت ${res.status} وشكلها حماية أو حجب`);
      err.blocked = true;
      throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const titleMatch = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(body);
    const title = titleMatch ? htmlToText(titleMatch[1]) : '';
    const text = /json|text\/plain/i.test(type) ? body : htmlToText(body);
    return { title, text, via: 'plain-fetch' };
  } finally {
    clearTimeout(timer);
  }
}

// مقاطع حوالين كلمة أو رقم بندور عليه. الملفات الكبيرة (PDF مثلاً) مش هتتبعت
// كلها للموديل، فبدل ما يشوف أول ٤٠٠٠ حرف بس، بنجيب اللي هو بيدور عليه.
function excerpts(text, find, { radius = 260, max = 5 } = {}) {
  const terms = (Array.isArray(find) ? find : String(find || '').split(/[،,|]/))
    .map((t) => String(t).trim()).filter((t) => t.length >= 2);
  const out = [];
  const hay = String(text || '');
  const lower = hay.toLowerCase();
  for (const term of terms) {
    const needle = term.toLowerCase();
    let from = 0;
    let hits = 0;
    while (hits < max) {
      const at = lower.indexOf(needle, from);
      if (at === -1) break;
      const start = Math.max(0, at - radius);
      const end = Math.min(hay.length, at + needle.length + radius);
      out.push(`…${hay.slice(start, end).replace(/\s+/g, ' ').trim()}…`);
      hits++;
      from = at + needle.length;
    }
  }
  return out;
}


// تنزيل ملف حقيقي من الشبكة: البايتات اللي وصلت هي اللي بتتكتب، وبعدها بتتبعت.
// قبل كده الموديل كان بيقول "بعتلك الملف" على محتوى من عنده — الملف كان بيتكتب
// من كلامه هو، مش من الشبكة. المسار ده هو اللي بيخلي الملف ملف.
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

function safeNameFor(url, filename) {
  const asked = String(filename == null ? '' : filename).trim();
  const base = asked || (() => {
    try {
      const p = decodeURIComponent(new URL(url).pathname);
      return path.basename(p) || 'download.bin';
    } catch (_) { return 'download.bin'; }
  })();
  return base.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'download.bin';
}

async function saveFromNetwork({ url, filename, allowedHosts = [], outputDir, maxBytes = MAX_DOWNLOAD_BYTES }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      // مفيش User-Agent بيقلّد متصفح: W3C نفسها بترد 403 على UA شبه كروم
      // وبترد 200 على طلب من غير UA. الطلب العادي هو اللي بينزّل الملف.
      headers: { Accept: '*/*' }
    });
    if (res.url && res.url !== url) {
      const hop = hosts.checkDestination(res.url, { allowedHosts });
      if (!hop.ok) {
        const err = new Error(`التحويل اترفض: ${hop.reason}`);
        err.blocked = true;
        throw err;
      }
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const tooBig = (size) => {
      const err = new Error(`الملف أكبر من السقف: ${size} بايت (الحد ${maxBytes})`);
      err.tooBig = true;
      return err;
    };
    // السقف على طول، قبل ما البايتات تتحمّل في الذاكرة: content-length لو
    // السيرفر باعته، وبعده عدّاد على القراءة المتدفقة (سيرفرات كتير مابتـبعتش
    // الطول)، وآخر سطر بعد التجميع. الفحص بعد التجميع لوحده بيحمّل ملف بحجم
    // جيجا في الرام قبل ما يرفضه — يعني العملية بتموت بدل ما ترفض.
    const buf = await readCapped(res, maxBytes, tooBig);
    if (!buf.length) {
      const err = new Error('الرد فاضي — مفيش بايتات تنزل');
      err.empty = true;
      throw err;
    }
    const target = resolveSafe(outputDir, safeNameFor(url, filename));
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, buf);
    const digest = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    return { path: target, bytes: buf.length, type: type || 'غير معروف', sha: digest, buf };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  name: 'read_url',
  // قراءة صفحة بس: قراءة من غير حساب ولا ملف — عشان كده متاحة لعضو في الجروب كمان.
  audience: 'guest',
  description: 'قراءة صفحة ويب ثابتة وإرجاع نصها من غير متصفح: أسرع من browser_open للأخبار والمقالات. لو الصفحة محتاجة جافاسكريبت أو رجّعت محجوبة، استخدم browser_open.',
  risk: 0,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'رابط الصفحة (http أو https)', minLength: 8, maxLength: 2000 },
      max_chars: { type: 'integer', description: 'أقصى عدد حروف. الحد الفعلي بيحدده إعداد TOOL_RESULT_MAX_CHARS (افتراضي 4000) — أي رقم أكبر بيتقص لنفس السقف، والنتيجة بتقولك الحجم الكامل', minimum: 500, maximum: 20000 },
      find: { type: 'string', maxLength: 300, description: 'كلمة أو رقم أو أكتر (بينهم فاصلة) بتدور عليهم جوه الصفحة أو الملف، وبترجع مقاطع حواليهم. استخدمها في PDF أو صفحة طويلة بدل ما تقرا أولها بس.' },
      save: { type: 'boolean', description: 'نزّل الملف نفسه (بايتاته زي ما هي) وابعته لصاحبك كمستند. استخدمها لما المطلوب ملف (PDF، صورة، zip، صوت) مش نص يتقرا.' },
      filename: { type: 'string', maxLength: 120, description: 'اسم الملف اللي هيتحفظ بيه. لو مفيش، بناخده من الرابط.' }
    },
    required: ['url']
  },
  async handler(args, ctx) {
    let url;
    try {
      url = new URL(args.url);
    } catch (_) {
      return `الرابط مش صالح: ${args.url}`;
    }
    if (!/^https?:$/.test(url.protocol)) return 'الروابط المدعومة http و https بس.';
    // معاينة مشروع فتحناها إحنا في العملية دي: الصفحة اللي الموديل بناها بنفسه.
    // المسموح هو بورت معاينة شغال، مش أي عنوان محلي — الباقي بيفضل مرفوض.
    const ownPreview = preview.isPreviewUrl(url.toString());
    if (!ownPreview) {
      // نفس بوابة browser_open: القايمة المسموحة + منع العناوين الداخلية
      const gate = hosts.checkDestination(url.toString(), {
        allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || []
      });
      if (!gate.ok) return `مش هفتح الرابط ده: ${gate.reason}`;
    }

    // تنزيل: الملف بيتكتب من بايتات الشبكة، ومش بيتبعت كلام. لو فشل، بنقول
    // السبب وبنرجع — مفيش ملف بديل من عند الموديل.
    if (args.save) {
      // التنزيل بيكتب ملف على الجهاز: ده مش قراءة، فمش لعضو في جروب. الأدوات
      // المسموحة للعضو (read_url وweb_search) مفتوحة بالقراءة بس، والكتابة
      // محتاجة إن اللي بيطلبها صاحب الحساب.
      if (ctx.role && ctx.role !== 'owner') return 'التنزيل مش متاح للعضو ده: بيحتاج صاحب الحساب.';
      try {
        const saved = await saveFromNetwork({
          url: url.toString(),
          filename: args.filename,
          allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || [],
          outputDir: ctx.config.storage.output,
          maxBytes: Number((ctx.config.limits && ctx.config.limits.maxDownloadBytes) || MAX_DOWNLOAD_BYTES)
        });
        return {
          text: `نزّلت الملف: ${path.basename(saved.path)} — ${saved.bytes} بايت، النوع ${saved.type}، بصمة ${saved.sha}. الملف في ${saved.path} وبعته لصاحبك.`,
          documents: [saved.path]
        };
      } catch (err) {
        return `مقدرتش أنزّل الملف: ${err.message}. مفيش ملف اتبعت.`;
      }
    }

    // سقف واحد للاتنين: اللي الأداة بترجعه واللي الموديل بيشوفه. لو الحد
    // الأعلى في الإعدادات أصغر من اللي الموديل طلبه، بنقول له كده صريح.
    const modelCap = Math.max(500, Number((ctx.config && ctx.config.limits && ctx.config.limits.toolResultChars) || 4000));
    const asked = Number(args.max_chars) || modelCap;
    const maxChars = Math.min(asked, modelCap);
    const attempts = [];

    try {
      const r = await fetchDeepSeek({ url: url.toString(), ctx });
      return `المصدر: ${url.toString()}\nالعنوان: ${r.title}\nالطريقة: ${r.via}\n\n${truncate(r.text, maxChars)}`;
    } catch (err) {
      attempts.push(`Fetch API: ${err.message}`);
    }

    try {
      const r = await fetchPlain({
        url: url.toString(),
        allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || [],
        maxBytes: Number((ctx.config.limits && ctx.config.limits.maxReadBytes) || MAX_READ_BYTES)
      });
      const clean = r.text.trim();
      if (clean.length < 60) {
        attempts.push(`fetch عادي: المحتوى قصير جداً (${clean.length} حرف) — الصفحة يمكن بتتحمل بجافاسكريبت`);
      } else {
        const note = clean.length < 400 ? '\n(ملاحظة: الصفحة قصيرة، يمكن جزء من المحتوى بيتحمّل بجافاسكريبت)' : '';
        const pdfNote = r.pdf ? '\n(ده ملف PDF — النص ده مستخرج من الملف نفسه، مش من صفحة HTML)' : '';
        // القص لازم يقول الحجم الكامل وإزاي يشوف الباقي، مش يسيب الموديل
        // فاكر إن ده كل اللي في الصفحة.
        const shown = clean.length > maxChars
          ? `${clean.slice(0, maxChars)}\n\n[… المحتوى الكامل ${clean.length} حرف، وده أول ${maxChars}. لو محتاج جزء معين استخدم find، أو طلب أضيق.]`
          : clean;
        const found = args.find ? excerpts(clean, args.find) : [];
        if (args.find) {
          const head = found.length
            ? `المقاطع اللي فيها "${args.find}" (${found.length}):\n\n${found.join('\n\n')}`
            : `مفيش حاجة فيها "${args.find}" في المحتوى اللي اتقرا (${clean.length} حرف). جرّب كلمة تانية أو افتح الصفحة بالمتصفح.`;
          return `المصدر: ${url.toString()}\nالعنوان: ${r.title}\nالطريقة: ${r.via}${pdfNote}\n\n${head}`;
        }
        return `المصدر: ${url.toString()}\nالعنوان: ${r.title}\nالطريقة: ${r.via}${pdfNote}${note}\n\n${shown}`;
      }
    } catch (err) {
      attempts.push(`fetch عادي: ${err.message}`);
      // صفحة/ملف فوق سقف القراءة: بنقوله صريح بدل ما نجرّب طريقة تانية على
      // نفس الملف الضخم.
      if (err.tooBig) {
        return `مش هقرا الملف ده كنص: ${err.message}. لو محتاجه كملف استخدم read_url مع save، أو حدّد حاجة أضيق.`;
      }
      if (err.pdfNoText) {
        return `الملف PDF بس مفيش نص جواه (يمكن صور ممسوحة). مش هقدر أقراه كنص — محتاج نسخة فيها نص أو صورة أوضح. (${url.toString()})`;
      }
      if (err.blocked) {
        return `الصفحة محجوبة (${url.toString()}). ${attempts.join(' | ')}\n\nممنوع تحاول تكسر الحماية. استخدم browser_open لو محتاج تشوفها بمتصفح حقيقي، ولو المتصفح برضه اتحجب استخدم ask_user وقولّي إن الموقع رافض الدخول الآلي.`;
      }
    }

    return `مقدرتش أقرا الصفحة: ${url.toString()}\n${attempts.join('\n')}\nجرّب browser_open، أو ask_user.`;
  }
};
