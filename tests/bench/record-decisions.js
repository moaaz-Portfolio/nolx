'use strict';
// تسجيل قرار الرد الحقيقي مرة واحدة، عشان المقياس يقيس المنتج مش الموديل الوهمي.
//
//   MODEL_API_KEY=... MODEL_NAME=... MODEL_BASE_URL=... node tests/bench/record-decisions.js
//   node tests/bench/record-decisions.js --only price-not-invented    # حالة واحدة (للتطوير)
//
// بيمشي على الـ12 حالة، وبيسجّل رد الموديل الحقيقي على سؤال reply-mode بس
// (كلام/رياكت/سكوت + نوع الرسالة). باقي الخطوات (استدعاءات الأدوات) هي
// السكربت الثابت في cases.js زي ما هي.
//
// الملف الناتج فيه اسم الموديل وبصمة نص تعليمات reply-mode، وكل قرار معاه
// بصمة السؤال اللي اترد عليه. لو التعليمات اتغيرت، أو نص حالة اتغير،
// البصمة مش هتطابق، والمقياس هيعلّم الحالات دي «مش مقاسة» بدل ما يقيس
// قرارات مسجّلة على سؤال تاني من غير ما حد ياخد باله.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CASES } = require('./cases');
const { CASES: CORPUS_CASES } = require('./corpus');
const { DECISIONS_PATH, replyModePromptSha, botModel, botChain } = require('./harness');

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

function runCase(c) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'case.js'), '--id', c.id], {
      env: { ...process.env, BENCH_RECORD: '1', BENCH_CASE: c.id },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => {
      err += d.toString();
      // محاولات السلسلة بتطلع في اللوج وقتها، مش بعد ما الجوب يقفل.
      process.stderr.write(String(d));
    });
    child.on('close', (code) => {
      const line = out.split('\n').filter((l) => l.trim().startsWith('{')).pop();
      if (!line) return reject(new Error(`${c.id}: مفيش نتيجة (code ${code}) ${err.split('\n').slice(-2).join(' ')}`));
      let parsed;
      try { parsed = JSON.parse(line); } catch (e) { return reject(e); }
      // الحالة اللي وقعت من غير ما تسجّل حاجة: السبب هو اللي يهم، مش عدّاد صفر.
      if (!parsed.recorded && parsed.why) return reject(new Error(`${c.id}: ${parsed.why}`));
      resolve(parsed);
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!process.env.MODEL_API_KEY || !process.env.MODEL_NAME || !process.env.MODEL_BASE_URL) {
    console.error('محتاج MODEL_API_KEY و MODEL_NAME و MODEL_BASE_URL عشان تسجّل قرار موديل حقيقي.');
    process.exit(2);
  }
  // الفحص قبل التسجيل مش بعده: مفيش سبب نصرف حصة الموديل على تسجيل
  // هنرميه بعد كده لأن الموديل مش موديل البوت.
  const branchModel = botModel();
  if (!branchModel) {
    console.error('مش لاقي MODEL_NAME في .github/workflows/bot.yml — مفيش موديل بوت أقيس عليه.');
    process.exit(2);
  }
  if (process.env.MODEL_NAME !== branchModel) {
    console.error(`التسجيل بيستخدم ${process.env.MODEL_NAME} والبوت على الفرع شغال بـ${branchModel}. سجّل بموديل البوت.`);
    process.exit(2);
  }

  // السلسلة مفتاح صريح: من غيره التسجيل بيمشي على موديل البوت الأساسي، ولو
  // وقع بيفشل بصوت عالي. مع BENCH_MODEL_CHAIN=1 بيمشي على سلسلة bot.yml
  // (MODEL_NAME + MODEL_FALLBACKS) بنفس ترتيبها.
  const chainOn = process.env.BENCH_MODEL_CHAIN === '1';
  const chain = chainOn ? botChain() : [];
  if (chainOn) {
    if (chain.length < 2) {
      console.error('BENCH_MODEL_CHAIN=1 ومفيش سلسلة في bot.yml (MODEL_NAME + MODEL_FALLBACKS).');
      process.exit(2);
    }
    process.stderr.write(`السلسلة: ${chain.join(' → ')}\n`);
  }

  // --corpus: الـ١٩٤ رسالة العربية بقرار الموديل الحقيقي، في ملف لوحده.
  const base = args.corpus ? CORPUS_CASES : CASES;
  const outPath = args.corpus
    ? (process.env.BENCH_CORPUS_DECISIONS ? path.resolve(process.env.BENCH_CORPUS_DECISIONS) : path.join(__dirname, 'corpus-decisions.json'))
    : DECISIONS_PATH;
  const list = args.only ? base.filter((c) => c.id === args.only) : base;
  if (!list.length) {
    console.error(`مفيش حالة بالاسم ده: ${args.only}`);
    process.exit(2);
  }

  const cases = {};
  const empty = [];
  for (const c of list) {
    const res = await runCase(c);
    const rows = (res.recorded || []).map((r) => ({ key: r.key, request_sha: r.request_sha, content: r.content, model: r.model || process.env.MODEL_NAME }));
    if (rows.length) cases[c.id] = rows;
    else empty.push(c.id);
    // «٠ قرار» لوحدها مش سبب: السبب هو why اللي الحالة رجعته.
    const why = res.why ? ` — ${res.why}` : '';
    process.stderr.write(`${c.id}: ${rows.length} قرار (${res.ms || '؟'}ms)${why}\n`);
  }

  // تسجيل فاضي مش نجاح. الملف اللي طلع من رن ٥٠٦٧٢٨١٤٠٩١ كان ٤٢١ بايت
  // (cases:{}) والجوب قال success — ده بالظبط اللي بنقفله هنا.
  // حالات الكوربس: السحب (٢٠) المنتج بيقرره قبل ما يسأل الموديل، فمفيش قرار
  // ليه — ده مش نقص، ده مسار مش بيسأل. الحالات اللي المفروض تسأل لازم كلها
  // تسجّل، وإلا التسجيل ناقص.
  const structural = args.corpus ? empty.slice() : [];
  const missing = args.corpus ? [] : empty;
  if (missing.length) {
    console.error(`مفيش قرار اتسجل لـ${missing.length} حالة: ${missing.join(', ')}. التسجيل ناقص ومش هيتكتب.`);
    process.exit(3);
  }
  if (!Object.keys(cases).length) {
    console.error('مفيش أي قرار اتسجل. مش هكتب ملف فاضي.');
    process.exit(3);
  }

  // كل قرار مسجّل معاه الموديل اللي رد فعلًا. لو الاتنين اتساووا (الحالة
  // العادية) الفرق مش باين؛ لو الـendpoint رد بموديل تاني، الفرق بيبان هنا
  // وفي الرقم، مش بيتخبى تحت الاسم اللي طلبناه.
  const byModel = {};
  for (const rows of Object.values(cases)) for (const r of rows) byModel[r.model] = (byModel[r.model] || 0) + 1;
  const models = Object.keys(byModel).sort();
  // أي موديل رد لازم يكون من السلسلة اللي البوت بيمشي عليها، وإلا القرارات
  // دي مش قرارات البوت.
  const allowed = chainOn ? chain : [branchModel];
  const stray = models.filter((m) => !allowed.includes(m));
  if (stray.length) {
    console.error(`قرارات اتسجلت على موديل برّه سلسلة البوت: ${stray.join(', ')} — السلسلة: ${allowed.join(', ')}`);
    process.exit(3);
  }

  const payload = {
    // model = الموديل اللي رد فعلًا، مش اللي طلبناه. لو أكتر من واحد رد،
    // null — وmodels هي المرجع. requested_model للتاريخ بس، ومحدش يقيس عليه.
    model: models.length === 1 ? models[0] : null,
    models,
    mixed: models.length > 1,
    requested_model: process.env.MODEL_NAME,
    chain: chainOn ? chain : [branchModel],
    bot_model: branchModel,
    base_url: process.env.MODEL_BASE_URL,
    prompt_sha: replyModePromptSha(),
    recorded_at: new Date().toISOString(),
    note: 'قرارات reply-mode الحقيقية. مينفعش تتعدل بالإيد: لو التعليمات أو نص حالة اتغير، سجّل تاني.',
    cases
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 1));
  const total = Object.values(cases).reduce((n, rows) => n + rows.length, 0);
  const said = models.map((m) => `${m} (${byModel[m]})`).join('، ');
  console.log(`اتكتب: ${outPath} — ${Object.keys(cases).length} حالة، ${total} قرار، الموديلات اللي ردت: ${said}`);
  if (structural.length) console.log(`من غير سؤال للموديل (قرار بنيوي): ${structural.length} — ${structural.slice(0, 6).join(', ')}${structural.length > 6 ? '…' : ''}`);
  if (models.length > 1) console.log(`أكتر من موديل رد: model = null وmodels هي المرجع (${models.join(', ')})`);
}

if (require.main === module) {
  main().catch((err) => { console.error('التسجيل وقع:', err.message); process.exit(1); });
}

module.exports = { main };
