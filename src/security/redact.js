'use strict';
// حجب الأسرار. أي أداة بترجّع محتوى للموديل بتمر من هنا: التوكنات، المفاتيح،
// الباسوردات، الكوكيز، والـ JWT. الحجب بيتم بنوعين: شكل القيمة (توكن تليجرام،
// مفتاح OpenAI، GitHub، AWS، مفتاح خاص) وقيمة معروفة من البيئة نفسها.

// أسماء المتغيرات اللي قيمتها سر. أي اسم فيه واحد من دول بيتحجب.
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|PASS|APIKEY|API_KEY|_KEY|COOKIE|SESSION|CREDENTIAL|PRIVATE|AUTH|DSN|WEBHOOK)/i;

// القيم اللي بتتحجب بالشكل حتى لو مش في البيئة.
const VALUE_PATTERNS = [
  { re: /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, tag: '[REDACTED_BOT_TOKEN]' },
  { re: /\bsk-[A-Za-z0-9_-]{10,}\b/g, tag: '[REDACTED_API_KEY]' },
  { re: /\bgsk_[A-Za-z0-9_-]{10,}\b/g, tag: '[REDACTED_API_KEY]' },
  { re: /\bAIza[A-Za-z0-9_-]{20,}\b/g, tag: '[REDACTED_API_KEY]' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, tag: '[REDACTED_GITHUB_TOKEN]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, tag: '[REDACTED_GITHUB_TOKEN]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, tag: '[REDACTED_SLACK_TOKEN]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, tag: '[REDACTED_AWS_KEY]' },
  { re: /\bASIA[0-9A-Z]{16}\b/g, tag: '[REDACTED_AWS_KEY]' },
  { re: /\bnpm_[A-Za-z0-9]{30,}\b/g, tag: '[REDACTED_NPM_TOKEN]' },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, tag: '[REDACTED_JWT]' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, tag: '[REDACTED_PRIVATE_KEY]' },
  { re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, tag: '$1 [REDACTED]' },
  { re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, tag: '$1[REDACTED]@' }
];

// قيم البيئة السرية الحقيقية. بتتحسب مرة واحدة، وبتتحدث لو البيئة اتغيّرت.
let cache = { at: 0, values: [] };

function knownSecrets() {
  if (Date.now() - cache.at < 5000) return cache.values;
  const values = [];
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || typeof value !== 'string') continue;
    if (value.length < 6) continue;
    if (!SECRET_NAME.test(key)) continue;
    // مسارات وأرقام صغيرة مش أسرار
    if (/^(true|false|\d{1,4}|0|1)$/i.test(value)) continue;
    values.push(value);
  }
  values.sort((a, b) => b.length - a.length);
  cache = { at: Date.now(), values };
  return values;
}

function redactString(input) {
  let s = String(input == null ? '' : input);
  for (const secret of knownSecrets()) s = s.split(secret).join('[REDACTED]');
  for (const { re, tag } of VALUE_PATTERNS) s = s.replace(re, tag);
  return s;
}

function redact(value, depth = 0) {
  if (depth > 6) return '…';
  if (value == null) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_NAME.test(k) && typeof v === 'string' ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

// محتوى ملف .env: القيم السرية بتتحول *** ، والباقي بيفضل زي ما هو عشان
// الموديل يشوف الإعداد.
function redactEnvText(text) {
  return String(text || '').split(/\r?\n/).map((line) => {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) return line;
    const [, key, value] = m;
    if (!value.trim()) return line;
    if (SECRET_NAME.test(key)) return `${key}=*** (${value.trim().length} حرف)`;
    return redactString(line);
  }).join('\n');
}

// إعلان عن وجود سر من غير طبعه: طوله وفئة شكله بس.
function describeSecret(name) {
  const value = process.env[name];
  if (value === undefined) return { name, present: false };
  if (!value) return { name, present: true, empty: true };
  return {
    name,
    present: true,
    length: value.length,
    shape: /^[0-9]+:[A-Za-z0-9_-]+$/.test(value) ? 'bot-token'
      : /^sk-/.test(value) ? 'api-key'
        : /^[A-Fa-f0-9]{32,}$/.test(value) ? 'hex'
          : 'opaque'
  };
}

module.exports = { redact, redactString, redactEnvText, describeSecret, knownSecrets, SECRET_NAME };
