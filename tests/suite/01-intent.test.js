'use strict';
// ١) النية: أي رسالة بتبقى مهمة، وأي رسالة بتبقى كلام، وأي رسالة بتلغي اللي قبلها.
// كل سطر في الجداول دي رسالة حقيقية ممكن صاحب البوت يبعتها، واللي بنتحقق منه
// هو القرار اللي البوت بياخده عليها — مش مجرد إن الدالة بترجع بوليَن.
const { test, buildBot, sleep, assert } = require('./harness');
const guards = require('../../src/ai/guards');
const { STOP_WORDS } = require('../../src/bot/handler');

const AREA = 'intent';

// ---------------------------------------------------------------- أدوات مساعدة
async function send(bot, text, opts = {}) {
  const res = await bot.handler.handleInbound({
    chatKey: opts.chatKey || '111',
    fromId: opts.fromId || '111',
    text,
    isOwner: opts.isOwner !== false,
    channel: opts.channel || 'telegram',
    displayName: 'Owner',
    username: 'owner'
  });
  // الطابور بيمشي بعد الرجوع، فبنستنى دورة عشان نشوف الوكيل اشتغل ولا لأ
  await sleep(opts.wait == null ? 25 : opts.wait);
  return res;
}

function lastRun(bot) {
  return bot.agentRuns.length ? bot.agentRuns[bot.agentRuns.length - 1] : null;
}

// ---------------------------------------------------------------- ١. تصنيف الكلام
// كلام عادي: مش شغل، ومش محتاج أدوات.
const CASUAL = [
  'هاي', 'hi', 'hello', 'ok', 'تمام', 'ماشي', 'اه', 'لأ', 'ههههه', 'ههه',
  'شكرا', 'شكراً', 'تسلم', 'صباح الخير', 'مساء الخير', 'ازيك', 'إزيك',
  'عامل ايه', 'إيه الأخبار', 'اخبارك', 'x', 'o', 'دوري', 'العب', 'يلا',
  'كسبت', 'خسرت', '👍', '🙂', '😂', '❤️', 'lol', 'nice', 'good', 'okay',
  'السلام عليكم', 'صباح النور', 'تصبح على خير', 'باي', 'يلّا'
];

for (const msg of CASUAL) {
  test(`كلام عادي: "${msg}" مش شغل ومش بياخد أدوات`, async () => {
    assert.strictEqual(guards.isCasual(msg), true, `"${msg}" لازم تتحسب كلام عادي`);
    const bot = buildBot();
    try {
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'task', 'الكلام العادي بيتم الرد عليه من نفس مسار المهمة');
      const run = lastRun(bot);
      assert.ok(run, 'الوكيل لازم يتنادى عشان يرد');
      assert.strictEqual(run.casual, true, 'الكلام العادي لازم يروح للوكيل بعلامة كلام عادي (من غير أدوات)');
      assert.strictEqual(bot.channels.sent.length, 1, `رد واحد بس متوقع، وصل ${bot.channels.sent.length}`);
    } finally { bot.close(); }
  }, { area: AREA });
}

// رسائل شغل حقيقية: لازم تروح للوكيل كشغل (بأدوات).
const TASKS = [
  'ابحث لي عن أرخص لابتوب في مصر',
  'هات رابط صفحة الأسعار بتاعة الموقع ده',
  'نزّل صورة اللوجو من الموقع',
  'اعمل تقرير عن سوق الموبايلات',
  'سجّل دخول على الموقع وقلّي فيه إيه',
  'احجز لي طاولة في مطعم النيل بكرة',
  'ابعت رسالة لصاحبي على الواتساب',
  'لخّص لي المقالة دي',
  'ترجم النص ده للإنجليزي',
  'اشرح لي الفرق بين الموديلين',
  'اكتب لي إيميل لطلب عرض سعر',
  'راجع الفاتورة دي وقولّي فيها إيه',
  'قارن بين العرضين',
  'حلّل بيانات الملف ده',
  'افتح الموقع وشوف الأوقات',
  'قوليلي عن الشركة دي',
  'عايز أعرف سعر الشحن',
  'معلومات عن الفيزا',
  'بكام التذكرة',
  'إزاي أعمل ريستارت للراوتر',
  'ازاي اغير الباسورد',
  'طريقة تشغيل السيرفر',
  'خطوات عمل الحساب',
  'احسب الضريبة على ٢٥٠٠ جنيه',
  'خطة لشغل الأسبوع',
  'تقرير أسبوعي',
  'ايميل لمديري',
  'رسالة لصاحبي',
  'search for the cheapest vps',
  'find me a used phone',
  'book a table for two',
  'order a pizza',
  'download the pdf',
  'summarize this thread',
];

for (const msg of TASKS) {
  test(`طلب شغل: "${msg}" بيتعامل كمهمة بأدوات`, async () => {
    assert.strictEqual(guards.isCasual(msg), false, `"${msg}" لازم تتحسب شغل`);
    const bot = buildBot();
    try {
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'task');
      const run = lastRun(bot);
      assert.ok(run, 'الوكيل لازم يتنادى');
      assert.strictEqual(run.casual, false, 'طلب الشغل لازم يروح للوكيل من غير علامة الكلام العادي');
      assert.strictEqual(run.userText, msg, 'نص المهمة لازم يوصل زي ما هو');
    } finally { bot.close(); }
  }, { area: AREA });
}

// سؤال سعر أو خبر بسيط: لازم يبقى مهمة، مش كلام عادي يترد عليه من دماغ الموديل.
for (const msg of ['ما هي أسعار الذهب النهاردة', 'أحدث أخبار التقنية', 'سعر الدولار كام', 'أخبار مصر النهاردة']) {
  test(`سؤال سعر/خبر: "${msg}" لازم يبقى مهمة بأدوات`, async () => {
    const bot = buildBot();
    try {
      await send(bot, msg);
      const run = lastRun(bot);
      assert.ok(run, 'لازم يشتغل');
      assert.strictEqual(run.casual, false, `"${msg}" سؤال محتاج مصدر، مش كلام عادي`);
    } finally { bot.close(); }
  }, { area: AREA, defect: 'TASK_WORDS فيها "سعر" مش "أسعار"، ومفيش "أخبار" — فسؤال السعر أو الخبر بيتحسب كلام عادي وبيترد عليه من غير أي مصدر' });
}

// ---------------------------------------------------------------- ٢. رسالة بالغلط
const MISTAKES = [
  'كتبتها بالغلط',
  'كتبته بالغلط',
  'الرسالة دي غلط',
  'الرساله دي غلط',
  'بالغلط خلاص',
  'غلط في الكتابة',
  'مش قاصد',
  'مقصدتش',
  'متجاهلها',
  'تجاهلها',
  'انسى الموضوع',
  'انسي الرسالة',
  'مقصودش',
  'مش ده المقصود',
  'متجاهله'
];

for (const msg of MISTAKES) {
  test(`رسالة بالغلط: "${msg}" مش بتعمل مهمة جديدة`, async () => {
    const bot = buildBot();
    try {
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'mistake', `"${msg}" لازم تتحسب سحب للرسالة`);
      assert.strictEqual(bot.agentRuns.length, 0, 'مفيش شغل يتعمل على رسالة بالغلط');
      assert.strictEqual(bot.channels.sent.length, 1, 'رد واحد قصير بس');
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٣. التصحيح
// "لأ مش قصدي، أنا عايز كذا" = تصحيح، مش مهمة جديدة مبنية على القديمة.
const CORRECTIONS = [
  'لأ مش قصدي، عايز حاجة تانية',
  'لا لا، أنا أقصد التاني',
  'مش ده، عايز حاجة تانية خالص',
  'استنى، أنا كنت بقول حاجة تانية'
];

for (const msg of CORRECTIONS) {
  test(`تصحيح: "${msg}" بيتعامل كرسالة جديدة من صاحبك`, async () => {
    const bot = buildBot();
    try {
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'task', 'التصحيح رسالة جديدة بتتم');
      assert.ok(bot.agentRuns.length === 1, 'الوكيل بيتنادى مرة واحدة');
      assert.strictEqual(lastRun(bot).userText, msg);
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٤. كلمة واحدة شاردة
const STRAY = ['ع', 'ايه', '؟', '؟؟', '..', 'اوك', 'طيب', 'خلاص', 'مم'];

for (const msg of STRAY) {
  test(`كلمة شاردة: "${msg}" مش بتفتح مهمة طويلة`, async () => {
    const bot = buildBot();
    try {
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'task');
      const run = lastRun(bot);
      assert.ok(run, 'لازم يرد');
      assert.strictEqual(run.casual, true, `"${msg}" مش كلام شغل، فمينفعش ياخد أدوات`);
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٥. سلام وكلام عن البوت
const ABOUT_BOT = [
  'انت مين',
  'انت بتعمل ايه',
  'اسمك ايه',
  'انت شغال',
  'انتَ مين'
];

for (const msg of ABOUT_BOT) {
  test(`كلام عن البوت: "${msg}" رد عادي من غير أدوات`, async () => {
    const bot = buildBot();
    try {
      await send(bot, msg);
      const run = lastRun(bot);
      assert.ok(run, 'لازم يرد');
      assert.strictEqual(run.casual, true, 'سؤال عن البوت نفسه مش مهمة أدوات');
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٦. سؤال عن الحالة
const STATUS = [
  'وصلت لفين',
  'شغال على ايه',
  'بتعمل ايه',
  'عملت ايه',
  'بقالك قد ايه',
  'فاضل قد ايه',
  'خلصت ولا لسه'
];

for (const msg of STATUS) {
  test(`سؤال حالة: "${msg}" بيتعرف عليه كسؤال عن الشغل`, async () => {
    assert.strictEqual(guards.looksLikeStatusQuestion(msg), true, `"${msg}" لازم تتحسب سؤال حالة`);
    const bot = buildBot();
    try {
      const task = bot.tasks.create({ chatId: '111', objective: 'شغل قديم', grantLevel: 2, maxMinutes: 15 });
      bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
      const res = await send(bot, msg);
      assert.strictEqual(res.handled, 'status', `"${msg}" وقت مهمة شغالة لازم يتجاوب من حالة المهمة`);
      assert.strictEqual(bot.agentRuns.length, 0, 'سؤال الحالة مش مهمة جديدة');
      assert.strictEqual(res.taskId, task.id);
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٧. الإيقاف
for (const word of ['وقف', 'بس', 'كفاية', 'كفايه', 'بلاش', 'إلغاء', 'الغاء', 'stop', 'enough', 'cancel']) {
  test(`إيقاف: "${word}" وقت مهمة شغالة بيوقفها فعلاً`, async () => {
    assert.strictEqual(STOP_WORDS.test(word), true, `"${word}" لازم تتحسب إيقاف`);
    const bot = buildBot();
    try {
      const task = bot.tasks.create({ chatId: '111', objective: 'شغل طويل', grantLevel: 2, maxMinutes: 15 });
      bot.tasks.setStatus(task.id, 'running');
      const res = await send(bot, word);
      assert.strictEqual(res.handled, 'stopped', `"${word}" لازم يوقف المهمة`);
      assert.strictEqual(bot.tasks.get(task.id).status, 'cancelled');
      assert.strictEqual(bot.agentRuns.length, 0, 'مفيش مهمة جديدة على كلمة إيقاف');
    } finally { bot.close(); }
  }, { area: AREA });
}

// نفس الكلمات من غير مهمة شغالة: مش إيقاف، ومش شغل.
for (const word of ['بس', 'كفاية', 'بلاش']) {
  test(`"${word}" من غير مهمة شغالة: مش إيقاف ومش مهمة أدوات`, async () => {
    const bot = buildBot();
    try {
      const res = await send(bot, word);
      assert.notStrictEqual(res.handled, 'stopped', 'مفيش حاجة تتوقف وهي مش شغالة');
      const run = lastRun(bot);
      assert.ok(run, 'لازم يرد بأي حال');
      assert.strictEqual(run.casual, true);
    } finally { bot.close(); }
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٨. موافقة بالكلام
test('موافقة بالكلام: "موافق" بتحسم الطلب المعلق', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 15 });
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, '111', 'run_command', '{}', 1, 'pending', 'حساس', new Date().toISOString(), new Date(Date.now() + 60000).toISOString()]
    );
    const res = await send(bot, 'موافق');
    assert.strictEqual(res.handled, 'approval');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.lastInsertRowid]).status, 'approved');
  } finally { bot.close(); }
}, { area: AREA });

test('موافقة بالكلام: "لأ" بترفض الطلب', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 15 });
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, '111', 'run_command', '{}', 1, 'pending', 'حساس', new Date().toISOString(), new Date(Date.now() + 60000).toISOString()]
    );
    const res = await send(bot, 'لأ');
    assert.strictEqual(res.handled, 'approval');
    assert.strictEqual(res.decision, 'no');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.lastInsertRowid]).status, 'denied');
  } finally { bot.close(); }
}, { area: AREA });

test('موافقة خطر 3 بالكلمة لوحدها: بتطلب رقم الطلب بالظبط', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'دفع', grantLevel: 0, maxMinutes: 15 });
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, '111', 'browser_click', '{"text":"ادفع"}', 3, 'pending', 'لا رجعة فيه', new Date().toISOString(), new Date(Date.now() + 60000).toISOString()]
    );
    const res = await send(bot, 'موافق');
    assert.strictEqual(res.handled, 'approval_needs_id');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.lastInsertRowid]).status, 'pending',
      'الطلب لازم يفضل معلق لحد ما يكتب الرقم');
    assert.ok(bot.channels.last().includes(String(row.lastInsertRowid)), 'الرد لازم يقول رقم الطلب');
  } finally { bot.close(); }
}, { area: AREA });

test('موافقة خطر 3 بالرقم الصح: بتتنفذ', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'دفع', grantLevel: 0, maxMinutes: 15 });
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, '111', 'browser_click', '{"text":"ادفع"}', 3, 'pending', 'لا رجعة فيه', new Date().toISOString(), new Date(Date.now() + 60000).toISOString()]
    );
    const res = await send(bot, `موافق ${row.lastInsertRowid}`);
    assert.strictEqual(res.handled, 'approval');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.lastInsertRowid]).status, 'approved');
  } finally { bot.close(); }
}, { area: AREA });

test('موافقة برقم غلط: مفيش تنفيذ والرد بيقول الرقم الصح', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'دفع', grantLevel: 0, maxMinutes: 15 });
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, '111', 'browser_click', '{}', 1, 'pending', 'حساس', new Date().toISOString(), new Date(Date.now() + 60000).toISOString()]
    );
    const res = await send(bot, 'موافق 9999');
    assert.strictEqual(res.handled, 'approval_unknown_id');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.lastInsertRowid]).status, 'pending');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٩. الأوامر
for (const cmd of ['/start', '/help', '/status', '/new', '/history', '/memory', '/tools', '/cost']) {
  test(`أمر "${cmd}": بيرد نص جاهز من غير مهمة`, async () => {
    const bot = buildBot();
    try {
      const res = await send(bot, cmd);
      assert.strictEqual(res.handled, 'command');
      assert.strictEqual(bot.agentRuns.length, 0, 'الأمر مش مهمة');
      assert.ok(bot.channels.sent.length === 1 && bot.channels.last().length > 5, 'لازم يرد بنص');
    } finally { bot.close(); }
  }, { area: AREA });
}

test('أمر مش معروف: بيرد بقايمة الأوامر بدل ما يسكت', async () => {
  const bot = buildBot();
  try {
    const res = await send(bot, '/blabla');
    assert.strictEqual(res.handled, 'command');
    assert.ok(bot.channels.last().includes('أمر مش معروف'));
    assert.ok(bot.channels.last().includes('/help'));
  } finally { bot.close(); }
}, { area: AREA });

test('أمر جوه مهمة شغالة: بيتنفذ فورًا ومش بيتحسب إجابة على سؤال', async () => {
  const bot = buildBot();
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const res = await send(bot, '/status');
    assert.strictEqual(res.handled, 'command');
    assert.strictEqual(bot.agentRuns.length, 0);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١٠. مش المالك
test('رسالة من حد مش المالك: بتترفض ومبتوصلش للوكيل', async () => {
  const bot = buildBot();
  try {
    const res = await send(bot, 'ابحث لي عن حاجة', { fromId: '999', isOwner: false });
    assert.strictEqual(res.ignored, true);
    assert.strictEqual(bot.agentRuns.length, 0);
    assert.strictEqual(bot.channels.sent.length, 0, 'مفيش رد على حد مش المالك');
    const audit = bot.db.get("SELECT * FROM audit_log WHERE action = 'access.denied'");
    assert.ok(audit, 'المحاولة لازم تتسجل في التدقيق');
  } finally { bot.close(); }
}, { area: AREA });

test('رسالة فاضية: رد صريح إن النص مطلوب', async () => {
  const bot = buildBot();
  try {
    const res = await send(bot, '   ');
    assert.strictEqual(res.handled, 'empty');
    assert.strictEqual(bot.agentRuns.length, 0);
    assert.ok(bot.channels.last().length > 3);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١١. رد على سؤال مستني
test('رد على سؤال مستني: بيتحسب إجابة مش مهمة جديدة', async () => {
  const bot = buildBot();
  try {
    const waiting = bot.human.waitFor('ask:111', 5000);
    const res = await send(bot, 'القاهرة');
    assert.strictEqual(res.handled, 'answer');
    const got = await waiting;
    assert.deepStrictEqual(got, { ok: true, value: 'القاهرة' });
    assert.strictEqual(bot.agentRuns.length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('رد على سؤال مستني ومفيش مهمة: مفيش تأكيد زيادة', async () => {
  const bot = buildBot();
  try {
    bot.human.waitFor('ask:111', 3000);
    await send(bot, 'أيوه');
    const texts = bot.channels.texts();
    assert.strictEqual(texts.length, 0, `مفيش رسالة زيادة متوقعة، وصل: ${JSON.stringify(texts)}`);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١٢. رسايل مختلطة
test('إنجليزي بالكامل: بيتعامل زي العربي في التصنيف', async () => {
  const bot = buildBot();
  try {
    await send(bot, 'hello');
    assert.strictEqual(lastRun(bot).casual, true);
    bot.channels.reset();
    await send(bot, 'please find me the cheapest ticket to cairo');
    assert.strictEqual(lastRun(bot).casual, false);
  } finally { bot.close(); }
}, { area: AREA });

test('رسالة طويلة فيها طلب واضح: مهمة', async () => {
  const bot = buildBot();
  try {
    const long = 'بص أنا محتاج منك حاجة مهمة، عندي شغل بكرة وعايز أعرف أسعار التذاكر ' +
      'من القاهرة للإسكندرية، وكمان لو فيه عروض على القطر قولي، ولو مفيش قولي مش لاقي.';
    await send(bot, long);
    assert.strictEqual(lastRun(bot).casual, false);
    assert.strictEqual(lastRun(bot).userText, long, 'النص كامل لازم يوصل للوكيل');
  } finally { bot.close(); }
}, { area: AREA });

test('رسالة فيها كلمة شغل جوه كلام عادي: بتفضل شغل', async () => {
  const bot = buildBot();
  try {
    await send(bot, 'ابحث');
    assert.strictEqual(lastRun(bot).casual, false, 'كلمة "ابحث" لوحدها طلب بحث');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١٣. كومّل
test('"كمّل" لوحدها بعد مهمة متوقفة: لازم تكمل المهمة مش تبقى كلام', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 2, maxMinutes: 15 });
    bot.tasks.setStatus(task.id, 'paused', { last_error: 'وقفت' });
    await send(bot, 'كمّل');
    const run = lastRun(bot);
    assert.ok(run, 'لازم يكون فيه شغل');
    assert.strictEqual(run.casual, false, '"كمّل" مش كلام عادي لما فيه مهمة متوقفة');
    assert.strictEqual(bot.tasks.get(task.id).status !== 'paused', true, 'المهمة المتوقفة لازم ترجع شغالة');
  } finally { bot.close(); }
}, { area: AREA, defect: '"كمّل" بتتحسب كلام عادي (3 كلمات ومفيش كلمة شغل) فالمهمة المتوقفة مبتكملش' });

test('"كمل" بعد مهمة متوقفة: نفس الحاجة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 2, maxMinutes: 15 });
    bot.tasks.setStatus(task.id, 'paused', { last_error: 'وقفت' });
    await send(bot, 'كمل');
    assert.strictEqual(lastRun(bot).casual, false, '"كمل" لازم تكمل الشغل');
  } finally { bot.close(); }
}, { area: AREA, defect: 'نفس مشكلة "كمّل": الكلمة مش في قايمة الشغل ولا في كلمات الإيقاف' });

test('"continue" بالإنجليزي: نفس المشكلة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'report', grantLevel: 2, maxMinutes: 15 });
    bot.tasks.setStatus(task.id, 'paused', { last_error: 'stopped' });
    await send(bot, 'continue');
    assert.strictEqual(lastRun(bot).casual, false, '"continue" لازم تكمل الشغل');
  } finally { bot.close(); }
}, { area: AREA, defect: 'continue مش في TASK_WORDS، فبتتحسب كلام عادي' });

test('"كمّل" وفيه شغل شغال: بيتعامل كطلب جديد عادي', async () => {
  const bot = buildBot();
  try {
    bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const res = await send(bot, 'كمّل');
    assert.strictEqual(res.handled, 'task', 'بيتقفل عليه كطلب جديد في الطابور');
    assert.ok(bot.channels.sent.length >= 1, 'لازم يكون فيه تأكيد');
  } finally { bot.close(); }
}, { area: AREA });
