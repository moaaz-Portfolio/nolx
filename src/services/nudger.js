'use strict';
// البوت بيفتح الكلام بنفسه — بس لما يبقى فيه سبب حقيقي.
// تشغيل واحد في Actions = ٦ ساعات، فمفيش ساعة داخلية. عشان كده:
//   ١) أول التشغيل: لو فيه حلقة مستحقة، رسالة واحدة قصيرة.
//   ٢) طول التشغيل: مؤقّت بيسأل نفس السؤال كل شوية، وبيسكت لو مفيش حاجة.
// القاعدة اللي أهم من الميزة: مفيش رسالة من غير سبب، وواحدة كل فترة طويلة بالكتير.
const now = () => new Date().toISOString();

function createNudger({ db, loops, channels, config, logger }) {
  const cfg = config.nudge || {};
  const enabled = cfg.enabled !== false;
  const cooldownMin = Number.isFinite(Number(cfg.cooldownMin)) ? Number(cfg.cooldownMin) : 240;
  const maxNudges = Number(cfg.maxNudges) || 2;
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

  // رسالة قصيرة بلهجته: إيه اللي مستني، وإيه اللي محتاجه منه.
  function compose(loop) {
    const head = loop.kind === 'question'
      ? `سألتك سؤال ولسه مستني: ${loop.summary}`
      : loop.kind === 'promise'
        ? `قلتلك إني هعمل حاجة ولسه ما خلصتهاش: ${loop.summary}`
        : `فاضل من اللي كنا فيه: ${loop.summary}`;
    const tail = loop.ask ? `\n${loop.ask}` : '\nتحب نكمل فيه؟';
    return `${head}${tail}`;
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
    if (!due.length) return null;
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

  return { runStart, tick, start, stop, compose, cooling, lastSentAt };
}

module.exports = { createNudger };
