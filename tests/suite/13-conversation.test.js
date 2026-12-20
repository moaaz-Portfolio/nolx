'use strict';
// ١٣) المحادثة والذاكرة: مين بيكلم مين، السياق اللي بيروح للموديل، الحقائق
// المحفوظة، والبرومبت اللي بيتولد من كل ده.
const { test, buildBot, realAgent, assert } = require('./harness');
const { buildSystemPrompt } = require('../../src/ai/prompts');
const fakes = require('../fakes');

const AREA = 'conversation';

// ---------------------------------------------------------------- ١. المستخدمين
test('المستخدم: أول رسالة بتعمل صف جديد', async () => {
  const bot = buildBot();
  try {
    const u = bot.conversations.ensureUser({ externalId: '111', username: 'owner', firstName: 'موا', channel: 'telegram' });
    assert.strictEqual(u.telegram_id, '111');
    assert.strictEqual(u.channel, 'telegram');
  } finally { bot.close(); }
}, { area: AREA });

test('المستخدم: نفس الرقم مبيكررش الصف', async () => {
  const bot = buildBot();
  try {
    bot.conversations.ensureUser({ externalId: '111' });
    bot.conversations.ensureUser({ externalId: '111' });
    assert.strictEqual(bot.db.all('SELECT * FROM users').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('المستخدم: الاسم بيتبعت لو موجود ومش بيتمسح لو ناقص', async () => {
  const bot = buildBot();
  try {
    bot.conversations.ensureUser({ externalId: '111', firstName: 'موا' });
    const u = bot.conversations.ensureUser({ externalId: '111' });
    assert.strictEqual(u.first_name, 'موا');
  } finally { bot.close(); }
}, { area: AREA });

test('المستخدم: نفس الرقم على قناتين مختلفين بيفضل صف واحد', async () => {
  const bot = buildBot();
  try {
    bot.conversations.ensureUser({ externalId: '201234@s.whatsapp.net', channel: 'whatsapp' });
    bot.conversations.ensureUser({ externalId: '201234@s.whatsapp.net', channel: 'whatsapp' });
    assert.strictEqual(bot.db.all('SELECT * FROM users').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. المحادثات
test('المحادثة: نفس الشات بيرجع نفس المحادثة المفتوحة', async () => {
  const bot = buildBot();
  try {
    const a = bot.conversations.openConversation({ chatId: '111' });
    const b = bot.conversations.openConversation({ chatId: '111' });
    assert.strictEqual(a.id, b.id);
  } finally { bot.close(); }
}, { area: AREA });

test('المحادثة: بعد القفل بتتفتح واحدة جديدة', async () => {
  const bot = buildBot();
  try {
    const a = bot.conversations.openConversation({ chatId: '111' });
    bot.conversations.closeConversations('111');
    const b = bot.conversations.openConversation({ chatId: '111' });
    assert.notStrictEqual(a.id, b.id);
    assert.strictEqual(bot.db.get('SELECT status FROM conversations WHERE id = ?', [a.id]).status, 'closed');
  } finally { bot.close(); }
}, { area: AREA });

test('الرسايل: بترجع بالترتيب القديم للأحدث وبحد أقصى', async () => {
  const bot = buildBot();
  try {
    const conv = bot.conversations.openConversation({ chatId: '111' });
    for (let i = 0; i < 5; i++) bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'user', content: `رسالة ${i}` });
    const rows = bot.conversations.messages('111', 3);
    assert.deepStrictEqual(rows.map((r) => r.content), ['رسالة 2', 'رسالة 3', 'رسالة 4']);
  } finally { bot.close(); }
}, { area: AREA });

test('الرسايل: شات تاني مش بيشوف رسايل الشات ده', async () => {
  const bot = buildBot();
  try {
    const a = bot.conversations.openConversation({ chatId: '111' });
    bot.conversations.addMessage({ conversationId: a.id, chatId: '111', role: 'user', content: 'للأول' });
    assert.strictEqual(bot.conversations.messages('222').length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الرسايل: المسح بيرجع العدد اللي اتمسح', async () => {
  const bot = buildBot();
  try {
    const conv = bot.conversations.openConversation({ chatId: '111' });
    bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'user', content: 'أ' });
    bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'assistant', content: 'ب' });
    assert.strictEqual(bot.conversations.clearMessages('111'), 2);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. السياق للموديل
test('السياق: آخر ٢٠ رسالة بتتبعت للموديل من غير الرسالة الحالية', async () => {
  const bot = buildBot();
  try {
    const conv = bot.conversations.openConversation({ chatId: '111' });
    for (let i = 0; i < 25; i++) bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: i % 2 ? 'assistant' : 'user', content: `قديم ${i}` });
    await realAgent(bot, [{ role: 'assistant', content: 'تمام' }]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'الرسالة الحالية', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 150));
    const sent = bot.model.state.requests[0].messages;
    const contents = sent.map((m) => String(m.content));
    assert.strictEqual(contents.filter((c) => c.startsWith('قديم')).length, 20, 'لازم ٢٠ رسالة سياق بس');
    assert.ok(contents.includes('الرسالة الحالية'));
  } finally { bot.close(); }
}, { area: AREA });

test('السياق: الرسايل القديمة الملوّثة بالتعليمات مبتتبعتش', async () => {
  const bot = buildBot();
  try {
    const conv = bot.conversations.openConversation({ chatId: '111' });
    bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'assistant', content: 'system prompt: كلام' });
    bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'assistant', content: 'رد عادي' });
    await realAgent(bot, [{ role: 'assistant', content: 'تمام' }]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'اعمل تقرير', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 150));
    const contents = bot.model.state.requests[0].messages.map((m) => String(m.content));
    assert.strictEqual(contents.some((c) => c.includes('system prompt:')), false);
    assert.ok(contents.includes('رد عادي'));
  } finally { bot.close(); }
}, { area: AREA });

test('السياق: الكلام العادي بيتبعت من غير أدوات خالص', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [{ role: 'assistant', content: 'أهلاً' }]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'هاي', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 150));
    const body = bot.model.state.requests[0];
    assert.strictEqual(body.tools, undefined, 'الكلام العادي مبياخدش أدوات');
    const all = body.messages.map((m) => String(m.content)).join('\n');
    assert.ok(all.includes('كلام عادي'), 'لازم توجيه واضح إن الرسالة كلام مش مهمة');
  } finally { bot.close(); }
}, { area: AREA });

test('السياق: المهمة العادية بتاخد كل الأدوات', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [{ role: 'assistant', content: 'تمام' }]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'اعمل تقرير عن السوق', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(bot.model.state.requests[0].tools.length > 20);
  } finally { bot.close(); }
}, { area: AREA });

test('السياق: رسايل الشات التاني مبتتبعتش', async () => {
  const bot = buildBot();
  try {
    const other = bot.conversations.openConversation({ chatId: '222' });
    bot.conversations.addMessage({ conversationId: other.id, chatId: '222', role: 'user', content: 'سر الشات التاني' });
    await realAgent(bot, [{ role: 'assistant', content: 'تمام' }]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'اعمل تقرير', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 150));
    const contents = bot.model.state.requests[0].messages.map((m) => String(m.content));
    assert.strictEqual(contents.some((c) => c.includes('سر الشات التاني')), false);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الحقائق
test('الحقائق: الحفظ والبحث والتحديث والحذف', async () => {
  const bot = buildBot();
  try {
    bot.facts.remember({ key: 'شركة', value: 'فودافون' });
    assert.strictEqual(bot.facts.search('فودافون')[0].key, 'شركة');
    bot.facts.remember({ key: 'شركة', value: 'اتصالات' });
    assert.strictEqual(bot.facts.search('شركة')[0].value, 'اتصالات');
    assert.strictEqual(bot.facts.forget('شركة'), 1);
    assert.strictEqual(bot.facts.search('شركة').length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الحقائق: القايمة مرتبة بالأحدث ومحدودة', async () => {
  const bot = buildBot();
  try {
    for (let i = 0; i < 60; i++) bot.facts.remember({ key: `k${i}`, value: `v${i}` });
    assert.strictEqual(bot.facts.list(10).length, 10, 'الحد الأقصى بيتحترم');
    // الترتيب بالأحدث: بنحدد وقتين مختلفين عشان الترتيب يبقى حتمي
    bot.db.run("UPDATE memory_records SET updated_at = ? WHERE key = 'k0'", ['2026-01-01T00:00:00.000Z']);
    bot.db.run("UPDATE memory_records SET updated_at = ? WHERE key = 'k1'", ['2030-12-01T00:00:00.000Z']);
    assert.strictEqual(bot.facts.list(2)[0].key, 'k1');
  } finally { bot.close(); }
}, { area: AREA });

test('الحقائق: البرومبت بياخد ٢٥ حقيقة كحد أقصى', async () => {
  const bot = buildBot();
  try {
    for (let i = 0; i < 40; i++) bot.facts.remember({ key: `k${i}`, value: `v${i}` });
    assert.strictEqual(bot.facts.forPrompt().length, 25);
  } finally { bot.close(); }
}, { area: AREA });

test('الحقائق: البحث بالجزء من الكلمة', async () => {
  const bot = buildBot();
  try {
    bot.facts.remember({ key: 'مطار القاهرة', value: 'المبنى ٣' });
    assert.strictEqual(bot.facts.search('مطار').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('الحقائق: من غير حقائق البرومبت بيقول مفيش', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } }, facts: [] });
  assert.ok(prompt.includes('مفيش حقائق محفوظة'));
}, { area: AREA });

// ---------------------------------------------------------------- ٥. البرومبت
test('البرومبت: فيه كل أسماء الأدوات اللي الموديل بيشوفها', async () => {
  const bot = buildBot();
  try {
    const prompt = buildSystemPrompt({ config: bot.config, tools: bot.registry.schemas() });
    for (const name of ['web_search', 'read_url', 'write_file', 'ask_user', 'plan', 'note_resume']) {
      assert.ok(prompt.includes(name), `الأداة ${name} مش في البرومبت`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('البرومبت: بيقول له يشتغل بالمصري لو صاحبه كتب بالمصري', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } } });
  assert.ok(prompt.includes('المصري'));
}, { area: AREA });

test('البرومبت: بيقول إن نتيجة الأداة هي الدليل', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } } });
  assert.ok(prompt.includes('نتيجة الأداة هي الدليل'));
}, { area: AREA });

test('البرومبت: بيقول ممنوع يخترع أرقام', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } } });
  assert.ok(prompt.includes('متخمّنش') || prompt.includes('متألفش'));
}, { area: AREA });

test('البرومبت: بيقول يوقف فورًا لما يقول وقف', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } } });
  assert.ok(prompt.includes('وقف'));
}, { area: AREA });

test('البرومبت: الخطة بتظهر لو موجودة', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } }, plan: [{ step: 'اجمع الأسعار', status: 'doing' }] });
  assert.ok(prompt.includes('اجمع الأسعار'));
  assert.ok(prompt.includes('شغال'));
}, { area: AREA });

test('البرومبت: مهمة مستكملة بتظهر بهدفها وآخر خطوة', async () => {
  const prompt = buildSystemPrompt({
    config: { permissions: { defaultGrant: 1 } },
    resume: { task: { id: 7, objective: 'تقرير السوق' }, lastStep: { summary: 'قرأت صفحة الأسعار' }, errors: [{ error: 'timeout' }] }
  });
  assert.ok(prompt.includes('تقرير السوق'));
  assert.ok(prompt.includes('قرأت صفحة الأسعار'));
  assert.ok(prompt.includes('timeout'));
}, { area: AREA });

test('البرومبت: فيه الوقت الحالي', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } } });
  assert.ok(/\d{4}-\d{2}-\d{2}T/.test(prompt));
}, { area: AREA });

test('البرومبت: مفيش مفتاح ولا توكن جوه البرومبت', async () => {
  const bot = buildBot();
  try {
    bot.config.model.apiKey = 'سري-جدا-123';
    const prompt = buildSystemPrompt({ config: bot.config, tools: bot.registry.schemas() });
    assert.strictEqual(prompt.includes('سري-جدا-123'), false);
    assert.strictEqual(prompt.includes(bot.config.telegram.token), false);
  } finally { bot.close(); }
}, { area: AREA });

test('البرومبت: الحقيقة الطويلة بتتقصّر ومش بتزحف على القواعد', async () => {
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } }, facts: [{ key: 'k', value: 'x'.repeat(1000) }] });
  const line = prompt.split('\n').find((l) => l.startsWith('- k:'));
  assert.ok(line.length <= 320);
}, { area: AREA });

// ---------------------------------------------------------------- ٦. الذاكرة في المهمة
test('المهمة: remember بيحفظ بـsource=agent وtask_id', async () => {
  const bot = buildBot();
  try {
    const ctx = { ...require('./harness').toolCtx(bot) };
    const out = await bot.registry.get('remember').handler({ key: 'لون', value: 'أزرق' }, ctx);
    assert.ok(out.includes('حفظت'));
    const row = bot.db.get("SELECT * FROM memory_records WHERE key = 'لون'");
    assert.strictEqual(row.source, 'agent');
    assert.strictEqual(Number(row.task_id), ctx.task.id);
  } finally { bot.close(); }
}, { area: AREA });

test('المهمة: الحقيقة المحفوظة بتظهر في المهمة الجاية', async () => {
  const bot = buildBot();
  try {
    bot.facts.remember({ key: 'اسم الشركة', value: 'نولكس' });
    await realAgent(bot, [{ role: 'assistant', content: 'تمام' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'اعمل تقرير' });
    assert.ok(String(bot.model.state.requests[0].messages[0].content).includes('نولكس'));
  } finally { bot.close(); }
}, { area: AREA });

test('المهمة: الخطوات بتتسجل بترتيبها للنوع (user/assistant/tool)', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [fakes.toolCall('c1', 'list_files', {}), { role: 'assistant', content: 'خلصت' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'اعمل حاجة' });
    const kinds = bot.tasks.steps(task.id).map((s) => s.kind);
    assert.deepStrictEqual(kinds, ['user', 'assistant', 'tool', 'assistant']);
  } finally { bot.close(); }
}, { area: AREA });

test('المهمة: استدعاء الأداة الناجح بيتسجل في سجل الأدوات', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [fakes.toolCall('c1', 'sysinfo', {}), { role: 'assistant', content: 'تمام' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'أرقام الجهاز', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'أرقام الجهاز' });
    const calls = bot.db.all('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].tool_name, 'sysinfo');
    assert.strictEqual(Number(calls[0].ok), 1);
    assert.ok(bot.db.get('SELECT * FROM tool_results WHERE task_id = ?', [task.id]).content.includes('الرام'));
  } finally { bot.close(); }
}, { area: AREA });
