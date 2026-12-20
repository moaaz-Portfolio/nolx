'use strict';
// الأسئلة اللي مستنية رد: مين سأل إيه، واتسأل كام مرة، وهل صاحبك رفض.
// الحالة على جدول open_loops نفسه (kind='question') — مفيش جدول جديد.
const MAX_ASKS = 2;

function createAsks({ db }) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);

  function get(chatId) {
    return db.get(
      "SELECT * FROM open_loops WHERE chat_id = ? AND kind = 'question' AND status = 'open' ORDER BY id DESC LIMIT 1",
      [String(chatId)]
    ) || null;
  }

  function start(chatId, question) {
    const row = get(chatId);
    if (row) {
      db.run('UPDATE open_loops SET summary = ? WHERE id = ?', [norm(question), row.id]);
      return get(chatId);
    }
    db.run(
      `INSERT INTO open_loops (chat_id, kind, summary, ask, due_at, expires_at, status, nudges, attempts, declined, created_at)
       VALUES (?, 'question', ?, '', ?, ?, 'open', 0, 0, 0, ?)`,
      [String(chatId), norm(question), new Date(Date.now() + 6 * 3600000).toISOString(),
        new Date(Date.now() + 7 * 24 * 3600000).toISOString(), new Date().toISOString()]
    );
    return get(chatId);
  }

  // عدّينا سؤال: كم مرة سألنا عن السؤال ده في الشات ده
  function bump(chatId, question) {
    const row = start(chatId, question);
    db.run('UPDATE open_loops SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    const after = get(chatId);
    return after ? Number(after.attempts) : 1;
  }

  function attempts(chatId) {
    const row = get(chatId);
    return row ? Number(row.attempts || 0) : 0;
  }

  // اترفض قبل كده؟ بنقارن نص السؤال: نفس السؤال أو قريب منه جداً = ممنوع يتكرر.
  function declined(chatId, question = '') {
    const row = db.get(
      "SELECT * FROM open_loops WHERE chat_id = ? AND kind = 'question' AND declined = 1 ORDER BY id DESC LIMIT 1",
      [String(chatId)]
    );
    if (!row) return false;
    const a = norm(row.summary);
    const b = norm(question);
    if (!b) return true;
    if (a === b) return true;
    const words = (t) => new Set(String(t).split(/\s+/).filter((w) => w.length > 2));
    const A = words(a); const B = words(b);
    if (!A.size || !B.size) return a === b;
    let inter = 0;
    for (const w of B) if (A.has(w)) inter++;
    return inter / Math.max(A.size, B.size) >= 0.5;
  }

  function decline(chatId, question) {
    const row = start(chatId, question);
    db.run("UPDATE open_loops SET declined = 1, status = 'closed', closed_reason = 'declined', closed_at = ? WHERE id = ?",
      [new Date().toISOString(), row.id]);
  }

  // اترد عليه = مفيش سؤال معلّق تاني
  function clear(chatId) {
    db.run(`UPDATE open_loops SET status = 'closed', closed_reason = 'answered', closed_at = ?
            WHERE chat_id = ? AND kind = 'question' AND status = 'open'`,
      [new Date().toISOString(), String(chatId)]);
  }

  return { get, start, bump, attempts, declined, decline, clear, MAX_ASKS };
}

module.exports = { createAsks };
