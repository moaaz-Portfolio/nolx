'use strict';
// إعادة المحاولة مع تباعد متزايد. بتوقف عند عدد المحاولات المحدد، مش بلفّ للأبد.
async function withRetry(fn, opts = {}) {
  const attempts = Math.max(1, opts.attempts || 2);
  const baseDelay = opts.delayMs || 400;
  const backoff = opts.backoff || 2;
  let lastError = null;
  const started = Date.now();
  for (let i = 1; i <= attempts; i++) {
    try {
      const value = await fn(i);
      return { ok: true, value, attempts: i, ms: Date.now() - started };
    } catch (err) {
      lastError = err;
      if (opts.onAttempt) {
        try { opts.onAttempt(err, i, attempts); } catch (_) {}
      }
      if (opts.shouldRetry && !opts.shouldRetry(err, i)) break;
      if (i < attempts) {
        let wait = baseDelay * Math.pow(backoff, i - 1);
        if (typeof opts.delayFor === 'function') {
          try { const d = opts.delayFor(err, i); if (typeof d === 'number' && d >= 0) wait = d; } catch (_) {}
        }
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  return { ok: false, error: lastError, attempts: attempts, ms: Date.now() - started };
}

function classifyError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  if (err && err.code === 'ETIMEDOUT') return 'timeout';
  if (msg.includes('aborted') || msg.includes('timeout')) return 'timeout';
  // رسالة المهلة اللي withTimeout بيرميها بالعربي — قبل كده كانت بتتصنف "مش معروف"
  if (msg.includes('تعدى الوقت') || msg.includes('الوقت المسموح')) return 'timeout';
  if (msg.includes('401') || msg.includes('403') || msg.includes('unauthorized') || msg.includes('api key')) return 'auth';
  if (msg.includes('429') || msg.includes('rate limit')) return 'rate_limit';
  if (msg.includes('enotfound') || msg.includes('econnrefused') || msg.includes('fetch failed') || msg.includes('network')) return 'network';
  if (msg.includes('404')) return 'not_found';
  if (msg.includes('blocked') || msg.includes('captcha') || msg.includes('forbidden')) return 'blocked';
  if (msg.includes('invalid') || msg.includes('missing') || msg.includes('required')) return 'validation';
  return 'unknown';
}

module.exports = { withRetry, classifyError };
