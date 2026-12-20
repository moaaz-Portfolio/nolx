'use strict';
// ٤) الموافقات: مستويات الخطر، رقم الطلب بالظبط، الرفض، المهلة، والتدقيق.
// القاعدة اللي بيتحقق منها الملف: مفيش فعل حساس بيتنفذ من غير قرار صريح،
// والسكوت مش موافقة، والطلب بيتكلم مع صاحبه بصيغة المخاطب مش الغياب.
const { test, buildBot, fakeChannels, assert } = require('./harness');
const perms = require('../../src/security/permissions');

const AREA = 'approvals';

function botWith(opts = {}) {
  return buildBot({ configOverrides: { env: { APPROVAL_TIMEOUT_SEC: '1', ...(opts.env || {}) } }, buttons: opts.buttons !== false });
}

function tool(risk, name = 'run_command') {
  return { name, risk, description: 'أداة اختبار للخطر', parameters: { type: 'object', properties: {} }, handler: async () => 'ok' };
}

// ---------------------------------------------------------------- ١. مستويات الخطر
for (const risk of [0, 1, 2, 3]) {
  test(`خطر ${risk}: ليه تسمية ووصف مفهوم لصاحب البوت`, async () => {
    assert.ok(perms.label(risk).length > 2);
    assert.ok(perms.describe(risk).length > 10);
    assert.strictEqual(perms.isRisk(risk), true);
  }, { area: AREA });
}

for (const bad of [-1, 4, 1.5, '2', null, undefined, NaN]) {
  test(`خطر غير صالح (${String(bad)}) بيترفض`, async () => {
    assert.strictEqual(perms.isRisk(bad), false);
  }, { area: AREA });
}

test('تصريح المهمة: بياخد من المهمة الأول', async () => {
  assert.strictEqual(perms.effectiveGrant({ grant_level: 2 }, { permissions: { defaultGrant: 0 } }), 2);
}, { area: AREA });

test('تصريح المهمة: من غير تصريح في المهمة بياخد الافتراضي', async () => {
  assert.strictEqual(perms.effectiveGrant({}, { permissions: { defaultGrant: 1 } }), 1);
}, { area: AREA });

test('تصريح المهمة: بيتحدد بين ٠ و٣', async () => {
  assert.strictEqual(perms.effectiveGrant({ grant_level: 9 }, { permissions: { defaultGrant: 1 } }), 3);
  assert.strictEqual(perms.effectiveGrant({ grant_level: -5 }, { permissions: { defaultGrant: 1 } }), 0);
}, { area: AREA });

test('خطر الاستدعاء: أداة بتقول إن الاستدعاء أرخص من خطرها', async () => {
  const t = { name: 'run_command', risk: 3, riskFor: () => 0 };
  assert.strictEqual(perms.effectiveRisk(t, {}, {}), 0);
}, { area: AREA });

test('خطر الاستدعاء: riskFor لو وقع بيرجع لخطر الأداة', async () => {
  const t = { name: 'x', risk: 2, riskFor: () => { throw new Error('boom'); } };
  assert.strictEqual(perms.effectiveRisk(t, {}, {}), 2);
}, { area: AREA });

test('خطر الاستدعاء: riskFor لو رجّع رقم غلط بيتجاهله', async () => {
  const t = { name: 'x', risk: 3, riskFor: () => 9 };
  assert.strictEqual(perms.effectiveRisk(t, {}, {}), 3);
}, { area: AREA });

test('خطر الاستدعاء: أداة من غير riskFor بترجع خطرها', async () => {
  assert.strictEqual(perms.effectiveRisk({ name: 'x', risk: 1 }, {}, {}), 1);
}, { area: AREA });

// مصفوفة التصريح × الخطر: 16 حالة، كل واحدة قرار حقيقي.
for (let grant = 0; grant <= 3; grant++) {
  for (let risk = 0; risk <= 3; risk++) {
    const needs = risk > grant;
    test(`تصريح ${grant} وأداة خطر ${risk}: ${needs ? 'لازم موافقة' : 'بتتنفذ من غير سؤال'}`, async () => {
      assert.strictEqual(perms.requiresApproval({ risk }, grant), needs);
      const bot = botWith();
      try {
        const task = bot.tasks.create({ chatId: '111', objective: 'اختبار', grantLevel: grant, maxMinutes: 5 });
        const out = await bot.approvals.gate({ task, tool: tool(risk), args: {}, chatId: '111' });
        if (needs) {
          assert.strictEqual(out.allowed, false, 'لازم يستنى قرار');
          assert.strictEqual(out.reason, 'timeout', 'مفيش قرار = مفيش تنفيذ');
          const row = bot.db.get('SELECT * FROM approvals WHERE task_id = ?', [task.id]);
          assert.ok(row, 'لازم يكون فيه صف موافقة');
          assert.strictEqual(row.status, 'expired');
        } else {
          assert.strictEqual(out.allowed, true);
          assert.strictEqual(out.reason, 'within_grant');
        }
      } finally { bot.close(); }
    }, { area: AREA });
  }
}

// ---------------------------------------------------------------- ٢. إخفاء الأسرار
test('إخفاء الأسرار: كلمة السر والتوكن والكوكيز بيتحولوا ***', async () => {
  const out = perms.sanitizeArgs({ password: 'p', token: 't', cookie: 'c', api_key: 'k', auth: 'a', otp: '123456' });
  for (const k of ['password', 'token', 'cookie', 'api_key', 'auth', 'otp']) assert.strictEqual(out[k], '***', k);
}, { area: AREA });

test('إخفاء الأسرار: القيم العادية بتفضل زي ما هي', async () => {
  const out = perms.sanitizeArgs({ url: 'https://example.com', count: 3, deep: { user: 'moaaz' } });
  assert.strictEqual(out.url, 'https://example.com');
  assert.strictEqual(out.count, 3);
  assert.strictEqual(out.deep.user, 'moaaz');
}, { area: AREA });

test('إخفاء الأسرار: النص الطويل بيتقصّر', async () => {
  const out = perms.sanitizeArgs({ content: 'ن'.repeat(1000) });
  assert.ok(out.content.length <= 303);
}, { area: AREA });

test('إخفاء الأسرار: المصفوفات بتتمشي عليها', async () => {
  const out = perms.sanitizeArgs({ items: [{ token: 'x' }, { plain: 'y' }] });
  assert.strictEqual(out.items[0].token, '***');
  assert.strictEqual(out.items[1].plain, 'y');
}, { area: AREA });

test('إخفاء الأسرار: التعشيش الزيادة بيتقصّر بدل ما يلف', async () => {
  let deep = { v: 'x' };
  for (let i = 0; i < 10; i++) deep = { child: deep };
  const out = perms.sanitizeArgs(deep);
  assert.ok(JSON.stringify(out).length < 400);
}, { area: AREA });

// ---------------------------------------------------------------- ٣. طلب الموافقة
test('طلب الموافقة: بيتسجل pending ومعاه وقت انتهاء', async () => {
  const bot = botWith();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'تنفيذ أمر', grantLevel: 0, maxMinutes: 5 });
    await bot.approvals.gate({ task, tool: tool(3), args: { command: 'rm x' }, chatId: '111' });
    const row = bot.db.get('SELECT * FROM approvals WHERE task_id = ?', [task.id]);
    assert.strictEqual(row.status, 'expired', 'مفيش قرار فبقى expired');
    assert.ok(row.expires_at);
    assert.strictEqual(Number(row.risk), 3);
    assert.strictEqual(row.tool_name, 'run_command');
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: الرسالة بتقول الخطر والأداة والوقت', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '180' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'حذف ملف', grantLevel: 0, maxMinutes: 5 });
    bot.human.waitFor('approval:1', 200);
    const p = bot.approvals.request({ task, tool: tool(3), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 60));
    const text = bot.channels.last();
    assert.ok(text.includes('run_command'));
    assert.ok(text.includes('3'));
    assert.ok(text.includes('180'));
    bot.human.resolve('approval:1', 'no');
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: تليجرام بياخد أزرار', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    bot.human.waitFor('approval:1', 200);
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const msg = bot.channels.sent[bot.channels.sent.length - 1];
    assert.ok(msg.extra && msg.extra.reply_markup && msg.extra.reply_markup.inline_keyboard, 'لازم أزرار على تليجرام');
    bot.human.resolve('approval:1', 'no');
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: قناة من غير أزرار بتطلب الكلمة بالكتابة', async () => {
  const bot = botWith({ buttons: false, env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: 'wa:201234', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: 'wa:201234' });
    await new Promise((r) => setTimeout(r, 50));
    const text = bot.channels.last();
    assert.ok(text.includes('اكتب: موافق'));
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة خطر 3 على قناة من غير أزرار: لازم رقم الطلب مع الكلمة', async () => {
  const bot = botWith({ buttons: false, env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: 'wa:201234', objective: 'دفع', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(3), args: {}, chatId: 'wa:201234' });
    await new Promise((r) => setTimeout(r, 50));
    const text = bot.channels.last();
    assert.ok(/موافق\s+\d+/.test(text), 'لازم يطلب رقم الطلب: ' + text.slice(0, 200));
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: الصيغة بصيغة المخاطب مش الغياب', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(2), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const text = bot.channels.last();
    assert.ok(text.includes('محتاج موافقتك'), 'لازم يكلمه بصيغة المخاطب');
    for (const bad of ['صاحب البوت', 'صاحبك', 'المستخدم', 'العميل', 'المالك']) {
      assert.strictEqual(text.includes(bad), false, `مينفعش يقول "${bad}" لصاحبه`);
    }
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: الموافقة بالزرار بتنفذ', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '5' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 60));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    const cb = bot.approvals.handleCallback(`ap:${row.id}:yes`, '111');
    assert.strictEqual(cb.ok, true);
    const out = await p;
    assert.strictEqual(out.allowed, true);
    assert.strictEqual(out.reason, 'approved');
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: الرفض بالزرار بيمنع التنفيذ', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '5' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(2), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 60));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    bot.approvals.handleCallback(`ap:${row.id}:no`, '111');
    const out = await p;
    assert.strictEqual(out.allowed, false);
    assert.strictEqual(out.reason, 'denied');
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: المهلة بتقفل الطلب ومفيش تنفيذ', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const out = await bot.approvals.request({ task, tool: tool(2), args: {}, chatId: '111' });
    assert.strictEqual(out.allowed, false);
    assert.strictEqual(out.reason, 'timeout');
    const row = bot.db.get('SELECT * FROM approvals WHERE task_id = ?', [task.id]);
    assert.strictEqual(row.status, 'expired');
    assert.strictEqual(row.decided_by, 'timeout');
  } finally { bot.close(); }
}, { area: AREA });

test('طلب الموافقة: فشل الإرسال بيسجل failed ومبيسيبش طلب معلق', async () => {
  const bot = botWith();
  try {
    bot.channels.sendMessage = async () => { throw new Error('شبكة وقعت'); };
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const out = await bot.approvals.request({ task, tool: tool(2), args: {}, chatId: '111' });
    assert.strictEqual(out.allowed, false);
    assert.strictEqual(out.reason, 'send_failed');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE task_id = ?', [task.id]).status, 'failed');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. رقم الطلب بالظبط
test('طلبين معلقين: الموافقة على واحد مبتأثرش على التاني', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '3' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أوامر', grantLevel: 0, maxMinutes: 5 });
    const p1 = bot.approvals.request({ task, tool: tool(1, 'a'), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 40));
    const p2 = bot.approvals.request({ task, tool: tool(1, 'b'), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 40));
    const rows = bot.db.all("SELECT * FROM approvals WHERE status = 'pending' ORDER BY id");
    assert.strictEqual(rows.length, 2);
    bot.approvals.handleCallback(`ap:${rows[0].id}:yes`, '111');
    const first = await p1;
    assert.strictEqual(first.allowed, true);
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [rows[1].id]).status, 'pending',
      'الطلب التاني لازم يفضل مستني قراره');
    bot.approvals.handleCallback(`ap:${rows[1].id}:no`, '111');
    const second = await p2;
    assert.strictEqual(second.allowed, false);
  } finally { bot.close(); }
}, { area: AREA });

test('زرار طلب مش موجود: رد واضح من غير تنفيذ', async () => {
  const bot = botWith();
  try {
    const out = bot.approvals.handleCallback('ap:9999:yes', '111');
    assert.strictEqual(out.ok, false);
    assert.ok(out.text.includes('مش موجود'));
  } finally { bot.close(); }
}, { area: AREA });

test('زرار من حد مش المالك: بيترفض وبيتسجل', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    const out = bot.approvals.handleCallback(`ap:${row.id}:yes`, '999');
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.text, 'مش مسموح');
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.id]).status, 'pending');
    assert.ok(bot.db.get("SELECT * FROM audit_log WHERE action = 'approval.rejected_foreign_user'"));
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('زرار على طلب اتقرر خلاص: مبيتنفذش تاني', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    bot.approvals.handleCallback(`ap:${row.id}:no`, '111');
    const again = bot.approvals.handleCallback(`ap:${row.id}:yes`, '111');
    assert.strictEqual(again.ok, false);
    assert.ok(again.text.includes('اتقرر خلاص'));
    await p;
  } finally { bot.close(); }
}, { area: AREA });

test('بيانات زرار مش مفهومة: handled=false', async () => {
  const bot = botWith();
  try {
    assert.strictEqual(bot.approvals.handleCallback('blabla', '111').handled, false);
    assert.strictEqual(bot.approvals.handleCallback('ap:x:yes', '111').handled, false);
    assert.strictEqual(bot.approvals.handleCallback('ap:1:maybe', '111').handled, false);
  } finally { bot.close(); }
}, { area: AREA });

test('decide: القرار المكرر مش بيغيّر حاجة', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    assert.strictEqual(bot.approvals.decide(row.id, 'no'), true);
    assert.strictEqual(bot.approvals.decide(row.id, 'yes'), false, 'القرار التاني مينفعش يقلب الأول');
    await p;
    assert.strictEqual(bot.db.get('SELECT status FROM approvals WHERE id = ?', [row.id]).status, 'denied');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٥. التدقيق
test('التدقيق: كل قرار بيتكتب بـactor صح', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '3' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    const p = bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    await new Promise((r) => setTimeout(r, 50));
    const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
    bot.approvals.handleCallback(`ap:${row.id}:yes`, '111');
    await p;
    const audit = bot.db.all("SELECT * FROM audit_log WHERE action LIKE 'approval.%' ORDER BY id");
    assert.ok(audit.some((a) => a.action === 'approval.approved' && a.actor === 'owner'));
  } finally { bot.close(); }
}, { area: AREA });

test('التدقيق: الطلب اللي انتهى وقته بيتسجل expired', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    await bot.approvals.request({ task, tool: tool(1), args: {}, chatId: '111' });
    const audit = bot.db.all("SELECT * FROM audit_log WHERE action = 'approval.expired'");
    assert.strictEqual(audit.length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('التدقيق: الأداة اللي جوه التصريح بتتسجل auto_allowed', async () => {
  const bot = botWith();
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 3, maxMinutes: 5 });
    await bot.approvals.gate({ task, tool: tool(1), args: {}, chatId: '111' });
    assert.ok(bot.db.get("SELECT * FROM audit_log WHERE action = 'tool.auto_allowed'"));
  } finally { bot.close(); }
}, { area: AREA });

test('الطلب المعلق مش بيتمسح لو حصلت محاولة تانية على نفس الطلب', async () => {
  const bot = botWith({ env: { APPROVAL_TIMEOUT_SEC: '1' } });
  try {
    const task = bot.tasks.create({ chatId: '111', objective: 'أمر', grantLevel: 0, maxMinutes: 5 });
    await bot.approvals.request({ task, tool: tool(2), args: { a: 1 }, chatId: '111' });
    const rows = bot.db.all('SELECT * FROM approvals WHERE task_id = ?', [task.id]);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].args_json, '{"a":1}');
  } finally { bot.close(); }
}, { area: AREA });
