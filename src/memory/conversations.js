'use strict';
const now = () => new Date().toISOString();
const secrets = require('../security/secrets');

function createConversations(db) {
  const api = {
    ensureUser({ telegramId, externalId, username = null, firstName = null, channel = 'telegram' }) {
      // externalId = الهوية في القناة اللي جات منها الرسالة: رقم تليجرام أو
      // JID واتساب. العمود اسمه telegram_id من أول يوم، وبنستخدمه زي ما هو
      // عشان مفيش هجرة بيانات ولا صفوف قديمة تتلخبط.
      const id = String(externalId !== undefined && externalId !== null ? externalId : telegramId);
      const existing = db.get('SELECT * FROM users WHERE telegram_id = ?', [id]);
      if (existing) {
        db.run('UPDATE users SET last_seen_at = ?, username = COALESCE(?, username), first_name = COALESCE(?, first_name), channel = COALESCE(channel, ?) WHERE id = ?',
          [now(), username, firstName, channel, existing.id]);
        return db.get('SELECT * FROM users WHERE id = ?', [existing.id]);
      }
      const r = db.run('INSERT INTO users (telegram_id, username, first_name, created_at, last_seen_at, channel) VALUES (?,?,?,?,?,?)',
        [id, username, firstName, now(), now(), channel]);
      return db.get('SELECT * FROM users WHERE id = ?', [r.lastInsertRowid]);
    },

    openConversation({ chatId, userId = null, title = null }) {
      const existing = db.get(
        `SELECT * FROM conversations WHERE chat_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`,
        [String(chatId)]
      );
      if (existing) return existing;
      const r = db.run('INSERT INTO conversations (chat_id, user_id, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?)',
        [String(chatId), userId, title, 'open', now(), now()]);
      return db.get('SELECT * FROM conversations WHERE id = ?', [r.lastInsertRowid]);
    },

    closeConversations(chatId) {
      db.run(`UPDATE conversations SET status = 'closed', updated_at = ? WHERE chat_id = ? AND status = 'open'`, [now(), String(chatId)]);
    },

    addMessage({ conversationId, chatId, role, content }) {
      // حاجز أخير قبل التخزين: المحتوى ده بيتبعت للموديل في كل دور جاي، فأي سر
      // فيه بيتشال هنا كمان — مش بس في الرسالة الداخلة.
      const safe = secrets.redact(String(content == null ? '' : content)).text;
      const r = db.run('INSERT INTO messages (conversation_id, chat_id, role, content, created_at) VALUES (?,?,?,?,?)',
        [conversationId, String(chatId), role, safe, now()]);
      return r.lastInsertRowid;
    },

    messages(chatId, limit = 30) {
      return db.all('SELECT * FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?', [String(chatId), limit]).reverse();
    },

    clearMessages(chatId) {
      const r = db.run('DELETE FROM messages WHERE chat_id = ?', [String(chatId)]);
      return r.changes;
    },

    getSession(key) {
      const row = db.get('SELECT v FROM sessions WHERE k = ?', [key]);
      return row ? row.v : null;
    },

    setSession(key, value) {
      db.run('INSERT INTO sessions (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [key, String(value)]);
    }
  };
  return api;
}

module.exports = { createConversations };
