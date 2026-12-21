'use strict';
const logsafe = require('../security/logsafe');
// عمليات إدارة الجروب على واتساب (Baileys).
//
// كل حاجة هنا بتتنفذ على سوكت حقيقي، فكل دالة بتتحقق من ثلاث حاجات قبل ما
// تعمل أي حاجة: إن الشات جروب، إن البوت أدمن، وإن الهدف مش أدمن ولا البوت
// نفسه ولا صاحب البوت. اللي مش متأكدين منه بيترفض، مش بيتنفذ.
//
// اللي المكتبة بتدعمه فعلاً (اتأكدنا منه من تعريفات النسخة المثبتة
// @whiskeysockets/baileys 7.2.4، مش من الذاكرة):
//   - طرد عضو: groupParticipantsUpdate(jid, [id], 'remove')
//   - ترقية/تنزيل أدمن: نفس الدالة بـ 'promote' / 'demote'
//   - حظر رقم: updateBlockStatus(id, 'block')  (بعد الطرد)
//   - منشن: sendMessage(jid, { text, mentions: [id] })
//   - مسح رسالة: sendMessage(jid, { delete: key })  — محتاج مفتاح الرسالة كامل
//   - تثبيت: sendMessage(jid, { pin: key, type: PIN_FOR_ALL, time })
//   - قفل الجروب للأدمن بس: groupSettingUpdate(jid, 'announcement'|'not_announcement')
//   - تصفير لينك الدعوة: groupRevokeInvite(jid) — ده اللي بيقفل الباب بعد الطرد،
//     لأن واتساب مفيش فيه "حظر من الجروب": الطرد لوحده واللينك شغال = رجوع.
//   - لينك الدعوة الحالي: groupInviteCode(jid)
//   - قايمة الجروبات: groupFetchAllParticipating()
//   - حظر رقم / فك الحظر: updateBlockStatus(jid, 'block'|'unblock')، وقايمة
//     المحظورين: fetchBlocklist(). الحظر ده على الحساب مش على الجروب، ومختلف
//     عن الطرد تمامًا.
//
// واللي المكتبة مش بتدعمه: تقييد عضو واحد (mute لشخص بعينه). واتساب بيعملها
// من شاشة الأدمن، ومفيش دالة ليها في Baileys. عشان كده restrict بيرمي
// UNSUPPORTED وبيرجع البدائل (طرد/حظر، أو قفل الجروب كله) بدل ما يدّعي إنه
// عمل حاجة.
const CODES = {
  NOT_GROUP: 'not_group',
  NOT_CONNECTED: 'not_connected',
  NOT_ADMIN: 'bot_not_admin',
  TARGET_ADMIN: 'target_is_admin',
  TARGET_SELF: 'target_is_bot',
  TARGET_OWNER: 'target_is_owner',
  NOT_FOUND: 'target_not_found',
  AMBIGUOUS: 'target_ambiguous',
  UNSUPPORTED: 'unsupported',
  BAD_TARGET: 'bad_target',
  REFUSED: 'whatsapp_refused'
};

const PIN_FOR_ALL = 1; // proto.PinInChat.Type.PIN_FOR_ALL

// اسم الشخص للمقارنة: من غير تشكيل ولا تطويل، والألف بأشكالها واحدة، والـى
// والـة زي الي واله. اللي بيكتب «ادمن تاني» لازم يلاقي «أدمن تاني»، وإلا
// المطابقة بالحرف بتبقى مطابقة إملائية مش مطابقة اسم.
function nameKey(s) {
  return String(s || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function fail(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

// الـjid زي ما واتساب بيرجّعه ساعات بيبقى فيه رقم الجهاز (:1). المقارنة لازم
// تكون بالشكل النضيف، وإلا البوت مش بيعرف نفسه ولا بيعرف أعضاء الجروب.
function defaultNormalize(jid) {
  const s = String(jid || '').trim();
  if (!s) return '';
  const at = s.indexOf('@');
  if (at < 0) return s;
  const user = s.slice(0, at).split(':')[0];
  return `${user}@${s.slice(at + 1)}`;
}

function createGroupApi({ getSock, logger, ownerNumbers = [], normalize = defaultNormalize }) {
  const owners = new Set((ownerNumbers || []).map((n) => String(n).replace(/[^0-9]/g, '')).filter(Boolean));

  const numberIn = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  const isGroup = (jid) => String(jid || '').endsWith('@g.us');

  function sock() {
    const s = typeof getSock === 'function' ? getSock() : getSock;
    if (!s) throw fail(CODES.NOT_CONNECTED, 'واتساب مش متصل دلوقتي');
    return s;
  }

  async function botJid() {
    const s = sock();
    const id = (s.user && s.user.id) || '';
    return id ? normalize(id) : null;
  }

  async function metadata(jid) {
    if (!isGroup(jid)) throw fail(CODES.NOT_GROUP, 'الشات ده مش جروب');
    return sock().groupMetadata(jid);
  }

  function participantView(p, bot) {
    const jid = normalize(p.id || p.jid || '');
    const name = String(p.name || p.notify || p.verifiedName || '').trim();
    return {
      jid,
      number: numberIn(jid),
      name,
      admin: !!(p.admin || p.isAdmin || p.isSuperAdmin),
      superadmin: p.admin === 'superadmin' || !!p.isSuperAdmin,
      isBot: !!bot && jid === bot,
      isOwner: owners.has(numberIn(jid))
    };
  }

  async function participants(jid) {
    const meta = await metadata(jid);
    const bot = await botJid();
    return (meta.participants || []).map((p) => participantView(p, bot));
  }

  async function assertBotAdmin(meta) {
    const bot = await botJid();
    const me = (meta.participants || []).map((p) => participantView(p, bot)).find((p) => p.isBot);
    if (!me) throw fail(CODES.NOT_ADMIN, 'البوت مش عضو في الجروب ده');
    if (!me.admin) throw fail(CODES.NOT_ADMIN, 'البوت مش أدمن في الجروب ده');
    return me;
  }

  // الهدف ممكن يوصل كرقم، أو كـjid، أو باسم من participants.
  //
  // الاسم مبيتخمنش أبدًا: لازم يطابق بالحرف واحد بس من الأعضاء. اسم بيطابق
  // أكتر من واحد = سؤال بالمرشحين، واسم مبيطابقش حد = رفض. مفيش "قريب من"
  // ولا بحث جزئي، لأن اللي بيتطرد بالغلط مش بيرجعش بلطف.
  async function resolveTarget(jid, target) {
    const list = await participants(jid);
    const raw = String(target == null ? '' : target).trim();
    if (!raw) throw fail(CODES.BAD_TARGET, 'مفيش حد محدد');

    if (raw.includes('@')) {
      const j = normalize(raw);
      const hit = list.find((p) => p.jid === j);
      if (!hit) throw fail(CODES.NOT_FOUND, 'الشخص ده مش في الجروب');
      return hit;
    }
    const digits = raw.replace(/[^0-9]/g, '');
    if (digits && digits.length >= 6 && /^[+0-9\s()-]+$/.test(raw)) {
      const hit = list.find((p) => p.number === digits);
      if (!hit) throw fail(CODES.NOT_FOUND, 'الرقم ده مش في الجروب');
      return hit;
    }

    const key = nameKey(raw);
    const exact = list.filter((p) => p.name && nameKey(p.name) === key);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      throw fail(CODES.AMBIGUOUS, 'فيه أكتر من واحد بالاسم ده', {
        candidates: exact.map((p) => ({ name: p.name, number: p.number }))
      });
    }
    throw fail(CODES.NOT_FOUND, 'مفيش حد بالاسم ده في الجروب');
  }

  async function assertMayAct(meta, target) {
    await assertBotAdmin(meta);
    const bot = await botJid();
    if (target.isBot || (bot && target.jid === bot)) throw fail(CODES.TARGET_SELF, 'ده البوت نفسه');
    if (target.admin) throw fail(CODES.TARGET_ADMIN, 'ده أدمن — الأدمن بيتشال من المالك مش من البوت');
    if (target.isOwner || owners.has(target.number)) throw fail(CODES.TARGET_OWNER, 'ده صاحب البوت');
    return true;
  }

  // شخص مستهدف للحظر/فك الحظر. الحظر بيشتغل على الحساب مش على الجروب، فالرقم
  // لوحده كافي؛ والاسم بيتحل من أعضاء الجروب لو عندنا جروب، بنفس قاعدة
  // المطابقة بالحرف (واحد بالظبط، ومفيش تخمين).
  async function resolvePerson(target, groupJid) {
    const raw = String(target == null ? '' : target).trim();
    if (!raw) throw fail(CODES.BAD_TARGET, 'مفيش حد محدد');
    const bot = await botJid();
    if (raw.includes('@')) {
      const j = normalize(raw);
      return { jid: j, number: numberIn(j), name: '', admin: false, isBot: !!bot && j === bot, isOwner: owners.has(numberIn(j)) };
    }
    const digits = raw.replace(/[^0-9]/g, '');
    if (digits && digits.length >= 6 && /^[+0-9\s()-]+$/.test(raw)) {
      const j = `${digits}@s.whatsapp.net`;
      return { jid: j, number: digits, name: '', admin: false, isBot: !!bot && j === bot, isOwner: owners.has(digits) };
    }
    if (!groupJid) throw fail(CODES.BAD_TARGET, 'اكتب الرقم بدل الاسم');
    return resolveTarget(groupJid, raw);
  }

  // الحظر في واتساب حاجة تانية خالص غير الطرد من الجروب: الحظر بيمنع الشخص
  // من إنه يبعت للبوت في الخاص، وبيشتغل على الحساب مش على عضوية الجروب.
  // عشان كده الدالة دي مش بتلمس الجروب خالص.
  //
  // اللي المكتبة بتدعمه فعلًا (من تعريفات 7.2.4 المثبتة):
  //   updateBlockStatus(jid, 'block'|'unblock')، و fetchBlocklist().
  // والحظر reversible، ففك الحظر موجود معاه.
  async function block(target, groupJid) {
    const t = await resolvePerson(target, groupJid);
    if (t.isBot) throw fail(CODES.TARGET_SELF, 'ده البوت نفسه');
    if (t.isOwner || owners.has(t.number)) throw fail(CODES.TARGET_OWNER, 'ده صاحب البوت');
    await sock().updateBlockStatus(t.jid, 'block');
    logger.info(`واتساب: حظر ${logsafe.tag(t.number || t.jid)}`);
    return { action: 'block', target: { jid: t.jid, number: t.number, name: t.name } };
  }

  async function unblock(target, groupJid) {
    const t = await resolvePerson(target, groupJid);
    await sock().updateBlockStatus(t.jid, 'unblock');
    logger.info(`واتساب: فك حظر ${logsafe.tag(t.number || t.jid)}`);
    return { action: 'unblock', target: { jid: t.jid, number: t.number, name: t.name } };
  }

  async function blocklist() {
    const list = await sock().fetchBlocklist();
    return { action: 'blocklist', count: Array.isArray(list) ? list.length : 0 };
  }

  async function kick(jid, target) {
    const meta = await metadata(jid);
    const t = await resolveTarget(jid, target);
    await assertMayAct(meta, t);
    const res = await sock().groupParticipantsUpdate(jid, [t.jid], 'remove');
    const status = Array.isArray(res) && res[0] ? String(res[0].status || '') : '';
    // واتساب بيرجّع كود لكل عضو (200 = اتنفذ، 403 = اترفض). قبل كده الكود ده
    // كان بيتقرا ويتكتب في اللوج وبس، والجروب كان بياخد «اتنفذ: طرد» والصف
    // بيتخزن done وفيه 403 جواه — إعلان عن طرد شخص ما حصلش.
    if (status && status !== '200') {
      logger.warn(`واتساب: طرد ${logsafe.tag(t.number || t.jid)} من corr=${logsafe.corr(jid)} اترفض — ${status}`);
      throw fail(CODES.REFUSED, `whatsapp refused remove: ${status}`, { status });
    }
    logger.info(`واتساب: طرد ${logsafe.tag(t.number || t.jid)} من corr=${logsafe.corr(jid)} — ${status || 'sent'}`);
    return { action: 'kick', target: { jid: t.jid, number: t.number, name: t.name }, status: status || 'sent' };
  }

  async function ban(jid, target) {
    const meta = await metadata(jid);
    const t = await resolveTarget(jid, target);
    await assertMayAct(meta, t);
    const res = await sock().groupParticipantsUpdate(jid, [t.jid], 'remove');
    const status = Array.isArray(res) && res[0] ? String(res[0].status || '') : '';
    if (status && status !== '200') {
      logger.warn(`واتساب: حظر ${logsafe.tag(t.number || t.jid)} — الطرد اترفض (${status})، فمفيش حظر`);
      throw fail(CODES.REFUSED, `whatsapp refused remove: ${status}`, { status });
    }
    let blocked = false;
    try {
      await sock().updateBlockStatus(t.jid, 'block');
      blocked = true;
    } catch (err) {
      logger.warn('واتساب: الطرد حصل بس الحظر فشل —', err.message);
    }
    return { action: 'ban', target: { jid: t.jid, number: t.number, name: t.name }, status: status || 'sent', blocked };
  }

  // مفيش تقييد لعضو واحد في المكتبة. بنقولها صريح وبنرجع البدائل بدل ما نعمل
  // حاجة تانية ونسميها تقييد.
  async function restrict(jid, target) {
    if (target) {
      throw fail(CODES.UNSUPPORTED, 'واتساب مش بيسمح بتقييد عضو واحد من المكتبة', {
        alternatives: ['kick', 'ban', 'announce']
      });
    }
    return announce(jid, true);
  }

  async function announce(jid, on = true) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    await sock().groupSettingUpdate(jid, on ? 'announcement' : 'not_announcement');
    return { action: 'announce', on: !!on };
  }

  // واتساب مفيش فيه "حظر من الجروب" بالمعنى اللي الناس فاهماه: الطرد لوحده
  // بيسيب لينك الدعوة شغال، واللي اتطرد بيرجع بنفس اللينك. فالباب بيتقفل
  // بحاجتين مع بعض: طرد الشخص، وتصفير لينك الدعوة. الدالة دي هي التانية.
  //
  // اللينك الجديد مش بيرجع للموديل ولا بيتكتب في أي رسالة: اللي محتاج اللينك
  // بيفتحه من واتساب نفسه. اللي بيرجع هنا إن التصفير حصل، وبس.
  async function revokeInvite(jid) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const fresh = await sock().groupRevokeInvite(jid);
    logger.info(`واتساب: لينك الدعوة في corr=${logsafe.corr(jid)} اتصفّر`);
    return { action: 'revoke_invite', revoked: true, hasNewLink: !!fresh };
  }

  // لينك الدعوة الحالي. اللينك ده باب دخول، فبيرجع لللي طلبه في الشات الخاص
  // بس (اللي بينادي بيتصرف في التوصيل)، ومش بيتكتب في اللوج.
  async function inviteLink(jid) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const code = await sock().groupInviteCode(jid);
    logger.info(`واتساب: لينك الدعوة اتقرا لجروب corr=${logsafe.corr(jid)}`);
    return { action: 'invite_link', code: code || null, hasLink: !!code };
  }

  // ------- تغيير الجروب نفسه: الاسم والوصف والصورة والكتابة -------
  async function updateSubject(jid, subject) {
    const text = String(subject || '').trim();
    if (!text) throw fail(CODES.BAD_TARGET, 'مفيش اسم جديد');
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    await sock().groupUpdateSubject(jid, text.slice(0, 100));
    return { action: 'subject', subject: text.slice(0, 100) };
  }

  async function updateDescription(jid, description) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const text = String(description == null ? '' : description).slice(0, 500);
    await sock().groupUpdateDescription(jid, text || undefined);
    return { action: 'description', description: text };
  }

  // الصورة: رابط أو مسار ملف. المكتبة بتاخد وسيط وسائط، والمسار بيتقري هنا.
  async function updatePhoto(jid, photo) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const value = String(photo || '').trim();
    if (!value) throw fail(CODES.BAD_TARGET, 'مفيش صورة محددة');
    let content;
    if (/^https?:\/\//i.test(value)) content = { url: value };
    else {
      const fs = require('fs');
      if (!fs.existsSync(value)) throw fail(CODES.BAD_TARGET, 'مش لاقي ملف الصورة ده');
      content = fs.readFileSync(value);
    }
    await sock().updateProfilePicture(jid, content);
    return { action: 'photo' };
  }

  // الكتابة: الأدمن بس ولا الكل. نفس الدالة اللي كانت موجودة، بس بأسماء واضحة.
  async function setAnnouncement(jid, on) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    await sock().groupSettingUpdate(jid, on ? 'announcement' : 'not_announcement');
    return { action: on ? 'announce' : 'open_group', on: !!on };
  }

  // ------- طلبات الانضمام -------
  async function joinRequests(jid) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const list = await sock().groupRequestParticipantsList(jid);
    return {
      action: 'join_requests',
      requests: (list || []).map((r) => ({ jid: r.jid || '', number: numberIn(r.jid || '') })).filter((r) => r.jid)
    };
  }

  async function decideJoinRequest(jid, target, approve) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const t = await resolvePerson(target, jid);
    const res = await sock().groupRequestParticipantsUpdate(jid, [t.jid], approve ? 'approve' : 'reject');
    const status = Array.isArray(res) && res[0] ? String(res[0].status || '') : '';
    return { action: approve ? 'approve_join' : 'reject_join', target: { jid: t.jid, number: t.number, name: t.name }, status: status || 'sent' };
  }

  // إضافة عضو: واتساب بيقبلها بس لو الرقم معروف للحساب (عندك محادثة معاه أو
  // في جهات الاتصال). لو مش معروف بيرجع خطأ، وبنقوله زي ما هو بدل ما ندّعي نجاح.
  async function addParticipant(jid, target) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const t = await resolvePerson(target, jid);
    if (t.isBot) throw fail(CODES.TARGET_SELF, 'ده البوت نفسه');
    if (t.isOwner) throw fail(CODES.TARGET_OWNER, 'ده صاحب البوت');
    const res = await sock().groupParticipantsUpdate(jid, [t.jid], 'add');
    const row = Array.isArray(res) && res[0] ? res[0] : {};
    const status = String(row.status || '');
    if (status && status !== '200') {
      throw fail(CODES.NOT_FOUND, 'واتساب رفض الإضافة — الرقم غالبًا مش معروف للحساب', { status });
    }
    return { action: 'add', target: { jid: t.jid, number: t.number, name: t.name }, status: status || 'sent' };
  }

  async function mention(jid, text, targets) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const list = [];
    for (const t of targets || []) list.push(await resolveTarget(jid, t));
    if (!list.length) throw fail(CODES.BAD_TARGET, 'مفيش حد محدد للمنشن');
    const body = String(text || '').trim() || list.map((p) => `@${p.number}`).join(' ');
    const sent = await sock().sendMessage(jid, { text: body, mentions: list.map((p) => p.jid) });
    return {
      action: 'mention',
      text: body,
      targets: list.map((p) => ({ jid: p.jid, number: p.number, name: p.name })),
      message_id: sent && sent.key ? sent.key.id : null
    };
  }

  function messageKey(jid, message) {
    const m = message || {};
    const id = m.messageId || m.id || (m.key && m.key.id);
    if (!id) throw fail(CODES.BAD_TARGET, 'مفيش رقم رسالة أمسحها — لازم تكون الرسالة مردود عليها');
    const key = {
      remoteJid: jid,
      id: String(id),
      fromMe: m.fromMe === true,
      participant: m.participant ? normalize(m.participant) : undefined
    };
    if (!key.fromMe && !key.participant) {
      // مسح رسالة حد تاني محتاج معرفة مين صاحبها. من غيرها واتساب بيرفض.
      throw fail(CODES.BAD_TARGET, 'مش عارف صاحب الرسالة — ارد عليها وأنا أمسحها');
    }
    return key;
  }

  async function deleteMessage(jid, message) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const key = messageKey(jid, message);
    await sock().sendMessage(jid, { delete: key });
    return { action: 'delete', message_id: key.id };
  }

  async function pin(jid, message, seconds = 86400) {
    const meta = await metadata(jid);
    await assertBotAdmin(meta);
    const key = messageKey(jid, message);
    const time = [86400, 604800, 2592000].includes(Number(seconds)) ? Number(seconds) : 86400;
    await sock().sendMessage(jid, { pin: key, type: PIN_FOR_ALL, time });
    return { action: 'pin', message_id: key.id, seconds: time };
  }

  async function listGroups() {
    const all = await sock().groupFetchAllParticipating();
    return Object.entries(all || {}).map(([jid, meta]) => ({
      jid,
      subject: String((meta && meta.subject) || ''),
      size: Array.isArray(meta && meta.participants) ? meta.participants.length : 0
    }));
  }

  // اللي المكتبة بتدعمه فعلاً — بيتقال في التقرير وفي رد الأداة، مش بيتخم.
  function capabilities() {
    return {
      kick: true,
      ban: true,
      // الحظر على مستوى الحساب، مش الجروب: الشخص المحظور مبيعدرش يبعت للبوت
      // في الخاص. ده مش بديل للطرد، وبيتعمل لوحده.
      block: true,
      unblock: true,
      blocklist: true,
      restrictMember: false,
      restrictGroup: true,
      revokeInvite: true,
      inviteLink: true,
      updateSubject: true,
      updateDescription: true,
      updatePhoto: true,
      announcement: true,
      joinRequests: true,
      addParticipant: true,
      mention: true,
      deleteMessage: true,
      pin: true,
      listGroups: true
    };
  }

  return {
    CODES,
    isGroup,
    numberIn,
    botJid,
    metadata,
    participants,
    resolveTarget,
    resolvePerson,
    kick,
    ban,
    block,
    unblock,
    blocklist,
    restrict,
    announce,
    revokeInvite,
    inviteLink,
    updateSubject,
    updateDescription,
    updatePhoto,
    setAnnouncement,
    joinRequests,
    decideJoinRequest,
    addParticipant,
    mention,
    deleteMessage,
    pin,
    listGroups,
    capabilities
  };
}

module.exports = { createGroupApi, CODES, PIN_FOR_ALL, defaultNormalize, nameKey };
