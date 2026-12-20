'use strict';
// نطاق المحادثات على واتساب.
//
// القناة دي جهاز مرتبط على رقم صاحبه، وواتساب بيسلّم الجهاز المرتبط *كل*
// محادثات الحساب: كل جروب، وكل شات خاص مع أي حد. يعني من غير حاجز، البوت
// شايف كل حاجة على الرقم ده.
//
// القاعدة هنا بنيوية ومقفولة عند الفشل:
//   المسموح = الجروبات اللي في القايمة + محادثة صاحبه مع نفسه (رقمه هو).
//   أي شات تاني: مفيش قراءة، مفيش كتابة، مفيش رد — حتى لو الأمر جاي منه.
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
  const groups = new Set();   // jids مسموحة
  const subjects = new Map(); // jid -> اسم الجروب (لو معروف)
  const wanted = new Set();   // أسماء جروبات لسه محتاجة تتحول لـjid
  const unresolved = new Map(); // اسم -> سبب (للّوج)

  for (const raw of ((wa.groups && wa.groups.allowlist) || [])) {
    const v = String(raw || '').trim();
    if (!v) continue;
    if (v.endsWith(GROUP_SUFFIX)) groups.add(v);
    else wanted.add(v);
  }

  const say = (action, detail) => {
    try { if (note) note(action, detail); } catch (_) {}
  };

  // الأسماء بتتحول لـjid من ميتاداتا الجروبات اللي البوت عضو فيها — من غير
  // قراءة أي رسالة. اللي مش موجود أو متكرر بيفضل مرفوض وبيتسجل سببه.
  async function resolveNames(fetchAll) {
    if (!wanted.size || typeof fetchAll !== 'function') return { resolved: 0, unresolved: [...wanted] };
    let all = {};
    try {
      all = (await fetchAll()) || {};
    } catch (err) {
      say('wa.scope_lookup_failed', String(err.message || err).slice(0, 200));
      return { resolved: 0, unresolved: [...wanted] };
    }
    const byName = new Map();
    for (const [jid, meta] of Object.entries(all)) {
      const key = normName(meta && meta.subject);
      if (!key) continue;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(jid);
    }
    let resolved = 0;
    for (const name of [...wanted]) {
      const hits = byName.get(normName(name)) || [];
      if (hits.length === 1) {
        groups.add(hits[0]);
        const subject = String((all[hits[0]] && all[hits[0]].subject) || name || '');
        if (subject) subjects.set(hits[0], subject);
        wanted.delete(name);
        unresolved.delete(name);
        resolved++;
      } else {
        unresolved.set(name, hits.length ? 'متكرر' : 'مش لاقيه');
        say('wa.scope_name_unresolved', `${name}: ${hits.length ? 'أكتر من جروب بنفس الاسم' : 'مفيش جروب بالاسم ده'}`);
      }
    }
    return { resolved, unresolved: [...wanted] };
  }

  // صاحب البوت ممكن يضيف جروب من غير ما يعيد تشغيل: الاسم بيتحول لما الجروب
  // يبقى معروف. جروب مش في القايمة بيترفض على طول.
  function allowGroup(jid, subject) {
    const v = String(jid || '');
    if (!v.endsWith(GROUP_SUFFIX)) return false;
    groups.add(v);
    if (subject) { subjects.set(v, String(subject)); wanted.delete(subject); unresolved.delete(subject); }
    return true;
  }

  // اسم الجروب للعرض والاختيار. اللي مالوش اسم معروف بيرجع فاضي، ومش بنخترع اسم.
  function subjectOf(jid) {
    return subjects.get(String(jid || '')) || '';
  }

  // الجروبات المسموحة بالاسم والـjid. الأداة اللي بتتنفذ من شات صاحبه بتقرأ
  // من هنا عشان تعرف تشتغل على أنهي جروب — مش من كلام الموديل.
  function groupList() {
    return [...groups].map((jid) => ({ jid, subject: subjectOf(jid) }));
  }

  function isAllowedJid(jid) {
    const j = String(jid || '').trim();
    if (!j) return false;
    if (j.endsWith(GROUP_SUFFIX)) return groups.has(j);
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
    get allowedGroups() { return [...groups]; },
    get pendingNames() { return [...wanted]; },
    get unresolved() { return [...unresolved.entries()]; },
    get ownerNumbers() { return [...owners]; }
  };
}

module.exports = { createChatScope, isGroupJid, bareNumber, normName, GROUP_SUFFIX, PN_SUFFIX };
