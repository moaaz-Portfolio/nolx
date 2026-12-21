'use strict';
// الشغل اللي بيعدّي حدود التشغيل: جدول jobs هو مصدر الحقيقة. العملية اللي
// بتشتغل عليه بتكتب الخطوة اللي خلصت قبل ما تبدأ اللي بعدها، فلو اتقطعت في
// النص، التشغيل اللي بعده بيكمل من الخطوة اللي بعد آخر خطوة مسجلة — مش من الأول.
const copy = require('../bot/copy');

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

  // الشغل الشغال في شات واحد بس. الحالة بتتقرا من جوه شات، ومينفعش شات يشوف
  // شغل شات تاني — ولا حتى الهدف بتاعه.
  function activeFor(chatId) {
    return db.all(
      `SELECT * FROM jobs WHERE status IN (${ACTIVE.map(() => '?').join(',')}) AND chat_id = ? ORDER BY id ASC`,
      [...ACTIVE, String(chatId)]
    );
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
  // mediaPath: ملف (صورة/مستند) بيتفتح في الشات ده مع النص. الشغل اللي مش
  // قادر يبعت بنفسه (واتساب) بيسيبه هنا، والمضيف هو اللي بيبعته على القناة.
  function enqueueMessage({ jobId, chatId, channel, text, mediaPath = null }) {
    const r = db.run(
      `INSERT INTO job_messages (job_id, chat_id, channel, text, media_path, status, created_at)
       VALUES (?,?,?,?,?,'pending',?)`,
      [jobId == null ? null : Number(jobId), String(chatId), String(channel || 'telegram'), String(text || ''), mediaPath ? String(mediaPath) : null, now()]
    );
    return r.lastInsertRowid;
  }

  function pendingMessages(limit = 20) {
    return db.all("SELECT * FROM job_messages WHERE status = 'pending' ORDER BY id ASC LIMIT ?", [Number(limit) || 20]);
  }

  // حجز الرسالة قبل إرسالها: النداء المتزامن التاني (نبضة المشغّل + خروج
  // العامل، أو إعادة تشغيل) بيلاقيها مش 'pending' ومبيبعتهاش تاني. قبل كده
  // الاتنين كانوا بيقروا نفس الصف ويبعتوا نفس النتيجة مرتين لصاحبك.
  function claimMessage(id) {
    const r = db.run("UPDATE job_messages SET status = 'sending', attempts = attempts + 1 WHERE id = ? AND status = 'pending'", [Number(id)]);
    return r.changes > 0;
  }

  function markMessageSent(id) {
    db.run("UPDATE job_messages SET status = 'sent', sent_at = ? WHERE id = ?", [now(), Number(id)]);
  }

  // رسالة علقت في 'sending' لأن العملية ماتت في نص الإرسال: بتتقفل 'failed'
  // (مش بترجع 'pending')، عشان مفيش إرسال مكرر. الضياع بيبان في اللوج،
  // والتكرار مش بيبان لحد.
  function recoverStuckMessages(minutes = 10) {
    const cutoff = new Date(Date.now() - Math.max(1, Number(minutes) || 10) * 60000).toISOString();
    const r = db.run("UPDATE job_messages SET status = 'failed', error = ? WHERE status = 'sending' AND created_at < ?",
      ['اتقطع وقت الإرسال', cutoff]);
    return Number(r.changes || 0);
  }

  function markMessageFailed(id, error) {
    db.run("UPDATE job_messages SET status = 'failed', error = ? WHERE id = ?",
      [String(error == null ? '' : error).slice(0, 500), Number(id)]);
  }

  // حجز الشغل للعامل. الحجز على 'queued' بس: الشغل اللي بيتنفذ دلوقتي مش
  // بيتنفذ مرتين لو اتنادى عليه أكتر من مرة. اللي اتقطع بيرجع 'queued'
  // في recover() قبل ما يتفتحله عامل.
  //
  // كل شغل ليه مالك: العملية اللي فتحته (owner_pid) وتوكن بتاعها
  // (owner_token). التوكن هو اللي بيمنع عملية تانية — أو عملية قديمة اتقطعت
  // والشغل رجع الطابور — إنها تكتب على الصف وتدوس على شغل حد تاني.
  // سقف مرات إعادة التشغيل: كل عملية بتاخد ميزانية وقت جديدة، فشغل بيقع كل
  // مرة كان بياخد ١٨٠ دقيقة كل مرة — صرف مفتوح على مفتاح مجاني، ومحدش شايفه
  // غير في اللوج. بعد السقف الشغل بيقف ويقول لصاحبه، مش بيعيد نفسه في السكوت.
  // السقف في القاعدة مش في الذاكرة: كل تشغيل بيفتح عملية جديدة من الصفر.
  const maxSpawns = Math.max(1, Number(cfg.maxSpawns) || 5);

  // سطر رفض الحجز: حد تاني ماسك الصف، ولا الشغل اتقفل بسقف إعادة التشغيل.
  // العامل بيطبع السطر ده زي ما هو، والقاعدة هنا عشان التيست يشوف الفرق
  // بين الحالتين، مش بس وجود نص.
  function claimRefusal(row) {
    const status = String((row && row.status) || '');
    if (status === 'failed') return `مش هشتغل: ${(row && row.last_error) || 'الشغل اتقفل'}`;
    return 'حد تاني شغال عليه — بخرج';
  }

  function claim(id, token, pid) {
    const ts = now();
    const cur = db.get('SELECT id, chat_id, channel, goal, status, spawns FROM jobs WHERE id = ?', [Number(id)]);
    if (cur && String(cur.status) === 'queued' && Number(cur.spawns || 0) >= maxSpawns) {
      const why = `الشغل ده اتعاد تشغيله ${Number(cur.spawns)} مرة (السقف ${maxSpawns}) — وقف خلاص ومش هيعيد نفسه.`;
      db.run("UPDATE jobs SET status = 'failed', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
        [why, ts, ts, Number(id)]);
      try {
        enqueueMessage({
          jobId: Number(id), chatId: cur.chat_id, channel: cur.channel || 'telegram',
          text: copy.jobs.gaveUp({ goal: cur.goal, reason: why })
        });
      } catch (err) {
        if (logger) logger.error('jobs: مقدرتش أسجل رسالة وقف الشغل — ' + err.message);
      }
      return false;
    }
    const r = db.run(
      `UPDATE jobs SET status = 'running', owner_token = ?, owner_pid = ?, claimed_at = ?,
              last_heartbeat = ?, started_at = COALESCE(started_at, ?),
              first_started_at = COALESCE(first_started_at, ?), spawns = spawns + 1, updated_at = ?
       WHERE id = ? AND status = 'queued'`,
      [token ? String(token) : null, Number(pid) || null, ts, ts, ts, ts, ts, Number(id)]
    );
    return r.changes > 0;
  }

  // الصف لسه ملك العملية دي؟ أي كتابة على الشغل بتعدي من owns() الأول.
  function owns(id, token) {
    const row = db.get('SELECT owner_token FROM jobs WHERE id = ?', [Number(id)]);
    if (!row) return false;
    if (!token) return row.owner_token == null;
    return row.owner_token === String(token);
  }

  // كتابة محمية بالتوكن: لو الصف بقى لحد تاني، التحديث مبيلمسش حاجة وبيرجع false
  function guarded(id, token, sql, params) {
    if (!token) return db.run(sql, params).changes > 0;
    const r = db.run(sql + ' AND owner_token = ?', params.concat([String(token)]));
    return r.changes > 0;
  }

  function heartbeat(id, token) {
    return guarded(id, token, 'UPDATE jobs SET last_heartbeat = ?, updated_at = ? WHERE id = ?',
      [now(), now(), Number(id)]);
  }

  // أهم سطر في الملف: الخطوة بتتسجل خلصت قبل ما اللي بعدها يبدأ.
  function completeStep(id, index, token) {
    return guarded(id, token, 'UPDATE jobs SET step_index = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?',
      [Number(index) + 1, now(), now(), Number(id)]);
  }

  // إعادة الشغل للطابور من غير ما نضيع الخطوات اللي خلصت: العامل اللي قفل
  // في النص بيرجع 'queued'، والتشغيل الجاي بيكمل من step_index.
  function requeue(id, reason) {
    const ts = now();
    db.run("UPDATE jobs SET status = 'queued', last_error = ?, last_heartbeat = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      [String(reason == null ? '' : reason).slice(0, 500), ts, ts, Number(id)]);
  }

  function finish(id, result, token) {
    const ts = now();
    return guarded(id, token, "UPDATE jobs SET status = 'done', result = ?, ended_at = ?, updated_at = ? WHERE id = ?",
      [String(result == null ? '' : result).slice(0, 4000), ts, ts, Number(id)]);
  }

  function fail(id, reason, token) {
    const ts = now();
    return guarded(id, token, "UPDATE jobs SET status = 'failed', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
      [String(reason == null ? '' : reason).slice(0, 1000), ts, ts, Number(id)]);
  }

  // الإلغاء من صاحب الشغل (أمر من الشات) مش محتاج توكن: هو اللي بيسحب الملكية
  // من العملية، فأي كتابة بعد كده من العامل بترجع false وبيخرج.
  function cancel(id, reason = 'اتلغى') {
    const ts = now();
    db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ?, owner_token = NULL WHERE id = ?",
      [String(reason).slice(0, 500), ts, ts, Number(id)]);
  }

  // مستني رد من صاحبك: الشغل واقف، والسؤال متسجل حلقة مفتوحة عشان يرجع
  // من نفس مسار المتابعة اللي موجود.
  function waitForUser(id, question, token) {
    const ts = now();
    return guarded(id, token, "UPDATE jobs SET status = 'waiting_on_user', result = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?",
      [String(question || '').slice(0, 1000), ts, ts, Number(id)]);
  }

  // الشغل رجع يكمل بعد ما صاحبه رد: الحالة ترجع running والرد يتشال.
  function resume(id, token) {
    const ts = now();
    if (token) {
      return db.run("UPDATE jobs SET status = 'running', user_reply = NULL, last_heartbeat = ?, updated_at = ? WHERE id = ? AND status IN ('waiting_on_user','blocked') AND owner_token = ?",
        [ts, ts, Number(id), String(token)]).changes > 0;
    }
    db.run("UPDATE jobs SET status = 'running', user_reply = NULL, last_heartbeat = ?, updated_at = ? WHERE id = ? AND status IN ('waiting_on_user','blocked')",
      [ts, ts, Number(id)]);
    return true;
  }

  // رد صاحبه بيتسجل، والحالة تفضل زي ما هي (waiting_on_user). العامل الحي
  // بيلاقي الرد ويكمّل بنفسه، وملكية الصف بتفضل معاه. قبل كده الحالة كانت
  // بتبقى 'queued' والعامل لسه شغال: المشغّل بيشوف صف 'queued' ويفتح عامل
  // تاني، والعامل القديم بيكمّل من غير ملكية — نفس الخطوة تتنفذ مرتين (رسالة
  // مرتين أو دفعة مرتين). لو العامل مات، recover() هو اللي بيرجّعه الطابور.
  function answer(id, text) {
    db.run("UPDATE jobs SET user_reply = ?, updated_at = ? WHERE id = ? AND status IN ('waiting_on_user','blocked')",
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
    let target = null;
    for (const row of rows) {
      const last = Date.parse(row.last_heartbeat || row.updated_at || row.created_at || '');
      const parked = !Number.isFinite(last) || (Date.now() - last) > PARKED_MINUTES * 60000;
      const deadApproval = db.get(
        "SELECT id FROM approvals WHERE chat_id = ? AND status IN ('expired','failed','cancelled') AND requested_at >= ? ORDER BY id DESC LIMIT 1",
        [chat, new Date(Number.isFinite(last) ? last : 0).toISOString()]
      );
      if (parked || deadApproval) {
        const why = deadApproval ? 'الموافقة اللي كان مستنيها انتهت' : 'مستني ردك من أكتر من ١٠ دقايق';
        cancel(row.id, 'الشغل كان واقف — اتقفل عشان رسالتك الجديدة تتنفذ');
        // القفل ده بيضيّع شغل، ورسالته بتبقى طلب جديد من الأول. قبل كده كان
        // بيحصل في السكوت: صاحبه يرد على سؤال الشغل ويلاقي الشغل اتقفل من
        // غير ما حد يقول له.
        try {
          enqueueMessage({
            jobId: row.id, chatId: row.chat_id, channel: row.channel || 'telegram',
            text: copy.jobs.parkedClosed({ goal: row.goal, why })
          });
        } catch (err) {
          if (logger) logger.error('jobs: مقدرتش أسجل رسالة قفل الشغل الواقف — ' + err.message);
        }
        if (logger) logger.warn(`jobs: شغل #${row.id} كان واقف — اتقفل ومش هياخد الرسالة الجديدة`);
        continue;
      }
      if (!target) target = row;
    }
    // رسالة واحدة بترد على انتظار واحد بس (الأحدث من اللي لسه طازة). قبل كده
    // كانت بتجاوب على كل الشغل الواقف مرة واحدة.
    if (!target) return 0;
    answer(target.id, text);
    return 1;
  }

  // العملية اللي فتحت الشغل لسه عايشة؟ ده اللي بيفرّق الشغل اليتيم (العملية
  // ماتت) عن الشغل اللي بيتنفذ دلوقتي — من غير ما نستنى ٥ دقايق نبضة بايتة.
  function pidAlive(pid) {
    const n = Number(pid);
    if (!Number.isFinite(n) || n <= 0) return false;
    try {
      process.kill(n, 0);
      return true;
    } catch (err) {
      // EPERM يعني العملية موجودة بس مش من حقنا نبعتلها إشارة
      return !!(err && err.code === 'EPERM');
    }
  }

  // إعادة التشغيل: شغل كان شغال وصاحب العملية بتاعته مات بيرجع الطابور من نفس
  // مكانه. الشغل اللي صاحبه عايش مبيتلمسش — حتى لو نبضته بايتة، لأن النبضة
  // البايتة على عملية حية معناها خطوة طويلة، مش عملية ميتة. النبضة البايتة
  // فضلت كشبكة أمان للصفوف القديمة اللي ملهاش owner_pid.
  function recover({ staleMinutes, alive } = {}) {
    const isAlive = typeof alive === 'function' ? alive : pidAlive;
    const raw = Number.isFinite(Number(staleMinutes)) ? Number(staleMinutes) : Number(cfg.heartbeatStaleMin);
    // 0 معناها "أي نبضة قديمة تعتبر ميتة" — مش "استخدم الافتراضي"
    const stale = Number.isFinite(raw) ? Math.max(0, raw) : 5;
    const cutoff = new Date(Date.now() - Math.max(0, stale) * 60000).toISOString();
    const runningRows = db.all(
      "SELECT id, chat_id, channel, task_id, owner_pid, owner_token, last_heartbeat, step_index, plan_json FROM jobs WHERE status = 'running'"
    );
    const orphans = [];
    for (const row of runningRows) {
      let orphan = false;
      if (row.owner_pid) {
        orphan = !isAlive(row.owner_pid);
      } else {
        orphan = !(row.last_heartbeat && row.last_heartbeat > cutoff);
      }
      if (!orphan) continue;
      const why = row.owner_pid
        ? 'اتقطع: العملية اللي كانت شغالة عليه ماتت'
        : 'اتقطع: نبضته بايتة من غير عملية معروفة';
      const r = db.run(
        `UPDATE jobs SET status = 'queued', owner_token = NULL, owner_pid = NULL, claimed_at = NULL,
                last_error = ?, updated_at = ?
         WHERE id = ? AND status = 'running' AND owner_token IS ?`,
        [why, now(), row.id, row.owner_token]
      );
      if (r.changes > 0) {
        orphans.push({ ...row, step_index: Number(row.step_index) || 0, why });
        if (logger) logger.warn(`jobs: شغل #${row.id} كان شغال و${why} — رجع الطابور من خطوة ${Number(row.step_index) || 0}`);
      }
    }
    // شغل مستني رد: بيرجع الطابور بس لو اللي كان ماسكه مات. الشغل اللي عامله
    // عايش بيفضل مستني — إرجاعه الطابور معناه عامل تاني يبدأ نفس الخطوة،
    // والعامل الأول يكملها كمان لما صاحبه يرد.
    const answeredRows = db.all(
      `SELECT j.id, j.owner_pid FROM jobs j
       WHERE j.status = 'waiting_on_user'
         AND NOT EXISTS (SELECT 1 FROM open_loops l WHERE l.task_id = j.task_id AND l.status = 'open' AND l.kind = 'question')`
    );
    let requeued = 0;
    for (const row of answeredRows) {
      const ownerAlive = row.owner_pid ? isAlive(row.owner_pid) : false;
      if (ownerAlive) continue;
      const r = db.run("UPDATE jobs SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'waiting_on_user'", [now(), row.id]);
      if (r.changes > 0) requeued++;
    }
    return { resumed: orphans.length, answered: requeued, orphans };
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
    get, planOf, active, activeFor, activeCount, runningCount, queuedCount, create, claim, owns, heartbeat, completeStep,
    pidAlive,
    finish, fail, cancel, waitForUser, resume, answer, onOwnerMessage, recover, queued, recent,
    claimRefusal,
    enqueueMessage, pendingMessages, claimMessage, markMessageSent, markMessageFailed, recoverStuckMessages,
    ACTIVE, TERMINAL, maxConcurrent
  };
}

module.exports = { createJobs, looksLikeJobQuestion };
