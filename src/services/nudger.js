'use strict';
// البوت بيفتح الكلام بنفسه — بس لما يبقى فيه سبب حقيقي.
// تشغيل واحد في Actions = ٦ ساعات، فمفيش ساعة داخلية. عشان كده:
//   ١) أول التشغيل: لو فيه حلقة مستحقة، رسالة واحدة قصيرة.
//   ٢) طول التشغيل: مؤقّت بيسأل نفس السؤال كل شوية، وبيسكت لو مفيش حاجة.
// القاعدة اللي أهم من الميزة: مفيش رسالة من غير سبب، وواحدة كل فترة طويلة بالكتير.
const copy = require('../bot/copy');

const now = () => new Date().toISOString();

function createNudger({ db, loops, resume, channels, config, logger }) {
  const cfg = config.nudge || {};
  const enabled = cfg.enabled !== false;
  const cooldownMin = Number.isFinite(Number(cfg.cooldownMin)) ? Number(cfg.cooldownMin) : 240;
  const maxNudges = Number(cfg.maxNudges) || 2;
  const resumeThresholds = {
    urgentHours: Number(cfg.resumeUrgentHours) || 2,
    normalHours: Number(cfg.resumeNormalHours) || 8
  };
  let timer = null;
  let lastAt = null;

  function lastSentAt() {
    if (lastAt) return lastAt;
    const row = db.get("SELECT v FROM sessions WHERE k = 'nudge:last_at'", []);
    lastAt = row ? row.v : null;
    return lastAt;
  }

  function markSent(ts) {
    lastAt = ts;
    db.run("INSERT INTO sessions (k, v) VALUES ('nudge:last_at', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [ts]);
  }

  function cooling() {
    const last = lastSentAt();
    if (!last) return false;
    const ms = Date.now() - new Date(last).getTime();
    return ms >= 0 && ms < cooldownMin * 60000;
  }

  // رسالة قصيرة بلهجته: إيه اللي مستني، وإيه اللي محتاجه منه. الصيغة بتتغير
  // مع كل متابعة، عشان نفس الجملة مرتين تبقى إزعاج مش متابعة.
  function compose(loop) {
    const attempt = Number(loop.nudges || 0) + 1;
    const body = loop.kind === 'question'
      ? copy.nudge.question({ summary: loop.summary, attempt })
      : loop.kind === 'promise'
        ? copy.nudge.promise({ summary: loop.summary })
        : copy.nudge.unfinished({ summary: loop.summary });
    const tail = loop.ask ? `\n${loop.ask}` : '';
    return `${body}${tail}`;
  }

  function resumeDue() {
    if (!resume) return null;
    try {
      const rows = resume.due(resumeThresholds);
      return rows && rows.length ? rows[0] : null;
    } catch (err) {
      logger.warn('nudge: مقدرتش أقرا نقطة الكلام — ' + err.message);
      return null;
    }
  }

  // كنا واقفين عند… — سطر واحد بس، وبعد كده السطر ده ميتفتحش تاني لوحده.
  async function sendResume(point) {
    const text = copy.nudge.resume({ line: point.line, attempt: 1 });
    try {
      await channels.sendMessage(point.chat_id, text);
    } catch (err) {
      logger.warn('nudge: الإرسال فشل — ' + err.message);
      return null;
    }
    resume.markNudged(point.chat_id);
    markSent(now());
    logger.info(`nudge: رجعت لنقطة الكلام في ${point.chat_id}`);
    return { resumeChat: point.chat_id, text };
  }

  // اللب: بيسأل لو فيه حلقة مستحقة ويبعت واحدة. مفيش حاجة = مفيش رسالة.
  async function sendDue() {
    if (!enabled) return null;
    if (cooling()) return null;
    let due = [];
    try {
      due = loops.due(maxNudges);
    } catch (err) {
      logger.warn('nudge: مقدرتش أقرا الحلقات — ' + err.message);
      return null;
    }
    // الحلقة بتغلب: لو فيه حلقة مستحقة، بنسيب نقطة الكلام لمرة تانية.
    if (!due.length) {
      const point = resumeDue();
      if (!point) return null;
      return sendResume(point);
    }
    const pick = due[0];
    const text = compose(pick);
    try {
      await channels.sendMessage(pick.chat_id, text);
    } catch (err) {
      logger.warn('nudge: الإرسال فشل — ' + err.message);
      return null;
    }
    loops.markNudged(pick.id);
    markSent(now());
    logger.info(`nudge: متابعة عن الحلقة #${pick.id} (${pick.kind})`);
    return { loopId: pick.id, text };
  }

  // أول التشغيل: رسالة واحدة بالكتير، حتى لو فيه عشر حلقات مستحقة.
  let sentThisRun = false;
  async function runStart() {
    if (sentThisRun) return null;
    const res = await sendDue();
    if (res) sentThisRun = true;
    return res;
  }

  // المؤقّت: نفس المنطق، بس من غير قيد "مرة في التشغيل" — الفاصل الزمني هو اللي بيحمي.
  async function tick() {
    try {
      return await sendDue();
    } catch (err) {
      logger.warn('nudge: tick فشل — ' + err.message);
      return null;
    }
  }

  function start() {
    const every = (Number(cfg.intervalMin) || 180) * 60000;
    if (!enabled || !(every > 0)) return;
    if (timer) clearInterval(timer);
    timer = setInterval(tick, every);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { runStart, tick, start, stop, compose, cooling, lastSentAt, markSent };
}

module.exports = { createNudger };
