'use strict';
// تحذيرات أعضاء الجروب: عدّاد لكل شخص في كل جروب.
//
// العدّاد ده سجل قرار عن شخص، مش إحصائية، فليه قاعدتين بيتنفذوا في الكود:
//
//   ١) التحذير اللي فشل مش بيتسجل. التسجيل بيحصل بعد ما رسالة التحذير تتبعت
//      فعلًا؛ لو الإرسال وقع، مفيش صف، فالعدّ مش بيرتفع على حاجة ما حصلتش.
//
//   ٢) الطرد بيقفل التحذيرات المفتوحة للشخص. الشخص اللي اتطرد مش بيفضل محسوب
//      كإنه لسه في الجروب؛ الصفوف بتفضل كتاريخ للقرار (status=removed)، بس
//      مش داخلة في العدّ.
//
// والتخزين في نفس قاعدة البيانات اللي فيها الجلسة، فبيفضل بعد إعادة التشغيل.
const ACTIVE = 'active';
const REMOVED = 'removed';

function createGroupWarnings({ db }) {
  const now = () => new Date().toISOString();

  function warn({ groupJid, memberJid, memberNumber, memberName, by, reason }) {
    const r = db.run(
      `INSERT INTO group_warnings (group_jid, member_jid, member_number, member_name, warned_by, reason, status, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        String(groupJid),
        String(memberJid),
        String(memberNumber || ''),
        String(memberName || ''),
        String(by || ''),
        String(reason || '').slice(0, 300),
        ACTIVE,
        now()
      ]
    );
    return r.lastInsertRowid;
  }

  function count(groupJid, memberJid) {
    const row = db.get(
      "SELECT count(*) AS n FROM group_warnings WHERE group_jid = ? AND member_jid = ? AND status = 'active'",
      [String(groupJid), String(memberJid)]
    );
    return row ? Number(row.n) : 0;
  }

  function list(groupJid, memberJid) {
    return db.all(
      "SELECT * FROM group_warnings WHERE group_jid = ? AND member_jid = ? AND status = 'active' ORDER BY id",
      [String(groupJid), String(memberJid)]
    );
  }

  // الطرد/الحظر حصل: التحذيرات المفتوحة بتتقفل. بترجع عدد الصفوف اللي اتقفلت
  // عشان اللي بينادي يعرف إن فيه تغيير حصل فعلًا.
  function closedByRemoval(groupJid, memberJid) {
    const r = db.run(
      "UPDATE group_warnings SET status = ?, closed_at = ? WHERE group_jid = ? AND member_jid = ? AND status = 'active'",
      [REMOVED, now(), String(groupJid), String(memberJid)]
    );
    return r.changes;
  }

  // تصفير بأمره: التحذيرات المفتوحة بتتقفل كـreset، والعدّ بيرجع من الأول.
  function reset(groupJid, memberJid) {
    const r = db.run(
      "UPDATE group_warnings SET status = 'reset', closed_at = ? WHERE group_jid = ? AND member_jid = ? AND status = 'active'",
      [now(), String(groupJid), String(memberJid)]
    );
    return r.changes;
  }

  // عدّ لكل واحد في الجروب، مرتب من الأعلى. ده اللي بيتقري لما يسأل.
  function summary(groupJid) {
    return db.all(
      `SELECT member_jid, member_name, member_number, count(*) AS n
       FROM group_warnings WHERE group_jid = ? AND status = 'active'
       GROUP BY member_jid ORDER BY n DESC, member_jid`,
      [String(groupJid)]
    ).map((r) => ({ jid: r.member_jid, name: r.member_name || '', number: r.member_number || '', count: Number(r.n) }));
  }

  function all(groupJid) {
    return db.all('SELECT * FROM group_warnings WHERE group_jid = ? ORDER BY id', [String(groupJid)]);
  }

  return { warn, count, list, closedByRemoval, reset, summary, all, ACTIVE, REMOVED };
}

module.exports = { createGroupWarnings, ACTIVE, REMOVED };
