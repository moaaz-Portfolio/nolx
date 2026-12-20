'use strict';
// إعدادات لكل جروب على حدة، مخزّنة في نفس قاعدة البيانات اللي فيها الجلسة.
//
// السبب إنها هنا مش في .env: صاحب البوت بيقفل حاجة ويشغّلها بكلامه، ومش معقول
// إن كل قفلة تحتاج نشر جديد. وأي إعداد بيقفل حاجة لازم يفضل مقفول بعد إعادة
// التشغيل — فلتر بيرجع لوحده بعد كراش بيمسح حاجة هو ما كانش عايزها تتمسح.
//
// وكل تغيير بيتسجل بمين عمله وامتى، عشان يبان بعدين إمتى الفلتر اتقفل.
function createGroupSettings({ db }) {
  const now = () => new Date().toISOString();

  function get(groupJid, key, fallback) {
    const row = db.get(
      'SELECT value FROM group_settings WHERE group_jid = ? AND key = ?',
      [String(groupJid), String(key)]
    );
    if (!row) return fallback;
    if (row.value === 'false') return false;
    if (row.value === 'true') return true;
    return row.value;
  }

  function set(groupJid, key, value, { by } = {}) {
    db.run(
      `INSERT INTO group_settings (group_jid, key, value, updated_by, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(group_jid, key) DO UPDATE SET value = excluded.value,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [String(groupJid), String(key), String(value), String(by || ''), now()]
    );
    return get(groupJid, key, undefined);
  }

  function all(groupJid) {
    return db.all('SELECT key, value, updated_by, updated_at FROM group_settings WHERE group_jid = ? ORDER BY key', [String(groupJid)]) || [];
  }

  return { get, set, all };
}

module.exports = { createGroupSettings };
