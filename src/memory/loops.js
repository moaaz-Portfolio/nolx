'use strict';
// الحلقات المفتوحة: حاجة وعد صاحبك بيها، أو شغل لسه مخلصش، أو سؤال سألهوله
// ومستني رد. البوت بيرجع يتابعها لوحده — مرة واحدة في التشغيل، وبحد أقصى
// مرتين للحلقة الواحدة، وبعد كده بيسيبها. متابعة كذّابة أسوأ من السكوت.
const now = () => new Date().toISOString();
const MIN = 60000;

function createLoops({ db, config }) {
  const cfg = (config && config.nudge) || {};
  const maxNudges = Number(cfg.maxNudges) || 2;
  const ttlDays = Number(cfg.ttlDays) || 7;

  function create({ chatId, kind = 'unfinished', summary, ask = '', dueInMinutes = 120, taskId = null }) {
    const text = String(summary || '').trim();
    if (!text) return null;
    const dueAt = new Date(Date.now() + Math.max(1, Number(dueInMinutes) || 120) * MIN).toISOString();
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * MIN).toISOString();
    const r = db.run(
      `INSERT INTO open_loops (chat_id, task_id, kind, summary, ask, due_at, expires_at, status, nudges, created_at)
       VALUES (?,?,?,?,?,?,?,'open',0,?)`,
      [String(chatId), taskId, String(kind), text.slice(0, 400), String(ask || '').slice(0, 400), dueAt, expiresAt, now()]
    );
    return { id: r.lastInsertRowid, dueAt };
  }

  // الحلقات اللي وقتها جه ولسه مفتوحة. القديمة اللي عدّت مدة الصلاحية بتتقفل لوحدها.
  function due(max = maxNudges) {
    const t = now();
    db.run(`UPDATE open_loops SET status = 'closed', closed_reason = 'expired', closed_at = ?
            WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?`, [t, t]);
    return db.all(
      `SELECT * FROM open_loops
       WHERE status = 'open' AND due_at <= ? AND nudges < ?
       ORDER BY due_at ASC, id ASC LIMIT 20`,
      [t, max]
    );
  }

  function markNudged(id) {
    db.run('UPDATE open_loops SET nudges = nudges + 1, last_nudge_at = ? WHERE id = ?', [now(), id]);
  }

  function close(id, reason = 'closed') {
    db.run(`UPDATE open_loops SET status = 'closed', closed_reason = ?, closed_at = ?
            WHERE id = ? AND status = 'open'`, [String(reason).slice(0, 80), now(), id]);
  }

  // صاحبك رد أو كتب أي حاجة = الأسئلة اللي كانت مستنية رد بقت خلصت.
  function closeQuestions(chatId, reason = 'answered') {
    db.run(`UPDATE open_loops SET status = 'closed', closed_reason = ?, closed_at = ?
            WHERE status = 'open' AND kind = 'question' AND chat_id = ?`, [reason, now(), String(chatId)]);
  }

  function open(chatId = null) {
    if (chatId) {
      return db.all(`SELECT * FROM open_loops WHERE status = 'open' AND chat_id = ? ORDER BY due_at ASC`, [String(chatId)]);
    }
    return db.all(`SELECT * FROM open_loops WHERE status = 'open' ORDER BY due_at ASC`);
  }

  return { create, due, markNudged, close, closeQuestions, open, maxNudges };
}

module.exports = { createLoops };
