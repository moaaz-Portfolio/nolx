'use strict';
// تنفيذ الأوامر لأدوات الشغل على النفس. مش shell: قايمة أكواد مسموحة، وسيطات
// كقايمة، ومفيش رموز بتسمح بسلسلة أوامر، ومسارات محصورة في المشروع أو مجلد
// الشغل. البيئة نضيفة: أي سر بيتشال قبل ما العملية تتشغل.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const protectedPaths = require('../../../security/protected');
const { redact } = require('../../../security/redact');

const ROOT = protectedPaths.ROOT;

// الأكواد اللي أدوات الشغل ممكن تشغلها. مفيش sh ولا bash ولا curl.
const BINARIES = ['node', 'npm', 'git', 'tar', 'python3', 'python', 'pdftotext', 'pdftoppm', 'tesseract', 'ffprobe'];

// رموز بتخلي أي أداة تتفسر كسلسلة أوامر أو تحويل ملفات.
const FORBIDDEN = /[|&;><`$\n\r]/;

function guardError(message, code) {
  return Object.assign(new Error(message), { code });
}

function which(bin) {
  if (!BINARIES.includes(bin)) throw guardError(`الأمر ${bin} مش مسموح. المسموح: ${BINARIES.join(', ')}`, 'BIN_NOT_ALLOWED');
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, bin + ext);
      try {
        if (fs.existsSync(full)) return full;
      } catch (_) { /* أكمل */ }
    }
  }
  throw guardError(`مش لاقي ${bin} على الجهاز`, 'BIN_MISSING');
}

function insideRoot(abs) {
  const rel = path.relative(ROOT, abs);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

// فحص وسيطة واحدة: ممنوع أي رمز سلسلة، وممنوع مسار بيخرج من المشروع.
function checkArg(arg, cwdAbs) {
  const value = String(arg);
  if (FORBIDDEN.test(value)) throw guardError(`الوسيطة فيها رمز ممنوع: ${value}`, 'BAD_ARG');
  if (value.length > 2000) throw guardError('الوسيطة طويلة أوي', 'BAD_ARG');
  const looksPath = value.startsWith('/') || value.startsWith('~') || value.startsWith('../') || value.startsWith('..\\');
  if (looksPath) {
    const abs = path.resolve(cwdAbs, value);
    if (!insideRoot(abs)) throw guardError(`مسار خارج المشروع: ${value}`, 'PATH_ESCAPE');
  }
}

function cleanEnv(extra = {}) {
  const keep = ['PATH', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'PYTHONIOENCODING', 'NODE_PATH', 'NODE_OPTIONS', 'CI', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.PYTHONIOENCODING = 'utf-8';
  // git من غير أي مساعدة تفاعلية ومن غير سؤال بيانات دخول
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return { ...env, ...extra };
}

function run(bin, args = [], opts = {}) {
  const cwdAbs = path.resolve(ROOT, opts.cwd || '.');
  if (!insideRoot(cwdAbs)) return Promise.reject(guardError(`مجلد الشغل خارج المشروع: ${opts.cwd}`, 'PATH_ESCAPE'));
  const timeoutMs = Number(opts.timeoutMs || 60000);
  const maxOutput = Number(opts.maxOutput || 20000);
  let exe;
  try {
    exe = which(bin);
    for (const a of args) checkArg(a, cwdAbs);
  } catch (err) {
    return Promise.reject(err);
  }
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const started = Date.now();
    let child;
    try {
      child = spawn(exe, args.map(String), { cwd: cwdAbs, env: cleanEnv(opts.env), shell: false, windowsHide: true });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: `مقدرتش أشغّل ${bin}: ${err.message}`, timedOut, ms: 0 });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) { /* سبق */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { if (stdout.length < maxOutput * 2) stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (stderr.length < maxOutput * 2) stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: redact(stdout).slice(0, maxOutput), stderr: redact(stderr + '\n' + err.message).slice(0, maxOutput), timedOut, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: redact(stdout).slice(0, maxOutput),
        stderr: redact(stderr).slice(0, maxOutput),
        timedOut,
        ms: Date.now() - started
      });
    });
  });
}

function format(res, { max = 4000 } = {}) {
  const parts = [`exit: ${res.code}${res.timedOut ? ' (اتقطع بالمهلة)' : ''} في ${res.ms}ms`];
  if (res.stdout) parts.push(res.stdout.slice(0, max));
  if (res.stderr) parts.push(`stderr: ${res.stderr.slice(0, max)}`);
  return parts.join('\n');
}

module.exports = { run, format, which, checkArg, insideRoot, BINARIES, guardError };
