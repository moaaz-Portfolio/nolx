'use strict';
const logsafe = require('../security/logsafe');
// أوامر الجروب: من رسالة مكتوبة بالمصري لأمر إداري على واتساب.
//
// الترتيب مقصود، وكل خطوة بتمنع اللي بعدها:
//   0) الشرط اللي بيفتح الكلام أصلاً: منشن للبوت أو رد على رسالة منه. مش
//      متوجه له = مفيش سلطة، مفيش موديل، مفيش رد. الشرط ده قبل السلطة، عشان
//      رسالة عادية في الجروب عمرها ما توصل للموديل حتى من رقم صاحبه نفسه.
//   1) الحاجز البنيوي: الرقم ده مسموح له يأمر في الجروب ده؟ لأ = مفيش أي
//      استدعاء للموديل أصلاً، ومفيش أي رد.
//   2) لو فيه طلب مستني تأكيد من نفس الرقم: الموديل بيقرا الرسالة الجديدة
//      ويقول تأكيد ولا إلغاء ولا أمر جديد. الرد مش كلمة في قايمة.
//   3) غير كده: الموديل بيحوّل الرسالة لأمر. مش فاهم = مفيش تنفيذ.
//   4) الفعل اللي بيشيل أو بيقيّد شخص بيتحول لطلب تأكيد مكتوب، ومفيش تنفيذ
//      قبل ما صاحب الأمر يأكد.
//
// الموديل بيقرا وبيحوّل، ومش بينفذ. التنفيذ كله في whatsapp-groups، وكل دالة
// هناك بتتحقق تاني من الأدمن وهوية الهدف.
const { ACTIONS } = require('../security/group-authority');
const { parseFixedOrder } = require('./group-orders');
const { tokenize } = require('../security/wake-words');

function parseJsonObject(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  const fenced = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const candidates = [fenced];
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(fenced.slice(start, end + 1));
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (v && typeof v === 'object') return v;
    } catch (_) { /* بنجرب اللي بعده */ }
  }
  return null;
}

const ORDER_SYSTEM = [
  'أي طلب من صاحب البوت عن حد في الجروب هو أمر على الجروب، مهما كانت صياغته. شغلتك تحدد الفعل ومين بالظبط، مش تقرر إذا كان الكلام ده أمر ولا لأ.',
  'نفس الفعل ليه ألفاظ كتير في كلامه، وكلها نفس الأمر: اكرش، اطرده، شيله، طلّعه، مش عايزه هنا، قفل عليه، متعملش له حساب، افرمه. الكلام ده أمثلة على المعنى، مش قايمة تطابق عليها: لو جه لفظ تاني بنفس المعنى، افهمه بنفس الطريقة.',
  'ونفس الحكاية في الباقي: تحذير (حذره، خد بالك منه، نبهه)، وحظر (احظره، امنعه يكلمني، اقفل حسابه)، وإعدادات الجروب (غير الاسم، غير الوصف، اقفل الكتابة، افتحها، اقبل الطلب، ارفضه، ضيفه).',
  'الفرق اللي لازم تمسكه: الكلام عن شخص مش أمر. «علي ده راجل محترم» و«محمد اتكلم امبارح» كلام عادي، ترجع {"actions":[]}. الأمر فيه طلب يتعمل حاجة.',
  'لو مش متأكد بين فعلين (طرد ولا حظر؟)، متختارش لوحدك: رجع {"ask":"السؤال لصاحب البوت"}. طرد غلط مش زي رسالة غلط، مفيش رجوع فيه.',
  'لو الرسالة فيها منشن لحد غير البوت، ده هو المقصود بالفعل، حتى لو فيه واحد تاني بنفس الاسم في الأعضاء.',
  'بتقرا رسالة مكتوبة في جروب واتساب، ومهمتك تحوّلها لأمر إداري.',
  'وفيه مفتاح فلتر الشتيمة، وده قرار منه زي أي قرار تاني: profanity_off (اقفل الفلتر: «اقفل الفلتر»، «بلاش الفلتر»، «متمسحش حاجة»)، profanity_on (شغّله تاني: «شغّل الفلتر»، «رجّع الفلتر»)، profanity_status (حالته: «الفلتر شغال؟»). المفتاح لكل جروب لوحده، وبيفضل زي ما هو بعد إعادة التشغيل.',
  'ولو سأل عن كلام حد في الجروب («كلام محمد صح؟»، «هو قال إيه؟»)، الفعل read_member وtarget هو الشخص. متجاوبش من دماغك ومتخمنش: القراءة بتحصل بعد موافقته، والرد بيروحله في الخاص.',
  'الأوامر المتاحة: kick (طرد)، ban (طرد وحظر مع بعض)، block (حظر الرقم)، unblock (فك الحظر)، restrict (تقييد)، revoke (تصفير لينك الدعوة)، mention (منشن)، delete (مسح رسالة)، pin (تثبيت رسالة)، warn (تحذير)، warnings (اعرض التحذيرات)، reset_warn (صفّر تحذيرات)، subject (غيّر اسم الجروب)، description (غيّر وصف الجروب)، photo (غيّر صورة الجروب)، announce (اقفل الكتابة للأدمن)، open_group (افتح الكتابة للكل)، approve_join (اقبل طلب انضمام)، reject_join (ارفض طلب انضمام)، add (ضيف عضو)، restore (رجّع آخر واحد فلتر الصور طرده)، invite_link (لينك الدعوة)، join_requests (طلبات الانضمام)، profanity_off (اقفل فلتر الشتيمة)، profanity_on (شغّل فلتر الشتيمة)، profanity_status (حالة فلتر الشتيمة)، read_member (اقرا رسايل عضو).',
  'رجّع JSON بس، بالشكل ده: {"actions":[{"action":"kick","target":"اسم أو رقم"}]} أو {"ask":"سؤال"} لو محتاج توضيح.',
  'لو الرسالة فيها أكتر من أمر (مثال: "اطرده واعمله منشن") رجّعهم كلهم في نفس المصفوفة.',
  'لو الرسالة مش أمر إداري، رجّع {"actions":[]}.',
  'مهم: target لازم يكون موجود في قايمة الأعضاء اللي تحت. لو مش موجود أو مش واضح، سيب target فاضي — متخمنش اسم.',
  'لو الأمر على رسالة (مسح/تثبيت)، متحطش target، وسيب النص زي ما هو.'
].join('\n');

const CONFIRM_SYSTEM = [
  'فيه طلب إداري مستني تأكيد من الشخص اللي أمر بيه، ودي رسالته الجديدة.',
  'قول هو بيأكد التنفيذ ولا بيلغيه ولا ده أمر جديد/كلام تاني.',
  'رجّع JSON بس: {"decision":"approve"} أو {"decision":"deny"} أو {"decision":"new"}.',
  'التأكيد لازم يكون واضح. لو الرسالة مش بتأكد صراحة، قول new.'
].join('\n');

function createGroupCommands({ config, logger, db, provider, authority, groups, warnings, settings, messages, send, notifyOwner, note }) {
  const wa = (config && config.whatsapp) || {};
  const g = wa.groups || {};
  const ttlSec = Number(g.confirmTtlSec) > 0 ? Number(g.confirmTtlSec) : 120;
  // كام تحذير قبل الطرد، وهل الطرد عند الحد بيتنفذ لوحده. الافتراضي: ٣،
  // والطرد تلقائي عند الحد — قراره هو، ومختلف عن الأمر المباشر "اطرده" اللي
  // بيسأل قبل التنفيذ.
  const warnLimit = Math.max(1, Number(g.warnLimit) || 3);
  const warnAuto = g.warnAuto !== false;
  const maxMembers = 60;

  const now = () => new Date().toISOString();
  const log = (action, detail) => {
    try { if (note) note(action, detail); } catch (_) {}
  };
  const audit = (actor, action, detail) => {
    try {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, `group:${actor}`, action, typeof detail === 'string' ? detail : JSON.stringify(detail), now()]);
    } catch (_) {}
  };

  function pendingFor(groupJid, senderNumber) {
    return db.get(
      `SELECT * FROM group_actions WHERE group_jid = ? AND sender_jid = ? AND status = 'pending'
       ORDER BY id DESC LIMIT 1`, [String(groupJid), String(senderNumber)]
    );
  }

  function expire(row) {
    db.run("UPDATE group_actions SET status = 'expired', decided_at = ? WHERE id = ?", [now(), row.id]);
    log('wa.group.confirm_expired', `${row.id} ${row.action}`);
  }

  function addPending({ groupJid, senderNumber, actions }) {
    const expires = new Date(Date.now() + ttlSec * 1000).toISOString();
    const summary = actions.map((a) => `${a.action}:${a.target || a.text || ''}`).join(' + ');
    const r = db.run(
      `INSERT INTO group_actions (group_jid, sender_jid, action, target_jid, target_name, payload_json, status, created_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [String(groupJid), String(senderNumber), summary.slice(0, 80), null, null, JSON.stringify(actions), 'pending', now(), expires]
    );
    return r.lastInsertRowid;
  }

  function finish(row, status, result) {
    db.run('UPDATE group_actions SET status = ?, decided_at = ?, result = ? WHERE id = ?',
      [status, now(), JSON.stringify(result || null).slice(0, 500), row.id]);
  }

  async function ask(system, user) {
    if (!provider || typeof provider.chat !== 'function') throw new Error('مفيش موديل');
    const out = await provider.chat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0
    });
    const text = out && out.message ? out.message.content : '';
    return parseJsonObject(text);
  }

  function memberLines(list) {
    return list.slice(0, maxMembers).map((p) => {
      const bits = [`- ${p.name || '(من غير اسم)'} — ${p.number || p.jid}`];
      if (p.admin) bits.push('[أدمن]');
      if (p.isBot) bits.push('[البوت]');
      return bits.join(' ');
    }).join('\n');
  }

  async function parseOrder({ groupJid, text, mentions = [] }) {
    // الجمل اللي صاحب البوت حدد معناها بنفسه («اطرده» / «احظره» /
    // «اطرد واحظر») بتتحول لأمر هنا من غير موديل: نفس المعنى كل مرة، ومن غير
    // ما تستهلك نداء. أي صياغة تانية بتروح للموديل زي الأول.
    const fixed = parseFixedOrder(text, { tokenize });
    if (fixed) {
      log('wa.group.fixed_order', `${fixed.fixed}: ${fixed.actions.map((a) => a.action).join('+')}`);
      return fixed.actions;
    }

    let list = [];
    try { list = await groups.participants(groupJid); } catch (err) {
      logger.warn('جروب: مش قادر أقرا الأعضاء —', err.message);
    }
    const user = [
      `الأعضاء:\n${memberLines(list) || '(مش قادر أقراهم)'}`,
      mentions.length ? `المذكور في الرسالة: ${mentions.join('، ')}` : '',
      `الرسالة: ${String(text || '').slice(0, 500)}`
    ].filter(Boolean).join('\n\n');
    const parsed = await ask(ORDER_SYSTEM, user);
    if (parsed && parsed.ask) return { ask: String(parsed.ask).slice(0, 200) };
    if (!parsed || !Array.isArray(parsed.actions)) return [];
    const personActions = new Set(['kick', 'ban', 'block', 'warn', 'add', 'approve_join', 'reject_join']);
    return parsed.actions
      .filter((a) => a && typeof a.action === 'string')
      .map((a) => ({
        action: String(a.action).toLowerCase().trim(),
        target: a.target == null ? '' : String(a.target).trim(),
        text: a.text == null ? '' : String(a.text).trim()
      }))
      // المنشن هو اللي بيحدد الشخص، مش الاسم: لو فيه منشن واحد غير البوت،
      // ده المقصود حتى لو فيه واحد تاني بنفس الاسم في الأعضاء.
      .map((a) => (personActions.has(a.action) && mentions.length === 1 ? { ...a, target: mentions[0] } : a))
      .filter((a) => ACTIONS[a.action] || a.action === 'none')
      .filter((a) => a.action !== 'none');
  }

  async function classifyConfirmation({ row, text }) {
    const actions = JSON.parse(row.payload_json || '[]');
    const what = actions.map((a) => `${ACTIONS[a.action] ? ACTIONS[a.action].verb : a.action} ${a.target || ''}`.trim()).join(' + ');
    const parsed = await ask(CONFIRM_SYSTEM, `الطلب المستني: ${what}\nرسالته الجديدة: ${String(text || '').slice(0, 300)}`);
    const d = parsed && String(parsed.decision || '').toLowerCase();
    if (d === 'approve' || d === 'deny' || d === 'new') return d;
    return 'new';
  }

  // التحذير: الرسالة بتتبعت الأول، والتسجيل بعدها. لو الإرسال وقع، مفيش صف
  // ومفيش عدّ — العدّاد مش بيرتفع على حاجة ما حصلتش.
  async function warnMember({ groupJid, senderNumber, target, reason }) {
    const copy = require('../bot/copy');
    const t = await groups.resolveTarget(groupJid, target);
    if (t.isBot) {
      const e = new Error('ده البوت نفسه');
      e.code = 'target_is_bot';
      throw e;
    }
    if (t.isOwner) {
      const e = new Error('ده صاحب البوت');
      e.code = 'target_is_owner';
      throw e;
    }
    if (!warnings) throw new Error('مفيش مخزن تحذيرات في التشغيل ده');
    const next = warnings.count(groupJid, t.jid) + 1;
    await send(groupJid, copy.services.groupWarn({ name: t.name || t.number || 'العضو', count: next, limit: warnLimit }));
    warnings.warn({
      groupJid, memberJid: t.jid, memberNumber: t.number, memberName: t.name,
      by: senderNumber, reason: String(reason || '')
    });
    const count = warnings.count(groupJid, t.jid);
    audit(senderNumber, 'wa.group.warn', { target: t.jid, count, limit: warnLimit });
    if (count < warnLimit) return { action: 'warn', target: t, count, limit: warnLimit, outcome: 'counted' };
    // وصل الحد: لو الإعدادات بتقول ينفذ لوحده، بينفذ؛ وإلا بيرجع 'ask' واللي
    // بينادي بيسأل صاحب الأمر الأول.
    // التنفيذ التلقائي عند الحد لصاحب البوت نفسه بس. هو اللي طلب الأتمتة دي
    // لحاله، ومطلبش إنها تبقى على أي قائد تاني يتضاف بعد كده: القائد التاني
    // بيتسأل، لأن الطرد من غير سؤال حد تاني مش حاجة هو وافق عليها.
    if (warnAuto && authority.isOwner(senderNumber)) {
      // المسار الوحيد اللي البوت بيعمل فيه فعل على شخص من غير سؤال: الحد
      // اللي صاحب البوت حدده بنفسه. وبيتبلغ باللي حصل وبالعدّ، فمش ساكت.
      const removed = await groups.kick(groupJid, t.jid);
      warnings.closedByRemoval(groupJid, t.jid);
      await send(groupJid, copy.services.groupWarnRemoved({
        name: t.name || t.number || 'العضو', count, limit: warnLimit
      }));
      audit(senderNumber, 'wa.group.warn_removed', { target: t.jid, count, limit: warnLimit });
      return { action: 'warn', target: t, count, limit: warnLimit, outcome: 'removed', removed };
    }
    return { action: 'warn', target: t, count, limit: warnLimit, outcome: 'ask' };
  }

  // التنفيذ: المنشن قبل الطرد، لأن اللي اتطرد مش هينفع يتعمله منشن.
  async function execute({ groupJid, actions, messageId, quoted, senderNumber }) {
    const ordered = [...actions].sort((a, b) => (a.action === 'mention' ? -1 : b.action === 'mention' ? 1 : 0));
    const done = [];
    for (const a of ordered) {
      try {
        let res = null;
        if (a.action === 'kick') res = await groups.kick(groupJid, a.target);
        else if (a.action === 'ban') res = await groups.ban(groupJid, a.target);
        else if (a.action === 'restrict') res = await groups.restrict(groupJid, a.target);
        else if (a.action === 'mention') res = await groups.mention(groupJid, a.text, [a.target]);
        else if (a.action === 'warn') {
          res = await warnMember({ groupJid, senderNumber, target: a.target, reason: a.text });
          if (res.outcome === 'ask') {
            // وصل الحد ومش مسموح يطرد لوحده: بيسأل صاحب الأمر.
            const copy = require('../bot/copy');
            res.asked = addPending({ groupJid, senderNumber, actions: [{ action: 'kick', target: a.target }] });
            await send(groupJid, copy.services.groupWarnThreshold({
              name: res.target.name || res.target.number || 'العضو', count: res.count, limit: res.limit
            }));
          }
        }
        else if (a.action === 'warnings') {
          res = { action: 'warnings', rows: warnings ? warnings.summary(groupJid) : [] };
        }
        else if (a.action === 'reset_warn') {
          const t = await groups.resolveTarget(groupJid, a.target);
          const cleared = warnings ? warnings.reset(groupJid, t.jid) : 0;
          res = { action: 'reset_warn', target: t, cleared };
        }
        else if (a.action === 'subject') res = await groups.updateSubject(groupJid, a.text || a.target);
        else if (a.action === 'description') res = await groups.updateDescription(groupJid, a.text || a.target);
        else if (a.action === 'photo') res = await groups.updatePhoto(groupJid, a.target || a.text);
        else if (a.action === 'announce') res = await groups.setAnnouncement(groupJid, true);
        else if (a.action === 'open_group') res = await groups.setAnnouncement(groupJid, false);
        else if (a.action === 'join_requests') res = await groups.joinRequests(groupJid);
        else if (a.action === 'approve_join') res = await groups.decideJoinRequest(groupJid, a.target, true);
        else if (a.action === 'reject_join') res = await groups.decideJoinRequest(groupJid, a.target, false);
        else if (a.action === 'add') res = await groups.addParticipant(groupJid, a.target);
        // رجوع آخر طرد عمله فلتر الصور: الرقم متسجل في إعدادات الجروب لحظة
        // الطرد، فمفيش تخمين مين كان. بيتنفذ مرة واحدة والصف بيتشال بعده.
        else if (a.action === 'restore') {
          if (!settings) throw new Error('مفيش مخزن إعدادات في التشغيل ده');
          const raw = settings.get(groupJid, 'last_image_kick', '');
          let rec = null;
          try { rec = raw ? JSON.parse(raw) : null; } catch (_) { rec = null; }
          if (!rec || !rec.number) throw new Error('مفيش طرد من فلتر الصور متسجل في الجروب ده');
          res = await groups.addParticipant(groupJid, rec.number);
          settings.set(groupJid, 'last_image_kick', '', { by: senderNumber });
          log('wa.group.restore', `corr=${logsafe.corr(groupJid)} ${logsafe.tag(rec.number)}`);
        }
        else if (a.action === 'invite_link') res = await groups.inviteLink(groupJid);
        else if (a.action === 'block') res = await groups.block(a.target, groupJid);
        else if (a.action === 'unblock') res = await groups.unblock(a.target, groupJid);
        else if (a.action === 'revoke') res = await groups.revokeInvite(groupJid);
        else if (a.action === 'delete') res = await groups.deleteMessage(groupJid, quoted || { messageId });
        else if (a.action === 'pin') res = await groups.pin(groupJid, quoted || { messageId });
        // مفتاح فلتر الشتيمة: لكل جروب، وبيتخزن في نفس الداتابيز. القفلة
        // بتتنفذ بأمره من غير تأكيد (مش فعل على حد)، وبتتسجل في نفس سجل
        // التدقيق عشان يبان إمتى اتقفل ومين قفله.
        else if (a.action === 'profanity_off' || a.action === 'profanity_on') {
          if (!settings) throw new Error('مفيش مخزن إعدادات في التشغيل ده');
          const on = a.action === 'profanity_on';
          settings.set(groupJid, 'profanity', on, { by: senderNumber });
          res = { action: a.action, on };
          log('wa.group.profanity_switch', `${on ? 'on' : 'off'} corr=${logsafe.corr(groupJid)}`);
        }
        else if (a.action === 'read_member') {
          // القراءة نفسها. مفيش وصول هنا غير بعد موافقة صاحب البوت على الشخص
          // ده والسؤال ده؛ والصف المستني بيتقفل بعد القرار فمفيش إذن بيتعاد.
          const t = await groups.resolveTarget(groupJid, a.target);
          // بنقرا المحادثة كلها بالترتيب — مين قال إيه ورد على مين — والسؤال
          // بيتجاوب عن الشخص ده من غير ما نعزل رسالته عن سياقها.
          const rows = messages ? messages.conversation({ groupJid, limit: 100 }) : [];
          res = { action: 'read_member', target: t, question: a.text || a.question || '', rows };
        }
        else if (a.action === 'profanity_status') {
          const on = settings ? settings.get(groupJid, 'profanity', true) !== false : true;
          res = { action: 'profanity_status', on };
        }
        // الطرد/الحظر حصل: تحذيرات الشخص المفتوحة بتتقفل، فمش بيفضل محسوب
        // كإنه لسه في الجروب.
        if (warnings && res && res.target && (a.action === 'kick' || a.action === 'ban')) {
          warnings.closedByRemoval(groupJid, res.target.jid);
        }
        done.push({ action: a.action, ok: true, result: res });
        audit(senderNumber, `wa.group.${a.action}`, { target: a.target, result: res });
      } catch (err) {
        done.push({ action: a.action, ok: false, code: err.code || null, message: err.message });
        audit(senderNumber, `wa.group.${a.action}.failed`, { target: a.target, code: err.code || null, message: err.message });
        // أول فشل بيوقف الباقي: لو الطرد فشل مش معنى كده نكمل على حاجة تانية.
        break;
      }
    }
    return done;
  }

  function replyFor(done) {
    const bad = done.find((d) => !d.ok);
    if (!bad) return null;
    const copy = require('../bot/copy');
    return copy.services.groupFailure({ code: bad.code, action: bad.action });
  }

  // الرد على اللي اتنفذ بيتكتب من الموديل، والحقائق بتروحله كبيانات مش كجملة.
  // لو الموديل مش موجود، بنرجع للنص الثابت (احتياطي معلّم). ومفيش رد بيقول
  // نجاح لحاجة فشلت: لو فيه فشل والرد قال "اتنفذ"، بنرمي رد الموديل.
  async function reportLine({ done, groupName: gname }) {
    const copy = require('../bot/copy');
    const facts = done.map((d) => ({
      action: d.action,
      ok: d.ok === true,
      code: d.code || null,
      target: (d.result && d.result.target && (d.result.target.name || d.result.target.number)) || null
    }));
    try {
      if (!provider || typeof provider.chat !== 'function') throw new Error('no model');
      const out = await provider.chat({
        messages: [
          { role: 'system', content: 'عندك نتيجة عملية اتعملت في جروب واتساب، كبيانات. اكتب سطر واحد بالمصري يقول اللي حصل فعلًا: إيه، ومين، والنتيجة. لو حاجة فشلت قول إنها فشلت ومتقولش إنها تمت. من غير مبالغة ومن غير تنسيق.' },
          { role: 'user', content: JSON.stringify({ group: gname || '', results: facts }) }
        ],
        temperature: 0.4
      });
      const text = out && out.message && typeof out.message.content === 'string' ? out.message.content.trim() : '';
      if (!text) throw new Error('empty');
      const anyFailed = facts.some((f) => !f.ok);
      if (anyFailed && /اتنفذ|تم بنجاح|عملتها/.test(text)) throw new Error('claims success');
      return text.slice(0, 400);
    } catch (err) {
      logger.warn('جروب: رد الموديل على النتيجة مش متاح —', err.message);
      return copy.services.groupDoneFallback({ actions: done.filter((d) => d.ok).map((d) => d.action) });
    }
  }

  // الرد على سؤال عن كلام حد: من الرسايل المحفوظة بس. لو مفيش رسايل،
  // بنقول مفيش — مفيش اختراع ملخص لرسايل البوت ما شفهاش.
  async function readAnswer({ result }) {
    const copy = require('../bot/copy');
    const name = (result.target && (result.target.name || result.target.number)) || 'العضو';
    const rows = (result && result.rows) || [];
    if (!rows.length) return copy.services.groupReadNothing({ name });
    const facts = rows.map((r) => ({
      from: r.sender_name || r.sender_number || '',
      about: r.sender_jid === result.target.jid ? 'ده الشخص اللي بيسأل عنه' : '',
      text: r.text,
      replying_to: r.reply_to_sender ? `رد على ${r.reply_to_sender}` : ''
    }));
    try {
      if (!provider || typeof provider.chat !== 'function') throw new Error('no model');
      const out = await provider.chat({
        messages: [
          { role: 'system', content: 'عندك محادثة جروب واتساب بالترتيب، وسؤال صاحب الجروب عن كلام عضو معين فيها. جاوب على سؤاله عن الشخص ده من المحادثة دي بس — خد في اعتبارك اللي كان بيرد على مين. متقولش حاجة مش موجودة، ولو المحادثة مش كفاية قول كده. بالمصري، تلات سطور بالكتير.' },
          { role: 'user', content: JSON.stringify({ question: result.question || '', member: name, messages: facts }) }
        ],
        temperature: 0.3
      });
      const text = out && out.message && typeof out.message.content === 'string' ? out.message.content.trim() : '';
      if (!text) throw new Error('empty');
      return text.slice(0, 800);
    } catch (err) {
      logger.warn('جروب: رد القراءة بالموديل مش متاح —', err.message);
      return facts.map((f) => `- ${f.text}`).join('\n');
    }
  }

  async function runActions({ groupJid, senderNumber, actions, messageId, quoted, groupName: gname }) {
    const done = await execute({ groupJid, actions, messageId, quoted, senderNumber });
    const name = gname || '';
    const failure = replyFor(done);
    if (failure) await send(groupJid, failure);
    else {
      const copy = require('../bot/copy');
      // الرد الافتراضي بيسمّي اللي اتنفذ؛ وقراءة التحذيرات وتصفيرها ليهم رد
      // فيه الأرقام نفسها، مش كلمة عامة.
      const lines = [];
      let onlyRead = false;
      for (const d of done) {
        // قراءة رسايل عضو: الرد بيروح لصاحبه في الخاص، ومفيش حاجة عن المحتوى
        // بتتبعت في الجروب.
        if (d.result && d.result.action === 'read_member') {
          onlyRead = true;
          const answer = await readAnswer({ result: d.result });
          if (notifyOwner) {
            try { await notifyOwner(answer); } catch (err) { logger.warn('جروب: رد القراءة ما وصلش —', err.message); }
          }
          continue;
        }
        // لينك الدعوة باب دخول: بيروح للشات الخاص بس، ومش بيتكتب في الجروب.
        if (d.result && d.result.action === 'invite_link') {
          // اللينك بيروح للخاص بس، ولو الإرسال فشل الجروب ما يتقالهوش إنه اتبعت.
          let delivered = false;
          if (d.result.code && notifyOwner) {
            try {
              await notifyOwner(copy.services.groupInviteLink({ link: `https://chat.whatsapp.com/${d.result.code}` }));
              delivered = true;
            } catch (err) { logger.warn('جروب: لينك الدعوة ما وصلش للخاص —', err && err.message); }
          }
          lines.push(delivered
            ? copy.services.groupInviteSent({ hasLink: true })
            : copy.services.groupInviteNotSent());
          continue;
        }
        if (d.result && d.result.action === 'join_requests') {
          lines.push(copy.services.groupJoinRequests({ requests: d.result.requests || [] }));
          continue;
        }
        if (d.result && d.result.action === 'profanity_off') lines.push(copy.services.groupProfanityOff());
        else if (d.result && d.result.action === 'profanity_on') lines.push(copy.services.groupProfanityOn());
        else if (d.result && d.result.action === 'profanity_status') lines.push(copy.services.groupProfanityStatus({ on: d.result.on !== false }));
        else if (d.result && d.result.action === 'warnings') lines.push(copy.services.groupWarnList({ rows: d.result.rows }));
        else if (d.result && d.result.action === 'reset_warn') {
          const t = d.result.target || {};
          lines.push(copy.services.groupWarnReset({ name: t.name || t.number || '' }));
        }
      }
      if (!lines.length && !onlyRead) lines.push(await reportLine({ done, groupName: name }));
      if (lines.length) await send(groupJid, lines.join('\n'));
    }
    return done;
  }

  async function handle({ groupJid, groupName = '', senderJid, senderNumber, senderName, text, quoted, messageId, mentioned = false, replyToBot = false, wakeWord = false, mentionedJids = [] }) {
    const copy = require('../bot/copy');
    if (!g.enabled) return { ignored: 'disabled' };
    if (!groups.isGroup(groupJid)) return { ignored: 'not_group' };

    // ٠) الشرط البنيوي اللي بيفتح الكلام: منشن للبوت، أو رد على رسالة منه،
    // أو اسمه في الرسالة («يا بوت» / «يا AI»).
    //
    // التلاتة دي أبواب دخول مش معنى: الباب بيفتح، والموديل بعد كده هو اللي
    // بيقرر الرسالة عايزة إيه. اسم البوت تحديدًا doorbell — مش قايمة كلمات
    // بتحدد المعنى، وده اللي صاحب البوت رافضه. اللي بيعدّل هنا بعدين: ميحوّلش
    // الاسم لقايمة أوامر، وميشيلهوش بحجة إنه قايمة كلمات.
    //
    // وباب رابع: لو فيه طلب مستني تأكيد من نفس الرقم في نفس الجروب، فالبوت هو
    // اللي سأل، وأي رد منه إجابة على السؤال — من غير منشن ومن غير رد على
    // الرسالة. قبل كده البوت كان بيقول «رد «أيوه»» و«أيوه» عادية كانت
    // بتتقفل كـnot_addressed والطلب يموت بعد دقيقتين.
    //
    // الشرط ده قبل فحص السلطة وقبل أي موديل: رسالة عادية في الجروب — حتى من
    // رقم صاحب البوت — مبتوصلش لحاجة بعد كده خالص.
    if (!mentioned && !replyToBot && !wakeWord && !pendingFor(groupJid, senderNumber)) return { ignored: 'not_addressed' };
    // ١) الحاجز: مين يحق له يأمر. مفيش موديل، مفيش رد، مفيش تنفيذ.
    if (!authority.isCommander({ groupJid, senderNumber })) {
      audit(senderNumber || 'unknown', 'wa.group.denied', { group: groupJid, sender: senderJid });
      log('wa.group.denied', `${logsafe.tag(senderNumber || senderJid)} في corr=${logsafe.corr(groupJid)}`);
      // مفيش تنفيذ ومفيش رد في الجروب، بس مش ساكت: صاحب البوت بيتبلغ في الخاص
      // إن حد طلب حاجة مش من حقه. البلاغ بيروح له هو، مش للجروب.
      if (notifyOwner) {
        // دوره في الجروب بيتقرا من قايمة الأعضاء الحالية، مش من علم مخزّن:
        // اللي اترقّى أو اتنزّل بعد آخر رسالة لازم يظهر بحالته دلوقتي. ولو
        // القراءة فشلت بنقول مش عارف، مش بنفترض عضو ولا أدمن.
        let role = 'unknown';
        try {
          const list = await groups.participants(groupJid);
          const me = list.find((p) => p.jid === senderJid)
            || list.find((p) => p.number && p.number === senderNumber);
          if (me) role = me.admin ? 'admin' : 'member';
        } catch (err) {
          logger.warn('جروب: مش قادر أقرا أعضاء الجروب —', err.message);
        }
        try {
          await notifyOwner(copy.services.groupRefusedOrder({
            from: senderName || senderNumber || 'حد',
            text: String(text || ''),
            role
          }));
        } catch (err) {
          logger.warn('جروب: بلاغ الرفض ما وصلش —', err.message);
        }
      }
      return { ignored: 'not_commander' };
    }

    const body = String(text || '').trim();
    if (!body) return { ignored: 'empty' };

    // 2) طلب مستني تأكيد من نفس الرقم
    const pending = pendingFor(groupJid, senderNumber);
    if (pending) {
      if (pending.expires_at && Date.parse(pending.expires_at) < Date.now()) {
        expire(pending);
        await send(groupJid, copy.services.groupConfirmExpired());
        return { handled: 'confirm_expired', id: pending.id };
      }
      let decision = 'new';
      try {
        decision = await classifyConfirmation({ row: pending, text: body });
      } catch (err) {
        logger.warn('جروب: مش قادر أقرا رد التأكيد —', err.message);
        await send(groupJid, copy.services.groupCantRead());
        return { handled: 'confirm_unreadable', id: pending.id };
      }
      if (decision === 'deny') {
        const wasRead = (JSON.parse(pending.payload_json || '[]') || []).some((a) => a.action === 'read_member');
        finish(pending, 'denied', null);
        // الرفض حاله واضحة: مفيش قراءة حصلت، ومفيش ملخص اتبعت.
        await send(groupJid, wasRead ? copy.services.groupReadDeclined() : copy.services.groupCancelled());
        return { handled: 'denied', id: pending.id };
      }
      if (decision === 'approve') {
        const actions = JSON.parse(pending.payload_json || '[]');
        const done = await runActions({ groupJid, senderNumber, actions, messageId, quoted, groupName });
        finish(pending, done.every((d) => d.ok) ? 'done' : 'failed', done);
        return { handled: 'approved', id: pending.id, done };
      }
      // أمر جديد: الطلب القديم بيتلغي، والرسالة بتتعامل كأمر جديد.
      finish(pending, 'superseded', null);
    }

    // 3) تحويل الرسالة لأمر
    // أرقام اللي اتعمل لهم منشن في الرسالة (غير البوت): بتحدد الشخص المستهدف.
    let mentionedNumbers = [];
    if (Array.isArray(mentionedJids) && mentionedJids.length) {
      let botNumber = '';
      try { botNumber = groups.numberIn(await groups.botJid()); } catch (_) {}
      mentionedNumbers = mentionedJids.map((j) => groups.numberIn(j)).filter((n) => n && n !== botNumber);
    }
    let actions = [];
    try {
      actions = await parseOrder({ groupJid, text: body, mentions: mentionedNumbers || [] });
    } catch (err) {
      logger.warn('جروب: مش قادر أفهم الأمر —', err.message);
      await send(groupJid, copy.services.groupCantRead());
      return { handled: 'unreadable' };
    }
    if (actions && actions.ask) {
      await send(groupJid, copy.services.groupNeedClarify({ question: actions.ask }));
      return { handled: 'clarify', question: actions.ask };
    }
    if (!actions.length) {
      audit(senderNumber, 'wa.group.not_an_order', body.slice(0, 120));
      if (g.replyOnUnknown) await send(groupJid, copy.services.groupNotAnOrder());
      return { handled: 'not_an_order' };
    }

    // 3-ب) قراءة رسايل حد: موافقة الأول، على الشخص ده والسؤال ده.
    // مفيش قراءة جزئية ولا ملخص محفوظ بيتقدم كإنه قراءة جديدة.
    const readAsk = actions.find((a) => a.action === 'read_member');
    if (readAsk) {
      let t = null;
      try {
        t = await groups.resolveTarget(groupJid, readAsk.target);
      } catch (err) {
        await send(groupJid, copy.services.groupFailure({ code: err.code, action: 'read_member' }));
        return { handled: 'read_target_failed', code: err.code };
      }
      const id = addPending({
        groupJid,
        senderNumber,
        actions: [{ action: 'read_member', target: t.jid, text: body, question: body }]
      });
      audit(senderNumber, 'wa.group.read_consent_requested', { id, target: t.jid });
      await send(groupJid, copy.services.groupReadAsk({
        name: t.name || t.number || 'العضو',
        minutes: Math.max(1, Math.round(ttlSec / 60))
      }));
      return { handled: 'read_consent_requested', id };
    }

    // 4) الفعل اللي بيشيل أو بيقيّد شخص: تأكيد من صاحب الأمر الأول
    const decision = actions.map((a) => authority.decide({ groupJid, senderNumber, action: a.action }));
    const needsConfirm = decision.some((d) => d.needsConfirmation);
    if (needsConfirm) {
      // اسم الجروب للتأكيد: من الحدث لو معروف، وإلا من ميتاداتا الجروب دلوقتي.
      let name = groupName;
      if (!name && groups && typeof groups.metadata === 'function') {
        try { const meta = await groups.metadata(groupJid); name = (meta && meta.subject) || ''; } catch (_) {}
      }
      const id = addPending({ groupJid, senderNumber, actions });
      audit(senderNumber, 'wa.group.confirm_requested', { id, actions });
      await send(groupJid, copy.services.groupConfirmRequest({
        actions: actions.map((a) => ({ action: a.action, target: a.target })),
        minutes: Math.max(1, Math.round(ttlSec / 60)),
        // التأكيد بيسمّي الجروب: أغلب الغلط بيحصل في الجروب الغلط مش في الفعل.
        group: name || ''
      }));
      return { handled: 'confirm_requested', id, actions };
    }

    const done = await runActions({ groupJid, senderNumber, actions, messageId, quoted, groupName });
    return { handled: 'done', done };
  }

  // التحذير من برّه (أداة الشات الخاص): نفس الدالة اللي مسار الجروب بيستخدمها،
  // فالقواعد واحدة في المكانين.
  async function warn({ groupJid, senderNumber, target, reason }) {
    if (!g.enabled) return { error: 'disabled' };
    return warnMember({ groupJid, senderNumber, target, reason });
  }

  // قراءة العدّ وتصفيره من برّه (أداة الشات الخاص).
  function warnSummary(groupJid) {
    return warnings ? warnings.summary(groupJid) : [];
  }

  async function resetWarnings({ groupJid, target }) {
    if (!warnings) return { error: 'disabled' };
    const t = await groups.resolveTarget(groupJid, target);
    return { target: t, cleared: warnings.reset(groupJid, t.jid) };
  }

  return { handle, warn, warnMember, warnSummary, resetWarnings, parseJsonObject, pendingFor, ttlSec, warnLimit, warnAuto };
}

module.exports = { createGroupCommands, parseJsonObject, ORDER_SYSTEM, CONFIRM_SYSTEM };
