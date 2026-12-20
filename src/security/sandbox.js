'use strict';
// تنفيذ أوامر وكود في مجلد محدد، بمهلة، وبحد للمخرجات. مش sandbox على مستوى نظام
// التشغيل (ده مستحيل على ويندوز من غير حساب منفصل أو VM) — بس بيمنع الخروج من
// المجلد المخصص، وبيقطع أي عملية بتعدي الوقت، وبيشيل أي أسرار من البيئة.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolveSafe(root, relPath) {
  const target = path.resolve(root, String(relPath || ''));
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    const err = new Error(`المسار خارج المجلد المسموح: ${relPath}`);
    err.code = 'PATH_ESCAPE';
    throw err;
  }
  return target;
}

function cleanEnv() {
  const keep = ['PATH', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'PYTHONIOENCODING', 'NODE_PATH'];
  const env = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

function runProcess(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 30000;
  const maxOutput = opts.maxOutput || 8000;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: cleanEnv(),
        shell: false,
        windowsHide: true
      });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: `مقدرتش أشغل الأمر: ${err.message}`, timedOut: false });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < maxOutput * 2) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < maxOutput * 2) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + `\n${err.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: stdout.slice(0, maxOutput),
        stderr: stderr.slice(0, maxOutput),
        timedOut
      });
    });
  });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { resolveSafe, runProcess, ensureDir, cleanEnv };
