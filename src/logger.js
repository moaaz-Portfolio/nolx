'use strict';
const fs = require('fs');
const path = require('path');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function redact(value) {
  let s = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof s !== 'string') s = String(value);
  // توكنات ومفاتيح شائعة الشكل
  s = s.replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED_BOT_TOKEN]');
  s = s.replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_API_KEY]');
  s = s.replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_API_KEY]');
  s = s.replace(/\bgsk_[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_API_KEY]');
  for (const envKey of ['TELEGRAM_BOT_TOKEN', 'MODEL_API_KEY', 'DEEPSEEK_API_KEY']) {
    const v = process.env[envKey];
    if (v && v.length > 6) s = s.split(v).join('[REDACTED]');
  }
  return s;
}

function createLogger(opts = {}) {
  const level = LEVELS[opts.level] === undefined ? LEVELS.info : LEVELS[opts.level];
  const dir = opts.dir;
  let stream = null;
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const name = `agent-${new Date().toISOString().slice(0, 10)}.log`;
      stream = fs.createWriteStream(path.join(dir, name), { flags: 'a' });
    } catch (_) { stream = null; }
  }
  const write = (lvl, args) => {
    if (LEVELS[lvl] > level) return;
    const line = `[${new Date().toISOString()}] ${lvl.toUpperCase()} ${args.map(redact).join(' ')}`;
    if (stream) stream.write(redact(line) + '\n');
    const out = lvl === 'error' ? console.error : lvl === 'warn' ? console.warn : console.log;
    out(line);
  };
  return {
    error: (...a) => write('error', a),
    warn: (...a) => write('warn', a),
    info: (...a) => write('info', a),
    debug: (...a) => write('debug', a),
    close: () => { if (stream) stream.end(); }
  };
}

module.exports = { createLogger, redact };
