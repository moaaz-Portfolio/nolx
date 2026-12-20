'use strict';
// أوامر جروب واتساب من شات صاحب البوت.
//
// الأداة دي بتتنفذ على الجروب اللي في القايمة المسموحة بس. الجروب نفسه مش
// بييجي من كلام الموديل: لو فيه جروب واحد مسجل بنستخدمه، ولو فيه أكتر بنسأل.
// ولو مفيش جروب مسجل، مفيش تنفيذ.
//
// الحاجزين اللي بيحكموا:
//   ١) الشات اللي الأداة بتتنفذ منه لازم يكون شات صاحب البوت نفسه (رقمه هو)،
//      مش جروب ولا شات حد تاني. رسالة جوه الجروب عمرها ما بتوصل هنا: مسار
//      أوامر الجروب هو اللي بياخدها، وهو اللي بيقرا رقم اللي كتب الأول.
//   ٢) الطرد وتصفير لينك الدعوة خطر 3، فبوابة الموافقة بتسأل صاحب البوت قبل
//      التنفيذ. ده تأكيد بنيوي في البوت، مش جملة في البرومبت.
//
// وواتساب مفيش فيه "حظر من الجروب" زي ما الناس فاهمة: الطرد لوحده بيسيب لينك
// الدعوة شغال، واللي اتطرد بيرجع بنفس اللينك. عشان كده الطرد مع تصفير اللينك
// هو اللي بيقفل الباب فعلاً، والأداة بتقول كده بصراحة بدل ما تدّعي حظر.
const copy = require('../bot/copy');

const ACTIONS = [
  'remove', 'mention', 'reset_link', 'block', 'unblock', 'warn', 'warnings', 'reset_warnings',
  'subject', 'description', 'photo', 'announce', 'open_group',
  'join_requests', 'approve_join', 'reject_join', 'add', 'invite_link',
  // مفتاح فلتر الشتيمة: لكل جروب، ومش فعل على حد فمفيش تأكيد قبله.
  'profanity_off', 'profanity_on', 'profanity_status'
];

function deps(ctx) {
  const wa = (ctx.config && ctx.config.whatsapp) || {};
  const g = wa.groups || {};
  const d = ctx.whatsappGroups;
  if (!g.enabled) return { error: 'أوامر الجروب مقفولة في الإعدادات، فمفيش حاجة هتتنفذ.' };
  if (!d || !d.api || !d.scope || !d.authority) return { error: copy.services.groupNoSocket };

  const chatId = String(ctx.chatId || '');
  const jid = chatId.startsWith('wa:') ? chatId.slice(3) : '';
  const scope = d.scope;
  // الحاجز الأول: من شات صاحب البوت بس، ومش من جوه الجروب.
  if (!jid || scope.isGroupJid(jid) || !scope.isAllowedJid(jid)) {
    return { error: copy.services.groupWrongChat };
  }
  if (!d.authority.isOwner(scope.bareNumber(jid))) {
    return { error: copy.services.groupWrongChat };
  }

  const list = scope.groupList();
  if (!list.length) return { error: copy.services.groupNoGroup };
  const wanted = String(ctx.argsGroup || '').trim();
  let group = null;
  if (wanted) {
    group = list.find((x) => x.jid === wanted)
      || list.find((x) => x.subject && scope.normName(x.subject) === scope.normName(wanted))
      || list.find((x) => x.subject && scope.normName(x.subject).includes(scope.normName(wanted)));
  } else if (list.length === 1) {
    group = list[0];
  }
  if (!group) {
    return { error: copy.services.groupManyGroups({ groups: list.map((x) => x.subject || x.jid) }) };
  }
  return {
    api: d.api,
    commands: d.commands || null,
    groupJid: group.jid,
    groupName: group.subject || group.jid,
    senderNumber: scope.bareNumber(jid)
  };
}

async function removeTarget(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  let res;
  try {
    res = await d.api.kick(d.groupJid, target);
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', action: 'remove', candidates: err.candidates || null });
  }
  const who = (res && res.target && (res.target.name || res.target.number)) || 'العضو';
  const lines = [`طردت ${who} من ${d.groupName}.`];
  if (args.revoke_link === true) {
    try {
      const rev = await d.api.revokeInvite(d.groupJid);
      lines.push(rev && rev.revoked
        ? 'ولينك الدعوة القديم اتصفّر، فمش هيرجع بيه.'
        : 'بس لينك الدعوة ماتصفّرش.');
    } catch (err) {
      lines.push(`بس تصفير لينك الدعوة فشل (${copy.services.groupFailure({ code: err.code || '' })}). اتصرف من واتساب.`);
    }
  } else {
    // بنقولها بصراحة: الطرد لوحده مش سد باب، واللينك القديم لسه شغال.
    lines.push('لينك الدعوة زي ما هو، فلو معاه اللينك القديم يقدر يرجع. قولي وأنا أصفّره.');
  }
  return lines.join(' ');
}

async function mentionTarget(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  try {
    const res = await d.api.mention(d.groupJid, String(args.text || ''), [target]);
    const who = (res && res.targets && res.targets[0] && (res.targets[0].name || res.targets[0].number)) || target;
    return `عملت منشن لـ ${who} في ${d.groupName}.`;
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', action: 'mention', candidates: err.candidates || null });
  }
}

async function resetLink(args, d) {
  try {
    const rev = await d.api.revokeInvite(d.groupJid);
    return rev && rev.revoked
      ? `لينك الدعوة القديم في ${d.groupName} اتصفّر. اللي معاه اللينك القديم مش هيقدر يدخل بيه.`
      : `مقدرتش أصفّر لينك الدعوة في ${d.groupName}.`;
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '' });
  }
}

async function blockTarget(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  try {
    const res = await d.api.block(target, d.groupJid);
    const who = (res && res.target && (res.target.name || res.target.number)) || target;
    return `حظرت ${who}: مبيعدرش يبعتلك في الخاص. لو غيرت رأيك، قولي وأنا أفك الحظر.`;
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', candidates: err.candidates || null });
  }
}

async function unblockTarget(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  try {
    const res = await d.api.unblock(target, d.groupJid);
    const who = (res && res.target && (res.target.name || res.target.number)) || target;
    return `فكيت الحظر عن ${who}.`;
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', candidates: err.candidates || null });
  }
}

async function warnTarget(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  if (!d.commands || typeof d.commands.warn !== 'function') return copy.services.groupNoSocket;
  try {
    const res = await d.commands.warn({
      groupJid: d.groupJid, senderNumber: d.senderNumber, target, reason: String(args.text || '')
    });
    if (res && res.error) return copy.services.groupNoSocket;
    const who = (res.target && (res.target.name || res.target.number)) || target;
    if (res.outcome === 'removed') {
      return `${who} كان وصل ${res.count} من ${res.limit} تحذيرات، فطردته. تحذيراته اتقفلت ومش محسوب إنه لسه في الجروب.`;
    }
    return `سجلت تحذير لـ ${who}: ${res.count} من ${res.limit}.`;
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', candidates: err.candidates || null });
  }
}

function listWarnings(args, d) {
  if (!d.commands || typeof d.commands.warnSummary !== 'function') return copy.services.groupNoSocket;
  return copy.services.groupWarnList({ rows: d.commands.warnSummary(d.groupJid) });
}

async function resetWarnings(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  if (!d.commands || typeof d.commands.resetWarnings !== 'function') return copy.services.groupNoSocket;
  try {
    const res = await d.commands.resetWarnings({ groupJid: d.groupJid, target });
    if (res && res.error) return copy.services.groupNoSocket;
    const t = res.target || {};
    return copy.services.groupWarnReset({ name: t.name || t.number || target });
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '', candidates: err.candidates || null });
  }
}

async function simple(args, d, run, ok) {
  try {
    const res = await run();
    return ok(res || {});
  } catch (err) {
    return copy.services.groupFailure({ code: err.code || '' });
  }
}

function joinList(args, d) {
  return simple(args, d, () => d.api.joinRequests(d.groupJid), (res) => {
    const list = (res.requests || []).map((r) => `• ${r.number || r.jid}`);
    return list.length ? [`طلبات الانضمام في ${d.groupName}:`, ...list].join('\n') : `مفيش طلبات انضمام في ${d.groupName}.`;
  });
}

function joinDecide(args, d, approve) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  return simple(args, d,
    () => (approve ? d.api.decideJoinRequest(d.groupJid, target, true) : d.api.decideJoinRequest(d.groupJid, target, false)),
    () => (approve ? `قبلت ${target} في ${d.groupName}.` : `رفضت طلب ${target} في ${d.groupName}.`));
}

function addMember(args, d) {
  const target = String(args.target || '').trim();
  if (!target) return copy.services.groupFailure({ code: 'bad_target' });
  return simple(args, d, () => d.api.addParticipant(d.groupJid, target),
    (res) => `ضفت ${(res.target && (res.target.number || res.target.name)) || target} لـ ${d.groupName}.`);
}

function inviteLink(args, d) {
  return simple(args, d, () => d.api.inviteLink(d.groupJid), (res) => (res.code
    ? copy.services.groupInviteLink({ link: `https://chat.whatsapp.com/${res.code}` })
    : 'مقدرتش أجيب لينك الدعوة دلوقتي.'));
}

module.exports = {
  name: 'whatsapp_group',
  description: 'أوامر واتساب من شاتك أنت: طرد عضو من الجروب (remove)، حظر رقم (block) أو فك الحظر (unblock)، منشن عضو (mention)، أو تصفير لينك الدعوة (reset_link). الطرد والحظر وتصفير اللينك بيطلبوا موافقتك قبل التنفيذ.',
  // أعلى خطر ممكن من الأداة دي. المنشن مش فعل على حد (1)، وفك الحظر تصليح (2)؛
  // الطرد والحظر وتصفير اللينك (3)، والبوابة بتسأل قبلهم.
  risk: 3,
  retryable: false,
  riskFor(args) {
    const a = String((args && args.action) || '');
    if (a === 'mention' || a === 'warnings' || a === 'invite_link' || a === 'join_requests' || a === 'profanity_status') return 1;
    if (a === 'unblock' || a === 'warn' || a === 'reset_warnings' || a === 'profanity_off' || a === 'profanity_on') return 2;
    return 3;
  },
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description: 'remove = طرد من الجروب، block = حظر الرقم (مبيعدرش يبعتلك في الخاص)، unblock = فك الحظر، warn = تحذير مسجل، warnings = اعرض العدّ، reset_warnings = صفّر تحذيرات شخص، mention = منشن، reset_link = الغِ لينك الدعوة القديم، profanity_off = اقفل فلتر الشتيمة في الجروب، profanity_on = شغّله، profanity_status = حالته'
      },
      target: { type: 'string', description: 'اسم العضو أو رقمه (مطلوب في remove وmention وblock وunblock وwarn وreset_warnings). في الحظر الرقم كافي حتى لو مش في الجروب.' },
      text: { type: 'string', description: 'نص المنشن أو سبب التحذير (اختياري)' },
      revoke_link: { type: 'boolean', description: 'مع remove: الغِ لينك الدعوة القديم كمان عشان ميقدرش يرجع بيه' },
      group: { type: 'string', description: 'اسم الجروب، لو فيه أكتر من جروب متسجل' }
    },
    required: ['action']
  },
  async handler(args, ctx) {
    const action = String(args.action || '').trim();
    if (!ACTIONS.includes(action)) return 'مش عارف الأمر ده. المتاح: remove أو block أو unblock أو warn أو warnings أو reset_warnings أو mention أو reset_link.';
    const d = deps({ ...ctx, argsGroup: args.group });
    if (d.error) return d.error;
    if (action === 'remove') return removeTarget(args, d);
    if (action === 'mention') return mentionTarget(args, d);
    if (action === 'block') return blockTarget(args, d);
    if (action === 'unblock') return unblockTarget(args, d);
    if (action === 'warn') return warnTarget(args, d);
    if (action === 'subject') return simple(args, d, () => d.api.updateSubject(d.groupJid, args.text || args.target), (r) => `اسم ${d.groupName} بقى «${r.subject}».`);
    if (action === 'description') return simple(args, d, () => d.api.updateDescription(d.groupJid, args.text || ''), () => `وصف ${d.groupName} اتغير.`);
    if (action === 'photo') return simple(args, d, () => d.api.updatePhoto(d.groupJid, args.target || args.text), () => `صورة ${d.groupName} اتغيرت.`);
    if (action === 'announce') return simple(args, d, () => d.api.setAnnouncement(d.groupJid, true), () => `الكتابة في ${d.groupName} بقت للأدمن بس.`);
    if (action === 'open_group') return simple(args, d, () => d.api.setAnnouncement(d.groupJid, false), () => `الكتابة في ${d.groupName} بقت للكل.`);
    if (action === 'join_requests') return joinList(args, d);
    if (action === 'approve_join') return joinDecide(args, d, true);
    if (action === 'reject_join') return joinDecide(args, d, false);
    if (action === 'add') return addMember(args, d);
    if (action === 'invite_link') return inviteLink(args, d);
    if (action === 'warnings') return listWarnings(args, d);
    if (action === 'profanity_off' || action === 'profanity_on') {
      if (!d.settings) return 'مفيش مخزن إعدادات في التشغيل ده.';
      const on = action === 'profanity_on';
      d.settings.set(d.groupJid, 'profanity', on, { by: d.ownerNumber || '' });
      return on ? copy.services.groupProfanityOn() : copy.services.groupProfanityOff();
    }
    if (action === 'profanity_status') {
      const on = d.settings ? d.settings.get(d.groupJid, 'profanity', true) !== false : true;
      return copy.services.groupProfanityStatus({ on });
    }
    if (action === 'reset_warnings') return resetWarnings(args, d);
    return resetLink(args, d);
  }
};
