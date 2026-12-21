'use strict';
// عدّاد فحص الصور: كم صورة اتفحصت فعلاً، وكم فحص فشل (العامل وقع أو اتأخر).
//
// الفشل هنا مش تفصيلة: الفلتر لما يفشل الصورة بتعدي زي ما هي، فلو الفشل
// متسجلش، الفلتر بيبقى ميت من غير ما حد يعرف. العدّاد بيوم بصاحبه (توقيت
// القاهرة، مش توقيت السيرفر) وبيتقري مرة في اليوم في سطر واحد.
const TZ = 'Africa/Cairo';

function createImageStats({ db, timeZone = TZ } = {}) {
  const day = (when = new Date()) => {
    // en-CA بيرجّع YYYY-MM-DD، وده المفتاح اللي بيتخزن.
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return fmt.format(when instanceof Date ? when : new Date(when));
  };

  function bump(field, when = new Date()) {
    const col = field === 'failed' ? 'failed' : 'scanned';
    const d = day(when);
    db.run(
      `INSERT INTO image_scan_stats (day, ${col}) VALUES (?, 1)
       ON CONFLICT(day) DO UPDATE SET ${col} = ${col} + 1`,
      [d]
    );
    return get(d);
  }

  function get(d) {
    const row = db.get('SELECT day, scanned, failed, reported_at FROM image_scan_stats WHERE day = ?', [String(d)]);
    if (!row) return { day: String(d), scanned: 0, failed: 0, reported_at: null };
    return { ...row, scanned: Number(row.scanned || 0), failed: Number(row.failed || 0) };
  }

  // الأيام اللي عدّت ولسه ما اتبلّغتش. النهاردة نفسه مش داخل: بنبلّغ عن يوم
  // كامل، مش عن نص يوم.
  function dueBefore(today = day()) {
    return (db.all(
      'SELECT day, scanned, failed, reported_at FROM image_scan_stats WHERE day < ? AND reported_at IS NULL ORDER BY day',
      [String(today)]
    ) || []).map((r) => ({ ...r, scanned: Number(r.scanned || 0), failed: Number(r.failed || 0) }));
  }

  function markReported(d, at = new Date().toISOString()) {
    db.run('UPDATE image_scan_stats SET reported_at = ? WHERE day = ?', [at, String(d)]);
  }

  return { bump, get, dueBefore, markReported, day };
}

module.exports = { createImageStats };
