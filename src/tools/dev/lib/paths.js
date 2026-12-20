'use strict';
// مسارات الشغل على النفس: كل حاجة بالنسبة لجذر المشروع، ومفيش خروج برّاه.
const fs = require('fs');
const path = require('path');
const protectedPaths = require('../../../security/protected');
const { redact, redactEnvText } = require('../../../security/redact');

const ROOT = protectedPaths.ROOT;

// ملفات وناتج تشغيل مبنقراهاش: أسرار، بروفايل متصفح، جلسة واتساب.
const NEVER_READ = [
  /^node_modules\//, /^\.git\//, /^wa-auth\//, /^profiles\//,
  /(^|\/)\.vault\//, /\.pem$/, /\.key$/, /(^|\/)id_rsa/, /(^|\/)\.netrc$/
];

function root() { return ROOT; }

function resolve(relPath) {
  const raw = String(relPath == null ? '' : relPath).trim();
  if (!raw) throw Object.assign(new Error('لازم مسار'), { code: 'BAD_PATH' });
  if (raw.includes('\0')) throw Object.assign(new Error('مسار فيه بايت صفر'), { code: 'BAD_PATH' });
  const abs = path.resolve(ROOT, raw);
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw Object.assign(new Error(`المسار خارج المشروع: ${raw}`), { code: 'PATH_ESCAPE' });
  }
  return { abs, rel };
}

function isNeverRead(rel) {
  return NEVER_READ.some((re) => re.test(rel));
}

function readText(relPath, { maxChars = 20000, allowNever = false } = {}) {
  const { abs, rel } = resolve(relPath);
  if (!allowNever && isNeverRead(rel)) {
    throw Object.assign(new Error(`ممنوع أقرا ${rel} — ملفات أسرار أو جلسات مش بتتقري`), { code: 'NEVER_READ' });
  }
  if (!fs.existsSync(abs)) throw Object.assign(new Error(`مفيش ملف بالاسم ده: ${rel}`), { code: 'NO_FILE' });
  const st = fs.statSync(abs);
  if (st.isDirectory()) throw Object.assign(new Error(`${rel} مجلد مش ملف`), { code: 'IS_DIR' });
  if (st.size > 2 * 1024 * 1024) throw Object.assign(new Error(`${rel} كبير أوي (${Math.round(st.size / 1024)} كيلو)`), { code: 'TOO_BIG' });
  const text = fs.readFileSync(abs, 'utf8');
  const safe = rel === '.env' ? redactEnvText(text) : redact(text);
  return { rel, abs, text: safe, rawLength: text.length, truncated: text.length > maxChars, size: st.size };
}

function tree(relPath = '', { max = 400 } = {}) {
  const { abs, rel } = resolve(String(relPath || '').trim() || '.');
  if (!fs.existsSync(abs)) throw Object.assign(new Error(`مفيش مجلد: ${rel || '.'}`), { code: 'NO_FILE' });
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= max) return;
      if (['node_modules', '.git', 'wa-auth', 'profiles'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const relFile = path.relative(ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        out.push({ path: relFile + '/', dir: true });
        walk(full);
      } else {
        out.push({ path: relFile, dir: false, size: fs.statSync(full).size });
      }
    }
  };
  walk(abs);
  return { rel: rel || '.', entries: out, truncated: out.length >= max };
}

// بحث في كود المشروع: نص أو regex، بيرجع ملف:سطر:النص.
function searchCode(pattern, { regex = false, max = 60, glob = null, maxFileBytes = 512 * 1024 } = {}) {
  const needle = String(pattern == null ? '' : pattern);
  if (!needle) throw Object.assign(new Error('لازم كلمة أو regex'), { code: 'BAD_QUERY' });
  let re = null;
  if (regex) {
    try { re = new RegExp(needle, 'i'); } catch (err) {
      throw Object.assign(new Error(`regex مش صالح: ${err.message}`), { code: 'BAD_QUERY' });
    }
  }
  const hits = [];
  const walk = (dir) => {
    if (hits.length >= max) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (hits.length >= max) return;
      if (['node_modules', '.git', 'wa-auth', 'profiles', 'output', 'logs'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|mjs|cjs|json|md|yml|yaml|sh|txt|bat)$/i.test(entry.name)) continue;
      if (glob && !rel.includes(String(glob))) continue;
      const st = fs.statSync(full);
      if (st.size > maxFileBytes) continue;
      const text = fs.readFileSync(full, 'utf8');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const hit = re ? re.test(line) : line.toLowerCase().includes(needle.toLowerCase());
        if (!hit) continue;
        hits.push({ file: rel, line: i + 1, text: redact(line.trim()).slice(0, 220) });
        if (hits.length >= max) return;
      }
    }
  };
  walk(ROOT);
  return hits;
}

module.exports = { ROOT, root, resolve, readText, tree, searchCode, isNeverRead };
