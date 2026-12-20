'use strict';
// مشغّل الشغل: بيفتح عملية لكل شغل في الطابور، وبس. القرار الحقيقي في الجدول،
// فلو العملية ماتت، التشغيل اللي بعده بيلقط الشغل من مكانه.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const WORKER = path.join(__dirname, 'worker.js');

function createRunner({ db, config, logger, jobs, channels }) {
  const cfg = config.jobs || {};
  const maxConcurrent = Math.max(1, Number(cfg.maxConcurrent) || 2);
  const children = new Map();
  // كام مرة اتفتحت عملية للشغل ده — عشان شغل بيقع كل مرة ميفضلش يعيد للأبد
  const spawns = new Map();
  let timer = null;
  // tick واحد بس في نفس الوقت: نداءين متزامنين (من المجدول ومن start_job)
  // كانوا بيحسبوا الأماكن الفاضية قبل ما حد يفتح عملية، فالسقف بيتعدى.
  let inflight = null;

  function logFile() {
    const dir = config.storage.logs;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    return path.join(dir, 'jobs.log');
  }

  function running() {
    return children.size;
  }

  function spawnJob(job) {
    spawns.set(job.id, (spawns.get(job.id) || 0) + 1);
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
      // العملية قفلت والشغل لسه 'running'؟ يبقى الخطوة اللي كانت بتتنفذ ضاعت.
      // بنرجعه الطابور من نفس الخطوة، ولو وقع كتير بنقوله فشل بدل ما يفضل معلّق.
      try {
        const row = jobs.get(job.id);
        if (row && row.status === 'running') {
          const tries = spawns.get(job.id) || 0;
          if (tries < 2) {
            jobs.requeue(job.id, `العملية قفلت قبل ما تخلص (code ${code}) — هنجرب تاني من نفس الخطوة`);
            logger.warn(`jobs: شغل #${job.id} رجع الطابور بعد ما عمليته قفلت`);
          } else {
            jobs.fail(job.id, `العملية قفلت ${tries} مرات قبل ما تخلص (code ${code})`);
            logger.error(`jobs: شغل #${job.id} فشل — عمليته قفلت ${tries} مرات`);
          }
        }
      } catch (err) {
        logger.warn(`jobs: مقدرتش أصلّح حالة الشغل #${job.id} بعد الخروج — ${err.message}`);
      }
      // رسالة النتيجة اتكتبت في الجدول قبل الخروج — بنبعتها على طول.
      flushOutbox().catch((err) => logger.warn('jobs: إرسال رسايل الشغل فشل — ' + err.message));
    });
    child.on('error', (err) => {
      children.delete(job.id);
      logger.error(`jobs: عملية الشغل #${job.id} وقعت — ${err.message}`);
    });
    return true;
  }

  // رسايل الشغل اللي مستنية: بتروح على قناة الشغل الأصلية. لو القناة مش
  // موصولة، بتروح على تليجرام مرة واحدة، والرسالة نفسها بتقول كده.
  async function flushOutbox() {
    if (!channels) return { sent: 0, failed: 0 };
    let sent = 0;
    let failed = 0;
    for (const msg of jobs.pendingMessages(20)) {
      let ok = false;
      let err = null;
      try {
        await channels.sendMessage(msg.chat_id, msg.text);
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
    let resumed = { resumed: 0, answered: 0 };
    try {
      resumed = jobs.recover();
    } catch (err) {
      logger.warn('jobs: recover فشل — ' + err.message);
    }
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

module.exports = { createRunner, WORKER };
