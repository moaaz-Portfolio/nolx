'use strict';
// مساحة الشغل بتاعة المشروع: الاسم والمجلد بيتحسبوا هنا بالكود.
//
// الموديل بيقول اسم مشروع، والاسم ده بيتحول لـslug بحروف لاتينية صغيرة
// وأرقام وشرطات بس. مفيش مسار بييجي من الموديل في أي أداة: لو الاسم فيه
// «/» أو «..» أو «:» أو أي حاجة تانية، الـslug مابيشيلهاش، والمجلد بيفضل
// جوه output/sites. وكل مسار ملف جوه المشروع بيتحل بـresolveSafe قبل أي كتابة.
//
// الحدود قبل الكتابة، مش بعدها: كل الملفات بتتحقق وبتتحسب أحجامها الأول، ولو
// أي ملف تعدى السقف مفيش ملف واحد بيتكتب. مشروع نصفي أسوأ من رفض واضح.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveSafe, ensureDir } = require('../security/sandbox');
const { buildZip } = require('./zip');

const LIMITS = {
  fileBytes: 256 * 1024,        // الملف الواحد
  totalBytes: 2 * 1024 * 1024,  // النداء الواحد
  filesPerCall: 40,             // عدد الملفات في النداء
  treeEntries: 300,             // اللي بيتعرض في الشجرة
  zipBytes: 20 * 1024 * 1024    // المشروع كله لما يتزمّط
};

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

// الاسم اللي بيتحسب من كلام الموديل. أي حاجة مش [a-z0-9] بتتحول لشرطة،
// والشرطات المتكررة بتتلم. الاسم العربي كله = مفيش حروف لاتينية = اسم
// ثابت مشتق من بصمة الاسم، عشان المشروع ياخد مجلد ليه بدل ما يفشل.
function slugOf(name) {
  const raw = String(name == null ? '' : name).trim();
  const ascii = raw.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  if (ascii && SLUG_RE.test(ascii)) return ascii;
  const hash = crypto.createHash('sha256').update(raw || 'site').digest('hex').slice(0, 8);
  return `site-${hash}`;
}

// مكان المشاريع: جنب قاعدة البيانات، مش في مجلد المخرجات. على السيرفر
// قاعدة البيانات في data/ (اللي بتتحفظ في الحالة المشفرة)، فالمشاريع بتتحفظ
// معاها وبتفضل بعد ما التشغيل يخلص. على جهاز صاحب الحساب قاعدة البيانات في
// storage/ والمشاريع جنبها. لو مفيش مسار قاعدة بيانات (اختبار)، بنرجع لمجلد
// المخرجات.
function sitesRoot(config) {
  const db = config && config.storage && config.storage.db;
  const base = db ? path.dirname(db) : config.storage.output;
  return path.join(base, 'sites');
}

// مسار المشروع من الـslug. أي حاجة مش slug صالح بترمي — مش بترجع مسار.
function projectDir(config, project) {
  const slug = String(project == null ? '' : project).trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    const err = new Error(`اسم مشروع غير صالح: ${project}. استخدم الاسم اللي رجع من project_create.`);
    err.code = 'BAD_PROJECT';
    throw err;
  }
  return path.join(sitesRoot(config), slug);
}

function requireProject(config, project) {
  const dir = projectDir(config, project);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    const err = new Error(`مفيش مشروع اسمه ${project}. اعمل واحد بـproject_create الأول.`);
    err.code = 'NO_PROJECT';
    throw err;
  }
  return dir;
}

function createProject(config, name) {
  const slug = slugOf(name);
  const dir = projectDir(config, slug);
  const existed = fs.existsSync(dir);
  ensureDir(dir);
  return { slug, dir, existed };
}

function isAbsoluteLike(p) {
  const s = String(p);
  return path.isAbsolute(s) || /^[a-zA-Z]:/.test(s) || s.startsWith('/') || s.startsWith('\\') || s.startsWith('~');
}

// مسار ملف جوه المشروع. بيترفض: مسار مطلق، أو فيه جزء «..»، أو بيطلع بره
// المجلد بأي طريقة تانية.
function safeRelPath(projectRoot, relPath) {
  const raw = String(relPath == null ? '' : relPath).trim();
  if (!raw) {
    const err = new Error('مسار الملف فاضي.');
    err.code = 'BAD_PATH';
    throw err;
  }
  if (raw.length > 200) {
    const err = new Error(`مسار الملف طويل أوي: ${raw.length} حرف.`);
    err.code = 'BAD_PATH';
    throw err;
  }
  if (isAbsoluteLike(raw)) {
    const err = new Error(`مسار مطلق مرفوض: ${raw}. المسار لازم يكون نسبي جوه المشروع.`);
    err.code = 'ABSOLUTE_PATH';
    throw err;
  }
  if (raw.split(/[\\/]+/).some((seg) => seg === '..')) {
    const err = new Error(`مسار فيه «..» مرفوض: ${raw}.`);
    err.code = 'PATH_ESCAPE';
    throw err;
  }
  const target = resolveSafe(projectRoot, raw);
  if (target === path.resolve(projectRoot)) {
    const err = new Error('المسار بيشاور على مجلد المشروع نفسه، مش على ملف.');
    err.code = 'BAD_PATH';
    throw err;
  }
  return target;
}

// كتابة كذا ملف في نداء واحد. التحقق كله قبل أي كتابة.
function writeFiles(config, project, files, limits = LIMITS) {
  const dir = requireProject(config, project);
  const list = Array.isArray(files) ? files : [];
  if (!list.length) {
    const err = new Error('مفيش ملفات في النداء.');
    err.code = 'BAD_FILES';
    throw err;
  }
  if (list.length > limits.filesPerCall) {
    const err = new Error(`عدد الملفات ${list.length} أكبر من الحد ${limits.filesPerCall} في النداء الواحد.`);
    err.code = 'TOO_MANY_FILES';
    throw err;
  }
  const planned = [];
  let total = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      const err = new Error('كل ملف لازم يكون {path, content}.');
      err.code = 'BAD_FILES';
      throw err;
    }
    const target = safeRelPath(dir, item.path);
    if (typeof item.content !== 'string') {
      const err = new Error(`محتوى ${item.path} لازم يكون نص.`);
      err.code = 'BAD_FILES';
      throw err;
    }
    const bytes = Buffer.byteLength(item.content, 'utf8');
    if (bytes > limits.fileBytes) {
      const err = new Error(`${item.path}: ${bytes} بايت أكبر من حد الملف الواحد (${limits.fileBytes}).`);
      err.code = 'FILE_TOO_BIG';
      throw err;
    }
    total += bytes;
    if (total > limits.totalBytes) {
      const err = new Error(`الحجم الكلي ${total} بايت تعدى الحد ${limits.totalBytes} — مفيش ملف اتكتب.`);
      err.code = 'TOTAL_TOO_BIG';
      throw err;
    }
    planned.push({ target, rel: path.relative(dir, target).split(path.sep).join('/'), content: item.content, bytes });
  }
  for (const item of planned) {
    ensureDir(path.dirname(item.target));
    fs.writeFileSync(item.target, item.content, 'utf8');
  }
  return { dir, files: planned.map((f) => ({ path: f.rel, bytes: f.bytes })), total };
}

// الشجرة: كل الملفات بمساراتها النسبية وأحجامها. مفيش قراءة محتوى هنا.
function tree(config, project, limits = LIMITS) {
  const dir = requireProject(config, project);
  const out = [];
  let truncated = false;
  const walk = (current) => {
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (out.length >= limits.treeEntries) { truncated = true; return; }
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        out.push({ path: rel + '/', bytes: null });
        walk(full);
      } else if (entry.isFile()) {
        let size = null;
        try { size = fs.statSync(full).size; } catch (_) {}
        out.push({ path: rel, bytes: size });
      }
    }
  };
  walk(dir);
  return { dir, entries: out, truncated };
}

// المشروع كله في zip: بيتكتب في output/sites/<slug>.zip (جنب المجلد، مش جواه).
function zipProject(config, project, limits = LIMITS) {
  const dir = requireProject(config, project);
  const entries = [];
  let total = 0;
  const walk = (current) => {
    let items = [];
    try { items = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { return; }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name.startsWith('.')) continue;
      const full = path.join(current, item.name);
      if (item.isDirectory()) { walk(full); continue; }
      if (!item.isFile()) continue;
      const data = fs.readFileSync(full);
      total += data.length;
      if (total > limits.zipBytes) {
        const err = new Error(`المشروع أكبر من حد الزمطة (${limits.zipBytes} بايت) — مفيش ملف اتكتب.`);
        err.code = 'ZIP_TOO_BIG';
        throw err;
      }
      entries.push({ name: path.relative(dir, full).split(path.sep).join('/'), data });
    }
  };
  walk(dir);
  if (!entries.length) {
    const err = new Error('المشروع فاضي — مفيش حاجة تتزمّط.');
    err.code = 'EMPTY_PROJECT';
    throw err;
  }
  const buf = buildZip(entries);
  const target = path.join(sitesRoot(config), `${path.basename(dir)}.zip`);
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, buf);
  return { path: target, bytes: buf.length, files: entries.length };
}

module.exports = {
  LIMITS, SLUG_RE, slugOf, sitesRoot, projectDir, requireProject, createProject,
  safeRelPath, writeFiles, tree, zipProject, isAbsoluteLike
};
