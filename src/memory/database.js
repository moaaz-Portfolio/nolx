'use strict';
// SQLite: node-sqlite3-wasm (مفيش أي بناء native، بيشتغل على ويندوز من غير مترجم).
// لو الحزمة مش موجودة، بيجرّب node:sqlite المدمج في Node 22+.
const fs = require('fs');
const path = require('path');

function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const { Database } = require('node-sqlite3-wasm');
    const db = new Database(file);
    return {
      driver: 'node-sqlite3-wasm',
      file,
      exec: (sql) => db.exec(sql),
      run: (sql, params = []) => {
        const r = db.run(sql, params);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      },
      all: (sql, params = []) => db.all(sql, params),
      get: (sql, params = []) => db.get(sql, params) || null,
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
    return {
      driver: 'node:sqlite',
      file,
      exec: (sql) => db.exec(sql),
      run: (sql, params = []) => {
        const st = db.prepare(sql);
        const r = st.run(...params);
        return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
      },
      all: (sql, params = []) => db.prepare(sql).all(...params),
      get: (sql, params = []) => db.prepare(sql).get(...params) || null,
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
}

function open(file) {
  return initSchema(openDatabase(file));
}

module.exports = { open, openDatabase, initSchema, migrate, SCHEMA };
