'use strict';
// مشغّل مجموعة الاختبارات الكبيرة. كل ملف بيسجّل اختباراته، والمشغّل بينفذها
// بالترتيب وبعدين بيطبع الأرقام الحقيقية: نجح / فشل / اتخطى.
//
// الاستخدام:
//   node tests/suite/run.js            كل المجموعة
//   node tests/suite/run.js intent     مجموعة واحدة بس (بالاسم)
const path = require('path');
const harness = require('./harness');

// كل ملف .test.js في المجلد بيتحمّل لوحده وبالترتيب — ملف جديد بيتضاف لوحده
// من غير ما حد يعدّل المشغّل.
function modules() {
  return require('fs').readdirSync(__dirname)
    .filter((f) => f.endsWith('.test.js'))
    .sort()
    .map((f) => f.replace(/\.test\.js$/, ''));
}

function load(only) {
  const loaded = [];
  for (const name of modules()) {
    if (only && !name.includes(only)) continue;
    try {
      require(path.join(__dirname, name + '.test.js'));
      loaded.push(name);
    } catch (err) {
      console.error(`FAIL  تحميل ${name}: ${err.message}`);
      process.exitCode = 1;
    }
  }
  return loaded;
}

async function main() {
  const only = process.argv[2] ? String(process.argv[2]).toLowerCase() : null;
  const loaded = load(only);
  console.log(`=== مجموعة الاختبارات الكبيرة — ${loaded.length} ملف ===\n`);
  const started = Date.now();
  const out = await harness.runQueue();
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  const fails = out.results.filter((r) => r.status === 'FAIL');
  const defects = fails.filter((r) => r.defect);
  console.log('\n=== النتيجة ===');
  console.log(`إجمالي: ${out.total} — نجح: ${out.pass} — فشل: ${out.fail} — اتخطى: ${out.skip} — الوقت: ${seconds}ث`);
  if (fails.length) {
    console.log('\nالفشل:');
    for (const f of fails) console.log(`- ${f.name}${f.defect ? ` [عيب: ${f.defect}]` : ''}\n    ${String(f.note).slice(0, 300)}`);
  }
  if (defects.length) {
    console.log(`\nعيب في الكود ظهر منه ${defects.length} اختبار فاشل (الاختبار نفسه سليم):`);
    const seen = new Set();
    for (const d of defects) {
      if (seen.has(d.defect)) continue;
      seen.add(d.defect);
      console.log(`- ${d.defect}`);
    }
  }
  if (out.fail > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('المشغّل وقع:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
