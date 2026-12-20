'use strict';
// انتظار رد من صاحبك على تليجرام (سؤال أو موافقة). مفيش اعتبار للسكوت موافقة.

const pending = new Map();

function waitFor(key, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(key);
      resolve({ ok: false, reason: 'timeout' });
    }, Math.max(1000, timeoutMs));
    pending.set(key, (value) => {
      clearTimeout(timer);
      pending.delete(key);
      resolve({ ok: true, value });
    });
  });
}

function resolve(key, value) {
  const fn = pending.get(key);
  if (!fn) return false;
  fn(value);
  return true;
}

function has(key) {
  return pending.has(key);
}

function pendingKeys() {
  return [...pending.keys()];
}

module.exports = { waitFor, resolve, has, pendingKeys };
