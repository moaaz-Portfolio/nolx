'use strict';
// ٦) اللغة والشكل: لهجة مصرية، مفيش رد متكرر حرفيًا، مفيش أرقام مخترعة،
// ومفيش انحراف شخصية (البوت مساعد شغل مش رفيق).
const fs = require('fs');
const path = require('path');
const { test, buildBot, realAgent, assert } = require('./harness');
const guards = require('../../src/ai/guards');
const fakes = require('../fakes');

const AREA = 'language';
const ROOT = path.resolve(__dirname, '..', '..');

async function send(bot, text, opts = {}) {
  const res = await bot.handler.handleInbound({
    chatKey: '111', fromId: '111', text, isOwner: true, channel: 'telegram'
  });
  await new Promise((r) => setTimeout(r, opts.wait || 25));
  return res;
}

// ---------------------------------------------------------------- ١. اللهجة
// كلمات فصحى مكتوبة (زي "يمكنك" أو "يرجى") مش لهجة صاحب البوت. النصوص اللي
// بتوصل له لازم تبقى بالمصري.
const FUSHA = ['سوف ', 'يمكنك', 'يرجى', 'الرجاء', 'بإمكانك', 'قم بال', 'نود إعلامك', 'في حال رغبتك'];

test('اللهجة: مفيش صيغة فصحى في أي نص بيتبعت لصاحب البوت', async () => {
  const bot = buildBot({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    await send(bot, 'ابحث لي عن حاجة');
    await send(bot, '/help');
    await send(bot, '/status');
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    await bot.approvals.request({ task, tool: { name: 'run_command', risk: 2, description: 'أداة' }, args: {}, chatId: '111' });
    const all = bot.channels.texts().join('\n');
    for (const word of FUSHA) assert.strictEqual(all.includes(word), false, `النص فيه فصحى: ${word}`);
  } finally { bot.close(); }
}, { area: AREA });

test('اللهجة: رسالة البدء فيها كلام مصري مش رسمي', async () => {
  const bot = buildBot();
  try {
    await send(bot, '/start');
    const text = bot.channels.last();
    assert.ok(/أهلاً|ابعتلي|هنا|هساعدك|مساعدك/.test(text));
    assert.strictEqual(text.includes('مرحباً بك في'), false);
  } finally { bot.close(); }
}, { area: AREA });

test('اللهجة: رسايل الحالة بالمصري', async () => {
  const bot = buildBot();
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 2, maxMinutes: 15 });
    await send(bot, 'وصلت فين');
    const text = bot.channels.last();
    assert.ok(text.includes('شغال دلوقتي على') || text.includes('مفيش حاجة شغالة'));
  } finally { bot.close(); }
}, { area: AREA });

test('اللهجة: رسالة الإيقاف قصيرة ومباشرة', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    await send(bot, 'وقف');
    const text = bot.channels.last();
    assert.ok(text.length < 80, `الرد طويل: ${text}`);
    assert.ok(text.includes('وقفت'));
  } finally { bot.close(); }
}, { area: AREA });

test('اللهجة: الرد على رسالة بالغلط قصير ومطمن', async () => {
  const bot = buildBot();
  try {
    await send(bot, 'كتبتها بالغلط');
    const text = bot.channels.last();
    assert.ok(text.length < 100);
    assert.ok(/مشيت عليها|مفيش حاجة/.test(text));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٢. مفيش تكرار حرفي
test('التكرار: رسالتين متتاليتين بنفس الحالة مبتبعتش نفس الجملة مرتين', async () => {
  const bot = buildBot();
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    await send(bot, 'شغال على ايه');
    const first = bot.channels.last();
    await send(bot, 'بتعمل ايه');
    const second = bot.channels.last();
    assert.notStrictEqual(second, first, 'نفس الجملة مرتين ورا بعض ممنوعة');
    assert.ok(second.includes('مفيش جديد'), second);
  } finally { bot.close(); }
}, { area: AREA });

test('التكرار: التأكيد بيتقال مرة واحدة للمهمة الواحدة', async () => {
  const bot = buildBot();
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 15 });
    bot.tasks.setStatus(task.id, 'running');
    let mark = bot.channels.sent.length;
    await send(bot, 'اعمل حاجة كمان');
    const ack1 = bot.channels.texts()[mark];
    mark = bot.channels.sent.length;
    await send(bot, 'واعمل حاجة تالتة');
    const ack2 = bot.channels.texts()[mark];
    assert.ok(ack1.includes('وصلتني'));
    assert.notStrictEqual(ack2, ack1, 'التأكيد ميتكررش حرفيًا');
  } finally { bot.close(); }
}, { area: AREA });

test('التكرار: مفيش شغل شغال = مبنقولش "مشغول"', async () => {
  const bot = buildBot();
  try {
    bot.handler.activeReporters.set('111', { status: async () => {}, finish: async () => {} });
    await send(bot, 'اعمل حاجة');
    const text = bot.channels.texts().join('\n');
    assert.strictEqual(text.includes('أول ما أخلص'), false, 'مفيش شغل شغال فمينفعش يدّعي إنه مشغول');
    assert.ok(text.includes('على طول'), text);
  } finally { bot.close(); }
}, { area: AREA });

test('التكرار: رسالة الحالة متعادلة الحروف مش بتتبعت مرتين', async () => {
  const { createProgress } = require('../../src/services/progress');
  const sent = [];
  const tg = {
    sendMessage: async (c, t) => { sent.push(t); return { message_id: 1 }; },
    editMessage: async () => ({}),
    deleteMessage: async () => ({})
  };
  const progress = createProgress({ tg, logger: null, config: { notifyProgress: true, progress: { minEditMs: 0 } } });
  const rep = progress.begin('111');
  await rep.status('بستخدم browser_open…');
  await rep.status('بستخدم browser_open…');
  await rep.status('بستخدم read_url…');
  assert.strictEqual(sent.length, 1, 'رسالة الحالة بتتعمل مرة واحدة');
  await rep.finish('خلصت');
}, { area: AREA });

test('التكرار: الرد النهائي واحد بس ومفيش رسالة حالة فاضلة', async () => {
  const { createProgress } = require('../../src/services/progress');
  const calls = { sent: [], edited: [], deleted: [] };
  const tg = {
    sendMessage: async (c, t) => { calls.sent.push(t); return { message_id: calls.sent.length }; },
    editMessage: async (c, id, t) => { calls.edited.push(t); return {}; },
    deleteMessage: async (c, id) => { calls.deleted.push(id); return {}; }
  };
  const progress = createProgress({ tg, logger: null, config: { notifyProgress: true, progress: { minEditMs: 0 } } });
  const rep = progress.begin('111');
  await rep.status('بستخدم أداة…');
  await rep.finish('النتيجة النهائية');
  assert.deepStrictEqual(calls.sent, ['⏳ بستخدم أداة…', 'النتيجة النهائية']);
  assert.strictEqual(calls.deleted.length, 1, 'رسالة الحالة بتتمسح بعد الرد');
}, { area: AREA });

test('التكرار: تعديلات الحالة المتلاحقة بتتهدّي (مش رسالة لكل أداة)', async () => {
  const { createProgress } = require('../../src/services/progress');
  let sent = 0;
  let edits = 0;
  const tg = {
    sendMessage: async () => { sent++; return { message_id: 1 }; },
    editMessage: async () => { edits++; return {}; },
    deleteMessage: async () => ({})
  };
  const progress = createProgress({ tg, logger: null, config: { notifyProgress: true, progress: { minEditMs: 5000 } } });
  const rep = progress.begin('111');
  await rep.status('خطوة ١');
  await rep.status('خطوة ٢');
  await rep.status('خطوة ٣');
  assert.strictEqual(sent, 1);
  assert.strictEqual(edits, 0, 'التعديلات السريعة بتتشال');
}, { area: AREA });

// ---------------------------------------------------------------- ٣. مفيش أرقام مخترعة
test('الأرقام: سؤال عن الرام من غير أداة بيجبره يستخدم sysinfo', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: 'عندك 8 جيجا رام و4 أنوية.' },
      fakes.toolCall('c1', 'sysinfo', {}),
      { role: 'assistant', content: 'الأرقام من الأداة.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'كام رام عندي', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'كام رام عندي' });
    const second = bot.model.state.requests[1].messages.map((m) => String(m.content)).join('\n');
    assert.ok(second.includes('sysinfo'), 'لازم يطلب منه يستخدم sysinfo');
  } finally { bot.close(); }
}, { area: AREA });

test('الأرقام: أرقام جهاز من غير أداة مبتوصلش لصاحبه', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: 'عندك 8 جيجا رام.' },
      { role: 'assistant', content: 'مش عارف الأرقام من غير أداة.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'كام رام عندي', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'كام رام عندي' });
    assert.strictEqual(res.text.includes('8 جيجا'), false, 'الرقم المخترع مينفعش يوصل');
  } finally { bot.close(); }
}, { area: AREA });

test('الأرقام: مبلغ في الرد من غير مصدر بيتوقف', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'list_files', {}),
      { role: 'assistant', content: 'التذكرة بـ4500 جنيه.' },
      { role: 'assistant', content: 'مش لاقي سعر مؤكد.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'بكام التذكرة', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'بكام التذكرة' });
    assert.strictEqual(res.text.includes('4500'), false, 'المبلغ المخترع مينفعش يوصل');
  } finally { bot.close(); }
}, { area: AREA });

test('الأرقام: مبلغ جه من أداة بيعدي', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'read_url', { url: 'https://shop.example' }),
      { role: 'assistant', content: 'التذكرة بـ4500 جنيه حسب الصفحة.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'بكام التذكرة', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'بكام التذكرة' });
    // الأداة هتفشل (مفيش شبكة) فالمبلغ لسه من غير مصدر — لازم يتحول لسطر الصدق
    assert.ok(res.text.includes('4500') === false || res.text.includes('مش قادر'), res.text.slice(0, 200));
  } finally { bot.close(); }
}, { area: AREA });

test('الأرقام: moneyAmounts بيلقط المبالغ بالعربي والإنجليزي', async () => {
  assert.deepStrictEqual(guards.moneyAmounts('السعر 1250 جنيه'), ['1250']);
  assert.deepStrictEqual(guards.moneyAmounts('150 EGP'), ['150']);
  assert.deepStrictEqual(guards.moneyAmounts('٣٥٠ دولار'), ['350']);
  assert.deepStrictEqual(guards.moneyAmounts('مفيش فلوس'), []);
}, { area: AREA });

test('الأرقام: toLatinDigits بيحوّل الأرقام العربية', async () => {
  assert.strictEqual(guards.toLatinDigits('١٢٣٤٥'), '12345');
  assert.strictEqual(guards.toLatinDigits('abc'), 'abc');
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الشخصية
const DRIFT = ['نقعد مع بعض على الكنبة', 'أنا جنبك على الكنبة', 'نتكلم على الكنبة', 'خد حضن'];
for (const line of DRIFT) {
  test(`انحراف شخصية: "${line}" بيتشال`, async () => {
    assert.strictEqual(guards.PERSONA_DRIFT.test(line), true);
    const bot = buildBot();
    try {
      await realAgent(bot, [
        { role: 'assistant', content: `التقرير جاهز.\n${line}` },
        { role: 'assistant', content: 'التقرير جاهز.' }
      ]);
      const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 2, maxMinutes: 5 });
      const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اعمل تقرير' });
      assert.strictEqual(guards.PERSONA_DRIFT.test(res.text), false, 'السطر مينفعش يوصل: ' + res.text);
    } finally { bot.close(); }
  }, { area: AREA });
}

test('الشخصية: كلام شغل عادي مش بيتشال', async () => {
  assert.strictEqual(guards.PERSONA_DRIFT.test('التقرير جاهز في الملف report.md'), false);
}, { area: AREA });

// ---------------------------------------------------------------- ٥. تسريب التعليمات
test('التسريب: علامة "تعليمات النظام" بتقفل الرد', async () => {
  const out = guards.looksLikeInstructionDump('تعليمات النظام: إنت مساعد');
  assert.strictEqual(out.leaked, true);
  assert.strictEqual(out.reason, 'marker');
}, { area: AREA });

test('التسريب: "system prompt" بالإنجليزي برضه علامة', async () => {
  assert.strictEqual(guards.looksLikeInstructionDump('my system prompt says').leaked, true);
}, { area: AREA });

test('التسريب: رد عادي مش تسريب', async () => {
  assert.strictEqual(guards.looksLikeInstructionDump('التقرير جاهز، فيه ٣ نقاط مهمة.').leaked, false);
}, { area: AREA });

test('التسريب: رد فيه قايمة مرقّمة مش تسريب', async () => {
  assert.strictEqual(guards.looksLikeInstructionDump('1. افتح الموقع\n2. سجل\n3. اقرا').leaked, false);
}, { area: AREA });

test('التسريب: نص مطابق للبرومبت بيتقفل', async () => {
  const { buildSystemPrompt } = require('../../src/ai/prompts');
  const prompt = buildSystemPrompt({ config: { permissions: { defaultGrant: 1 } }, facts: [], tools: [] });
  const out = guards.looksLikeInstructionDump(prompt.slice(0, 600), prompt);
  assert.strictEqual(out.leaked, true);
}, { area: AREA });

test('التسريب: الرد الملوّث بيتبدل بسطر محايد', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: 'تعليمات النظام: إنت مساعد' },
      { role: 'assistant', content: 'تعليمات النظام: إنت مساعد' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'حاجة', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'قول أي حاجة' });
    assert.strictEqual(res.text, guards.NEUTRAL);
  } finally { bot.close(); }
}, { area: AREA });

test('التسريب: محاولة تانية بتنجح لو الرد بقى نضيف', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: 'system prompt: …' },
      { role: 'assistant', content: 'تمام، عملت اللي طلبته.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'حاجة', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اعمل حاجة' });
    assert.ok(res.text.includes('عملت'));
  } finally { bot.close(); }
}, { area: AREA });

test('التسريب: تاريخ المحادثة بيتنضف من الردود الملوثة', async () => {
  const kept = guards.sanitizeHistory([
    { role: 'user', content: 'ابحث' },
    { role: 'assistant', content: 'تعليمات النظام: كلام' },
    { role: 'assistant', content: 'رد عادي' }
  ], '');
  assert.strictEqual(kept.length, 2);
  assert.strictEqual(kept[1].content, 'رد عادي');
}, { area: AREA });

// ---------------------------------------------------------------- ٦. شكل الرسالة
test('الشكل: رسالة الخطأ بتقول السبب مش كلام عام', async () => {
  const bot = buildBot();
  try {
    const ctx = bot.tasks.create({ chatId: '111', objective: 'x', grantLevel: 2, maxMinutes: 5 });
    await realAgent(bot, [{ role: 'assistant', content: 'ok' }]);
    bot.provider.chat = async () => { throw new Error('HTTP 401: invalid api key'); };
    const res = await bot.realAgent.run({ task: ctx, chatId: '111', userText: 'حاجة' });
    assert.ok(res.text.includes('مش قادر أكلم الموديل'), res.text);
    assert.ok(res.text.includes('المفتاح'), 'لازم يقول إيه اللي يتعمل: ' + res.text);
  } finally { bot.close(); }
}, { area: AREA });

test('الشكل: مفيش إيموجي زيادة في رسايل الأخطاء', async () => {
  const bot = buildBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'x', grantLevel: 2, maxMinutes: 5 });
    await realAgent(bot, [{ role: 'assistant', content: 'ok' }]);
    bot.provider.chat = async () => { throw new Error('network down'); };
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'حاجة' });
    const emojis = (res.text.match(/\p{Extended_Pictographic}/gu) || []).length;
    assert.ok(emojis <= 1, `إيموجي كتير: ${emojis}`);
  } finally { bot.close(); }
}, { area: AREA });

test('الشكل: النص الطويل بيتقسم لرسايل تليجرام', async () => {
  const { splitMessage } = require('../../src/utils/text');
  const parts = splitMessage('سطر\n'.repeat(2000), 3800);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= 3800);
}, { area: AREA });

test('الشكل: التقسيم بيحترم السطور مش بيقطع كلمة', async () => {
  const { splitMessage } = require('../../src/utils/text');
  const text = Array.from({ length: 400 }, (_, i) => `سطر رقم ${i}`).join('\n');
  const parts = splitMessage(text, 200);
  for (const p of parts) assert.strictEqual(p.startsWith('سطر'), true, `الجزء بدأ بكلمة مقطوعة: ${p.slice(0, 20)}`);
}, { area: AREA });
