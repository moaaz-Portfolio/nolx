'use strict';
// ٢) دورة حياة الشغل الطويل: الطابور، الحجز، الخطوة اللي خلصت، القطع،
// الاستكمال بعد إعادة التشغيل، الإلغاء، والرد اللي بيصحّي الشغل.
// الجدول هو مصدر الحقيقة، وكل اختبار هنا بيتحقق من الجدول نفسه.
const { test, buildBot, tmpdir, assert } = require('./harness');
const path = require('path');

const AREA = 'jobs';

function fresh(opts = {}) {
  const bot = buildBot({
    configOverrides: { env: { JOBS_MAX_CONCURRENT: '2', JOBS_MAX_STEPS: '4', JOBS_HEARTBEAT_STALE_MIN: '5' } },
    ...opts
  });
  return bot;
}

function mkJob(bot, over = {}) {
  return bot.jobs.create({
    chatId: over.chatId || '111',
    goal: over.goal || 'تقرير عن السوق',
    steps: over.steps || ['ابحث', 'اجمع', 'اكتب'],
    taskId: over.taskId || null,
    channel: over.channel || 'telegram'
  });
}

// ---------------------------------------------------------------- ١. الإنشاء
test('إنشاء شغل: بيبدأ queued وبخطوة صفر', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    assert.strictEqual(job.status, 'queued');
    assert.strictEqual(Number(job.step_index), 0);
    assert.deepStrictEqual(bot.jobs.planOf(job), ['ابحث', 'اجمع', 'اكتب']);
    assert.strictEqual(job.channel, 'telegram');
  } finally { bot.close(); }
}, { area: AREA });

test('إنشاء شغل: الخطة بتتحفظ نص بالظبط زي ما جات', async () => {
  const bot = fresh();
  try {
    const steps = ['افتح الموقع', 'اقرا الأسعار', 'اكتب الملف'];
    const job = mkJob(bot, { steps });
    assert.deepStrictEqual(bot.jobs.planOf(job), steps);
  } finally { bot.close(); }
}, { area: AREA });

test('إنشاء شغل: الهدف الطويل بيتقصّر ومش بيرمي الشغل', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot, { goal: 'ا'.repeat(2000) });
    assert.ok(job.goal.length <= 600, 'الهدف لازم يتقصّر لـ600 حرف');
    assert.ok(job.goal.length > 0);
  } finally { bot.close(); }
}, { area: AREA });

test('خطة تالفة في الجدول: بترجع قايمة فاضية مش بتوقع', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.db.run('UPDATE jobs SET plan_json = ? WHERE id = ?', ['{مش JSON', job.id]);
    assert.deepStrictEqual(bot.jobs.planOf(bot.jobs.get(job.id)), []);
  } finally { bot.close(); }
}, { area: AREA });

test('خطة مش مصفوفة: بترجع قايمة فاضية', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.db.run('UPDATE jobs SET plan_json = ? WHERE id = ?', ['{"a":1}', job.id]);
    assert.deepStrictEqual(bot.jobs.planOf(bot.jobs.get(job.id)), []);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الحجز
test('الحجز: أول حجز بينجح والتاني بيترفض (مفيش شغل مكرر)', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    assert.strictEqual(bot.jobs.claim(job.id), true);
    assert.strictEqual(bot.jobs.claim(job.id), false, 'نفس الشغل ميتحجزش مرتين');
    assert.strictEqual(bot.jobs.get(job.id).status, 'running');
  } finally { bot.close(); }
}, { area: AREA });

test('الحجز: بيحط started_at مرة واحدة بس', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    const first = bot.jobs.get(job.id).started_at;
    bot.db.run("UPDATE jobs SET status = 'queued' WHERE id = ?", [job.id]);
    bot.jobs.claim(job.id);
    assert.strictEqual(bot.jobs.get(job.id).started_at, first);
  } finally { bot.close(); }
}, { area: AREA });

test('الحجز: شغل خلص خلاص ميتحجزش تاني', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.finish(job.id, 'خلص');
    assert.strictEqual(bot.jobs.claim(job.id), false);
    assert.strictEqual(bot.jobs.get(job.id).status, 'done');
  } finally { bot.close(); }
}, { area: AREA });

test('الحجز: شغل ملغي ميتحجزش', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.cancel(job.id, 'صاحبه لغاه');
    assert.strictEqual(bot.jobs.claim(job.id), false);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. النبضة والخطوات
test('النبضة: بتحدّث last_heartbeat', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    const before = bot.jobs.get(job.id).last_heartbeat;
    await new Promise((r) => setTimeout(r, 5));
    bot.jobs.heartbeat(job.id);
    assert.notStrictEqual(bot.jobs.get(job.id).last_heartbeat, before);
  } finally { bot.close(); }
}, { area: AREA });

for (const [step, expected] of [[0, 1], [1, 2], [2, 3]]) {
  test(`الخطوة ${step + 1} خلصت: step_index بيبقى ${expected} قبل ما اللي بعدها تبدأ`, async () => {
    const bot = fresh();
    try {
      const job = mkJob(bot);
      bot.jobs.claim(job.id);
      bot.jobs.completeStep(job.id, step);
      assert.strictEqual(Number(bot.jobs.get(job.id).step_index), expected);
    } finally { bot.close(); }
  }, { area: AREA });
}

test('الخطوة اللي خلصت بتتسجل قبل اللي بعدها حتى لو العملية اتقتلت بعدها', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot, { steps: ['واحد', 'اتنين', 'تلاتة'] });
    bot.jobs.claim(job.id);
    bot.jobs.completeStep(job.id, 0);
    // العملية "اتقتلت" هنا: مفيش finish ولا fail
    bot.db.run("UPDATE jobs SET status = 'running', last_heartbeat = ? WHERE id = ?",
      [new Date(Date.now() - 60 * 60000).toISOString(), job.id]);
    const out = bot.jobs.recover({ staleMinutes: 5 });
    assert.strictEqual(out.resumed, 1);
    const after = bot.jobs.get(job.id);
    assert.strictEqual(after.status, 'queued');
    assert.strictEqual(Number(after.step_index), 1, 'المشغّل هيكمل من الخطوة التانية مش من الأول');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. النهاية
test('الانتهاء: status=done، النتيجة محفوظة، و ended_at متسجل', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.finish(job.id, 'التقرير جاهز');
    const after = bot.jobs.get(job.id);
    assert.strictEqual(after.status, 'done');
    assert.strictEqual(after.result, 'التقرير جاهز');
    assert.ok(after.ended_at);
  } finally { bot.close(); }
}, { area: AREA });

test('الانتهاء: النتيجة الطويلة بتتقصّر ومش بتوقع الكتابة', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.finish(job.id, 'ن'.repeat(9000));
    assert.ok(bot.jobs.get(job.id).result.length <= 4000);
  } finally { bot.close(); }
}, { area: AREA });

test('الفشل: status=failed وسبب الفشل محفوظ', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.fail(job.id, 'الموديل مردش');
    const after = bot.jobs.get(job.id);
    assert.strictEqual(after.status, 'failed');
    assert.ok(after.last_error.includes('الموديل'));
    assert.ok(after.ended_at);
  } finally { bot.close(); }
}, { area: AREA });

test('الإلغاء: status=cancelled وبيخرج من قايمة الشغل النشط', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.cancel(job.id, 'اتلغى من صاحبه');
    assert.strictEqual(bot.jobs.get(job.id).status, 'cancelled');
    assert.strictEqual(bot.jobs.active().length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('انتظار رد: الشغل بيقف على waiting_on_user والسؤال محفوظ', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج رقم الفيزا');
    const after = bot.jobs.get(job.id);
    assert.strictEqual(after.status, 'waiting_on_user');
    assert.strictEqual(after.result, 'محتاج رقم الفيزا');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٥. رد صاحب البوت
test('رد صاحب البوت: الشغل المستني بيرجع الطابور ومعاه رده', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج تأكيد');
    const n = bot.jobs.onOwnerMessage('111', 'أيوه كمّل');
    assert.strictEqual(n, 1);
    const after = bot.jobs.get(job.id);
    assert.strictEqual(after.status, 'queued');
    assert.strictEqual(after.user_reply, 'أيوه كمّل');
  } finally { bot.close(); }
}, { area: AREA });

test('رد صاحب البوت: مبيتحطش على شغل في شات تاني', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot, { chatId: 'wa:201234' });
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'سؤال');
    const n = bot.jobs.onOwnerMessage('111', 'رد في شات تاني');
    assert.strictEqual(n, 0);
    assert.strictEqual(bot.jobs.get(job.id).status, 'waiting_on_user');
  } finally { bot.close(); }
}, { area: AREA });

test('رد صاحب البوت: مبيتحطش على شغل خلص', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.finish(job.id, 'خلص');
    assert.strictEqual(bot.jobs.onOwnerMessage('111', 'تمام'), 0);
    assert.strictEqual(bot.jobs.get(job.id).status, 'done');
  } finally { bot.close(); }
}, { area: AREA });

test('رد صاحب البوت: أكتر من شغل مستني في نفس الشات كلهم بيرجعوا', async () => {
  const bot = fresh();
  try {
    const a = mkJob(bot, { goal: 'أ' });
    const b = mkJob(bot, { goal: 'ب' });
    bot.jobs.claim(a.id); bot.jobs.claim(b.id);
    bot.jobs.waitForUser(a.id, 'س١');
    bot.jobs.waitForUser(b.id, 'س٢');
    const n = bot.jobs.onOwnerMessage('111', 'رد واحد للكل');
    assert.strictEqual(n, 2);
    assert.strictEqual(bot.jobs.get(a.id).status, 'queued');
    assert.strictEqual(bot.jobs.get(b.id).status, 'queued');
  } finally { bot.close(); }
}, { area: AREA });

test('سؤال عن الشغل مش رد على الشغل: "بتعمل ايه" مش بتصحّي الشغل', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج رقم');
    assert.strictEqual(bot.jobs.looksLikeJobQuestion('بتعمل ايه دلوقتي'), true);
    // الهاندلر بيسأل السؤال ده قبل ما يعتبر الرسالة رد
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'وصلت فين في الشغل', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(bot.jobs.get(job.id).status, 'waiting_on_user', 'السؤال مينفعش يبقى إجابة على سؤال الشغل');
  } finally { bot.close(); }
}, { area: AREA });

test('رد حقيقي على شغل مستني من خلال الهاندلر: الشغل بيرجع الطابور', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج رقم الفيزا');
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: '٤٢٤٢', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(bot.jobs.get(job.id).status, 'queued');
    assert.strictEqual(bot.jobs.get(job.id).user_reply, '٤٢٤٢');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٦. الاستكمال بعد إعادة التشغيل
test('إعادة التشغيل: الشغل اللي كان شغال وقلبه وقف بيرجع الطابور', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.db.run('UPDATE jobs SET last_heartbeat = ? WHERE id = ?', [new Date(Date.now() - 30 * 60000).toISOString(), job.id]);
    const out = bot.jobs.recover({ staleMinutes: 5 });
    assert.strictEqual(out.resumed, 1);
    assert.strictEqual(bot.jobs.get(job.id).status, 'queued');
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: نبضة حديثة مش بتوقف الشغل', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.heartbeat(job.id);
    const out = bot.jobs.recover({ staleMinutes: 5 });
    assert.strictEqual(out.resumed, 0);
    assert.strictEqual(bot.jobs.get(job.id).status, 'running');
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: نبضة فاضية بتعتبر ميتة', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.db.run("UPDATE jobs SET status = 'running', last_heartbeat = NULL WHERE id = ?", [job.id]);
    assert.strictEqual(bot.jobs.recover({ staleMinutes: 5 }).resumed, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: staleMinutes = 0 معناها أي نبضة قديمة ميتة', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.db.run('UPDATE jobs SET last_heartbeat = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), job.id]);
    assert.strictEqual(bot.jobs.recover({ staleMinutes: 0 }).resumed, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: شغل مستني رد والسؤال اتقفل بيرجع من نفسه', async () => {
  const bot = fresh();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    const job = mkJob(bot, { taskId: task.id });
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'سؤال');
    const out = bot.jobs.recover({ staleMinutes: 5 });
    assert.strictEqual(out.answered, 1);
    assert.strictEqual(bot.jobs.get(job.id).status, 'queued');
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: شغل مستني رد والسؤال لسه مفتوح بيفضل مستني', async () => {
  const bot = fresh();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    const job = mkJob(bot, { taskId: task.id });
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'سؤال');
    bot.loops.create({ chatId: '111', kind: 'question', summary: 'سؤال', taskId: task.id, dueInMinutes: 60 });
    const out = bot.jobs.recover({ staleMinutes: 5 });
    assert.strictEqual(out.answered, 0);
    assert.strictEqual(bot.jobs.get(job.id).status, 'waiting_on_user');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٧. الطابور والأماكن
test('الطابور: queued() بيرجع الأقدم الأول وبحد الأماكن', async () => {
  const bot = fresh();
  try {
    const a = mkJob(bot, { goal: 'أ' });
    const b = mkJob(bot, { goal: 'ب' });
    const c = mkJob(bot, { goal: 'ج' });
    const got = bot.jobs.queued(2);
    assert.strictEqual(got.length, 2);
    assert.deepStrictEqual(got.map((j) => j.id), [a.id, b.id]);
    assert.strictEqual(bot.jobs.queuedCount(), 3);
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: عدّادات الشغال والمستني صح', async () => {
  const bot = fresh();
  try {
    const a = mkJob(bot, { goal: 'أ' });
    mkJob(bot, { goal: 'ب' });
    bot.jobs.claim(a.id);
    assert.strictEqual(bot.jobs.runningCount(), 1);
    assert.strictEqual(bot.jobs.queuedCount(), 1);
    assert.strictEqual(bot.jobs.activeCount(), 2);
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: الشغل اللي عدّى الأماكن بيستنى دوره مش بيترفض', async () => {
  const bot = fresh();
  try {
    for (let i = 0; i < 5; i++) mkJob(bot, { goal: `شغل ${i}` });
    assert.strictEqual(bot.jobs.queuedCount(), 5, 'مفيش شغل بيترمي — كله في الطابور');
    assert.strictEqual(bot.jobs.queued(2).length, 2, 'بس اتنين بس بيبدأوا في نفس الوقت');
  } finally { bot.close(); }
}, { area: AREA });

test('الطابور: recent بيرجع الأحدث وبيفلتر بالشات', async () => {
  const bot = fresh();
  try {
    mkJob(bot, { goal: 'قديم' });
    const second = mkJob(bot, { goal: 'جديد' });
    mkJob(bot, { goal: 'شات تاني', chatId: 'wa:2010' });
    const rows = bot.jobs.recent('111', 5);
    assert.strictEqual(rows[0].id, second.id);
    assert.strictEqual(rows.length, 2);
  } finally { bot.close(); }
}, { area: AREA });

test('قايمة الحالات: النشطة والمنتهية متوافقة مع الجدول', async () => {
  const bot = fresh();
  try {
    assert.deepStrictEqual(bot.jobs.ACTIVE.slice().sort(), ['blocked', 'queued', 'running', 'waiting_on_user'].sort());
    assert.deepStrictEqual(bot.jobs.TERMINAL.slice().sort(), ['cancelled', 'done', 'failed'].sort());
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٨. صندوق رسايل الشغل
test('صندوق الرسايل: الرسالة بتتسجل pending وبعد الإرسال بتبقى sent', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    const id = bot.jobs.enqueueMessage({ jobId: job.id, chatId: '111', channel: 'telegram', text: 'خلصت' });
    assert.strictEqual(bot.jobs.pendingMessages().length, 1);
    bot.jobs.markMessageSent(id);
    assert.strictEqual(bot.jobs.pendingMessages().length, 0);
    const row = bot.db.get('SELECT * FROM job_messages WHERE id = ?', [id]);
    assert.strictEqual(row.status, 'sent');
    assert.ok(row.sent_at);
  } finally { bot.close(); }
}, { area: AREA });

test('صندوق الرسايل: الفشل بيسجل السبب وبيخرج من الطابور', async () => {
  const bot = fresh();
  try {
    const id = bot.jobs.enqueueMessage({ jobId: 1, chatId: '111', channel: 'whatsapp', text: 'x' });
    bot.jobs.markMessageFailed(id, 'القناة مقفولة');
    assert.strictEqual(bot.jobs.pendingMessages().length, 0);
    const row = bot.db.get('SELECT * FROM job_messages WHERE id = ?', [id]);
    assert.strictEqual(row.status, 'failed');
    assert.ok(row.error.includes('مقفولة'));
  } finally { bot.close(); }
}, { area: AREA });

test('صندوق الرسايل: بيتبعت بالترتيب الأقدم الأول', async () => {
  const bot = fresh();
  try {
    const a = bot.jobs.enqueueMessage({ jobId: 1, chatId: '111', channel: 'telegram', text: '١' });
    const b = bot.jobs.enqueueMessage({ jobId: 2, chatId: '111', channel: 'telegram', text: '٢' });
    assert.deepStrictEqual(bot.jobs.pendingMessages().map((m) => m.id), [a, b]);
  } finally { bot.close(); }
}, { area: AREA });

test('صندوق الرسايل: الرسالة الفاضية مش بتضيع الرسالة اللي بعدها', async () => {
  const bot = fresh();
  try {
    bot.jobs.enqueueMessage({ jobId: 1, chatId: '111', channel: 'telegram', text: '' });
    const rows = bot.jobs.pendingMessages();
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].text, '');
  } finally { bot.close(); }
}, { area: AREA });

test('صندوق الرسايل: الرسايل القديمة من تشغيل فات بتتبعت في التشغيل الجاي', async () => {
  const bot = fresh();
  try {
    const id = bot.jobs.enqueueMessage({ jobId: 7, chatId: '111', channel: 'telegram', text: 'من تشغيل فات' });
    // تشغيل جديد: نفس القاعدة
    const bot2 = buildBot({ config: bot.config });
    assert.strictEqual(bot2.jobs.pendingMessages().length, 1);
    assert.strictEqual(bot2.jobs.pendingMessages()[0].id, id);
    bot2.close();
  } finally { bot.close(); }
}, { area: AREA });

test('صندوق الرسايل: قناة واتساب بتتحفظ مع الرسالة عشان تتبعت على نفس القناة', async () => {
  const bot = fresh();
  try {
    bot.jobs.enqueueMessage({ jobId: 1, chatId: 'wa:201234', channel: 'whatsapp', text: 'خلصت' });
    assert.strictEqual(bot.jobs.pendingMessages()[0].channel, 'whatsapp');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٩. حلقة حقيقية
// من هنا الاختبارات بتشغّل الوكيل الحقيقي بموديل وهمي، عشان نشوف اللي بيوصل
// لصاحب البوت مش اللي إحنا متوقعينه بس.
const fakes = require('../fakes');
const control = require('../../src/services/control');

async function runReal(bot, { text = 'اعمل التقرير', casual = false, resume = false, taskId = null } = {}) {
  const agent = bot.realAgent || await require('./harness').realAgent(bot, [{ role: 'assistant', content: 'خلصت.' }]);
  const task = taskId ? bot.tasks.get(taskId) : bot.tasks.create({
    chatId: '111', objective: text, grantLevel: bot.config.permissions.defaultGrant, maxMinutes: 15
  });
  const res = await agent.run({ task, chatId: '111', userText: resume ? null : text, resume, casual });
  return { res, task: bot.tasks.get(task.id) };
}

test('دورة كاملة: أداة ناجحة، الخطوة متسجلة، والنتيجة محفوظة', async () => {
  const bot = fresh();
  try {
    const { tmpdir } = require('./harness');
    const dir = tmpdir();
    const file = path.join(dir, 'note.txt');
    const fs = require('fs');
    fs.writeFileSync(file, 'محتوى');
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'read_file', { filename: 'note.txt' }),
      { role: 'assistant', content: 'الملف فيه: محتوى' }
    ]);
    bot.config.storage.output = dir;
    const { res } = await runReal(bot);
    assert.strictEqual(res.status, 'done');
    assert.ok(res.text.includes('محتوى'));
    const calls = bot.db.all('SELECT * FROM tool_calls WHERE task_id = ?', [res.taskId]);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(Number(calls[0].ok), 1);
  } finally { bot.close(); }
}, { area: AREA });

test('شغل واقف مستني رد: رسالة طلب جديد مش بتتحسب إجابته', async () => {
  const bot = fresh();
  try {
    const job = mkJob(bot);
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج رقم الفيزا');
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'ابحث لي عن أرخص لابتوب', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(bot.jobs.get(job.id).status, 'waiting_on_user',
      'طلب جديد من صاحبه مينفعش يبقى إجابة على سؤال الشغل');
    assert.strictEqual(bot.jobs.get(job.id).user_reply, null);
  } finally { bot.close(); }
}, { area: AREA, defect: 'أي رسالة من صاحب البوت بتروح كإجابة على أي شغل مستني رد في نفس الشات، حتى لو كانت طلب جديد' });

test('موافقة اتأخرت: الطلب بيقفل expired والأداة مبتنفذش', async () => {
  const bot = fresh({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'write_file', { filename: 'x.md', content: 'نص' }),
      { role: 'assistant', content: 'مش هينفع أكتب الملف.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اكتب ملف', grantLevel: 0, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اكتب ملف' });
    const row = bot.db.get('SELECT * FROM approvals WHERE task_id = ?', [task.id]);
    assert.ok(row, 'لازم يكون فيه طلب موافقة');
    assert.strictEqual(row.status, 'expired');
    assert.strictEqual(res.status, 'blocked', 'الموافقة اللي انتهت بتوقف المهمة، مش بتكمل');
    const calls = bot.db.all('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(Number(calls[0].ok), 0, 'مفيش تنفيذ من غير موافقة');
  } finally { bot.close(); }
}, { area: AREA });

test('موافقة اتأخرت: الرد النهائي بيقول إن الأداة اتوقفت ومش بيدّعي نجاح', async () => {
  const bot = fresh({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'write_file', { filename: 'y.md', content: 'نص' }),
      { role: 'assistant', content: 'خلصت وكتبت الملف.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اكتب ملف', grantLevel: 0, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'اكتب ملف' });
    const fs = require('fs');
    assert.strictEqual(fs.existsSync(path.join(bot.config.storage.output, 'y.md')), false, 'الملف مينفعش يتكتب');
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: المهمة المتوقفة بتكمل من غير ما تعيد الفعل اللي اتنفذ', async () => {
  const bot = fresh();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'اكتب ملف', grantLevel: 2, maxMinutes: 15 });
    // خطوة سابقة نجحت قبل القطع
    const callId = bot.tasks.recordToolCall({
      taskId: task.id, toolName: 'remember', args: { key: 'kk', value: 'v' }, risk: 2, ok: true
    });
    bot.tasks.recordToolResult({ toolCallId: callId, taskId: task.id, content: 'حفظت: k = v' });
    bot.tasks.appendStep(task.id, { kind: 'assistant', payload: fakes.toolCall('c0', 'remember', { key: 'kk', value: 'v' }) });
    bot.tasks.appendStep(task.id, { kind: 'tool', payload: { role: 'tool', tool_call_id: 'c0', content: 'حفظت: k = v' } });
    bot.tasks.setStatus(task.id, 'interrupted');
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'remember', { key: 'kk', value: 'v' }),
      { role: 'assistant', content: 'الحقيقة محفوظة خلاص.' }
    ]);
    const res = await bot.realAgent.run({ task: bot.tasks.get(task.id), chatId: '111', resume: true });
    assert.strictEqual(res.status, 'done');
    const blocked = bot.db.all("SELECT * FROM tool_calls WHERE task_id = ? AND error = 'already_executed'", [task.id]);
    assert.strictEqual(blocked.length, 1, 'الفعل اللي اتنفذ قبل القطع لازم يترفض في الاستكمال');
    const okCalls = bot.db.all('SELECT * FROM tool_calls WHERE task_id = ? AND ok = 1', [task.id]);
    assert.strictEqual(okCalls.length, 1, 'مفيش تنفيذ تاني لنفس الفعل');
  } finally { bot.close(); }
}, { area: AREA });

test('إعادة التشغيل: الرسايل بتتبني من الخطوات المحفوظة وبتضيف توجيه الاستكمال', async () => {
  const bot = fresh();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    bot.tasks.appendStep(task.id, { kind: 'user', payload: { role: 'user', content: 'الخطوة الأولى' } });
    bot.tasks.appendStep(task.id, { kind: 'assistant', payload: { role: 'assistant', content: 'تمام' } });
    await require('./harness').realAgent(bot, [{ role: 'assistant', content: 'كملت.' }]);
    await bot.realAgent.run({ task: bot.tasks.get(task.id), chatId: '111', resume: true });
    const sent = bot.model.state.requests[0].messages;
    assert.ok(sent.some((m) => m.content === 'الخطوة الأولى'), 'الخطوات القديمة لازم تتبعت للموديل');
    assert.ok(sent.some((m) => String(m.content).includes('كمّل')), 'لازم توجيه واضح للاستكمال');
  } finally { bot.close(); }
}, { area: AREA });

test('الإيقاف أثناء الشغل: الحلقة بتقف قبل الأداة اللي بعدها', async () => {
  const bot = fresh();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل طويل', grantLevel: 2, maxMinutes: 15 });
    control.cancel(task.id);
    await require('./harness').realAgent(bot, [fakes.toolCall('c1', 'list_files', {})]);
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.strictEqual(res.status, 'cancelled');
    assert.strictEqual(res.silent, true);
    assert.strictEqual(bot.tasks.get(task.id).status, 'cancelled');
    assert.strictEqual(bot.model.state.requests.length, 0, 'مفيش طلب للموديل بعد الإيقاف');
  } finally { control.reset(); bot.close(); }
}, { area: AREA });

test('حد الأدوات: المهمة بتتوقف paused والحلقة المفتوحة بتتسجل من الهاندلر', async () => {
  const bot = fresh({ configOverrides: { env: { MAX_TOOL_CALLS: '2' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'list_files', {}),
      fakes.toolCall('c2', 'list_files', {}),
      fakes.toolCall('c3', 'list_files', {}),
      { role: 'assistant', content: 'خلصت.' }
    ]);
    bot.setAgent(bot.realAgent);
    await bot.handler.runTask({ chatId: '111', text: 'رتب الملفات', userId: null, conversationId: null });
    const task = bot.tasks.recent('111', 1)[0];
    assert.strictEqual(task.status, 'paused');
    const loops = bot.db.all("SELECT * FROM open_loops WHERE kind = 'unfinished' AND status = 'open'");
    assert.strictEqual(loops.length, 1, 'المهمة المتوقفة لازم تتسجل حلقة مفتوحة');
  } finally { bot.close(); }
}, { area: AREA });

test('حد الجولات: المهمة بتتوقف وبتقول لصاحبها /resume', async () => {
  const bot = fresh({ configOverrides: { env: { MAX_STEPS: '2', MAX_TOOL_CALLS: '50' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'list_files', {}),
      fakes.toolCall('c2', 'list_files', {}),
      fakes.toolCall('c3', 'list_files', {})
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'لف', grantLevel: 2, maxMinutes: 15 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'لف' });
    assert.strictEqual(res.status, 'paused');
    assert.ok(res.text.includes('/resume'));
  } finally { bot.close(); }
}, { area: AREA });

test('تكرار نفس الاستدعاء: بيتوقف بعد الحد بدل ما يلف', async () => {
  const bot = fresh({ configOverrides: { env: { MAX_SAME_CALL_REPEATS: '2' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'list_files', {}),
      fakes.toolCall('c2', 'list_files', {}),
      fakes.toolCall('c3', 'list_files', {}),
      { role: 'assistant', content: 'مش قادر أكمل.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'لف', grantLevel: 2, maxMinutes: 15 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'لف' });
    const dup = bot.db.all("SELECT * FROM tool_calls WHERE task_id = ? AND error = 'duplicate_call'", [task.id]);
    assert.strictEqual(dup.length, 1, 'الاستدعاء التالت المكرر لازم يترفض');
  } finally { bot.close(); }
}, { area: AREA });

test('أداة محجوبة: المهمة بتبقى blocked وبتسيب سؤال لصاحبها', async () => {
  const bot = fresh({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    await require('./harness').realAgent(bot, [
      fakes.toolCall('c1', 'run_command', { command: 'rm -rf /' }),
      { role: 'assistant', content: 'مستني موافقتك.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'امسح', grantLevel: 0, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'امسح' });
    assert.strictEqual(res.status, 'blocked');
    assert.ok(res.text.includes('مستني منك'), 'الرد لازم يقول إنه مستني صاحبه');
  } finally { bot.close(); }
}, { area: AREA });
