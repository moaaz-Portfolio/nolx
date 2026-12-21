'use strict';
// تشغيل حالة واحدة في عملية لوحدها.
//
// كل حالة في عملية مستقلة بالقصد: متغيرات البيئة (تصريح المهمة، حد الأدوات،
// مدة الموافقة) بتتقرا مرة واحدة عند الإقلاع، وأي حالة بتلوّث اللي بعدها
// بتبقى نتيجة غلط مش نتيجة.
const fs = require('fs');
const path = require('path');
const { boot, wrapModel, botChain } = require('./harness');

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

// السلسلة: مفتاح صريح (BENCH_MODEL_CHAIN=1)، ومن غير المفتاح التسجيل بيمشي
// على موديل واحد زي ما هو. القايمة نفسها من bot.yml (MODEL_NAME +
// MODEL_FALLBACKS) مش مكتوبة هنا، عشان تفضل هي اللي البوت بيمشي عليها.
const RECORD_MODELS = (process.env.BENCH_MODEL_CHAIN === '1' ? botChain() : [])
  .filter(Boolean);
const MODELS_TO_TRY = RECORD_MODELS.length ? RECORD_MODELS : [RECORD_ENDPOINT.model];

// موديل وقع في التسجيل ده بيفضل واقع لباقي القرارات: إعادة المحاولة عليه في
// كل قرار بتضيّع وقت الجوب (٢٨ ثانية محاولات على حالة واحدة في أول dispatch).
const DOWN = new Set();

async function callRealModel(messages) {
  if (!RECORD_ENDPOINT.baseUrl || !RECORD_ENDPOINT.apiKey || !RECORD_ENDPOINT.model) {
    throw new Error('record: MODEL_BASE_URL و MODEL_API_KEY و MODEL_NAME لازم يكونوا موجودين قبل بدء العملية');
  }
  let lastError = null;
  for (const model of MODELS_TO_TRY) {
    if (DOWN.has(model)) continue;
    for (let attempt = 0; attempt <= RETRY_WAIT_MS.length; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, RETRY_WAIT_MS[attempt - 1]));
      const started = Date.now();
      let res;
      try {
        res = await fetch(`${RECORD_ENDPOINT.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RECORD_ENDPOINT.apiKey}` },
          body: JSON.stringify({ model, messages, temperature: 0 }),
          signal: AbortSignal.timeout(Number(process.env.BENCH_RECORD_TIMEOUT_MS || 60000))
        });
      } catch (err) {
        lastError = new Error(`record: ${model}: ${err && err.message}`);
        process.stderr.write(`  محاولة ${model} #${attempt + 1}: شبكة/مهلة (${Date.now() - started}ms) ${err && err.message}\n`);
        continue;
      }
      const text = await res.text();
      process.stderr.write(`  محاولة ${model} #${attempt + 1}: HTTP ${res.status} (${Date.now() - started}ms)\n`);
      let json = null;
      try { json = JSON.parse(text); } catch (_) { json = null; }
      if (!res.ok) {
        lastError = new Error(`record: ${model}: HTTP ${res.status} ${String(text).slice(0, 200)}`);
        // خطأ في الطلب نفسه مش في الموديل: السلسلة مش هتصلحه.
        if (!RETRY_STATUS.has(res.status)) throw lastError;
        continue;
      }
      process.stderr.write(`  ← رد ${String((json && json.model) || model)} على ${model}\n`);
      const choice = ((json && json.choices) || [])[0] || {};
      return {
        content: String((choice.message || {}).content || ''),
        model: String((json && json.model) || model)
      };
    }
    // الموديل ده خلّص محاولاته. لو فيه موديل بعده في السلسلة، بنجرب عليه.
    DOWN.add(model);
    if (MODELS_TO_TRY.indexOf(model) < MODELS_TO_TRY.length - 1) {
      process.stderr.write(`record: ${model} واقع (${lastError && lastError.message}) — بجرب اللي بعده في السلسلة\n`);
    }
  }
  // السلسلة كلها وقعت: التسجيل بيفشل بصوت عالي، مفيش رقم نص نص.
  throw lastError || new Error('record: كل موديلات السلسلة وقعت');
}

// كل قرار بيتسجل مع بصمة السؤال اللي اترد عليه، عشان التسجيل يبقى مربوط
// بالسؤال بالظبط مش بالحالة بالاسم بس.
async function recordDecision({ messages, key, request_sha }) {
  const { content, model } = await callRealModel(messages);
  recorded.push({ key, request_sha, content, model });
  return content;
}
const casesLib = require('./cases');
const corpusLib = require('./corpus');
// حالات المقياس الأصلية وحالات الكوربس في نفس المشغّل: الحالة الواحدة في
// عملية لوحدها زي ما هي، والمصدر بيتحدد من الاسم.
const byId = (id) => casesLib.byId(id) || corpusLib.byId(id);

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
      // قرار الرد في البوت بيستنى ٨ ثواني (REPLY_DECISION_TIMEOUT_MS). في
      // التسجيل النداء بيمشي على سلسلة موديلات ومحاولات، فـ٨ ثواني بتخلص
      // قبل ما الرد يوصل: القرار بيتحول للأرضية، والحالة تطلع «٠ قرار» من
      // غير ما حد يعرف السبب. التسجيل مش مسار البوت الحقيقي، فمهلته أطول.
      env: { ...(c.env || {}), ...(RECORD ? { REPLY_DECISION_TIMEOUT_MS: String(process.env.BENCH_RECORD_TIMEOUT_MS || 180000) } : {}) },
      files,
      caseId: c.id,
      recordDecision: RECORD ? recordDecision : null,
      // التسجيل لازم ياخد قرار الموديل، مش قرار الكوربس.
      caseDecision: RECORD ? null : (c.decision || null)
    });
    out = await c.run(h);
  } catch (err) {
    out = { pass: false, why: 'الحالة وقعت: ' + String((err && err.message) || err), detail: { stack: String((err && err.stack) || '').split('\n').slice(0, 6) } };
  }

  const unscored = h && h.model && h.model.state && h.model.state.benchUnscored ? String(h.model.state.benchUnscored) : null;
  const payload = {
    decision_source: h && h.model && h.model.state ? (h.model.state.decisionSource || null) : null,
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
