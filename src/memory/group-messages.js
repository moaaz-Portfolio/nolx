'use strict';
// ذاكرة الجروب: آخر الرسايل اللي البوت شافها، لكل جروب على حدة.
//
// حدود مقصودة:
//   - سقف، مش كل حاجة. السقف في الإعدادات (WA_GROUP_MEMORY_CAP، الافتراضي ٥٠٠
//     رسالة لكل جروب)، والأقدم بيتشال لما السقف يتعدى.
//   - البوت بيحفظ اللي وصله وهو شغال بس. اللي فات قبل التشغيل مش موجود، والرد
//     بيقول كده بصراحة بدل ما يخترع ملخص لرسايل ما شفهاش.
//   - المخزن مفصول بالجروب: القراءة بتتم بالجروب اللي السؤال جاي منه، ومفيش
//     استعلام بيعدي على أكتر من جروب.
//   - المخزن مش بيتبعت لحتة، ومش بيظهر في رد بيروح للجروب: القراءة بتتطلب
//     بموافقة صاحب البوت، والرد بيروحله هو في الخاص.
const DEFAULT_CAP = 500;

function createGroupMessages({ db, cap = DEFAULT_CAP }) {
  const limit = Number(cap) > 0 ? Number(cap) : DEFAULT_CAP;
  const now = () => new Date().toISOString();

  function record({ groupJid, messageId, senderJid, senderNumber, senderName, text, replyToId, replyToSender, ts }) {
    const body = String(text == null ? '' : text).trim();
    if (!groupJid || !senderJid || !body) return null;
    const r = db.run(
      `INSERT INTO group_messages (group_jid, message_id, sender_jid, sender_number, sender_name, text, reply_to_id, reply_to_sender, ts)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        String(groupJid), String(messageId || ''), String(senderJid), String(senderNumber || ''),
        String(senderName || ''), body.slice(0, 2000), String(replyToId || ''), String(replyToSender || ''),
        ts || now()
      ]
    );
    // السقف: الأقدم بيمشي الأول، عشان الجدول ميكبرش من غير حدود.
    try {
      db.run(
        `DELETE FROM group_messages WHERE group_jid = ? AND id NOT IN
         (SELECT id FROM group_messages WHERE group_jid = ? ORDER BY id DESC LIMIT ?)`,
        [String(groupJid), String(groupJid), limit]
      );
    } catch (_) {}
    return r.lastInsertRowid;
  }

  // رسايل شخص واحد في جروب واحد. المطابقة بالحساب أو بالرقم، مش بالاسم:
  // الاسم اللي بيكتبه صاحبه مش دليل هو مين.
  function recent({ groupJid, senderJid, senderNumber, limit: take = 30 }) {
    if (!groupJid) return [];
    const n = Math.min(Math.max(Number(take) || 30, 1), 100);
    const rows = db.all(
      `SELECT sender_jid, sender_number, sender_name, text, ts FROM group_messages
       WHERE group_jid = ? AND (sender_jid = ? OR (? <> '' AND sender_number = ?))
       ORDER BY id DESC LIMIT ?`,
      [String(groupJid), String(senderJid || ''), String(senderNumber || ''), String(senderNumber || ''), n]
    ) || [];
    return rows.reverse();
  }

  // المحادثة نفسها: آخر رسايل الجروب بالترتيب، كل واحدة بمين قالها وردّ على
  // مين. دي اللي بتتقري عشان السؤال «كلام فلان صح؟» — مش رسالة معزولة، لأن
  // الحكم بيتغير حسب اللي كان بيرد عليه.
  function conversation({ groupJid, limit: take = 100 }) {
    if (!groupJid) return [];
    const n = Math.min(Math.max(Number(take) || 100, 1), 200);
    const rows = db.all(
      `SELECT message_id, sender_jid, sender_number, sender_name, text, reply_to_id, reply_to_sender, ts
       FROM group_messages WHERE group_jid = ? ORDER BY id DESC LIMIT ?`,
      [String(groupJid), n]
    ) || [];
    return rows.reverse();
  }

  function count(groupJid) {
    const row = db.get('SELECT count(*) AS n FROM group_messages WHERE group_jid = ?', [String(groupJid)]);
    return (row && row.n) || 0;
  }

  return { record, recent, conversation, count, cap: limit };
}

module.exports = { createGroupMessages };
