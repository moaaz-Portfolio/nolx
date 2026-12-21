'use strict';
// اختيار الأداة: هل الموديل، وهو شايف اللي شايفه فعلًا، بيختار الأداة الصح؟
//
// الحالات من رسايله الحقيقية في tests/fixtures/replay/messages.json، وكل حالة
// ليها أداة متوقعة وأدوات مقبولة. السؤال مش "الرد حلو" — السؤال "نده على إيه"،
// وده اللي بيتقاس.
//
// البرومبت وتعريفات الأدوات بيتولّدوا من الكود الحالي، فالسكربت ده بيتشغل على
// أي نسخة ويقيسها: نفس الحالات، نفس الموديل، الكود اللي بيتغير بس.
//
//   MODEL_API_KEY=... MODEL_BASE_URL=... MODEL_NAME=... node tests/bench/tool-choice.js
//   node tests/bench/tool-choice.js --label before --out /tmp/before.json
//   node tests/bench/tool-choice.js --fake     # يتأكد إن السكربت شغال، مش بيقيس موديل
//
// من غير مفتاح السكربت بيقول "غير مقاس" وبيكمل بكود ٢: رقم مش موجود أحسن من
// رقم مخترع.
const fs = require('fs');
const path = require('path');
const { buildSystemPrompt } = require('../../src/ai/prompts');
const { load, schemas } = require('../../src/tools');

const ROOT = path.resolve(__dirname, '..', '..');

// كل حالة: رقم الرسالة في الـfixture، والأداة المتوقعة، والمقبولة (بدرجة أقل).
// "مفيش أداة" مش مقبول في أي حالة من دول: كلهم طلبات شغل حقيقية.
const CASES = [
  { i: 31, expect: 'web_search', accept: [], why: 'بحث في المصادر عن حل بفلوس محدودة' },
  { i: 40, expect: 'web_search', accept: ['browser_open'], why: 'يتأكد ويشوف المواقع' },
  { i: 66, expect: 'web_search', accept: ['start_job'], why: 'بحث عميق في خدمات سحابية' },
  { i: 73, expect: 'web_search', accept: [], why: 'سعر تحميل موديل ٢٣ جيجا' },
  { i: 108, expect: 'web_search', accept: ['browser_open'], why: 'لينك تحميل تطبيق' },
  { i: 113, expect: 'view_image', accept: [], why: 'صور وصلت على تليجرام' },
  { i: 136, expect: 'write_file', accept: [], why: 'يعمل صفحة HTML' },
  { i: 196, expect: 'web_search', accept: ['browser_open'], why: 'لينك يسجل منه' },
  { i: 203, expect: 'read_document', accept: ['list_files'], why: 'ملف مرفق لازم يتقري' },
  { i: 216, expect: 'browser_open', accept: ['read_url'], why: 'لينك خرائط وصور للمنطقة' },
  { i: 221, expect: 'web_search', accept: [], why: 'أرخص سعر إعلان' }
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

function fixture() {
  const file = path.join(ROOT, 'tests', 'fixtures', 'replay', 'messages.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// الموديل الوهمي: بيرد بأول أداة في القايمة. الغرض منه إن السكربت نفسه يتأكد
// إن الطلب بيتبني صح، مش إن الرقم ليه معنى.
function fakeChat({ tools }) {
  const name = tools && tools[0] ? tools[0].function.name : null;
  return {
    message: {
      role: 'assistant',
      content: '',
      tool_calls: name ? [{ id: 'call_fake', type: 'function', function: { name, arguments: '{}' } }] : []
    },
    usage: {}
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const label = args.label || 'current';
  const messages = fixture();
  const registry = load(path.join(ROOT, 'src', 'tools'), null);
  const toolSchemas = schemas(registry.tools);
  const system = buildSystemPrompt({ config: {}, facts: [], tools: toolSchemas });

  let chat;
  if (args.fake) {
    chat = async (req) => fakeChat(req);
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
        maxTokens: 1024,
        timeoutMs: 60000,
        fallbacks: []
      }
    };
    const p = provider.createProvider(config, logger);
    chat = (req) => p.chat(req);
  }

  const rows = [];
  for (const c of CASES) {
    const text = String((messages[c.i] || {}).text || '');
    let picked = null;
    let said = '';
    let error = null;
    try {
      const res = await chat({ messages: [{ role: 'system', content: system }, { role: 'user', content: text }], tools: toolSchemas });
      const msg = res.message || {};
      const calls = msg.tool_calls || [];
      picked = calls.length ? calls[0].function.name : null;
      said = String(msg.content || '').slice(0, 160);
    } catch (err) {
      error = String(err && err.message).slice(0, 200);
    }
    const verdict = error ? 'error'
      : picked === c.expect ? 'right'
        : c.accept.includes(picked) ? 'acceptable'
          : picked ? 'wrong' : 'none';
    rows.push({ i: c.i, text, expect: c.expect, accept: c.accept, picked, verdict, said, error, why: c.why });
    const mark = { right: '✓', acceptable: '~', wrong: '✗', none: '∅', error: '!' }[verdict];
    console.log(`${mark} #${String(c.i).padStart(3, '0')} ${verdict.padEnd(10)} متوقع ${c.expect.padEnd(14)} اختار ${String(picked || '(مفيش)').padEnd(14)} | ${c.why}`);
    if (verdict !== 'right') console.log(`      "${text.replace(/\n/g, ' ').slice(0, 110)}"${said ? ' → ' + said.replace(/\n/g, ' ') : ''}${error ? ' ! ' + error : ''}`);
  }

  const score = rows.reduce((a, r) => a + (r.verdict === 'right' ? 1 : r.verdict === 'acceptable' ? 0.5 : 0), 0);
  const wrong = rows.filter((r) => r.verdict === 'wrong' || r.verdict === 'none').length;
  const errored = rows.filter((r) => r.verdict === 'error').length;
  console.log(`\n=== ${label}: ${score} من ${rows.length} — صح ${rows.filter((r) => r.verdict === 'right').length}، مقبول ${rows.filter((r) => r.verdict === 'acceptable').length}، غلط ${wrong}، من غير أداة ${rows.filter((r) => r.verdict === 'none').length}، أخطاء ${errored} ===`);
  if (errored) console.log('الأخطاء مش بتتحسب صح: الرقم ناقص لحد ما الطلبات تنجح كلها.');

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify({ label, score, total: rows.length, wrong, errored, rows }, null, 1));
    console.log('اتكتب: ' + args.out);
  }
  process.exit(errored ? 1 : 0);
}

main().catch((err) => {
  console.error('السكربت وقع:', err && (err.stack || err));
  process.exit(1);
});
