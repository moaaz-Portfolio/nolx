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

// تسجيل قرار الموديل الحقيقي مرة واحدة (tests/bench/record-decisions.js).
async function callRealModel(messages) {
  const base = String(process.env.MODEL_BASE_URL || '').replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MODEL_API_KEY}` },
    body: JSON.stringify({ model: process.env.MODEL_NAME, messages, temperature: 0 })
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`record: HTTP ${res.status} ${JSON.stringify(json).slice(0, 200)}`);
  return String((((json.choices || [])[0] || {}).message || {}).content || '');
}

async function recordDecision({ messages, key }) {
  const content = await callRealModel(messages);
  recorded.push({ key, content });
  return content;
}
const { byId } = require('./cases');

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
    h = await boot({ modelScript: [wrapModel(c.model, { caseId: c.id, record: RECORD ? recordDecision : null })], env: c.env || {}, files, caseId: c.id });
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
