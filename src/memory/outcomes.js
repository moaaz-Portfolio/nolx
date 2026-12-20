'use strict';
// النتائج المفتوحة: الطريقة اللي البوت بيمسك بيها الشغل بدل ما ينساه.
//
// القاعدة اللي الملف ده مبني عليها: الطلب مش بينتهي لما الرد يتبعت. بينتهي لما
// يحصل، أو لما صاحبه يسحبه. عشان كده كل طلب ليه صف واحد فيه:
//
//   owner    مين دوره دلوقتي: user (مستني منه)، world (مستني من برّه)،
//            assistant (دورنا إحنا). اللي بيحدد مين يتكلم ومين يتنفذ.
//   anchor   الرسالة اللي الطلب جاي منها، عشان الرد يرجع لنفس الموضوع بعد ساعات.
//   updates  سجل ملحق: قرار، نتيجة، ملاحظة، حاجز، رد. مش في دماغ البوت.
//   links    نتيجة مستنية نتيجة تانية — والمعلّق بيبان معلّق مش واقف.
//   next_look وقت النظرة الجاية، محسوب من دور مين وعواقب الانتظار، مش poll ثابت.
//
// ومفيش حد بيتكلم من غير بوابة الإرسال (src/services/outbound.js).
const now = () => new Date().toISOString();
const MIN = 60000;
const DAY = 24 * 60 * MIN;

const OWNERS = ['user', 'world', 'assistant'];
const STAKES = ['high', 'normal', 'low'];
// owner الافتراضي لكل نوع. السؤال شغله هو اللي بيرد، والوعد شغلنا.
const OWNER_OF_KIND = {
  question: 'user',
  unfinished: 'user',
  request: 'assistant',
  promise: 'assistant',
  idea: 'assistant'
};

const isOwner = (v) => OWNERS.includes(String(v || ''));
const isStakes = (v) => STAKES.includes(String(v || ''));

function createOutcomes({ db, config = {}, logger = null }) {
  const cfg = config.outcomes || {};
  const nudgeCfg = config.nudge || {};
  const maxNudges = Math.max(1, Number(cfg.maxNudges || nudgeCfg.maxNudges) || 2);
  const ttlDays = Math.max(1, Number(cfg.ttlDays || nudgeCfg.ttlDays) || 7);
  const ideaTtlDays = Math.max(1, Number(cfg.ideaTtlDays) || 3);
  const backoffMin = Math.max(5, Number(cfg.backoffMin) || 120);
  const maxUpdates = Math.max(1, Number(cfg.maxUpdates) || 20);
  const keepClosed = Math.max(0, Number(cfg.keepClosedPerChat) || 50);
  const promptLimit = Math.max(1, Number(cfg.promptLimit) || 5);
  const scanLimit = Math.max(1, Number(cfg.scanLimit) || 50);

  const iso = (ms) => new Date(ms).toISOString();
  const later = (minutes) => iso(Date.now() + Math.max(0, Number(minutes) || 0) * MIN);
  const text = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

  function get(id) {
    return db.get('SELECT * FROM outcomes WHERE id = ?', [Number(id)]) || null;
  }

  // ------------------------------------------------------------------ الإضافة
  function create({
    chatId, channel = 'telegram', conversationId = null, anchorMessageId = null,
    taskId = null, kind = 'request', owner = null, title, ask = '', reason = '',
    stakes = 'normal', dueInMinutes = null, nextLookAt = null, intervalMin = null,
    expiresInDays = null
  } = {}) {
    const clean = text(title, 400);
    if (!clean) return null;
    const k = text(kind, 20) || 'request';
    const who = isOwner(owner) ? owner : (OWNER_OF_KIND[k] || 'assistant');
    const howBad = isStakes(stakes) ? stakes : 'normal';
    const gap = Math.max(5, Number(intervalMin) || backoffMin);
    const when = nextLookAt || later(dueInMinutes == null ? gap : dueInMinutes);
    const days = Number(expiresInDays) > 0 ? Number(expiresInDays) : (k === 'idea' ? ideaTtlDays : ttlDays);
    const ts = now();
    const r = db.run(
      `INSERT INTO outcomes (chat_id, channel, conversation_id, anchor_message_id, task_id, kind, owner,
         title, ask, reason, stakes, status, next_look_at, look_interval_min, nudges, attempts, declined,
         quiet, expires_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, 'open', ?,?,0,0,0,0,?,?,?)`,
      [String(chatId), String(channel || 'telegram'), conversationId, anchorMessageId, taskId, k, who,
        clean, text(ask, 400), text(reason, 400), howBad, when, gap, iso(Date.now() + days * DAY), ts, ts]
    );
    const id = Number(r.lastInsertRowid);
    append(id, { kind: 'open', text: reason ? `${clean} — ${text(reason, 200)}` : clean, source: 'assistant', taskId });
    return get(id);
  }

  // --------------------------------------------------------------- الإضافات
  function append(id, { kind = 'note', text: body = '', source = 'assistant', taskId = null, messageId = null } = {}) {
    const clean = text(body, 2000);
    if (!clean) return null;
    const r = db.run(
      'INSERT INTO outcome_updates (outcome_id, ts, kind, text, source, task_id, message_id) VALUES (?,?,?,?,?,?,?)',
      [Number(id), now(), text(kind, 20) || 'note', clean, text(source, 20) || 'assistant', taskId, messageId]
    );
    db.run('UPDATE outcomes SET updated_at = ? WHERE id = ?', [now(), Number(id)]);
    // السجل بيكبر للأبد لو سيبنا كل حاجة. الأحدث هو اللي بيفيد، والقديم بيتشال.
    db.run(
      `DELETE FROM outcome_updates WHERE outcome_id = ? AND id NOT IN
         (SELECT id FROM outcome_updates WHERE outcome_id = ? ORDER BY id DESC LIMIT ?)`,
      [Number(id), Number(id), maxUpdates]
    );
    return { id: Number(r.lastInsertRowid) };
  }

  function updates(id, limit = maxUpdates) {
    return db.all(
      'SELECT * FROM outcome_updates WHERE outcome_id = ? ORDER BY id ASC LIMIT ?',
      [Number(id), Number(limit) || maxUpdates]
    );
  }

  function lastUpdate(id) {
    return db.get('SELECT * FROM outcome_updates WHERE outcome_id = ? ORDER BY id DESC LIMIT 1', [Number(id)]) || null;
  }

  // ------------------------------------------------------------------ الحالة
  function update(id, patch = {}) {
    const allowed = ['owner', 'stakes', 'title', 'ask', 'reason', 'status', 'next_look_at',
      'look_interval_min', 'quiet', 'asked_at', 'expires_at', 'task_id', 'conversation_id', 'anchor_message_id'];
    const fields = [];
    const values = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!allowed.includes(k)) continue;
      fields.push(`${k} = ?`);
      values.push(v);
    }
    if (!fields.length) return get(id);
    fields.push('updated_at = ?');
    values.push(now());
    values.push(Number(id));
    db.run(`UPDATE outcomes SET ${fields.join(', ')} WHERE id = ?`, values);
    return get(id);
  }

  // ----------------------------------------------------------------- الاعتماد
  function link(id, dependsOnId) {
    const a = Number(id);
    const b = Number(dependsOnId);
    if (!a || !b || a === b) return false;
    db.run('INSERT OR IGNORE INTO outcome_links (outcome_id, depends_on_id, created_at) VALUES (?,?,?)', [a, b, now()]);
    append(a, { kind: 'block', text: `مستني #${b} يخلص الأول` });
    return true;
  }

  function blockers(id) {
    return db.all(
      `SELECT o.* FROM outcome_links l JOIN outcomes o ON o.id = l.depends_on_id
       WHERE l.outcome_id = ? AND o.status = 'open' ORDER BY o.id ASC`,
      [Number(id)]
    );
  }

  function blocked(id) {
    return blockers(id).length > 0;
  }

  function dependents(id) {
    return db.all(
      `SELECT o.* FROM outcome_links l JOIN outcomes o ON o.id = l.outcome_id
       WHERE l.depends_on_id = ? AND o.status = 'open' ORDER BY o.id ASC`,
      [Number(id)]
    );
  }

  // ------------------------------------------------------------------ الإقفال
  function close(id, { status = 'done', reason = '', what = '', source = 'assistant' } = {}) {
    const row = get(id);
    if (!row) return null;
    const clean = ['done', 'dropped', 'cancelled'].includes(status) ? status : 'done';
    db.run(
      `UPDATE outcomes SET status = ?, closed_reason = ?, closed_at = ?, updated_at = ?, quiet = 1
       WHERE id = ? AND status = 'open'`,
      [clean, text(reason, 120), now(), now(), Number(id)]
    );
    append(Number(id), { kind: 'status', text: what || `اتقفلت (${clean})${reason ? ': ' + text(reason, 120) : ''}`, source });
    // اللي كان مستني النتيجة دي بقى دوره: وقت النظر بيرجع لدلوقتي.
    for (const dep of dependents(id)) {
      if (blockers(dep.id).length) continue;
      db.run('UPDATE outcomes SET next_look_at = ?, updated_at = ? WHERE id = ?', [now(), now(), dep.id]);
      append(dep.id, { kind: 'unblock', text: `خلص #${Number(id)} — دورها بقى` });
    }
    return get(Number(id));
  }

  // ------------------------------------------------------------------ النغزة
  // متابعة واحدة في المرة، وبعدها وقت أطول. اللي مردش عليه مبيتسألش تالت.
  function nudge(id, { asked = false } = {}) {
    const row = get(id);
    if (!row) return null;
    const n = Number(row.nudges || 0) + 1;
    const base = Math.max(5, Number(row.look_interval_min) || backoffMin);
    const gap = Math.min(base * Math.pow(2, Math.max(0, n - 1)), 24 * 60);
    const exhausted = n >= maxNudges || (row.kind === 'idea' && n >= 1);
    db.run(
      `UPDATE outcomes SET nudges = ?, last_nudge_at = ?, asked_at = ?, next_look_at = ?, quiet = ?,
         updated_at = ? WHERE id = ?`,
      [n, now(), asked ? now() : (row.asked_at || null), later(gap), exhausted ? 1 : 0, now(), Number(id)]
    );
    append(Number(id), { kind: 'nudge', text: `متابعة #${n}`, source: 'assistant' });
    return get(Number(id));
  }

  // صاحبه رد: الرد بيتحفظ في سجل النتيجة، والسؤال المعلّق بيتقفل.
  function answerPending(chatId, { text: body = '', messageId = null } = {}) {
    const row = db.get(
      `SELECT * FROM outcomes WHERE chat_id = ? AND status = 'open' AND asked_at IS NOT NULL
       ORDER BY asked_at DESC, id DESC LIMIT 1`,
      [String(chatId)]
    );
    if (!row) return null;
    // المرساة بتفضل الرسالة الأصلية — دي اللي بتودّي للطلب الأصلي بعد ساعات.
    // رسالة الرد بتتسجل في الإضافة نفسها.
    db.run(
      'UPDATE outcomes SET asked_at = NULL, next_look_at = ?, updated_at = ? WHERE id = ?',
      [later(backoffMin), now(), row.id]
    );
    append(row.id, { kind: 'reply', text: text(body, 1000) || '(رد)', source: 'user', messageId });
    return get(row.id);
  }

  // ------------------------------------------------------------------ الاستحقاق
  // اللي وقته جه. اللي عدّت صلاحيته بيتقفل لوحده، والمعلّق مبيتكلمش عنه.
  function due(max = maxNudges) {
    const t = now();
    db.run(
      `UPDATE outcomes SET status = 'dropped', closed_reason = 'expired', closed_at = ?, quiet = 1, updated_at = ?
       WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?`,
      [t, t, t]
    );
    const rows = db.all(
      `SELECT * FROM outcomes o
       WHERE o.status = 'open' AND o.quiet = 0 AND o.nudges < ?
         AND o.next_look_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM outcome_links l JOIN outcomes d ON d.id = l.depends_on_id
           WHERE l.outcome_id = o.id AND d.status = 'open'
         )
       ORDER BY o.next_look_at ASC, o.id ASC LIMIT ?`,
      [Number(max) || maxNudges, t, scanLimit]
    );
    return rank(rows);
  }

  // لما يبقى فيه أكتر من حاجة مفتوحة: مين يتكلم/يتنفذ الأول.
  // الدرجة من: دور مين (شغلنا أسرع من أي حاجة)، عواقب الانتظار (stakes)،
  // التأخير، وعدد المرات اللي اتكلمنا فيها (اللي اتكرر بيتأخر).
  function score(row) {
    // اللي مستني رد صاحبه بيسبق: هو الحاجز الحقيقي. بعده شغلنا، وأخيراً
    // اللي مستني برّه (اللي مبيتكلمش عنه أصلاً).
    const ownerWeight = { user: 50, assistant: 45, world: 20 }[row.owner] ?? 30;
    const stakeWeight = { high: 30, normal: 10, low: 0 }[row.stakes] ?? 10;
    const overdue = Date.parse(row.next_look_at || '') || Date.now();
    const overdueHours = Math.max(0, Math.min(72, (Date.now() - overdue) / 3600000));
    const nagPenalty = Number(row.nudges || 0) * 5;
    const ideaPenalty = row.kind === 'idea' ? 100 : 0;
    return ownerWeight + stakeWeight + overdueHours - nagPenalty - ideaPenalty;
  }

  function rank(rows) {
    return [...rows].sort((a, b) => (score(b) - score(a)) || (a.id - b.id));
  }

  // أفضل حاجة تتكلم عنها دلوقتي، أو null.
  function pick(chatId = null) {
    const rows = chatId ? due().filter((r) => String(r.chat_id) === String(chatId)) : due();
    // اللي مستني برّه مبنبعتش عنه رسالة؛ بيتشاف لما يتغير حاجة برّه.
    return rows.filter((r) => r.owner !== 'world')[0] || null;
  }

  // ------------------------------------------------------------------ القراءة
  function open(chatId = null) {
    if (chatId) {
      return db.all(
        "SELECT * FROM outcomes WHERE status = 'open' AND chat_id = ? ORDER BY next_look_at ASC, id ASC",
        [String(chatId)]
      );
    }
    return db.all("SELECT * FROM outcomes WHERE status = 'open' ORDER BY next_look_at ASC, id ASC");
  }

  function openWithState(chatId = null) {
    return open(chatId).map((row) => {
      const waiting = blockers(row.id);
      return {
        ...row,
        blocked: waiting.length > 0,
        blockedBy: waiting.map((b) => ({ id: b.id, title: b.title, owner: b.owner })),
        last: (lastUpdate(row.id) || {}).text || ''
      };
    });
  }

  // اللي الموديل بيشوفه في البرومبت: سطرين لكل حاجة، وبعدد محدود.
  function promptRows(chatId, limit = promptLimit) {
    return openWithState(chatId).slice(0, limit);
  }

  // ------------------------------------------------------------------ الأسئلة
  // أسئلة البوت اللي مستنية رد. نفس الجدول، مفيش جدول تاني للأسئلة.
  function findQuestion(chatId) {
    return db.get(
      "SELECT * FROM outcomes WHERE chat_id = ? AND kind = 'question' AND status = 'open' ORDER BY id DESC LIMIT 1",
      [String(chatId)]
    ) || null;
  }

  function startQuestion(chatId, question) {
    const row = findQuestion(chatId);
    if (row) {
      db.run('UPDATE outcomes SET title = ?, updated_at = ? WHERE id = ?', [text(question, 400), now(), row.id]);
      return findQuestion(chatId);
    }
    return create({
      chatId, kind: 'question', owner: 'user', title: question,
      dueInMinutes: 6 * 60, expiresInDays: 7
    });
  }

  function bumpQuestion(chatId, question) {
    const row = startQuestion(chatId, question);
    if (!row) return 1;
    db.run('UPDATE outcomes SET attempts = attempts + 1, updated_at = ? WHERE id = ?', [now(), row.id]);
    const after = findQuestion(chatId);
    return after ? Number(after.attempts) : 1;
  }

  function declined(chatId, question = '') {
    const row = db.get(
      "SELECT * FROM outcomes WHERE chat_id = ? AND kind = 'question' AND declined = 1 ORDER BY id DESC LIMIT 1",
      [String(chatId)]
    );
    if (!row) return false;
    const a = text(row.title, 200);
    const b = text(question, 200);
    if (!b || a === b) return true;
    const words = (t) => new Set(String(t).split(/\s+/).filter((w) => w.length > 2));
    const A = words(a);
    const B = words(b);
    if (!A.size || !B.size) return a === b;
    let inter = 0;
    for (const w of B) if (A.has(w)) inter++;
    return inter / Math.max(A.size, B.size) >= 0.5;
  }

  function declineQuestion(chatId, question) {
    const row = startQuestion(chatId, question);
    if (!row) return null;
    db.run("UPDATE outcomes SET declined = 1, updated_at = ? WHERE id = ?", [now(), row.id]);
    return close(row.id, { status: 'cancelled', reason: 'declined', what: 'السؤال اترفض' });
  }

  function clearQuestions(chatId, reason = 'answered') {
    const rows = db.all(
      "SELECT id FROM outcomes WHERE chat_id = ? AND kind = 'question' AND status = 'open'",
      [String(chatId)]
    );
    for (const row of rows) close(row.id, { status: 'done', reason });
    return rows.length;
  }

  // إقفال كل نتيجة مربوطة بمهمة اتلغت (وقف، رسالة بالغلط).
  function closeForTask(taskId, { status = 'cancelled', reason = '', what = '' } = {}) {
    if (!taskId) return 0;
    const rows = db.all("SELECT id FROM outcomes WHERE task_id = ? AND status = 'open'", [Number(taskId)]);
    for (const row of rows) close(row.id, { status, reason, what, source: 'system' });
    return rows.length;
  }

  // ------------------------------------------------------------------ التنظيف
  // النمو المحدود: سجل محدود لكل نتيجة، والنتائج المقفولة القديمة بتتشال.
  function prune() {
    let removed = 0;
    for (const chat of db.all('SELECT DISTINCT chat_id FROM outcomes')) {
      const rows = db.all(
        `SELECT id FROM outcomes WHERE chat_id = ? AND status <> 'open'
         ORDER BY COALESCE(closed_at, updated_at, created_at) DESC, id DESC`,
        [chat.chat_id]
      );
      for (const row of rows.slice(keepClosed)) {
        db.run('DELETE FROM outcome_updates WHERE outcome_id = ?', [row.id]);
        db.run('DELETE FROM outcome_links WHERE outcome_id = ? OR depends_on_id = ?', [row.id, row.id]);
        db.run('DELETE FROM outcomes WHERE id = ?', [row.id]);
        removed++;
      }
    }
    return removed;
  }

  return {
    create, get, update, append, updates, lastUpdate, close, link, blockers, blocked, dependents,
    nudge, answerPending, due, pick, rank, score, open, openWithState, promptRows,
    findQuestion, startQuestion, bumpQuestion, declined, declineQuestion, clearQuestions, closeForTask,
    prune, maxNudges, backoffMin, promptLimit, OWNERS, STAKES
  };
}

module.exports = { createOutcomes, OWNER_OF_KIND, OWNERS, STAKES };
