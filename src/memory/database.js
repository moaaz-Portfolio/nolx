'use strict';
// SQLite: node-sqlite3-wasm (مفيش أي بناء native، بيشتغل على ويندوز من غير مترجم).
// لو الحزمة مش موجودة، بيجرّب node:sqlite المدمج في Node 22+.
const fs = require('fs');
const path = require('path');

// عمليتين ممكن يفتحوا نفس الملف في نفس الوقت (البوت والعامل اللي بيشتغل في
// الخلفية). SQLite بيقفل الملف لحظة الكتابة، فبنستنى بدل ما نرمي استثناء.
const LOCK_WAITS = [20, 50, 100, 200, 400, 800, 1500];

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const t = Date.now();
    while (Date.now() - t < ms) { /* سكوت */ }
  }
}

function isLocked(err) {
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(String((err && err.message) || err));
}

function withLockRetry(fn) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (!isLocked(err) || i >= LOCK_WAITS.length) throw err;
      sleepSync(LOCK_WAITS[i]);
    }
  }
}

// مهلة الانتظار جوه SQLite نفسه قبل ما يرمي "database is locked"
function setBusyTimeout(db) {
  const ms = Number(process.env.SQLITE_BUSY_TIMEOUT_MS || 5000);
  try { db.exec(`PRAGMA busy_timeout=${Math.max(100, ms)}`); } catch (_) {}
}

function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const { Database } = require('node-sqlite3-wasm');
    const db = new Database(file);
    setBusyTimeout(db);
    return {
      driver: 'node-sqlite3-wasm',
      file,
      exec: (sql) => withLockRetry(() => db.exec(sql)),
      run: (sql, params = []) => withLockRetry(() => {
        const r = db.run(sql, params);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      }),
      all: (sql, params = []) => withLockRetry(() => db.all(sql, params)),
      get: (sql, params = []) => withLockRetry(() => db.get(sql, params) || null),
      close: () => db.close()
    };
  } catch (err) {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch (e2) {
      throw new Error('مفيش SQLite. شغّل: npm install   (أو استخدم Node 22.5+ المدمج). التفاصيل: ' + err.message);
    }
    const db = new DatabaseSync(file);
    setBusyTimeout(db);
    return {
      driver: 'node:sqlite',
      file,
      exec: (sql) => withLockRetry(() => db.exec(sql)),
      run: (sql, params = []) => withLockRetry(() => {
        const st = db.prepare(sql);
        const r = st.run(...params);
        return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
      }),
      all: (sql, params = []) => withLockRetry(() => db.prepare(sql).all(...params)),
      get: (sql, params = []) => withLockRetry(() => db.prepare(sql).get(...params) || null),
      close: () => db.close()
    };
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL UNIQUE,
  username TEXT,
  first_name TEXT,
  channel TEXT DEFAULT 'telegram',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  user_id INTEGER,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER,
  chat_id TEXT NOT NULL,
  user_id INTEGER,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  plan_json TEXT,
  grant_level INTEGER NOT NULL DEFAULT 1,
  completed_steps TEXT,
  remaining_steps TEXT,
  last_success TEXT,
  last_error TEXT,
  deadline_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS task_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  step_id INTEGER,
  tool_name TEXT NOT NULL,
  args_json TEXT,
  risk INTEGER,
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  error_class TEXT,
  ms INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_call_id INTEGER,
  task_id INTEGER,
  content TEXT,
  truncated INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  kind TEXT DEFAULT 'fact',
  source TEXT,
  task_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  chat_id TEXT,
  tool_name TEXT,
  args_json TEXT,
  risk INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  requested_at TEXT NOT NULL,
  expires_at TEXT,
  decided_at TEXT,
  decided_by TEXT
);

CREATE TABLE IF NOT EXISTS error_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  tool_name TEXT,
  method TEXT,
  error TEXT,
  error_class TEXT,
  attempts INTEGER,
  screenshot TEXT,
  options_json TEXT,
  resolved INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  provider TEXT,
  model TEXT,
  kind TEXT NOT NULL DEFAULT 'chat',
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  cached_tokens INTEGER DEFAULT 0,
  requests INTEGER DEFAULT 1,
  cost_usd REAL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'telegram',
  task_id INTEGER,
  goal TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  step_index INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  last_heartbeat TEXT,
  result TEXT,
  last_error TEXT,
  user_reply TEXT,
  started_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS deploy_checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  commit_sha TEXT NOT NULL,
  summary TEXT,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  answered_at TEXT
);

CREATE TABLE IF NOT EXISTS chat_resume (
  chat_id TEXT PRIMARY KEY,
  line TEXT NOT NULL,
  worth INTEGER NOT NULL DEFAULT 1,
  bucket TEXT NOT NULL DEFAULT 'normal',
  updated_at TEXT NOT NULL,
  nudged_at TEXT
);

-- النتائج المفتوحة: كل طلب أو وعد أو سؤال ليه صف واحد هنا، وهو مصدر الحقيقة
-- الوحيد للحاجات اللي لسه مفتوحة. الجدول ده بديل open_loops، ومش جدول تاني
-- جنبه: نفس الصفوف، بس بمالك ومرساة وإضافات واعتماديات ووقت نظرة جاية.
--
--   owner   مين دوره: user | world | assistant
--   anchor  الرسالة اللي الطلب جاي منها (conversation_id + anchor_message_id)
--   updates سجل ملحق في outcome_updates، مش في دماغ البوت
--   links   الاعتماديات في outcome_links
CREATE TABLE IF NOT EXISTS outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'telegram',
  conversation_id INTEGER,
  anchor_message_id INTEGER,
  task_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'request',
  owner TEXT NOT NULL DEFAULT 'user',
  title TEXT NOT NULL,
  ask TEXT,
  reason TEXT,
  stakes TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  next_look_at TEXT NOT NULL,
  look_interval_min INTEGER NOT NULL DEFAULT 120,
  nudges INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  declined INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0,
  last_nudge_at TEXT,
  asked_at TEXT,
  expires_at TEXT,
  closed_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_outcomes_due ON outcomes (status, next_look_at);
CREATE INDEX IF NOT EXISTS idx_outcomes_chat ON outcomes (chat_id, status);

-- سجل النتيجة: قرار، أو نتيجة، أو ملاحظة، أو حاجز، أو رد من صاحبه. بيضاف
-- ومبيتعدلش، فإعادة التشغيل مابتضيعش اللي اتعرف قبلها.
CREATE TABLE IF NOT EXISTS outcome_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  outcome_id INTEGER NOT NULL,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'assistant',
  task_id INTEGER,
  -- رسالة صاحبه اللي الإضافة دي جاية منها، لو كانت رد في الشات
  message_id INTEGER
);

CREATE INDEX IF NOT EXISTS idx_outcome_updates ON outcome_updates (outcome_id, id);

-- نتيجة مستنية نتيجة تانية. المعلّق بيبان معلّق، ومش بيتكلم عنه البوت
-- كأنه شغال.
CREATE TABLE IF NOT EXISTS outcome_links (
  outcome_id INTEGER NOT NULL,
  depends_on_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (outcome_id, depends_on_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  run_at TEXT NOT NULL,
  repeat_seconds INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  last_run_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_steps_task ON task_steps(task_id, idx);
CREATE INDEX IF NOT EXISTS idx_toolcalls_task ON tool_calls(task_id);
CREATE INDEX IF NOT EXISTS idx_approvals_chat ON approvals(chat_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_chat ON tasks(chat_id, status);
CREATE INDEX IF NOT EXISTS idx_usage_created ON api_usage(created_at);
CREATE INDEX IF NOT EXISTS idx_errors_task ON error_logs(task_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, id);

-- رسايل الشغل مستنية التوصيل. العامل بيكتبها هنا، والبوت هو اللي بيبعتها
-- على القناة اللي الشغل جاي منها (واتساب أو تليجرام).
CREATE TABLE IF NOT EXISTS job_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER,
  chat_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'telegram',
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_job_messages_pending ON job_messages(status, id);
`;

function initSchema(db) {
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// هجرة صغيرة على قاعدة موجودة أصلاً (زي data/nolx.db في الكاش). كل خطوة
// بتتنفذ مرة واحدة، والخطأ المتوقع (العمود موجود) بيتبلع.
function migrate(db) {
  const addColumn = (table, ddl) => {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`); } catch (_) {}
  };
  // القناة اللي اتكلم منها المستخدم: telegram أو whatsapp
  addColumn('users', "channel TEXT DEFAULT 'telegram'");
  // إيقاع المتابعة: مستعجل ولا عادي
  addColumn('chat_resume', "bucket TEXT NOT NULL DEFAULT 'normal'");
  // الشغل الطويل: القناة اللي الشغل جاي منها
  addColumn('jobs', "channel TEXT NOT NULL DEFAULT 'telegram'");
  // outcomes على قاعدة قديمة كانت فيها open_loops: الأعمدة الجديدة بتتضاف
  // واحدة واحدة، والصفوف القديمة بتتنقل لو الجدول القديم لسه موجود.
  addColumn('outcomes', "channel TEXT NOT NULL DEFAULT 'telegram'");
  addColumn('outcomes', 'conversation_id INTEGER');
  addColumn('outcomes', 'anchor_message_id INTEGER');
  addColumn('outcomes', "owner TEXT NOT NULL DEFAULT 'user'");
  addColumn('outcomes', 'reason TEXT');
  addColumn('outcomes', "stakes TEXT NOT NULL DEFAULT 'normal'");
  addColumn('outcomes', 'next_look_at TEXT');
  addColumn('outcomes', 'look_interval_min INTEGER NOT NULL DEFAULT 120');
  addColumn('outcomes', 'attempts INTEGER NOT NULL DEFAULT 0');
  addColumn('outcomes', 'declined INTEGER NOT NULL DEFAULT 0');
  addColumn('outcomes', 'quiet INTEGER NOT NULL DEFAULT 0');
  addColumn('outcomes', 'asked_at TEXT');
  addColumn('outcomes', 'updated_at TEXT');
  addColumn('outcome_updates', 'message_id INTEGER');
  migrateLoops(db);
}

// open_loops بقى اسم قديم لنفس الجدول. الصفوف بتتنقل مرة واحدة، والاسم
// القديم بيفضل view للقراءة بس عشان أي كود قديم أو فرع لسه بيقرا منه.
function migrateLoops(db) {
  let legacy = null;
  try {
    legacy = db.get("SELECT type FROM sqlite_master WHERE name = 'open_loops'");
  } catch (_) {
    return;
  }
  if (legacy && legacy.type === 'table') {
    try {
      db.exec(`INSERT OR IGNORE INTO outcomes
        (id, chat_id, task_id, kind, title, ask, next_look_at, expires_at, status, nudges,
         attempts, declined, last_nudge_at, closed_reason, created_at, closed_at, owner, updated_at)
        SELECT id, chat_id, task_id, kind, summary, ask, due_at, expires_at, status, nudges,
               attempts, declined, last_nudge_at, closed_reason, created_at, closed_at,
               CASE kind WHEN 'question' THEN 'user' WHEN 'unfinished' THEN 'user' ELSE 'assistant' END,
               created_at
        FROM open_loops`);
    } catch (err) {
      console.error('[db] نقل الحلقات القديمة فشل — بيفضل مكانه: ' + err.message);
      return;
    }
    db.exec('DROP TABLE open_loops');
  }
  try {
    db.exec(`CREATE VIEW IF NOT EXISTS open_loops AS SELECT
      id, chat_id, task_id, kind, title AS summary, ask, next_look_at AS due_at, expires_at,
      status, nudges, attempts, declined, last_nudge_at, closed_reason, created_at, closed_at
      FROM outcomes`);
  } catch (_) {}
}

// فحص سريع للقاعدة قبل ما نشتغل عليها. quick_check بيرجع 'ok' لو كل حاجة
// سليمة، وبيرمي استثناء لو الملف مش قاعدة بيانات أصلاً (كاش ناقص أو بايتات
// بايظة). الفحص ده رخيص ومبيكتبش حاجة.
function quickCheck(db) {
  try {
    const row = db.get('PRAGMA quick_check');
    const value = row && Object.values(row)[0];
    return String(value || '').toLowerCase() === 'ok';
  } catch (_) {
    return false;
  }
}

// قاعدة تالفة: بننقلها باسم فيه وقت الحادثة (عشان تتفحص بعدين)، وبنبدأ
// قاعدة جديدة نضيفة. ملفات -wal/-shm بتروح معاها، وإلا SQLite هيفضل يشوف
// بقايا القاعدة القديمة.
function quarantine(file, reason) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const target = `${file}.corrupt-${ts}`;
  for (const suffix of ['', '-wal', '-shm']) {
    const from = file + suffix;
    if (!fs.existsSync(from)) continue;
    try {
      fs.renameSync(from, target + suffix);
    } catch (err) {
      try { fs.unlinkSync(from); } catch (_) {}
      console.error(`[db] مش قادر أنقل ${from} (${err.message}) — اتمسح بدل ما يتساب`);
    }
  }
  console.error(`[db] قاعدة البيانات تالفة (${reason}) — اتنقلت لـ ${target}، وبنبدأ قاعدة جديدة`);
  return target;
}

// تلف حقيقي بس. غياب الدرايفر، مساحة، صلاحيات، أو قفل مؤقت مش تلف — ولو
// عاملناها تلف بننقل قاعدة سليمة ونبدأ فاضية ونحفظ الفاضي مكانها.
const CORRUPT_RE = /(SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|database disk image is malformed|quick_check)/i;

function isCorruptionError(message) {
  return CORRUPT_RE.test(String(message == null ? '' : message));
}

// initSchema تحت الحماية: قفل مؤقت بيتستنى، وأي خطأ تاني بيطلع loud
function initSchemaWithRetry(db, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      return initSchema(db);
    } catch (err) {
      if (!isLocked(err) || i >= tries) throw err;
      sleepSync(LOCK_WAITS[Math.min(i, LOCK_WAITS.length - 1)]);
    }
  }
}

function open(file) {
  let db = null;
  let corruption = null;
  if (fs.existsSync(file)) {
    try {
      db = openDatabase(file);
      if (!quickCheck(db)) {
        // قاعدة مشغولة لحظة الفحص مش تالفة: بنستنى لحظة ونفحص تاني قبل أي حكم
        sleepSync(400);
        if (!quickCheck(db)) throw new Error('SQLITE_CORRUPT: quick_check مش راجع ok');
      }
    } catch (err) {
      try { if (db) db.close(); } catch (_) {}
      db = null;
      const reason = (err && err.message) || String(err);
      // مش تلف = بنفشل بصوت عالي، والملف بيتساب في حاله
      if (!isCorruptionError(reason)) throw err;
      const movedTo = quarantine(file, reason);
      corruption = { file, movedTo, reason };
    }
  }
  if (!db) db = openDatabase(file);
  initSchemaWithRetry(db);
  // البوت بيقرا ده عشان يقول لصاحبه مرة واحدة إن القاعدة اتغيرت
  db.corruption = corruption;
  return db;
}

module.exports = { open, openDatabase, initSchema, migrate, quickCheck, quarantine, isCorruptionError, initSchemaWithRetry, SCHEMA };
