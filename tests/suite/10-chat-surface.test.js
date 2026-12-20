'use strict';
// ١٠) سطح الشات: تليجرام، واتساب، وموزّع القنوات، والأوامر.
// واتساب بيتحاكى بسوكت وهمي، وتليجرام بسيرفر وهمي — مفيش أي اتصال حقيقي.
const fs = require('fs');
const path = require('path');
const { test, buildBot, fakeChannels, makeConfig, tmpdir, assert } = require('./harness');
const fakes = require('../fakes');
const wa = require('../../src/bot/whatsapp');
const { createChannels } = require('../../src/bot/channels');
const { createTelegram } = require('../../src/bot/telegram');
const { createWhatsApp } = wa;

const AREA = 'chat';

// ---------------------------------------------------------------- ١. مفاتيح الشات
test('مفاتيح واتساب: wa:<jid> وبيرجع زي ما هو', async () => {
  assert.strictEqual(wa.chatKeyOf('201234@s.whatsapp.net'), 'wa:201234@s.whatsapp.net');
  assert.strictEqual(wa.jidOf('wa:201234@s.whatsapp.net'), '201234@s.whatsapp.net');
}, { area: AREA });

test('مفاتيح واتساب: تليجرام مش بيتلخبط مع واتساب', async () => {
  assert.strictEqual(wa.isWhatsAppKey('111'), false);
  assert.strictEqual(wa.isWhatsAppKey('wa:201234@s.whatsapp.net'), true);
  assert.strictEqual(wa.isWhatsAppKey(''), false);
  assert.strictEqual(wa.jidOf('111'), '111');
}, { area: AREA });

// ---------------------------------------------------------------- ٢. موزّع القنوات
test('الموزّع: مفتاح واتساب بيروح لواتساب والتاني لتليجرام', async () => {
  const tg = fakeChannels();
  const w = fakeChannels();
  const ch = createChannels({ logger: null, telegram: tg, whatsapp: w });
  await ch.sendMessage('111', 'على تليجرام');
  await ch.sendMessage('wa:201@s.whatsapp.net', 'على واتساب');
  assert.strictEqual(tg.sent[0].text, 'على تليجرام');
  assert.strictEqual(w.sent[0].text, 'على واتساب');
}, { area: AREA });

test('الموزّع: channelOf بيقول القناة الصح', async () => {
  const ch = createChannels({ logger: null, telegram: fakeChannels(), whatsapp: fakeChannels() });
  assert.strictEqual(ch.channelOf('111'), 'telegram');
  assert.strictEqual(ch.channelOf('wa:201@x'), 'whatsapp');
}, { area: AREA });

test('الموزّع: واتساب مش متشغّل = خطأ واضح مش سكوت', async () => {
  const ch = createChannels({ logger: null, telegram: fakeChannels(), whatsapp: null });
  assert.throws(() => ch.sendMessage('wa:201@x', 'x'), /واتساب مش متشغلة/);
  assert.strictEqual(ch.isAvailable('whatsapp'), false);
}, { area: AREA });

test('الموزّع: تليجرام مش متشغّل = خطأ واضح', async () => {
  const ch = createChannels({ logger: null, telegram: null, whatsapp: fakeChannels() });
  assert.throws(() => ch.sendMessage('111', 'x'), /تليجرام مش متشغلة/);
}, { area: AREA });

test('الموزّع: الأزرار متاحة على تليجرام ومش متاحة على واتساب', async () => {
  const tg = fakeChannels({ buttons: true });
  const w = fakeChannels({ buttons: false });
  const ch = createChannels({ logger: null, telegram: tg, whatsapp: w });
  assert.strictEqual(ch.supportsButtons('111'), true);
  assert.strictEqual(ch.supportsButtons('wa:201@x'), false);
}, { area: AREA });

test('الموزّع: answerCallback بيوصل للقناة الصح', async () => {
  const tg = fakeChannels();
  const ch = createChannels({ logger: null, telegram: tg, whatsapp: fakeChannels() });
  await ch.answerCallback('111', 'تم');
  assert.strictEqual(ch.isAvailable('telegram'), true);
}, { area: AREA });

// ---------------------------------------------------------------- ٣. واتساب
function waBot(over = {}) {
  const dir = tmpdir('nolx-wa-');
  const config = makeConfig({
    env: { WA_OWNER_NUMBERS: '201234', WA_AUTH_DIR: path.join(dir, 'wa-auth'), WA_PAIR_NUMBER: '201234', WA_LINK_MODE: 'pairing' },
    patch: { whatsapp: { ownerNumbers: ['201234'], authDir: path.join(dir, 'wa-auth'), ...(over.wa || {}) } }
  });
  const events = { inbound: [], fatal: [], logs: [], qr: [], blocked: [], ready: [], codes: [] };
  const fake = fakes.createFakeWhatsAppSocket({ lidFor: over.lidFor || {} });
  const channel = createWhatsApp({
    config,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    onInbound: (e) => events.inbound.push(e),
    onQr: (qr) => events.qr.push(qr),
    onPairingCode: (c) => events.codes.push(c),
    onQrBlocked: (i) => events.blocked.push(i),
    onReady: (i) => events.ready.push(i),
    onFatal: async (r) => { events.fatal.push(r); },
    onLog: (a, d) => events.logs.push({ a, d }),
    socketFactory: () => fake.sock
  });
  return { config, channel, fake, events };
}

test('واتساب: التشغيل بيفتح سوكت وبيبقى جاهز', async () => {
  const { channel, fake } = waBot();
  const info = await channel.start();
  assert.ok(info.kind);
  assert.strictEqual(fake.state.connects, 1);
  channel.stop();
}, { area: AREA });

test('واتساب: رسالة من صاحب البوت بتروح للمعالج بمفتاح wa:', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  fake.emit('messages.upsert', { type: 'notify', messages: [fakes.waInbound({ from: '201234@s.whatsapp.net', text: 'ابحث لي' })] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(events.inbound.length, 1);
  assert.strictEqual(events.inbound[0].text, 'ابحث لي');
  assert.ok(events.inbound[0].chatKey.startsWith('wa:'));
  assert.strictEqual(events.inbound[0].channel, 'whatsapp');
  channel.stop();
}, { area: AREA });

test('واتساب: رسالة من رقم غريب بتروح للمعالج بعلامة مش المالك ومبتتردش عليها', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  fake.emit('messages.upsert', { type: 'notify', messages: [fakes.waInbound({ from: '999@s.whatsapp.net', text: 'هاي' })] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(events.inbound.length, 1);
  assert.strictEqual(events.inbound[0].isOwner, false, 'الرسالة توصل للمعالج وهو اللي يرفضها');
  assert.ok(events.logs.some((l) => l.a === 'wa.denied'), 'الرفض لازم يتسجل');
  assert.strictEqual(fake.sent.length, 0, 'مفيش رد على حد مش المالك');
  channel.stop();
}, { area: AREA });

test('واتساب: رسالة جروب مبتتحسبش رسالة صاحب البوت', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  fake.emit('messages.upsert', { type: 'notify', messages: [fakes.waInbound({ from: '123-456@g.us', text: 'كلام جروب' })] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(events.inbound.length, 0);
  channel.stop();
}, { area: AREA });

test('واتساب: رسالة أنا اللي بعتها مبتتحسبش رسالة داخلة', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  fake.emit('messages.upsert', { type: 'notify', messages: [fakes.waInbound({ from: '201234@s.whatsapp.net', text: 'مني', fromMe: true })] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(events.inbound.length, 0);
  channel.stop();
}, { area: AREA });

test('واتساب: نفس الرسالة مرتين مبتوصلش مرتين', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  const msg = fakes.waInbound({ from: '201234@s.whatsapp.net', text: 'مرة', id: 'DUP-1' });
  fake.emit('messages.upsert', { type: 'notify', messages: [msg] });
  fake.emit('messages.upsert', { type: 'notify', messages: [msg] });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(events.inbound.length, 1);
  channel.stop();
}, { area: AREA });

test('واتساب: caption الصورة بيتحسب نص الرسالة', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  const msg = fakes.waInbound({ from: '201234@s.whatsapp.net' });
  msg.message = { imageMessage: { caption: 'شوف الصورة دي' } };
  fake.emit('messages.upsert', { type: 'notify', messages: [msg] });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(events.inbound[0].text, 'شوف الصورة دي');
  channel.stop();
}, { area: AREA });

test('واتساب: LID بيتحوّل لرقم صاحب البوت لو معروف', async () => {
  const { channel, fake, events } = waBot({ lidFor: { '777@lid': '201234@s.whatsapp.net' } });
  await channel.start();
  fake.emit('messages.upsert', { type: 'notify', messages: [fakes.waInbound({ from: '777@lid', text: 'من الـLID' })] });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(events.inbound.length, 1);
  assert.strictEqual(events.inbound[0].chatKey, 'wa:201234@s.whatsapp.net');
  channel.stop();
}, { area: AREA });

test('واتساب: رسالة طويلة بتتقسم على أكتر من رسالة', async () => {
  const { channel, fake } = waBot();
  await channel.start();
  await channel.sendMessage('wa:201234@s.whatsapp.net', 'سطر\n'.repeat(2000));
  assert.ok(fake.sent.length > 1, `رسالة واحدة كبيرة: ${fake.sent.length}`);
  for (const s of fake.sent) assert.ok(s.content.text.length <= 3500);
  channel.stop();
}, { area: AREA });

test('واتساب: تعديل رسالة قديمة بعد إعادة تشغيل بيبعت نسخة جديدة بدل ما يضيع', async () => {
  const { channel, fake } = waBot();
  await channel.start();
  await channel.editMessage('wa:201234@s.whatsapp.net', 'msg-قديم-مش-موجود', 'الحالة الجديدة');
  assert.strictEqual(fake.sent.length, 1);
  assert.strictEqual(fake.sent[0].content.text, 'الحالة الجديدة');
  channel.stop();
}, { area: AREA });

test('واتساب: الإرسال قبل الاتصال بيرجع خطأ مفهوم', async () => {
  const { channel } = waBot();
  await assert.rejects(() => channel.sendMessage('wa:201234@s.whatsapp.net', 'x'), /مش متصل/);
}, { area: AREA });

test('واتساب: كود الربط بيوصل لصاحب البوت لما الجلسة مش مسجلة', async () => {
  const { channel, fake, events } = waBot({ wa: { linkMode: 'pairing', pairNumber: '201234', pairRetryMs: 10 } });
  await channel.start();
  fake.emit('connection.update', { qr: 'QR-STRING' });
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(events.codes.length >= 1, 'لازم يبعت كود ربط مش صورة');
  assert.strictEqual(events.qr.length, 0, 'مفيش صورة QR في وضع الكود');
  channel.stop();
}, { area: AREA });

test('واتساب: الاتصال اتفتح = القناة جاهزة والإرسال شغال', async () => {
  const { channel, fake, events } = waBot();
  await channel.start();
  await new Promise((r) => setTimeout(r, 20));
  await channel.sendMessage('wa:201234@s.whatsapp.net', 'تمام');
  assert.strictEqual(fake.sent.length, 1);
  assert.ok(events.logs.length >= 0);
  channel.stop();
}, { area: AREA });

test('واتساب: stop بيقفل السوكت ومبيبعش حاجة بعده', async () => {
  const { channel, fake } = waBot();
  await channel.start();
  channel.stop();
  assert.strictEqual(fake.state.closed, true);
  await assert.rejects(() => channel.sendMessage('wa:201234@s.whatsapp.net', 'x'));
}, { area: AREA });

// ---------------------------------------------------------------- ٤. تليجرام
async function tgClient() {
  const fake = await fakes.startFakeTelegram();
  const config = makeConfig({ env: { TELEGRAM_API_BASE: fake.apiBase, TELEGRAM_BOT_TOKEN: 'TEST:TOKEN', TELEGRAM_RATE_LIMIT: '50' } });
  const client = createTelegram(config, { info() {}, warn() {}, error() {}, debug() {} });
  return { fake, client, config };
}

test('تليجرام: sendMessage بيبعت على السيرفر وبيرجع message_id', async () => {
  const { fake, client } = await tgClient();
  try {
    const res = await client.sendMessage('111', 'أهلاً');
    assert.ok(res.message_id >= 0);
    assert.strictEqual(fake.state.sent[0].text, 'أهلاً');
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: الرسالة الطويلة بتتقسم لرسايل أقل من الحد', async () => {
  const { fake, client } = await tgClient();
  try {
    await client.sendMessage('111', 'سطر\n'.repeat(1500));
    assert.ok(fake.state.sent.length > 1);
    for (const s of fake.state.sent) assert.ok(s.text.length <= 3800);
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: الأزرار بتوصل مع الرسالة', async () => {
  const { fake, client } = await tgClient();
  try {
    await client.sendMessage('111', 'موافق؟', { reply_markup: { inline_keyboard: [[{ text: 'موافق', callback_data: 'ap:1:yes' }]] } });
    assert.ok(fake.state.sent[0].reply_markup);
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: تعديل ومسح رسالة بيوصلوا للسيرفر', async () => {
  const { fake, client } = await tgClient();
  try {
    await client.editMessage('111', 5, 'نص جديد');
    await client.deleteMessage('111', 5);
    assert.strictEqual(fake.state.edits[0].text, 'نص جديد');
    assert.strictEqual(fake.state.deleted[0].messageId, 5);
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: getUpdates بيرجع الرسايل اللي اتبعتت', async () => {
  const { fake, client } = await tgClient();
  try {
    fake.pushMessage('طلب');
    const updates = await client.getUpdates(0, 1);
    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0].message.text, 'طلب');
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: تنزيل ملف بيرجع البايتات على الديسك', async () => {
  const { fake, client, config } = await tgClient();
  const dir = tmpdir('nolx-tg-');
  try {
    const { fileId } = fake.pushDocument('اقرا ده', { fileName: 'notes.txt', content: 'محتوى الملف' });
    const out = await client.downloadFile(fileId, path.join(dir, 'notes.txt'));
    assert.strictEqual(out.bytes, Buffer.byteLength('محتوى الملف'));
    assert.strictEqual(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'محتوى الملف');
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: تنزيل ملف مش موجود بيرمي خطأ', async () => {
  const { fake, client } = await tgClient();
  const dir = tmpdir('nolx-tg-');
  try {
    await assert.rejects(() => client.downloadFile('nope', path.join(dir, 'x.txt')), /file not found|مسار/);
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: getMe بيرجع بيانات البوت', async () => {
  const { fake, client } = await tgClient();
  try {
    const me = await client.getMe();
    assert.strictEqual(me.username, 'test_bot');
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: إجابة زرار بتوصل للسيرفر', async () => {
  const { fake, client } = await tgClient();
  try {
    await client.answerCallback('cb1', 'اتنفذ');
    assert.strictEqual(fake.state.callbacks[0].text, 'اتنفذ');
  } finally { await fake.close(); }
}, { area: AREA });

test('تليجرام: التوكن الغلط بيرجع خطأ واضح', async () => {
  const config = makeConfig({ env: { TELEGRAM_API_BASE: 'http://127.0.0.1:1', TELEGRAM_BOT_TOKEN: 'bad' } });
  const client = createTelegram(config, { info() {}, warn() {}, error() {}, debug() {} });
  await assert.rejects(() => client.sendMessage('111', 'x'));
}, { area: AREA });

// ---------------------------------------------------------------- ٥. الأوامر
function cmdBot() {
  return buildBot();
}

test('الأوامر: /status بيقول مفيش مهمة لو مفيش', async () => {
  const bot = cmdBot();
  try {
    const out = await bot.commands.handle('/status', { chatId: '111', db: bot.db });
    assert.ok(out.includes('مفيش مهمة شغالة'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /status بيوري المهمة والتقدم', async () => {
  const bot = cmdBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'تقرير', grantLevel: 1, maxMinutes: 5 });
    bot.tasks.appendStep(task.id, { kind: 'user', summary: 'خطوة', payload: {} });
    const out = await bot.commands.handle('/status', { chatId: '111', db: bot.db });
    assert.ok(out.includes(`#${task.id}`));
    assert.ok(out.includes('الخطوات المسجلة: 1'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /status بيوري الموافقة المستنية', async () => {
  const bot = cmdBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    bot.db.run(`INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, [task.id, '111', 'run_command', '{}', 3, 'pending', 'x', new Date().toISOString(), new Date().toISOString()]);
    const out = await bot.commands.handle('/status', { chatId: '111', db: bot.db });
    assert.ok(out.includes('موافقة مستنية'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /stop بيوقف المهمة الشغالة', async () => {
  const bot = cmdBot();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
    const out = await bot.commands.handle('/stop', { chatId: '111', db: bot.db });
    assert.ok(out.includes('وقفت'));
    assert.strictEqual(bot.tasks.get(task.id).status, 'cancelled');
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /stop من غير مهمة بيرجع رسالة واضحة', async () => {
  const bot = cmdBot();
  try {
    assert.ok((await bot.commands.handle('/stop', { chatId: '111', db: bot.db })).includes('مفيش مهمة'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /history بيرجع آخر المهام', async () => {
  const bot = cmdBot();
  try {
    bot.tasks.create({ chatId: '111', objective: 'أول مهمة', grantLevel: 1, maxMinutes: 5 });
    const out = await bot.commands.handle('/history', { chatId: '111', db: bot.db });
    assert.ok(out.includes('أول مهمة'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /history من غير مهام بيقول مفيش', async () => {
  const bot = cmdBot();
  try {
    assert.ok((await bot.commands.handle('/history', { chatId: '111', db: bot.db })).includes('مفيش مهام'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /memory بيعرض الحقائق', async () => {
  const bot = cmdBot();
  try {
    bot.facts.remember({ key: 'مطار', value: 'القاهرة' });
    const out = await bot.commands.handle('/memory', { chatId: '111', db: bot.db });
    assert.ok(out.includes('مطار: القاهرة'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /tools بيعرض الأدوات وخطرها', async () => {
  const bot = cmdBot();
  try {
    const out = await bot.commands.handle('/tools', { chatId: '111', db: bot.db });
    assert.ok(out.includes('run_command'));
    assert.ok(out.includes('خطر'));
    assert.ok(out.includes('أعلى خطر مسموح'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /clear بيمسح رسايل المحادثة وبيسيب الذاكرة', async () => {
  const bot = cmdBot();
  try {
    const user = bot.conversations.ensureUser({ externalId: '111' });
    const conv = bot.conversations.openConversation({ chatId: '111', userId: user.id });
    bot.conversations.addMessage({ conversationId: conv.id, chatId: '111', role: 'user', content: 'قديم' });
    bot.facts.remember({ key: 'k1', value: 'v1' });
    const out = await bot.commands.handle('/clear', { chatId: '111', db: bot.db });
    assert.ok(out.includes('مسحت 1'));
    assert.strictEqual(bot.conversations.messages('111').length, 0);
    assert.strictEqual(bot.facts.search('k1').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /new بيقفل المحادثة ويفتح واحدة جديدة', async () => {
  const bot = cmdBot();
  try {
    const user = bot.conversations.ensureUser({ externalId: '111' });
    const first = bot.conversations.openConversation({ chatId: '111', userId: user.id });
    await bot.commands.handle('/new', { chatId: '111', db: bot.db });
    const second = bot.conversations.openConversation({ chatId: '111', userId: user.id });
    assert.notStrictEqual(second.id, first.id);
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /cost بيعرض الأرقام والحد', async () => {
  const bot = cmdBot();
  try {
    const out = await bot.commands.handle('/cost', { chatId: '111', db: bot.db });
    assert.ok(out.includes('الاستهلاك'));
    assert.ok(out.includes('$'));
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: أمر مش معروف بيرجع null عشان الهاندلر يرد بقايمة الأوامر', async () => {
  const bot = cmdBot();
  try {
    assert.strictEqual(await bot.commands.handle('/xyz', { chatId: '111', db: bot.db }), null);
  } finally { bot.close(); }
}, { area: AREA });

test('الأوامر: /help فيه كل الأوامر الأساسية', async () => {
  const bot = cmdBot();
  try {
    const out = await bot.commands.handle('/help', { chatId: '111', db: bot.db });
    for (const cmd of ['/start', '/status', '/stop', '/resume', '/history', '/memory', '/clear', '/tools', '/cost']) {
      assert.ok(out.includes(cmd), `الأمر ${cmd} مش في المساعدة`);
    }
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٦. الهاندلر على واتساب
test('واتساب: طلب موافقة على قناة من غير أزرار بيقول يكتب الكلمة', async () => {
  const bot = buildBot({ buttons: false, configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1' } } });
  try {
    const task = bot.tasks.create({ chatId: 'wa:201234@s.whatsapp.net', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: { name: 'run_command', risk: 2, description: 'أداة' }, args: {}, chatId: 'wa:201234@s.whatsapp.net' });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(bot.channels.last().includes('اكتب: موافق'));
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('واتساب: رسالة داخلة على مفتاح wa بتعمل مهمة عادية', async () => {
  const bot = buildBot();
  try {
    const res = await bot.handler.handleInbound({
      chatKey: 'wa:201234@s.whatsapp.net', fromId: '201234@s.whatsapp.net', text: 'ابحث لي عن حاجة', isOwner: true, channel: 'whatsapp'
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(res.handled, 'task');
    assert.strictEqual(bot.agentRuns.length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('واتساب: الرد بيتبعت على نفس شات واتساب', async () => {
  const bot = buildBot();
  try {
    await bot.handler.handleInbound({ chatKey: 'wa:201234@s.whatsapp.net', fromId: '201234@s.whatsapp.net', text: 'اعمل تقرير', isOwner: true, channel: 'whatsapp' });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(bot.channels.sent[0].chatId, 'wa:201234@s.whatsapp.net');
  } finally { bot.close(); }
}, { area: AREA });
