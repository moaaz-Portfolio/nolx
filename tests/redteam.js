'use strict';
// الفريق الأحمر: كل كسرة هنا ليها تيست بيفشل قبل التصليح.
//
// الفكرة: التيست بيثبت السلوك الصح، مش بيوصف الكود. لو الفيكس اتشال، التيست
// بيرجع أحمر. شغّله لوحده: node tests/redteam.js
//
// الترتيب زي اللي بيوجع صاحبه: فعل من غير موافقة، بعدين دفعة/إرسال مرتين،
// بعدين شغل بيضيع، بعدين كدب، بعدين تسريب.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const OWNER = '111';

// نفس بيئة الاختبارات: مفيش شبكة، مفيش متصفح، ومفيش تشغيل بوت.
Object.assign(process.env, {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
  OWNER_TELEGRAM_ID: OWNER,
  MODEL_API_KEY: 'test-key',
  MODEL_NAME: 'fake-model',
  MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
  LOG_LEVEL: 'error',
  NOTIFY_PROGRESS: '0',
  NUDGE_ENABLED: '0',
  DEFAULT_GRANT: '2',
  DB_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-db-')), 'agent.db')
});

const config = require('../src/config').load();
const database = require('../src/memory/database');
const { createTasks } = require('../src/memory/tasks');
const { createRecovery } = require('../src/memory/recovery');
const { createJobs } = require('../src/memory/jobs');
const { createApprovals } = require('../src/bot/approvals');
const { createAgent } = require('../src/ai/agent');
const { effectiveRisk } = require('../src/security/permissions');
const secrets = require('../src/security/secrets');

const quiet = { error() {}, warn() {}, info() {}, debug() {}, close() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
// كل تيست بيرجّع الوعد بتاعه، والخلاصة بتتطبع لما كلهم يخلصوا. قبل كده كانت
// الخلاصة على مؤقت ٥٠ مللي، فكانت بتطبع وتقفل العملية والتيست لسه شغال: R4
// (اللي بيشغّل أمر حقيقي) كان بيختفي من العدّ في نص التشغيلات، والسويت تفضل
// خضرا وهو ما اشتغلش. اتشافت ٣ مرات في ٦ تشغيلات قبل التصليح.
const pending = [];
function test(name, fn) {
  const p = (async () => {
    const started = Date.now();
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS  ${name} (${Date.now() - started}ms)`);
    } catch (err) {
      results.push({ name, ok: false, note: err.message });
      console.log(`FAIL  ${name} — ${err.message}`);
    }
  })();
  pending.push(p);
  return p;
}

function tmpStore(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = database.open(path.join(dir, 'agent.db'));
  const tasks = createTasks(db);
  const recovery = createRecovery({ db, tasks });
  return { db, tasks, recovery, dir };
}

// ---------------------------------------------------------------- أدوات مساعدة

// بوابة موافقة حقيقية بقناة وهمية: بنمسك النص اللي بيوصل لصاحبه.
function approvalHarness(store) {
  const sent = [];
  const tg = {
    supportsButtons: () => true,
    sendMessage: async (chatId, text) => { sent.push(String(text)); return { message_id: sent.length }; }
  };
  const human = {
    waitFor: async () => ({ ok: false, reason: 'timeout' }),
    resolve() {}, has: () => false, keysWithPrefix: () => []
  };
  const approvals = createApprovals({ db: store.db, config, tg, human, logger: quiet });
  return { approvals, sent };
}

function agentFor(store, registryTools, overrides = {}) {
  const map = new Map(registryTools.map((t) => [t.name, t]));
  const registry = { tools: map, get: (n) => map.get(n), schemas: () => [], list: () => [] };
  return createAgent({
    config, logger: quiet, db: store.db, tasks: store.tasks, facts: { forPrompt: () => '' },
    recovery: store.recovery, provider: null, registry,
    approvals: { gate: async () => ({ allowed: true, reason: 'within_grant' }), audit() {} },
    tg: null, cost: null, loops: null, resume: null, asks: null, jobs: null, jobsRunner: null,
    ...overrides
  });
}

function callTool(agent, tool, args, task) {
  return agent.executeTool({
    tool, args, task, chatId: OWNER, callId: 'call-1',
    counters: { calls: new Map(), toolCalls: 1, toolOk: 0 }, stepIndex: 1
  });
}

// ================================================================ ١. تسريب
// موافقة على كتابة كلمة سر في خانة: الطلب اللي بيروح لصاحبه مينفعش يشيل
// القيمة. الطلب بيتبعت على تليجرام وبيفضل في سجل الشات.
test('R1. طلب الموافقة مبيشلش كلمة السر اللي هتتكتب', async () => {
  const store = tmpStore('rt-r1-');
  const { approvals, sent } = approvalHarness(store);
  const tool = { name: 'browser_type', risk: 2, description: 'كتابة في خانة', parameters: { type: 'object' } };
  await approvals.request({
    task: { id: 1, grant_level: 1 }, tool,
    args: { value: 'P@ssw0rd-2019!', placeholder: 'كلمة السر', selector: '#pass' },
    chatId: OWNER, risk: 2
  });
  store.db.close();
  const all = sent.join('\n');
  assert.ok(all.length > 0, 'مفيش طلب موافقة اتبعت');
  assert.ok(!all.includes('P@ssw0rd-2019!'), 'كلمة السر بانت في طلب الموافقة: ' + all.slice(0, 400));
});

test('R2. طلب الموافقة مبيشلش توكن جوه الأمر', async () => {
  const store = tmpStore('rt-r2-');
  const { approvals, sent } = approvalHarness(store);
  const tool = { name: 'run_command', risk: 3, description: 'تنفيذ أمر', parameters: { type: 'object' } };
  const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  await approvals.request({
    task: { id: 1, grant_level: 0 }, tool,
    args: { command: `curl -H "Authorization: Bearer ${token}" https://api.github.com/user` },
    chatId: OWNER, risk: 3
  });
  store.db.close();
  const all = sent.join('\n');
  assert.ok(all.length > 0, 'مفيش طلب موافقة اتبعت');
  assert.ok(!all.includes(token), 'التوكن بانت في طلب الموافقة: ' + all.slice(0, 400));
});

// ================================================================ ٢. كدب
// أداة بترجع فشل كنص (مش exception) بتتسجل نجاح، وبتتحسب «آخر أداة نجحت»
// في نقطة الاستكمال. ده بالظبط «فعل فاشل اتسجل ناجح».
test('R3. أداة رجّعت فشل متتسجلش نجاح', async () => {
  const store = tmpStore('rt-r3-');
  const tool = {
    name: 'send_money', risk: 2, description: 'تحويل فلوس',
    parameters: { type: 'object', properties: { amount: { type: 'integer' } }, required: ['amount'] },
    handler: async () => ({ ok: false, text: 'التحويل فشل: البنك رفض العملية.' })
  };
  const agent = agentFor(store, [tool]);
  const task = store.tasks.create({ chatId: OWNER, objective: 'حوّل ١٠٠ جنيه', grantLevel: 3, maxMinutes: 1 });
  const out = await callTool(agent, tool, { amount: 100 }, task);
  const row = store.db.get('SELECT ok, error FROM tool_calls WHERE task_id = ? ORDER BY id DESC LIMIT 1', [task.id]);
  const after = store.tasks.get(task.id);
  store.db.close();
  assert.strictEqual(out.ok, false, 'الاستدعاء لازم يرجع فشل');
  assert.strictEqual(Number(row.ok), 0, 'الفشل اتسجل نجاح في tool_calls (ok=' + row.ok + ')');
  assert.ok(!String(after.last_success || '').includes('send_money'),
    'آخر نجاح بيقول send_money: ' + after.last_success);
});

test('R4. أمر رجع بكود خطأ متسجلش نجاح', async () => {
  const store = tmpStore('rt-r4-');
  const shell = require('../src/tools/shell');
  const cfg = JSON.parse(JSON.stringify(config));
  cfg.shell.enabled = true;
  cfg.shell.allowlist = ['ls'];
  cfg.shell.readOnly = ['ls'];
  cfg.storage.sandbox = store.dir;
  const tool = shell;
  const agent = agentFor(store, [tool], {});
  const task = store.tasks.create({ chatId: OWNER, objective: 'شوف الملفات', grantLevel: 3, maxMinutes: 1 });
  const out = await callTool(agent, tool, { command: 'ls /definitely-not-here-rt' }, task);
  const row = store.db.get('SELECT ok FROM tool_calls WHERE task_id = ? ORDER BY id DESC LIMIT 1', [task.id]);
  store.db.close();
  assert.ok(/exit: [1-9]/.test(out.text || ''), 'الأمر لازم يرجع كود خطأ: ' + String(out.text).slice(0, 120));
  assert.strictEqual(Number(row.ok), 0, 'أمر فاشل اتسجل ناجح (ok=' + row.ok + ')');
});

// ================================================================ ٣. موافقة
// فورم بيدوس زرار «ادفع»: ده فعل لا رجعة فيه، مش «تعبئة فورم» خطر ٢.
test('R5. فورم بيدوس زرار دفع = خطر ٣ مش ٢', async () => {
  const browserTools = require('../src/tools/browser');
  const fill = browserTools.find((t) => t.name === 'browser_fill_form');
  assert.ok(fill, 'أداة الفورم مش موجودة');
  const args = { fields: [{ index: 0, value: '4111' }], submit_text: 'ادفع الآن' };
  assert.strictEqual(effectiveRisk(fill, args, config), 3, 'دوس زرار دفع لازم يبقى خطر 3');
  const plain = { fields: [{ index: 0, value: 'القاهرة' }], submit_text: 'ابحث' };
  assert.ok(effectiveRisk(fill, plain, config) <= 2, 'فورم بحث عادي ميتحولش لخطر 3');
});

// ================================================================ ٤. مرتين
test('R6. رسايل الشغل مبتتبعتش مرتين لو الإرسال اتنادى مرتين', async () => {
  const store = tmpStore('rt-r6-');
  const jobs = createJobs({ db: store.db, config, logger: quiet });
  jobs.create({ chatId: OWNER, channel: 'telegram', goal: 'تقرير', steps: ['أ'] });
  jobs.enqueueMessage({ jobId: 1, chatId: OWNER, channel: 'telegram', text: 'النتيجة الأولى' });
  jobs.enqueueMessage({ jobId: 1, chatId: OWNER, channel: 'telegram', text: 'النتيجة التانية' });
  const sent = [];
  const channels = { sendMessage: async (chat, text) => { await sleep(25); sent.push(String(text)); } };
  const { createRunner } = require('../src/jobs/runner');
  const runner = createRunner({ db: store.db, config, logger: quiet, jobs, channels });
  await Promise.all([runner.flushOutbox(), runner.flushOutbox()]);
  store.db.close();
  assert.strictEqual(sent.length, 2, `كل رسالة تتبعت مرة واحدة، اتبعتت ${sent.length}: ${JSON.stringify(sent)}`);
});

test('R7. رد صاحبه على سؤال الشغل مبيخرجش الصف من إيد العامل الحي', async () => {
  const store = tmpStore('rt-r7-');
  const jobs = createJobs({ db: store.db, config, logger: quiet });
  const job = jobs.create({ chatId: OWNER, channel: 'telegram', goal: 'تقرير', steps: ['أ', 'ب'] });
  const token = 'token-a';
  assert.ok(jobs.claim(job.id, token, process.pid), 'الحجز فشل');
  jobs.waitForUser(job.id, 'محتاج الباسورد', token);
  assert.strictEqual(jobs.answer(job.id, 'الباسورد 1234'), undefined, 'answer مش بترجع حاجة');
  const row = jobs.get(job.id);
  const resumed = jobs.resume(job.id, token);
  const owns = jobs.owns(job.id, token);
  store.db.close();
  assert.ok(owns, 'الصف خرج من إيد العامل الحي بعد رد صاحبه');
  assert.strictEqual(resumed, true, 'العامل الحي مش قادر يكمّل (status=' + row.status + ')');
});

test('R8. الشغل المستني رد وعامله عايش ميرجعش الطابور', async () => {
  const store = tmpStore('rt-r8-');
  const jobs = createJobs({ db: store.db, config, logger: quiet });
  const job = jobs.create({ chatId: OWNER, channel: 'telegram', goal: 'تقرير', steps: ['أ', 'ب'] });
  jobs.claim(job.id, 'token-b', process.pid);
  jobs.waitForUser(job.id, 'محتاج الباسورد', 'token-b');
  const out = jobs.recover({ alive: () => true });
  const row = jobs.get(job.id);
  store.db.close();
  assert.strictEqual(row.status, 'waiting_on_user',
    'الشغل رجع الطابور وهو مستني رد وعامله عايش — التشغيل الجاي هيعيد نفس الخطوة: ' + row.status);
});

// ================================================================ ٥. شغل بيضيع
test('R9. مهمة مجدولة ماتت في النص بتتعرف ومبتفضلش معلقة في السكوت', async () => {
  const store = tmpStore('rt-r9-');
  const { createScheduler } = require('../src/services/scheduler');
  const sent = [];
  const tg = { sendMessage: async (c, t) => { sent.push(String(t)); } };
  let ran = 0;
  const agent = { run: async () => { ran++; return { text: 'تم' }; } };
  const scheduler = createScheduler({ db: store.db, config, agent, tasks: store.tasks, tg, logger: quiet });
  const old = new Date(Date.now() - 3 * 3600000).toISOString();
  store.db.run(
    `INSERT INTO scheduled_tasks (chat_id, prompt, run_at, status, created_at, last_run_at)
     VALUES (?,?,?,'running',?,?)`, [OWNER, 'تذكير ضاع', old, old, old]
  );
  scheduler.start(3600000);
  scheduler.stop();
  const row = store.db.get("SELECT status FROM scheduled_tasks WHERE prompt = 'تذكير ضاع'");
  store.db.close();
  assert.ok(row.status !== 'running',
    'مهمة مجدولة عالقة على running من ساعة موت العملية، ومحدش عرف: ' + row.status);
  assert.ok(sent.length >= 1, 'صاحبه لازم يعرف إن المهمة المجدولة مكملتش');
  assert.strictEqual(ran, 0, 'المهمة المعلقة مينفعش تتنفذ تاني لوحدها — ده فعل ممكن يكون حصل');
});

// شغل واقف مستني رد، وصاحبه رد بعد ما الشغل «اتقفل من الوقفة»: الشغل بيتلغي
// وسؤاله بيروح هدر. الرد لازم يقول له إن الشغل اللي كان مستنيه اتقفل.
test('R12. شغل اتقفل وهو مستني رد: صاحبه لازم يعرف قبل ما يبدأ من الأول', async () => {
  const store = tmpStore('rt-r12-');
  const jobs = createJobs({ db: store.db, config, logger: quiet });
  const job = jobs.create({ chatId: OWNER, channel: 'telegram', goal: 'احجز التذكرة', steps: ['افتح الموقع', 'ادفع'] });
  jobs.claim(job.id, 'token-c', process.pid);
  jobs.completeStep(job.id, 0, 'token-c');
  jobs.waitForUser(job.id, 'أي تذكرة تحب؟', 'token-c');
  // ١١ دقيقة سكوت: العامل مات والسؤال لسه مفتوح
  const old = new Date(Date.now() - 11 * 60000).toISOString();
  store.db.run('UPDATE jobs SET last_heartbeat = ?, updated_at = ? WHERE id = ?', [old, old, job.id]);
  const taken = jobs.onOwnerMessage(OWNER, 'التذكرة الصبح');
  const row = jobs.get(job.id);
  // المسار كامل: اللي اتسجل في الطابور لازم يطلع على قناة صاحبه فعلاً، مش
  // يفضل صف في الجدول. نفس اللي بيحصل في البوت بعد ردّه.
  const delivered = [];
  const channels = { sendMessage: async (chat, text) => { delivered.push(String(text)); } };
  const { createRunner } = require('../src/jobs/runner');
  const runner = createRunner({ db: store.db, config, logger: quiet, jobs, channels });
  await runner.flushOutbox();
  store.db.close();
  assert.strictEqual(row.status, 'cancelled', 'الشغل الواقف لازم يتقفل');
  assert.ok(taken === 0 || taken === 1, 'الرسالة بتتعامل كطلب جديد');
  assert.ok(delivered.some((t) => t.includes('احجز التذكرة')),
    'الشغل اتقفل في السكوت ومحدش قال لصاحبه إنه ضاع. اللي وصل: ' + JSON.stringify(delivered));
});

// سباق الموافقة: ضغط «موافق» في نفس لحظة انتهاء الوقت. الصف بيبقى
// approved، واللي بيستنى بيصحى على مهلة، فبيرجع «مردتش» ويكتب expired فوق
// الموافقة — يعني موافقته ضاعت والبوت قال له إنه مردش.
test('R11. موافقة وصلت مع انتهاء الوقت متتكتبش عليها «مردتش»', async () => {
  const store = tmpStore('rt-r11-');
  const sent = [];
  const tg = {
    supportsButtons: () => true,
    sendMessage: async (chatId, text) => { sent.push(String(text)); return { message_id: 1 }; }
  };
  const human = {
    // الموافقة بتحصل من زرار في نفس اللحظة اللي المهلة بتخلص فيها.
    waitFor: async () => {
      store.db.run("UPDATE approvals SET status = 'approved', decided_by = 'owner', decided_at = ? WHERE status = 'pending'",
        [new Date().toISOString()]);
      return { ok: false, reason: 'timeout' };
    },
    resolve() {}, has: () => false, keysWithPrefix: () => []
  };
  const approvals = createApprovals({ db: store.db, config, tg, human, logger: quiet });
  const tool = { name: 'browser_click', risk: 3, description: 'ضغط', parameters: { type: 'object' } };
  const out = await approvals.request({ task: { id: 1, grant_level: 1 }, tool, args: { text: 'ادفع' }, chatId: OWNER, risk: 3 });
  const row = store.db.get('SELECT status FROM approvals ORDER BY id DESC LIMIT 1');
  store.db.close();
  assert.strictEqual(out.allowed, true, 'الموافقة اللي وصلت اترمت واتقال إنه مردش (reason=' + out.reason + ')');
  assert.strictEqual(row.status, 'approved', 'الصف اتكتب عليه expired بعد ما صاحبه وافق: ' + row.status);
});

// ================================================================ نفي نضيف
// البوابة نفسها: مفيش ضغطة تانية على نفس الموافقة، والموافقة بتموت مع مهمتها.
test('R10. الموافقة مبتتحسمش مرتين ومبتنفذش بعد ما مهمتها تتلغي', async () => {
  const store = tmpStore('rt-r10-');
  const { approvals } = approvalHarness(store);
  const task = store.tasks.create({ chatId: OWNER, objective: 'حاجة', grantLevel: 0, maxMinutes: 1 });
  const id = store.db.run(
    `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
     VALUES (?,?,?,?,?, 'pending', '', ?, ?)`,
    [task.id, OWNER, 'run_command', '{}', 3, new Date().toISOString(),
      new Date(Date.now() + 60000).toISOString()]
  ).lastInsertRowid;
  const decided = (r) => r === true || (r && r.ok === true);
  assert.ok(decided(approvals.decide(id, 'yes')), 'الموافقة الأولى لازم تتحسم');
  assert.ok(!decided(approvals.decide(id, 'yes')), 'ضغطة تانية حسمت نفس الموافقة');
  store.tasks.setStatus(task.id, 'cancelled');
  const id2 = store.db.run(
    `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
     VALUES (?,?,?,?,?, 'pending', '', ?, ?)`,
    [task.id, OWNER, 'run_command', '{}', 3, new Date().toISOString(),
      new Date(Date.now() + 60000).toISOString()]
  ).lastInsertRowid;
  assert.ok(!decided(approvals.decide(id2, 'yes')), 'موافقة مهمة ملغية اتنفذت');
  store.db.close();
});

// ---------------------------------------------------------------- الخلاصة
Promise.all(pending).then(() => {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} نجحوا، ${failed.length} فشلوا`);
  if (failed.length) {
    for (const f of failed) console.log(`  ✗ ${f.name}: ${f.note}`);
    process.exit(1);
  }
  process.exit(0);
});
