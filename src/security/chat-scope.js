'use strict';
// نطاق المحادثات على واتساب.
//
// القناة دي جهاز مرتبط على رقم صاحبه، وواتساب بيسلّم الجهاز المرتبط *كل*
// محادثات الحساب: كل جروب، وكل شات خاص مع أي حد. يعني من غير حاجز، البوت
// شايف كل حاجة على الرقم ده.
//
// القاعدة هنا بنيوية ومقفولة عند الفشل:
//   المسموح = أي جروب (@g.us) مش في قايمة المنع + محادثة صاحبه مع نفسه (رقمه هو).
//   أي شات تاني: مفيش قراءة، مفيش كتابة، مفيش رد — حتى لو الأمر جاي منه.
//
// الجروبات مفتوحة بالقصد: قرار صاحبه إن البوت يشتغل في أي جروب هو فيه، مش في
// جروب مسمّى. المنع هو الاستثناء: WA_GROUP_BLOCKLIST فيها jid أو اسم جروب،
// والفاضي معناه مفيش منع. الجروب الممنوع بيترفض هنا قبل أي قراءة أو رد — وده
// اللي بيسكّت جروب واحد من غير ما يتلمس الباقي.
//
// ده مش تعليمة في البرومبت. البرومبت الموديل بيقراه؛ الحاجز ده بيتنفذ قبل ما
// الرسالة توصل للموديل أصلاً، وقبل أي readMessages، وقبل أي sendMessage.
// ولو حصل خطأ في التقييم، النتيجة "مش مسموح" مش "مسموح".
const GROUP_SUFFIX = '@g.us';
const PN_SUFFIX = '@s.whatsapp.net';

function bareNumber(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function isGroupJid(jid) {
  return String(jid || '').endsWith(GROUP_SUFFIX);
}

// اسم الجروب للمقارنة: مسافات مضغوطة، وحروف صغيرة. عربي وإنجليزي زي ما هو.
function normName(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function createChatScope({ config, logger, note }) {
  const wa = (config && config.whatsapp) || {};
  const owners = new Set((wa.ownerNumbers || []).map((n) => String(n).replace(/[^0-9]/g, '')).filter(Boolean));
  const blocked = new Set();       // jids ممنوعة
  const blockedNames = new Set();  // أسماء جروبات ممنوعة (بتتحول لـjid من الميتاداتا)
  const known = new Map();         // jid -> اسم الجروب (من ميتاداتا الجروبات)
  const unresolved = new Map();    // اسم منع -> سبب (للّوج)

  for (const raw of ((wa.groups && wa.groups.blocklist) || [])) {
    const v = String(raw || '').trim();
    if (!v) continue;
    if (v.endsWith(GROUP_SUFFIX)) blocked.add(v);
    else blockedNames.add(normName(v));
  }

  const say = (action, detail) => {
    try { if (note) note(action, detail); } catch (_) {}
  };

  // ميتاداتا الجروبات: بتتقرا مرة عند الاتصال، من غير قراءة أي رسالة. منها
  // بنعرف اسم كل جروب (للاختيار في الأداة) وبنحوّل أسماء المنع لـjid.
  async function resolveNames(fetchAll) {
    if (typeof fetchAll !== 'function') return { resolved: 0, unresolved: [...blockedNames] };
    let all = {};
    try {
      all = (await fetchAll()) || {};
    } catch (err) {
      say('wa.scope_lookup_failed', String(err.message || err).slice(0, 200));
      return { resolved: 0, unresolved: [...blockedNames] };
    }
    let seen = 0;
    for (const [jid, meta] of Object.entries(all)) {
      const v = String(jid || '');
      if (!v.endsWith(GROUP_SUFFIX)) continue;
      seen++;
      const subject = String((meta && meta.subject) || '');
      known.set(v, subject);
      if (subject && blockedNames.has(normName(subject))) {
        blocked.add(v);
        unresolved.delete(normName(subject));
      }
    }
    // اسم منع مالوش جروب مطابق: بيفضل ممنوع بالاسم لو الأسماء بتوصل مع الرسالة.
    for (const name of blockedNames) {
      const matched = [...blocked].some((j) => normName(known.get(j)) === name);
      if (!matched && !unresolved.has(name)) {
        unresolved.set(name, 'مش لاقيه');
        say('wa.scope_block_unresolved', `${name}: مفيش جروب بالاسم ده`);
      }
    }
    return { resolved: seen, unresolved: [...unresolved.keys()] };
  }

  // فك منع جروب واحد وانت شغال، من غير إعادة تشغيل، وتسجيل اسمه.
  function allowGroup(jid, subject) {
    const v = String(jid || '');
    if (!v.endsWith(GROUP_SUFFIX)) return false;
    blocked.delete(v);
    known.set(v, String(subject || known.get(v) || ''));
    return true;
  }

  // اسم الجروب للعرض والاختيار. اللي مالوش اسم معروف بيرجع فاضي، ومش بنخترع اسم.
  function subjectOf(jid) {
    return known.get(String(jid || '')) || '';
  }

  // الجروبات اللي البوت عضو فيها ومش ممنوعة. الأداة اللي بتتنفذ من شات صاحبه
  // بتقرأ من هنا عشان تعرف تشتغل على أنهي جروب — مش من كلام الموديل.
  function groupList() {
    return [...known.keys()].filter((jid) => !isBlocked(jid)).map((jid) => ({ jid, subject: subjectOf(jid) }));
  }

  // الجروب ممنوع بالjid أو باسمه. الاسم بيغطي الجروب حتى قبل ما الميتاداتا توصل.
  function isBlocked(jid) {
    const j = String(jid || '');
    if (blocked.has(j)) return true;
    const subject = known.get(j);
    return !!subject && blockedNames.has(normName(subject));
  }

  function isAllowedJid(jid) {
    const j = String(jid || '').trim();
    if (!j) return false;
    if (j.endsWith(GROUP_SUFFIX)) return !isBlocked(j);
    // الشات الخاص الوحيد المسموح هو شات صاحبه مع نفسه: الرقم بتاعه هو رقم البوت.
    if (j.endsWith(PN_SUFFIX)) {
      const n = bareNumber(j);
      return !!n && owners.has(n);
    }
    // @lid و @broadcast و @newsletter: مش معروفين = مرفوضين.
    return false;
  }

  function assertAllowed(jid, action = 'read') {
    if (isAllowedJid(jid)) return true;
    const err = new Error('الشات ده برّه النطاق المسموح');
    err.code = 'CHAT_NOT_ALLOWED';
    err.jid = String(jid || '');
    say('wa.out_of_scope', `${action} ${String(jid || '').slice(0, 60)}`);
    throw err;
  }

  return {
    isAllowedJid,
    assertAllowed,
    allowGroup,
    resolveNames,
    isGroupJid,
    bareNumber,
    normName,
    subjectOf,
    groupList,
    isBlocked,
    get allowedGroups() { return [...known.keys()].filter((jid) => !isBlocked(jid)); },
    get pendingNames() { return []; },
    get unresolved() { return [...unresolved.entries()]; },
    get ownerNumbers() { return [...owners]; }
  };
}

module.exports = { createChatScope, isGroupJid, bareNumber, normName, GROUP_SUFFIX, PN_SUFFIX };
