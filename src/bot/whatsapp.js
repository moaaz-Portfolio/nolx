'use strict';
// قناة واتساب. نفس عقد تليجرام بالظبط: sendMessage / editMessage /
// deleteMessage / sendChatAction / sendPhoto / sendDocument، عشان الوكيل
// وبوابة الموافقة ورسالة الحالة يشتغلوا من غير ما يتغير فيهم حرف.
//
// مفتاح الشات هنا `wa:<jid>` بدل رقم الشات في تليجرام، فصفوف قاعدة البيانات
// القديمة تفضل زي ما هي والقناتين مش بيتلخبطوا.
//
// المكتبة: @whiskeysockets/baileys — عميل واتساب ويب على WebSocket، مفيش
// متصفح. أي مكتبة تانية (whatsapp-web.js) بتشغل كروم كامل جنب متصفح البوت.
//
// قاعدة السلامة: رقم واتساب بيتحظر لو اتصرف زي بوت. الرقم ده اتوقف قبل كده
// ورجع، فالكود هنا متعمد إنه:
//   - ميعملش logout() أبدًا (ده بيلغي الجهاز من الحساب)؛
//   - ميعملش loop إعادة محاولة لا نهائي: كل تشغيل عنده سقف محاولات،
//     والمسافة بينهم بتزيد، وبعدها القناة بتقف وتقول السبب؛
//   - ميبعتش QR جديد كل ثانية: الكود بيتبعت على تليجرام مرة كل فترة،
//     ولو مفيش مسح في وقت محدد القناة بتقف بدل ما تفضل تطلب مسح؛
//   - ميعيدش المحاولة خالص لو الحساب مرفوض أو الجلسة اتلغت.
const fs = require('fs');
const logsafe = require('../security/logsafe');
const path = require('path');
const { splitMessage } = require('../utils/text');
const { loadBaileys, openAuthState, qrToPng } = require('./whatsapp-auth');
const { createChatScope } = require('../security/chat-scope');
const { matchesWakeWord } = require('../security/wake-words');
const { createProfanityFilter } = require('../security/profanity');
const { createImageGuard } = require('../security/image-guard');
const { createGroupApi } = require('./whatsapp-groups');
const copy = require('./copy');

const PREFIX = 'wa:';
const MAX_TEXT = 3500; // واتساب بيقبل أطول، بس الرسالة الطويلة بتتقري وحش

const chatKeyOf = (jid) => PREFIX + String(jid);
const jidOf = (chatKey) => {
  const s = String(chatKey || '');
  return s.startsWith(PREFIX) ? s.slice(PREFIX.length) : s;
};
const isWhatsAppKey = (chatKey) => String(chatKey || '').startsWith(PREFIX);

// لوجر صغير لـ Baileys. المكتبة بتحب تتكلم كتير، فبنمرر منها اللي يهم بس.
function quietLogger(logger) {
  const mk = () => ({
    level: 'silent',
    child: () => mk(),
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: (obj, msg) => { if (logger) logger.debug('wa: ' + (msg || JSON.stringify(obj || {}))); },
    error: (obj, msg) => { if (logger) logger.warn('wa: ' + (msg || JSON.stringify(obj || {}))); }
  });
  return mk();
}

// الادعاء إن واتساب «اتوصل» مش لحظة ما السوكيت يفتح: السوكيت بيفتح وبعدها
// السيرفر ممكن يقفله في ثانية (جلسة قديمة، 401، 515 restart)، ولو الجملة
// اتبعتت في اللحظة دي صاحبه بيقرا «اتوصل» وهو مش موصول. القاعدة: الاتصال
// لازم يفضل مفتوح مدة قبل ما نعلن، والقرار ده دالة لوحدها عشان تتختبر.
const READY_STABLE_MS = 8000;
function shouldAnnounceConnected({ ready, openedAt, now, stableMs = READY_STABLE_MS } = {}) {
  if (!ready || !openedAt) return false;
  return Number(now) - Number(openedAt) >= Math.max(0, Number(stableMs) || 0);
}

// امتداد الملف بيحدد نوعه. قبل كده كل مستند كان بيطلع application/octet-stream،
// فملف .md كان بيوصل على واتساب BIN ومالوش فتحة.
const MIME_BY_EXT = {
  '.md': 'text/markdown', '.markdown': 'text/markdown',
  '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
  '.html': 'text/html', '.xml': 'application/xml',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime'
};

function mimeFor(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}


function createWhatsApp({ config, logger, onInbound, onQr, onPairingCode, onQrBlocked, onReady, onFatal, onLog, onGroupMessage, onModerated, onImageKicked, settings, messages, warnings, groups: groupApi, scope, socketFactory, imageGuard: guard, downloadMedia: downloadMediaOpt }) {
  const baileys = loadBaileys();
  const { jidNormalizedUser, normalizeMessageContent } = baileys;

  const waCfg = config.whatsapp || {};
  const ownerNumbers = Array.isArray(waCfg.ownerNumbers) ? waCfg.ownerNumbers : [];
  const ownerPn = new Set(ownerNumbers.map((n) => `${n}@s.whatsapp.net`));
  const ownerLid = new Set((waCfg.ownerLids || []).map((l) => `${l}@lid`));
  // نطاق المحادثات: الحاجز البنيوي اللي بيتنفذ قبل أي قراءة أو رد. بيتعمل هنا
  // لو محدش مرّره، ومن غير قايمة جروبات بيرجع "رقم صاحب البوت بس" — يعني
  // الافتراضي هو الرفض.
  const chatScope = scope || createChatScope({ config, logger, note: (a, d) => note(a, d) });
  // فلتر الشتيمة: بيتنفذ على رسالة الجروب قبل أي حاجة تانية، ومن غير موديل.
  const profanity = createProfanityFilter({ config, root: config.root || process.cwd(), logger });
  // فلتر الصور: بيتنفذ على صورة الجروب قبل أي حاجة تانية. الفحص محصور بوقت،
  // ولو وقع أو اتأخر الصورة بتعدي وصاحبه بياخد خبر بالخطأ — مفيش حذف ولا طرد.
  const imageGuard = guard || createImageGuard({ config, logger });
  // مسار الطرد بتاع أوامر الجروب. بيتعمل هنا لو محدش مرّره، عشان فلتر الصور
  // يمشي على نفس الطريق من غير ما يعتمد على اللي بينادي إنه يوصّله.
  let groupsApi = groupApi || null;
  const groupOps = () => {
    if (!groupsApi) {
      groupsApi = createGroupApi({ getSock: () => sock, logger, ownerNumbers });
    }
    return groupsApi;
  };
  // عدّاد التحذيرات: إنذار فلتر الصور بيدخل فيه زي تحذير الأمر بالظبط،
  // وثلاثة إنذارات بيطردوا صاحبهم. نفس المخزن ونفس الحد.
  const warnLimit = Math.max(1, Number((waCfg.groups && waCfg.groups.warnLimit) || 3));
  const downloadMedia = downloadMediaOpt || (async (m) => baileys.downloadMediaMessage(m, 'buffer', {}, { logger }));
  const maxReconnects = Number.isFinite(Number(waCfg.maxReconnects)) ? Number(waCfg.maxReconnects) : 4;
  // كود الربط بدل الـQR: أسهل على الموبايل، ومفيش صورة لازم تتلقط.
  const pairNumber = String(waCfg.pairNumber || '').replace(/[^0-9]/g, '');
  const linkMode = waCfg.linkMode === 'qr' || !pairNumber ? 'qr' : 'pairing';
  // صورة الـQR مش بتتبعت غير لما تكون مطلوبة صريح: WA_LINK_MODE=qr أو
  // WA_QR_FALLBACK=1. غير كده، لو الربط بالكود فشل بنقول بالكلام.
  const qrAllowed = linkMode === 'qr' || waCfg.qrFallback === true;
  const maxPairAttempts = Number.isFinite(Number(waCfg.maxPairAttempts)) ? Number(waCfg.maxPairAttempts) : 3;
  const pairRetryMs = Number(waCfg.pairRetryMs) || 90000;
  let pairAttempts = 0;
  let lastCodeAt = 0;

  let sock = null;
  let auth = null;
  let ready = false;
  let stopped = false;
  let pairTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let lastQrAt = 0;
  let qrCount = 0;
  let qrBlockedNotified = false;
  let pairFailReason = '';
  const sentKeys = new Map(); // message id -> key (للتعديل والمسح)
  const seen = new Set(); // منع تكرار نفس الرسالة
  const lidCache = new Map(); // lid -> pn

  const normalize = (jid) => {
    try { return jidNormalizedUser(jid); } catch (_) { return String(jid || ''); }
  };

  function note(action, detail) {
    try { if (onLog) onLog(action, detail); } catch (_) {}
  }

  function remember(key) {
    if (!key || !key.id) return;
    sentKeys.set(key.id, key);
    if (sentKeys.size > 200) {
      const first = sentKeys.keys().next().value;
      sentKeys.delete(first);
    }
  }

  function requireSock() {
    if (!sock || !ready) throw new Error('واتساب مش متصل دلوقتي، حاول بعد شوية');
    return sock;
  }

  // هل الرسالة دي من صاحب البوت؟ واتساب بقى بيبعت LID مش الرقم في كتير من
  // الحالات، فالفحص بيشوف الرقم والـLID والاتنين مع بعض. مش بنرد على حد تاني
  // خالص، ولا بنبعتله "مش مسموح".
  function isOwnerMessage(msg) {
    const key = msg.key || {};
    const ids = new Set();
    for (const j of [key.remoteJid, key.remoteJidAlt, key.participantAlt]) {
      if (j) ids.add(normalize(j));
    }
    for (const id of ids) {
      if (ownerPn.has(id) || ownerLid.has(id)) return true;
    }
    return false;
  }

  // الـLID اللي مش عارفين رقمه: بنحاول نحوّله، ولو مقدرناش بنسجله في اللوج
  // عشان صاحب البوت يضيفه في WA_OWNER_LIDS بدل ما يفضل مستني رد مش جاي.
  async function toPn(jid) {
    const j = normalize(jid);
    if (!j.endsWith('@lid')) return j;
    if (lidCache.has(j)) return lidCache.get(j);
    try {
      const pn = await sock.signalRepository.lidMapping.getPNForLID(j);
      if (pn) {
        const norm = normalize(pn);
        lidCache.set(j, norm);
        return norm;
      }
    } catch (_) {}
    return j;
  }

  async function resolveOwnerFromLid(msg) {
    const jid = normalize(msg.key && msg.key.remoteJid);
    if (!jid.endsWith('@lid')) return false;
    return ownerPn.has(await toPn(jid));
  }

  async function canonicalChatKey(msg) {
    const key = msg.key || {};
    const candidates = [key.remoteJidAlt, key.remoteJid].filter(Boolean).map(normalize);
    // بنفضل رقم الموبايل على الـLID عشان المحادثة تفضل واحدة لو واتساب غيّر طريقة العرض
    const pn = candidates.find((j) => j.endsWith('@s.whatsapp.net'));
    if (pn) return chatKeyOf(pn);
    const lid = candidates.find((j) => j.endsWith('@lid'));
    if (lid) {
      if (lidCache.has(lid)) return chatKeyOf(lidCache.get(lid));
      try {
        const mapped = await sock.signalRepository.lidMapping.getPNForLID(lid);
        if (mapped) {
          const norm = normalize(mapped);
          lidCache.set(lid, norm);
          return chatKeyOf(norm);
        }
      } catch (_) {}
      return chatKeyOf(lid);
    }
    return chatKeyOf(candidates[0] || '');
  }

  function textOf(msg) {
    const content = normalizeMessageContent(msg.message) || msg.message || {};
    const m = content;
    if (!m) return '';
    const direct = m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text);
    if (direct) return String(direct).trim();
    for (const k of ['imageMessage', 'videoMessage', 'documentMessage']) {
      if (m[k] && m[k].caption) return String(m[k].caption).trim();
    }
    if (m.buttonsResponseMessage) return String(m.buttonsResponseMessage.selectedDisplayText || '').trim();
    if (m.listResponseMessage) return String(m.listResponseMessage.title || '').trim();
    if (m.templateButtonReplyMessage) return String(m.templateButtonReplyMessage.selectedDisplayText || '').trim();
    return '';
  }

  // الرسالة اللي الأمر مردود عليها (لمسح أو تثبيت). المفتاح بيتجمّع هنا لأن
  // مسح رسالة حد تاني محتاج معرفة صاحبها.
  function contextOf(msg) {
    const content = normalizeMessageContent(msg.message) || {};
    return (content.extendedTextMessage && content.extendedTextMessage.contextInfo)
      || (content.imageMessage && content.imageMessage.contextInfo)
      || (content.videoMessage && content.videoMessage.contextInfo)
      || {};
  }

  function quotedOf(msg) {
    const ctx = contextOf(msg);
    const id = ctx.stanzaId || null;
    if (!id) return null;
    return {
      messageId: String(id),
      participant: ctx.participant ? normalize(ctx.participant) : null,
      fromMe: ctx.fromMe === true
    };
  }

  // هوية البوت نفسه على واتساب: الرقم اللي السوكت شايف نفسه بيه، والـLID لو
  // موجود. الاتنين بيتقارنوا بالـjid اللي في الرسالة.
  function botJids() {
    const out = new Set();
    const u = (sock && sock.user) || {};
    for (const raw of [u.id, u.lid]) {
      if (!raw) continue;
      try { out.add(normalize(raw)); } catch (_) {}
      const num = String(raw).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
      if (num) out.add(`${num}@s.whatsapp.net`);
    }
    return out;
  }

  // الشرط اللي بيخلي البوت يفتح بقه في جروب: منشن ليه، أو رد على رسالة منه.
  // ده بيتقرا من الرسالة نفسها (mentionedJid / صاحب الرسالة المردود عليها)،
  // مش من كلمة في قايمة ولا من قرار الموديل. اللي مش متوجه له مبيوصلش لأي
  // حاجة بعد كده خالص.
  function addressedToBot(msg) {
    const ctx = contextOf(msg);
    const mine = botJids();
    const list = Array.isArray(ctx.mentionedJid) ? ctx.mentionedJid : [];
    const mentioned = list.some((j) => mine.has(normalize(j)));
    const participant = ctx.participant ? normalize(ctx.participant) : '';
    const replyToBot = !!participant && mine.has(participant);
    return { mentioned, replyToBot };
  }

  async function handleUpsert(event) {
    if (!event || event.type !== 'notify') return;
    for (const msg of event.messages || []) {
      try {
        const key = msg.key || {};
        if (key.fromMe) continue;
        const rawJid = normalize(key.remoteJid);
        if (!rawJid) continue;

        // ١) الحاجز البنيوي. شات مش في النطاق = مفيش قراءة، مفيش رد، ومفيش
        // استدعاء للموديل. الشرط ده بيتنفذ هنا قبل أي حاجة تانية، ومفيش مسار
        // تاني في القناة بيوصل للمعالج من غيره. الـLID بيتحول لرقم الأول لو
        // السوكت عارف التحويل، وإلا بيفضل LID ومش بيطابق حاجة = مرفوض.
        const jid = rawJid.endsWith('@lid') ? await toPn(rawJid) : rawJid;
        if (!chatScope.isAllowedJid(jid) && !chatScope.isAllowedJid(rawJid)) {
          logger.warn(`واتساب: رسالة من شات ممنوع corr=${logsafe.corr(rawJid)} — اتجاهلت`);
          note('wa.out_of_scope', `read corr=${logsafe.corr(rawJid)}`);
          continue;
        }

        if (key.id) {
          if (seen.has(key.id)) continue;
          seen.add(key.id);
          if (seen.size > 500) seen.delete(seen.values().next().value);
        }

        let text = textOf(msg);

        // ٢) الجروب: مفيش موديل ومفيش رد من هنا. الأمر بيروح لمسار أوامر
        // الجروب، وهو اللي بيقرا رقم اللي كتب قبل أي حاجة.
        if (chatScope.isGroupJid(jid)) {
          const senderRaw = normalize(key.participant || key.participantAlt || '');
          if (!senderRaw) {
            note('wa.group_no_sender', jid);
            continue;
          }
          // اللي كتب ممكن يوصل LID كمان. بنحوله لرقم عشان مقارنة السلطة
          // تبقى بالرقم الحقيقي؛ ولو فضل LID مش معروف، مش بيطابق صاحب
          // البوت وبالتالي مش بيأمر.
          const senderJid = senderRaw.endsWith('@lid') ? await toPn(senderRaw) : senderRaw;
          // صورة في الجروب: الفحص قبل أي حاجة تانية، وقبل ما الموديل يشوفها.
          // المرفوضة بتمسح هنا والرسالة مش بتكمل للمعالج خالص.
          //   - الستيكر بيدخل الفحص زي أي صورة (المتحرك: أول فريم، وده اللي
          //     بيفتحه PIL أصلاً).
          //   - صورة "تشاهد مرة واحدة" هي صورة عادية من ناحية الفحص: نفس
          //     التنزيل ونفس القرار، ومفيش أي مسار تاني بيقراها.
          const content = normalizeMessageContent(msg.message) || {};
          const imageMsg = content.imageMessage || content.stickerMessage || null;
          if (imageMsg) {
            const verdict = await checkGroupImage({ msg, jid, jidAlt: rawJid, senderJid, senderAlt: senderRaw, key, senderName: msg.pushName || null });
            if (verdict && (verdict.action === 'kick' || verdict.action === 'warn')) continue;
          }
          if (!text) continue;
          if (onGroupMessage) {
            const addressed = addressedToBot(msg);
            // اسم البوت في الكلام بيفتح الباب كمان. ده trigger مش معنى.
            const wakeWord = matchesWakeWord(text, (waCfg.groups && waCfg.groups.wake) || {}).hit === true;

            // فلتر الشتيمة: الحذف فوري وساكت في الجروب، وصاحبه بيتبلغ في
            // الخاص. والمفتاح لكل جروب: مقفول يعني مفيش مطابقة أصلاً.
            const filterOn = settings ? settings.get(jid, 'profanity', true) !== false : true;
            const directed = addressed.mentioned === true || addressed.replyToBot === true
              || (contextOf(msg).mentionedJid || []).length > 0
              || !!quotedOf(msg);
            const hit = filterOn ? profanity.check(text, { addressed: directed }) : null;
            if (hit) {
              try {
                await sock.sendMessage(jid, { delete: { remoteJid: jid, id: key.id, fromMe: false, participant: senderJid } });
              } catch (err) {
                logger.warn('واتساب: مسح رسالة فيها شتيمة فشل —', err && err.message);
              }
              note('wa.profanity.deleted', `${chatScope.bareNumber(senderJid) || senderJid} ${hit.word}`);
              if (onModerated) {
                try {
                  await onModerated({
                    groupJid: jid,
                    groupName: chatScope.subjectOf(jid) || '',
                    senderJid,
                    senderNumber: chatScope.bareNumber(senderJid),
                    senderName: msg.pushName || null,
                    word: hit.word,
                    text
                  });
                } catch (err) { logger.warn('واتساب: بلاغ الحذف ما وصلش —', err && err.message); }
              }
              continue;
            }

            // ذاكرة الجروب: اللي وصلنا وإحنا شغالين، بعلاقة الرد.
            if (messages) {
              try {
                const q = quotedOf(msg);
                messages.record({
                  groupJid: jid,
                  messageId: key.id || '',
                  senderJid,
                  senderNumber: chatScope.bareNumber(senderJid),
                  senderName: msg.pushName || null,
                  text,
                  replyToId: q ? q.messageId : '',
                  replyToSender: q && q.participant ? chatScope.bareNumber(q.participant) || q.participant : '',
                  ts: msg.messageTimestamp ? new Date(Number(msg.messageTimestamp) * 1000).toISOString() : undefined
                });
              } catch (err) { logger.warn('واتساب: حفظ رسالة الجروب فشل —', err && err.message); }
            }

            await onGroupMessage({
              groupJid: jid,
              groupName: chatScope.subjectOf(jid) || '',
              senderJid,
              senderNumber: chatScope.bareNumber(senderJid),
              senderName: msg.pushName || null,
              text,
              messageId: key.id || null,
              quoted: quotedOf(msg),
              mentioned: addressed.mentioned,
              replyToBot: addressed.replyToBot,
              mentionedJids: (contextOf(msg).mentionedJid || []).map((j) => normalize(j)),
              wakeWord
            });
          }
          continue;
        }

        // ٣) الشات الخاص الوحيد المسموح: شات صاحب البوت مع البوت.
        const owner = isOwnerMessage(msg) || (await resolveOwnerFromLid(msg));
        const chatKey = await canonicalChatKey(msg);

        if (!owner) {
          // الحاجز فوق كان المفروض يمنع ده، ولو وصل هنا يبقى الحاجز مش شغال.
          // بنرفض برضه ونسجل، ومنبعتش ولا كلمة.
          logger.warn(`واتساب: رسالة من شات مش لصاحبه corr=${logsafe.corr(chatKey)} — اتجاهلت`);
          note('wa.denied', `corr=${logsafe.corr(chatKey)}`);
          continue;
        }

        try { await sock.readMessages([key]); } catch (_) {}
        // صورة في الخاص: بتتنزّل وبتتفحص بنفس الفلتر ونفس السياسة. الخاص
        // مابيمسحش على «مثير» — الصورة بتفضل وبتوصل للموديل مع الملاحظة.
        // قبل كده صور الخاص ما كانتش بتتفحص أصلاً ولا بتوصل.
        const privContent = normalizeMessageContent(msg.message) || {};
        const privImage = privContent.imageMessage || null;
        if (privImage) {
          const note2 = await receivePrivateImage({ msg, jid: chatKey, key, caption: text });
          text = text ? `${text}\n${note2}` : note2;
        }
        if (onInbound) {
          await onInbound({
            chatKey, fromId: jidOf(chatKey), text, channel: 'whatsapp',
            messageId: key && key.id ? key.id : null,
            isOwner: true, displayName: msg.pushName || null,
            // المسار ده شات صاحب البوت الخاص بس؛ رسايل الجروبات بتمشي على
            // onGroupMessage، فالحقيقة هنا خاصة ومفيش اسم جروب.
            chatType: 'private', chatTitle: null
          });
        }
      } catch (err) {
        logger.error('واتساب: فشل تجهيز رسالة داخلة —', err.message);
      }
    }
  }

  // صورة في الشات الخاص: نفس التنزيل ونفس الفلتر ونفس السياسة، والفرق إن
  // الخاص مابيمسحش على «مثير» — الصورة بتفضل وبتوصل للموديل مع الملاحظة.
  // إباحي في الخاص بيتمسح برضه (السياسة: مسح في كل مكان).
  async function receivePrivateImage({ msg, jid, key, caption = '' }) {
    let dest = null;
    try {
      const buf = await downloadMedia(msg);
      const name = `wa-${(key && key.id) || Date.now()}.jpg`;
      dest = path.join(config.storage.sandbox, name);
      fs.mkdirSync(config.storage.sandbox, { recursive: true });
      fs.writeFileSync(dest, buf);
      const rel = path.relative(config.storage.output, dest).split(path.sep).join('/');
      const verdict = await imageGuard.check(dest, { chatJid: jid, senderJid: jid });
      const report = async (action, removed) => {
        if (!onModerated) return;
        try {
          await onModerated({
            kind: 'image',
            groupJid: jid,
            senderJid: jid,
            senderNumber: chatScope.bareNumber(jid),
            senderName: msg.pushName || null,
            senderIsOwner: true,
            level: verdict.level || null,
            action,
            removed: !!removed,
            reasons: verdict.reasons || null,
            scores: verdict.scores || null,
            error: verdict.error || null,
            ts: Date.now()
          });
        } catch (err) { logger.warn('واتساب: بلاغ صورة الخاص ما وصلش —', err && err.message); }
      };
      if (verdict.action === 'kick') {
        let removed = false;
        try {
          await sock.sendMessage(jid, { delete: { remoteJid: jid, id: key && key.id, fromMe: false, participant: jid } });
          removed = true;
        } catch (err) { logger.warn('واتساب: مسح صورة الخاص فشل —', err && err.message); }
        try { fs.unlinkSync(dest); } catch (_) {}
        note('wa.image.private_blocked', `${chatScope.bareNumber(jid) || jid} ${verdict.level || ''}`);
        await report('kick', removed);
        return copy.model.imageBlocked({ level: verdict.level || '' });
      }
      if (verdict.action === 'warn') {
        await report('warn', false);
        return `${copy.model.imageSuggestive()}\n${copy.model.fileSavedPhoto({ rel, bytes: buf.length, caption: !!caption })}`;
      }
      if (verdict.action === 'skip-minor') {
        // سياق فيه أطفال: مفيش فحص ومفيش فعل، بس صاحب الحساب لازم يعرف إن
        // الفلتر عدّاها — زي مسار الجروب بالظبط.
        await report('skip-minor', false);
        return copy.model.imageSkippedMinor();
      }
      if (verdict.error) return `${copy.model.imageCheckFailed({ reason: verdict.error })}\n${copy.model.fileSavedPhoto({ rel, bytes: buf.length, caption: !!caption })}`;
      return copy.model.fileSavedPhoto({ rel, bytes: buf.length, caption: !!caption });
    } catch (err) {
      logger.warn('واتساب: صورة الخاص فشلت —', err && err.message);
      return copy.model.imageCheckFailed({ reason: err && err.message });
    }
  }

  // صورة في جروب: تنزيل في ملف مؤقت، فحص، وقرار.
  //   إباحي/عُري صريح: حذف فوري + طرد.
  //   خادش للحياء: حذف فوري + إنذار في الجروب.
  //   فشل أو تأخير: الصورة تعدي زي ما هي، ومفيش فعل.
  async function checkGroupImage({ msg, jid, jidAlt, senderJid, senderAlt, key, senderName }) {
    let tmp = null;
    try {
      const buf = await downloadMedia(msg);
      tmp = path.join(require('os').tmpdir(), `nolx-img-${(key && key.id) || Date.now()}.jpg`);
      fs.writeFileSync(tmp, buf);
      // الاتنين بيتبعتوا: الرقم اللي اتحوّل، والشكل اللي واتساب بعته (ممكن
      // يكون LID). قاعدة الأطفال لازم تلاقي أي واحد فيهم.
      const verdict = await imageGuard.check(tmp, { chatJid: jid, chatAlt: jidAlt, senderJid, senderAlt });
      const who = chatScope.bareNumber(senderJid) || senderJid;
      // الإجراء على صاحب البوت مش بيتقال في الجروب: التفاصيل بتروح له هو،
      // ومفيش سطر بيحرجه قدام الناس.
      const senderIsOwner = ownerPn.has(normalize(senderJid)) || ownerLid.has(normalize(senderJid));
      // «removed» بتتكتب من نتيجة الطرد الفعلية، مش من القرار.
      let removed = false;
      // «gone» حاجة تانية: الصورة نفسها بقت بعيدة — الرسالة اتمسحت أو العضو
      // خرج. سطر الجروب بيقول gone، وبلاغ صاحب الحساب بيفضل بيقول removed.
      let gone = false;

      // خادش للحياء: حذف فوري + إنذار بيدخل عدّاد التحذيرات. ثلاث إنذارات
      // = طرد، زي أي تحذير إداري تاني.
      if (verdict.action === 'warn') {
        await dropMessage(jid, key, senderJid);
        const name = senderName || who;
        // العدّاد بيتكتب بعد ما الإنذار يتبعت فعلاً. لو الإرسال وقع، مفيش
        // تحذير اتسجل: عدّاد بيرتفع على رسالة ما وصلتش بيطرد واحد ما اتنذرش.
        const next = warnings ? warnings.count(jid, senderJid) + 1 : 1;
        try {
          await sock.sendMessage(jid, { text: copy.services.groupWarn({ name, count: next, limit: warnLimit }) });
        } catch (err) {
          logger.warn('واتساب: إنذار الصورة ما اتبعتش —', err && err.message);
          note('wa.image.warn_failed', who);
          return verdict;
        }
        let count = next;
        if (warnings) {
          try {
            warnings.warn({
              groupJid: jid,
              memberJid: senderJid,
              memberNumber: who,
              memberName: name,
              by: 'image-filter',
              reason: `صورة خادشة (sexy ${Number((verdict.scores || {}).sexy || 0).toFixed(2)})`
            });
            count = warnings.count(jid, senderJid);
          } catch (err) { logger.warn('واتساب: تسجيل إنذار الصورة فشل —', err && err.message); }
        }
        note('wa.image.warned', `${who} ${count}/${warnLimit}`);
        if (count >= warnLimit) {
          const gone = await kickByFilter({ jid, senderJid, who, level: 'suggestive', senderName });
          removed = gone;
          if (gone) {
            if (warnings) warnings.closedByRemoval(jid, senderJid);
            try {
              await sock.sendMessage(jid, { text: copy.services.groupWarnRemoved({ name, count, limit: warnLimit }) });
              note('wa.image.warn_removed', who);
            } catch (err) { logger.warn('واتساب: رسالة الطرد ما اتبعتتش —', err && err.message); }
          }
        }
      }

      if (verdict.action === 'kick') {
        // نتيجتين مختلفتين: المسح (الصورة بقت بعيدة) والطرد (العضو خرج).
        // الافتراضي في نص الجروب removed:true، فلو رمينا نتيجة المسح هنا
        // الجروب بيسمع «اتشالت» والصورة لسه واقفة.
        const dropped = await dropMessage(jid, key, senderJid);
        removed = await kickByFilter({ jid, senderJid, who, level: verdict.level, senderName });
        gone = !!(dropped || removed);
      }

      // سطر ظاهر في الجروب اللي حصل فيه الإجراء: القرار بس، من غير أرقام
      // ومن غير طبقات — دي بتروح لصاحب الحساب في الخاص. حالة «مثير» عندها
      // سطرها أصلاً (الإنذار اللي بيدخل العدّاد)، فالزيادة هنا للطرد بس.
      if (!senderIsOwner && verdict.action === 'kick') {
        try {
          await sock.sendMessage(jid, { text: copy.services.imageRemovedNotice({ name: senderName || who, kicked: removed, removed: gone }) });
          note('wa.image.notice', `${who} ${removed ? 'kicked' : 'stayed'}`);
        } catch (err) { logger.warn('واتساب: سطر الفلتر في الجروب ما اتبعتش —', err && err.message); }
      }

      const worthTelling = verdict.action === 'kick' || verdict.action === 'warn'
        || verdict.action === 'skip-minor' || !!verdict.error;
      if (worthTelling && onModerated) {
        try {
          await onModerated({
            kind: 'image',
            groupJid: jid,
            groupName: chatScope.subjectOf(jid) || '',
            senderJid,
            senderNumber: who,
            senderName,
            level: verdict.level,
            action: verdict.action,
            removed,
            senderIsOwner,
            reasons: verdict.reasons || null,
            scores: verdict.scores || null,
            error: verdict.error || null,
            ts: Date.now()
          });
        } catch (err) { logger.warn('واتساب: بلاغ الصورة ما وصلش —', err && err.message); }
      }
      return verdict;
    } catch (err) {
      logger.warn('واتساب: فحص صورة فشل —', err && err.message);
      return null;
    } finally {
      if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} }
    }
  }

  // الطرد من فلتر الصور بيمشي على نفس مسار أمر الطرد: نفس فحص الأدمن
  // (assertMayAct) ونفس قراءة كود واتساب (403 = اترفض). من غير كده البوت
  // بيحاول يشيل أدمن أو صاحب البوت، ويقول لصاحبه «طردت» وهو لسه في الجروب.
  async function kickByFilter({ jid, senderJid, who, level, senderName }) {
    try {
      await groupOps().kick(jid, senderJid);
      note('wa.image.kicked', `${who} ${level}`);
      if (onImageKicked) {
        try {
          await onImageKicked({
            groupJid: jid,
            senderJid,
            senderNumber: who,
            senderName: senderName || null,
            level,
            ts: Date.now()
          });
        } catch (err) { logger.warn('واتساب: تسجيل الطرد للرجوع فشل —', err && err.message); }
      }
      return true;
    } catch (err) {
      // مفيش «طردت» كدبة: الرسالة اتمسحت، والعضو فضل، وصاحبه هيقرا السبب.
      // مفيش رقم خام في اللوج: نفس treatment الـcorr/tag اللي في logsafe.
      logger.warn(`واتساب: طرد ${logsafe.tag(who)} من فلتر الصور اترفض —`, err && err.message);
      note('wa.image.kick_refused', `${who} ${String(err && err.message).slice(0, 80)}`);
      return false;
    }
  }

  // حذف رسالة الجروب بهدوء: الفشل بيتسجل ومش بيوقف أي حاجة.
  async function dropMessage(jid, key, participant) {
    try {
      await sock.sendMessage(jid, { delete: { remoteJid: jid, id: key.id, fromMe: false, participant } });
      return true;
    } catch (err) {
      logger.warn('واتساب: مسح رسالة فشل —', err && err.message);
      return false;
    }
  }

  // بنحوّل أرقام صاحب البوت لـLID مرة واحدة بعد الاتصال، عشان الفحص يشتغل
  // حتى لو واتساب بعت الرسالة بالـLID بس.
  async function primeOwnerLids() {
    if (!sock || !ownerNumbers.length) return;
    const mapping = sock.signalRepository && sock.signalRepository.lidMapping;
    if (!mapping || typeof mapping.getLIDForPN !== 'function') return;
    for (const num of ownerNumbers) {
      const pn = `${num}@s.whatsapp.net`;
      try {
        const lid = await mapping.getLIDForPN(pn);
        if (lid) ownerLid.add(normalize(lid));
      } catch (_) {}
    }
  }

  function scheduleReconnect(code) {
    if (stopped) return;
    if (reconnectAttempts >= maxReconnects) {
      stopped = true;
      note('wa.reconnect_giveup', String(reconnectAttempts));
      onFatal('reconnectLimit').catch(() => {});
      return;
    }
    reconnectAttempts += 1;
    // 515 = إعادة ربط مطلوبة بعد المسح، بتتنفذ فورًا. غير كده المسافة بتتضاعف
    // لحد ٥ دقايق. سقف المحاولات مقصود: حلقة إعادة اتصال على رقم اتحظر قبل
    // كده هي أسرع طريق لحظر تاني.
    const delay = code === 515 ? 0 : Math.min(300000, 5000 * 2 ** (reconnectAttempts - 1));
    logger.warn(`واتساب: هعيد المحاولة بعد ${Math.round(delay / 1000)} ثانية (محاولة ${reconnectAttempts}/${maxReconnects})`);
    note('wa.reconnect', `${reconnectAttempts}/${maxReconnects} after ${delay}ms`);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket()
        .then(() => sock.connect())
        .catch((err) => logger.debug('wa reconnect failed', err.message));
    }, delay);
  }

  const isRegistered = () => !!(auth && auth.state && auth.state.creds && auth.state.creds.registered);

  // طلب كود ربط 8 حروف. واتساب بيرفض الطلب لو الرقم غلط أو اتطلب كتير
  // (rate-overlimit)، والبايلز بيرفض الـpromise في الحالتين — بنمسكها ونسجلها
  // بدل ما تبقى unhandled rejection.
  async function requestCode() {
    const now = Date.now();
    if (pairAttempts > 0 && now - lastCodeAt < pairRetryMs) return;
    pairAttempts += 1;
    lastCodeAt = now;
    try {
      const code = await sock.requestPairingCode(pairNumber);
      logger.info('واتساب: كود الربط اتولد');
      note('wa.pairing_code', `attempt ${pairAttempts}`);
      if (onPairingCode) await onPairingCode(code, { attempt: pairAttempts });
    } catch (err) {
      logger.error('واتساب: طلب كود الربط فشل —', err.message);
      pairFailReason = String(err.message || '').slice(0, 160);
      note('wa.pairing_code_failed', String(err.message).slice(0, 200));
      // بعد ما المحاولات تخلص بنرجع للـQR بدل ما القناة تفضل ساكتة.
      if (pairAttempts >= maxPairAttempts) {
        logger.warn(qrAllowed
          ? 'واتساب: خلصت محاولات كود الربط — هبعت QR كبديل'
          : 'واتساب: خلصت محاولات كود الربط — مش هبعت QR (مقفول)');
      }
    }
  }

  let stableTimer = null;
  let openedAt = 0;

  async function onConnectionUpdate(update) {
    const { connection, lastDisconnect, qr, isNewLogin } = update || {};

    if (qr) {
      qrCount += 1;
      // حدث الـQR بيوصل حتى في وضع كود الربط. البايلز نفسه بيقول استخدمه
      // كإشارة إن السوكت جاهز، مش إنك تطلب الكود قبل كده.
      if (linkMode === 'pairing' && !isRegistered() && pairAttempts < maxPairAttempts) {
        await requestCode();
        return;
      }
      // الـQR مش خطوة روتينية: يا إما الوضع نفسه qr، يا إما كود الربط فشل
      // بالفعل واستنفد محاولاته. غير كده مفيش صورة.
      const pairingFailed = pairAttempts >= maxPairAttempts || !!pairFailReason;
      if (!qrAllowed || (linkMode !== 'qr' && !pairingFailed)) {
        // مفيش صورة QR من غير طلب صريح. بنقول مرة واحدة إن الربط محتاج
        // تدخل منه، وبنسيب القناة مقفولة.
        if (!qrBlockedNotified) {
          qrBlockedNotified = true;
          note('wa.qr_blocked', `attempt ${qrCount}, pair attempts ${pairAttempts}`);
          logger.warn('واتساب: محتاج ربط، والـQR مقفول (WA_QR_FALLBACK مش متظبط) — مش هبعت صورة');
          if (onQrBlocked) {
            try { await onQrBlocked({ qrCount, pairAttempts, reason: pairFailReason }); } catch (err) {
              logger.error('واتساب: مقدرتش أقول إن الربط فشل —', err.message);
            }
          }
        }
        return;
      }
      const now = Date.now();
      const minGap = Number(waCfg.qrMinIntervalMs) || 45000;
      if (qrCount === 1 || now - lastQrAt >= minGap) {
        lastQrAt = now;
        try {
          if (onQr) await onQr(qr, { attempt: qrCount });
        } catch (err) {
          logger.error('واتساب: مقدرتش أبعت الـQR —', err.message);
        }
      }
      return;
    }

    if (connection === 'open') {
      ready = true;
      reconnectAttempts = 0;
      openedAt = Date.now();
      if (pairTimer) { clearTimeout(pairTimer); pairTimer = null; }
      // مش بنعلن هنا. بنستنى المدة، ولو الاتصال فضل مفتوح نعلن — والأودت
      // بيتكتب في نفس اللحظة دي، مش لحظة الفتح.
      if (stableTimer) clearTimeout(stableTimer);
      const newLogin = !!isNewLogin;
      const announce = async () => {
        if (!shouldAnnounceConnected({ ready, openedAt, now: Date.now() })) {
          logger.info('واتساب: الاتصال قفل قبل ما يثبت — مش هعلن إنه اتوصل');
          return;
        }
        logger.info(`واتساب اتوصل${newLogin ? ' (جهاز جديد اتضاف)' : ''}`);
        note('wa.connected', newLogin ? 'new-login' : 'resumed');
        try { await primeOwnerLids(); } catch (err) { logger.debug('wa primeOwnerLids', err.message); }
        if (onReady) {
          try { await onReady({ isNewLogin: newLogin }); } catch (err) { logger.debug('wa onReady', err.message); }
        }
      };
      stableTimer = setTimeout(() => { stableTimer = null; announce().catch(() => {}); }, READY_STABLE_MS);
      if (stableTimer.unref) stableTimer.unref();

      // ميتاداتا الجروبات اللي البوت عضو فيها: بتتقرا مرة عند الاتصال، من غير
      // قراءة أي رسالة. منها أسماء الجروبات لأوامر الجروب، ومنها تحويل أسماء
      // المنع لـjid. فشلها مش بيمنع القناة، بس بيسيب الأسماء من غير تحويل.
      try {
        if (typeof sock.groupFetchAllParticipating === 'function') {
          const out = await chatScope.resolveNames(() => sock.groupFetchAllParticipating());
          logger.info(`واتساب: ${out.resolved} جروب معروف، و${out.unresolved.length} اسم منع مش لاقي جروب`);
        }
      } catch (err) {
        logger.warn('واتساب: قراءة ميتاداتا الجروبات فشلت —', err.message);
      }
      return;
    }

    if (connection === 'close') {
      ready = false;
      const code = (lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        && lastDisconnect.error.output.statusCode) || null;
      const reason = code === 401 ? 'loggedOut'
        : code === 440 ? 'connectionReplaced'
          : code === 403 ? 'forbidden'
            : code === 411 ? 'multideviceMismatch'
              : code === 515 ? 'restartRequired'
                : code ? String(code) : 'unknown';
      if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
      logger.warn(`واتساب: الاتصال قفل (${reason})`);
      note('wa.disconnected', reason);
      if (stopped) return;

      if (code === 401 || code === 403 || code === 411) {
        // الجلسة باظت أو الحساب مرفوض. مفيش إعادة محاولة ببيانات ميتة،
        // ومفيش logout() كمان — القناة بتقف والتشغيل الجاي بيطلع QR جديد.
        stopped = true;
        await onFatal(reason);
        return;
      }
      if (code === 440) {
        // نسخة تانية فتحت بنفس الجلسة. لو فضلنا نحاول، الاتنين بيتخانقوا.
        stopped = true;
        await onFatal(reason);
        return;
      }
      scheduleReconnect(code);
    }
  }

  async function openSocket() {
    const makeSock = socketFactory || baileys.makeWASocket;
    sock = makeSock({
      auth: auth.state,
      logger: quietLogger(logger),
      autoConnect: false,
      // إعادة المحاولة كلها بإيدينا (scheduleReconnect) عشان السقف يتحكم فيه
      reconnect: false,
      markOnlineOnConnect: !!waCfg.markOnline,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: Number(waCfg.connectTimeoutMs) || 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 30000,
      retryRequestDelayMs: 500,
      qrTimeout: 60000,
      browser: ['NOLX', 'Chrome', '1.0.0'],
      getMessage: async () => undefined
    });

    sock.ev.on('creds.update', async () => {
      try { await auth.saveCreds(); } catch (err) { logger.error('واتساب: حفظ الجلسة فشل —', err.message); }
    });
    sock.ev.on('connection.update', (u) => { onConnectionUpdate(u).catch((e) => logger.error('wa update', e.message)); });
    sock.ev.on('messages.upsert', (e) => { handleUpsert(e).catch((err) => logger.error('wa upsert', err.message)); });
    sock.ev.on('lid-mapping.update', (m) => {
      try {
        if (m && m.pn && m.lid) {
          lidCache.set(normalize(m.lid), normalize(m.pn));
          if (ownerPn.has(normalize(m.pn))) ownerLid.add(normalize(m.lid));
        }
      } catch (_) {}
    });
    return sock;
  }

  async function start() {
    if (stopped) throw new Error('قناة واتساب مقفولة');
    auth = await openAuthState(waCfg.authDir, logger);
    logger.info(`جلسة واتساب: ${auth.kind} — ${auth.where}`);

    await openSocket();

    const pairMs = Number(waCfg.pairTimeoutMs) || 600000;
    if (!auth.state.creds.registered) {
      pairTimer = setTimeout(() => {
        if (ready || stopped) return;
        stopped = true;
        logger.warn('واتساب: مفيش مسح للـQR في الوقت المحدد — قفلت القناة بدل ما أفضل أطلب مسح');
        note('wa.pair_timeout', String(pairMs));
        try { if (sock) sock.end(undefined); } catch (_) {}
        if (onFatal) onFatal('pairTimeout').catch(() => {});
      }, pairMs);
      if (pairTimer.unref) pairTimer.unref();
    }

    await sock.connect();
    return { kind: auth.kind, where: auth.where, registered: !!auth.state.creds.registered };
  }

  function stop() {
    stopped = true;
    ready = false;
    if (pairTimer) { clearTimeout(pairTimer); pairTimer = null; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    try { if (sock) sock.end(undefined); } catch (_) {}
    try { if (auth && auth.close) auth.close(); } catch (_) {}
  }

  // ---------- عقد التليجرام نفسه ----------

  async function sendMessage(chatKey, text, extra = {}) {
    const jid = jidOf(chatKey);
    // الحاجز التاني: القناة نفسها مش بتبعت في شات برّه النطاق، حتى لو حد ناداها
    // بالغلط أو بحجة إن ده رد على رسالة.
    chatScope.assertAllowed(jid, 'send');
    const parts = splitMessage(text, MAX_TEXT);
    let last = null;
    for (const part of parts) {
      const sent = await requireSock().sendMessage(jid, { text: part });
      if (sent && sent.key) remember(sent.key);
      last = { message_id: sent && sent.key ? sent.key.id : null, chat: { id: chatKey } };
    }
    return last;
  }

  async function editMessage(chatKey, messageId, text, opts = {}) {
    const jid = jidOf(chatKey);
    chatScope.assertAllowed(jid, 'edit');
    const key = sentKeys.get(String(messageId));
    if (!key) {
      // بعد إعادة تشغيل، مفتاح الرسالة القديمة مش في الذاكرة. بدل ما التعديل
      // يضيع، بنبعت النص كرسالة جديدة — إلا لو المستدعي قال مفيش إعادة إرسال
      // (رسالة الحالة): هناك الأفضل نسيب الرسالة زي ما هي من رسالة زيادة.
      if (opts.allowResend === false) throw new Error('مفتاح الرسالة مش معروف ومفيش إعادة إرسال');
      return sendMessage(chatKey, text);
    }
    const sent = await requireSock().sendMessage(jid, { text, edit: key });
    if (sent && sent.key) remember(sent.key);
    return { message_id: messageId, text };
  }

  async function deleteMessage(chatKey, messageId) {
    const jid = jidOf(chatKey);
    chatScope.assertAllowed(jid, 'delete');
    const key = sentKeys.get(String(messageId));
    if (!key) return null;
    sentKeys.delete(String(messageId));
    await requireSock().sendMessage(jid, { delete: key });
    return true;
  }

  function sendChatAction(chatKey, action = 'typing') {
    const jid = jidOf(chatKey);
    chatScope.assertAllowed(jid, 'presence');
    const presence = action === 'typing' ? 'composing' : 'paused';
    try {
      return Promise.resolve(requireSock().sendPresenceUpdate(presence, jid)).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  async function sendPhoto(chatKey, filePath, caption) {
    const jid = jidOf(chatKey);
    chatScope.assertAllowed(jid, 'send');
    const buf = fs.readFileSync(filePath);
    const sent = await requireSock().sendMessage(jid, { image: buf, caption: caption ? String(caption).slice(0, 1000) : undefined });
    if (sent && sent.key) remember(sent.key);
    return { message_id: sent && sent.key ? sent.key.id : null };
  }

  async function sendDocument(chatKey, filePath, caption) {
    const jid = jidOf(chatKey);
    chatScope.assertAllowed(jid, 'send');
    const buf = fs.readFileSync(filePath);
    const sent = await requireSock().sendMessage(jid, {
      document: buf,
      fileName: path.basename(filePath),
      mimetype: mimeFor(filePath),
      caption: caption ? String(caption).slice(0, 1000) : undefined
    });
    if (sent && sent.key) remember(sent.key);
    return { message_id: sent && sent.key ? sent.key.id : null };
  }

  return {
    name: 'whatsapp',
    supportsInlineButtons: false,
    // واتساب (Baileys) عنده رياكت في الـAPI، بس إحنا مش جرّبناه على سوكيت
    // حقيقي بالنسخة اللي شغالة عندنا. لحد ما يتجرّب، القرار بيرجع لكلام أو
    // سكوت بدل ما يبعت حاجة ممكن تفشل بصمت.
    supportsReactions: false,
    sendMessage,
    editMessage,
    deleteMessage,
    sendChatAction,
    sendPhoto,
    sendDocument,
    answerCallback: async () => null,
    start,
    stop,
    isOwnerMessage,
    scope: chatScope,
    get ready() { return ready; },
    get socket() { return sock; },
    get qrCount() { return qrCount; },
    get linkMode() { return linkMode; },
    get pairAttempts() { return pairAttempts; }
  };
}

module.exports = { createWhatsApp, mimeFor, MIME_BY_EXT, isWhatsAppKey, chatKeyOf, jidOf, PREFIX, shouldAnnounceConnected, READY_STABLE_MS };
