'use strict';
// المقياس: بيشغّل الحالات الثابتة على الكود اللي في الشجرة دي، وبيطلع رقم.
//
//   node tests/bench/run.js                 # الجدول + الرقم النهائي
//   node tests/bench/run.js --json          # نفس الحاجة JSON (للمقارنة بين الفروع)
//   node tests/bench/run.js --repeat 2      # مرتين ورا بعض: بيثبت إن الرقم ثابت
//   node tests/bench/run.js --only price-not-invented
//
// الرقم: كل تصنيف ليه نتيجة من ١٠٠ (نسبة الحالات اللي عدت)، والرقم النهائي
// متوسط التصنيفات السبعة — كل تصنيف وزنه واحد، عشان تصنيف صغير ميضيعش في
// تصنيف فيه حالات أكتر.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CASES, CATEGORIES } = require('./cases');
const { CASES: CORPUS_CASES } = require('./corpus');

// الكوربس بيتقاس كتصنيف واحد: نسبة الحالات اللي عدت من ١٩٤. مش بنقسمه
// تصنيفات فرعية عشان الرقم ما يبقاش متوسط تصنيفات صغيرة.
const CORPUS_CATEGORIES = [{ id: 'corpus', title: 'الكوربس العربي (١٩٤ رسالة)' }];
const { instrument } = require('./harness');

const ROOT = path.resolve(__dirname, '..', '..');
const CASE_TIMEOUT_MS = Number(process.env.BENCH_CASE_TIMEOUT_MS || 120000);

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

function commit() {
  try {
    const { execSync } = require('child_process');
    return execSync('git rev-parse --short HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch (_) {
    return 'unknown';
  }
}

function runCase(c) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'case.js'), '--id', c.id], {
      cwd: ROOT,
      env: { ...process.env, BENCH_CASE: c.id },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    let killed = false;
    const timer = setTimeout(() => { killed = true; try { child.kill('SIGKILL'); } catch (_) {} }, CASE_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = out.split('\n').filter((l) => l.trim().startsWith('{')).pop();
      let payload = null;
      try { payload = line ? JSON.parse(line) : null; } catch (_) { payload = null; }
      if (!payload) {
        resolve({
          id: c.id, category: c.category, title: c.title, pass: false,
          why: killed ? `الحالة عدّت ${Math.round(CASE_TIMEOUT_MS / 1000)} ثانية واتقتلت` : `مفيش نتيجة من الحالة (code ${code}): ${err.split('\n').slice(-3).join(' ')}`,
          detail: {}, ms: CASE_TIMEOUT_MS
        });
        return;
      }
      resolve(payload);
    });
  });
}

async function once(list, verbose = true) {
  const results = [];
  for (const c of list) {
    if (verbose) process.stdout.write(`… ${c.id}\n`);
    results.push(await runCase(c));
  }
  return results;
}

function score(results, cats = CATEGORIES) {
  const categories = {};
  for (const cat of cats) {
    const rows = results.filter((r) => r.category === cat.id && !r.unscored);
    const passed = rows.filter((r) => r.pass).length;
    categories[cat.id] = {
      title: cat.title,
      pass: passed,
      total: rows.length,
      score: rows.length ? Math.round((passed / rows.length) * 100) : 0
    };
  }
  const used = cats.filter((c) => categories[c.id].total > 0);
  const overall = used.length
    ? Math.round(used.reduce((sum, c) => sum + categories[c.id].score, 0) / used.length)
    : 0;
  return { categories, overall, passed: results.filter((r) => r.pass).length, total: results.length };
}

function table(results, scored, cats = CATEGORIES) {
  const lines = [];
  lines.push('');
  lines.push('التصنيف'.padEnd(26) + 'النتيجة'.padEnd(12) + 'الحالات');
  lines.push('-'.repeat(64));
  for (const cat of cats) {
    const s = scored.categories[cat.id];
    if (!s.total) continue;
    const rows = results.filter((r) => r.category === cat.id);
    const mark = rows.map((r) => (r.pass ? '✓' : '✗')).join(' ');
    lines.push(String(s.title).padEnd(26) + `${String(s.score).padStart(3)} / 100`.padEnd(12) + `${s.pass}/${s.total}  ${mark}`);
  }
  lines.push('-'.repeat(64));
  lines.push(`الرقم النهائي: ${scored.overall} / 100   (${scored.passed}/${scored.total} حالة)`);
  const unscored = results.filter((r) => r.unscored);
  if (unscored.length) {
    lines.push('');
    lines.push(`مش مقاسة (${unscored.length}) — مفيش قرار رد مسجل ليها، ومحدش ملأه بالنيابة:`);
    for (const r of unscored) lines.push(`  · ${r.id} — ${r.unscored}`);
  }
  const failed = results.filter((r) => !r.pass && !r.unscored);
  if (failed.length) {
    lines.push('');
    lines.push('اللي وقع:');
    for (const r of failed) lines.push(`  ✗ ${r.id} — ${r.why}`);
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const all = args.corpus ? CORPUS_CASES : CASES;
  const cats = args.corpus ? CORPUS_CATEGORIES : CATEGORIES;
  let list = args.only ? all.filter((c) => c.id === args.only) : all;
  // شريحة للتحقق المحلي: أمر واحد هنا محدود بدقيقتين. الحالات بتتعدّ كلها
  // (مفيش تخطي)، والمجموع بيتجمع بره.
  const from = args.from === undefined ? 0 : Number(args.from);
  const to = args.to === undefined ? list.length : Number(args.to);
  if (args.from !== undefined || args.to !== undefined) list = list.slice(from, to);
  if (!list.length) {
    console.error(`مفيش حالة بالاسم ده: ${args.only}`);
    process.exit(2);
  }
  const repeat = Math.max(1, Number(args.repeat || 1));
  const runs = [];
  for (let i = 0; i < repeat; i++) {
    runs.push(await once(list, !args.json));
  }
  const scoredRuns = runs.map((r) => score(r, cats));
  const stable = scoredRuns.every((s) => s.overall === scoredRuns[0].overall);
  const tool = instrument();
  const payload = {
    commit: commit(),
    instrument: tool,
    decision_source: args.corpus ? 'corpus-label' : 'recorded',
    overall: scoredRuns[0].overall,
    passed: scoredRuns[0].passed,
    total: scoredRuns[0].total,
    categories: scoredRuns[0].categories,
    cases: runs[0],
    repeat,
    stable,
    overalls: scoredRuns.map((s) => s.overall)
  };

  // رقم مش موجود مينفعش يبان رقم كويس. المجموعة ثابتة، فالحالات اللي مش
  // مقاسة بتخلي الرقم مش رقم: نسبة على ١٠ حالات مش زي نسبة على ١٢، ومقارنة
  // الاتنين ببعض كدبة. عشان كده أي حالة مش مقاسة = مفيش رقم، ولا حتى رقم
  // جزئي في الجدول أو في الـJSON.
  const unscoredCount = runs[0].filter((r) => r.unscored).length;
  const scoredCount = runs[0].length - unscoredCount;
  const stale = runs[0].some((r) => r.stale);
  payload.unscored = unscoredCount;
  payload.scored = scoredCount;
  payload.stale = stale;
  if (unscoredCount) {
    payload.overall = null;
    payload.passed = null;
    payload.categories = null;
  }

  if (args.out) fs.writeFileSync(args.out, JSON.stringify(payload, null, 1));

  const header = () => {
    console.log(`\nمقياس nolx — الـcommit ${payload.commit}`);
    const said = Object.entries(tool.model_counts || {}).map(([m, n]) => `${m} (${n})`).join('، ') || '؟';
    if (args.corpus) {
      console.log('الأداة: قرارات متوقعة من الكوربس العربي — مش مسجّلة من موديل. الرقم بيقيس المنتج على قرار صح، مش حكم الموديل.');
      console.log(`البوت: ${tool.bot_model || '؟'} (السلسلة: ${(tool.bot_chain || []).join(' → ') || '؟'})`);
    } else {
      console.log(`الأداة: موديلات القرارات ${said} — البوت: ${tool.bot_model || '؟'} (السلسلة: ${(tool.bot_chain || []).join(' → ') || '؟'})`);
    }
    console.log(`تعليمات reply-mode ${tool.prompt_sha || '؟'}، تسجيل ${tool.decisions_sha || 'مفيش'}${tool.decisions_at ? ' من ' + tool.decisions_at : ''}`);
    const odd = Object.keys(tool.model_counts || {}).filter((m) => m !== tool.bot_model);
    if (odd.length) console.log(`تنبيه: القرارات دي مش من موديل البوت الحالي (${odd.join(', ')}) — الرقم بيوصف البوت على السلسلة، مش على ${tool.bot_model || 'الأساسي'}.`);
  };

  if (args.json) {
    console.log(JSON.stringify(payload, null, 1));
  } else if (unscoredCount) {
    header();
    console.log(`مفيش رقم: ${unscoredCount} من ${runs[0].length} حالة مش مقاسة.`);
  } else {
    header();
    console.log(table(runs[0], scoredRuns[0], cats));
    if (list.length < all.length) {
      console.log(`\nشريحة: ${list.length} من ${all.length} حالة — الرقم فوق مش رقم المجموعة.`);
    }
    if (repeat > 1) console.log(`\nتكرار ${repeat} مرات: ${payload.overalls.join(' / ')} — ${stable ? 'الرقم ثابت' : 'الرقم اتغير بين التشغيلين'}`);
    console.log('');
  }

  if (unscoredCount > 0) {
    console.error(scoredCount === 0
      ? `فشل: مفيش أي حالة اتقاست (${unscoredCount} مش مقاسة). مفيش رقم يعني مفيش نجاح.`
      : `فشل: ${unscoredCount} من ${runs[0].length} حالة مش مقاسة${stale ? ' (التسجيل قديم)' : ''}. الرقم مش رقم لو المجموعة ناقصة.`);
    for (const r of runs[0].filter((x) => x.unscored)) console.error(`  · ${r.id} — ${r.unscored}`);
    process.exit(3);
  }
  process.exit(0);
}

main().catch((err) => { console.error('المقياس وقع:', err && (err.stack || err)); process.exit(1); });
