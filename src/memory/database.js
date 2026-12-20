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

-- الذاكرة الدائمة: اللي المفروض يتفتكر بعد أسبوع وبعد إعادة التشغيل.
-- مش سجل محادثة تاني: كل سطر نوعه معروف (قرار، تفضيل، مرفوض، فشل،
-- معلّق)، وليه مصدر، وليه حالة — فاللي اتغيّر رأيه فيه بيتحفظ كتاريخ
-- بدل ما يتخانق مع الجديد في البرومبت.
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'owner',
  kind TEXT NOT NULL DEFAULT 'fact',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source TEXT,
  source_ref TEXT,
  channel TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  superseded_by INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_live ON memories(status, scope, updated_at);
CREATE INDEX IF NOT EXISTS idx_memories_subject ON memories(subject, kind);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);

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

CREATE TABLE IF NOT EXISTS open_loops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  task_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'unfinished',
  summary TEXT NOT NULL,
  ask TEXT,
  due_at TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  nudges INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  declined INTEGER NOT NULL DEFAULT 0,
  last_nudge_at TEXT,
  closed_reason TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_open_loops_due ON open_loops (status, due_at);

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
  // الأسئلة المعلّقة: كام مرة اتسأل، وهل اترفض
  addColumn('open_loops', 'attempts INTEGER NOT NULL DEFAULT 0');
  addColumn('open_loops', 'declined INTEGER NOT NULL DEFAULT 0');
  // الشغل الطويل: القناة اللي الشغل جاي منها
  addColumn('jobs', "channel TEXT NOT NULL DEFAULT 'telegram'");
  // الترتيب مهم: التنضيف الأول، وبعدين النقل. لو النقل اشتغل قبل التنضيف،
  // كل سطر مكرر في الجدول القديم بيتحول لحقيقة شغالة في الذاكرة الجديدة —
  // تلات قيم مختلفة لنفس السؤال، وكلها active، ومفيش حاجة بتحل محل حاجة.
  ensureFactsUnique(db);
  migrateFactsIntoMemories(db);
}

// الجدول القديم كان بيدوّر على المفتاح وبعدها بيضيف — عمليتين في نفس الوقت
// (البوت وعامل شغل) كانوا بيعملوا سطرين لنفس المفتاح، وبعدها /memory بتوري
// القيمة مرتين وforget بتمسح واحدة. الفهرسة الفريدة بتقفل الباب ده.
function ensureFactsUnique(db) {
  try {
    db.exec('DELETE FROM memory_records WHERE id NOT IN (SELECT MAX(id) FROM memory_records GROUP BY key)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_records_key ON memory_records(key)');
  } catch (_) { /* قاعدة قديمة فيها تكرار غريب: بنسيبها زي ما هي */ }
}

// الحقائق القديمة (memory_records) كانت جدول key/value بيتحط آخره ٢٥ في
// البرومبت. الجدول ده لسه موجود ولسه بيتكتب فيه، فبننقل اللي فيه مرة واحدة
// للذاكرة الجديدة — من غير ما نمسح الأصل، عشان أي حاجة بتقراه تفضل شغالة.
function migrateFactsIntoMemories(db) {
  try {
    const flag = db.get("SELECT v FROM sessions WHERE k = 'memory:migrated_facts'");
    if (flag) return;
    // سطر واحد بس لكل مفتاح: الأحدث. أي نسخة أقدم اتمسحت في ensureFactsUnique،
    // ولو القاعدة جاية من مكان تاني وفيها تكرار، الشرط ده بيمنع النقل المكرر.
    const rows = db.all(
      `SELECT key, value, kind, source, created_at FROM memory_records
       WHERE id IN (SELECT MAX(id) FROM memory_records GROUP BY key)
       ORDER BY id ASC LIMIT 500`
    );
    for (const row of rows) {
      const subject = String(row.key || '').trim().slice(0, 80);
      const body = String(row.value || '').trim().slice(0, 1200);
      if (!subject || !body) continue;
      const exists = db.get(
        "SELECT id FROM memories WHERE subject = ? AND body = ? AND status = 'active' LIMIT 1",
        [subject, body]
      );
      if (exists) continue;
      const ts = row.created_at || new Date().toISOString();
      db.run(
        `INSERT INTO memories (scope, kind, subject, body, tags, source, source_ref, pinned, status, created_at, updated_at)
         VALUES ('owner', ?, ?, ?, '', ?, NULL, 0, 'active', ?, ?)`,
        [row.kind === 'preference' ? 'preference' : 'fact', subject, body, row.source || 'legacy', ts, ts]
      );
    }
    db.run("INSERT INTO sessions (k, v) VALUES ('memory:migrated_facts', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      [String(rows.length)]);
  } catch (_) {
    // الهجرة مش شرط لقيام البوت: لو فشلت، الذاكرة الجديدة بتبدأ فاضية
    // والحقائق القديمة لسه في مكانها.
  }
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
  // اللي اتخزن قبل ما حاجز الأسرار يتعمل بيتنضف مرة واحدة هنا: رسالة فيها
  // توكن كانت بتفضل تتبعت للموديل كل دور. التقرير أرقام بس.
  try { db.secretScrub = require('../security/secrets').scrubStoredSecrets(db); } catch (_) { db.secretScrub = null; }
  return db;
}

module.exports = { open, openDatabase, initSchema, migrate, quickCheck, quarantine, isCorruptionError, initSchemaWithRetry, SCHEMA };
