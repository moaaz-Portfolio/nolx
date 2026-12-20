'use strict';
// مشغّل الشغل: بيفتح عملية لكل شغل في الطابور، وبس. القرار الحقيقي في الجدول،
// فلو العملية ماتت، التشغيل اللي بعده بيلقط الشغل من مكانه.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const WORKER = path.join(__dirname, 'worker.js');

function createRunner({ db, config, logger, jobs }) {
  const cfg = config.jobs || {};
  const maxConcurrent = Math.max(1, Number(cfg.maxConcurrent) || 2);
  const children = new Map();
  let timer = null;

  function logFile() {
    const dir = config.storage.logs;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    return path.join(dir, 'jobs.log');
  }

  function running() {
    return children.size;
  }

  function spawnJob(job) {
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
    });
    child.on('error', (err) => {
      children.delete(job.id);
      logger.error(`jobs: عملية الشغل #${job.id} وقعت — ${err.message}`);
    });
    return true;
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

  return { tick, start, stop, running, spawnJob, maxConcurrent };
}

module.exports = { createRunner, WORKER };
