'use strict';
// مدير المتصفح. patchright (نسخة Playwright معدّلة عشان تشيل بصمة الأتمتة) مع كروم
// الحقيقي اللي على الجهاز، وشاشة ظاهرة. البروفايل دائم، يعني تسجل دخول بإيدك مرة
// والأيجنت بيكمّل على نفس الجلسة.
//
// عزل الشاتات: المتصفح واحد (البروفايل والكوكيز بتوع صاحب الحساب، وتسجيل
// الدخول بيحصل مرة واحدة)، لكن **الصفحة** ملك الشات اللي فتحها. الشات التاني
// بياخد صفحة جديدة فاضية، مش صفحة الشات الأول. ده الفرق اللي كان ناقص: قبل
// كده كان فيه جلسة واحدة اسمها default لكل الشاتات، فصفحة فتحها في واتساب
// كانت هي نفسها اللي بيقراها في تليجرام.
//
// الصفحة اللي مالهاش صاحب (فتحها حد من برّه، أو التاب الابتدائي بتاع البروفايل)
// بتفضل بلا مفتاح، ومحدش يقدر يقراها. الفشل مقفول: مش بنخمن صاحبها.
//
// قواعد مهمة من بحث ديسمبر 2026:
// - channel: 'chrome' مش Chromium المبندل
// - headless: false — المخفي بيتكشف بسهولة (1 من 12 ضد 7 من 12)
// - ممنوع تحط userAgent مخصص: patchright بيشيل بصمته لوحده، والـUA المكتوب بإيدك بيلغيها
const fs = require('fs');
const path = require('path');
const { DEFAULT_SCOPE } = require('../state/chat-state');

const browsers = new Map();      // profile -> { profile, context, engine, dir, closed }
const pageOwner = new WeakMap(); // page -> scope (الصفحة ملك مين)
const activePage = new Map();    // scope -> الصفحة النشطة في الشات ده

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

function profileOf(config) {
  return String((config && config.browser && config.browser.defaultSession) || DEFAULT_SCOPE);
}

function scopeKey(scope) {
  const s = String(scope == null ? '' : scope).trim();
  return s || DEFAULT_SCOPE;
}

function isClosed(page) {
  try { return !page || page.isClosed(); } catch (_) { return true; }
}

// البروفايل واحد لكل التشغيل: الكوكيز وتسجيل الدخول بتوع صاحب الحساب.
// لو المتصفح اتقفل، بنفتحه تاني مرة واحدة.
async function ensureBrowser(config, logger) {
  const profile = profileOf(config);
  const existing = browsers.get(profile);
  if (existing && !existing.closed) return existing;

  const engine = loadEngine(config, logger);
  const dir = path.join(config.browser.sessionsDir, profile);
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

  const browser = { profile, context, engine: engine.name, dir, closed: false };
  browsers.set(profile, browser);

  context.on('close', () => {
    browser.closed = true;
    if (browsers.get(profile) === browser) browsers.delete(profile);
    for (const [scope, page] of [...activePage.entries()]) {
      if (isClosed(page)) activePage.delete(scope);
    }
  });

  // التاب اللي بيتفتح من تاب شات (تسجيل دخول، دفع) ملك نفس الشات. التاب اللي
  // مالهوش فاتح معروف بيفضل بلا مفتاح، ومحدش يقدر يوصله.
  // opener() بيرجع Promise في النسخ الجديدة من playwright، فبنستنى النتيجة
  // بدل ما ناخد الـPromise نفسه ونحسب إن التاب مالوش صاحب.
  context.on('page', (page) => {
    Promise.resolve()
      .then(() => (typeof page.opener === 'function' ? page.opener() : null))
      .then((opener) => {
        const scope = opener ? pageOwner.get(opener) : null;
        if (scope) pageOwner.set(page, scope);
      })
      .catch(() => {});
  });

  if (logger) logger.info(`browser: بروفايل "${profile}" فتح (${engine.name}, headless=${opts.headless}, channel=${opts.channel || 'bundled'})`);
  return browser;
}

// جلسة الشات: بترجع الصفحة النشطة بتاعة الشات ده، وبتفتح واحدة جديدة لو
// الشات مالوش صفحة (أول مرة، أو الصفحة اتقفلت). مش بتلمس صفحة شات تاني.
async function getSession(config, logger, scope) {
  const key = scopeKey(scope);
  const browser = await ensureBrowser(config, logger);

  let page = activePage.get(key);
  if (isClosed(page)) page = null;

  if (!page) {
    page = await browser.context.newPage();
    pageOwner.set(page, key);
    page.on('close', () => {
      if (activePage.get(key) === page) activePage.delete(key);
    });
  }
  activePage.set(key, page);

  return { name: key, scope: key, context: browser.context, page, engine: browser.engine, dir: browser.dir, closed: false };
}

// كل تابات الشات ده، والنشط في الأول. تابات الشاتات التانية مش بتظهر هنا.
function pagesOf(scope) {
  const key = scopeKey(scope);
  const browser = [...browsers.values()].find((b) => !b.closed);
  if (!browser) return [];
  const mine = browser.context.pages().filter((p) => !isClosed(p) && pageOwner.get(p) === key);
  const act = activePage.get(key);
  if (act && mine.includes(act)) return [act, ...mine.filter((p) => p !== act)];
  return mine;
}

// التبديل بين التابات: التاب لازم يكون ملك الشات ده، وإلا رفض.
function setActive(scope, page) {
  const key = scopeKey(scope);
  if (!page || pageOwner.get(page) !== key) {
    const err = new Error(`التاب ده مش بتاع الشات ده ("${key}").`);
    err.code = 'CROSS_CHAT_ACCESS';
    err.currentScope = key;
    err.requestedScope = pageOwner.get(page) || '(بلا مفتاح)';
    throw err;
  }
  activePage.set(key, page);
  return page;
}

// قفل متصفح الشات ده بس: كل تاباته بتتقفل، وبروفايل الشاتات التانية زي ما هو.
async function closeSession(scope) {
  const key = scopeKey(scope);
  const pages = pagesOf(key);
  let closed = 0;
  for (const page of pages) {
    try { await page.close(); closed++; } catch (_) {}
  }
  activePage.delete(key);
  return closed > 0;
}

async function closeAll() {
  for (const [profile, browser] of [...browsers]) {
    try { await browser.context.close(); } catch (_) {}
    browser.closed = true;
    browsers.delete(profile);
  }
  activePage.clear();
}

function listSessions() {
  return [...activePage.keys()];
}

process.on('exit', () => { /* المتصفح بيتقفل مع العملية */ });
process.on('SIGINT', async () => { await closeAll(); process.exit(0); });

module.exports = { getSession, pagesOf, setActive, closeSession, closeAll, listSessions, loadEngine, scopeKey };
