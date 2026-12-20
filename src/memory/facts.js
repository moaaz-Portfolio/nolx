'use strict';
const now = () => new Date().toISOString();

function createFacts(db) {
  const api = {
    remember({ key, value, kind = 'fact', source = null, taskId = null }) {
      const existing = db.get('SELECT * FROM memory_records WHERE key = ?', [key]);
      if (existing) {
        db.run('UPDATE memory_records SET value = ?, kind = ?, source = ?, updated_at = ? WHERE id = ?',
          [value, kind, source, now(), existing.id]);
        return db.get('SELECT * FROM memory_records WHERE id = ?', [existing.id]);
      }
      const r = db.run(
        'INSERT INTO memory_records (key, value, kind, source, task_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
        [key, value, kind, source, taskId, now(), now()]
      );
      return db.get('SELECT * FROM memory_records WHERE id = ?', [r.lastInsertRowid]);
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
