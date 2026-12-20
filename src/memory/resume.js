'use strict';
// آخر نقطة في الكلام: سطر واحد لكل شات، بيتكتب بعد كل تبادل، وبيتقرا أول التشغيل
// لو الشات ساكت من مدة. سطر واحد بس — الجديد بيمسح اللي قبله.
const now = () => new Date().toISOString();

function createResume({ db }) {
  // worth = 0 يعني الموضوع اتقفل أو انتهى بشكر، فمفيش داعي نفتح الكلام عنه.
  function save({ chatId, line, worth = true }) {
    const text = String(line || '').trim();
    if (!text) return null;
    const at = now();
    db.run(
      `INSERT INTO chat_resume (chat_id, line, worth, updated_at, nudged_at)
       VALUES (?,?,?,?,NULL)
       ON CONFLICT(chat_id) DO UPDATE SET line = excluded.line, worth = excluded.worth,
         updated_at = excluded.updated_at, nudged_at = NULL`,
      [String(chatId), text.slice(0, 300), worth ? 1 : 0, at]
    );
    return { chatId: String(chatId), line: text, worth: Boolean(worth), updatedAt: at };
  }

  function get(chatId) {
    return db.get('SELECT * FROM chat_resume WHERE chat_id = ?', [String(chatId)]) || null;
  }

  function clear(chatId) {
    db.run('DELETE FROM chat_resume WHERE chat_id = ?', [String(chatId)]);
  }

  // مستحق: السطر مفيد (worth=1)، عدّى عليه silenceHours، ولسه ما اتبعتش عنه رسالة
  // من ساعتها (أي سطر جديد بيصفّر nudged_at).
  function due(silenceHours = 6) {
    const cutoff = new Date(Date.now() - Math.max(1, Number(silenceHours) || 6) * 3600000).toISOString();
    return db.all(
      `SELECT * FROM chat_resume
       WHERE worth = 1 AND updated_at <= ?
         AND (nudged_at IS NULL OR nudged_at < updated_at)
       ORDER BY updated_at ASC LIMIT 5`,
      [cutoff]
    );
  }

  function markNudged(chatId) {
    db.run('UPDATE chat_resume SET nudged_at = ? WHERE chat_id = ?', [now(), String(chatId)]);
  }

  return { save, get, clear, due, markNudged };
}

module.exports = { createResume };
