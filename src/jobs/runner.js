'use strict';
// مشغّل الشغل: بيفتح عملية لكل شغل في الطابور، وبس. القرار الحقيقي في الجدول،
// فلو العملية ماتت، التشغيل اللي بعده بيلقط الشغل من مكانه.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const WORKER = path.join(__dirname, 'worker.js');

// الشغل اليتيم بيرجع الطابور ويكمّل لوحده، وبنقوله مرة واحدة إن ده حصل:
// الخطوة اللي كانت شغالة ساعتها ممكن تكون اتنفذت فعلها قبل ما العملية تقع،
// فالسكوت عليها كان معناه إنه يفتكر إن حاجة اتعملت مرة وهي اتعملت مرتين.
function orphanNotice(orphan, total) {
  const at = `الخطوة ${Number(orphan.step_index) + 1}${total ? ' من ' + total : ''}`;
  return `♻️ شغل #${orphan.id} اتقطع في النص (العملية اللي كانت شغالة عليه ماتت) ورجع يكمل من ${at}.\n`
    + 'الخطوة اللي كانت شغالة ساعتها ممكن تكون اتعملت فعلًا قبل ما يقع، فهتتعاد مرة — قولي لو شوفت حاجة اتعملت مرتين.';
}

function notifyOrphans(jobs, logger, orphans) {
  let sent = 0;
  for (const orphan of (orphans || [])) {
    try {
      const total = jobs.planOf(orphan).length || 0;
      jobs.enqueueMessage({
        jobId: orphan.id, chatId: orphan.chat_id, channel: orphan.channel,
        text: orphanNotice(orphan, total)
      });
      sent++;
    } catch (err) {
      if (logger) logger.warn(`jobs: مقدرش يسجل رسالة استرجاع الشغل #${orphan.id} — ${err.message}`);
    }
  }
  return sent;
}

function createRunner({ db, config, logger, jobs, channels }) {
  const cfg = config.jobs || {};
  const maxConcurrent = Math.max(1, Number(cfg.maxConcurrent) || 2);
  const children = new Map();
  let timer = null;
  // tick واحد بس في نفس الوقت: نداءين متزامنين (من المجدول ومن start_job)
  // كانوا بيحسبوا الأماكن الفاضية قبل ما حد يفتح عملية، فالسقف بيتعدى.
  // التكة مش بتتقاطع مع نفسها: جوه نفس اللحظة، نداءين بيحسبوا الأماكن
  // الفاضية قبل ما أي واحد يفتح عملية، فالسقف بيتعدى.
  let ticking = false;

  function logFile() {
    const dir = config.storage.logs;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    return path.join(dir, 'jobs.log');
  }

  function running() {
    return children.size;
  }

  function spawnJob(job) {
    // عامل واحد لكل شغل: لو فيه عامل مسجل بالفعل، مفيش عامل تاني لنفس الشغل.
    if (children.has(job.id)) {
      logger.warn(`jobs: شغل #${job.id} ليه عامل شغال بالفعل — مش هفتح عامل تاني`);
      return false;
    }
    const out = fs.openSync(logFile(), 'a');
    let child;
    try {
      child = spawn(process.execPath, [WORKER, String(job.id)], {
        cwd: config.root,
        env: { ...process.env, JOB_ID: String(job.id), JOB_CHILD: '1' },
        stdio: ['ignore', out, out],
        detached: false
      });
    } catch (err) {
      try { fs.closeSync(out); } catch (_) {}
      logger.error(`jobs: مقدرتش أفتح عملية للشغل #${job.id} — ${err.message}`);
      jobs.fail(job.id, 'مقدرتش أبدأ العملية: ' + err.message);
      return false;
    }
    children.set(job.id, child);
    logger.info(`jobs: شغل #${job.id} بدأ في عملية ${child.pid}`);
    child.on('exit', (code, signal) => {
      children.delete(job.id);
      try { fs.closeSync(out); } catch (_) {}
      logger.info(`jobs: عملية الشغل #${job.id} خلصت (code ${code}${signal ? ', ' + signal : ''})`);
      flushOutbox().catch((err) => logger.warn('jobs: إرسال رسايل الشغل فشل — ' + err.message));
    });
    child.on('error', (err) => {
      children.delete(job.id);
      logger.error(`jobs: عملية الشغل #${job.id} وقعت — ${err.message}`);
    });
    return true;
  }

  // رسالة الشغل بملفها (لو فيه): الصورة/المستند بيتفتح في نفس شات الشغل.
  // الملف اللي مش موجود على القرص بيرجع لنص بس، مش رسالة فاضية.
  async function deliver(msg) {
    const file = msg.media_path ? String(msg.media_path) : '';
    if (!file) return channels.sendMessage(msg.chat_id, msg.text);
    let exists = false;
    try { exists = fs.existsSync(file); } catch (_) {}
    if (!exists) return channels.sendMessage(msg.chat_id, msg.text);
    const isImage = /\.(png|jpe?g|webp|gif)$/i.test(file);
    if (isImage && typeof channels.sendPhoto === 'function') return channels.sendPhoto(msg.chat_id, file, msg.text);
    if (typeof channels.sendDocument === 'function') return channels.sendDocument(msg.chat_id, file, msg.text);
    return channels.sendMessage(msg.chat_id, msg.text);
  }

  // رسايل الشغل اللي مستنية: بتروح على قناة الشغل الأصلية. لو القناة مش
  // موصولة، بتروح على تليجرام مرة واحدة، والرسالة نفسها بتقول كده.
  async function flushOutbox() {
    if (!channels) return { sent: 0, failed: 0 };
    let sent = 0;
    let failed = 0;
    // رسايل علقت في 'sending' من عملية ماتت: بتتقفل بدل ما تفضل معلقة للأبد.
    try { if (typeof jobs.recoverStuckMessages === 'function') jobs.recoverStuckMessages(10); } catch (_) {}
    for (const msg of jobs.pendingMessages(20)) {
      // الحجز قبل الإرسال: نبضتين في نفس اللحظة (أو خروج عامل مع نبضة
      // المشغّل) بيقروا نفس الرسالة، وواحدة بس هي اللي بتبعت.
      let claimed = true;
      try {
        if (typeof jobs.claimMessage === 'function') claimed = jobs.claimMessage(msg.id);
      } catch (_) { claimed = true; }
      if (!claimed) continue;
      let ok = false;
      let err = null;
      try {
        await deliver(msg);
        ok = true;
      } catch (e) {
        err = e.message;
      }
      if (!ok && msg.channel !== 'telegram' && config.telegram.ownerId) {
        const label = msg.channel === 'whatsapp' ? 'واتساب' : msg.channel;
        const note = `(مقدرتش أوصل ${label}، بكتبلك هنا)\n`;
        try {
          await channels.sendMessage(String(config.telegram.ownerId), note + msg.text);
          ok = true;
          err = null;
          logger.warn(`jobs: رسالة الشغل #${msg.job_id} مرديتش على ${label} — اتبعتت على تليجرام`);
        } catch (e2) {
          err = `${err} | ${e2.message}`;
        }
      }
      if (ok) { jobs.markMessageSent(msg.id); sent++; } else { jobs.markMessageFailed(msg.id, err); failed++; }
    }
    return { sent, failed };
  }

  // بيتنادى أول التشغيل وكل فترة: بيلقط اللي اتقطع، وبيبدأ اللي في الطابور.
  function tick() {
    if (cfg.enabled === false) return { started: 0, resumed: 0 };
    if (ticking) return { started: 0, resumed: 0, answered: 0, skipped: true };
    ticking = true;
    try {
      return tickOnce();
    } finally {
      ticking = false;
    }
  }

  function tickOnce() {
    let resumed = { resumed: 0, answered: 0, orphans: [] };
    try {
      resumed = jobs.recover();
    } catch (err) {
      logger.warn('jobs: recover فشل — ' + err.message);
    }
    notifyOrphans(jobs, logger, resumed.orphans);
    // رسايل شغل قديمة مستنية من تشغيل فات
    flushOutbox().catch((err) => logger.warn('jobs: flush فشل — ' + err.message));
    let started = 0;
    const room = maxConcurrent - children.size;
    if (room > 0) {
      for (const job of jobs.queued(room)) {
        if (children.size >= maxConcurrent) break;
        if (spawnJob(job)) started++;
      }
    }
    return { started, resumed: resumed.resumed, answered: resumed.answered };
  }

  function start(intervalSec) {
    if (timer) return;
    const every = Math.max(5, Number(intervalSec) || Number(cfg.tickSec) || 60) * 1000;
    timer = setInterval(() => {
      try { tick(); } catch (err) { logger.warn('jobs: tick فشل — ' + err.message); }
    }, every);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    for (const [id, child] of children) {
      try { child.kill('SIGTERM'); } catch (_) {}
      logger.info(`jobs: قفلت عملية الشغل #${id}`);
    }
    children.clear();
  }

  return { tick, start, stop, running, spawnJob, flushOutbox, maxConcurrent };
}

module.exports = { createRunner, WORKER, orphanNotice, notifyOrphans };
