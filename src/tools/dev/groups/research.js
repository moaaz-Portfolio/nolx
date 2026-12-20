'use strict';
// مجموعة البحث: توثيق، بحث بمصادر، تلخيص صفحة، ترخيص مكتبة وآخر إصدار، وهل
// شكل الـAPI اتغيّر. كلها بتحترم قايمة النطاقات المسموحة في ALLOWED_HOSTS.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { htmlToText, truncate } = require('../../../utils/text');
const hosts = require('../../../security/hosts');
const paths = require('../lib/paths');
const webSearchTool = require('../../search');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 3000000;

async function fetchText(url, { timeoutMs = 25000, allowedHosts = [], json = false, accept = null } = {}) {
  const check = hosts.checkDestination(url, { allowedHosts });
  if (!check.ok) throw Object.assign(new Error(check.reason), { code: 'HOST_BLOCKED' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': UA, Accept: accept || (json ? 'application/json,*/*' : 'text/html,text/plain,*/*') }
    });
    const type = String(res.headers.get('content-type') || '');
    const raw = await res.text();
    if (raw.length > MAX_BYTES) throw Object.assign(new Error('الصفحة كبيرة أوي'), { code: 'TOO_BIG' });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} من ${check.host}`), { code: 'HTTP_ERROR' });
    return { status: res.status, url: res.url || url, type, body: raw, text: json || type.includes('json') ? raw : htmlToText(raw) };
  } finally {
    clearTimeout(timer);
  }
}

function headings(html) {
  const out = [];
  const re = /<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 40) {
    const text = htmlToText(m[2]).replace(/\s+/g, ' ').trim();
    if (text) out.push(`${'#'.repeat(Number(m[1]))} ${text}`);
  }
  return out;
}

function codeBlocks(html) {
  const out = [];
  const re = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 6) {
    const text = htmlToText(m[1]).trim();
    if (text) out.push(truncate(text, 400));
  }
  return out;
}

// تلخيص استخلاصي: جمل بترتيب أهميتها (تكرار الكلمات) من غير أي موديل.
function summarizeText(text, count = 6) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?؟])\s+/).filter((s) => s.length > 40);
  if (sentences.length <= count) return sentences;
  const freq = new Map();
  for (const word of clean.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []) {
    freq.set(word, (freq.get(word) || 0) + 1);
  }
  const scored = sentences.map((s, idx) => {
    const words = s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
    const score = words.reduce((sum, w) => sum + (freq.get(w) || 0), 0) / Math.max(6, words.length);
    return { idx, s, score: score + (idx < 3 ? 1.5 : 0) };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, count).sort((a, b) => a.idx - b.idx).map((x) => x.s.trim());
}

function slug(url) {
  return String(url).replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').slice(0, 80);
}

module.exports = [
  {
    name: 'dev_docs',
    group: 'research',
    risk: 0,
    description: 'قراءة صفحة توثيق: العنوان، العناوين الفرعية، وأول بلوكات كود. أسرع من قراءة الصفحة كلها لما تحتاج تعرف إزاي تستخدم مكتبة.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 500 },
        max_chars: { type: 'integer', minimum: 500, maximum: 12000 }
      },
      required: ['url']
    },
    async handler(args, ctx) {
      const page = await fetchText(args.url, { allowedHosts: (ctx.config && ctx.config.security && ctx.config.security.allowedHosts) || [] });
      const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page.body) || [, ''])[1];
      const hs = headings(page.body);
      const codes = codeBlocks(page.body);
      return [
        `# ${htmlToText(title).trim() || page.url}`,
        `(${page.url} — ${page.status})`,
        '',
        hs.length ? hs.join('\n') : '(مفيش عناوين)',
        '',
        codes.length ? `بلوكات كود (${codes.length}):\n${codes.map((c) => '```\n' + c + '\n```').join('\n')}` : '',
        '',
        'أول النص:',
        truncate(page.text, args.max_chars || 3000)
      ].filter(Boolean).join('\n');
    }
  },
  {
    name: 'dev_search',
    group: 'research',
    risk: 0,
    description: 'بحث في الويب بمصادر: بيرجع العنوان والرابط والمقتطف لكل نتيجة، عن طريق نفس مسار web_search (DeepSeek ثم DuckDuckGo).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 300 },
        count: { type: 'integer', minimum: 1, maximum: 10 }
      },
      required: ['query']
    },
    async handler(args, ctx) {
      const results = await webSearchTool.handler(
        { query: args.query, count: args.count || 5 },
        { config: ctx.config, cost: ctx.cost, task: ctx.task || { id: null }, logger: ctx.logger }
      );
      const text = typeof results === 'string' ? results : (results && results.text) || JSON.stringify(results);
      return text;
    }
  },
  {
    name: 'dev_page_summary',
    group: 'research',
    risk: 0,
    description: 'تلخيص صفحة: بيقراها ويرجع أهم الجمل بترتيبها في النص، مع الرابط. تلخيص استخلاصي من النص نفسه — مش تخمين.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 500 },
        sentences: { type: 'integer', minimum: 3, maximum: 15 }
      },
      required: ['url']
    },
    async handler(args, ctx) {
      const page = await fetchText(args.url, { allowedHosts: (ctx.config && ctx.config.security && ctx.config.security.allowedHosts) || [] });
      const points = summarizeText(page.text, args.sentences || 6);
      if (!points.length) return `الصفحة ${page.url} مفيهاش نص يتلخص (${page.status}، ${page.type}).`;
      return [`ملخص ${page.url}:`, ...points.map((p) => `- ${p}`)].join('\n');
    }
  },
  {
    name: 'dev_package_info',
    group: 'research',
    risk: 0,
    description: 'معلومات مكتبة npm: آخر إصدار، الترخيص، آخر نشر، وهل هي مهجورة. من سجل npm الرسمي مباشرة.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 1, maxLength: 120, description: 'اسم الحزمة، مثل playwright' } },
      required: ['name']
    },
    async handler(args, ctx) {
      const name = String(args.name).trim();
      if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) throw Object.assign(new Error(`اسم حزمة مش صالح: ${name}`), { code: 'BAD_PACKAGE' });
      const url = `https://registry.npmjs.org/${encodeURIComponent(name).replace('%40', '@')}`;
      const page = await fetchText(url, {
        json: true,
        // النسخة المختصرة من سجل npm: نفس الإصدار والترخيص بحجم صغير
        accept: 'application/vnd.npm.install-v1+json',
        allowedHosts: (ctx.config && ctx.config.security && ctx.config.security.allowedHosts) || []
      });
      let json;
      try { json = JSON.parse(page.body); } catch (_) { throw Object.assign(new Error('سجل npm رجّع رد مش JSON'), { code: 'BAD_RESPONSE' }); }
      if (json.error) return `الحزمة ${name} مش موجودة في npm (${json.error}).`;
      const latest = (json['dist-tags'] && json['dist-tags'].latest) || null;
      const version = latest && json.versions ? json.versions[latest] : null;
      const time = (json.time && latest) ? json.time[latest] : (json.modified || null);
      return [
        `${json.name || name}${latest ? ` — آخر إصدار ${latest}` : ''}`,
        `الترخيص: ${(version && version.license) || (json.license) || '(مش مذكور)'}`,
        `آخر نشر: ${time || '(مش معروف)'}`,
        `مهجورة: ${json.deprecated ? `أيوه — ${json.deprecated}` : 'لأ'}`,
        `المستودع: ${(json.repository && (json.repository.url || json.repository)) || '(مفيش)'}`,
        `الوصف: ${truncate(json.description || '(مفيش)', 300)}`,
        `(المصدر: ${url})`
      ].join('\n');
    }
  },
  {
    name: 'dev_api_shape',
    group: 'research',
    risk: 1,
    description: 'شكل الـAPI: بيفتح رد JSON أو ملف OpenAPI، بيطلع المسارات/المفاتيح العليا، وبيحفظ بصمة عشان المرة الجاية يقولك لو الشكل اتغيّر.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 500 },
        remember: { type: 'boolean', description: 'احفظ الشكل ده كمرجع للمقارنة بعدين (افتراضي أيوه)' }
      },
      required: ['url']
    },
    async handler(args, ctx) {
      const page = await fetchText(args.url, { json: true, allowedHosts: (ctx.config && ctx.config.security && ctx.config.security.allowedHosts) || [] });
      let json;
      try { json = JSON.parse(page.body); } catch (_) { throw Object.assign(new Error('الرد مش JSON — لو ده صفحة توثيق استخدم dev_docs'), { code: 'BAD_RESPONSE' }); }
      const shape = json.paths && typeof json.paths === 'object'
        ? { kind: 'openapi', paths: Object.keys(json.paths).sort() }
        : { kind: 'json', keys: Object.keys(json).sort() };
      const signature = crypto.createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 16);
      const dir = path.join(paths.ROOT, 'output', 'dev-api');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${slug(page.url)}.json`);
      const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      const changed = previous && previous.signature !== signature;
      if (args.remember !== false) fs.writeFileSync(file, JSON.stringify({ url: page.url, signature, shape, at: new Date().toISOString() }, null, 2));
      const list = shape.kind === 'openapi' ? shape.paths : shape.keys;
      return [
        `${page.url} — ${shape.kind} (بصمة ${signature})`,
        changed ? '⚠️ الشكل اتغيّر من آخر مرة.' : previous ? 'الشكل زي آخر مرة.' : 'أول مرة نشوف الشكل ده — اتحفظ كمرجع.',
        '',
        list.slice(0, 60).join('\n') || '(مفيش مفاتيح)',
        list.length > 60 ? `… و${list.length - 60} كمان` : ''
      ].filter(Boolean).join('\n');
    }
  }
];
