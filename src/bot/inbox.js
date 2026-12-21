'use strict';
// صندوق الوصول الدائم: الرسالة بتتسجل قبل ما تتعالج، وبتتقفل بعد ما تتعالج.
//
// اللي بيمسكه: تليجرام بيسلّم الرسالة مرة واحدة، والبوت كان بيحفظ مكان القراءة
// (offset) قبل ما يعالجها. لو العملية ماتت في النافذة دي — والخروج للسكون
// بيخلي ده يحصل كل مرة — الرسالة بتضيع في السكوت: مفيش رد ومفيش أثر.
//
// الحل: الصف بيتكتب الأول، ويتقفل بعد ما المعالجة تخلص. أي صف مفتوح على
// التشغيل الجاي بيتعالج تاني بدل ما يتبلع.

function save(db, channel, updateId, payload) {
  db.run(
    'INSERT INTO inbound_inbox (channel, update_id, payload_json, created_at) VALUES (?,?,?,?)',
    [String(channel), String(updateId == null ? '' : updateId), JSON.stringify(payload), new Date().toISOString()]
  );
  const row = db.get('SELECT last_insert_rowid() AS id');
  return Number((row && row.id) || 0);
}

function markHandled(db, id) {
  if (!id) return;
  db.run('UPDATE inbound_inbox SET handled_at = ? WHERE id = ?', [new Date().toISOString(), id]);
}

function pending(db, limit = 50) {
  return db.all('SELECT * FROM inbound_inbox WHERE handled_at IS NULL ORDER BY id ASC LIMIT ?', [Number(limit) || 50]);
}

// تنظيف: المعالَج القديم مابيتحفظش للأبد.
function prune(db, days = 7) {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  db.run('DELETE FROM inbound_inbox WHERE handled_at IS NOT NULL AND handled_at < ?', [cutoff]);
}

module.exports = { save, markHandled, pending, prune };
