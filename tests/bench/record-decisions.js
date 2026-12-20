'use strict';
// تسجيل قرار الرد الحقيقي مرة واحدة، عشان المقياس يقيس المنتج مش الموديل الوهمي.
//
//   MODEL_API_KEY=... MODEL_NAME=... MODEL_BASE_URL=... node tests/bench/record-decisions.js
//
// بيمشي على الـ12 حالة، وبيسجّل رد الموديل الحقيقي على سؤال reply-mode بس
// (كلام/رياكت/سكوت + نوع الرسالة). باقي الخطوات (استدعاءات الأدوات) هي
// السكربت الثابت في cases.js زي ما هي.
//
// الملف الناتج فيه اسم الموديل وبصمة نص تعليمات reply-mode. لو التعليمات
// اتغيرت، البصمة مش هتطابق، والمقياس هيعلّم الحالات دي "مش مقاسة" بدل ما
// يقيس قرارات موديل قديم من غير ما حد ياخد باله.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CASES } = require('./cases');
const { DECISIONS_PATH, replyModePromptSha, botModel } = require('./harness');

function runCase(c) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'case.js'), '--id', c.id], {
      env: { ...process.env, BENCH_RECORD: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('close', (code) => {
      const line = out.split('\n').filter((l) => l.trim().startsWith('{')).pop();
      if (!line) return reject(new Error(`${c.id}: مفيش نتيجة (code ${code}) ${err.split('\n').slice(-2).join(' ')}`));
      try { resolve(JSON.parse(line)); } catch (e) { reject(e); }
    });
  });
}

async function main() {
  if (!process.env.MODEL_API_KEY || !process.env.MODEL_NAME || !process.env.MODEL_BASE_URL) {
    console.error('محتاج MODEL_API_KEY و MODEL_NAME و MODEL_BASE_URL عشان تسجّل قرار موديل حقيقي.');
    process.exit(2);
  }
  const cases = {};
  for (const c of CASES) {
    const res = await runCase(c);
    const rows = (res.recorded || []).map((r) => ({ key: r.key, content: r.content }));
    if (rows.length) cases[c.id] = rows;
    process.stderr.write(`${c.id}: ${rows.length} قرار\n`);
  }
  const branchModel = botModel();
  if (branchModel && process.env.MODEL_NAME !== branchModel) {
    console.error(`التسجيل بيستخدم ${process.env.MODEL_NAME} والبوت على الفرع شغال بـ${branchModel}. سجّل بموديل البوت.`);
    process.exit(2);
  }
  const payload = {
    model: process.env.MODEL_NAME,
    bot_model: branchModel,
    base_url: process.env.MODEL_BASE_URL,
    prompt_sha: replyModePromptSha(),
    recorded_at: new Date().toISOString(),
    note: 'قرارات reply-mode الحقيقية. مينفعش تتعدل بالإيد: لو التعليمات اتغيرت، سجّل تاني.',
    cases
  };
  fs.writeFileSync(DECISIONS_PATH, JSON.stringify(payload, null, 1));
  console.log(`اتكتب: ${DECISIONS_PATH} — ${Object.keys(cases).length} حالة، موديل ${payload.model}`);
}

main().catch((err) => { console.error('التسجيل وقع:', err.message); process.exit(1); });
