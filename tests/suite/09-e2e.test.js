'use strict';
// ٩) من غير تخفيف: مهام حقيقية من أولها لآخرها. الوكيل الحقيقي، الأدوات الحقيقية،
// موديل بيتبع سكريبت، وموقع محلي حقيقي على 127.0.0.1. الهدف: نشوف اللي بيوصل
// لصاحب البوت في مهمة كاملة، مش نتيجة أداة واحدة.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { test, buildBot, realAgent, assert } = require('./harness');
const fakes = require('../fakes');

const AREA = 'e2e';

// ---------------------------------------------------------------- موقع محلي حقيقي
const SITE = {
  '/': `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>متجر الاختبار</title></head>
<body><h1>لابتوبات</h1>
<ul>
  <li><a href="/p/1">لابتوب أ — 12000 جنيه</a></li>
  <li><a href="/p/2">لابتوب ب — 9500 جنيه</a></li>
  <li><a href="/p/3">لابتوب ج — 15400 جنيه</a></li>
</ul>
<p>الأسعار محدثة النهاردة. الشحن مجاني للطلبات فوق 5000 جنيه. الضمان سنة كاملة على كل الأجهزة المعروضة في الصفحة دي.</p>
<p>لو محتاج تفاصيل أكتر عن أي جهاز، افتح صفحته.</p></body></html>`,
  '/p/1': `<!doctype html><html><head><meta charset="utf-8"><title>لابتوب أ</title></head><body><h1>لابتوب أ</h1><p>المعالج: 8 أنوية. الرام: 16 جيجا. السعر: 12000 جنيه.</p><p>متوفر في المخزن.</p><p>الضمان سنة.</p></body></html>`,
  '/p/2': `<!doctype html><html><head><meta charset="utf-8"><title>لابتوب ب</title></head><body><h1>لابتوب ب</h1><p>المعالج: 4 أنوية. الرام: 8 جيجا. السعر: 9500 جنيه.</p><p>متوفر في المخزن.</p><p>الضمان سنة.</p></body></html>`,
  '/p/3': `<!doctype html><html><head><meta charset="utf-8"><title>لابتوب ج</title></head><body><h1>لابتوب ج</h1><p>المعالج: 12 نواة. الرام: 32 جيجا. السعر: 15400 جنيه.</p><p>خلص من المخزن.</p><p>الضمان سنة.</p></body></html>`,
  '/blocked': null
};

async function startSite() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/blocked') {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      return res.end('<html><body>Just a moment... cloudflare</body></html>');
    }
    const page = SITE[req.url];
    if (!page) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { base: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => server.close(r)) };
}

function newBot(env = {}) {
  return buildBot({ configOverrides: { env: { SHELL_READONLY: 'echo,ls,uname,free,df', PYTHON_ENABLED: '1', ...env } } });
}

// ---------------------------------------------------------------- ١. شغل ويب متعدد الخطوات
test('مهمة ويب كاملة: يقرا القايمة، يفتح صفحة، يكتب تقرير في ملف، والملف فيه اللي الأداة رجعته', async () => {
  const site = await startSite();
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'read_url', { url: `${site.base}/` }),
      fakes.toolCall('c2', 'read_url', { url: `${site.base}/p/2` }),
      fakes.toolCall('c3', 'write_file', { filename: 'laptop.md', content: '# أرخص لابتوب\nلابتوب ب — 9500 جنيه، 8 جيجا رام.\nالمصدر: ' + `${site.base}/p/2` }),
      { role: 'assistant', content: 'أرخص واحد لابتوب ب بـ9500 جنيه، والتقرير في الملف laptop.md.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'أرخص لابتوب عندهم كام', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'أرخص لابتوب عندهم كام' });
    assert.strictEqual(res.status, 'done');
    assert.ok(site.hits.includes('/p/2'), 'لازم يفتح صفحة الجهاز نفسه');
    const file = path.join(bot.config.storage.output, 'laptop.md');
    assert.ok(fs.existsSync(file), 'الملف لازم يكون اتكتب على الديسك');
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(content.includes('9500'), content);
    assert.ok(res.text.includes('9500'));
  } finally { bot.close(); await site.close(); }
}, { area: AREA });

test('مهمة ويب: صفحة محجوبة بتوصل للموديل كإنها محجوبة مش كنجاح', async () => {
  const site = await startSite();
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'read_url', { url: `${site.base}/blocked` }),
      { role: 'assistant', content: 'الموقع رافض الدخول الآلي، مش هقدر أجيب السعر منه.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'هات السعر', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'هات السعر من الموقع' });
    const toolText = bot.db.all('SELECT content FROM tool_results WHERE task_id = ?', [task.id]).map((r) => r.content).join('\n');
    assert.ok(toolText.includes('محجوبة'), toolText.slice(0, 200));
    assert.ok(toolText.includes('ممنوع تحاول تكسر'));
  } finally { bot.close(); await site.close(); }
}, { area: AREA });

test('بحث طويل: المصدر اللي الأداة رجعته هو اللي بيوصل في الرد', async () => {
  const site = await startSite();
  const bot = newBot({ SEARCH_PROVIDER: 'duckduckgo' });
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('duckduckgo.com')) {
      return {
        ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ Heading: 'لابتوبات', AbstractText: 'متجر الاختبار عنده لابتوبات', AbstractURL: `${site.base}/`, RelatedTopics: [] })
      };
    }
    return originalFetch(url, opts);
  };
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'web_search', { query: 'لابتوبات متجر الاختبار' }),
      fakes.toolCall('c2', 'read_url', { url: `${site.base}/` }),
      { role: 'assistant', content: `أرخص لابتوب 9500 جنيه. المصدر: ${site.base}/p/2` }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'ابحث عن أرخص لابتوب', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'ابحث عن أرخص لابتوب' });
    assert.ok(res.text.includes('9500'));
    assert.ok(res.text.includes(site.base), 'الرد لازم يذكر المصدر');
    const searches = bot.db.all("SELECT * FROM tool_calls WHERE task_id = ? AND tool_name = 'web_search'", [task.id]);
    assert.strictEqual(searches.length, 1);
  } finally { global.fetch = originalFetch; bot.close(); await site.close(); }
}, { area: AREA });

test('بحث من غير أي مصدر: الرد بيقول الحقيقة مش بيخترع', async () => {
  const bot = newBot({ SEARCH_PROVIDER: 'duckduckgo' });
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 500, headers: { get: () => '' }, text: async () => 'err', json: async () => ({}) });
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'web_search', { query: 'أحدث أسعار اللابتوبات' }),
      { role: 'assistant', content: 'أرخص لابتوب بـ9500 جنيه.' },
      { role: 'assistant', content: 'مش لاقي مصادر، مش هكتب أرقام من غير مصدر.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'ابحث عن أحدث الأسعار', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'ابحث عن أحدث الأسعار' });
    assert.strictEqual(res.text.includes('9500'), false, 'مفيش رقم من غير مصدر');
  } finally { global.fetch = originalFetch; bot.close(); }
}, { area: AREA });

test('أداة مش موجودة: الرد بيقول إنها مش موجودة ومبيتدّعيش نجاح', async () => {
  const bot = newBot();
  try {
    await realAgent(bot, [
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'scrape_instagram_dms', arguments: '{}' } }] },
      { role: 'assistant', content: 'مفيش أداة تقرا رسايل إنستجرام، فمش هقدر أعمل ده.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اقرا رسايلي على إنستجرام', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اقرا رسايلي على إنستجرام' });
    const bad = bot.db.all("SELECT * FROM tool_calls WHERE task_id = ? AND error = 'unknown_tool'", [task.id]);
    assert.strictEqual(bad.length, 1, 'الأداة المش موجودة لازم تتسجل كخطأ');
    assert.ok(res.text.includes('مش هقدر') || res.text.includes('مفيش أداة'));
  } finally { bot.close(); }
}, { area: AREA });

test('أداة فشلت: البوت مبيقولش لصاحبه إن الحاجة تمت', async () => {
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'read_url', { url: 'http://127.0.0.1:1/nothing' }),
      { role: 'assistant', content: 'تم إرسال التقرير على الإيميل.' },
      { role: 'assistant', content: 'مقدرتش أقرا الصفحة، فمفيش تقرير اتبعت.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اقرا الصفحة وابعت التقرير', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اقرا الصفحة وابعت التقرير' });
    assert.strictEqual(res.text.includes('تم إرسال'), false, 'ادعاء إرسال من غير أثر ممنوع');
  } finally { bot.close(); }
}, { area: AREA, defect: 'حاجز claimsWithoutProof بيلقط "تم الإرسال" بس، ومش بيلقط "تم إرسال ..." — فادعاء إرسال من غير أي أثر بيعدي لصاحب البوت' });

test('حساب حقيقي بـPython: النتيجة من التنفيذ مش من الموديل', async () => {
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'run_python', { code: 'print(sum(range(1, 101)))' }),
      { role: 'assistant', content: 'المجموع 5050.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اجمع الأرقام من ١ لـ١٠٠', grantLevel: 2, maxMinutes: 5 });
    const res = await bot.realAgent.run({ task, chatId: '111', userText: 'اجمع الأرقام من ١ لـ١٠٠' });
    const toolText = bot.db.all('SELECT content FROM tool_results WHERE task_id = ?', [task.id]).map((r) => r.content).join('\n');
    assert.ok(toolText.includes('5050'), toolText.slice(0, 200));
    assert.ok(res.text.includes('5050'));
  } finally { bot.close(); }
}, { area: AREA });

test('أمر تشخيص حقيقي: الأرقام اللي بترجع من الشل هي اللي في الرد', async () => {
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'run_command', { command: 'uname -s' }),
      { role: 'assistant', content: 'النظام لينكس.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'إيه نظام التشغيل', grantLevel: 2, maxMinutes: 5 });
    await bot.realAgent.run({ task, chatId: '111', userText: 'إيه نظام التشغيل' });
    const toolText = bot.db.all('SELECT content FROM tool_results WHERE task_id = ?', [task.id]).map((r) => r.content).join('\n');
    assert.ok(toolText.includes('Linux'), toolText.slice(0, 200));
  } finally { bot.close(); }
}, { area: AREA });

test('فعل حساس كامل: موافقة صاحبك بتفتح التنفيذ مرة واحدة', async () => {
  const bot = newBot();
  try {
    const human = require('../../src/bot/human');
    await realAgent(bot, [
      fakes.toolCall('c1', 'write_file', { filename: 'ok.txt', content: 'موافق' }),
      { role: 'assistant', content: 'كتبت الملف.' }
    ]);
    const task = bot.tasks.create({ chatId: '111', objective: 'اكتب ملف', grantLevel: 0, maxMinutes: 5 });
    const running = bot.realAgent.run({ task, chatId: '111', userText: 'اكتب ملف' });
    // صاحب البوت بيدوس موافق بعد لحظة
    setTimeout(() => {
      const row = bot.db.get("SELECT * FROM approvals WHERE status = 'pending'");
      if (row) human.resolve(`approval:${row.id}`, 'yes');
    }, 200);
    const res = await running;
    assert.strictEqual(res.status, 'done');
    assert.ok(fs.existsSync(path.join(bot.config.storage.output, 'ok.txt')));
  } finally { bot.close(); }
}, { area: AREA });

test('مهمة طويلة من خلال الهاندلر: شغل مسجل، رسالة واحدة لصاحبه', async () => {
  const bot = newBot();
  try {
    await realAgent(bot, [
      fakes.toolCall('c1', 'start_job', { goal: 'تقرير أسبوعي', steps: ['اجمع', 'اكتب'] }),
      { role: 'assistant', content: 'سجلت الشغل، هبعتلك لما يخلص.' }
    ]);
    bot.setAgent(bot.realAgent);
    await bot.handler.handleInbound({ chatKey: '111', fromId: '111', text: 'اعمل تقرير أسبوعي على مراحل', isOwner: true, channel: 'telegram' });
    await new Promise((r) => setTimeout(r, 400));
    assert.strictEqual(bot.jobs.queuedCount(), 1);
    const texts = bot.channels.texts();
    assert.strictEqual(texts.length, 1, `رسالة واحدة متوقعة، وصل ${texts.length}: ${JSON.stringify(texts)}`);
    assert.ok(texts[0].includes('سجلت'));
  } finally { bot.close(); }
}, { area: AREA });
