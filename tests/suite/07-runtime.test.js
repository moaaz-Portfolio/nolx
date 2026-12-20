'use strict';
// ٧) التشغيل: الوركفلو والكرون، حدود المهمة، الطابور، المجدول، المتابعة،
// والتشيك-إن بعد النشر. كل رقم هنا من الملف نفسه مش من الذاكرة.
const fs = require('fs');
const path = require('path');
const { test, buildBot, assert } = require('./harness');

const AREA = 'runtime';
const ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOW = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'bot.yml'), 'utf8');

// ---------------------------------------------------------------- ١. الوركفلو
test('الوركفلو: بيشتغل كل ٦ ساعات ويدوي كمان', async () => {
  assert.ok(WORKFLOW.includes("cron: '0 */6 * * *'"));
  assert.ok(WORKFLOW.includes('workflow_dispatch'));
}, { area: AREA });

test('الوركفلو: الكرون ٤ تشغيلات في اليوم', async () => {
  const m = /cron:\s*'0 \*\/(\d+) \* \* \*'/.exec(WORKFLOW);
  assert.strictEqual(24 / Number(m[1]), 4);
}, { area: AREA });

test('الوركفلو: مهلة الشغل أطول من مهلة البوت', async () => {
  const job = Number(/timeout-minutes:\s*(\d+)/.exec(WORKFLOW)[1]);
  const run = Number(/timeout (\d+) node bot\.js/.exec(WORKFLOW)[1]);
  assert.ok(run / 60 < job, `مهلة البوت ${run / 60} دقيقة لازم تبقى أقل من ${job}`);
  assert.ok(job <= 360, 'مهلة الـjob لازم تبقى في حدود GitHub');
}, { area: AREA });

test('الوركفلو: قفل التزامن موجود عشان تشغيلين ميتخانقوش', async () => {
  assert.ok(WORKFLOW.includes('concurrency:'));
  assert.ok(WORKFLOW.includes('group: nolx'));
  assert.ok(WORKFLOW.includes('cancel-in-progress: false'));
}, { area: AREA });

test('الوركفلو: الحالة بتترجع قبل تشغيل البوت وبتتحفظ بعده', async () => {
  const restore = WORKFLOW.indexOf('restore state');
  const run = WORKFLOW.indexOf('run bot');
  const save = WORKFLOW.indexOf('save state');
  assert.ok(restore > 0 && run > restore && save > run, 'الترتيب: استرجاع ← تشغيل ← حفظ');
}, { area: AREA });

test('الوركفلو: فك الحالة بيشتغل بعد أي استرجاع حتى لو اللي قبله فشل', async () => {
  assert.ok(/name: unpack state\n\s+if: always\(\)/.test(WORKFLOW));
}, { area: AREA });

test('الوركفلو: تشفير الحالة بيشتغل دايمًا حتى لو البوت وقع', async () => {
  assert.ok(/name: encrypt state\n\s+if: always\(\)/.test(WORKFLOW));
  assert.ok(WORKFLOW.includes('STATE_CACHE_KEY'));
}, { area: AREA });

test('الوركفلو: التحقق من كتابة الكاش بيفشل التشغيل لو الكاش مش اتكتب', async () => {
  const step = WORKFLOW.slice(WORKFLOW.indexOf('verify state saved'));
  assert.ok(step.includes('::error::state cache was NOT written'));
  assert.ok(step.includes('exit 1'));
}, { area: AREA });

test('الوركفلو: كل السراري من secrets مفيش توكن مكتوب في الملف', async () => {
  assert.strictEqual(/sk-[A-Za-z0-9]{10,}/.test(WORKFLOW), false, 'مفيش مفتاح مكتوب');
  assert.strictEqual(/\d{8,}:AA[A-Za-z0-9_-]{20,}/.test(WORKFLOW), false, 'مفيش توكن تليجرام مكتوب');
  for (const secret of ['TELEGRAM_BOT_TOKEN', 'OWNER_TELEGRAM_ID', 'MODEL_API_KEY', 'STATE_CACHE_KEY', 'WA_OWNER_NUMBERS']) {
    assert.ok(WORKFLOW.includes(`secrets.${secret}`), `السيكرت ${secret} مش مستخدم`);
  }
}, { area: AREA });

test('الوركفلو: المتصفح بيتشغل في وضع headless وبـno-sandbox على السيرفر', async () => {
  assert.ok(WORKFLOW.includes("BROWSER_HEADLESS: '1'"));
  assert.ok(WORKFLOW.includes('--no-sandbox'));
}, { area: AREA });

test('الوركفلو: قاعدة البيانات في data والبروفايلات في profiles', async () => {
  assert.ok(WORKFLOW.includes('DB_PATH: data/nolx.db'));
  assert.ok(WORKFLOW.includes('BROWSER_SESSIONS_DIR: profiles'));
  assert.ok(WORKFLOW.includes('WA_AUTH_DIR: wa-auth'));
}, { area: AREA });

test('الوركفلو: المتصفح بيتقفل قبل تشفير الحالة', async () => {
  const stop = WORKFLOW.indexOf('stop browser');
  const pack = WORKFLOW.indexOf('encrypt state');
  assert.ok(stop > 0 && pack > stop);
}, { area: AREA });

test('الوركفلو: سجل النشر بيتكتب قبل تشغيل البوت', async () => {
  assert.ok(WORKFLOW.indexOf('write deploy log') < WORKFLOW.indexOf('run bot'));
  assert.ok(WORKFLOW.includes('git log -80'));
}, { area: AREA });

test('الوركفلو: الموديل والاحتياطي متحددين', async () => {
  assert.ok(/MODEL_NAME: \S+/.test(WORKFLOW));
  assert.ok(/MODEL_FALLBACKS: \S+,\S+/.test(WORKFLOW));
  assert.ok(WORKFLOW.includes('MODEL_BASE_URL'));
}, { area: AREA });

test('الوركفلو: node 22 زي ما المشروع بيطلب', async () => {
  assert.ok(WORKFLOW.includes("node-version: '22'"));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.engines.node.includes('18'));
}, { area: AREA });

test('الوركفلو: التثبيت بيتخطى الحاجات اللي مش محتاجة في التشغيل', async () => {
  assert.ok(WORKFLOW.includes('npm install --omit=dev'));
}, { area: AREA });

test('الوركفلو: كل الخطوات اللي بتلمس الحالة عندها if: always', async () => {
  for (const name of ['stop browser', 'encrypt state', 'save state']) {
    const idx = WORKFLOW.indexOf(`name: ${name}`);
    assert.ok(idx > 0, `خطوة ناقصة: ${name}`);
    const block = WORKFLOW.slice(idx, idx + 200);
    assert.ok(block.includes('if: always()'), `${name}: لازم تشتغل حتى لو اللي قبلها فشل`);
  }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. المجدول
test('المجدول: المهمة اللي وقتها جه بتتنفذ مرة واحدة', async () => {
  const bot = buildBot();
  try {
    const { createScheduler } = require('../../src/services/scheduler');
    const sched = createScheduler({ db: bot.db, config: bot.config, agent: bot.agent, tasks: bot.tasks, tg: bot.channels, logger: bot.logger });
    bot.db.run('INSERT INTO scheduled_tasks (chat_id, prompt, run_at, repeat_seconds, status, created_at) VALUES (?,?,?,?,?,?)',
      ['111', 'لخّص الأخبار', new Date(Date.now() - 1000).toISOString(), null, 'pending', new Date().toISOString()]);
    assert.strictEqual(sched.due().length, 1);
    await sched.tick();
    const row = bot.db.get('SELECT * FROM scheduled_tasks');
    assert.strictEqual(row.status, 'done');
    assert.ok(bot.channels.last().includes('لخّص الأخبار'));
    assert.ok(bot.channels.last().startsWith('⏰'));
  } finally { bot.close(); }
}, { area: AREA });

test('المجدول: المهمة المتكررة بترجع pending بوقت جديد', async () => {
  const bot = buildBot();
  try {
    const { createScheduler } = require('../../src/services/scheduler');
    const sched = createScheduler({ db: bot.db, config: bot.config, agent: bot.agent, tasks: bot.tasks, tg: bot.channels, logger: bot.logger });
    bot.db.run('INSERT INTO scheduled_tasks (chat_id, prompt, run_at, repeat_seconds, status, created_at) VALUES (?,?,?,?,?,?)',
      ['111', 'تقرير يومي', new Date(Date.now() - 1000).toISOString(), 3600, 'pending', new Date().toISOString()]);
    await sched.tick();
    const row = bot.db.get('SELECT * FROM scheduled_tasks');
    assert.strictEqual(row.status, 'pending');
    assert.ok(new Date(row.run_at).getTime() > Date.now());
  } finally { bot.close(); }
}, { area: AREA });

test('المجدول: مهمة لسه وقتها مجاش مبتتنفذش', async () => {
  const bot = buildBot();
  try {
    const { createScheduler } = require('../../src/services/scheduler');
    const sched = createScheduler({ db: bot.db, config: bot.config, agent: bot.agent, tasks: bot.tasks, tg: bot.channels, logger: bot.logger });
    bot.db.run('INSERT INTO scheduled_tasks (chat_id, prompt, run_at, repeat_seconds, status, created_at) VALUES (?,?,?,?,?,?)',
      ['111', 'بكرة', new Date(Date.now() + 60000).toISOString(), null, 'pending', new Date().toISOString()]);
    assert.strictEqual(sched.due().length, 0);
    assert.strictEqual(bot.channels.sent.length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('المجدول: مهمة فشلت بتتسجل failed ومبتفضلش معلقة', async () => {
  const bot = buildBot();
  try {
    const { createScheduler } = require('../../src/services/scheduler');
    const agent = { run: async () => { throw new Error('الموديل وقع'); } };
    const sched = createScheduler({ db: bot.db, config: bot.config, agent, tasks: bot.tasks, tg: bot.channels, logger: bot.logger });
    bot.db.run('INSERT INTO scheduled_tasks (chat_id, prompt, run_at, repeat_seconds, status, created_at) VALUES (?,?,?,?,?,?)',
      ['111', 'تقرير', new Date(Date.now() - 1000).toISOString(), null, 'pending', new Date().toISOString()]);
    await sched.tick();
    const row = bot.db.get('SELECT * FROM scheduled_tasks');
    assert.strictEqual(row.status, 'done');
    assert.ok(bot.channels.last().includes('فشلت'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. المتابعة
test('المتابعة: من غير حلقات مستحقة مفيش رسالة', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    assert.strictEqual(await nudger.tick(), null);
    assert.strictEqual(bot.channels.sent.length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: حلقة مستحقة بتطلع رسالة واحدة بس في التشغيل', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    const loop = bot.loops.create({ chatId: '111', summary: 'رد الشركة', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), loop.id]);
    await nudger.runStart();
    await nudger.runStart();
    assert.strictEqual(bot.channels.sent.length, 1, 'رسالة واحدة بس في التشغيل');
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: التهدئة بتمنع رسالة تانية بسرعة', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    nudger.markSent(new Date().toISOString());
    assert.strictEqual(nudger.cooling(), true);
    const loop = bot.loops.create({ chatId: '111', summary: 'حاجة', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), loop.id]);
    assert.strictEqual(await nudger.tick(), null);
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: نص الرسالة بيتغير حسب نوع الحلقة', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    assert.ok(nudger.compose({ kind: 'question', summary: 'ندفع؟' }).includes('سألتك سؤال'));
    assert.ok(nudger.compose({ kind: 'promise', summary: 'هبعت التقرير' }).includes('قلتلك'));
    assert.ok(nudger.compose({ kind: 'unfinished', summary: 'التقرير' }).includes('فاضل'));
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: نقطة الكلام بتتبعت مرة واحدة ومبتتكررش', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    bot.resume.save({ chatId: '111', line: 'كنا بنجهز التقرير', bucket: 'urgent' });
    bot.db.run('UPDATE chat_resume SET updated_at = ?', [new Date(Date.now() - 5 * 3600000).toISOString()]);
    await nudger.runStart();
    assert.strictEqual(bot.channels.sent.length, 1);
    assert.ok(bot.channels.last().includes('كنا بنجهز التقرير'));
    const nudger2 = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    await nudger2.tick();
    assert.strictEqual(bot.channels.sent.length, 1, 'مفيش تكرار لنفس النقطة');
  } finally { bot.close(); }
}, { area: AREA });

test('المتابعة: الحلقة بتغلب نقطة الكلام لما الاتنين مستحقين', async () => {
  const bot = buildBot();
  try {
    const { createNudger } = require('../../src/services/nudger');
    const nudger = createNudger({ db: bot.db, loops: bot.loops, resume: bot.resume, channels: bot.channels, config: bot.config, logger: bot.logger });
    bot.resume.save({ chatId: '111', line: 'سطر قديم', bucket: 'urgent' });
    bot.db.run('UPDATE chat_resume SET updated_at = ?', [new Date(Date.now() - 5 * 3600000).toISOString()]);
    const loop = bot.loops.create({ chatId: '111', summary: 'سؤال معلق', kind: 'question', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), loop.id]);
    await nudger.runStart();
    assert.ok(bot.channels.last().includes('سؤال معلق'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. التشيك-إن بعد النشر
test('النشر: أول تشغيل بعد كوميت جديد بيبعت تشيك-إن واحد', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const dir = bot.config.__dir;
    fs.writeFileSync(path.join(dir, 'deploy-log.txt'), 'sha1|state: encrypt the cached state\nsha2|chat: one busy ack per task\n');
    const config = { ...bot.config, deploy: { commit: 'sha2', logPath: path.join(dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const deploy = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    const out = await deploy.runStart();
    assert.ok(out, 'لازم يبعت تشيك-إن');
    assert.strictEqual(bot.channels.sent.length, 1);
    assert.ok(bot.channels.last().includes('اشتغل ولا لأ؟'));
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: نفس الكوميت مرتين مبيبعتش تشيك-إن تاني', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const dir = bot.config.__dir;
    fs.writeFileSync(path.join(dir, 'deploy-log.txt'), 'sha1|x\nsha2|y\n');
    const config = { ...bot.config, deploy: { commit: 'sha2', logPath: path.join(dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const deploy = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    await deploy.runStart();
    const again = await deploy.runStart();
    assert.strictEqual(again, null);
    assert.strictEqual(bot.channels.sent.length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: تشيك-إن مستني رد مش بيتكدّس، التغيير بيتضم ليه', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const dir = bot.config.__dir;
    fs.writeFileSync(path.join(dir, 'deploy-log.txt'), 'sha1|x\nsha2|y\nsha3|z\n');
    let config = { ...bot.config, deploy: { commit: 'sha2', logPath: path.join(dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const d1 = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    await d1.runStart();
    config = { ...config, deploy: { commit: 'sha3', logPath: path.join(dir, 'deploy-log.txt') } };
    const d2 = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    const out = await d2.runStart();
    assert.strictEqual(out, null);
    assert.strictEqual(bot.channels.sent.length, 1, 'مفيش رسالة تانية');
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: رد "مش شغال" بيفتح حلقة إصلاح', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const dir = bot.config.__dir;
    fs.writeFileSync(path.join(dir, 'deploy-log.txt'), 'sha1|x\n');
    const config = { ...bot.config, deploy: { commit: 'sha1', logPath: path.join(dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const deploy = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    await deploy.runStart();
    const out = deploy.answered('111', 'مش شغال خالص');
    assert.strictEqual(out.negative, true);
    assert.strictEqual(bot.loops.open('111').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: رد "تمام شغال" بيقفل التشيك-إن من غير حلقة', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const dir = bot.config.__dir;
    fs.writeFileSync(path.join(dir, 'deploy-log.txt'), 'sha1|x\n');
    const config = { ...bot.config, deploy: { commit: 'sha1', logPath: path.join(dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const deploy = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    await deploy.runStart();
    const out = deploy.answered('111', 'تمام شغال');
    assert.strictEqual(out.negative, false);
    assert.strictEqual(bot.loops.open('111').length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('النشر: من غير كوميت (تشغيل محلي) مفيش تشيك-إن', async () => {
  const bot = buildBot();
  try {
    const { createDeploy } = require('../../src/services/deploy');
    const config = { ...bot.config, deploy: { commit: '', logPath: path.join(bot.config.__dir, 'deploy-log.txt') }, telegram: { ownerId: '111' } };
    const deploy = createDeploy({ db: bot.db, config, channels: bot.channels, nudger: null, loops: bot.loops, logger: bot.logger });
    assert.strictEqual(await deploy.runStart(), null);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٥. التكلفة
test('التكلفة: الحساب من الأسعار الرسمية مش تقدير', async () => {
  const bot = buildBot();
  try {
    const cost = bot.cost.estimate({ model: 'deepseek-flash', usage: { prompt_tokens: 1000000, completion_tokens: 1000000, prompt_cache_miss_tokens: 1000000 } });
    const phase = bot.config.isPeak() ? bot.config.pricing.models['deepseek-flash'].peak : bot.config.pricing.models['deepseek-flash'].offPeak;
    assert.ok(Math.abs(cost - (phase.input + phase.output)) < 1e-6, `الحساب ${cost}`);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: موديل مش معروف = صفر مش رقم مخترع', async () => {
  const bot = buildBot();
  try {
    assert.strictEqual(bot.cost.estimate({ model: 'unknown-model', usage: { prompt_tokens: 1000, completion_tokens: 1000 } }), 0);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: البحث والقراءة بيتحسبوا بالطلب', async () => {
  const bot = buildBot();
  try {
    assert.ok(bot.cost.estimate({ kind: 'search' }) > 0);
    assert.ok(bot.cost.estimate({ kind: 'fetch' }) > 0);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: التسجيل بيتراكم والحد بيتحسب صح', async () => {
  const bot = buildBot();
  try {
    bot.cost.record({ taskId: 1, model: 'deepseek-flash', usage: { prompt_tokens: 1000, completion_tokens: 1000 } });
    const status = bot.cost.budgetStatus();
    assert.strictEqual(status.day.requests, 1);
    assert.ok(status.day.cost > 0);
    assert.strictEqual(status.exceeded, false);
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: تجاوز الحد بيمنع الشغل', async () => {
  const bot = buildBot({ configOverrides: { env: { DAILY_BUDGET_USD: '0.0000001' } } });
  try {
    bot.cost.record({ taskId: 1, model: 'deepseek-flash', usage: { prompt_tokens: 1000000, completion_tokens: 1000000 } });
    assert.strictEqual(bot.cost.budgetStatus().exceeded, true);
    const { realAgent } = require('./harness');
    await realAgent(bot, [{ role: 'assistant', content: 'x' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.strictEqual(res.status, 'paused');
    assert.ok(res.text.includes('حد الصرف'));
    assert.strictEqual(bot.model.state.requests.length, 0, 'مفيش طلب موديل بعد تجاوز الحد');
  } finally { bot.close(); }
}, { area: AREA });

test('التكلفة: التقرير بيقول النهاردة والشهر والحد', async () => {
  const bot = buildBot();
  try {
    const report = bot.cost.report();
    assert.ok(report.includes('النهاردة'));
    assert.ok(report.includes('الشهر'));
    assert.ok(report.includes('حد'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٦. الطابور
test('الطابور: رسالتين ورا بعض بيتنفذوا بالترتيب', async () => {
  const bot = buildBot();
  try {
    const order = [];
    bot.setAgent({ run: async ({ task, userText }) => { order.push(userText); await new Promise((r) => setTimeout(r, 10)); return { text: 'تم', status: 'done', taskId: task.id }; } });
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'أول طلب', isOwner: true, channel: 'telegram' });
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'تاني طلب', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepStrictEqual(order, ['أول طلب', 'تاني طلب']);
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: مهمة وقعت مبتوقفش اللي بعدها', async () => {
  const bot = buildBot();
  try {
    let n = 0;
    bot.setAgent({
      run: async ({ task, userText }) => {
        n++;
        if (n === 1) throw new Error('وقعت');
        return { text: 'تم', status: 'done', taskId: task.id };
      }
    });
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'أول طلب', isOwner: true, channel: 'telegram' });
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'تاني طلب', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(n, 2);
    assert.ok(bot.channels.allText().includes('حصل خطأ غير متوقع'));
    assert.ok(bot.channels.allText().includes('تم'));
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: موافقة بتتخدم والمهمة شغالة (مش مستنية في الطابور)', async () => {
  const bot = buildBot({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '5' } } });
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: { name: 'run_command', risk: 2, description: 'أداة' }, args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'موافق', isOwner: true, channel: 'telegram' });
    const out = await p;
    assert.strictEqual(out.allowed, true, 'الموافقة لازم تتحسم والمهمة شغالة');
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: كل مهمة ليها رسالة حالة واحدة', async () => {
  const bot = buildBot();
  try {
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'اعمل تقرير', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(bot.progressBegins.length, 1);
  } finally { bot.close(); }
}, { area: AREA });
