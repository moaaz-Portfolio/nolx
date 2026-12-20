'use strict';
// قراءة صفحة. الترتيب: DeepSeek Fetch API (Markdown نضيف) → fetch عادي + تحويل HTML لنص.
// لو الصفحة محجوبة، بترجع للموديل إنها محجوبة وتقترح المتصفح أو ask_user.
const { htmlToText, truncate } = require('../utils/text');
const hosts = require('../security/hosts');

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

async function fetchPlain({ url, allowedHosts = [] }) {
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
    const body = await res.text();
    const type = res.headers.get('content-type') || '';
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

module.exports = {
  name: 'read_url',
  description: 'قراءة صفحة ويب وإرجاع محتواها كنص. بيحاول Fetch API الأول وبعدها fetch عادي. لو محجوبة، بيقولك.',
  risk: 0,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'رابط الصفحة (http أو https)', minLength: 8, maxLength: 2000 },
      max_chars: { type: 'integer', description: 'أقصى عدد حروف (افتراضي 6000)', minimum: 500, maximum: 20000 }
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
    // نفس بوابة browser_open: القايمة المسموحة + منع العناوين الداخلية
    const gate = hosts.checkDestination(url.toString(), {
      allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || []
    });
    if (!gate.ok) return `مش هفتح الرابط ده: ${gate.reason}`;

    const maxChars = args.max_chars || 6000;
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
        allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || []
      });
      const clean = r.text.trim();
      if (clean.length < 60) {
        attempts.push(`fetch عادي: المحتوى قصير جداً (${clean.length} حرف) — الصفحة يمكن بتتحمل بجافاسكريبت`);
      } else {
        const note = clean.length < 400 ? '\n(ملاحظة: الصفحة قصيرة، يمكن جزء من المحتوى بيتحمّل بجافاسكريبت)' : '';
        return `المصدر: ${url.toString()}\nالعنوان: ${r.title}\nالطريقة: ${r.via}${note}\n\n${truncate(clean, maxChars)}`;
      }
    } catch (err) {
      attempts.push(`fetch عادي: ${err.message}`);
      if (err.blocked) {
        return `الصفحة محجوبة (${url.toString()}). ${attempts.join(' | ')}\n\nممنوع تحاول تكسر الحماية. استخدم browser_open لو محتاج تشوفها بمتصفح حقيقي، ولو المتصفح برضه اتحجب استخدم ask_user وقولّي إن الموقع رافض الدخول الآلي.`;
      }
    }

    return `مقدرتش أقرا الصفحة: ${url.toString()}\n${attempts.join('\n')}\nجرّب browser_open، أو ask_user.`;
  }
};
