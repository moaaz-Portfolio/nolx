'use strict';
// ١٥) الحدود والمنافع الصغيرة: عدد الجولات، عدد الأدوات، الوقت، المهلة،
// إعادة المحاولة، وقص النتايج. كل حد هنا موجود عشان البوت ميجريش للأبد.
const { test, buildBot, realAgent, toolCtx, assert } = require('./harness');
const { withRetry, classifyError } = require('../../src/utils/retry');
const { truncate, summarize, htmlToText, decodeEntities, splitMessage } = require('../../src/utils/text');
const stats = require('../../src/jobs/stats');
const agentLib = require('../../src/ai/agent');
const fakes = require('../fakes');

const AREA = 'limits';

// ---------------------------------------------------------------- ١. إعادة المحاولة
test('retry: نجح من أول مرة', async () => {
  const out = await withRetry(async () => 'تم');
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.attempts, 1);
}, { area: AREA });

test('retry: فشل كل المحاولات وبيرجع آخر خطأ', async () => {
  let n = 0;
  const out = await withRetry(async () => { n++; throw new Error('فشل'); }, { attempts: 3, delayMs: 1 });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(n, 3);
  assert.ok(out.error.message.includes('فشل'));
}, { area: AREA });

test('retry: نجح في المحاولة التانية', async () => {
  let n = 0;
  const out = await withRetry(async () => { n++; if (n === 1) throw new Error('مؤقت'); return 'تم'; }, { attempts: 3, delayMs: 1 });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.attempts, 2);
}, { area: AREA });

test('retry: shouldRetry=false بيوقف بدري', async () => {
  let n = 0;
  const out = await withRetry(async () => { n++; throw new Error('401'); }, { attempts: 5, delayMs: 1, shouldRetry: () => false });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(n, 1);
}, { area: AREA });

test('retry: delayFor بيتحسب', async () => {
  const delays = [];
  await withRetry(async () => { throw new Error('x'); }, {
    attempts: 3, delayMs: 100, delayFor: (err, i) => { delays.push(i); return 0; }
  });
  assert.deepStrictEqual(delays, [1, 2]);
}, { area: AREA });

for (const [msg, cls] of [
  ['HTTP 401 unauthorized', 'auth'],
  ['429 rate limit', 'rate_limit'],
  ['fetch failed', 'network'],

  ['404 not found', 'not_found'],
  ['blocked by cloudflare', 'blocked'],
  ['missing required field', 'validation'],
  ['حاجة غريبة', 'unknown']
]) {
  test(`تصنيف الأخطاء: "${msg}" -> ${cls}`, async () => {
    assert.strictEqual(classifyError(new Error(msg)), cls);
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٢. النصوص
test('تصنيف الأخطاء: ETIMEDOUT بكود الخطأ بيتصنف timeout', async () => {
  const err = new Error('اتقطع');
  err.code = 'ETIMEDOUT';
  assert.strictEqual(classifyError(err), 'timeout');
}, { area: AREA });

test('تصنيف الأخطاء: رسالة فيها ETIMEDOUT بس من غير كود لازم تتصنف timeout', async () => {
  assert.strictEqual(classifyError(new Error('connect ETIMEDOUT 1.2.3.4:443')), 'timeout',
    'الخطأ ده معروف عند نود، ومينفعش يتصنف unknown');
}, { area: AREA, defect: 'classifyError بتشوف err.code لحالة ETIMEDOUT بس؛ لو النص جاي في الرسالة زي "connect ETIMEDOUT" بيتصنف unknown ومش بيتعاد' });

test('truncate: بيقص وبيقول اتقص كام', async () => {
  const out = truncate('x'.repeat(100), 10);
  assert.ok(out.startsWith('x'.repeat(10)));
  assert.ok(out.includes('اتقص 90'));
}, { area: AREA });

test('truncate: النص القصير زي ما هو', async () => {
  assert.strictEqual(truncate('قصير', 100), 'قصير');
}, { area: AREA });

test('summarize: بيمسح المسافات الزيادة ويقص', async () => {
  assert.strictEqual(summarize('  أ   ب  ', 100), 'أ ب');
  assert.ok(summarize('x'.repeat(50), 10).endsWith('…'));
}, { area: AREA });

test('htmlToText: بيشيل السكربت والستايل', async () => {
  const out = htmlToText('<div>نص<script>var x</script><style>.a{}</style></div>');
  assert.strictEqual(out.includes('var x'), false);
  assert.strictEqual(out.includes('.a{}'), false);
  assert.ok(out.includes('نص'));
}, { area: AREA });

test('htmlToText: العناصر بتتحول لسطور', async () => {
  const out = htmlToText('<p>أ</p><p>ب</p><li>ج</li>');
  assert.ok(out.includes('أ\n'));
  assert.ok(out.includes('- ج'));
}, { area: AREA });

test('decodeEntities: الكيانات الشائعة والرقمية', async () => {
  assert.strictEqual(decodeEntities('a &amp; b &lt; c &#65; &#x42;'), 'a & b < c A B');
}, { area: AREA });

test('splitMessage: النص القصير رسالة واحدة', async () => {
  assert.deepStrictEqual(splitMessage('قصير', 100), ['قصير']);
}, { area: AREA });

test('splitMessage: مفيش جزء أطول من الحد', async () => {
  const parts = splitMessage('x'.repeat(1000), 100);
  for (const p of parts) assert.ok(p.length <= 100);
}, { area: AREA });

test('splitMessage: كل النص بيتحفظ من غير فقد', async () => {
  const text = Array.from({ length: 200 }, (_, i) => `سطر ${i}`).join('\n');
  const parts = splitMessage(text, 150);
  assert.strictEqual(parts.join('\n').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
}, { area: AREA });

test('splitMessage: النص الفاضي بيرجع جزء فاضي', async () => {
  assert.deepStrictEqual(splitMessage('', 10), ['']);
}, { area: AREA });

// ---------------------------------------------------------------- ٣. حدود الحلقة
test('الحد: أداة بطيئة بتتقفل بالمهلة وبتتسجل فشل', async () => {
  const bot = buildBot({ configOverrides: { env: { TOOL_TIMEOUT_MS: '200' } } });
  try {
    const slow = { name: 'read_file', description: 'أداة بطيئة', risk: 0, parameters: { type: 'object', properties: {} }, handler: async () => { await new Promise((r) => setTimeout(r, 3000)); return 'متأخر'; } };
    bot.registry.tools.set('read_file', slow);
    await realAgent(bot, [fakes.toolCall('c1', 'read_file', {}), { role: 'assistant', content: 'الأداة اتأخرت.' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    const call = bot.db.get('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]);
    assert.strictEqual(Number(call.ok), 0);
    assert.ok(String(call.error).includes('الوقت') || call.error_class === 'timeout');
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: أداة خطر 2 فشلت مبتتعادش تلقائيًا', async () => {
  const bot = buildBot();
  try {
    let tries = 0;
    bot.registry.tools.set('remember', { ...bot.registry.tools.get('remember'), handler: async () => { tries++; throw new Error('fetch failed'); } });
    await realAgent(bot, [fakes.toolCall('c1', 'remember', { key: 'kk', value: 'v' }), { role: 'assistant', content: 'مقدرتش.' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.strictEqual(tries, 1, 'الفعل الحساس مبيتعادش لوحده');
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: أداة قراءة فشلت بشبكة بتتعاد مرة', async () => {
  const bot = buildBot({ configOverrides: { env: { MAX_RETRIES_PER_METHOD: '2' } } });
  try {
    let tries = 0;
    bot.registry.tools.set('list_files', { ...bot.registry.tools.get('list_files'), handler: async () => { tries++; throw new Error('network'); } });
    await realAgent(bot, [fakes.toolCall('c1', 'list_files', {}), { role: 'assistant', content: 'مقدرتش.' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.ok(tries >= 2, `المحاولات ${tries}`);
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: وسائط غلط بتترفض قبل التنفيذ ومبتتنفذش', async () => {
  const bot = buildBot();
  try {
    let ran = false;
    bot.registry.tools.set('read_file', { ...bot.registry.tools.get('read_file'), handler: async () => { ran = true; return 'x'; } });
    await realAgent(bot, [fakes.toolCall('c1', 'read_file', { filename: 123 }), { role: 'assistant', content: 'الوسائط غلط.' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.strictEqual(ran, false);
    const call = bot.db.get('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]);
    assert.strictEqual(call.error_class, 'validation');
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: JSON تالف في وسائط الأداة بيترفض برسالة', async () => {
  const bot = buildBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_files', arguments: '{مش JSON' } }] },
      { role: 'assistant', content: 'الوسائط غلط.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    const call = bot.db.get('SELECT * FROM tool_calls WHERE task_id = ?', [task.id]);
    assert.ok(String(call.error).startsWith('bad_json'));
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: الوقت المسموح صفر = المهمة بتتوقف فورًا', async () => {
  const bot = buildBot({ configOverrides: { env: { MAX_MINUTES: '0' } } });
  try {
    await realAgent(bot, [{ role: 'assistant', content: 'x' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 0 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    assert.strictEqual(res.status, 'paused');
    assert.ok(res.text.includes('/resume'));
    assert.strictEqual(bot.model.state.requests.length, 0, 'مفيش طلب للموديل بعد انتهاء الوقت');
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: نتيجة الأداة الطويلة بتتقصّر قبل ما تروح للموديل', async () => {
  const bot = buildBot();
  try {
    bot.registry.tools.set('list_files', { ...bot.registry.tools.get('list_files'), handler: async () => 'ن'.repeat(20000) });
    await realAgent(bot, [fakes.toolCall('c1', 'list_files', {}), { role: 'assistant', content: 'خلصت' }]);
    const task = bot.tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'شغل' });
    const toolMsg = bot.model.state.requests[1].messages.filter((m) => m.role === 'tool').pop();
    assert.ok(String(toolMsg.content).length <= 4100, `طول المحتوى ${String(toolMsg.content).length}`);
  } finally { bot.close(); }
}, { area: AREA });

test('الحد: صورة واحدة بس في الجولة الواحدة', async () => {
  assert.strictEqual(agentLib.MAX_IMAGES_PER_TURN, 1);
}, { area: AREA });

test('الصور: pruneImages بتحول الصورة لنص تذكير', async () => {
  const messages = [{ role: 'tool', content: [{ type: 'text', text: 'نص' }, { type: 'image_url', image_url: { url: 'data:x' } }] }];
  const n = agentLib.pruneImages(messages, 1);
  assert.strictEqual(n, 1);
  assert.strictEqual(typeof messages[0].content, 'string');
  assert.ok(messages[0].content.includes(agentLib.IMAGE_PLACEHOLDER));
}, { area: AREA });

test('الصور: storableMessage بيشيل الصورة من السجل', async () => {
  const out = agentLib.storableMessage({ role: 'tool', content: [{ type: 'text', text: 'نص' }, { type: 'image_url', image_url: { url: 'data:x' } }] });
  assert.strictEqual(typeof out.content, 'string');
  assert.strictEqual(out.content.includes('data:x'), false);
}, { area: AREA });

test('الصور: buildToolContent بيرجع نص لما الصور ممنوعة', async () => {
  const out = agentLib.buildToolContent('نص', [{ dataUri: 'data:x' }], { allowImages: false });
  assert.strictEqual(out, 'نص');
}, { area: AREA });

test('withTimeout: بيرفض بعد المهلة', async () => {
  await assert.rejects(() => agentLib.withTimeout(new Promise(() => {}), 50, 'أداة'), /تعدى الوقت/);
}, { area: AREA });

test('withTimeout: بيرجع القيمة لو خلصت في الوقت', async () => {
  assert.strictEqual(await agentLib.withTimeout(Promise.resolve('تم'), 1000, 'أداة'), 'تم');
}, { area: AREA });

// ---------------------------------------------------------------- ٤. قياس الشغل
test('stats: secs بتحول الملي ثانية لثواني', async () => {
  assert.strictEqual(stats.secs(1500), '1.5ث');
  assert.strictEqual(stats.secs(0), '0.0ث');
}, { area: AREA });

test('stats: سطر الخطوة فيه الرقم والوقت', async () => {
  const line = stats.stepLine({ jobId: 3, index: 1, total: 4, step: 'اقرا', wallMs: 2000, browserMs: 500 });
  assert.ok(line.includes('#3'));
  assert.ok(line.includes('2/4'));
  assert.ok(line.includes('اقرا'));
}, { area: AREA });

test('stats: سطر الإجمالي بيجمع الخطوات', async () => {
  const line = stats.totalLine({ jobId: 1, steps: 5, wallMs: 60000, browserMs: 10000 });
  assert.ok(line.includes('5 خطوات'));
  assert.ok(line.includes('60.0ث'));
}, { area: AREA });

test('stats: أقصى رام رقم معقول', async () => {
  const mb = stats.peakRssMb();
  assert.ok(mb === null || mb > 10);
}, { area: AREA });

test('stats: wrapRegistry بيقيس أدوات المتصفح بس', async () => {
  const tools = new Map([
    ['browser_open', { name: 'browser_open', handler: async () => 'x' }],
    ['list_files', { name: 'list_files', handler: async () => 'y' }]
  ]);
  const { stats: s, registry } = stats.wrapRegistry({ tools, get: (n) => tools.get(n), schemas: () => [], list: () => [] });
  await registry.get('browser_open').handler({}, {});
  await registry.get('list_files').handler({}, {});
  assert.strictEqual(s.browserCalls, 1);
  assert.ok(s.browserMs >= 0);
}, { area: AREA });

test('stats: wrapRegistry بيقيس حتى لو الأداة وقعت', async () => {
  const tools = new Map([['read_url', { name: 'read_url', handler: async () => { throw new Error('x'); } }]]);
  const { stats: s, registry } = stats.wrapRegistry({ tools, get: (n) => tools.get(n), schemas: () => [], list: () => [] });
  await assert.rejects(() => registry.get('read_url').handler({}, {}));
  assert.strictEqual(s.browserCalls, 1);
}, { area: AREA });
