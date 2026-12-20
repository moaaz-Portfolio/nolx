'use strict';
// ٣) الحالة والكاش: التشفير والاسترجاع، القاعدة التالفة، المفتاح الناقص،
// تغيير قايمة المسارات، والاستمرارية بين تشغيلين.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { test, buildBot, makeConfig, tmpdir, assert } = require('./harness');

const AREA = 'state';
const ROOT = path.resolve(__dirname, '..', '..');

// ---------------------------------------------------------------- ١. قراءة .env
const { parseEnvFile, parseChannels, parseNumbers, isPeakUtc } = require('../../src/config');

test('قراءة .env: تعليقات وقيم بين علامات اقتباس', async () => {
  const out = parseEnvFile('# تعليق\nA=1\nB="نص فيه مسافة"\nC=\'x\'\n\nD=\n=bad\n');
  assert.deepStrictEqual(out, { A: '1', B: 'نص فيه مسافة', C: 'x', D: '' });
}, { area: AREA });

test('قراءة .env: علامة = جوه القيمة بتتحفظ', async () => {
  assert.strictEqual(parseEnvFile('TOKEN=abc=def')[0] || parseEnvFile('TOKEN=abc=def').TOKEN, 'abc=def');
}, { area: AREA });

for (const [raw, expected] of [
  ['telegram', { telegram: true, whatsapp: false }],
  ['whatsapp', { telegram: false, whatsapp: true }],
  ['both', { telegram: true, whatsapp: true }],
  ['BOTH', { telegram: true, whatsapp: true }],
  ['', { telegram: true, whatsapp: false }],
  [' nonsense ', { telegram: true, whatsapp: false, unknown: true }]
]) {
  test(`القنوات: "${raw}" -> ${JSON.stringify(expected)}`, async () => {
    const got = parseChannels(raw);
    for (const [k, v] of Object.entries(expected)) assert.strictEqual(got[k], v, k);
  }, { area: AREA });
}

for (const [raw, expected] of [
  ['201234,201999', ['201234', '201999']],
  ['+20 123 4', ['201234']],
  ['', []],
  ['abc', []],
  ['201, 202 ,', ['201', '202']]
]) {
  test(`أرقام واتساب: "${raw}" -> ${JSON.stringify(expected)}`, async () => {
    assert.deepStrictEqual(parseNumbers(raw), expected);
  }, { area: AREA });
}

test('ساعات الذروة: الاثنين ٢ صباحًا UTC ذروة', async () => {
  assert.strictEqual(isPeakUtc(new Date('2026-12-21T02:00:00Z')), true);
}, { area: AREA });

test('ساعات الذروة: السبت مش ذروة أبدًا', async () => {
  assert.strictEqual(isPeakUtc(new Date('2026-12-19T02:00:00Z')), false);
}, { area: AREA });

test('ساعات الذروة: ١٢ الضهر مش ذروة', async () => {
  assert.strictEqual(isPeakUtc(new Date('2026-12-21T12:00:00Z')), false);
}, { area: AREA });

test('الإعدادات: كل المسارات مطلقة وموجودة بعد التحميل', async () => {
  const cfg = makeConfig();
  for (const p of [cfg.storage.db, cfg.storage.logs, cfg.storage.output, cfg.storage.sandbox, cfg.browser.sessionsDir, cfg.whatsapp.authDir]) {
    assert.ok(path.isAbsolute(p), `المسار مش مطلق: ${p}`);
    // ملف القاعدة بيتعمل أول ما يتفتح، فالمهم إن مجلده موجود
    const dir = p.endsWith('.db') ? path.dirname(p) : p;
    assert.ok(fs.existsSync(dir), `المسار مش موجود: ${dir}`);
  }
}, { area: AREA });

test('الإعدادات: التصريح الافتراضي والحدود أرقام', async () => {
  const cfg = makeConfig();
  assert.ok(Number.isInteger(cfg.permissions.defaultGrant));
  assert.ok(cfg.limits.maxSteps > 0 && cfg.limits.maxToolCalls > 0 && cfg.limits.maxMinutes > 0);
}, { area: AREA });

test('الإعدادات: قراءة قيمة غلط بترجع الافتراضي مش NaN', async () => {
  const cfg = makeConfig({ env: { MAX_STEPS: 'مش رقم', DAILY_BUDGET_USD: 'x' } });
  assert.ok(Number.isFinite(cfg.limits.maxSteps));
  assert.ok(Number.isFinite(cfg.budget.dailyUsd));
}, { area: AREA });

// ---------------------------------------------------------------- ٢. قاعدة البيانات
test('القاعدة: المخطط كامل وكل الجداول موجودة', async () => {
  const bot = buildBot();
  try {
    const tables = bot.db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    for (const t of ['users', 'conversations', 'messages', 'tasks', 'task_steps', 'tool_calls', 'tool_results',
      'memory_records', 'approvals', 'error_logs', 'api_usage', 'audit_log', 'jobs', 'job_messages',
      'deploy_checkins', 'chat_resume', 'open_loops', 'sessions', 'scheduled_tasks']) {
      assert.ok(tables.includes(t), `جدول ناقص: ${t}`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('القاعدة: الفهارس موجودة للاستعلامات اللي بتتكرر', async () => {
  const bot = buildBot();
  try {
    const idx = bot.db.all("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name);
    for (const name of ['idx_open_loops_due', 'idx_steps_task', 'idx_toolcalls_task', 'idx_approvals_chat', 'idx_tasks_chat', 'idx_jobs_status', 'idx_job_messages_pending']) {
      assert.ok(idx.includes(name), `فهرس ناقص: ${name}`);
    }
  } finally { bot.close(); }
}, { area: AREA });

test('القاعدة: quick_check بيرجع ok على قاعدة سليمة', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const db = database.open(path.join(dir, 'a.db'));
  assert.strictEqual(database.quickCheck(db), true);
  db.close();
}, { area: AREA });

test('قاعدة تالفة: بتتنقل باسم فيه وقت الحادثة والقاعدة الجديدة سليمة', async () => {
  const dir = tmpdir();
  const file = path.join(dir, 'bad.db');
  fs.writeFileSync(file, Buffer.from('ده مش ملف قاعدة بيانات خالص'));
  const database = require('../../src/memory/database');
  const db = database.open(file);
  assert.ok(db.corruption, 'لازم يتسجل إن القاعدة كانت تالفة');
  assert.ok(db.corruption.movedTo.includes('.corrupt-'));
  assert.ok(fs.existsSync(db.corruption.movedTo), 'الملف التالف لازم يتساب للمراجعة');
  assert.strictEqual(database.quickCheck(db), true);
  db.close();
}, { area: AREA });

test('قاعدة تالفة: الملف التالف مش بيتمسح، والقاعدة الجديدة بتشتغل', async () => {
  const dir = tmpdir();
  const file = path.join(dir, 'bad2.db');
  fs.writeFileSync(file, Buffer.alloc(2048, 7));
  const database = require('../../src/memory/database');
  const db = database.open(file);
  const size = fs.statSync(db.corruption.movedTo).size;
  assert.strictEqual(size, 2048, 'الملف التالف لازم يتنقل زي ما هو');
  db.run('INSERT INTO sessions (k, v) VALUES (?, ?)', ['x', '1']);
  assert.strictEqual(db.get('SELECT v FROM sessions WHERE k = ?', ['x']).v, '1');
  db.close();
}, { area: AREA });

test('قاعدة سليمة: مفيش corruption ومفيش نقل ملفات', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const file = path.join(dir, 'good.db');
  const db1 = database.open(file);
  db1.run('INSERT INTO sessions (k, v) VALUES (?, ?)', ['a', 'b']);
  db1.close();
  const db2 = database.open(file);
  assert.strictEqual(db2.corruption, null);
  assert.strictEqual(db2.get('SELECT v FROM sessions WHERE k = ?', ['a']).v, 'b');
  db2.close();
}, { area: AREA });

test('القاعدة: إعادة الفتح بتشوف نفس البيانات (استمرارية بين تشغيلين)', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const { createTasks } = require('../../src/memory/tasks');
  const file = path.join(dir, 'persist.db');
  const db1 = database.open(file);
  const t1 = createTasks(db1).create({ chatId: '111', objective: 'مهمة قديمة', grantLevel: 1, maxMinutes: 5 });
  db1.close();
  const db2 = database.open(file);
  const got = createTasks(db2).get(t1.id);
  assert.strictEqual(got.objective, 'مهمة قديمة');
  db2.close();
}, { area: AREA });

test('الهجرة: قاعدة قديمة من غير أعمدة جديدة بتتصلح لوحدها', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const file = path.join(dir, 'old.db');
  const db = database.open(file);
  // قاعدة قديمة: جدول jobs من غير channel وجدول open_loops من غير attempts
  db.exec('DROP TABLE jobs');
  db.exec('CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, task_id INTEGER, goal TEXT NOT NULL, plan_json TEXT NOT NULL, step_index INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT \'queued\', last_heartbeat TEXT, result TEXT, last_error TEXT, user_reply TEXT, started_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT)');
  db.close();
  const db2 = database.open(file);
  const cols = db2.all('PRAGMA table_info(jobs)').map((c) => c.name);
  assert.ok(cols.includes('channel'), 'عمود القناة لازم يتضاف');
  db2.close();
}, { area: AREA });

test('الجلسات: set/get/update بيفضلوا بعد إعادة الفتح', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const { createConversations } = require('../../src/memory/conversations');
  const file = path.join(dir, 's.db');
  const db = database.open(file);
  const c = createConversations(db);
  c.setSession('tg_offset', 42);
  c.setSession('tg_offset', 43);
  assert.strictEqual(c.getSession('tg_offset'), '43');
  db.close();
  const db2 = database.open(file);
  assert.strictEqual(createConversations(db2).getSession('tg_offset'), '43');
  assert.strictEqual(createConversations(db2).getSession('nope'), null);
  db2.close();
}, { area: AREA });

// ---------------------------------------------------------------- ٣. كاش الحالة المشفر
function stateDir() {
  const dir = tmpdir('nolx-state-');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'profiles'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'wa-auth'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'nolx.db'), 'قاعدة');
  fs.writeFileSync(path.join(dir, 'profiles', 'cookies.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'wa-auth', 'creds.json'), '{"b":2}');
  return dir;
}

function runCache(dir, args, env = {}) {
  return spawnSync('bash', [path.join(ROOT, 'scripts', 'state-cache.sh'), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }
  });
}

test('الكاش: pack بينتج ملف مشفر واحد ومبيسيبش الأرشيف', async () => {
  const dir = stateDir();
  const r = runCache(dir, ['pack'], { STATE_CACHE_KEY: 'كلمة-سر-قوية' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'state.enc')));
  assert.strictEqual(fs.existsSync(path.join(dir, 'state.tar.gz')), false, 'الأرشيف النصي ميتسابش على الديسك');
}, { area: AREA });

test('الكاش: المحتوى المشفر مش فيه نص واضح', async () => {
  const dir = stateDir();
  runCache(dir, ['pack'], { STATE_CACHE_KEY: 'كلمة-سر-قوية' });
  const bytes = fs.readFileSync(path.join(dir, 'state.enc'));
  assert.strictEqual(bytes.includes(Buffer.from('cookies')), false, 'أسماء الملفات مينفعش تبان في المشفر');
  assert.strictEqual(bytes.includes(Buffer.from('قاعدة')), false, 'محتوى الملفات مينفعش يبان في المشفر');
}, { area: AREA });

test('الكاش: pack من غير مفتاح بيفشل ومبيكتبش حاجة', async () => {
  const dir = stateDir();
  const r = runCache(dir, ['pack'], { STATE_CACHE_KEY: '' });
  assert.notStrictEqual(r.status, 0);
  assert.ok(r.stderr.includes('STATE_CACHE_KEY'));
  assert.strictEqual(fs.existsSync(path.join(dir, 'state.enc')), false);
}, { area: AREA });

test('الكاش: unpack بيرجع الملفات زي ما كانت', async () => {
  const dir = stateDir();
  runCache(dir, ['pack'], { STATE_CACHE_KEY: 'k1' });
  fs.rmSync(path.join(dir, 'data'), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'profiles'), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'wa-auth'), { recursive: true, force: true });
  const r = runCache(dir, ['unpack'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data', 'nolx.db'), 'utf8'), 'قاعدة');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'wa-auth', 'creds.json'), 'utf8'), '{"b":2}');
}, { area: AREA });

test('الكاش: unpack بمفتاح غلط بيفشل ومبيكتبش ملفات ناقصة', async () => {
  const dir = stateDir();
  runCache(dir, ['pack'], { STATE_CACHE_KEY: 'k1' });
  fs.rmSync(path.join(dir, 'data'), { recursive: true, force: true });
  const r = runCache(dir, ['unpack'], { STATE_CACHE_KEY: 'مفتاح-تاني' });
  assert.notStrictEqual(r.status, 0, 'المفتاح الغلط مينفعش يفتح الحالة');
  assert.strictEqual(fs.existsSync(path.join(dir, 'data')), false);
}, { area: AREA });

test('الكاش: unpack من غير مفتاح بيفشل بدل ما يفتح بالغلط', async () => {
  const dir = stateDir();
  runCache(dir, ['pack'], { STATE_CACHE_KEY: 'k1' });
  const r = runCache(dir, ['unpack'], { STATE_CACHE_KEY: '' });
  assert.notStrictEqual(r.status, 0);
}, { area: AREA });

test('الكاش: list بيعرض الملفات اللي جوه من غير ما يفكها على الديسك', async () => {
  const dir = stateDir();
  runCache(dir, ['pack'], { STATE_CACHE_KEY: 'k1' });
  const r = runCache(dir, ['list'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('data/nolx.db'));
  assert.ok(r.stdout.includes('wa-auth/creds.json'));
}, { area: AREA });

test('الكاش: قاعدة تالفة بتتساب بره الحالة المحفوظة', async () => {
  const dir = stateDir();
  fs.writeFileSync(path.join(dir, 'data', 'nolx.db.corrupt-2026-12-20T18-00-00-000Z'), 'تالف');
  const r = runCache(dir, ['pack'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('تالفة') || r.stdout.includes('::warning::'), 'لازم يطلع تحذير');
  const list = runCache(dir, ['list'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(list.stdout.includes('corrupt'), false, 'الملف التالف مينفعش يتحفظ في الحالة');
}, { area: AREA });

test('الكاش: قايمة المسارات في السكربت هي هي اللي في الوركفلو', async () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'state-cache.sh'), 'utf8');
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'bot.yml'), 'utf8');
  assert.ok(script.includes('STATE_PATHS=(data profiles wa-auth)'));
  assert.ok(workflow.includes('data\n            profiles\n            wa-auth'), 'الوركفلو لازم يستخدم نفس الترتيب');
}, { area: AREA });

test('الكاش: أمر غير معروف بيرجع خطأ واضح', async () => {
  const dir = stateDir();
  const r = runCache(dir, ['blabla'], { STATE_CACHE_KEY: 'k1' });
  assert.notStrictEqual(r.status, 0);
  assert.ok(r.stderr.includes('pack | unpack | list'));
}, { area: AREA });

test('الكاش: مفيش حالة سابقة = تحذير وبداية من الأول، مش فشل', async () => {
  const dir = tmpdir('nolx-empty-');
  const r = runCache(dir, ['unpack'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(r.status, 0);
  assert.ok(r.stdout.includes('مفيش حالة محفوظة'));
}, { area: AREA });

test('الكاش: كاش قديم من غير تشفير بيتقرا ويطلع تحذير', async () => {
  const dir = stateDir();
  const r = runCache(dir, ['unpack'], { STATE_CACHE_KEY: 'k1' });
  assert.strictEqual(r.status, 0);
  assert.ok(r.stdout.includes('من غير تشفير'));
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الاستمرارية
test('الذاكرة: الحقائق بتفضل بعد إعادة الفتح', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const { createFacts } = require('../../src/memory/facts');
  const file = path.join(dir, 'f.db');
  const db = database.open(file);
  createFacts(db).remember({ key: 'لون', value: 'أزرق' });
  db.close();
  const db2 = database.open(file);
  assert.strictEqual(createFacts(db2).search('لون').length, 1);
  db2.close();
}, { area: AREA });

test('الذاكرة: نفس المفتاح بيتحدّث مش بيتكرر', async () => {
  const bot = buildBot();
  try {
    bot.facts.remember({ key: 'مدينة', value: 'القاهرة' });
    bot.facts.remember({ key: 'مدينة', value: 'الجيزة' });
    const rows = bot.facts.search('مدينة');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].value, 'الجيزة');
  } finally { bot.close(); }
}, { area: AREA });

test('الاستكمال: نقطة الكلام بتتفضل محفوظة بعد إعادة الفتح', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'كنا بنجهز التقرير', worth: true, bucket: 'urgent' });
    const row = bot.resume.get('111');
    assert.strictEqual(row.line, 'كنا بنجهز التقرير');
    assert.strictEqual(row.bucket, 'urgent');
    assert.strictEqual(Number(row.worth), 1);
  } finally { bot.close(); }
}, { area: AREA });

test('الاستكمال: bucket غلط بيترجع normal مش بيتخزن زي ما هو', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'سطر', bucket: 'مستعجل جدا' });
    assert.strictEqual(bot.resume.get('111').bucket, 'normal');
  } finally { bot.close(); }
}, { area: AREA });

test('الاستكمال: worth=false بيمنع المتابعة', async () => {
  const bot = buildBot();
  try {
    bot.resume.save({ chatId: '111', line: 'خلصنا', worth: false });
    assert.strictEqual(bot.resume.due({ urgentHours: 1, normalHours: 1 }).length, 0);
  } finally { bot.close(); }
}, { area: AREA });

test('الحلقات: الحلقة المستحقة بترجع والقديمة اللي عدّت مدتها بتتقفل', async () => {
  const bot = buildBot();
  try {
    const old = bot.loops.create({ chatId: '111', summary: 'قديمة', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), old.id]);
    bot.loops.create({ chatId: '111', summary: 'مستحقة', dueInMinutes: 1 });
    bot.db.run('UPDATE open_loops SET due_at = ? WHERE summary = ?', [new Date(Date.now() - 1000).toISOString(), 'مستحقة']);
    const due = bot.loops.due(2);
    assert.strictEqual(due.length, 1);
    assert.strictEqual(due[0].summary, 'مستحقة');
    assert.strictEqual(bot.db.get('SELECT status FROM open_loops WHERE id = ?', [old.id]).status, 'closed');
  } finally { bot.close(); }
}, { area: AREA });

test('المهام: الخطوات بتتحفظ بالترتيب وبتفضل بعد إعادة الفتح', async () => {
  const dir = tmpdir();
  const database = require('../../src/memory/database');
  const { createTasks } = require('../../src/memory/tasks');
  const file = path.join(dir, 't.db');
  const db = database.open(file);
  const tasks = createTasks(db);
  const task = tasks.create({ chatId: '111', objective: 'شغل', grantLevel: 1, maxMinutes: 5 });
  tasks.appendStep(task.id, { kind: 'user', summary: 'أول', payload: { role: 'user', content: 'أول' } });
  tasks.appendStep(task.id, { kind: 'tool', summary: 'تاني', payload: { role: 'tool', content: 'تاني' } });
  db.close();
  const db2 = database.open(file);
  const steps = createTasks(db2).steps(task.id);
  assert.deepStrictEqual(steps.map((s) => s.idx), [0, 1]);
  assert.deepStrictEqual(steps.map((s) => s.summary), ['أول', 'تاني']);
  db2.close();
}, { area: AREA });

test('المسارات: محاولة الخروج من مجلد المخرجات بتترفض', async () => {
  const { resolveSafe } = require('../../src/security/sandbox');
  const root = tmpdir();
  assert.strictEqual(resolveSafe(root, 'a/b.txt'), path.join(root, 'a/b.txt'));
  assert.throws(() => resolveSafe(root, '../etc/passwd'), /خارج المجلد/);
  assert.throws(() => resolveSafe(root, '/etc/passwd'), /خارج المجلد/);
}, { area: AREA });
