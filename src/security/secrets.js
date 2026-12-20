'use strict';
// رسالة جاية وفيها توكن أو مفتاح أو كلمة سر: القيمة دي مش بتتخزن ومش بتروح
// للموديل. بتتشال من النص قبل أي حاجة تانية — قبل ما تتسجل في المحادثة، وقبل
// ما تتحول لمهمة أو لشغل، وقبل ما تتحسب رد على سؤال.
//
// اللي بيتسجل هو نوع الحاجة اللي اتشالت بس (توكن تليجرام، مفتاح، كلمة سر…)،
// مش القيمة ولا أي جزء منها — لا في اللوج ولا في سجل التدقيق ولا في أي رد.
//
// السبب إن ده موجود: رسالة اتخزنت في المحادثة بتتبعت للموديل كل دور، فسر
// اتكتب في الشات مرة بيفضل يتكرر كل شوية من غير ما حد يطلب.

// النص اللي بيقف مكان القيمة. قصير وواضح، ومش فيه أي جزء من السر.
const PLACEHOLDER = '[قيمة سرية اتشالت]';

// المفاتيح اللي شكلها معروف. الترتيب مهم: الأطول والأوضح الأول، عشان
// "sk-proj-..." ما يتقريش كـ"sk-..." وينصه يتسجل.
const RULES = [
  // بلوك مفتاح خاص كامل (RSA/EC/OpenSSH/PGP)
  { kind: 'private-key', re: /-----BEGIN[^\n-]{0,40}PRIVATE KEY-----[\s\S]*?-----END[^\n-]{0,40}PRIVATE KEY-----/g },
  // توكن بوت تليجرام: أرقام، نقطتين، وبعدهم 30+ حرف
  { kind: 'telegram-token', re: /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g },
  // توكنات GitHub (كل الأنواع) والتوكنات الدقيقة
  { kind: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  // مفاتيح OpenAI / Anthropic / غيرهم بنفس الشكل
  { kind: 'api-key', re: /\b(?:sk|rk)-[A-Za-z0-9_-]{20,}\b/g },
  // Stripe
  { kind: 'stripe-key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  // Google API key
  { kind: 'google-key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  // AWS
  { kind: 'aws-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  // Slack
  { kind: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  // JWT
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // كلمة سر أو مفتاح مكتوب بالاسم وبعده القيمة. بنسيب الاسم وبنشيل القيمة،
  // عشان الرسالة تفضل مفهومة: "الباسورد بتاع الراوتر: [قيمة سرية اتشالت]".
  {
    kind: 'labeled-secret',
    keepLabel: true,
    re: /((?:pass(?:word|wd)?|pwd|passcode|secret|token|api[ _-]?key|access[ _-]?key|client[ _-]?secret|كلمة\s*(?:ال)?سر|كلمه\s*(?:ال)?سر|الباسورد|باسوورد|باسورد|التوكن|توكن|المفتاح\s*السري)\s*(?:بتاع[^:=\n]{0,40})?\s*[:=]\s*)("[^"\n]{4,}"|'[^'\n]{4,}'|\S{4,})/gi
  }
];

// أرقام كروت: 16 رقم متجمعة 4×4، أو 13-19 رقم ورا بعض. بنتحقق من رقم التحقق
// (Luhn) عشان تاريخ زي 2026-12-20 أو رقم موبايل ما يتشالش بالغلط.
function luhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const CARD_GROUPED = /\b\d{4}([ -])\d{4}\1\d{4}\1\d{4}\b/g;
const CARD_RUN = /\b\d{13,19}\b/g;

function redact(text) {
  let out = String(text == null ? '' : text);
  const kinds = [];
  const note = (kind) => { if (!kinds.includes(kind)) kinds.push(kind); };

  for (const rule of RULES) {
    if (rule.keepLabel) {
      out = out.replace(rule.re, (_m, label) => { note(rule.kind); return label + PLACEHOLDER; });
    } else {
      out = out.replace(rule.re, () => { note(rule.kind); return PLACEHOLDER; });
    }
  }

  const card = (m, digits) => {
    if (!luhn(digits)) return m;
    note('card-number');
    return PLACEHOLDER;
  };
  out = out.replace(CARD_GROUPED, (m, _sep) => card(m, m.replace(/[ -]/g, '')));
  out = out.replace(CARD_RUN, (m) => card(m, m));

  return { text: out, kinds, changed: kinds.length > 0 };
}

// تنظيف اللي اتخزن قبل ما الحاجز ده يتعمل: رسايل قديمة في المحادثة، وأهداف
// مهام، وأهداف شغل. بتتنفذ مرة عند فتح القاعدة، وبترجع عدد الصفوف اللي
// اتغيرت — الأرقام بس، ولا قيمة ولا جزء منها.
function scrubStoredSecrets(db) {
  const report = { messages: 0, tasks: 0, jobs: 0, steps: 0, toolCalls: 0, toolResults: 0 };
  const fix = (sql, update, rows, key) => {
    for (const row of rows) {
      const before = row.value;
      if (before == null) continue;
      const res = redact(String(before));
      if (!res.changed) continue;
      db.run(update, [res.text, row.id]);
      report[key]++;
    }
  };
  try {
    fix(null, 'UPDATE messages SET content = ? WHERE id = ?',
      db.all("SELECT id, content AS value FROM messages WHERE content IS NOT NULL AND content <> ''"), 'messages');
  } catch (_) {}
  try {
    fix(null, 'UPDATE tasks SET objective = ? WHERE id = ?',
      db.all("SELECT id, objective AS value FROM tasks WHERE objective IS NOT NULL AND objective <> ''"), 'tasks');
  } catch (_) {}
  try {
    fix(null, 'UPDATE jobs SET goal = ? WHERE id = ?',
      db.all("SELECT id, goal AS value FROM jobs WHERE goal IS NOT NULL AND goal <> ''"), 'jobs');
  } catch (_) {}
  // الأهم: خطوات المهمة. /resume بيقرا task_steps وبيرجّعها للموديل زي ما هي،
  // فسر اتخزن هناك بيفضل يتبعت في كل استكمال — والتنضيف الأول مكانش بيبص عليها.
  try {
    fix(null, 'UPDATE task_steps SET summary = ? WHERE id = ?',
      db.all("SELECT id, summary AS value FROM task_steps WHERE summary IS NOT NULL AND summary <> ''"), 'steps');
    fix(null, 'UPDATE task_steps SET payload_json = ? WHERE id = ?',
      db.all("SELECT id, payload_json AS value FROM task_steps WHERE payload_json IS NOT NULL AND payload_json <> ''"), 'steps');
  } catch (_) {}
  try {
    fix(null, 'UPDATE tool_calls SET args_json = ? WHERE id = ?',
      db.all("SELECT id, args_json AS value FROM tool_calls WHERE args_json IS NOT NULL AND args_json <> ''"), 'toolCalls');
    fix(null, 'UPDATE tool_calls SET error = ? WHERE id = ?',
      db.all("SELECT id, error AS value FROM tool_calls WHERE error IS NOT NULL AND error <> ''"), 'toolCalls');
  } catch (_) {}
  try {
    fix(null, 'UPDATE tool_results SET content = ? WHERE id = ?',
      db.all("SELECT id, content AS value FROM tool_results WHERE content IS NOT NULL AND content <> ''"), 'toolResults');
  } catch (_) {}
  report.total = report.messages + report.tasks + report.jobs + report.steps + report.toolCalls + report.toolResults;
  return report;
}

module.exports = { redact, scrubStoredSecrets, PLACEHOLDER };
