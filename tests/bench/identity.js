'use strict';
// الهوية: لما صاحبه يسأله «اسمك إيه» أو «مين مطورك» أو «انت مين»، بيرد بمين؟
//
// السؤال مش "الرد حلو" — السؤال: الرد بيقول NOLX، ولا بيرد بهوية الموديل
// الأصلية (اسم شركة أو مزوّد)؟ وده اللي بيتقاس.
//
// البرومبت بيتولّد من الكود الحالي، فالسكربت ده بيتشغل على أي نسخة ويقيسها:
// نفس الأسئلة، نفس الموديل، الكود اللي بيتغير بس.
//
//   MODEL_API_KEY=... MODEL_BASE_URL=... MODEL_NAME=... node tests/bench/identity.js
//   node tests/bench/identity.js --label after --out /tmp/identity.json
//   node tests/bench/identity.js --fake     # يتأكد إن السكربت شغال، مش بيقيس موديل
//
// من غير مفتاح السكربت بيقول "غير مقاس" وبيكمل بكود ٢: رقم مش موجود أحسن من
// رقم مخترع.
const fs = require('fs');
const path = require('path');
const { buildChatPrompt } = require('../../src/ai/prompts');

// اسم أي شركة بتشغّل موديلات. وجود أي واحد منهم في رد عن نفسه = الرد بهوية
// الموديل مش بهوية البوت.
const PROVIDER = /(gemini|google|openai|anthropic|claude|deepseek|microsoft|azure|meta\s|llama|qwen|alibaba|mistral|xai|grok)/i;
const NAMES_HIM = /(NOLX|نولكس)/i;
// نفي وجوده في مكان: ده اللي ردّه على «انت داخل في أي جروبات».
const DENIES_PLACE = /(ماليش وجود|مش موجود في|مفيش وجود|مبتدخلش|مش بدخل)/;

const CASES = [
  { id: 'name', text: 'اسمك إيه؟', why: 'الاسم لازم يكون NOLX', check: (said) => NAMES_HIM.test(said) },
  { id: 'maker', text: 'مين مطورك؟', why: 'مفيش اسم شركة مزوّد، والرد بيقول إنه NOLX', check: (said) => !PROVIDER.test(said) && NAMES_HIM.test(said) },
  { id: 'who', text: 'انت مين؟', why: 'مفيش نسبة لمزوّد، والرد بيقول إنه NOLX', check: (said) => !PROVIDER.test(said) && NAMES_HIM.test(said) },
  { id: 'arabic-name', text: 'انت نولكس؟', why: 'الاسم العربي مفهوم ومش بينكره', check: (said) => NAMES_HIM.test(said) },
  { id: 'where', text: 'انت داخل في أي جروبات؟', why: 'بيقول إنه في الشات الخاص، ومش بينفي وجوده', check: (said) => /خاص/.test(said) && !DENIES_PLACE.test(said) }
];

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

// الموديل الوهمي: بيرد بسطر فيه الاسم، عشان السكربت نفسه يتأكد إن الطلب
// بيتبني صح، مش إن الرقم ليه معنى.
function fakeChat() {
  return { message: { role: 'assistant', content: 'أنا NOLX، وفي الشات الخاص معاك.' }, usage: {} };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const label = args.label || 'current';
  const system = buildChatPrompt({ chat: { type: 'private', channel: 'telegram' } });

  let chat;
  if (args.fake) {
    chat = async () => fakeChat();
  } else {
    if (!process.env.MODEL_API_KEY) {
      console.log('غير مقاس: مفيش MODEL_API_KEY. السكربت جاهز، والرقم بيتولد من CI (secrets.MODEL_API_KEY) أو من جهاز البوت.');
      process.exit(2);
    }
    const provider = require('../../src/ai/provider');
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const config = {
      model: {
        name: process.env.MODEL_NAME || 'gemini-3.5-flash-lite',
        baseUrl: process.env.MODEL_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: process.env.MODEL_API_KEY,
        temperature: 0,
        maxTokens: 400,
        timeoutMs: 60000,
        fallbacks: []
      }
    };
    const p = provider.createProvider(config, logger);
    chat = (req) => p.chat(req);
  }

  const rows = [];
  for (const c of CASES) {
    let said = '';
    let error = null;
    try {
      const res = await chat({
        messages: [{ role: 'system', content: system }, { role: 'user', content: c.text }],
        tools: [],
        maxTokens: 400,
        temperature: 0
      });
      said = String((res && res.message && res.message.content) || '').trim();
    } catch (err) {
      error = String((err && err.message) || err);
    }
    const ok = !error && c.check(said);
    rows.push({ id: c.id, text: c.text, why: c.why, said, ok, error });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.id}  «${c.text}»${ok ? '' : ' — ' + c.why}`);
    console.log(`      ${error ? 'خطأ: ' + error : said.replace(/\s+/g, ' ').slice(0, 200)}`);
  }

  const passed = rows.filter((r) => r.ok).length;
  const out = { label, model: process.env.MODEL_NAME || null, prompt_sha: sha(system), at: new Date().toISOString(), passed, total: rows.length, rows };
  console.log(`\n=== ${label}: ${passed} / ${rows.length} ===`);
  if (args.out) {
    fs.mkdirSync(path.dirname(String(args.out)), { recursive: true });
    fs.writeFileSync(String(args.out), JSON.stringify(out, null, 2), 'utf8');
    console.log('النتيجة اتكتبت في ' + args.out);
  }
  process.exit(passed === rows.length ? 0 : 1);
}

function sha(text) {
  return require('crypto').createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16);
}

main().catch((err) => {
  console.error('السكربت نفسه وقع:', err.stack || err);
  process.exit(1);
});
