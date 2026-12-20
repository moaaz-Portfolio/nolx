'use strict';
// تشغيل حالة واحدة في عملية لوحدها.
//
// كل حالة في عملية مستقلة بالقصد: متغيرات البيئة (تصريح المهمة، حد الأدوات،
// مدة الموافقة) بتتقرا مرة واحدة عند الإقلاع، وأي حالة بتلوّث اللي بعدها
// بتبقى نتيجة غلط مش نتيجة.
const fs = require('fs');
const path = require('path');
const { boot, wrapModel } = require('./harness');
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
    h = await boot({ modelScript: [wrapModel(c.model)], env: c.env || {}, files });
    out = await c.run(h);
  } catch (err) {
    out = { pass: false, why: 'الحالة وقعت: ' + String((err && err.message) || err), detail: { stack: String((err && err.stack) || '').split('\n').slice(0, 6) } };
  }

  const payload = {
    id: c.id,
    category: c.category,
    title: c.title,
    pass: Boolean(out && out.pass),
    why: (out && out.why) || '',
    detail: (out && out.detail) || {},
    ms: Date.now() - started
  };
  console.log(JSON.stringify(payload));
  try { if (h) await h.close(); } catch (_) {}
  process.exit(0);
}

main().catch((err) => {
  console.log(JSON.stringify({ id: '?', pass: false, why: 'المشغّل وقع: ' + String((err && err.message) || err) }));
  process.exit(1);
});
