'use strict';
// خروج عند السكون: البوت بيتشغّل يدوي وقت التطوير، فمش معقول يفضل ماسك
// runner وهو مش مستخدم.
//
// اللي بيمسكه:
// - أي رسالة داخلة من أي قناة بتصفّر العدّاد. العدّاد بيتحرك من مسار الوصول
//   المشترك (onInbound) مش من حلقة قناة واحدة — قبل كده واتساب ماكانش بيلمس
//   العدّاد خالص، فمحادثة واتساب كانت بتقفل البوت وهي شغالة.
// - مابيقفلش وفيه مهمة أو شغل مفتوح.
// - مابيقفلش قبل تذكير مستحق جوه النافذة، لأن التذكيرات بتتنفذ جوه العملية.
// - الخروج بيمشي على نفس مسار الإغلاق العادي (حفظ وتحقّق) وبيسيب سطر واحد.

function startIdleExit({ db, logger, shutdown, minutes = 5, tickMs = 60000, now = () => Date.now() }) {
  const limitMs = Number(minutes) * 60000;
  let lastInboundAt = now();
  let fired = false;

  function busy() {
    const tasks = Number((db.get("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('running','waiting','paused','blocked','interrupted')") || {}).n || 0);
    const jobs = Number((db.get("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running','waiting_on_user','blocked')") || {}).n || 0);
    return tasks + jobs;
  }

  function dueSoon() {
    const row = db.get(
      "SELECT COUNT(*) AS n FROM scheduled_tasks WHERE status = 'pending' AND run_at <= ?",
      [new Date(now() + limitMs).toISOString()]
    );
    return Number((row || {}).n || 0);
  }

  function check() {
    if (fired) return false;
    if (now() - lastInboundAt < limitMs) return false;
    try {
      if (busy()) return false;
      if (dueSoon()) return false;
    } catch (_) {
      return false;
    }
    fired = true;
    try {
      logger.info(`خرجت للسكون: مفيش رسالة بقالي ${minutes} دقيقة — بحفظ الحالة وبقفل`);
    } catch (_) { /* اللوج مش سبب يمنع الخروج */ }
    Promise.resolve()
      .then(() => shutdown())
      .catch(() => { try { process.exit(0); } catch (_) {} });
    return true;
  }

  const timer = setInterval(check, tickMs);
  if (timer.unref) timer.unref();

  return {
    timer,
    check,
    touch() { lastInboundAt = now(); },
    idleMs() { return now() - lastInboundAt; },
    stop() { clearInterval(timer); }
  };
}

module.exports = { startIdleExit };
