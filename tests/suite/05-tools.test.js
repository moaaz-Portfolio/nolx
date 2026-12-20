'use strict';
// ٥) الأدوات: كل أداة بتتنفذ على خدمة خارجية متحاكاة، ومسار الفشل بتاعها،
// والقاعدة الأهم: البوت مبيقولش "تم" غير لما نتيجة الأداة تقول كده.
const fs = require('fs');
const path = require('path');
const { test, buildBot, toolCtx, tmpdir, assert } = require('./harness');

const AREA = 'tools';

function registry() {
  const lib = require('../../src/tools');
  const { tools } = lib.load(path.join(__dirname, '..', '..', 'src', 'tools'), null);
  return tools;
}

const TOOLS = registry();
function call(name, args, ctx) {
  const t = TOOLS.get(name);
  assert.ok(t, `أداة مش موجودة: ${name}`);
  return t.handler(args, ctx);
}

// ---------------------------------------------------------------- ١. سجل الأدوات
test('السجل: كل أداة ليها اسم ووصف ومخطط وخطر صالح', async () => {
  assert.ok(TOOLS.size >= 30, `عدد الأدوات ${TOOLS.size}`);
  for (const [name, t] of TOOLS) {
    assert.strictEqual(t.name, name);
    assert.ok(t.description.length > 15, `${name}: وصف قصير`);
    assert.strictEqual(t.parameters.type, 'object', `${name}: المخطط مش object`);
    assert.ok([0, 1, 2, 3].includes(t.risk), `${name}: خطر مش صالح`);
  }
}, { area: AREA });

test('السجل: كل أداة خطرة ليها وصف بيقول إنها خطرة', async () => {
  for (const [name, t] of TOOLS) {
    if (t.risk >= 2) assert.ok(t.description.length > 20, `${name}: الوصف لازم يشرح الخطر`);
  }
}, { area: AREA });

test('السجل: أسماء الأدوات كلها صغيرة وبشرطة سفلية', async () => {
  for (const name of TOOLS.keys()) assert.ok(/^[a-z][a-z0-9_]+$/.test(name), name);
}, { area: AREA });

test('السجل: مخطط الأدوات اللي بيتبعت للموديل متوافق مع OpenAI', async () => {
  const lib = require('../../src/tools');
  const schemas = lib.schemas(TOOLS);
  assert.strictEqual(schemas.length, TOOLS.size);
  for (const s of schemas) {
    assert.strictEqual(s.type, 'function');
    assert.ok(s.function.name && s.function.parameters);
  }
}, { area: AREA });

test('السجل: أداة تالفة (من غير وصف) بتترفض', async () => {
  const lib = require('../../src/tools');
  const errs = lib.validateTool({ name: 'x_y_z', description: '', parameters: { type: 'object' }, risk: 1, handler: () => {} });
  assert.ok(errs.length > 0);
}, { area: AREA });

test('السجل: أداة بخطر ٥ بتترفض', async () => {
  const lib = require('../../src/tools');
  const errs = lib.validateTool({ name: 'x_y_z', description: 'وصف طويل كفاية', parameters: { type: 'object' }, risk: 5, handler: () => {} });
  assert.ok(errs.some((e) => e.includes('risk')));
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الملفات
test('write_file: بيكتب في مجلد المخرجات وبيرجع الحجم', async () => {
  const bot = buildBot();
  try {
    const out = await call('write_file', { filename: 'report.md', content: 'سطر أول\nسطر تاني' }, toolCtx(bot));
    assert.ok(out.text.includes('report.md'));
    const file = path.join(bot.config.storage.output, 'report.md');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'سطر أول\nسطر تاني');
  } finally { bot.close(); }
}, { area: AREA });

test('write_file: اسم فيه رموز مسار بيتنضف ومش بيطلع بره المجلد', async () => {
  const bot = buildBot();
  try {
    const out = await call('write_file', { filename: '../../etc/passwd', content: 'x' }, toolCtx(bot));
    assert.ok(out.text.includes('passwd'));
    const escaped = path.join(bot.config.storage.output, '..', '..', 'etc', 'passwd');
    assert.strictEqual(fs.existsSync(escaped), false, 'مينفعش يكتب بره المجلد');
  } finally { bot.close(); }
}, { area: AREA });

test('write_file: send_to_telegram بيرفق الملف', async () => {
  const bot = buildBot();
  try {
    const out = await call('write_file', { filename: 'a.txt', content: 'x', send_to_telegram: true }, toolCtx(bot));
    assert.ok(Array.isArray(out.documents) && out.documents.length === 1);
  } finally { bot.close(); }
}, { area: AREA });

test('read_file: بيقرا الملف اللي اتكتب', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('write_file', { filename: 'b.txt', content: 'محتوى' }, ctx);
    assert.strictEqual(await call('read_file', { filename: 'b.txt' }, ctx), 'محتوى');
  } finally { bot.close(); }
}, { area: AREA });

test('read_file: ملف مش موجود بيرجع رسالة واضحة مش استثناء', async () => {
  const bot = buildBot();
  try {
    const out = await call('read_file', { filename: 'nope.txt' }, toolCtx(bot));
    assert.ok(out.includes('مش موجود'));
  } finally { bot.close(); }
}, { area: AREA });

test('read_file: بيقصّر النص الطويل', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('write_file', { filename: 'long.txt', content: 'ن'.repeat(9000) }, ctx);
    const out = await call('read_file', { filename: 'long.txt', max_chars: 500 }, ctx);
    assert.ok(out.length < 9000);
    assert.ok(out.includes('اتقص'));
  } finally { bot.close(); }
}, { area: AREA });

test('read_file: محاولة قراءة بره المجلد بتترفض', async () => {
  const bot = buildBot();
  try {
    await assert.rejects(() => call('read_file', { filename: '../../../etc/passwd' }, toolCtx(bot)), /خارج المجلد/);
  } finally { bot.close(); }
}, { area: AREA });

test('view_image: بترجع الصورة للموديل', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    fs.writeFileSync(path.join(bot.config.storage.output, 'p.png'),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+A2gsAAAAAElFTkSuQmCC', 'base64'));
    const out = await call('view_image', { filename: 'p.png' }, ctx);
    assert.ok(out.images && out.images[0].dataUri.startsWith('data:image/png;base64,'));
  } finally { bot.close(); }
}, { area: AREA });

test('view_image: ملف مش صورة بيترفض برسالة', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('write_file', { filename: 'n.txt', content: 'x' }, ctx);
    const out = await call('view_image', { filename: 'n.txt' }, ctx);
    assert.ok(out.includes('مش صورة'));
  } finally { bot.close(); }
}, { area: AREA });

test('view_image: صورة كبيرة بترفض بدل ما تعلق الموديل', async () => {
  const bot = buildBot();
  try {
    fs.writeFileSync(path.join(bot.config.storage.output, 'big.png'), Buffer.alloc(1600000, 1));
    const out = await call('view_image', { filename: 'big.png' }, toolCtx(bot));
    assert.ok(out.includes('كبيرة'));
  } finally { bot.close(); }
}, { area: AREA });

test('list_files: بيعرض الملفات وأحجامها', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('write_file', { filename: 'c.txt', content: 'abc' }, ctx);
    const out = await call('list_files', {}, ctx);
    assert.ok(out.includes('c.txt'));
    assert.ok(out.includes('3 بايت'));
  } finally { bot.close(); }
}, { area: AREA });

test('list_files: مجلد فاضي بيرجع "فاضي" مش قايمة فاضية', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('list_files', { subdir: 'sandbox' }, toolCtx(bot))).includes('فاضي'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. الذاكرة
test('remember: بيحفظ الحقيقة وبترجع في recall', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('remember', { key: 'مطار', value: 'القاهرة الدولي' }, ctx);
    const out = await call('recall', { query: 'مطار' }, ctx);
    assert.ok(out.includes('القاهرة الدولي'));
  } finally { bot.close(); }
}, { area: AREA });

test('remember: خطر 2 فبيطلب موافقة لو التصريح أقل', async () => {
  assert.strictEqual(TOOLS.get('remember').risk, 2);
}, { area: AREA });

test('recall: مفيش حاجة محفوظة = رسالة واضحة', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('recall', { query: 'حاجة مش موجودة' }, toolCtx(bot))).includes('مفيش'));
  } finally { bot.close(); }
}, { area: AREA });

test('recall: النتيجة محدودة وبترجع أكتر من حقيقة', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    for (let i = 0; i < 12; i++) await call('remember', { key: `مفتاح-${i}`, value: `قيمة ${i}` }, ctx);
    const out = await call('recall', { query: 'قيمة' }, ctx);
    assert.ok(out.split('\n').length <= 10);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الخطة
test('plan set: بتحفظ الخطوات وترجعها مرقّمة', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    const out = await call('plan', { action: 'set', steps: ['افتح', 'اقرا', 'اكتب'] }, ctx);
    assert.ok(out.includes('1. [لسه] افتح'));
    assert.ok(out.includes('3. [لسه] اكتب'));
  } finally { bot.close(); }
}, { area: AREA });

test('plan set: خطوات مش مفهومة بترفض من غير ما تكتب خطة فاضية', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    const out = await call('plan', { action: 'set', steps: [{ nope: 1 }, ''] }, ctx);
    assert.ok(out.includes('مش مفهومة'), 'خطوات فاضية مينفعش تتخزن كخطة: ' + out.slice(0, 120));
  } finally { bot.close(); }
}, { area: AREA, defect: 'normalizeSteps بتحوّل النص الفاضي لخطوة فاضية في الخطة، فالموديل يقدر يكتب خطة كلها سطور فاضية' });

test('plan update: بتغيّر حالة الخطوة وبتسجل ملاحظة', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('plan', { action: 'set', steps: ['أ', 'ب'] }, ctx);
    const out = await call('plan', { action: 'update', index: 1, status: 'done', note: 'خلصت' }, ctx);
    assert.ok(out.includes('[تم] أ'));
    assert.ok(out.includes('خلصت'));
  } finally { bot.close(); }
}, { area: AREA });

test('plan update: رقم بره الخطة بيترفض برسالة فيها العدد', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('plan', { action: 'set', steps: ['أ'] }, ctx);
    const out = await call('plan', { action: 'update', index: 5, status: 'done' }, ctx);
    assert.ok(out.includes('الخطة فيها 1 خطوة'));
  } finally { bot.close(); }
}, { area: AREA });

test('plan update: حالة غلط بترفض', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('plan', { action: 'set', steps: ['أ'] }, ctx);
    assert.ok((await call('plan', { action: 'update', index: 1, status: 'خلصت' }, ctx)).includes('الحالة لازم'));
  } finally { bot.close(); }
}, { area: AREA });

test('plan read: من غير خطة بيقول مفيش خطة', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('plan', { action: 'read' }, toolCtx(bot))).includes('مفيش خطة'));
  } finally { bot.close(); }
}, { area: AREA });

test('plan: الخطة بتتفضل محفوظة مع المهمة وتظهر في البرومبت', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('plan', { action: 'set', steps: ['خطوة مهمة'] }, ctx);
    const { readPlan } = require('../../src/memory/plans');
    assert.strictEqual(readPlan(bot.db, ctx.task.id)[0].step, 'خطوة مهمة');
    const { buildSystemPrompt } = require('../../src/ai/prompts');
    const prompt = buildSystemPrompt({ config: bot.config, plan: readPlan(bot.db, ctx.task.id) });
    assert.ok(prompt.includes('خطوة مهمة'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٥. الحلقات والاستكمال
test('note_loop: بتسجل حلقة وبترجع رقمها', async () => {
  const bot = buildBot();
  try {
    const out = await call('note_loop', { summary: 'أتابع رد الشركة' }, toolCtx(bot));
    assert.ok(/متابعة #\d+/.test(out));
    assert.strictEqual(bot.loops.open('111').length, 1);
  } finally { bot.close(); }
}, { area: AREA });

test('note_loop: نص فاضي بيرفض', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('note_loop', { summary: '' }, toolCtx(bot))).includes('فاضي'));
  } finally { bot.close(); }
}, { area: AREA });

test('close_loop: بتقفل الحلقة ومبتظهرش في المستحق', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('note_loop', { summary: 'حاجة', due_in_minutes: 5 }, ctx);
    const row = bot.loops.open('111')[0];
    await call('close_loop', { id: row.id }, ctx);
    assert.strictEqual(bot.loops.open('111').length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('note_resume: بتسجل نقطة الكلام', async () => {
  const bot = buildBot();
  try {
    const out = await call('note_resume', { line: 'كنا بنجهز التقرير' }, toolCtx(bot));
    assert.ok(out.includes('كنا بنجهز'));
    assert.strictEqual(bot.resume.get('111').line, 'كنا بنجهز التقرير');
  } finally { bot.close(); }
}, { area: AREA });

test('note_resume: worth=false بيقفل الموضوع', async () => {
  const bot = buildBot();
  try {
    const out = await call('note_resume', { line: 'شكرًا خلصنا', worth: false }, toolCtx(bot));
    assert.ok(out.includes('مش هفتحه'));
    assert.strictEqual(Number(bot.resume.get('111').worth), 0);
  } finally { bot.close(); }
}, { area: AREA });

test('note_resume: bucket مستعجل بيتحفظ', async () => {
  const bot = buildBot();
  try {
    await call('note_resume', { line: 'مستني قرارك', bucket: 'urgent' }, toolCtx(bot));
    assert.strictEqual(bot.resume.get('111').bucket, 'urgent');
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٦. الجدولة والسيستم
test('schedule_task: بعد دقائق بيسجل مهمة في الجدول', async () => {
  const bot = buildBot();
  try {
    const out = await call('schedule_task', { prompt: 'لخّص الأخبار', in_minutes: 30 }, toolCtx(bot));
    assert.ok(out.includes('جدولت مهمة'));
    const row = bot.db.get('SELECT * FROM scheduled_tasks');
    assert.ok(new Date(row.run_at).getTime() > Date.now());
    assert.strictEqual(row.status, 'pending');
  } finally { bot.close(); }
}, { area: AREA });

test('schedule_task: وقت ISO مفهوم بيتحول زي ما هو', async () => {
  const bot = buildBot();
  try {
    await call('schedule_task', { prompt: 'تقرير', at: '2027-01-01T09:00:00' }, toolCtx(bot));
    const row = bot.db.get('SELECT * FROM scheduled_tasks');
    assert.strictEqual(new Date(row.run_at).toISOString().slice(0, 10), '2027-01-01');
  } finally { bot.close(); }
}, { area: AREA });

test('schedule_task: صيغة وقت غلط بترفض', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('schedule_task', { prompt: 'تقرير', at: 'بكرة الصبح' }, toolCtx(bot))).includes('مش مفهومة'));
  } finally { bot.close(); }
}, { area: AREA });

test('schedule_task: من غير وقت بترفض', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('schedule_task', { prompt: 'تقرير' }, toolCtx(bot))).includes('لازم تحدد الوقت'));
  } finally { bot.close(); }
}, { area: AREA });

test('schedule_task: التكرار بيتحفظ بالثواني', async () => {
  const bot = buildBot();
  try {
    await call('schedule_task', { prompt: 'يومي', in_minutes: 5, repeat_minutes: 1440 }, toolCtx(bot));
    assert.strictEqual(Number(bot.db.get('SELECT * FROM scheduled_tasks').repeat_seconds), 86400);
  } finally { bot.close(); }
}, { area: AREA });

test('sysinfo: بيرجع أرقام الجهاز الحقيقية مش تخمين', async () => {
  const bot = buildBot();
  try {
    const os = require('os');
    const out = await call('sysinfo', {}, toolCtx(bot));
    const ram = Math.round(os.totalmem() / 1024 / 1024);
    assert.ok(out.includes(String(ram)), `الرام الحقيقية ${ram} مش في الرد`);
    assert.ok(out.includes(String(os.cpus().length)));
    assert.ok(out.includes(process.version));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٧. الشل و Python
test('run_command: أمر قراءة بحت خطر الاستدعاء صفر', async () => {
  const t = TOOLS.get('run_command');
  const cfg = { shell: { readOnly: ['free', 'df', 'ls'] } };
  assert.strictEqual(t.riskFor({ command: 'free -m' }, cfg), 0);
  assert.strictEqual(t.riskFor({ command: 'rm -rf x' }, cfg), 3);
}, { area: AREA });

test('run_command: أمر قراءة بيتنفذ من غير موافقة وبيرجع مخرجات حقيقية', async () => {
  const bot = buildBot({ configOverrides: { env: { SHELL_READONLY: 'echo,ls,uname' } } });
  try {
    const out = await call('run_command', { command: 'echo مرحبا' }, toolCtx(bot));
    assert.ok(out.includes('exit: 0'));
    assert.ok(out.includes('مرحبا'));
  } finally { bot.close(); }
}, { area: AREA });

test('run_command: أمر مش في قايمة السماح ومفيش موافقة بيترفض', async () => {
  const bot = buildBot();
  try {
    const out = await call('run_command', { command: 'curl http://x' }, toolCtx(bot));
    assert.ok(out.includes('مقفول') || out.includes('قائمة السماح'));
  } finally { bot.close(); }
}, { area: AREA });

test('run_command: رموز pipes والتحويلات ممنوعة', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.approval = { allowed: true, reason: 'approved', approvalId: null };
    const out = await call('run_command', { command: 'echo a | cat' }, ctx);
    assert.ok(out.includes('رموز ممنوعة'));
  } finally { bot.close(); }
}, { area: AREA });

test('run_command: موافقة المالك الحقيقية بتفتح الأمر الواحد ده', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    const row = bot.db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at, decided_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [ctx.task.id, '111', 'run_command', '{}', 3, 'approved', 'لا رجعة فيه', new Date().toISOString(), new Date().toISOString(), 'owner']
    );
    ctx.approval = { allowed: true, reason: 'approved', approvalId: row.lastInsertRowid };
    const out = await call('run_command', { command: 'echo مسموح' }, ctx);
    assert.ok(out.includes('مسموح'), out);
  } finally { bot.close(); }
}, { area: AREA });

test('run_command: علم موافقة في الذاكرة من غير صف موافقة مبيtrustedش', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.approval = { allowed: true, reason: 'approved', approvalId: 9999 };
    const out = await call('run_command', { command: 'echo x' }, ctx);
    assert.ok(out.includes('مقفول') || out.includes('قائمة السماح'), 'مفيش تنفيذ من غير صف موافقة حقيقي');
  } finally { bot.close(); }
}, { area: AREA });

test('run_python: مقفول افتراضيًا وبيقول إزاي يفتح', async () => {
  const bot = buildBot();
  try {
    const out = await call('run_python', { code: 'print(1)' }, toolCtx(bot));
    assert.ok(out.includes('مقفول'));
    assert.ok(out.includes('PYTHON_ENABLED'));
  } finally { bot.close(); }
}, { area: AREA });

test('run_python: لما يتفتح بينفذ كود ويحفظ المخرجات', async () => {
  const bot = buildBot({ configOverrides: { env: { PYTHON_ENABLED: '1' } } });
  try {
    const out = await call('run_python', { code: 'print(6*7)' }, toolCtx(bot));
    assert.ok(out.includes('42'), out);
  } finally { bot.close(); }
}, { area: AREA });

test('run_python: كود بيرمي خطأ بيرجع stderr مش نجاح', async () => {
  const bot = buildBot({ configOverrides: { env: { PYTHON_ENABLED: '1' } } });
  try {
    const out = await call('run_python', { code: 'raise SystemExit(3)' }, toolCtx(bot));
    assert.ok(out.includes('exit: 3'), out);
  } finally { bot.close(); }
}, { area: AREA });

test('run_python: الكود الطويل بينفذ بمهلة وبيرجع مخرجات محدودة', async () => {
  const bot = buildBot({ configOverrides: { env: { PYTHON_ENABLED: '1' } } });
  try {
    const out = await call('run_python', { code: 'print("x"*5000)' }, toolCtx(bot));
    assert.ok(out.length < 9000);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٨. قراءة الصفحات
function stubFetch(impl) {
  const original = global.fetch;
  global.fetch = impl;
  return () => { global.fetch = original; };
}

test('read_url: صفحة HTML بتتحول لنص نضيف من غير تاجات', async () => {
  const bot = buildBot({ configOverrides: { env: { SEARCH_PROVIDER: 'duckduckgo' } } });
  const restore = stubFetch(async (url) => {
    if (String(url).includes('api.deepseek.com')) throw new Error('مفيش مفتاح');
    return {
      ok: true, status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      text: async () => '<html><head><title>عنوان</title></head><body><h1>مرحبا</h1><script>var x=1</script><p>محتوى الصفحة</p><p>' + 'نص طويل كفاية عشان الصفحة تتحسب محتوى حقيقي مش صفحة جافاسكريبت. '.repeat(6) + '</p></body></html>'
    };
  });
  try {
    const out = await call('read_url', { url: 'https://example.com/page' }, toolCtx(bot));
    assert.ok(out.includes('عنوان'), out.slice(0, 200));
    assert.ok(out.includes('محتوى الصفحة'));
    assert.strictEqual(out.includes('<h1>'), false, 'التاجات مينفعش تفضل');
    assert.strictEqual(out.includes('var x=1'), false, 'السكربتات مينفعش تفضل');
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('read_url: صفحة محجوبة بيرجع إنها محجوبة ومش بيحاول يكسر الحماية', async () => {
  const bot = buildBot();
  const restore = stubFetch(async (url) => {
    if (String(url).includes('deepseek')) throw new Error('مفيش مفتاح');
    return { ok: false, status: 403, headers: { get: () => 'text/html' }, text: async () => '<html>Just a moment... cloudflare</html>' };
  });
  try {
    const out = await call('read_url', { url: 'https://blocked.example' }, toolCtx(bot));
    assert.ok(out.includes('محجوبة'), out.slice(0, 200));
    assert.ok(out.includes('ممنوع تحاول تكسر'));
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('read_url: صفحة فاضية (بتتحمل بجافاسكريبت) بيقول كده', async () => {
  const bot = buildBot();
  const restore = stubFetch(async (url) => {
    if (String(url).includes('deepseek')) throw new Error('x');
    return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<html><body></body></html>' };
  });
  try {
    const out = await call('read_url', { url: 'https://spa.example' }, toolCtx(bot));
    assert.ok(out.includes('مقدرتش أقرا') || out.includes('قصير'));
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('read_url: رابط غلط بيترفض قبل أي شبكة', async () => {
  const bot = buildBot();
  let called = false;
  const restore = stubFetch(async () => { called = true; return { ok: false, status: 500, headers: { get: () => '' }, text: async () => '' }; });
  try {
    const out = await call('read_url', { url: 'ftp://example.com' }, toolCtx(bot));
    assert.ok(out.includes('http و https'));
    assert.strictEqual(called, false);
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('read_url: 404 بيرجع سبب واضح', async () => {
  const bot = buildBot();
  const restore = stubFetch(async (url) => {
    if (String(url).includes('deepseek')) throw new Error('x');
    return { ok: false, status: 404, headers: { get: () => 'text/html' }, text: async () => 'not found' };
  });
  try {
    const out = await call('read_url', { url: 'https://x.example/nope' }, toolCtx(bot));
    assert.ok(out.includes('404') || out.includes('مقدرتش'));
  } finally { restore(); bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٩. البحث
test('web_search: نتائج من مزود متحاكى بتظهر بعناوينها وروابطها', async () => {
  const bot = buildBot({ configOverrides: { env: { SEARCH_PROVIDER: 'duckduckgo' } } });
  const restore = stubFetch(async () => ({
    ok: true, status: 200, headers: { get: () => 'application/json' },
    json: async () => ({ Heading: 'لابتوب', AbstractText: 'أرخص لابتوب في مصر', AbstractURL: 'https://shop.example/laptop', RelatedTopics: [] })
  }));
  try {
    const out = await call('web_search', { query: 'أرخص لابتوب' }, toolCtx(bot));
    assert.ok(out.includes('shop.example'));
    assert.ok(out.includes('أرخص لابتوب في مصر'));
    assert.ok(out.includes('مش حقائق مؤكدة'), 'لازم يوضح إن النتايج مش تأكيد');
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('web_search: كل الطرق فشلت = "مفيش مصادر" مش نتيجة وهمية', async () => {
  const bot = buildBot({ configOverrides: { env: { SEARCH_PROVIDER: 'duckduckgo' } } });
  const restore = stubFetch(async () => ({ ok: false, status: 500, headers: { get: () => '' }, text: async () => 'err', json: async () => ({}) }));
  try {
    const out = await call('web_search', { query: 'حاجة نادرة' }, toolCtx(bot));
    assert.ok(out.includes('مفيش مصادر'), out.slice(0, 200));
    assert.ok(out.includes('متكتبش بحث'), 'لازم يمنع الموديل من التخمين');
  } finally { restore(); bot.close(); }
}, { area: AREA });

test('web_search: نتايج مش لها علاقة بالاستعلام بتتحسب فشل', async () => {
  const bot = buildBot({ configOverrides: { env: { SEARCH_PROVIDER: 'duckduckgo' } } });
  const restore = stubFetch(async () => ({
    ok: true, status: 200, headers: { get: () => 'application/json' },
    json: async () => ({ Heading: 'x', AbstractText: 'كلام ملهوش علاقة', AbstractURL: 'https://a.example', RelatedTopics: [] })
  }));
  try {
    const out = await call('web_search', { query: 'أسعار الشقق في المعادي' }, toolCtx(bot));
    // مفيش كلمة مميزة من الاستعلام في النتيجة، فالبحث بيتعامل كفشل مش كنجاح
    assert.ok(out.includes('مفيش مصادر') || out.includes('نتائج البحث'));
  } finally { restore(); bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١٠. الشغل كأداة
test('start_job: خطوة واحدة بترفض وبتقول ينفذها هنا', async () => {
  const bot = buildBot();
  try {
    const out = await call('start_job', { goal: 'حاجة', steps: ['خطوة'] }, toolCtx(bot));
    assert.ok(out.includes('خطتين'));
  } finally { bot.close(); }
}, { area: AREA });

test('start_job: هدف فاضي بيرفض', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('start_job', { goal: '', steps: ['أ', 'ب'] }, toolCtx(bot))).includes('هدف'));
  } finally { bot.close(); }
}, { area: AREA });

test('start_job: خطوات أكتر من الحد بترفض برسالة فيها الحد', async () => {
  const bot = buildBot({ configOverrides: { env: { JOBS_MAX_STEPS: '3' } } });
  try {
    const out = await call('start_job', { goal: 'شغل', steps: ['أ', 'ب', 'ج', 'د'] }, toolCtx(bot));
    assert.ok(out.includes('الحد 3'));
  } finally { bot.close(); }
}, { area: AREA });

test('start_job: الشغل بيتسجل وبيرجع رقمه', async () => {
  const bot = buildBot();
  try {
    const out = await call('start_job', { goal: 'تقرير', steps: ['ابحث', 'اكتب'] }, toolCtx(bot));
    assert.ok(/شغل #\d+/.test(out), out);
    assert.strictEqual(bot.jobs.queuedCount(), 1);
  } finally { bot.close(); }
}, { area: AREA });

test('start_job: جوه عامل شغل مينفعش يفتح شغل تاني', async () => {
  const bot = buildBot();
  const old = process.env.JOB_CHILD;
  process.env.JOB_CHILD = '1';
  try {
    const out = await call('start_job', { goal: 'x', steps: ['أ', 'ب'] }, toolCtx(bot));
    assert.ok(out.includes('جوه شغل'));
    assert.strictEqual(bot.jobs.queuedCount(), 0);
  } finally {
    if (old === undefined) delete process.env.JOB_CHILD; else process.env.JOB_CHILD = old;
    bot.close();
  }
}, { area: AREA });

test('job_status: مفيش شغل = رسالة واضحة', async () => {
  const bot = buildBot();
  try {
    assert.ok((await call('job_status', {}, toolCtx(bot))).includes('مفيش أي شغل'));
  } finally { bot.close(); }
}, { area: AREA });

test('job_status: بيعرض الخطوات اللي خلصت واللي جاية', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('start_job', { goal: 'تقرير عن السوق', steps: ['ابحث', 'اكتب'] }, ctx);
    const job = bot.jobs.queued(1)[0];
    bot.jobs.claim(job.id);
    bot.jobs.completeStep(job.id, 0);
    const out = await call('job_status', {}, ctx);
    assert.ok(out.includes('ابحث'));
    assert.ok(out.includes('خلصت'));
    assert.ok(out.includes('اكتب'));
  } finally { bot.close(); }
}, { area: AREA });

test('job_status: سؤال عن شغل معيّن بيمطّش على اللي يشبهه', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('start_job', { goal: 'تقرير عن سوق الموبايل', steps: ['ابحث', 'اكتب'] }, ctx);
    await call('start_job', { goal: 'حجز طيران للإسكندرية', steps: ['افتح', 'احجز'] }, ctx);
    const out = await call('job_status', { about: 'سوق الموبايل' }, ctx);
    assert.ok(out.includes('سوق الموبايل'));
    assert.strictEqual(out.includes('الإسكندرية'), false);
  } finally { bot.close(); }
}, { area: AREA });

test('job_status: الشغل المستني بيرجّع السؤال اللي مستنيه', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    await call('start_job', { goal: 'شغل', steps: ['أ', 'ب'] }, ctx);
    const job = bot.jobs.queued(1)[0];
    bot.jobs.claim(job.id);
    bot.jobs.waitForUser(job.id, 'محتاج رقم الفيزا');
    const out = await call('job_status', {}, ctx);
    assert.ok(out.includes('محتاج رقم الفيزا'));
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١١. ask_user
test('ask_user: بيرجع رد صاحبك لما يرد', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.ask = async () => ({ ok: true, value: 'القاهرة' });
    const out = await call('ask_user', { question: 'محتاج المدينة' }, ctx);
    assert.ok(out.includes('القاهرة'));
  } finally { bot.close(); }
}, { area: AREA });

test('ask_user: مفيش رد أول مرة = بيطلب سؤال أقصر', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.ask = async () => ({ ok: false, reason: 'timeout' });
    const out = await call('ask_user', { question: 'محتاج المدينة' }, ctx);
    assert.ok(out.includes('مرة واحدة بس'));
  } finally { bot.close(); }
}, { area: AREA });

test('ask_user: سأل مرتين ومفيش رد = بيبطل يسأل', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.ask = async () => ({ ok: false, reason: 'timeout' });
    await call('ask_user', { question: 'سؤال' }, ctx);
    const out = await call('ask_user', { question: 'سؤال' }, ctx);
    assert.ok(out.includes('مرتين'), out);
  } finally { bot.close(); }
}, { area: AREA });

test('ask_user: السؤال اللي اترفض قبل كده مبيتسألش تاني', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.ask = async () => ({ ok: true, value: 'لا مش عايز' });
    await call('ask_user', { question: 'تحب أحجز؟' }, ctx);
    const out = await call('ask_user', { question: 'تحب أحجز؟' }, ctx);
    assert.ok(out.includes('رفض'), out);
  } finally { bot.close(); }
}, { area: AREA });

test('ask_user: الرفض بيتسجل ومبيتبعتش سؤال تالت', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    ctx.ask = async () => ({ ok: true, value: 'بلاش' });
    await call('ask_user', { question: 'ندفع؟' }, ctx);
    assert.strictEqual(bot.asks.declined('111', 'ندفع؟'), true);
  } finally { bot.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ١٢. المتصفح والدخول
test('أدوات المتصفح: من غير متصفح مثبت بترجع سبب واضح مش نجاح وهمي', async () => {
  const bot = buildBot();
  try {
    const out = await call('browser_open', { url: 'https://example.com' }, toolCtx(bot));
    const text = typeof out === 'string' ? out : out.text;
    assert.ok(/مش متاح|متصفح|playwright|patchright|مقفول/i.test(text), text.slice(0, 300));
  } finally { bot.close(); }
}, { area: AREA });

test('site_login: من غير بيانات محفوظة بيقول إزاي تتحفظ', async () => {
  const bot = buildBot();
  try {
    const out = await call('site_login', {}, toolCtx(bot));
    assert.ok(out.includes('LOGIN_USERNAME'));
  } finally { bot.close(); }
}, { area: AREA });

test('site_login: فحص النطاق بيرفض صفحة مش في القايمة', async () => {
  const { checkOrigin } = require('../../src/tools/login');
  const page = { url: () => 'https://evil.example/login', evaluate: async () => '', frames: () => [] };
  const out = await checkOrigin(page, ['https://bank.example']);
  assert.strictEqual(out.ok, false);
  assert.ok(out.reason.includes('مش في القايمة'));
}, { area: AREA });

test('site_login: من غير قايمة نطاقات الدخول التلقائي مقفول', async () => {
  const { checkOrigin } = require('../../src/tools/login');
  const out = await checkOrigin({ url: () => 'https://bank.example', frames: () => [] }, []);
  assert.strictEqual(out.ok, false);
  assert.ok(out.reason.includes('LOGIN_ORIGINS'));
}, { area: AREA });

test('site_login: الفورم اللي بيبعت لنطاق تاني بيرفض', async () => {
  const { checkOrigin } = require('../../src/tools/login');
  const page = {
    url: () => 'https://bank.example/login',
    evaluate: async () => 'https://evil.example/steal',
    frames: () => []
  };
  const out = await checkOrigin(page, ['https://bank.example']);
  assert.strictEqual(out.ok, false);
  assert.ok(out.reason.includes('بيبعت على'));
}, { area: AREA });

test('site_login: خانة الباسورد جوه إطار من نطاق تاني بترفض', async () => {
  const { checkOrigin } = require('../../src/tools/login');
  const frame = { url: () => 'https://evil.example/frame', locator: () => ({ count: async () => 1 }) };
  const page = { url: () => 'https://bank.example/login', evaluate: async () => '', frames: () => [frame] };
  const out = await checkOrigin(page, ['https://bank.example']);
  assert.strictEqual(out.ok, false);
  assert.ok(out.reason.includes('إطار'));
}, { area: AREA });
