'use strict';
// مين يحق له يأمر البوت في الجروب، وإيه اللي لازم يتأكد قبل ما يتنفذ.
//
// القاعدة اللي صاحب البوت قالها بنفسه: "لو أي حد في الجروب يكتب اطرد فلان
// وهيطرد، يبقى أي عضو عنده سلطة على الجروب". فالقرار هنا بنيوي: أرقام
// مكتوبة، مش رتبة ولا كلام ولا ثقة في حد. رقم مش في القايمة = مفيش أمر
// خالص، ولا حتى سؤال للموديل.
//
// وكل فعل بيشيل أو بيقيّد شخص (طرد/حظر/تقييد) بيسأل صاحبه الأول افتراضيًا.
// الاستثناء الوحيد إنه يقول بالنص إنه مش عايز سؤال: WA_GROUP_AUTO=1.
// السؤال نفسه بيتبعت للجروب، والرد بيتقري بالموديل مش بكلمة في قايمة —
// والقرار بيرجع لنفس الرقم اللي أمر، مش لأي حد في الجروب.
const ACTIONS = {
  kick: { risk: 3, person: true, verb: 'طرد' },
  // ban = طرد من الجروب + حظر الرقم في نفس الوقت (الاتنين مع بعض).
  ban: { risk: 3, person: true, verb: 'طرد وحظر' },
  restrict: { risk: 3, person: true, verb: 'تقييد' },
  // block = حظر على مستوى الحساب بس: الشخص المبحوح مبيعدرش يبعت للبوت في
  // الخاص. ده مش بيشيله من الجروب ولا بيمس عضويته.
  block: { risk: 3, person: true, verb: 'حظر' },
  // فك الحظر: تصليح، مش إيداء — بيتنفذ بأمر صاحبه من غير سؤال تاني.
  unblock: { risk: 2, person: false, verb: 'فك الحظر' },
  // تحذير: قرار مسجل عن شخص، مش فعل عليه. بيتنفذ بأمر صاحب البوت من غير سؤال،
  // والعدّاد هو اللي بيفتح الطرد بعد كده.
  warn: { risk: 2, person: false, verb: 'تحذير' },
  // قراءة العدّ: مش فعل، بس بيتطلب بأمره.
  warnings: { risk: 1, person: false, verb: 'عرض التحذيرات' },
  // تصفير التحذيرات: قرار منه، مش تصليح تلقائي.
  reset_warn: { risk: 2, person: false, verb: 'تصفير التحذيرات' },
  // تغيير الجروب نفسه: دي أخطر حاجة تتغلط في الجروب الغلط، فتأكيد دايمًا
  // والتأكيد بيسمّي الجروب.
  subject: { risk: 3, person: true, verb: 'تغيير اسم الجروب' },
  description: { risk: 3, person: true, verb: 'تغيير وصف الجروب' },
  photo: { risk: 3, person: true, verb: 'تغيير صورة الجروب' },
  announce: { risk: 3, person: true, verb: 'قفل الكتابة للأدمن' },
  open_group: { risk: 3, person: true, verb: 'فتح الكتابة للكل' },
  approve_join: { risk: 3, person: true, verb: 'قبول طلب انضمام' },
  reject_join: { risk: 3, person: true, verb: 'رفض طلب انضمام' },
  add: { risk: 3, person: true, verb: 'إضافة عضو' },
  // رجوع آخر واحد اطرد من فلتر الصور: تصليح غلطة الفلتر، مش فعل على حد.
  // زي فك الحظر — بيتنفذ بأمره من غير سؤال تاني، وبيتسجل.
  restore: { risk: 2, person: false, verb: 'رجوع آخر طرد من فلتر الصور' },
  // قراءة اللينك والطلبات مش فعل، بس اللينك باب دخول فبيتبعت للخاص بس.
  invite_link: { risk: 1, person: false, verb: 'عرض لينك الدعوة' },
  join_requests: { risk: 1, person: false, verb: 'عرض طلبات الانضمام' },
  delete: { risk: 2, person: false, verb: 'مسح رسالة' },
  pin: { risk: 2, person: false, verb: 'تثبيت رسالة' },
  // تصفير لينك الدعوة مش فعل على شخص، بس هو اللي بيخلي الطرد يسد الباب:
  // واتساب مفيش فيه حظر من الجروب، واللينك القديم بيفضل شغال بعد الطرد.
  revoke: { risk: 3, person: false, verb: 'تصفير لينك الدعوة' },
  mention: { risk: 1, person: false, verb: 'منشن' },
  // فلتر الشتيمة: مفتاح لكل جروب. قفله مش فعل على حد، فمفيش تأكيد قبله —
  // بس بيتسجل زي أي تغيير، عشان يبان إمتى اتقفل.
  profanity_off: { risk: 2, person: false, verb: 'قفل فلتر الشتيمة' },
  profanity_on: { risk: 2, person: false, verb: 'تشغيل فلتر الشتيمة' },
  profanity_status: { risk: 1, person: false, verb: 'حالة فلتر الشتيمة' },
  // قراءة رسايل عضو: مش فعل عليه، بس قراءة في كلامه. بتتطلب موافقة صريحة
  // على الشخص ده والسؤال ده، والموافقة مبتتخزنش كإذن دايم.
  read_member: { risk: 2, person: false, verb: 'قراءة رسايل عضو' }
};

function digits(v) {
  return String(v == null ? '' : v).replace(/[^0-9]/g, '');
}

function createGroupAuthority({ config, logger }) {
  const wa = (config && config.whatsapp) || {};
  const g = wa.groups || {};
  const owners = (wa.ownerNumbers || []).map(digits).filter(Boolean);
  const commanders = (g.commanders || []).map(digits).filter(Boolean);
  const byGroup = {};
  for (const [jid, list] of Object.entries(g.byGroup || {})) {
    byGroup[String(jid)] = (list || []).map(digits).filter(Boolean);
  }
  const auto = g.auto === true;
  const confirm = g.confirm !== false && !auto;

  function numbersFor(groupJid) {
    const extra = byGroup[String(groupJid || '')] || [];
    return new Set([...owners, ...commanders, ...extra]);
  }

  function isOwner(senderNumber) {
    const n = digits(senderNumber);
    return !!n && owners.includes(n);
  }

  function isCommander({ groupJid, senderNumber }) {
    const n = digits(senderNumber);
    if (!n) return false;
    return numbersFor(groupJid).has(n);
  }

  function decide({ groupJid, senderNumber, action }) {
    const a = ACTIONS[String(action || '')];
    if (!a) return { allowed: false, reason: 'unknown_action' };
    if (!isCommander({ groupJid, senderNumber })) return { allowed: false, reason: 'not_commander' };
    return {
      allowed: true,
      needsConfirmation: a.person ? confirm : false,
      risk: a.risk,
      verb: a.verb,
      // التأكيد بيتطلب من نفس الرقم؛ ولو الإعدادات بتقول مفيش تأكيد، بنسجّل
      // إن ده كان قرار صاحبه مش سهو مننا.
      auto: a.person ? auto : false
    };
  }

  return {
    ACTIONS,
    isOwner,
    isCommander,
    numbersFor,
    decide,
    get auto() { return auto; },
    get confirm() { return confirm; },
    get commanders() { return [...new Set([...owners, ...commanders])]; },
    get perGroup() { return byGroup; }
  };
}

module.exports = { createGroupAuthority, ACTIONS, digits };
