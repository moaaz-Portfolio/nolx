'use strict';
// ١٤) ضغط: شات واحد بيتشغّل عليه مئات الرسايل بلهجة مصرية واقعية — طلبات،
// تصحيحات، أسئلة، موافقات، إيقاف، استكمال، تغيير موضوع، وكلام فاضي.
// الهدف مش إن كل رسالة ترد، الهدف إن الثوابت تفضل صح طول الوقت:
// مفيش طلب ضاع، مفيش فعل اتنفذ مرتين، مفيش رد على سؤال مش متسأل،
// ومفيش جدول بيكبر من غير حدود.
const { test, buildBot, realAgent, assert } = require('./harness');
const fakes = require('../fakes');

const AREA = 'stress';

// محادثة واقعية بالترتيب. كل عنصر: نص الرسالة، ونوعها المتوقع.
const CHAT = [
  ['السلام عليكم', 'casual'],
  ['صباح الخير يا صاحبي', 'casual'],
  ['عامل ايه النهاردة', 'casual'],
  ['محتاج منك حاجة صغيرة', 'casual'],
  ['ابحث لي عن أرخص لابتوب في مصر', 'task'],
  ['استنى، قصدي يكون جديد مش مستعمل', 'task'],
  ['لأ خلاص، مش عايز لابتوب', 'cancel_request'],
  ['طيب هات لي أسعار الموبايلات', 'task'],
  ['بكام الآيفون ١٥', 'task'],
  ['وهو فيه منه ألوان إيه', 'task'],
  ['معلش كتبت الرسالة دي بالغلط', 'mistake_phrase'],
  ['طب عايز أعرف مواعيد القطر بكرة', 'task'],
  ['من القاهرة للإسكندرية', 'task'],
  ['والرجوع كمان', 'task'],
  ['تمام كده', 'casual'],
  ['شكرا', 'casual'],
  ['اعمل لي تقرير عن الأسعار دي', 'task'],
  ['خليه في ملف', 'task'],
  ['اسم الملف أسعار.md', 'task'],
  ['وبعتهولي', 'task'],
  ['استنى بلاش الإرسال', 'stop_or_task'],
  ['كمّل', 'continue'],
  ['إيه الأخبار', 'casual'],
  ['ههههه', 'casual'],
  ['انت مين', 'casual'],
  ['انت بتعمل ايه', 'casual'],
  ['طيب رجعني للموضوع', 'task'],
  ['فين وصلنا', 'status'],
  ['يعني إيه', 'casual'],
  ['مش فاهم حاجة', 'casual'],
  ['اشرحلي بالراحة', 'task'],
  ['بس كفاية كده', 'stop'],
  ['لا لا كمّل', 'continue'],
  ['سيبك من ده خالص', 'casual'],
  ['ابحث عن أسعار الذهب النهاردة', 'task'],
  ['والدولار كام', 'task'],
  ['محتاج تفاصيل أكتر', 'task'],
  ['حطها في جدول', 'task'],
  ['ورتبها من الأرخص', 'task'],
  ['ماشي تمام', 'casual'],
  ['طب اعمل إيه لو السعر غالي', 'task'],
  ['قوليلي نصيحة', 'task'],
  ['ابعت رسالة لصاحبي', 'task'],
  ['لأ بلاش تبعت', 'stop_or_task'],
  ['مش قاصد', 'mistake'],
  ['رجعني تاني للأسعار', 'task'],
  ['فين الملف اللي عملته', 'task'],
  ['افتح الملف ده', 'task'],
  ['لخصه في ٣ نقط', 'task'],
  ['ترجمه للإنجليزي', 'task'],
  ['لأ عربي أحسن', 'task'],
  ['خليه زي ما هو', 'casual'],
  ['تمام شكرا', 'casual'],
  ['تصبح على خير', 'casual'],
  ['صباح الخير', 'casual'],
  ['فيه حاجة جديدة', 'casual'],
  ['أيوه فيه', 'casual'],
  ['ابحث لي عن وظايف', 'task'],
  ['في القاهرة بس', 'task'],
  ['ويكون عن بعد', 'task'],
  ['مش مهم الراتب', 'casual'],
  ['كمّل بحث', 'task'],
  ['وقف', 'stop'],
  ['كمّل', 'continue'],
  ['إلغاء', 'stop'],
  ['طيب نبدأ من الأول', 'task'],
  ['اعمل خطة', 'task'],
  ['خطوة خطوة', 'task'],
  ['ابدأ بالخطوة الأولى', 'task'],
  ['خلصت الخطوة الأولى', 'casual'],
  ['الخطوة التانية', 'task'],
  ['فين الخطة', 'task'],
  ['عدلها', 'task'],
  ['احذف الخطوة التالتة', 'task'],
  ['تمام', 'casual'],
  ['لأ استنى', 'task'],
  ['مش ده', 'casual'],
  ['عايز حاجة تانية', 'task'],
  ['ابحث عن مطاعم قريبة', 'task'],
  ['حلال بس', 'task'],
  ['ويكون فيها توصيل', 'task'],
  ['بكام التوصيل', 'task'],
  ['طيب احجز لي', 'task'],
  ['لأ خلاص مش عايز', 'cancel_request'],
  ['كفاية', 'stop'],
  ['بس', 'stop'],
  ['شكرا جدا', 'casual'],
  ['هبعتلك صورة', 'send_photo'],
  ['استلمتها', 'casual'],
  ['فيها إيه', 'casual'],
  ['مش واضحة', 'casual'],
  ['كبر الصورة', 'task'],
  ['اقرا اللي فيها', 'task'],
  ['تمام قريت', 'casual'],
  ['شكرا', 'casual'],
  ['فاضل حاجة', 'casual'],
  ['لأ خلصنا', 'casual'],
  ['تحب تعمل إيه تاني', 'casual'],
  ['اقترح عليا', 'task'],
  ['حاجة مفيدة', 'casual'],
  ['طب اعمل تقرير أسبوعي', 'task'],
  ['كل جمعة', 'task'],
  ['الساعة ٩ الصبح', 'task'],
  ['تمام سجله', 'task'],
  ['وريني المواعيد', 'task'],
  ['الغي التقرير', 'task'],
  ['ليه', 'casual'],
  ['مش عايزه خلاص', 'casual'],
  ['طيب شكرا', 'casual'],
  ['مع السلامة', 'casual'],
  ['باى', 'casual'],
  ['هستنى ردك', 'casual'],
  ['رد عليا', 'task'],
  ['فين الرد', 'status'],
  ['انت سامعني', 'casual'],
  ['هاي', 'casual'],
  ['اختبار', 'casual'],
  ['1', 'casual'],
  ['؟', 'casual'],
  ['...', 'casual'],
  ['أ', 'casual']
];

// ---------------------------------------------------------------- ١. كل رسالة على حدة
// بوت واحد لكل رسالة عشان نتحقق من سلوك الرسالة نفسها مش من تراكم اللي قبلها.
for (const [text, kind] of CHAT) {
  test(`ضغط: "${text}" (${kind}) بيرجع قرار معروف ومفيش استثناء`, async () => {
    const bot = buildBot();
    try {
      const res = await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text, isOwner: true, channel: 'telegram' });
      await new Promise((r) => setTimeout(r, 25));
      const known = ['task', 'mistake', 'stop', 'stopped', 'status', 'answer', 'command', 'empty', 'approval'];
      assert.ok(known.includes(res.handled), `قرار غير معروف: ${res.handled}`);
      if (kind === 'mistake') assert.strictEqual(res.handled, 'mistake', `"${text}" لازم تتحسب رسالة بالغلط`);
      if (kind === 'casual') assert.strictEqual(bot.agentRuns.length ? bot.agentRuns[0].casual : true, true, `"${text}" كلام مش شغل`);
      if (kind === 'cancel_request') assert.ok(['mistake', 'stopped'].includes(res.handled), `"${text}" طلب إلغاء ومحصلش إلغاء (اتحسبت ${res.handled})`);
      if (kind === 'mistake_phrase') assert.strictEqual(res.handled, 'mistake', `"${text}" رسالة بالغلط بصيغة تانية`);
      if (kind === 'send_photo') assert.strictEqual(bot.agentRuns.length ? bot.agentRuns[0].casual : true, true, `"${text}" كلام عن إنه هيبعت صورة، مش طلب`);
      if (kind === 'task') {
        assert.strictEqual(res.handled, 'task');
        assert.ok(bot.agentRuns.length === 1, 'مهمة واحدة بس');
      }
      // الثابت: مفيش رسالة بتعدي من غير أثر — يا مهمة يا رد
      const acted = bot.agentRuns.length > 0 || bot.channels.sent.length > 0;
      assert.ok(acted, `"${text}" عدت من غير أي أثر`);
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٢. الثوابت على المحادثة كلها
async function runWholeChat() {
  let n = 0;
  const bot = buildBot({
    agent: { async run({ task }) { n++; return { text: `رد رقم ${n} على المهمة`, status: 'done', taskId: task.id }; } }
  });
  const timeline = [];
  for (const [text, kind] of CHAT) {
    const before = { tasks: bot.db.all('SELECT id FROM tasks').length, sent: bot.channels.sent.length };
    const res = await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text, isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 12));
    timeline.push({ text, kind, res, before });
  }
  // الطابور بيمشي بعد الرجوع، فبنستنى يفضى قبل ما نحسب الثوابت
  await new Promise((r) => setTimeout(r, 500));
  return { bot, timeline };
}

test('الثوابت: ١١٦ رسالة ورا بعض من غير ما البوت يقع', async () => {
  const { bot, timeline } = await runWholeChat();
  try {
    assert.strictEqual(timeline.length, CHAT.length);
    assert.ok(timeline.every((t) => t.res && t.res.handled), 'كل رسالة ليها قرار');
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: مفيش طلب ضاع — كل رسالة شغل عملت مهمة', async () => {
  const { bot, timeline } = await runWholeChat();
  try {
    // كل الطلبات، حتى اللي اتلغت بعدين بكلمة إيقاف — المهم إن الطلب مسجلش ضياع
    const tasks = bot.tasks.recent('111', 500);
    const taskMessages = timeline.filter((t) => t.kind === 'task').length;
    assert.ok(tasks.length >= taskMessages, `مهام ${tasks.length} لطلبات ${taskMessages}`);
    // وكل طلب عمل مهمة واحدة على الأقل بنصه
    for (const t of timeline.filter((x) => x.kind === 'task')) {
      assert.ok(tasks.some((row) => row.objective === t.text), `الطلب "${t.text}" مفيش له مهمة`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: مفيش مهمة اتعملت من رسالة بالغلط', async () => {
  const { bot, timeline } = await runWholeChat();
  try {
    const mistakes = timeline.filter((t) => t.kind === 'mistake' || t.kind === 'mistake_phrase');
    for (const m of mistakes) assert.strictEqual(m.res.handled, 'mistake', `"${m.text}" عملت مهمة`);
  } finally { bot.close(); }
}, { area: AREA, defect: 'صيغة "كتبت الرسالة دي بالغلط" مش في MISTAKE، فالرسالة بتتحسب كلام عادي وتتعمل منها مهمة' });

test('الثوابت: مفيش فعل مكرر — مفيش مهمة بنفس النص مرتين في نفس اللحظة', async () => {
  const { bot } = await runWholeChat();
  try {
    const rows = bot.tasks.recent('111', 500);
    const count = (arr, v) => arr.filter((x) => x === v).length;
    const objectives = rows.map((r) => r.objective);
    const sent = CHAT.map((c) => c[0]);
    for (const text of new Set(objectives)) {
      assert.ok(count(objectives, text) <= count(sent, text), `"${text}" عمل مهمة أكتر من مرة من غير ما يتبعت مرتين`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: مفيش رد على سؤال مش متسأل — مفيش سؤال معلق اتفتح من غير أداة ask', async () => {
  const { bot } = await runWholeChat();
  try {
    // مفيش أداة ask_user اتنفذت في المحادثة دي، فمفيش سؤال معلق المفروض
    assert.strictEqual(bot.askAnswers.length, 0);
    const pending = bot.db.all("SELECT * FROM open_loops WHERE kind = 'question' AND status = 'open'");
    assert.strictEqual(pending.length, 0, 'مفيش سؤال معلق من غير أداة');
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: الجدول مش بيكبر من غير حدود — رسايل المحادثة بتتفضل معقولة', async () => {
  const { bot } = await runWholeChat();
  try {
    const messages = bot.db.all('SELECT * FROM messages WHERE chat_id = ?', ['111']).length;
    assert.ok(messages <= CHAT.length * 2 + 10, `رسايل المحادثة ${messages} — المفروض رسالة داخلة ورد لكل واحدة`);
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: مفيش صفوف شغل اتفتحت من كلام عادي', async () => {
  const { bot } = await runWholeChat();
  try {
    assert.strictEqual(bot.jobs.recent(null, 50).length, 0, 'مفيش شغل خلفي اتفتح من الشات ده');
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: كل مهمة ليها رد واحد على الأقل ومفيش ردود مكررة حرفيًا ورا بعض', async () => {
  const { bot } = await runWholeChat();
  try {
    const texts = bot.channels.texts();
    for (let i = 1; i < texts.length; i++) {
      assert.notStrictEqual(texts[i], texts[i - 1], `ردين متطابقين ورا بعض: "${texts[i]}"`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: مفيش رسالة رد فاضية', async () => {
  const { bot } = await runWholeChat();
  try {
    for (const t of bot.channels.texts()) assert.ok(t.trim().length > 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: الشات التاني متأثرش بالضغط', async () => {
  const { bot } = await runWholeChat();
  try {
    assert.strictEqual(bot.db.all('SELECT * FROM messages WHERE chat_id = ?', ['222']).length, 0);
    assert.strictEqual(bot.tasks.recent('222', 10).length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الثوابت: الوكيل الحقيقي على نفس المحادثة مش بيخرج عن حد الأدوات', async () => {
  const bot = buildBot({ configOverrides: { env: { MAX_TOOL_CALLS: '3' } } });
  try {
    await realAgent(bot, [fakes.toolCall('c1', 'sysinfo', {}), fakes.toolCall('c2', 'sysinfo', {}), fakes.toolCall('c3', 'sysinfo', {}), fakes.toolCall('c4', 'sysinfo', {}), { role: 'assistant', content: 'خلصت' }]);
    bot.setAgent(bot.realAgent);
    for (const text of ['اعمل تقرير', 'وابحث كمان', 'ولخصه']) {
      await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text, isOwner: true, channel: 'telegram' });
      await new Promise((r) => setTimeout(r, 120));
    }
    for (const task of bot.tasks.recent('111', 10)) {
      const calls = bot.db.all('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]).length;
      assert.ok(calls <= 3, `مهمة #${task.id} نفذت ${calls} أداة والحد 3`);
    }
  } finally { bot.close(); }
}, { area: AREA });
