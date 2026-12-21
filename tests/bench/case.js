'use strict';
// تشغيل حالة واحدة في عملية لوحدها.
//
// كل حالة في عملية مستقلة بالقصد: متغيرات البيئة (تصريح المهمة، حد الأدوات،
// مدة الموافقة) بتتقرا مرة واحدة عند الإقلاع، وأي حالة بتلوّث اللي بعدها
// بتبقى نتيجة غلط مش نتيجة.
const fs = require('fs');
const path = require('path');
const { boot, wrapModel } = require('./harness');

const RECORD = process.env.BENCH_RECORD === '1';
const recorded = [];

// عنوان التسجيل بيتقرا مرة واحدة عند الإقلاع، قبل ما boot يكتب متغيرات
// البيئة بتاعة الموديل الوهمي. لو قريت process.env بعد الإقلاع، الطلب كان
// بيروح للموديل الوهمي بدل الموديل الحقيقي — وده كان بيسجّل قرارات وهمية
// من غير ما حد ياخد باله.
const RECORD_ENDPOINT = {
  baseUrl: String(process.env.MODEL_BASE_URL || '').replace(/\/+$/, ''),
  apiKey: process.env.MODEL_API_KEY,
  model: process.env.MODEL_NAME
};

// تسجيل قرار الموديل الحقيقي مرة واحدة (tests/bench/record-decisions.js).
//
// بيرجّع الموديل اللي رد فعلًا من رد الـAPI، مش اللي طلبناه: لو الـendpoint
// رد بموديل تاني، الرقم لازم يقول الموديل ده، مش الموديل اللي كنا فاكرينه.
//
// 429/5xx بيتعاد عليها (تلات محاولات، مسافة متزايدة). أول dispatch في
// ٢١ ديسمبر وقع على 503 من أول حالة، وإعادة التشغيل اليدوية كلّفت رن كامل.
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
// المسافات بين المحاولات، وبتتقرا من البيئة عشان التيست ما ينامش ٨ ثواني.
const RETRY_WAIT_MS = String(process.env.BENCH_RECORD_WAIT_MS || '2000,6000')
  .split(',')
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isFinite(n) && n >= 0);

async function callRealModel(messages) {
  if (!RECORD_ENDPOINT.baseUrl || !RECORD_ENDPOINT.apiKey || !RECORD_ENDPOINT.model) {
    throw new Error('record: MODEL_BASE_URL و MODEL_API_KEY و MODEL_NAME لازم يكونوا موجودين قبل بدء العملية');
  }
  let lastError = null;
  for (let attempt = 0; attempt <= RETRY_WAIT_MS.length; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, RETRY_WAIT_MS[attempt - 1]));
    let res;
    try {
      res = await fetch(`${RECORD_ENDPOINT.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RECORD_ENDPOINT.apiKey}` },
        body: JSON.stringify({ model: RECORD_ENDPOINT.model, messages, temperature: 0 }),
        signal: AbortSignal.timeout(Number(process.env.BENCH_RECORD_TIMEOUT_MS || 60000))
      });
    } catch (err) {
      lastError = new Error(`record: ${err && err.message}`);
      continue;
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = null; }
    if (!res.ok) {
      lastError = new Error(`record: HTTP ${res.status} ${String(text).slice(0, 200)}`);
      if (RETRY_STATUS.has(res.status)) continue;
      throw lastError;
    }
    const choice = ((json && json.choices) || [])[0] || {};
    return {
      content: String((choice.message || {}).content || ''),
      model: String((json && json.model) || RECORD_ENDPOINT.model)
    };
  }
  throw lastError || new Error('record: فشل من غير سبب');
}

// كل قرار بيتسجل مع بصمة السؤال اللي اترد عليه، عشان التسجيل يبقى مربوط
// بالسؤال بالظبط مش بالحالة بالاسم بس.
async function recordDecision({ messages, key, request_sha }) {
  const { content, model } = await callRealModel(messages);
  recorded.push({ key, request_sha, content, model });
  return content;
}
const { byId } = require('./cases');

// خطأ جوه سيرفر الموديل الوهمي (مثلاً التسجيل وقع والشبكة قطعت) مش بيعدي من
// c.run، فكان بيطلع process crash من غير سطر JSON، وrecord-decisions.js كان
// يقول «مفيش نتيجة (code 1)» من غير السبب. هنا السبب بيطلع في سطر واحد.
process.on('unhandledRejection', (err) => {
  console.log(JSON.stringify({
    id: process.env.BENCH_CASE || '?',
    pass: false,
    why: 'الحالة وقعت من غير رد: ' + String((err && err.message) || err),
    detail: { stack: String((err && err.stack) || '').split('\n').slice(0, 6) }
  }));
  process.exit(1);
});

const SHELF = path.join(__dirname, '..', 'fixtures', 'bench', 'shelf');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = val;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const c = byId(args.id);
  if (!c) {
    console.log(JSON.stringify({ id: args.id, pass: false, why: 'الحالة مش موجودة' }));
    process.exit(2);
  }

  const files = {};
  for (const name of c.files || []) {
    files[name] = fs.readFileSync(path.join(SHELF, name), 'utf8');
  }

  const started = Date.now();
  let out;
  let h = null;
  try {
    h = await boot({
      modelScript: [wrapModel(c.model)],
      env: c.env || {},
      files,
      caseId: c.id,
      recordDecision: RECORD ? recordDecision : null
    });
    out = await c.run(h);
  } catch (err) {
    out = { pass: false, why: 'الحالة وقعت: ' + String((err && err.message) || err), detail: { stack: String((err && err.stack) || '').split('\n').slice(0, 6) } };
  }

  const unscored = h && h.model && h.model.state && h.model.state.benchUnscored ? String(h.model.state.benchUnscored) : null;
  const payload = {
    id: c.id,
    category: c.category,
    title: c.title,
    unscored,
    stale: Boolean(h && h.model && h.model.state && h.model.state.benchStale),
    pass: Boolean(out && out.pass),
    why: (out && out.why) || '',
    detail: (out && out.detail) || {},
    ms: Date.now() - started,
    recorded
  };
  console.log(JSON.stringify(payload));
  try { if (h) await h.close(); } catch (_) {}
  process.exit(0);
}

main().catch((err) => {
  console.log(JSON.stringify({ id: '?', pass: false, why: 'المشغّل وقع: ' + String((err && err.message) || err) }));
  process.exit(1);
});
