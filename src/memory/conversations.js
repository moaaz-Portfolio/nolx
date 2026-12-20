'use strict';
const now = () => new Date().toISOString();
const { tokens, idfOf, overlap } = require('./text');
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
        // COALESCE(channel, ?) كان بيقارن العمود بنفسه، فالرسالة الجديدة من قناة
      // تانية مكانت بتتسجل أبداً. الصح: القيمة الجديدة، والقديمة fallback.
      db.run('UPDATE users SET last_seen_at = ?, username = COALESCE(?, username), first_name = COALESCE(?, first_name), channel = COALESCE(?, channel) WHERE id = ?',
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

    // بحث في الكلام القديم اللي مش في السياق الحالي.
    //
    // ليه؟ السياق بيحمل آخر ٢٠ رسالة بس. لو صاحبك قال "اللي قلتلك عليه"
    // وسابه ساعتين، الرسالة دي بره السياق — والموديل مش هيقول إنه مش فاكر،
    // هيخمّن. البحث ده بيرجّع الرسالة نفسها بنصها ووقتها، أو ولا حاجة.
    //
    // بيرجع { found, items } — وitems فيها الرسالة والقناة والوقت، عشان
    // الرد يقدر يقول "إنت قلت كذا الساعة كذا" بدل ما يقول "فاكر إنك...".
    search(query, { chatId = null, limit = 6, days = 30, includeOtherChats = true, excludeIds = [] } = {}) {
      const qTokens = tokens(query);
      if (!qTokens.length) return { found: false, items: [], scanned: 0 };
      const since = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000).toISOString();
      // سقف صريح: بنبحث في نافذة محدودة، مش في تاريخ الشات كله
      const rows = db.all(
        `SELECT m.id, m.chat_id, m.role, m.content, m.created_at, u.channel AS channel
         FROM messages m LEFT JOIN users u ON u.telegram_id = m.chat_id
         WHERE m.created_at >= ? AND m.content IS NOT NULL AND m.content != ''
         ORDER BY m.id DESC LIMIT 800`,
        [since]
      );
      if (!rows.length) return { found: false, items: [], scanned: 0 };
      const docs = rows.map((r) => tokens(r.content));
      const { idf } = idfOf(docs);
      const chat = chatId == null ? null : String(chatId);
      const skip = new Set((excludeIds || []).map(Number));
      const scored = [];
      rows.forEach((row, i) => {
        if (skip.has(Number(row.id))) return;
        if (chat && !includeOtherChats && String(row.chat_id) !== chat) return;
        let score = overlap(qTokens, docs[i], { idf, fallback: 0 });
        if (!score) return;
        // كلام الشات اللي إحنا فيه أولى من كلام شات تاني
        if (chat && String(row.chat_id) === chat) score += 0.12;
        scored.push({
          id: row.id,
          chatId: String(row.chat_id),
          role: row.role,
          content: String(row.content).slice(0, 600),
          at: row.created_at,
          channel: row.channel || null,
          sameChat: Boolean(chat && String(row.chat_id) === chat),
          score: Number(score.toFixed(4))
        });
      });
      scored.sort((a, b) => b.score - a.score || b.id - a.id);
      const items = scored.slice(0, Math.max(1, limit));
      return { found: items.length > 0, items, scanned: rows.length };
    },

    // تقليم السجل: الرسايل القديمة بتتشال بعد ما تدخل في نافذة البحث.
    // من غير ده الجدول بيكبر كل تشغيل، والحالة المتشفّرة بتكبر معاه لحد
    // ما الكاش يرفضها.
    prune({ keepPerChat = 500, days = 60 } = {}) {
      const cut = new Date(Date.now() - Math.max(1, Number(days) || 60) * 86400000).toISOString();
      const old = db.run('DELETE FROM messages WHERE created_at < ?', [cut]);
      let extra = 0;
      const chats = db.all('SELECT chat_id, COUNT(*) AS n FROM messages GROUP BY chat_id');
      for (const c of chats) {
        if (Number(c.n) <= keepPerChat) continue;
        const keepFrom = db.get(
          'SELECT id FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?',
          [String(c.chat_id), keepPerChat]
        );
        if (!keepFrom) continue;
        const r = db.run('DELETE FROM messages WHERE chat_id = ? AND id < ?', [String(c.chat_id), keepFrom.id]);
        extra += Number(r.changes || 0);
      }
      return { deleted: Number(old.changes || 0) + extra };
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
