'use strict';
// قدرات كانت ناقصة فعلاً. كل أداة هنا بتشتغل لو المحرك موجود، ولو مش موجود
// بترجع فشل بيسمّي القدرة الناقصة بالظبط (CAPABILITY_MISSING) — مش بتدّعي
// نتيجة ولا بتخمّن. والفشل ده هو اللي بيفتح فجوة في سجل الفجوات.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const exec = require('../lib/exec');
const paths = require('../lib/paths');
const hosts = require('../../../security/hosts');

function missing(capability, detail) {
  return Object.assign(new Error(`CAPABILITY_MISSING: القدرة الناقصة "${capability}". ${detail}`), { code: 'CAPABILITY_MISSING', capability });
}

async function has(bin) {
  try {
    const res = await exec.run(bin, ['--version'], { timeoutMs: 8000 });
    return res.code === 0 || res.code === 1;
  } catch (_) {
    return false;
  }
}

// PDF بسيط جداً بيتولد في الاختبارات: صفحة واحدة فيها سطر نص واحد.
function tinyPdf(text = 'hello') {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function pdfText(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true }).promise;
  const chunks = [];
  const pages = Math.min(doc.numPages, 40);
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    chunks.push(content.items.map((it) => it.str || '').join(' ').replace(/\s+/g, ' ').trim());
  }
  try { if (typeof doc.destroy === 'function') await doc.destroy(); } catch (_) { /* خلاص */ }
  return { text: chunks.filter(Boolean).join('\n\n'), pages: doc.numPages, readPages: pages };
}

function csvRows(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (line) => {
    const out = [];
    let cur = '';
    let quote = false;
    for (const ch of line) {
      if (ch === '"') { quote = !quote; continue; }
      if ((ch === ',' || ch === ';') && !quote) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map((c) => c.trim());
  };
  const head = split(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(1).map((line) => {
    const cells = split(line);
    const row = {};
    head.forEach((h, i) => { row[h] = cells[i] === undefined ? '' : cells[i]; });
    return row;
  });
}

function pick(row, names) {
  for (const name of names) {
    for (const key of Object.keys(row)) if (key.includes(name)) return row[key];
  }
  return '';
}

function amount(value) {
  const n = Number(String(value).replace(/[^0-9.,-]/g, '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function day(value) {
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

module.exports = [
  {
    name: 'dev_pdf_text',
    group: 'capability',
    risk: 0,
    description: 'نص PDF اللي فيه طبقة نص حقيقية (مستند متولّد من برنامج). بيرجع النص وعدد الصفحات. لو الـPDF صورة ممسوحة، استخدم dev_scan_read.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        max_chars: { type: 'integer', minimum: 200, maximum: 20000 }
      },
      required: ['path']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      if (!fs.existsSync(file.abs)) throw Object.assign(new Error(`مفيش ملف: ${file.rel}`), { code: 'NO_FILE' });
      if (path.extname(file.rel).toLowerCase() !== '.pdf') throw Object.assign(new Error(`${file.rel} مش PDF`), { code: 'BAD_TYPE' });
      const out = await pdfText(file.abs);
      if (!out.text.trim()) return `${file.rel}: ${out.pages} صفحة ومفيش طبقة نص — مستند ممسوح. استخدم dev_scan_read.`;
      return `${file.rel} — ${out.readPages}/${out.pages} صفحة، ${out.text.length} حرف\n\n${out.text.slice(0, args.max_chars || 6000)}`;
    }
  },
  {
    name: 'dev_scan_read',
    group: 'capability',
    risk: 0,
    description: 'قراءة مستند ممسوح (PDF صورة): بيجرّب طبقة النص، وبعدين محرك OCR (tesseract + pdftoppm). لو المحرك مش متثبت، بيرجع CAPABILITY_MISSING باسم ocr وطريقة تثبيته — مش بيخترع نص.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        max_chars: { type: 'integer', minimum: 200, maximum: 20000 },
        lang: { type: 'string', maxLength: 20, description: 'لغة tesseract، الافتراضي eng+ara لو متاحة' }
      },
      required: ['path']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      if (!fs.existsSync(file.abs)) throw Object.assign(new Error(`مفيش ملف: ${file.rel}`), { code: 'NO_FILE' });
      const ext = path.extname(file.rel).toLowerCase();
      let text = '';
      if (ext === '.pdf') {
        try { text = (await pdfText(file.abs)).text; } catch (_) { text = ''; }
      } else if (['.png', '.jpg', '.jpeg', '.tif', '.tiff'].includes(ext)) {
        text = '';
      } else {
        throw Object.assign(new Error(`${file.rel}: نوع مش مدعوم للمسح (pdf/png/jpg/tif)`), { code: 'BAD_TYPE' });
      }
      if (text.trim().length > 40) return `النص موجود في طبقة النص (مش محتاج OCR):\n\n${text.slice(0, args.max_chars || 6000)}`;

      const hasTess = await has('tesseract');
      if (!hasTess) {
        throw missing('ocr', 'محرك OCR (tesseract) مش متثبت على الجهاز. التثبيت: apt-get install -y tesseract-ocr poppler-utils، وبعدها الأداة دي بتشتغل لوحدها. سجّل الفجوة بـdev_gap_open capability=ocr.');
      }
      let image = file.abs;
      let temp = null;
      if (ext === '.pdf') {
        const dir = path.join(paths.ROOT, 'output', 'dev-ocr');
        fs.mkdirSync(dir, { recursive: true });
        const base = path.join(dir, `page-${Date.now()}`);
        const res = await exec.run('pdftoppm', ['-r', '200', '-png', '-f', '1', '-l', '1', file.rel, path.relative(paths.ROOT, base)], { timeoutMs: 120000 });
        if (res.code !== 0) throw missing('ocr_render', `مقدرتش أحوّل الـPDF لصورة: ${(res.stderr || res.stdout).slice(0, 300)}`);
        const produced = fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(base))).sort()[0];
        if (!produced) throw missing('ocr_render', 'pdftoppm مطلّعش صورة');
        image = path.join(dir, produced);
        temp = image;
      }
      try {
        const lang = args.lang || 'eng';
        const res = await exec.run('tesseract', [path.relative(paths.ROOT, image), 'stdout', '-l', lang], { timeoutMs: 180000, maxOutput: 40000 });
        const out = (res.stdout || '').trim();
        if (!out) return `tesseract اشتغل ومفيش نص مقروء في ${file.rel} (${res.code}). الصورة ممكن تكون فاضية أو الجودة واطية.`;
        return `نص من OCR (${lang}):\n\n${out.slice(0, args.max_chars || 6000)}`;
      } finally {
        if (temp) { try { fs.unlinkSync(temp); } catch (_) { /* خلاص */ } }
      }
    }
  },
  {
    name: 'dev_form_fill_plan',
    group: 'capability',
    risk: 0,
    description: 'تخطيط تعبئة نموذج (حكومي أو غيره): بياخد حقول النموذج وبيانات صاحبك، ويرجع قيمة كل حقل جاهزة للكتابة، وقايمة الحقول اللي محتاجة سؤال — بدل ما يخمّن.',
    parameters: {
      type: 'object',
      properties: {
        fields: { type: 'array', maxItems: 60, items: { type: 'object' }, description: 'قايمة الحقول: {label, name?, type?, required?}' },
        profile: { type: 'object', description: 'البيانات المتاحة: {full_name, national_id, phone, email, address, birth_date, ...}' },
        mapping: { type: 'object', description: 'ربط يدوي: اسم الحقل → مفتاح في profile' }
      },
      required: ['fields', 'profile']
    },
    async handler(args) {
      const fields = Array.isArray(args.fields) ? args.fields : [];
      if (!fields.length) throw Object.assign(new Error('لازم قايمة الحقول'), { code: 'BAD_ARGS' });
      const profile = args.profile || {};
      const mapping = args.mapping || {};
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, '_');
      const values = [];
      const needHuman = [];
      for (const field of fields) {
        const label = String(field.label || field.name || '').trim();
        if (!label) continue;
        const key = mapping[label] || mapping[norm(label)];
        let value = key ? profile[key] : null;
        if (value == null) {
          const n = norm(label);
          const hit = Object.keys(profile).find((k) => n.includes(norm(k)) || norm(k).includes(n));
          if (hit) value = profile[hit];
        }
        if (value == null || value === '') {
          needHuman.push({ label, required: Boolean(field.required), type: field.type || 'text' });
          continue;
        }
        values.push({ label, value: String(value), type: field.type || 'text' });
      }
      const lines = [`${values.length} حقل جاهز، ${needHuman.length} محتاج سؤال:`];
      for (const v of values) lines.push(`  ✅ ${v.label} = ${v.value}${v.type === 'date' ? ' (تاريخ)' : ''}`);
      for (const h of needHuman) lines.push(`  ❓ ${h.label}${h.required ? ' (إلزامي)' : ''} — ${h.type}`);
      if (needHuman.length) lines.push('', 'اسأل صاحبك عن الحقول دي بـask_user قبل ما تكتب أي حاجة في النموذج، ومتخمّنش.');
      return lines.join('\n');
    }
  },
  {
    name: 'dev_price_compare',
    group: 'capability',
    risk: 1,
    description: 'مقارنة سعر منتج في أكتر من موقع: بيفتح كل رابط، بياخد السعر من JSON-LD أو meta، وبيرجع السعر والعملة لكل موقع. الموقع اللي بيمنع الأتمتة بيتقال صريح — مش بيتخمّن سعره.',
    parameters: {
      type: 'object',
      properties: {
        urls: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 500 } },
        timeout_ms: { type: 'integer', minimum: 2000, maximum: 30000 }
      },
      required: ['urls']
    },
    async handler(args, ctx) {
      const allowedHosts = (ctx.config && ctx.config.security && ctx.config.security.allowedHosts) || [];
      const rows = [];
      for (const url of args.urls) {
        const check = hosts.checkDestination(url, { allowedHosts });
        if (!check.ok) { rows.push(`${url}\n  ❌ ${check.reason}`); continue; }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Number(args.timeout_ms) || 15000);
        try {
          const res = await fetch(url, { signal: controller.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; nolx/1.0)', Accept: 'text/html,*/*' } });
          const html = (await res.text()).slice(0, 400000);
          if (/captcha|are you a robot|verify you are human|access denied|cloudflare/i.test(html.slice(0, 5000)) || res.status === 403 || res.status === 429) {
            rows.push(`${url}\n  🚧 الموقع بيمنع الأتمتة (${res.status}) — محتاج متصفح أو تدخل من صاحبك. مفيش سعر مخمّن.`);
            continue;
          }
          let price = null;
          let currency = null;
          let title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [, ''])[1].trim();
          const ld = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
          let m;
          while ((m = ld.exec(html)) && !price) {
            try {
              const json = JSON.parse(m[1].trim());
              const list = Array.isArray(json) ? json : [json];
              for (const item of list) {
                const offers = item && (item.offers || (item['@graph'] && item['@graph'][0] && item['@graph'][0].offers));
                const offer = Array.isArray(offers) ? offers[0] : offers;
                if (offer && (offer.price || offer.lowPrice)) {
                  price = String(offer.price || offer.lowPrice);
                  currency = offer.priceCurrency || null;
                  if (item.name) title = String(item.name).slice(0, 120);
                  break;
                }
              }
            } catch (_) { /* JSON-LD مكسور */ }
          }
          if (!price) {
            const meta = /<meta[^>]+(?:itemprop|property)=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([\d.,]+)["']/i.exec(html);
            if (meta) price = meta[1];
            const cur = /<meta[^>]+(?:itemprop|property)=["'](?:product:price:currency|og:price:currency)["'][^>]+content=["']([A-Z]{3})["']/i.exec(html);
            if (cur) currency = cur[1];
          }
          rows.push(price
            ? `${title || url}\n  💰 ${price} ${currency || ''} — ${url}`
            : `${url}\n  ⚠️ مفيش سعر مقروء في الصفحة (ولا JSON-LD ولا meta). محتاج متصفح.`);
        } catch (err) {
          rows.push(`${url}\n  ❌ ${err.name === 'AbortError' ? 'اتقطع بالمهلة' : err.message}`);
        } finally {
          clearTimeout(timer);
        }
      }
      return rows.join('\n\n');
    }
  },
  {
    name: 'dev_parcel_track',
    group: 'capability',
    risk: 0,
    description: 'تتبع شحنة: بيعرف الشركة من شكل الرقم، وبيبني رابط التتبع الرسمي، وبيجرّب يقرا الحالة من صفحة عامة. لو الصفحة محتاجة متصفح أو تسجيل دخول بيقول كده — مش بيخترع حالة.',
    parameters: {
      type: 'object',
      properties: {
        tracking_number: { type: 'string', minLength: 6, maxLength: 40 },
        carrier: { type: 'string', maxLength: 40, description: 'اسم الشركة لو معروف' }
      },
      required: ['tracking_number']
    },
    async handler(args) {
      const num = String(args.tracking_number).replace(/\s+/g, '').toUpperCase();
      const carriers = [
        { name: 'UPS', re: /^1Z[0-9A-Z]{16}$/, url: `https://www.ups.com/track?tracknum=${num}` },
        { name: 'FedEx', re: /^\d{12,15}$/, url: `https://www.fedex.com/fedextrack/?trknbr=${num}` },
        { name: 'USPS', re: /^(94|93|92|94)\d{18,20}$/, url: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${num}` },
        { name: 'DHL', re: /^\d{10}$|^[A-Z]{3}\d{7}$/, url: `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${num}` },
        { name: 'Aramex', re: /^\d{9,11}$/, url: `https://www.aramex.com/track/results?ShipmentNumber=${num}` },
        { name: 'Egypt Post', re: /^[A-Z]{2}\d{9}[A-Z]{2}$/, url: `https://www.egyptpost.org/en/track?trackingNumber=${num}` }
      ];
      const carrier = args.carrier
        ? carriers.find((c) => c.name.toLowerCase() === String(args.carrier).toLowerCase()) || { name: args.carrier, re: null, url: `https://www.google.com/search?q=${encodeURIComponent(num + ' tracking')}` }
        : carriers.find((c) => c.re && c.re.test(num));
      if (!carrier) {
        return `الرقم ${num} مش على شكل أي شركة معروفة. ابحث يدوي: https://www.google.com/search?q=${encodeURIComponent(num + ' tracking')}`;
      }
      const lines = [`الشركة: ${carrier.name}`, `الرقم: ${num}`, `رابط التتبع: ${carrier.url}`];
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const res = await fetch(carrier.url, { signal: controller.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; nolx/1.0)' } });
        const html = (await res.text()).slice(0, 200000);
        clearTimeout(timer);
        const blocked = /captcha|robot|sign in|log in|access denied/i.test(html.slice(0, 4000)) || res.status >= 400;
        const statusMatch = /(out for delivery|delivered|in transit|arrived|departed|customs|returned|تم التسليم|قيد النقل|خرج للتوصيل)/i.exec(html);
        if (blocked) lines.push('الحالة: الصفحة بتمنع القراءة المباشرة (كابتشا/تسجيل دخول) — محتاج متصفح أو صاحبك يفتحها.');
        else if (statusMatch) lines.push(`الحالة المقروءة: ${statusMatch[1]}`);
        else lines.push('الحالة: الصفحة مفتوحة بس مفيش حالة مقروءة فيها (غالبًا بتحمّل بالجافاسكريبت) — محتاج متصفح.');
      } catch (err) {
        lines.push(`الحالة: مقدرتش أقرا الصفحة (${err.name === 'AbortError' ? 'مهلة' : err.message}) — الرابط فوق.`);
      }
      lines.push('', 'أي حالة مش مقروءة من المصدر متتقالش كأنها معلومة.');
      return lines.join('\n');
    }
  },
  {
    name: 'dev_voice_meta',
    group: 'capability',
    risk: 0,
    description: 'الرسالة الصوتية: المدة والحجم والشكل. لو مفيش محرك تفريغ (asr) بيرجع CAPABILITY_MISSING باسم asr — مش بيدّعي إنه سمع حاجة.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        transcript: { type: 'string', maxLength: 20000, description: 'لو النص موجود من مكان تاني (تفريغ تيليجرام مثلًا) ابعته هنا وبيتلخص' }
      },
      required: ['path']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      if (!fs.existsSync(file.abs)) throw Object.assign(new Error(`مفيش ملف: ${file.rel}`), { code: 'NO_FILE' });
      const size = fs.statSync(file.abs).size;
      const head = Buffer.alloc(12);
      const fd = fs.openSync(file.abs, 'r');
      try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
      const kind = head.slice(0, 4).toString() === 'OggS' ? 'ogg'
        : head.slice(0, 3).toString() === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) ? 'mp3'
          : head.slice(0, 4).toString() === 'RIFF' ? 'wav'
            : head.slice(4, 8).toString() === 'ftyp' ? 'm4a' : 'unknown';
      let duration = null;
      try {
        const res = await exec.run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file.rel], { timeoutMs: 20000 });
        if (res.code === 0) duration = Number(String(res.stdout).trim()) || null;
      } catch (_) { duration = null; }
      const lines = [`${file.rel}: ${Math.round(size / 1024)} كيلو، شكل ${kind}${duration ? `، مدة ${Math.round(duration)} ثانية` : ' (مدة مش مقروءة — ffprobe مش موجود)'}`];
      if (args.transcript) {
        const sentences = String(args.transcript).replace(/\s+/g, ' ').split(/(?<=[.!?؟])\s+/).filter((s) => s.length > 30);
        const picks = sentences.slice(0, 8);
        lines.push('', 'ملخص من التفريغ المتاح:', ...picks.map((s) => `- ${s}`));
        return lines.join('\n');
      }
      throw missing('asr', `مفيش محرك تفريغ صوت (asr) على الجهاز، والملف ${kind} (${Math.round(size / 1024)} كيلو). التفريغ محتاج محرك (whisper أو API)، أو ابعت التفريغ في args.transcript. سجّل الفجوة بـdev_gap_open capability=asr.`);
    }
  },
  {
    name: 'dev_statement_reconcile',
    group: 'capability',
    risk: 0,
    description: 'مطابقة كشف حساب مع الإيصالات: بيقرا CSV الاتنين، بيطابق المبلغ والتاريخ (بسماحية)، وبيرجع المطابق والمش متطابق. مفيش تخمين: اللي مش لاقي له إيصال بيتقال.',
    parameters: {
      type: 'object',
      properties: {
        statement_csv: { type: 'string', minLength: 10, maxLength: 200000, description: 'كشف الحساب: date, description, amount' },
        receipts_csv: { type: 'string', minLength: 5, maxLength: 200000, description: 'الإيصالات: date, description, amount' },
        amount_tolerance: { type: 'number', minimum: 0, maximum: 100, description: 'فرق مسموح في المبلغ (الافتراضي 0.01)' },
        days_tolerance: { type: 'integer', minimum: 0, maximum: 30, description: 'فرق مسموح في التاريخ (الافتراضي 2 يوم)' }
      },
      required: ['statement_csv', 'receipts_csv']
    },
    async handler(args) {
      const rows = csvRows(args.statement_csv);
      const receipts = csvRows(args.receipts_csv);
      if (!rows.length) throw Object.assign(new Error('كشف الحساب فاضي أو مش CSV'), { code: 'BAD_ARGS' });
      const amtTol = args.amount_tolerance === undefined ? 0.01 : Number(args.amount_tolerance);
      const dayTol = (args.days_tolerance === undefined ? 2 : Number(args.days_tolerance)) * 86400000;
      const used = new Set();
      const matched = [];
      const unmatched = [];
      for (const row of rows) {
        const a = amount(pick(row, ['amount', 'value', 'debit', 'credit', 'مبلغ']));
        const d = day(pick(row, ['date', 'day', 'تاريخ']));
        const desc = pick(row, ['description', 'details', 'merchant', 'وصف']);
        let found = null;
        receipts.forEach((rec, idx) => {
          if (found || used.has(idx)) return;
          const ra = amount(pick(rec, ['amount', 'value', 'total', 'مبلغ']));
          const rd = day(pick(rec, ['date', 'day', 'تاريخ']));
          if (a === null || ra === null) return;
          if (Math.abs(Math.abs(a) - Math.abs(ra)) > amtTol) return;
          if (d !== null && rd !== null && Math.abs(d - rd) > dayTol) return;
          found = { idx, desc: pick(rec, ['description', 'details', 'merchant', 'وصف']) };
        });
        if (found) { used.add(found.idx); matched.push({ a, desc, rec: found.desc }); }
        else unmatched.push({ a, desc, d });
      }
      const extraReceipts = receipts.filter((_, i) => !used.has(i));
      const lines = [`${rows.length} حركة، ${receipts.length} إيصال — مطابق ${matched.length}، بدون إيصال ${unmatched.length}، إيصال زيادة ${extraReceipts.length}`];
      if (matched.length) lines.push('', 'مطابق:', ...matched.map((m) => `  ✅ ${m.a} — ${String(m.desc).slice(0, 60)} ↔ ${String(m.rec).slice(0, 60)}`));
      if (unmatched.length) lines.push('', 'بدون إيصال:', ...unmatched.map((u) => `  ❌ ${u.a} — ${String(u.desc).slice(0, 80)}`));
      if (extraReceipts.length) lines.push('', 'إيصالات مش في الكشف:', ...extraReceipts.map((r) => `  ⚠️ ${pick(r, ['amount', 'total', 'مبلغ'])} — ${String(pick(r, ['description', 'merchant'])).slice(0, 60)}`));
      return lines.join('\n');
    }
  },
  {
    name: 'dev_trip_plan',
    group: 'capability',
    risk: 0,
    description: 'خطة سفر بأوقات حقيقية: بياخد الرحلات/القطارات بمدة كل رحلة وسعرها، بيحسب الوصول والترانزيت والإجمالي، وبيعلّم أي رحلة سعرها أو ميعادها مش معروف (بدل ما يخترع رقم).',
    parameters: {
      type: 'object',
      properties: {
        start: { type: 'string', minLength: 10, maxLength: 40, description: 'وقت البداية ISO، مثل 2026-12-22T07:30' },
        legs: {
          type: 'array', minItems: 1, maxItems: 12,
          items: { type: 'object' },
          description: 'كل رحلة: {from, to, mode, depart?, duration_min, price?, currency?}'
        },
        min_transfer_min: { type: 'integer', minimum: 0, maximum: 240 }
      },
      required: ['start', 'legs']
    },
    async handler(args) {
      const start = Date.parse(String(args.start));
      if (!Number.isFinite(start)) throw Object.assign(new Error('وقت البداية مش مفهوم (استخدم ISO)'), { code: 'BAD_ARGS' });
      const minTransfer = args.min_transfer_min === undefined ? 30 : Number(args.min_transfer_min);
      let cursor = start;
      let total = 0;
      let unknownPrices = 0;
      const lines = [];
      for (const [i, leg] of (args.legs || []).entries()) {
        if (!leg || !leg.from || !leg.to) throw Object.assign(new Error(`الرحلة ${i + 1} ناقصة from/to`), { code: 'BAD_ARGS' });
        const duration = Number(leg.duration_min);
        if (!Number.isFinite(duration) || duration <= 0) throw Object.assign(new Error(`الرحلة ${i + 1} مفيش مدة صحيحة`), { code: 'BAD_ARGS' });
        const depart = leg.depart ? Date.parse(String(leg.depart)) : cursor;
        if (!Number.isFinite(depart)) throw Object.assign(new Error(`الرحلة ${i + 1}: ميعاد القيام مش مفهوم`), { code: 'BAD_ARGS' });
        const arrive = depart + duration * 60000;
        const gap = Math.round((depart - cursor) / 60000);
        if (i > 0) {
          if (gap < 0) lines.push(`  ⚠️ ترانزيت سالب (${gap} دقيقة) — الترتيب مستحيل`);
          else if (gap < minTransfer) lines.push(`  ⚠️ ترانزيت ${gap} دقيقة أقل من ${minTransfer} — خطر تفويت`);
          else lines.push(`  ⏱️ ترانزيت ${gap} دقيقة`);
        }
        const price = leg.price === undefined || leg.price === null ? null : Number(leg.price);
        if (price === null) unknownPrices++;
        else total += price;
        lines.push(`${i + 1}. ${leg.from} → ${leg.to} (${leg.mode || 'رحلة'})`);
        lines.push(`   قيام ${new Date(depart).toISOString().slice(0, 16).replace('T', ' ')} → وصول ${new Date(arrive).toISOString().slice(0, 16).replace('T', ' ')} (${duration} دقيقة)`);
        lines.push(`   السعر: ${price === null ? '⚠️ مش معروف — محتاج بحث/حجز' : `${price} ${leg.currency || ''}`}`);
        cursor = arrive;
      }
      const head = [
        `البداية: ${new Date(start).toISOString().slice(0, 16).replace('T', ' ')}`,
        `النهاية: ${new Date(cursor).toISOString().slice(0, 16).replace('T', ' ')} (${Math.round((cursor - start) / 3600000)} ساعة)`,
        `الإجمالي المعروف: ${total}${unknownPrices ? ` + ${unknownPrices} رحلة سعرها مش معروف` : ''}`,
        ''
      ];
      return head.concat(lines).join('\n');
    }
  }
];
