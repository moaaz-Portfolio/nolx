'use strict';
// البوت بيفتح الكلام بنفسه — بس لما يبقى فيه سبب حقيقي، ومرة واحدة.
// تشغيل واحد في Actions = ٦ ساعات، فمفيش ساعة داخلية. عشان كده:
//   ١) أول التشغيل: لو فيه نتيجة مستحقة، رسالة واحدة قصيرة.
//   ٢) طول التشغيل: مؤقّت بيسأل نفس السؤال كل شوية، وبيسكت لو مفيش حاجة.
//
// اللي بيتغير عن الأول: مين المستحق مش "الأقدم"، ده اللي درجته أعلى (شغلنا
// قبل اللي مستني برّه، والعواقب الكبيرة قبل الصغيرة)، والرسالة بتعدّي من
// بوابة الإرسال (ساعات الهدوء + ضغط الرسائل) قبل ما تطلع.
//
// القاعدة اللي أهم من الميزة: مفيش رسالة من غير سبب، وواحدة كل فترة طويلة
// بالكتير، واللي مردش عليه مبيتسألش تالت.
const copy = require('../bot/copy');

const now = () => new Date().toISOString();

function createNudger({ db, loops, outcomes = null, resume, channels, config, logger, outbound = null }) {
  const cfg = config.nudge || {};
  const enabled = cfg.enabled !== false;
  const cooldownMin = Number.isFinite(Number(cfg.cooldownMin)) ? Number(cfg.cooldownMin) : 240;
  const maxNudges = Number(cfg.maxNudges) || 2;
  // المخزن الجديد لو موجود، وإلا الحلقات (اللي بقت واجهة على نفس المخزن).
  const store = outcomes || (loops && loops.store) || null;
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
  function compose(row) {
    const attempt = Number(row.nudges || 0) + 1;
    const title = row.title || row.summary || '';
    const kind = row.kind || 'unfinished';
    const body = kind === 'question'
      ? copy.nudge.question({ summary: title, attempt })
      : kind === 'promise'
        ? copy.nudge.promise({ summary: title })
        : kind === 'idea'
          ? copy.nudge.idea({ title })
          : kind === 'request'
            ? copy.nudge.request({ title, attempt })
            : copy.nudge.unfinished({ summary: title });
    const tail = row.ask ? `\n${row.ask}` : '';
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
    const gate = outbound ? outbound.allow({ chatId: point.chat_id, kind: 'resume' }) : { ok: true };
    if (!gate.ok) {
      logger.info(`nudge: الرسالة اتأجلت (${gate.reason}) — مش هبعت دلوقتي`);
      return null;
    }
    const text = copy.nudge.resume({ line: point.line, attempt: 1 });
    try {
      await channels.sendMessage(point.chat_id, text);
    } catch (err) {
      logger.warn('nudge: الإرسال فشل — ' + err.message);
      return null;
    }
    resume.markNudged(point.chat_id);
    markSent(now());
    if (outbound) outbound.markSent(point.chat_id, 'resume');
    logger.info(`nudge: رجعت لنقطة الكلام في ${point.chat_id}`);
    return { resumeChat: point.chat_id, text };
  }

  // المستحق: اللي وقته جه ولسه مفتوح، مرتب بالأولوية. اللي مستني برّه
  // مبنبعتش عنه رسالة — بيتشوف لما يتغير حاجة برّه.
  function candidates() {
    let rows = [];
    try {
      rows = store ? store.due(maxNudges) : loops.due(maxNudges);
    } catch (err) {
      logger.warn('nudge: مقدرتش أقرا النتائج — ' + err.message);
      return [];
    }
    return rows.filter((row) => row.owner !== 'world');
  }

  // اللب: بيسأل لو فيه نتيجة مستحقة ويبعت واحدة. مفيش حاجة = مفيش رسالة.
  async function sendDue() {
    if (!enabled) return null;
    if (cooling()) return null;
    const due = candidates();
    // النتيجة بتغلب: لو فيه حاجة مستحقة، بنسيب نقطة الكلام لمرة تانية.
    if (!due.length) {
      const point = resumeDue();
      if (!point) return null;
      return sendResume(point);
    }
    const pick = due[0];
    if (outbound) {
      const gate = outbound.allow({ chatId: pick.chat_id, kind: pick.kind, urgent: pick.stakes === 'high' });
      if (!gate.ok) {
        // مؤجّل، مش مسكوت عنه: وقت النظرة بيتحرك لبكرة، والنتيجة تفضل مفتوحة.
        logger.info(`nudge: مؤجّل (${gate.reason}) — #${pick.id} مستنية`);
        return null;
      }
    }
    const text = compose(pick);
    try {
      await channels.sendMessage(pick.chat_id, text);
    } catch (err) {
      logger.warn('nudge: الإرسال فشل — ' + err.message);
      return null;
    }
    if (store) store.nudge(pick.id, { asked: pick.kind !== 'idea' });
    else loops.markNudged(pick.id);
    markSent(now());
    if (outbound) outbound.markSent(pick.chat_id, pick.kind);
    logger.info(`nudge: متابعة عن #${pick.id} (${pick.kind}/${pick.owner})`);
    return { loopId: pick.id, text };
  }

  // أول التشغيل: رسالة واحدة بالكتير، حتى لو فيه عشر حاجات مستحقة.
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

  return { runStart, tick, start, stop, compose, cooling, lastSentAt, markSent, candidates };
}

module.exports = { createNudger };
