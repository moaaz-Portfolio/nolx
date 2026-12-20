'use strict';
// مهام مؤقتة: صاحبك بيقول "كل يوم الصبح لخّصلي الأخبار" أو "بعد ساعة افتكرني".
// المجدول بيفحص كل ٣٠ ثانية المهام اللي وقتها جه، بينفذها كأنها مهمة عادية،
// وبيسجل النتيجة ويبعت الرد على تليجرام.
const copy = require('../bot/copy');

const now = () => new Date().toISOString();

function createScheduler({ db, config, agent, tasks, tg, logger }) {
  function due(whenIso = now()) {
    return db.all(`SELECT * FROM scheduled_tasks WHERE status = 'pending' AND run_at <= ? ORDER BY run_at ASC`, [whenIso]);
  }

  async function runOne(row) {
    db.run(`UPDATE scheduled_tasks SET status = 'running', last_run_at = ? WHERE id = ?`, [now(), row.id]);
    const task = tasks.create({
      chatId: row.chat_id,
      objective: row.prompt,
      grantLevel: config.permissions.defaultGrant,
      maxMinutes: config.limits.maxMinutes
    });
    let text;
    try {
      const res = await agent.run({ task, chatId: row.chat_id, userText: row.prompt });
      text = res.text;
    } catch (err) {
      text = copy.services.scheduledFailed;
      logger.error('scheduler: مهمة فشلت', row.id, err.message);
    }
    try {
      // مفيش إعادة لطلب صاحبه في الرسالة: هو عارفه، والتكرار بيسخّف الرد.
      await tg.sendMessage(row.chat_id, copy.services.scheduledDone({ text }));
    } catch (err) {
      logger.error('scheduler: مقدرتش أبعت النتيجة', err.message);
    }
    if (row.repeat_seconds && Number(row.repeat_seconds) > 0) {
      const next = new Date(Date.now() + Number(row.repeat_seconds) * 1000).toISOString();
      db.run(`UPDATE scheduled_tasks SET status = 'pending', run_at = ? WHERE id = ?`, [next, row.id]);
    } else {
      db.run(`UPDATE scheduled_tasks SET status = 'done' WHERE id = ?`, [row.id]);
    }
  }

  async function tick() {
    const rows = due();
    for (const row of rows) {
      try {
        await runOne(row);
      } catch (err) {
        logger.error('scheduler: tick فشل', err.message);
        db.run(`UPDATE scheduled_tasks SET status = 'failed' WHERE id = ?`, [row.id]);
      }
    }
    return rows.length;
  }

  let timer = null;
  function start(intervalMs = 30000) {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => logger.error('scheduler tick', e.message)); }, intervalMs);
    logger.info(`المجدول شغال (كل ${Math.round(intervalMs / 1000)} ثانية)`);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { due, tick, start, stop, runOne };
}

module.exports = { createScheduler };
