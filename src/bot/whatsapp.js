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
const path = require('path');
const { splitMessage } = require('../utils/text');
const { loadBaileys, openAuthState, qrToPng } = require('./whatsapp-auth');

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

function createWhatsApp({ config, logger, onInbound, onQr, onPairingCode, onQrBlocked, onReady, onFatal, onLog, socketFactory }) {
  const baileys = loadBaileys();
  const { jidNormalizedUser, normalizeMessageContent } = baileys;

  const waCfg = config.whatsapp || {};
  const ownerNumbers = Array.isArray(waCfg.ownerNumbers) ? waCfg.ownerNumbers : [];
  const ownerPn = new Set(ownerNumbers.map((n) => `${n}@s.whatsapp.net`));
  const ownerLid = new Set((waCfg.ownerLids || []).map((l) => `${l}@lid`));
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
  async function resolveOwnerFromLid(msg) {
    const jid = normalize(msg.key && msg.key.remoteJid);
    if (!jid.endsWith('@lid')) return false;
    if (lidCache.has(jid)) return ownerPn.has(lidCache.get(jid));
    try {
      const pn = await sock.signalRepository.lidMapping.getPNForLID(jid);
      if (pn) {
        const norm = normalize(pn);
        lidCache.set(jid, norm);
        return ownerPn.has(norm);
      }
    } catch (_) {}
    return false;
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

  function isGroupOrBroadcast(jid) {
    const j = String(jid || '');
    return j.endsWith('@g.us') || j === 'status@broadcast' || j.endsWith('@broadcast') || j.endsWith('@newsletter');
  }

  async function handleUpsert(event) {
    if (!event || event.type !== 'notify') return;
    for (const msg of event.messages || []) {
      try {
        const key = msg.key || {};
        if (key.fromMe) continue;
        if (!key.remoteJid) continue;
        if (isGroupOrBroadcast(key.remoteJid)) continue;
        if (key.id) {
          if (seen.has(key.id)) continue;
          seen.add(key.id);
          if (seen.size > 500) seen.delete(seen.values().next().value);
        }

        const owner = isOwnerMessage(msg) || (await resolveOwnerFromLid(msg));
        const chatKey = await canonicalChatKey(msg);
        const text = textOf(msg);

        if (!owner) {
          // الغريب بيتمسح من غير رد، بس بيتسجل. الـLID بيتطبع عشان لو ده
          // صاحب البوت والرقم مش ظاهر، نضيفه من غير تخمين.
          logger.warn(`واتساب: رسالة من ${chatKey} (مش صاحب البوت) — اتجاهلت`);
          note('wa.denied', chatKey);
          if (onInbound) {
            await onInbound({
              chatKey, fromId: jidOf(chatKey), text, channel: 'whatsapp',
              isOwner: false, displayName: msg.pushName || null
            });
          }
          continue;
        }

        try { await sock.readMessages([key]); } catch (_) {}
        if (onInbound) {
          await onInbound({
            chatKey, fromId: jidOf(chatKey), text, channel: 'whatsapp',
            messageId: key && key.id ? key.id : null,
            isOwner: true, displayName: msg.pushName || null
          });
        }
      } catch (err) {
        logger.error('واتساب: فشل تجهيز رسالة داخلة —', err.message);
      }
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
    const parts = splitMessage(text, MAX_TEXT);
    let last = null;
    for (const part of parts) {
      const sent = await requireSock().sendMessage(jid, { text: part });
      if (sent && sent.key) remember(sent.key);
      last = { message_id: sent && sent.key ? sent.key.id : null, chat: { id: chatKey } };
    }
    return last;
  }

  async function editMessage(chatKey, messageId, text) {
    const jid = jidOf(chatKey);
    const key = sentKeys.get(String(messageId));
    if (!key) {
      // بعد إعادة تشغيل، مفتاح الرسالة القديمة مش في الذاكرة. بدل ما التعديل
      // يضيع، بنبعت النص كرسالة جديدة.
      return sendMessage(chatKey, text);
    }
    const sent = await requireSock().sendMessage(jid, { text, edit: key });
    if (sent && sent.key) remember(sent.key);
    return { message_id: messageId, text };
  }

  async function deleteMessage(chatKey, messageId) {
    const jid = jidOf(chatKey);
    const key = sentKeys.get(String(messageId));
    if (!key) return null;
    sentKeys.delete(String(messageId));
    await requireSock().sendMessage(jid, { delete: key });
    return true;
  }

  function sendChatAction(chatKey, action = 'typing') {
    const jid = jidOf(chatKey);
    const presence = action === 'typing' ? 'composing' : 'paused';
    try {
      return Promise.resolve(requireSock().sendPresenceUpdate(presence, jid)).catch(() => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  async function sendPhoto(chatKey, filePath, caption) {
    const jid = jidOf(chatKey);
    const buf = fs.readFileSync(filePath);
    const sent = await requireSock().sendMessage(jid, { image: buf, caption: caption ? String(caption).slice(0, 1000) : undefined });
    if (sent && sent.key) remember(sent.key);
    return { message_id: sent && sent.key ? sent.key.id : null };
  }

  async function sendDocument(chatKey, filePath, caption) {
    const jid = jidOf(chatKey);
    const buf = fs.readFileSync(filePath);
    const sent = await requireSock().sendMessage(jid, {
      document: buf,
      fileName: path.basename(filePath),
      mimetype: 'application/octet-stream',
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
    get ready() { return ready; },
    get socket() { return sock; },
    get qrCount() { return qrCount; },
    get linkMode() { return linkMode; },
    get pairAttempts() { return pairAttempts; }
  };
}

module.exports = { createWhatsApp, isWhatsAppKey, chatKeyOf, jidOf, PREFIX, shouldAnnounceConnected, READY_STABLE_MS };
