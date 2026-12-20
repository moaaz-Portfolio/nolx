'use strict';
const now = () => new Date().toISOString();

function createFacts(db) {
  const api = {
    // كتابة واحدة ذرّية: SELECT بعدها INSERT كانت بتسيب فرصة لتكرار المفتاح
    // لو عمليتين كتبوا في نفس اللحظة (البوت وعامل الشغل).
    remember({ key, value, kind = 'fact', source = null, taskId = null }) {
      const ts = now();
      db.run(
        `INSERT INTO memory_records (key, value, kind, source, task_id, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, kind = excluded.kind,
           source = excluded.source, updated_at = excluded.updated_at`,
        [key, value, kind, source, taskId, ts, ts]
      );
      return db.get('SELECT * FROM memory_records WHERE key = ?', [key]);
    },

    list(limit = 50) {
      return db.all('SELECT * FROM memory_records ORDER BY updated_at DESC LIMIT ?', [limit]);
    },

    search(query, limit = 10) {
      const q = `%${String(query)}%`;
      return db.all(
        'SELECT * FROM memory_records WHERE key LIKE ? OR value LIKE ? ORDER BY updated_at DESC LIMIT ?',
        [q, q, limit]
      );
    },

    forget(key) {
      const r = db.run('DELETE FROM memory_records WHERE key = ?', [key]);
      return r.changes;
    },

    // أهم الحقائق تتضاف لبرومبت النظام، عشان الموديل يفتكر من غير ما يسأل
    forPrompt(limit = 25) {
      return db.all('SELECT key, value FROM memory_records ORDER BY updated_at DESC LIMIT ?', [limit]);
    }
  };
  return api;
}

module.exports = { createFacts };
