'use strict';
// الشغل اللي بيعدّي حدود التشغيل: جدول jobs هو مصدر الحقيقة. العملية اللي
// بتشتغل عليه بتكتب الخطوة اللي خلصت قبل ما تبدأ اللي بعدها، فلو اتقطعت في
// النص، التشغيل اللي بعده بيكمل من الخطوة اللي بعد آخر خطوة مسجلة — مش من الأول.
const now = () => new Date().toISOString();

// سؤال عن الحالة مش إجابة على سؤال الشغل. لو صاحبك بيسأل "بتعمل إيه"،
// مينفعش نعتبر رسالته رد على شغل مستني منه — وإلا الشغل هيكمل بجواب غلط.
const STATUS_QUESTION = /(بتعمل\s*(ايه|إيه)|شغال\s*(في|على)\s*(ايه|إيه)|وصلت\s*(فين|لحد\s*فين)|الشغل|الجوب|\bjobs?\b|خلصت\s*(ولا|لسه)|لسه\s*شغال|فاضل\s*(ايه|إيه)|مستني\s*(ايه|إيه)|بعد\s*(ايه|إيه))/i;

function looksLikeJobQuestion(text) {
  return STATUS_QUESTION.test(String(text || ''));
}

const ACTIVE = ['queued', 'running', 'waiting_on_user', 'blocked'];
const TERMINAL = ['done', 'failed', 'cancelled'];

function createJobs({ db, config, logger }) {
  const cfg = (config && config.jobs) || {};
  const maxConcurrent = Number(cfg.maxConcurrent) || 2;

  function get(id) {
    return db.get('SELECT * FROM jobs WHERE id = ?', [Number(id)]);
  }

  function planOf(job) {
    try {
      const steps = JSON.parse(job && job.plan_json ? job.plan_json : '[]');
      return Array.isArray(steps) ? steps.map((s) => String(s)) : [];
    } catch (_) {
      return [];
    }
  }

  function active() {
    return db.all(`SELECT * FROM jobs WHERE status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY id ASC`, ACTIVE);
  }

  function runningCount() {
    const row = db.get("SELECT COUNT(*) AS c FROM jobs WHERE status = 'running'");
    return Number(row && row.c) || 0;
  }

  function queuedCount() {
    const row = db.get("SELECT COUNT(*) AS c FROM jobs WHERE status = 'queued'");
    return Number(row && row.c) || 0;
  }

  function activeCount() {
    const row = db.get(`SELECT COUNT(*) AS c FROM jobs WHERE status IN (${ACTIVE.map(() => '?').join(',')})`, ACTIVE);
    return Number(row && row.c) || 0;
  }

  function create({ chatId, goal, steps, taskId = null, channel = 'telegram' }) {
    const ts = now();
    const r = db.run(
      `INSERT INTO jobs (chat_id, channel, task_id, goal, plan_json, step_index, status, created_at, updated_at)
       VALUES (?,?,?,?,?,0,'queued',?,?)`,
      [String(chatId), String(channel || 'telegram'), taskId, String(goal).slice(0, 600), JSON.stringify(steps), ts, ts]
    );
    return get(r.lastInsertRowid);
  }

  // ---- رسايل الشغل: بتتكتب هنا وبتتبعت من العملية الأساسية على قناتها
  function enqueueMessage({ jobId, chatId, channel, text }) {
    const r = db.run(
      `INSERT INTO job_messages (job_id, chat_id, channel, text, status, created_at)
       VALUES (?,?,?,?,'pending',?)`,
      [jobId == null ? null : Number(jobId), String(chatId), String(channel || 'telegram'), String(text || ''), now()]
    );
    return r.lastInsertRowid;
  }

  function pendingMessages(limit = 20) {
    return db.all("SELECT * FROM job_messages WHERE status = 'pending' ORDER BY id ASC LIMIT ?", [Number(limit) || 20]);
  }

  function markMessageSent(id) {
    db.run("UPDATE job_messages SET status = 'sent', sent_at = ?, attempts = attempts + 1 WHERE id = ?", [now(), Number(id)]);
  }

  function markMessageFailed(id, error) {
    db.run("UPDATE job_messages SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ?",
      [String(error == null ? '' : error).slice(0, 500), Number(id)]);
  }

  // حجز الشغل للعامل. الحجز على 'queued' بس: الشغل اللي بيتنفذ دلوقتي مش
  // بيتنفذ مرتين لو اتنادى عليه أكتر من مرة. اللي اتقطع بيرجع 'queued'
  // في recover() قبل ما يتفتحله عامل.
  function claim(id) {
    const ts = now();
    const r = db.run(
      "UPDATE jobs SET status = 'running', last_heartbeat = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ? AND status = 'queued'",
      [ts, ts, ts, Number(id)]
    );
    return r.changes > 0;
  }

  function heartbeat(id) {
    db.run('UPDATE jobs SET last_heartbeat = ?, updated_at = ? WHERE id = ?', [now(), now(), Number(id)]);
  }

  // أهم سطر في الملف: الخطوة بتتسجل خلصت قبل ما اللي بعدها يبدأ.
  function completeStep(id, index) {
    db.run('UPDATE jobs SET step_index = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?',
      [Number(index) + 1, now(), now(), Number(id)]);
  }

  // إعادة الشغل للطابور من غير ما نضيع الخطوات اللي خلصت: العامل اللي قفل
  // في النص بيرجع 'queued'، والتشغيل الجاي بيكمل من step_index.
  function requeue(id, reason) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'queued', last_error = ?, last_heartbeat = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      [String(reason == null ? '' : reason).slice(0, 500), ts, ts, Number(id)]);
  }

  function finish(id, result) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'done', result = ?, ended_at = ?, updated_at = ? WHERE id = ?",
      [String(result == null ? '' : result).slice(0, 4000), ts, ts, Number(id)]);
  }

  function fail(id, reason) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'failed', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
      [String(reason == null ? '' : reason).slice(0, 1000), ts, ts, Number(id)]);
  }

  function cancel(id, reason = 'اتلغى') {
    const ts = now();
    db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
      [String(reason).slice(0, 500), ts, ts, Number(id)]);
  }

  // مستني رد من صاحبك: الشغل واقف، والسؤال متسجل حلقة مفتوحة عشان يرجع
  // من نفس مسار المتابعة اللي موجود.
  function waitForUser(id, question) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'waiting_on_user', result = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?",
      [String(question || '').slice(0, 1000), ts, ts, Number(id)]);
  }

  // الشغل رجع يكمل بعد ما صاحبه رد: الحالة ترجع running والرد يتشال.
  function resume(id) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'running', user_reply = NULL, last_heartbeat = ?, updated_at = ? WHERE id = ? AND status IN ('waiting_on_user','blocked')",
      [ts, ts, Number(id)]);
  }

  function answer(id, text) {
    db.run("UPDATE jobs SET status = 'queued', user_reply = ?, updated_at = ? WHERE id = ? AND status IN ('waiting_on_user','blocked')",
      [String(text || '').slice(0, 1000), now(), Number(id)]);
  }

  // صاحبك كتب أي حاجة: أي شغل مستني رد في الشات ده بياخد رسالته ويرجع الطابور.
  // الشغل الواقف بيسيب الشات لصاحبه: لو الشغل واقف أكتر من PARKED_MINUTES، أو
  // الموافقة اللي كان مستنيها انتهت، بيتقفل ورسالة صاحبك بتتعامل كرسالة جديدة.
  // قبل كده كان بيبلع كل رسالة ويجاوب عليها بحالته هو.
  const PARKED_MINUTES = 10;
  function onOwnerMessage(chatId, text) {
    const chat = String(chatId);
    const rows = db.all("SELECT * FROM jobs WHERE status IN ('waiting_on_user','blocked') AND chat_id = ? ORDER BY id DESC", [chat]);
    let taken = 0;
    for (const row of rows) {
      const last = Date.parse(row.last_heartbeat || row.updated_at || row.created_at || '');
      const parked = !Number.isFinite(last) || (Date.now() - last) > PARKED_MINUTES * 60000;
      const deadApproval = db.get(
        "SELECT id FROM approvals WHERE chat_id = ? AND status IN ('expired','failed','cancelled') AND requested_at >= ? ORDER BY id DESC LIMIT 1",
        [chat, new Date(Number.isFinite(last) ? last : 0).toISOString()]
      );
      if (parked || deadApproval) {
        cancel(row.id, 'الشغل كان واقف — اتقفل عشان رسالتك الجديدة تتنفذ');
        if (logger) logger.warn(`jobs: شغل #${row.id} كان واقف — اتقفل ومش هياخد الرسالة الجديدة`);
        continue;
      }
      answer(row.id, text);
      taken++;
    }
    return taken;
  }

  // إعادة التشغيل: شغل كان شغال وقلبه وقف (التشغيل اللي قبله اتقطع) بيرجع
  // الطابور من نفس مكانه. وشغل كان مستني رد ورده جه (الحلقة اتقفلت) بيرجع كمان.
  function recover({ staleMinutes } = {}) {
    const raw = Number.isFinite(Number(staleMinutes)) ? Number(staleMinutes) : Number(cfg.heartbeatStaleMin);
    // 0 معناها "أي نبضة قديمة تعتبر ميتة" — مش "استخدم الافتراضي"
    const stale = Number.isFinite(raw) ? Math.max(0, raw) : 5;
    const cutoff = new Date(Date.now() - Math.max(0, stale) * 60000).toISOString();
    const staleRows = db.all(
      "SELECT id FROM jobs WHERE status = 'running' AND (last_heartbeat IS NULL OR last_heartbeat <= ?)",
      [cutoff]
    );
    for (const row of staleRows) {
      db.run("UPDATE jobs SET status = 'queued', updated_at = ? WHERE id = ?", [now(), row.id]);
      if (logger) logger.warn(`jobs: شغل #${row.id} كان شغال ووقفته مقاطعة — رجع الطابور من خطوة ${(get(row.id) || {}).step_index}`);
    }
    const answeredRows = db.all(
      `SELECT j.id FROM jobs j
       WHERE j.status = 'waiting_on_user'
         AND NOT EXISTS (SELECT 1 FROM open_loops l WHERE l.task_id = j.task_id AND l.status = 'open' AND l.kind = 'question')`
    );
    for (const row of answeredRows) {
      db.run("UPDATE jobs SET status = 'queued', updated_at = ? WHERE id = ?", [now(), row.id]);
    }
    return { resumed: staleRows.length, answered: answeredRows.length };
  }

  function queued(limit = maxConcurrent) {
    return db.all("SELECT * FROM jobs WHERE status = 'queued' ORDER BY id ASC LIMIT ?", [Number(limit) || maxConcurrent]);
  }

  function recent(chatId = null, limit = 5) {
    if (chatId) return db.all('SELECT * FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT ?', [String(chatId), Number(limit)]);
    return db.all('SELECT * FROM jobs ORDER BY id DESC LIMIT ?', [Number(limit)]);
  }

  return {
    looksLikeJobQuestion,
    get, planOf, active, activeCount, runningCount, queuedCount, create, claim, heartbeat, completeStep,
    finish, fail, cancel, waitForUser, resume, answer, onOwnerMessage, recover, queued, recent,
    enqueueMessage, pendingMessages, markMessageSent, markMessageFailed,
    ACTIVE, TERMINAL, maxConcurrent
  };
}

module.exports = { createJobs, looksLikeJobQuestion };
