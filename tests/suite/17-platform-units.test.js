'use strict';
// ١٧) وحدات المنصة: الأسعار، الإعدادات، جلسة واتساب، تشيك-إن النشر،
// المتابعة، واللوجر. كل حاجة هنا بيستخدمها البوت فعلاً في التشغيل.
const fs = require('fs');
const path = require('path');
const { test, buildBot, makeConfig, tmpdir, assert } = require('./harness');

const AREA = 'platform';

// ---------------------------------------------------------------- ١. الأسعار
test('الأسعار: الجدول فيه الموديلين اللي الوركفلو بيستخدمهم', async () => {
  const cfg = makeConfig();
  assert.ok(cfg.pricing.models['deepseek-flash']);
  assert.ok(cfg.pricing.models['deepseek-v4-pro']);
  assert.ok(cfg.pricing.source.startsWith('https://'));
  assert.ok(cfg.pricing.checkedAt);
}, { area: AREA });

test('الأسعار: سعر الذروة أغلى من غير الذروة', async () => {
  const cfg = makeConfig();
  const m = cfg.pricing.models['deepseek-flash'];
  assert.ok(m.peak.input > m.offPeak.input);
  assert.ok(m.peak.output > m.offPeak.output);
}, { area: AREA });

test('الأسعار: كل موديل فيه كاش هيت وأسعار إدخال وإخراج', async () => {
  const cfg = makeConfig();
  for (const [name, table] of Object.entries(cfg.pricing.models)) {
    for (const phase of ['peak', 'offPeak']) {
      for (const k of ['cacheHit', 'input', 'output']) {
        assert.ok(Number.isFinite(table[phase][k]) && table[phase][k] > 0, `${name}.${phase}.${k}`);
      }
    }
  }
}, { area: AREA });

test('التكلفة: التوكنز الكاش بتتحسب بسعر الكاش', async () => {
  const bot = buildBot();
  try {
    const usage = { prompt_tokens: 1000000, completion_tokens: 0, prompt_cache_hit_tokens: 1000000 };
    const cost = bot.cost.estimate({ model: 'deepseek-flash', usage });
    const table = bot.config.pricing.models['deepseek-flash'];
    const phase = bot.config.isPeak() ? table.peak : table.offPeak;
    assert.ok(Math.abs(cost - phase.cacheHit) < 1e-6, `التكلفة ${cost}`);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: من غير usage التكلفة صفر', async () => {
  const bot = buildBot();
  try {
    assert.strictEqual(bot.cost.estimate({ model: 'deepseek-flash', usage: null }), 0);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: totals بتجمع الطلبات والتوكنز', async () => {
  const bot = buildBot();
  try {
    bot.cost.record({ model: 'deepseek-flash', usage: { prompt_tokens: 100, completion_tokens: 50 } });
    bot.cost.record({ model: 'deepseek-flash', usage: { prompt_tokens: 200, completion_tokens: 60 } });
    const t = bot.cost.totals(new Date(Date.now() - 60000).toISOString());
    assert.strictEqual(t.requests, 2);
    assert.strictEqual(t.input, 300);
    assert.strictEqual(t.output, 110);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: التحذير بيطلع عند نسبة معينة', async () => {
  const bot = buildBot({ configOverrides: { env: { DAILY_BUDGET_USD: '0.0001', BUDGET_ALERT_AT: '0.5' } } });
  try {
    bot.cost.record({ model: 'deepseek-flash', usage: { prompt_tokens: 100000, completion_tokens: 100000 } });
    const s = bot.cost.budgetStatus();
    assert.strictEqual(s.warning, true);
    assert.strictEqual(s.exceeded, true);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الإعدادات
test('الإعدادات: القيم الافتراضية معقولة من غير .env', async () => {
  const cfg = makeConfig();
  assert.strictEqual(cfg.permissions.defaultGrant, 2);
  assert.strictEqual(cfg.limits.maxSteps, 40);
  assert.strictEqual(cfg.limits.maxToolCalls, 20);
  assert.strictEqual(cfg.shell.enabled, false);
  assert.strictEqual(cfg.python.enabled, false);
}, { area: AREA });

test('الإعدادات: القناة الافتراضية تليجرام', async () => {
  const cfg = makeConfig();
  assert.strictEqual(cfg.channels.telegram, true);
  assert.strictEqual(cfg.channels.whatsapp, false);
}, { area: AREA });

test('الإعدادات: أرقام واتساب بتتنضف من الرموز', async () => {
  const cfg = makeConfig({ env: { WA_OWNER_NUMBERS: '+20 100 000 0000, 2011-000-0000' } });
  assert.deepStrictEqual(cfg.whatsapp.ownerNumbers, ['201000000000', '20110000000']);
}, { area: AREA });

test('الإعدادات: WA_QR_FALLBACK بيفتح الصورة بس بالقيمة 1', async () => {
  assert.strictEqual(makeConfig({ env: { WA_QR_FALLBACK: '1' } }).whatsapp.qrFallback, true);
  assert.strictEqual(makeConfig({ env: { WA_QR_FALLBACK: 'true' } }).whatsapp.qrFallback, false);
}, { area: AREA });

test('الإعدادات: وضع الربط الافتراضي كود مش صورة', async () => {
  assert.strictEqual(makeConfig().whatsapp.linkMode, 'pairing');
  assert.strictEqual(makeConfig({ env: { WA_LINK_MODE: 'qr' } }).whatsapp.linkMode, 'qr');
}, { area: AREA });

test('الإعدادات: ALLOWED_HOSTS بتتقري كقايمة', async () => {
  const cfg = makeConfig({ env: { ALLOWED_HOSTS: 'a.com, b.com' } });
  assert.deepStrictEqual(cfg.security.allowedHosts, ['a.com', 'b.com']);
}, { area: AREA });

test('الإعدادات: LOGIN_ORIGINS بتتشال منها الشرطة الأخيرة', async () => {
  const cfg = makeConfig({ env: { LOGIN_ORIGINS: 'https://a.com/,https://b.com' } });
  assert.deepStrictEqual(cfg.credentials.origins, ['https://a.com', 'https://b.com']);
}, { area: AREA });

test('الإعدادات: NOTIFY_PROGRESS=0 بيقفل رسالة الحالة', async () => {
  assert.strictEqual(makeConfig({ env: { NOTIFY_PROGRESS: '0' } }).notifyProgress, false);
}, { area: AREA });

test('الإعدادات: NUDGE_ENABLED=0 بيقفل المتابعة', async () => {
  assert.strictEqual(makeConfig({ env: { NUDGE_ENABLED: '0' } }).nudge.enabled, false);
}, { area: AREA });

test('الإعدادات: JOBS_ENABLED=0 بيقفل الشغل الخلفي', async () => {
  assert.strictEqual(makeConfig({ env: { JOBS_ENABLED: '0' } }).jobs.enabled, false);
}, { area: AREA });

test('الإعدادات: نموذج القنوات المشتقة متوافق مع CHANNELS=both', async () => {
  const cfg = makeConfig({ env: { CHANNELS: 'both' } });
  assert.strictEqual(cfg.channels.telegram, true);
  assert.strictEqual(cfg.channels.whatsapp, true);
}, { area: AREA });

// ---------------------------------------------------------------- ٣. جلسة واتساب
test('واتساب: qrToPng بيكتب صورة PNG صالحة', async () => {
  const { qrToPng } = require('../../src/bot/whatsapp-auth');
  const dir = tmpdir();
  const file = path.join(dir, 'qr.png');
  await qrToPng('كود-تجريبي', file);
  const buf = fs.readFileSync(file);
  assert.strictEqual(buf.slice(1, 4).toString(), 'PNG');
  assert.ok(buf.length > 100);
}, { area: AREA });

test('واتساب: openAuthState بيعمل مجلد جلسة', async () => {
  const { openAuthState } = require('../../src/bot/whatsapp-auth');
  const dir = path.join(tmpdir(), 'wa');
  const auth = await openAuthState(dir, { info() {}, warn() {}, error() {}, debug() {} });
  assert.ok(fs.existsSync(dir));
  assert.ok(auth.state && auth.state.creds);
  if (auth.close) auth.close();
}, { area: AREA });

test('واتساب: الجلسة المحفوظة بتتقري تاني بنفس الحالة', async () => {
  const { openAuthState } = require('../../src/bot/whatsapp-auth');
  const dir = path.join(tmpdir(), 'wa');
  const a = await openAuthState(dir, { info() {}, warn() {}, error() {}, debug() {} });
  if (a.saveCreds) await a.saveCreds();
  if (a.close) a.close();
  const b = await openAuthState(dir, { info() {}, warn() {}, error() {}, debug() {} });
  assert.ok(b.state.creds);
  if (b.close) b.close();
}, { area: AREA });

// ---------------------------------------------------------------- ٤. تشيك-إن النشر
test('النشر: العنوان بيتحول لكلام عادي', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const deploy = createDeploy({ db: bot.db, config: bot.config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    assert.ok(deploy.summarise(['state: encrypt the cached state']).includes('مشفّرة'));
    assert.ok(deploy.summarise(['wa: whatsapp channel']).includes('واتساب'));
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: كوميتات الدمج والتغيير مش بتتحسب', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const deploy = createDeploy({ db: bot.db, config: bot.config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    assert.strictEqual(deploy.summarise(['Merge pull request #1', 'Revert "x"']), 'فيه تحديث جديد في البوت');
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: من غير تغييرات معروفة الرسالة بتفضل عامة', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const deploy = createDeploy({ db: bot.db, config: bot.config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    assert.ok(deploy.compose([]).includes('تحديث جديد'));
    assert.ok(deploy.compose([]).includes('اشتغل ولا لأ؟'));
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: الاقتراح بيجي من نفس التغيير', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const deploy = createDeploy({ db: bot.db, config: bot.config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    assert.ok(deploy.tryHint(['wa: whatsapp channel']).includes('واتساب'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٥. المتابعة
test('المتابعة: التهدئة بتتحفظ في قاعدة البيانات عشان تشتغل بين التشغيلات', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    nudger.markSent(new Date().toISOString());
    const second = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    assert.strictEqual(second.cooling(), true);
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: التهدئة بتنتهي بعد المدة', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    nudger.markSent(new Date(Date.now() - 10 * 3600000).toISOString());
    assert.strictEqual(nudger.cooling(), false);
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: مقفولة من الإعدادات = مفيش رسالة', async () => {
  const bot = buildBot({ configOverrides: { env: { NUDGE_ENABLED: '0' } } });
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    const loop = bot.loops.create({ chatId: '111', summary: 'ح', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), loop.id]);
    assert.strictEqual(await nudger.runStart(), null);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٦. اللوجر
test('اللوجر: بيكتب ملف وبيسجل الرسالة', async () => {
  const { createLogger } = require('../../src/logger');
  const dir = tmpdir();
  const logger = createLogger({ level: 'info', dir });
  logger.info('رسالة اختبار اللوج');
  logger.close();
  await new Promise((r) => setTimeout(r, 60));
  const files = fs.readdirSync(dir);
  assert.ok(files.length >= 1, 'مفيش ملف لوج');
  const content = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  assert.ok(content.includes('رسالة اختبار اللوج'));
}, { area: AREA });

test('اللوجر: المستوى error مبيطبعش info', async () => {
  const { createLogger } = require('../../src/logger');
  const dir = tmpdir();
  const logger = createLogger({ level: 'error', dir });
  logger.info('مش المفروض تتكتب');
  logger.error('دي تتكتب');
  logger.close();
  await new Promise((r) => setTimeout(r, 60));
  const files = fs.readdirSync(dir);
  const content = files.length ? fs.readFileSync(path.join(dir, files[0]), 'utf8') : '';
  assert.strictEqual(content.includes('مش المفروض تتكتب'), false);
  assert.ok(content.includes('دي تتكتب'));
}, { area: AREA });

test('اللوجر: بيخفي توكن تليجرام ومفتاح API', async () => {
  const { redact } = require('../../src/logger');
  const out = redact('التوكن 123456789:AAHfoo_bar-baz123456789012345678901 ومفتاح sk-abcdefghijklmno');
  assert.strictEqual(out.includes('AAHfoo'), false);
  assert.strictEqual(out.includes('sk-abcdefghijklmno'), false);
  assert.ok(out.includes('REDACTED'));
}, { area: AREA });

test('اللوجر: بيخفي قيمة المتغير اللي في البيئة', async () => {
  const { redact } = require('../../src/logger');
  const old = process.env.MODEL_API_KEY;
  process.env.MODEL_API_KEY = 'مفتاح-سري-طويل';
  try {
    assert.strictEqual(redact('المفتاح هو مفتاح-سري-طويل'), 'المفتاح هو [REDACTED]');
  } finally {
    if (old === undefined) delete process.env.MODEL_API_KEY; else process.env.MODEL_API_KEY = old;
  }
}, { area: AREA });

// ---------------------------------------------------------------- ٧. حدود التصاريح
test('التصاريح: الأداة الأعلى من التصريح بتتحول لطلب موافقة مش رفض', async () => {
  const bot = buildBot({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'x', grantLevel: 0, maxMinutes: 5 });
    const out = await bot.approvals.gate({ task, tool: { name: 'write_file', risk: 1 }, args: {}, chatId: '111' });
    assert.strictEqual(out.allowed, false);
    assert.strictEqual(out.reason, 'timeout');
  } finally { bot.close(); }
}, { area: AREA });

test('التصاريح: التصريح الكامل بيمنع أي طلب موافقة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'x', grantLevel: 3, maxMinutes: 5 });
    const out = await bot.approvals.gate({ task, tool: { name: 'write_file', risk: 3 }, args: {}, chatId: '111' });
    assert.strictEqual(out.allowed, true);
  } finally { bot.close(); }
}, { area: AREA });

test('التصاريح: الدوال المساعدة بتشتغل على قيم الحدود', async () => {
  const perms = require('../../src/security/permissions');
  assert.strictEqual(perms.requiresApproval({ risk: 0 }, 0), false);
  assert.strictEqual(perms.requiresApproval({ risk: 3 }, 2), true);
  assert.strictEqual(perms.effectiveGrant(null, { permissions: { defaultGrant: 1 } }), 1);
}, { area: AREA });
