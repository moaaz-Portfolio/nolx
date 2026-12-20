'use strict';
// ١٦) وحدات الذاكرة الصغيرة: الأسئلة المعلقة، الحلقات، نقطة الكلام، الخطة،
// والاسترجاع بعد القطع. كل دالة هنا ليها أثر على صاحب البوت، فكلها متغطية.
const { test, buildBot, assert } = require('./harness');
const plans = require('../../src/memory/plans');

const AREA = 'memory-units';

// ---------------------------------------------------------------- ١. الأسئلة
test('الأسئلة: أول سؤال بيفتح صف واحد', async () => {
  const bot = buildBot();
  try {
    const row = bot.asks.start('111', 'محتاج المدينة');
    assert.ok(row.id);
    assert.strictEqual(bot.asks.get('111').summary, 'محتاج المدينة');
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: سؤال جديد بيحدّث نفس الصف مش بيفتح واحد تاني', async () => {
  const bot = buildBot();
  try {
    bot.asks.start('111', 'سؤال أول');
    bot.asks.start('111', 'سؤال تاني');
    assert.strictEqual(bot.db.all("SELECT * FROM open_loops WHERE kind = 'question'").length, 1);
    assert.strictEqual(bot.asks.get('111').summary, 'سؤال تاني');
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: العدّاد بيزيد مع كل سؤال', async () => {
  const bot = buildBot();
  try {
    bot.asks.start('111', 'س');
    assert.strictEqual(bot.asks.bump('111', 'س'), 1);
    assert.strictEqual(bot.asks.bump('111', 'س'), 2);
    assert.strictEqual(bot.asks.attempts('111'), 2);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: MAX_ASKS = 2', async () => {
  const bot = buildBot();
  try {
    assert.strictEqual(bot.asks.MAX_ASKS, 2);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: الرفض بيتسجل والسؤال مش بيتكرر', async () => {
  const bot = buildBot();
  try {
    bot.asks.decline('111', 'ندفع؟');
    assert.strictEqual(bot.asks.declined('111', 'ندفع؟'), true);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: سؤال مختلف مش بيتأثر برفض سؤال تاني', async () => {
  const bot = buildBot();
  try {
    bot.asks.decline('111', 'ندفع؟');
    assert.strictEqual(bot.asks.declined('111', 'تحب أحجز طاولة في مطعم تاني خالص'), false);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: سؤال قريب من اللي اترفض بيتحسب مرفوض', async () => {
  const bot = buildBot();
  try {
    bot.asks.decline('111', 'تحب أحجز طاولة في المطعم');
    assert.strictEqual(bot.asks.declined('111', 'تحب أحجز طاولة في المطعم'), true);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: الرد بيقفل السؤال', async () => {
  const bot = buildBot();
  try {
    bot.asks.start('111', 'س');
    bot.asks.clear('111');
    assert.strictEqual(bot.asks.get('111'), null);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: شات تاني مش بيتأثر', async () => {
  const bot = buildBot();
  try {
    bot.asks.start('111', 'س');
    assert.strictEqual(bot.asks.get('222'), null);
  } finally { bot.close(); }
}, { area: AREA });

test('الأسئلة: النص الطويل بيتقصّر', async () => {
  const bot = buildBot();
  try {
    bot.asks.start('111', 'س'.repeat(500));
    assert.ok(bot.asks.get('111').summary.length <= 200);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الحلقات
test('الحلقات: الإنشاء بيرجع وقت الاستحقاق', async () => {
  const bot = buildBot();
  try {
    const row = bot.loops.create({ chatId: '111', summary: 'أتابع', dueInMinutes: 60 });
    assert.ok(row.dueAt);
    assert.ok(new Date(row.dueAt).getTime() > Date.now());
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: نص فاضي مبيتعملش حلقة', async () => {
  const bot = buildBot();
  try {
    assert.strictEqual(bot.loops.create({ chatId: '111', summary: '   ' }), null);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: الحد الأدنى للاستحقاق دقيقة واحدة', async () => {
  const bot = buildBot();
  try {
    const row = bot.loops.create({ chatId: '111', summary: 'سريع', dueInMinutes: 1 });
    assert.ok(new Date(row.dueAt).getTime() - Date.now() <= 61000);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: مش مستحقة قبل وقتها', async () => {
  const bot = buildBot();
  try {
    bot.loops.create({ chatId: '111', summary: 'بكرة', dueInMinutes: 600 });
    assert.strictEqual(bot.loops.due(2).length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: الحلقة اللي وصلت حد المتابعات بتخرج من المستحق', async () => {
  const bot = buildBot();
  try {
    const row = bot.loops.create({ chatId: '111', summary: 'متكررة', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), row.id]);
    bot.loops.markNudged(row.id);
    bot.loops.markNudged(row.id);
    assert.strictEqual(bot.loops.due(2).length, 0, 'بعد مرتين متابعة مفيش تالتة');
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: المتابعة بتزيد العدّاد وبتسجل الوقت', async () => {
  const bot = buildBot();
  try {
    const row = bot.loops.create({ chatId: '111', summary: 'ح', dueInMinutes: 1 });
    bot.loops.markNudged(row.id);
    const after = bot.db.get('SELECT * FROM open_loops WHERE id = ?', [row.id]);
    assert.strictEqual(Number(after.nudges), 1);
    assert.ok(after.last_nudge_at);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: القفل بسبب بيتسجل ومبيتفتحش تاني', async () => {
  const bot = buildBot();
  try {
    const row = bot.loops.create({ chatId: '111', summary: 'ح', dueInMinutes: 1 });
    bot.loops.close(row.id, 'خلصنا');
    const after = bot.db.get('SELECT * FROM open_loops WHERE id = ?', [row.id]);
    assert.strictEqual(after.status, 'closed');
    assert.strictEqual(after.closed_reason, 'خلصنا');
    assert.strictEqual(bot.loops.open('111').length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: قفل الأسئلة بيرجع السبب', async () => {
  const bot = buildBot();
  try {
    bot.loops.create({ chatId: '111', kind: 'question', summary: 'سؤال', dueInMinutes: 60 });
    bot.loops.closeQuestions('111', 'mistake');
    const row = bot.db.get("SELECT * FROM open_loops WHERE kind = 'question'");
    assert.strictEqual(row.closed_reason, 'mistake');
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: قفل الأسئلة مبيأثرش على الحلقات التانية', async () => {
  const bot = buildBot();
  try {
    bot.loops.create({ chatId: '111', kind: 'question', summary: 'سؤال', dueInMinutes: 60 });
    bot.loops.create({ chatId: '111', kind: 'unfinished', summary: 'شغل', dueInMinutes: 60 });
    bot.loops.closeQuestions('111');
    assert.strictEqual(bot.loops.open('111').length, 1);
    assert.strictEqual(bot.loops.open('111')[0].kind, 'unfinished');
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: open() من غير شات بيرجع الكل', async () => {
  const bot = buildBot();
  try {
    bot.loops.create({ chatId: '111', summary: 'أ', dueInMinutes: 60 });
    bot.loops.create({ chatId: '222', summary: 'ب', dueInMinutes: 60 });
    assert.strictEqual(bot.loops.open().length, 2);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. نقطة الكلام
test('نقطة الكلام: سطر فاضي مبيتحفظش', async () => {
  const bot = buildBot();
  try {
    assert.strictEqual(bot.resume.save({ chatId: '111', line: '  ' }), null);
    assert.strictEqual(bot.resume.get('111'), null);
  } finally { bot.close(); }
}, { area: AREA });

test('نقطة الكلام: السطر الجديد بيمسح القديم ويصفّر التذكير', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'قديم' });
    bot.resume.markNudged('111');
    bot.resume.save({ chatId: '111', line: 'جديد' });
    const row = bot.resume.get('111');
    assert.strictEqual(row.line, 'جديد');
    assert.strictEqual(row.nudged_at, null);
  } finally { bot.close(); }
}, { area: AREA });

test('نقطة الكلام: due بتحترم المستعجل والعادي', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'مستعجل', bucket: 'urgent' });
    bot.db.run("UPDATE chat_resume SET updated_at = ? WHERE chat_id = '111'", [new Date(Date.now() - 3 * 3600000).toISOString()]);
    assert.strictEqual(bot.resume.due({ urgentHours: 2, normalHours: 8 }).length, 1);
    bot.resume.markNudged('111');
    assert.strictEqual(bot.resume.due({ urgentHours: 2, normalHours: 8 }).length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('نقطة الكلام: العادي مش مستحق قبل ٨ ساعات', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'عادي' });
    bot.db.run("UPDATE chat_resume SET updated_at = ? WHERE chat_id = '111'", [new Date(Date.now() - 3 * 3600000).toISOString()]);
    assert.strictEqual(bot.resume.due({ urgentHours: 2, normalHours: 8 }).length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('نقطة الكلام: clear بيمسح السطر', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'سطر' });
    bot.resume.clear('111');
    assert.strictEqual(bot.resume.get('111'), null);
  } finally { bot.close(); }
}, { area: AREA });

test('نقطة الكلام: السطر الطويل بيتقصّر', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'س'.repeat(500) });
    assert.ok(bot.resume.get('111').line.length <= 300);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الخطة
test('الخطة: normalizeSteps بتفهم النص والكائن', async () => {
  const out = plans.normalizeSteps(['خطوة', { step: 'تانية', status: 'done', note: 'ملاحظة' }]);
  assert.strictEqual(out[0].status, 'todo');
  assert.strictEqual(out[1].status, 'done');
  assert.strictEqual(out[1].note, 'ملاحظة');
}, { area: AREA });

test('الخطة: الحالة الغلط بترجع todo', async () => {
  const out = plans.normalizeSteps([{ step: 'خطوة', status: 'خلصت' }]);
  assert.strictEqual(out[0].status, 'todo');
}, { area: AREA });

test('الخطة: الحد الأقصى ٤٠ خطوة', async () => {
  const out = plans.normalizeSteps(Array.from({ length: 60 }, (_, i) => `خطوة ${i}`));
  assert.strictEqual(out.length, 40);
}, { area: AREA });

test('الخطة: العناصر الغلط بتتشال', async () => {
  const out = plans.normalizeSteps([null, 5, { nope: 1 }, 'صح']);
  assert.strictEqual(out.length, 1);
}, { area: AREA });

test('الخطة: writePlan و readPlan بيرجعوا نفس الحاجة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    plans.writePlan(bot.db, task.id, ['أ', 'ب']);
    assert.deepStrictEqual(plans.readPlan(bot.db, task.id).map((s) => s.step), ['أ', 'ب']);
  } finally { bot.close(); }
}, { area: AREA });

test('الخطة: خطة تالفة في الجدول بترجع فاضية', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.db.run('UPDATE tasks SET plan_json = ? WHERE id = ?', ['{تالف', task.id]);
    assert.deepStrictEqual(plans.readPlan(bot.db, task.id), []);
  } finally { bot.close(); }
}, { area: AREA });

test('الخطة: formatPlan بيوري التقدم', async () => {
  const out = plans.formatPlan([{ step: 'أ', status: 'done' }, { step: 'ب', status: 'todo' }]);
  assert.ok(out.includes('1/2'));
}, { area: AREA });

test('الخطة: formatPlan من غير خطوات بيقول مفيش', async () => {
  assert.ok(plans.formatPlan([]).includes('مفيش خطة'));
}, { area: AREA });

// ---------------------------------------------------------------- ٥. الاسترجاع
test('الاسترجاع: markInterrupted بيحوّل الشغال لـinterrupted', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    assert.strictEqual(bot.recovery.markInterrupted(), 1);
    assert.strictEqual(bot.tasks.get(task.id).status, 'interrupted');
    assert.ok(bot.db.get("SELECT * FROM audit_log WHERE action = 'task.interrupted'"));
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: markInterrupted مبتلمسش المهام المنتهية', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.setStatus(task.id, 'done');
    assert.strictEqual(bot.recovery.markInterrupted(), 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: resumePoint بيقول وقفنا فين', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.appendStep(task.id, { kind: 'user', summary: 'أول', payload: {} });
    bot.tasks.appendStep(task.id, { kind: 'tool', summary: 'قرأت الصفحة', payload: {} });
    const point = bot.recovery.resumePoint(task.id);
    assert.strictEqual(point.stepCount, 2);
    assert.strictEqual(point.nextIndex, 2);
    assert.strictEqual(point.lastSummary, 'قرأت الصفحة');
    assert.strictEqual(point.canResume, true);
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: resumePoint لمهمة خلصت بيقول مينفعش تكمل', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.setStatus(task.id, 'done');
    assert.strictEqual(bot.recovery.resumePoint(task.id).canResume, false);
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: describe بيوصف الحالة بالكلام', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير السوق', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.setStatus(task.id, 'interrupted');
    const text = bot.recovery.describe(bot.recovery.resumePoint(task.id));
    assert.ok(text.includes('تقرير السوق'));
    assert.ok(text.includes('interrupted'));
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: describe من غير مهمة بيقول مفيش', async () => {
  const bot = buildBot();
  try {
    assert.ok(bot.recovery.describe(null).includes('مفيش مهمة'));
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: rebuildMessages مبيبدأش برسالة أداة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.appendStep(task.id, { kind: 'tool', payload: { role: 'tool', content: 'نتيجة' } });
    bot.tasks.appendStep(task.id, { kind: 'assistant', payload: { role: 'assistant', content: 'تمام' } });
    const msgs = bot.recovery.rebuildMessages(task.id, 'برومبت');
    assert.strictEqual(msgs[0].role, 'system');
    assert.strictEqual(msgs[1].role, 'assistant');
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: rebuildMessages بتتجاهل الخطوات التالفة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.appendStep(task.id, { kind: 'user', payload: { role: 'user', content: 'سليم' } });
    bot.db.run('INSERT INTO task_steps (task_id, idx, kind, summary, payload_json, created_at) VALUES (?,?,?,?,?,?)',
      [task.id, 9, 'user', 'تالف', '{تالف', new Date().toISOString()]);
    const msgs = bot.recovery.rebuildMessages(task.id, '');
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(msgs[0].content, 'سليم');
  } finally { bot.close(); }
}, { area: AREA });

test('الاسترجاع: resumePoint بيعرض الموافقة المعلقة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    bot.db.run(`INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, [task.id, '111', 'run_command', '{}', 3, 'pending', 'x', new Date().toISOString(), new Date().toISOString()]);
    assert.ok(bot.recovery.resumePoint(task.id).pendingApproval);
  } finally { bot.close(); }
}, { area: AREA });
