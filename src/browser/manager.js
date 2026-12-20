'use strict';
// مدير المتصفح. patchright (نسخة Playwright معدّلة عشان تشيل بصمة الأتمتة) مع كروم
// الحقيقي اللي على الجهاز، وشاشة ظاهرة. البروفايل دائم، يعني تسجل دخول بإيدك مرة
// والأيجنت بيكمّل على نفس الجلسة.
//
// قواعد مهمة من بحث ديسمبر 2026:
// - channel: 'chrome' مش Chromium المبندل
// - headless: false — المخفي بيتكشف بسهولة (1 من 12 ضد 7 من 12)
// - ممنوع تحط userAgent مخصص: patchright بيشيل بصمته لوحده، والـUA المكتوب بإيدك بيلغيها
const fs = require('fs');
const path = require('path');

const sessions = new Map();

function loadEngine(config, logger) {
  const order = config.browser.engine === 'playwright' ? ['playwright'] : ['patchright', 'playwright'];
  for (const name of order) {
    try {
      return { name, mod: require(name) };
    } catch (err) {
      if (logger) logger.debug(`browser: ${name} مش مثبت (${err.code || err.message})`);
    }
  }
  const e = new Error('مفيش patchright ولا playwright مثبتين');
  e.code = 'BROWSER_MISSING';
  throw e;
}

async function getSession(config, logger, name = 'default') {
  const key = String(name || 'default');
  const existing = sessions.get(key);
  if (existing && !existing.closed) {
    try {
      if (existing.page && !existing.page.isClosed()) return existing;
    } catch (_) {}
  }

  const engine = loadEngine(config, logger);
  const dir = path.join(config.browser.sessionsDir, key);
  fs.mkdirSync(dir, { recursive: true });

  const opts = {
    headless: !!config.browser.headless,
    locale: config.browser.locale,
    timezoneId: config.browser.timezoneId,
    acceptDownloads: true
  };
  if (!opts.headless) opts.viewport = null; // مقاس الشباك الحقيقي
  if (config.browser.channel) opts.channel = config.browser.channel;
  if (Array.isArray(config.browser.extraArgs) && config.browser.extraArgs.length) {
    opts.args = config.browser.extraArgs.slice();
  }

  let context;
  try {
    context = await engine.mod.chromium.launchPersistentContext(dir, opts);
  } catch (err) {
    if (opts.channel) {
      logger.warn(`browser: فتح كروم بالقناة "${opts.channel}" فشل (${String(err.message).slice(0, 160)}). هجرّب Chromium المبندل.`);
      delete opts.channel;
      context = await engine.mod.chromium.launchPersistentContext(dir, opts);
    } else {
      throw err;
    }
  }

  const page = context.pages()[0] || (await context.newPage());
  const session = { name: key, context, page, engine: engine.name, dir, closed: false };
  sessions.set(key, session);

  context.on('close', () => {
    session.closed = true;
    sessions.delete(key);
  });

  if (logger) logger.info(`browser: جلسة "${key}" فتحت (${engine.name}, headless=${opts.headless}, channel=${opts.channel || 'bundled'})`);
  return session;
}

async function closeSession(name = 'default') {
  const s = sessions.get(String(name));
  if (!s) return false;
  try { await s.context.close(); } catch (_) {}
  sessions.delete(String(name));
  return true;
}

async function closeAll() {
  for (const [k, s] of sessions) {
    try { await s.context.close(); } catch (_) {}
    sessions.delete(k);
  }
}

function listSessions() {
  return [...sessions.keys()];
}

process.on('exit', () => { /* المتصفح بيتقفل مع العملية */ });
process.on('SIGINT', async () => { await closeAll(); process.exit(0); });

module.exports = { getSession, closeSession, closeAll, listSessions, loadEngine };
