'use strict';
// بوابة الرسائل اللي البوت بيبدأها بنفسه (مش ردود).
//
// قاعدة واحدة: مفيش رسالة تطلع من غير ما تعدّي من هنا. البوابة بتقرر:
//   ١) ساعات الهدوء — مش بنكلمه وهو نايم.
//   ٢) ضغط الرسائل — مفيش رسالتين ورا بعض، وعدد محدود في اليوم.
//
// البوابة دي هي نقطة الوصل: أي طبقة تانية (threads/waits) عندها قواعد
// هدوء وضغط بتتحط هنا بـsetPolicy، والباقي في الكود بيسأل نفس السؤال.
// مفيش مسار إرسال بيتخطاها.
const DEFAULT_TZ = 'Africa/Cairo';

function createOutbound({ db, config = {}, logger = null, clock = () => new Date() }) {
  const cfg = config.outbound || {};
  const enabled = cfg.enabled !== false;
  const tz = cfg.timezone || DEFAULT_TZ;
  const quietStart = Number(cfg.quietStart);
  const quietEnd = Number(cfg.quietEnd);
  const quietOn = cfg.quietHours !== false && Number.isFinite(quietStart) && Number.isFinite(quietEnd) && quietStart !== quietEnd;
  const minGapMin = Math.max(0, Number(cfg.minGapMin) || 0);
  const maxPerDay = Math.max(0, Number(cfg.maxPerDay) || 0);
  let policy = null;

  const nowIso = () => clock().toISOString();

  // ساعة صاحبه، مش ساعة السيرفر
  function localHour(date = clock()) {
    try {
      return Number(new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, hour: '2-digit', hour12: false
      }).format(date));
    } catch (_) {
      return date.getHours();
    }
  }

  function inQuietHours(date = clock()) {
    if (!quietOn) return false;
    const h = localHour(date);
    return quietStart < quietEnd ? (h >= quietStart && h < quietEnd) : (h >= quietStart || h < quietEnd);
  }

  function lastSentAt(chatId) {
    const row = db.get("SELECT v FROM sessions WHERE k = ?", [`outbound:last:${String(chatId)}`]);
    return row ? row.v : null;
  }

  function sentInLastDay(chatId) {
    const since = new Date(clock().getTime() - 24 * 3600000).toISOString();
    const row = db.get(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'outbound.sent' AND detail = ? AND ts >= ?",
      [String(chatId), since]
    );
    return Number(row && row.n) || 0;
  }

  // قرار البوابة. أي طبقة تانية بتقدر تحل محل القرار ده من غير ما نلمس المُرسل.
  function allow({ chatId = null, kind = 'nudge', urgent = false, at = null } = {}) {
    if (!enabled) return { ok: true, reason: 'disabled' };
    if (policy) {
      try {
        const custom = policy({ chatId, kind, urgent, at: at || clock(), base: baseDecision });
        if (custom && typeof custom.ok === 'boolean') return custom;
      } catch (err) {
        if (logger) logger.warn('outbound: السياسة المخصصة وقعت — ' + err.message);
      }
    }
    return baseDecision({ chatId, kind, urgent, at: at || clock() });
  }

  function baseDecision({ chatId = null, urgent = false, at = null } = {}) {
    const when = at || clock();
    // المستعجل (حاجة هتضيع لو استنت) بيعدّي الهدوء، بس مش ضغط الرسائل.
    if (!urgent && inQuietHours(when)) {
      return { ok: false, reason: 'quiet_hours', until: nextOpenHour(when) };
    }
    if (chatId) {
      const last = lastSentAt(chatId);
      if (minGapMin > 0 && last) {
        const gapMs = when.getTime() - Date.parse(last);
        if (Number.isFinite(gapMs) && gapMs >= 0 && gapMs < minGapMin * 60000) {
          return { ok: false, reason: 'too_soon', until: new Date(Date.parse(last) + minGapMin * 60000).toISOString() };
        }
      }
      if (maxPerDay > 0 && sentInLastDay(chatId) >= maxPerDay) {
        return { ok: false, reason: 'daily_cap' };
      }
    }
    return { ok: true, reason: 'ok' };
  }

  function nextOpenHour(date) {
    const d = new Date(date.getTime());
    d.setMinutes(0, 0, 0);
    for (let i = 0; i < 24; i++) {
      d.setHours(d.getHours() + 1);
      if (!inQuietHours(d)) return d.toISOString();
    }
    return null;
  }

  // بعد إرسال ناجح: بنسجل الوقت والعدد. التسجيل على القاعدة عشان يعدّي
  // إعادة التشغيل — الجولة الجديدة مش بتنسى إن البوت كلمه من ساعة.
  function markSent(chatId, kind = 'nudge') {
    const ts = nowIso();
    db.run("INSERT INTO sessions (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      [`outbound:last:${String(chatId)}`, ts]);
    try {
      db.run("INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)",
        [null, 'system', 'outbound.sent', String(chatId), ts]);
    } catch (_) {}
    return ts;
  }

  // طبقة تانية (threads/waits) بتاخد القرار: بترجع {ok, reason}.
  function setPolicy(fn) {
    policy = typeof fn === 'function' ? fn : null;
  }

  return { allow, markSent, inQuietHours, localHour, setPolicy, lastSentAt, sentInLastDay, quietOn, minGapMin, maxPerDay };
}

module.exports = { createOutbound };
