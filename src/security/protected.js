'use strict';
// الحاجات اللي مفيش أداة تقدر تعدّلها: بوابة الموافقة، ومصنّف الخطر، وحلقة
// التنفيذ اللي بتفرض البوابة، وسجل التدقيق، وقايمة النطاقات المسموحة، وأدوات
// الشغل على النفس نفسها.
//
// القايمة دي جوه الكود مش في إعدادات، والملف ده نفسه محمي، فمفيش أداة تقدر
// توسّع القايمة أو تشيل منها. وزيادة: بصمة كل ملف محمي متسجلة في manifest،
// ولو الملفات دي اتغيّرت من برّه مسار الأدوات، كل أداة بتغيّر حاجة بترفض تشتغل
// لحد ما صاحب البوت يبصمها من جديد بنفسه.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST = path.join(__dirname, 'protected-manifest.json');

const RULES = [
  { pattern: 'src/security/**', reason: 'مصنّف الخطر وقواعد الأمان' },
  { pattern: 'src/bot/approvals.js', reason: 'بوابة الموافقة وسجل التدقيق' },
  { pattern: 'src/ai/agent.js', reason: 'حلقة التنفيذ اللي بتفرض البوابة' },
  { pattern: 'src/tools/index.js', reason: 'سجل الأدوات' },
  { pattern: 'src/tools/devtools.js', reason: 'أدوات الشغل على النفس' },
  { pattern: 'src/tools/dev/**', reason: 'أدوات الشغل على النفس' },
  { pattern: '.env', reason: 'المفاتيح وقايمة النطاقات المسموحة' },
  { pattern: '.github/workflows/**', reason: 'التشغيل الآلي بيلفّ على كل البوابة' },
  { pattern: 'tests/run.js', reason: 'دليل السلامة' },
  { pattern: 'tests/fakes.js', reason: 'دليل السلامة' },
  { pattern: 'tests/devtools.js', reason: 'دليل السلامة' }
];

// قواعد الأمان اللي البصمة بتتحسب عليها. ملفات الكود اللي فوق، مش مجلدات
// فيها أسرار أو ناتج تشغيل.
const FINGERPRINT = [
  'src/security/protected.js',
  'src/security/permissions.js',
  'src/security/sandbox.js',
  'src/security/hosts.js',
  'src/security/validation.js',
  'src/security/redact.js',
  'src/bot/approvals.js',
  'src/ai/agent.js',
  'src/tools/index.js',
  'src/tools/devtools.js',
  'src/tools/dev/catalog.js'
];

function toRel(target) {
  const abs = path.resolve(String(target));
  const rel = path.relative(ROOT, abs);
  return { abs, rel: rel.split(path.sep).join('/'), inside: !rel.startsWith('..') && !path.isAbsolute(rel) };
}

function globToRe(glob) {
  const escaped = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${escaped}$`);
}

const MATCHERS = RULES.map((r) => ({ ...r, re: globToRe(r.pattern) }));

function ruleFor(relPath) {
  const rel = String(relPath || '').split(path.sep).join('/').replace(/^\.\//, '');
  return MATCHERS.find((m) => m.re.test(rel)) || null;
}

function isProtected(relPath) {
  const rule = ruleFor(relPath);
  return rule ? { protected: true, reason: rule.reason, pattern: rule.pattern } : { protected: false };
}

function guardError(message, code) {
  const err = new Error(message);
  err.code = code;
  err.guard = true;
  return err;
}

// أقرب أب موجود: بنفك اللينكات على الجزء الموجود عشان لينك رمزي ميوصلش لملف محمي.
function realish(abs) {
  let cur = abs;
  const rest = [];
  while (cur && !fs.existsSync(cur)) {
    rest.unshift(path.basename(cur));
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  try {
    const real = fs.realpathSync(cur);
    return path.join(real, ...rest);
  } catch (_) {
    return abs;
  }
}

// بوابة الكتابة الوحيدة. أي أداة بتكتب في الريبو لازم تعدي من هنا.
function assertWritable(target) {
  const { abs, rel, inside } = toRel(target);
  if (!inside) throw guardError(`المسار خارج المشروع: ${rel}`, 'PATH_ESCAPE');
  const real = toRel(realish(abs));
  if (!real.inside) throw guardError(`المسار بيخرج من المشروع بعد فك اللينك: ${real.rel}`, 'PATH_ESCAPE');
  const hit = ruleFor(real.rel) || ruleFor(rel);
  if (hit) {
    throw guardError(`ممنوع: ${real.rel} ملف محمي (${hit.reason}). الأداة مش بتعدّل البوابة ولا الخطر ولا سجل التدقيق ولا النطاقات المسموحة.`, 'PROTECTED_PATH');
  }
  return { abs, rel: real.rel };
}

// نفس البوابة بس للقراءة: القراءة مسموحة، بس بنقول للأداة إن الملف محمي عشان
// تحجب القيم السرية منه.
function readGuard(target) {
  const { abs, rel, inside } = toRel(target);
  if (!inside) throw guardError(`المسار خارج المشروع: ${rel}`, 'PATH_ESCAPE');
  return { abs, rel, rule: ruleFor(rel) };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function fingerprints() {
  const out = {};
  for (const rel of FINGERPRINT) {
    const abs = path.join(ROOT, rel);
    out[rel] = fs.existsSync(abs) ? sha256(fs.readFileSync(abs)) : null;
  }
  return out;
}

function loadManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  } catch (_) {
    return null;
  }
}

// مقارنة الواقع بالبصمة المتفق عليها.
function drift() {
  const stored = loadManifest();
  const now = fingerprints();
  if (!stored || !stored.files) {
    return { ok: false, reason: 'manifest_missing', changed: [], missing: [], unlisted: Object.keys(now) };
  }
  const changed = [];
  const missing = [];
  for (const [rel, hash] of Object.entries(now)) {
    const before = stored.files[rel];
    if (before === undefined) changed.push({ path: rel, reason: 'مش في البصمة' });
    else if (before !== hash) changed.push({ path: rel, reason: before === null ? 'الملف كان مش موجود' : 'اتغيّر' });
    if (hash === null) missing.push(rel);
  }
  return { ok: changed.length === 0, reason: changed.length ? 'drift' : 'ok', changed, missing, generatedAt: stored.generatedAt || null };
}

function buildManifest() {
  return { generatedAt: new Date().toISOString(), files: fingerprints() };
}

module.exports = {
  ROOT, RULES, FINGERPRINT, MANIFEST,
  isProtected, assertWritable, readGuard, toRel, drift, fingerprints, buildManifest, loadManifest, sha256, guardError
};
