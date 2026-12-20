'use strict';
// git من جوه البوت. كل أمر هنا مبني بالكود، مش جاي من الموديل، والموديل بيبعت
// بس اسم فرع أو رسالة كوميت أو مسار ملف (والمسار بيمر على بوابة الملفات المحمية).
const exec = require('./exec');
const protectedPaths = require('../../../security/protected');

const BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;

function branchName(name) {
  const value = String(name || '').trim();
  if (!BRANCH_RE.test(value) || value.includes('..') || value.startsWith('-') || value.startsWith('/') || value.endsWith('/')) {
    throw exec.guardError(`اسم فرع مش صالح: ${name}`, 'BAD_BRANCH');
  }
  return value;
}

async function git(args, opts = {}) {
  const res = await exec.run('git', args, { timeoutMs: opts.timeoutMs || 60000, maxOutput: opts.maxOutput || 40000, cwd: '.' });
  if (res.code !== 0 && !opts.allowFail) {
    throw Object.assign(new Error(`git ${args.join(' ')} فشل (${res.code}): ${(res.stderr || res.stdout).slice(0, 400)}`), { code: 'GIT_FAILED' });
  }
  return res;
}

async function currentBranch() {
  const res = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
  return (res.stdout || '').trim() || '(unknown)';
}

async function status() {
  const res = await git(['status', '--short', '--branch'], { allowFail: true });
  return res.stdout.trim();
}

async function log(limit = 10) {
  const n = Math.max(1, Math.min(50, Number(limit) || 10));
  // فاصل %x1f (US) بدل | — الوسيطة فيها رموز ممنوعة في تنفيذ الأوامر
  const res = await git(['log', `-${n}`, '--pretty=format:%h%x1f%ad%x1f%s', '--date=short'], { allowFail: true });
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [hash, date, subject] = line.split('\u001f');
    return { hash, date, subject };
  });
}

async function diffFile(relPath, { staged = false } = {}) {
  const args = ['diff', ...(staged ? ['--cached'] : []), '--', relPath];
  const res = await git(args, { allowFail: true });
  return res.stdout;
}

async function diffStat() {
  const res = await git(['diff', '--stat'], { allowFail: true });
  return res.stdout.trim();
}

async function listBranches() {
  const res = await git(['branch', '--list', '--format=%(refname:short)'], { allowFail: true });
  return res.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

async function createBranch(name) {
  const branch = branchName(name);
  const existing = await listBranches();
  if (existing.includes(branch)) {
    const res = await git(['checkout', branch], { allowFail: true });
    return { branch, created: false, output: (res.stdout + res.stderr).trim() };
  }
  const res = await git(['checkout', '-b', branch]);
  return { branch, created: true, output: (res.stdout + res.stderr).trim() };
}

async function stage(paths) {
  const safe = [];
  for (const p of paths) {
    const { rel } = protectedPaths.assertWritable(p);
    safe.push(rel);
  }
  if (!safe.length) throw exec.guardError('مفيش ملفات تتضاف', 'NO_PATHS');
  const res = await git(['add', '--', ...safe]);
  return { staged: safe, output: (res.stdout + res.stderr).trim() };
}

async function commit(message) {
  const msg = String(message || '').trim();
  if (msg.length < 5) throw exec.guardError('رسالة الكوميت قصيرة أوي (٥ حروف على الأقل)', 'BAD_MESSAGE');
  if (msg.length > 500) throw exec.guardError('رسالة الكوميت طويلة أوي', 'BAD_MESSAGE');
  const env = {
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'nolx',
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'nolx@localhost',
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || process.env.GIT_AUTHOR_NAME || 'nolx',
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || process.env.GIT_AUTHOR_EMAIL || 'nolx@localhost'
  };
  const res = await exec.run('git', ['commit', '-m', msg], { timeoutMs: 60000, env });
  if (res.code !== 0) throw Object.assign(new Error(`الكوميت فشل: ${(res.stderr || res.stdout).slice(0, 400)}`), { code: 'GIT_FAILED' });
  const head = await git(['rev-parse', '--short', 'HEAD'], { allowFail: true });
  return { commit: (head.stdout || '').trim(), output: (res.stdout || '').trim() };
}

// رجوع ملف لحالته في HEAD. المسار بيمر على بوابة الملفات المحمية الأول.
async function restoreFile(relPath) {
  const { rel } = protectedPaths.assertWritable(relPath);
  const res = await git(['checkout', '--', rel], { allowFail: true });
  return { file: rel, ok: res.code === 0, output: (res.stdout + res.stderr).trim() };
}

async function showHead(relPath) {
  const res = await git(['show', `HEAD:${relPath}`], { allowFail: true });
  return res.code === 0 ? res.stdout : null;
}

module.exports = { git, status, log, diffFile, diffStat, listBranches, createBranch, stage, commit, restoreFile, currentBranch, showHead, branchName };
