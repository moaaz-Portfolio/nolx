'use strict';
// مشغّل الكوربس العربي: بياخد كل رسالة في tests/fixtures/arabic-corpus.js
// وبيتحقق من القرار اللي **الأرضية** بتاخده عليها (fallbackIntent + retraction)،
// ومن صلة نتايج البحث.
//
// القرار في المنتج بياخده الموديل في نفس النداء اللي بيرد بيه (الأدوات متاحة
// دايماً، ولو كلام بيرد سطر). الأرضية بتشتغل بس لما مفيش موديل، أو في المسار
// اللي الوكيل مش بيتنادى فيه. الكوربس ده بيقيس الأرضية عشان تفضل معروفة ومقاسة،
// ومحدش يحسبها المنتج: نفس الرسايل دي هي مجموعة التقييم اللي تتشغّل على موديل
// حقيقي لما يبقى فيه مفتاح.
//
//   node tests/arabic.js            تقرير كامل
//   node tests/arabic.js --verbose  كل سطر بقراره
//
// اللي بيفشل بيطبع الإشارات اللي القرار اتبنى عليها، عشان التصليح يبقى في المكان
// الصح مش في الكوربس.
const path = require('path');
const corpus = require('./fixtures/arabic-corpus');
const arabic = require('../src/ai/arabic');
const guards = require('../src/ai/guards');
const registryLib = require('../src/tools');

const ROOT = path.resolve(__dirname, '..');

function loadTools() {
  const { tools } = registryLib.load(path.join(ROOT, 'src', 'tools'), null);
  return tools;
}

// قرار المعالج الحقيقي: casual = isCasual، وغير كده مهمة بأدوات.
function decide(text) {
  const info = arabic.fallbackIntent(text);
  const casual = guards.isCasual(text);
  return { info, casual, route: casual ? 'chat' : 'task', mistake: guards.isMistake(text) };
}

function checkItems(items, tools) {
  const rows = [];
  for (const item of items) {
    const got = decide(item.text);
    const problems = [];

    if (got.route !== item.route) {
      problems.push(`route=${got.route} (المتوقع ${item.route}) score=${got.info.score} [${got.info.signals.join(', ')}]`);
    }
    // نوع الشغل (action) في الكوربس هو المتوقع من الموديل. الأرضية بتحاول
    // تخمّنه، وده مش قرارها في المنتج، فبيتقاس ويتطبع ومش بيفشّل السطر.
    if (item.action && got.info.action !== item.action) got.actionNote = `${got.info.action}≠${item.action}`;
    // اللي لازم يتحقق: كل نوع شغل في الكوربس ليه أداة موجودة فعلاً في السجل.
    for (const name of arabic.ACTION_TOOLS[item.action] || []) {
      if (!tools.has(name)) problems.push(`الأداة "${name}" (لـ${item.action}) مش موجودة في src/tools`);
    }
    // السحب: لازم يتعرف عليه كرسالة بالغلط، واللي مش سحب لازم مايتعرفش.
    if (item.action === 'retract' && !got.mistake) problems.push('isMistake=false (المتوقع true)');
    if (item.action !== 'retract' && got.mistake) problems.push('isMistake=true (المتوقع false)');

    rows.push({ item, got, problems });
  }
  return rows;
}

function checkSearch() {
  const search = require('../src/tools/search');
  const rows = [];
  for (const group of corpus.search) {
    for (const r of group.relevant || []) {
      const ok = search.relevant([r], group.query);
      rows.push({
        group, result: r, expected: true, ok,
        problems: ok ? [] : [`"${r.title}" لازم تتحسب متعلقة لـ"${group.query}" (score=${search.scoreResult(r, group.query).toFixed(2)})`]
      });
    }
    for (const r of group.irrelevant || []) {
      const ok = !search.relevant([r], group.query);
      rows.push({
        group, result: r, expected: false, ok,
        problems: ok ? [] : [`"${r.title}" مش متعلقة بـ"${group.query}" ولازم تترفض (score=${search.scoreResult(r, group.query).toFixed(2)})`]
      });
    }
  }
  return rows;
}

function rate(rows) {
  const total = rows.length;
  const passed = rows.filter((r) => !r.problems.length).length;
  return { total, passed, failed: total - passed, rate: total ? passed / total : 1 };
}

function run() {
  const tools = loadTools();
  const rows = checkItems(corpus.items, tools);
  const searchRows = checkSearch();

  const byKind = {};
  for (const r of rows) {
    const k = r.item.kind || 'غير مصنف';
    byKind[k] = byKind[k] || { total: 0, passed: 0 };
    byKind[k].total++;
    if (!r.problems.length) byKind[k].passed++;
  }
  const defects = rows.filter((r) => r.item.defect);
  const defectSearch = searchRows.filter((r) => r.group.defect);

  return {
    corpus: rate(rows),
    search: rate(searchRows),
    defects: rate(defects),
    defectSearch: rate(defectSearch),
    byKind,
    failures: [...rows, ...searchRows].filter((r) => r.problems.length)
  };
}

function report(res, { verbose = false } = {}) {
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  if (verbose) {
    for (const r of res.rows || []) {
      const verdict = r.problems.length ? 'FAIL' : 'PASS';
      console.log(`${verdict}  ${r.item.text} → ${r.got.route}/${r.got.info.action} score=${r.got.info.score} [${r.got.info.signals.join(', ')}]`);
    }
  }
  console.log(`\n=== الكوربس العربي (الأرضية، مش المنتج) ===`);
  console.log(`رسايل: ${res.corpus.passed}/${res.corpus.total} صح (${pct(res.corpus.rate)})`);
  console.log(`صلة البحث: ${res.search.passed}/${res.search.total} صح (${pct(res.search.rate)})`);
  console.log(`اللي اتقاس إنه فاشل (${res.defects.total + res.defectSearch.total} حالة): ${res.defects.passed + res.defectSearch.passed}/${res.defects.total + res.defectSearch.total} (${pct((res.defects.passed + res.defectSearch.passed) / (res.defects.total + res.defectSearch.total))})`);
  console.log(`\nبالنوع:`);
  for (const [k, v] of Object.entries(res.byKind)) console.log(`  ${k}: ${v.passed}/${v.total}`);
  if (res.failures.length) {
    console.log(`\nفشل ${res.failures.length}:`);
    for (const f of res.failures) {
      const what = f.item ? `"${f.item.text}"` : `"${f.result.title}" ← "${f.group.query}"`;
      console.log(`  FAIL ${what}: ${f.problems.join(' | ')}`);
    }
  }
  return res.failures.length === 0;
}

if (require.main === module) {
  const res = run();
  const verbose = process.argv.includes('--verbose');
  if (verbose) {
    const tools = loadTools();
    for (const r of checkItems(corpus.items, tools)) {
      const verdict = r.problems.length ? 'FAIL' : 'PASS';
      console.log(`${verdict}  ${(r.got.route + '      ').slice(0, 6)} ${String(r.got.info.score).padStart(5)} ${(r.got.info.action + '      ').slice(0, 8)} ${r.item.text}`);
    }
    console.log('');
  }
  const ok = report(res);
  process.exit(ok ? 0 : 1);
}

module.exports = { run, report, decide, checkItems, checkSearch };
