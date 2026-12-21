'use strict';
// نقطة التشغيل. رسالة داخلة = رد واحد خارج، سواء جات من تليجرام أو واتساب.
//
// القناة بتتحدد من CHANNELS: telegram | whatsapp | both. الاتنين بيستخدموا
// نفس الوكيل ونفس بوابة الموافقة؛ اللي بيتغير هو السوكت اللي بيقرا الرسايل
// واللي بيبعتها.
const path = require('path');
const logsafe = require('./src/security/logsafe');
const config = require('./src/config').load();
const { createLogger } = require('./src/logger');
const logger = createLogger({ level: config.logLevel, dir: config.storage.logs });

const database = require('./src/memory/database');
const { createTasks } = require('./src/memory/tasks');
const { createConversations } = require('./src/memory/conversations');
const { createFacts } = require('./src/memory/facts');
const { createRecovery } = require('./src/memory/recovery');
const { createProvider } = require('./src/ai/provider');
const { createAgent } = require('./src/ai/agent');
const { createTelegram } = require('./src/bot/telegram');
const { createWhatsApp, chatKeyOf } = require('./src/bot/whatsapp');
const { createChatScope } = require('./src/security/chat-scope');
const { createGroupAuthority } = require('./src/security/group-authority');
const { createGroupApi } = require('./src/bot/whatsapp-groups');
const { createGroupCommands } = require('./src/bot/group-commands');
const { createGroupWarnings } = require('./src/memory/group-warnings');
const { createGroupSettings } = require('./src/memory/group-settings');
const { createChannels } = require('./src/bot/channels');
const { createHandler } = require('./src/bot/handler');
const { createApprovals } = require('./src/bot/approvals');
const { createCommands } = require('./src/bot/commands');
const { createCostTracker } = require('./src/services/cost_tracker');
const { createProgress } = require('./src/services/progress');
const { createScheduler } = require('./src/services/scheduler');
const { createLoops } = require('./src/memory/loops');
const { createResume } = require('./src/memory/resume');
const { createAsks } = require('./src/bot/asks');
const { createDeploy } = require('./src/services/deploy');
const { createNudger } = require('./src/services/nudger');
const { createJobs } = require('./src/memory/jobs');
const { createRunner } = require('./src/jobs/runner');
const registryLib = require('./src/tools');
const human = require('./src/bot/human');
const { createPendingQuestions } = require('./src/bot/pending-questions');
const { qrToPng } = require('./src/bot/whatsapp-auth');
const { deleteQuietly } = require('./src/utils/files');
const { createImageGuard } = require('./src/security/image-guard');
const { createImageStats } = require('./src/memory/image-stats');
const fs = require('fs');
const { RISK } = require('./src/security/permissions');
const copy = require('./src/bot/copy');

function fail(message) {
  logger.error(message);
  console.error('\n' + message + '\n');
  process.exit(1);
}


// فلتر الصور: عامل واحد لكل عملية، بيتعمل أول صورة ويفضل شغال. العدّاد
// بيتفتح جوّه main (محتاج قاعدة البيانات)، فالمرجع بيتحط قبل أول صورة.
let imageGuardRef = null;
let imageStatsRef = null;
function imageGuard() {
  if (!imageGuardRef) imageGuardRef = createImageGuard({ config, logger, stats: imageStatsRef });
  return imageGuardRef;
}

// للاختبار بس: حقن حارس بديل عشان التيست يدخل من نفس نقطة الدخول الحقيقية
// (receiveFile) من غير ما يشغّل موديلات بايثون.
function __setImageGuardForTest(fn) { imageGuardRef = fn; }

// شات صاحب البوت اللي بياخد تفاصيل فلتر الصور في الجروبات. في التشغيل
// الحقيقي هو config.telegram.ownerId؛ ده override للتيست بس عشان يقدر يشوف
// المسار من غير ما يبني config كامل.
let ownerChatOverride = null;
function __setOwnerChatForTest(id) { ownerChatOverride = id == null ? null : String(id); }

// عدّاد إنذارات الجروح مشترك بين أوامر الجروب وفلتر الصور. الفلتر بيكتب فيه
// من مسار الصورة، فبيحتاج المرجع ده وقت التشغيل.
let warningsRef = null;
function __setWarningsForTest(w) { warningsRef = w || null; }

// مسح رسالة من الشات نفسه. بيرجّع true لو اتمسحت فعلًا، وfalse لو مش قادرين
// (البوت مش أدمن، الرسالة قديمة، تليجرام/واتساب رفض). السطر اللي بيتقال
// للجروب بيتكتب من النتيجة دي، مش من القرار.
async function tryDeleteMessage(tg, chatId, messageId) {
  if (!tg || typeof tg.deleteMessage !== 'function') return false;
  try {
    await tg.deleteMessage(chatId, messageId);
    return true;
  } catch (err) {
    logger.warn('مسح الرسالة من الشات فشل —', err && err.message);
    return false;
  }
}

// إنذار صورة خادشة في جروب: بيدخل نفس عدّاد أمر «حذّره».
function countImageWarning(chatId, senderJid, senderName) {
  if (!warningsRef) return null;
  try {
    warningsRef.warn({
      groupJid: chatId,
      memberJid: senderJid,
      memberNumber: String(senderJid || ''),
      memberName: senderName || '',
      by: 'image-filter',
      reason: 'صورة خادشة'
    });
    return warningsRef.count(chatId, senderJid);
  } catch (err) {
    logger.warn('تسجيل إنذار الصورة فشل —', err && err.message);
    return null;
  }
}

// ملف أو صورة من صاحب البوت: بننزّلها في الـsandbox، وبندي الموديل مسارها
// مع أداة المناسبة. من غير كده أي ملف بيضيع والبوت بيقول "ابعت نص".
// الحد 20 ميجا (سقف تنزيل تليجرام للبوت).
async function receiveFile(tg, msg, caption) {
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const doc = msg.document || photo;
  const isPhoto = !msg.document && !!photo;
  const MAX_BYTES = 20 * 1024 * 1024;
  const label = (doc && (doc.file_name || doc.file_id)) || 'ملف';
  if (doc.file_size && doc.file_size > MAX_BYTES) {
    const note = copy.model.fileTooBig({ name: label, mb: 20 });
    return caption ? `${caption}\n${note}` : note;
  }
  const rawName = doc.file_name || (isPhoto ? `photo-${msg.message_id}.jpg` : `file-${msg.message_id}`);
  // اسم الملف بييجي من برّه: بنشيل أي حاجة تصلح مسار، وبنقصّره
  const safeName = String(rawName).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(-80) || `file-${msg.message_id}`;
  const fileName = `${msg.message_id}-${safeName}`;
  const dest = path.join(config.storage.sandbox, fileName);
  // المسار اللي بنقوله للموديل لازم يكون نسبةً لمجلد المخرجات، لأن read_file
  // وview_image بيحلّوا المسار من هناك
  const rel = path.relative(config.storage.output, dest).split(path.sep).join('/');
  try {
    const got = await tg.downloadFile(doc.file_id, dest);
    // اسم الملف اللي بعته هو محتوى شخصي: بنسجل امتداده وحجمه والربط بس.
    logger.info(`ملف داخل اتحفظ: ${path.extname(fileName) || 'بدون-امتداد'} (${got.bytes} بايت) corr=${logsafe.corr(String(msg.chat && msg.chat.id))}`);
    // الصور بتتفحص قبل ما الموديل يشوفها. الملفات مش صور، ومش بتتفحص.
    if (isPhoto) {
      const verdict = await imageGuard().check(dest, {
        chatJid: String(msg.chat && msg.chat.id),
        senderJid: String(msg.from && msg.from.id)
      });
      // decide() بترجّع 'kick' و'warn'، مش 'delete' و'notify'. المقارنة
      // بالسترينجين القديمين كانت دايمًا false، فكل صورة تيليجرام كانت بتعدي
      // للموديل زي ما هي — ولا حذف ولا بلاغ — والسويت كانت خضرا لأن كل
      // التيستات كانت بتنادي decide() على طول ومحدش دخل من هنا.
      // الصورة المرفوضة بتتمسح، والكلام اللي كتبه معاها بيفضل. قبل كده
      // الـcaption كان بيترمي في الحالتين دول، فالبوت كان بيرد «مفيش نص
      // وصل» على رسالة هو نفسه شاف كلامها.
      // سياسة الفلتر واحدة على القناتين، والفرق بين جروب وخاص مش بين تليجرام
      // وواتساب:
      //   جروب: إباحي/عري = مسح (وطرد في واتساب)، مثير = مسح + إنذار في العدّاد.
      //   خاص صاحب الحساب: إباحي = مسح، مثير = مفيش مسح والصورة توصل للموديل.
      const inGroup = String((msg.chat && msg.chat.type) || 'private') !== 'private';
      const chatId = String(msg.chat && msg.chat.id);
      const senderJid = String(msg.from && msg.from.id);
      const senderName = (msg.from && msg.from.first_name) || '';
      // مثير في الخاص مش إجراء على الرسالة: الصورة بتفضل وبتوصل للموديل.
      const actsOnMessage = verdict.action === 'kick' || (verdict.action === 'warn' && inGroup);
      if (actsOnMessage) {
        // بنحاول نمسح الرسالة من الشات نفسه، والسطر بيتكتب من نتيجة المسح.
        const removed = await tryDeleteMessage(tg, chatId, msg.message_id);
        deleteQuietly(dest);
        if (verdict.action === 'warn') countImageWarning(chatId, senderJid, senderName);
        // سطر ظاهر في نفس الشات مع كل إجراء: القرار والسبب والأرقام والطبقة
        // اللي قررت. الأرقام دي لصاحبه بس.
        const canSend = tg && typeof tg.sendMessage === 'function';
        if (canSend) {
          const detailTo = inGroup ? String(ownerChatOverride || config.telegram.ownerId || '') : chatId;
          if (detailTo) {
            try {
              await tg.sendMessage(detailTo, copy.chat.imageFilterAction({
                action: verdict.action,
                level: verdict.level || '',
                scores: verdict.scores || null,
                reasons: verdict.reasons || [],
                inGroup,
                removed
              }));
            } catch (err) { logger.warn('سطر فلتر الصورة ما اتبعتش —', err && err.message); }
          }
          // في الجروب: سطر عام من غير أرقام ولا طبقات. مكتوب من نتيجة المسح:
          // «اتشالت» بس لو اتمسحت فعلًا، وإلا «مش هتتبعت للبوت».
          if (inGroup && chatId) {
            try {
              await tg.sendMessage(chatId, copy.services.imageRemovedNotice({ name: senderName, kicked: false, removed }));
            } catch (err) { logger.warn('سطر الفلتر في الجروب ما اتبعتش —', err && err.message); }
          }
        }
      }
      if (verdict.action === 'kick') {
        const head = caption ? `${caption}\n` : '';
        return `${head}${copy.model.imageBlocked({ level: verdict.level })}`;
      }
      if (verdict.action === 'skip-minor') {
        const head = caption ? `${caption}\n` : '';
        return `${head}${copy.model.imageSkippedMinor()}`;
      }
      if (verdict.action === 'warn') {
        const head = caption ? `${caption}\n` : '';
        // في الجروب الصورة اتمسحت خلاص: مفيش مسار يتقال للموديل.
        if (inGroup) return `${head}${copy.model.imageSuggestive()}`;
        return `${head}${copy.model.imageSuggestive()}\n${copy.model.fileSavedPhoto({ rel, bytes: got.bytes, caption: !!caption })}`;
      }
      if (verdict.error) {
        const head = caption ? `${caption}\n` : '';
        return `${head}${copy.model.imageCheckFailed({ reason: verdict.error })}\n${copy.model.fileSavedPhoto({ rel, bytes: got.bytes, caption: !!caption })}`;
      }
    }
    const note = isPhoto
      ? copy.model.fileSavedPhoto({ rel, bytes: got.bytes, caption: !!caption })
      : copy.model.fileSavedDoc({ rel, bytes: got.bytes });
    return caption ? `${caption}\n${note}` : note;
  } catch (err) {
    logger.warn('تنزيل الملف فشل —', err.message);
    const note = copy.model.fileDownloadFailed({ kind: isPhoto ? 'الصورة' : 'الملف', reason: err.message });
    return caption ? `${caption}\n${note}` : note;
  }
}

async function main() {
  const useTelegram = config.channels.telegram;
  const useWhatsApp = config.channels.whatsapp;

  if (config.channels.unknown) {
    logger.warn(`CHANNELS="${config.channels.raw}" مش معروف — هستخدم تليجرام بس. القيم: telegram | whatsapp | both`);
  }
  if (useTelegram) {
    if (!config.telegram.token) fail('مفيش TELEGRAM_BOT_TOKEN. انسخ .env.example لـ .env وحط التوكن.');
    if (!config.telegram.ownerId) fail('مفيش OWNER_TELEGRAM_ID. لازم تحدد صاحب البوت، وإلا أي حد يقدر يتحكم فيه.');
  }
  // قناة واتساب من غير أرقام صاحب البوت = البوت بيرد على أي حد. فبنرفض
  // نشغلها بدل ما نسيبها مفتوحة بالغلط.
  if (useWhatsApp && !config.whatsapp.ownerNumbers.length) {
    const why = 'قناة واتساب مطلوبة بس WA_OWNER_NUMBERS فاضي — لازم رقم صاحب البوت (أرقام دولية، بينهم فاصلة) وإلا البوت هيرد على أي حد. القناة مش هتشتغل.';
    if (!useTelegram) fail(why);
    logger.error(why);
  }
  if (!useTelegram && !useWhatsApp) fail('مفيش قناة متشغلة. CHANNELS لازم يبقى telegram أو whatsapp أو both.');
  // كود الربط/الـQR لازم يوصل لصاحب البوت في شات. من غير تليجرام مفيش قناة
  // توصيل، والكود هيتكتب في اللوج بس — وده مش مقروء على Actions.
  if (useWhatsApp && !useTelegram) {
    logger.warn('واتساب بس من غير تليجرام: أول ربط محتاج تشوف كود الربط. مفيش قناة توصيل دلوقتي، فالكود هيتكتب في اللوج بس. شغّل تليجرام (CHANNELS=both) لحد ما الجلسة تتسجل.');
  }
  if (!config.model.apiKey) logger.warn('مفيش MODEL_API_KEY — البوت هيشتغل بس مش هيرد على المهام.');

  const db = database.open(config.storage.db);
  // عدّاد فحص الصور: بيتفتح مع القاعدة، والفلتر بيكتب فيه مع كل صورة.
  imageStatsRef = createImageStats({ db });
  logger.info(`قاعدة البيانات: ${config.storage.db} (${db.driver})`);
  // قاعدة تالفة: بنسجلها ونحط علم، والرسالة بتطلع لصاحبه مرة واحدة بعد ما القنوات تقوم
  if (db.corruption) {
    logger.error(`قاعدة البيانات كانت تالفة (${db.corruption.reason}) — اتنقلت لـ ${db.corruption.movedTo}، وبدأنا قاعدة جديدة`);
  }
  // أسرار اتخزنت قبل ما الحاجز يتعمل: اتنضفت وقت فتح القاعدة. بنسجل الأرقام
  // بس — ولا قيمة ولا جزء منها بيدخل اللوج.
  const scrub = db.secretScrub;
  if (scrub && scrub.total) {
    logger.warn(`شيلت أسرار من ${scrub.total} سطر قديم (رسايل ${scrub.messages}، مهام ${scrub.tasks}، شغل ${scrub.jobs})`);
    try {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'system', 'secret.scrubbed', `رسايل ${scrub.messages}، مهام ${scrub.tasks}، شغل ${scrub.jobs}`, new Date().toISOString()]);
      conversations.setSession('secret_scrub_notice', String(scrub.total));
    } catch (_) {}
  }

  const tasks = createTasks(db);
  const inbox = require('./src/bot/inbox');
const conversations = createConversations(db);
  const facts = createFacts(db);
  const recovery = createRecovery({ db, tasks });
  const provider = createProvider(config, logger);
  const tg = useTelegram ? createTelegram(config, logger) : null;
  const cost = createCostTracker({ db, config, logger });

  // ---------- جروب واتساب: الحاجز، الصلاحية، والعمليات ----------
  // الحاجز البنيوي بيتعمل هنا مرة واحدة، وبيتمرر للقناة (اللي بتمنع القراءة
  // والكتابة في أي شات برّه النطاق) وللأداة اللي الموديل بيناديها. مش تعليمة
  // في البرومبت: الشرط بيتنفذ قبل ما الرسالة توصل للموديل أصلاً.
  const waNote = (action, detail) => {
    try {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'system', action, String(detail == null ? '' : detail).slice(0, 300), new Date().toISOString()]);
    } catch (_) {}
  };
  const chatScope = createChatScope({ config, logger, note: waNote });
  // مين يحق له يأمر: أرقام صاحب البوت (اللي هي حساب تاني غير حساب البوت)،
  // وكل فعل على شخص بيتطلب تأكيد منه إلا لو هو قال غير كده.
  const groupAuthority = createGroupAuthority({ config, logger });
  // تحذيرات الأعضاء: في نفس قاعدة البيانات، فبتفضل بعد إعادة التشغيل.
  const groupWarnings = createGroupWarnings({ db });
  // فلتر الصور بيكتب إنذاراته في نفس العدّاد ده.
  warningsRef = groupWarnings;
  // إعدادات كل جروب (زي مفتاح فلتر الشتيمة): في نفس قاعدة البيانات.
  const groupSettings = createGroupSettings({ db });
  const groupApi = createGroupApi({
    getSock: () => (whatsapp ? whatsapp.socket : null),
    logger,
    ownerNumbers: config.whatsapp.ownerNumbers
  });
  // دايرة: القناة بتحتاج مسار الأوامر، والمسار محتاج القنوات للرد.
  let groupCommandsRef = null;

  // قناة واتساب: الرسايل الداخلة بتروح لنفس المعالج. handlerRef بيتملي بعد
  // شوية عشان الدايرة (المعالج محتاج القنوات، والقنوات محتاجة المعالج).
  let handlerRef = null;
  const waEnabled = useWhatsApp && config.whatsapp.ownerNumbers.length > 0;
  const whatsapp = waEnabled
    ? createWhatsApp({
      config,
      logger,
      // الحاجز: القناة نفسها بتقرر قبل أي حاجة إذا الشات ده مسموح.
      scope: chatScope,
      // رسالة جروب مسموح: بتروح لمسار أوامر الجروب، مش للموديل على طول.
      onGroupMessage: (event) => (groupCommandsRef ? groupCommandsRef.handle(event) : null),
      settings: groupSettings,
      // نفس عدّاد التحذيرات اللي أمر التحذير بيكتب فيه: إنذار فلتر الصور
      // بيدخل فيه، وتلاتة بيطردوا.
      warnings: groupWarnings,
      // نفس العامل اللي مسار تليجرام بيستخدمه: موديل واحد محمّل مرة واحدة.
      imageGuard: imageGuard(),
      // حذف رسالة فيها شتيمة أو صورة مرفوضة: بيتبلغ في الخاص، ومفيش أي كلمة في الجروب.
      onModerated: async (info) => {
        const to = config.whatsapp.ownerNumbers[0];
        if (!to) return;
        try {
          const text = info.kind === 'image'
            ? copy.services.groupImage({
              from: info.senderName || '',
              number: info.senderNumber || '',
              level: info.level || '',
              action: info.action || '',
              removed: info.removed === true,
              self: info.senderIsOwner === true,
              // المكان من نوع الشات نفسه: الجروب بينتهي بـ@g.us، والخاص لأ.
              inPrivate: !/@g\.us$/i.test(String(info.groupJid || '')),
              scores: info.scores || null,
              reasons: info.reasons || [],
              error: info.error || null,
              at: info.ts || Date.now()
            })
            : copy.services.groupProfanity({
              from: info.senderName || '',
              number: info.senderNumber || '',
              word: info.word
            });
          await channels.sendMessage(chatKeyOf(`${to}@s.whatsapp.net`), text);
        } catch (err) { logger.warn('بلاغ الحذف ما وصلش —', err && err.message); }
      },
      // آخر واحد فلتر الصور طرده: بيتسجل عشان أمر الرجوع يلاقيه من غير
      // تخمين، ويفضل متسجل بعد إعادة التشغيل.
      onImageKicked: async ({ groupJid, senderNumber, senderName, level, ts }) => {
        try {
          groupSettings.set(groupJid, 'last_image_kick', JSON.stringify({ number: senderNumber, name: senderName || '', level, ts }), { by: 'image-filter' });
        } catch (err) { logger.warn('تسجيل الطرد فشل —', err && err.message); }
      },
      onInbound: (event) => { try { idle.touch(); } catch (_) {} return handlerRef.handleInbound(event); },
      onQr: (qr, meta) => deliverQr(qr, meta),
      onPairingCode: (code, meta) => deliverPairingCode(code, meta),
      onQrBlocked: (info) => deliverQrBlocked(info),
      onReady: (info) => notifyOwner(info && info.isNewLogin ? copy.services.whatsappNewDevice : copy.services.whatsappConnected),
      onFatal: (reason) => onWhatsAppFatal(reason),
      // سجل القناة في نفس جدول التدقيق: كل وصل وقطع وسبب، عشان يبان بعدين
      // ليه الجلسة قفلت من غير ما حد يقرا لوج Actions.
      onLog: waNote
    })
    : null;

  const channels = createChannels({ logger, telegram: tg, whatsapp });
  // أوامر الجروب: بتقرا رقم اللي كتب قبل أي حاجة، وبعدين تسأل الموديل عن
  // الأمر، وبعدين تأكيد من صاحب الأمر قبل أي فعل على شخص.
  const groupCommands = createGroupCommands({
    config, logger, db, provider,
    authority: groupAuthority,
    groups: groupApi,
    warnings: groupWarnings,
    settings: groupSettings,
    // الرد بيرجع للجروب نفسه، بمفتاح الشات اللي القناة بتفهمه.
    send: (jid, text) => channels.sendMessage(chatKeyOf(jid), text),
    // بلاغات الجروب (لينك الدعوة، الرفض، القراءة) بتروح لشات صاحبه هو.
    notifyOwner,
    note: waNote
  });
  groupCommandsRef = groupCommands;
  const progress = createProgress({ tg: channels, logger, config });
  const approvals = createApprovals({ db, config, tg: channels, human, logger });

  const loaded = registryLib.load(config.tools.dir, logger);
  const tools = loaded.tools;
  for (const problem of loaded.problems) logger.warn('أداة مش اتحملت —', problem);
  const registry = {
    tools,
    get: (name) => tools.get(name),
    // الدور بيحدد الأدوات اللي بتتعرض على الموديل: صاحب الحساب بيشوف الكل،
    // والعضو في الجروب بيشوف اللي الأداة نفسها معلنة إنه آمن له بس.
    schemas: (role) => registryLib.schemas(tools, role),
    list: (role) => registryLib.list(tools, role)
  };
  logger.info(`الأدوات: ${[...tools.keys()].join(', ') || '(مفيش)'}`);

  // مفتاح السؤال فيه رقم المهمة: سؤالين من مهمتين شغالين في نفس الشات
  // ميدوسوش على بعض، ورد صاحبك بيروح للمهمة اللي سألت.
  const askKey = (chatId, taskId) => `ask:${chatId}:${taskId == null ? 'any' : taskId}`;
  // الأسئلة المفتوحة: بتتسجل هنا عشان قرار الرد يشوفها، وكل سؤال ليه عمر
  // محدود بدل ما يفضل مفتوح للأبد.
  const pendingQuestions = createPendingQuestions({});
  const ask = async (chatId, question, timeoutMs, taskId) => {
    await channels.sendMessage(chatId, copy.chat.askPrefix(question));
    const key = askKey(chatId, taskId);
    pendingQuestions.register({ key, chatId, taskId, text: question });
    try {
      return await human.waitFor(key, timeoutMs);
    } finally {
      pendingQuestions.clear(key);
    }
  };

  // الحلقات المفتوحة: حاجات وعد بيها أو شغل لسه مخلصش. البوت بيرجع يفتحها بنفسه.
  const loops = createLoops({ db, config });
  const resume = createResume({ db });
  const asks = createAsks({ db });

  // الشغل الطويل: الجدول، والمشغّل اللي بيفتح عملية لكل شغل.
  const jobs = createJobs({ db, config, logger });
  const jobsRunner = createRunner({ db, config, logger, jobs, channels });

  const agent = createAgent({
    config, logger, db, tasks, facts, recovery, provider, registry, approvals, tg: channels, cost, ask, loops, resume, asks, jobs, jobsRunner,
    // أدوات الجروب بتاخد العمليات الحقيقية والحاجز من هنا، مش من كلام الموديل.
    whatsappGroups: { api: groupApi, scope: chatScope, authority: groupAuthority, commands: groupCommands, warnings: groupWarnings, settings: groupSettings },
    // أداة check_image بتقرا من نفس الحارس، فالأرقام هي أرقام الفلتر.
    imageGuard: imageGuard()
  });

  const scheduler = createScheduler({ db, config, agent, tasks, tg: channels, logger });
  scheduler.start(30000);

  const commands = createCommands({
    config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg: channels, logger, progress, jobs
  });

  // المتابعة: رسالة واحدة أول التشغيل لو فيه حلقة مستحقة، وبعدها مؤقّت بيسكت لو مفيش حاجة.
  const nudger = createNudger({ db, loops, resume, channels, config, logger });
  const deploy = createDeploy({ db, config, channels, nudger, loops, logger });
  nudger.start();

  const handler = createHandler({
    config, logger, db, tasks, conversations, facts, cost, registry, recovery, approvals, agent, channels, commands, progress, human, loops, resume, deploy, jobs, jobsRunner, pendingQuestions,
    // قرار الرد بياخد لفة موديل صغيرة، فالمزوّد لازم يوصل للمعالج.
    provider
  });
  handlerRef = handler;

  // أول التشغيل: تشيك-إن النشر الأول، وبعده المتابعة. الاتنين بيتشاركوا نفس التهدئة.
  setTimeout(async () => {
    try { await deploy.runStart(); } catch (err) { logger.warn('deploy: ' + err.message); }
    try { await nudger.runStart(); } catch (err) { logger.warn('nudge: ' + err.message); }
    // الشغل اللي اتقطع في التشغيل اللي قبله بيرجع من مكانه، واللي في الطابور بيبدأ.
    try {
      const out = jobsRunner.tick();
      if (out.started || out.resumed || out.answered) {
        logger.info(`jobs: بدأ ${out.started}، رجع ${out.resumed} من مقاطعة، ${out.answered} كان مستني رد`);
      }
      jobsRunner.start();
    } catch (err) { logger.warn('jobs: ' + err.message); }
  }, 5000);

  // استرجاع بعد أي قطع
  const interrupted = recovery.markInterrupted();
  if (interrupted) logger.warn(`فيه ${interrupted} مهمة كانت شغالة وقت الإغلاق — اتحولت لـinterrupted. /resume بيكملها.`);

  // موافقات من تشغيل قديم: بتتقفل عند الإقلاع بدل ما تفضل قابلة للضغط
  try {
    const swept = approvals.sweep();
    if (swept.expired || swept.cancelled) logger.warn(`approvals: ${swept.expired} منتهية و${swept.cancelled} معلقة لمهمة مش شغالة — اتقفلوا`);
  } catch (err) { logger.warn('approvals sweep failed: ' + err.message); }

  // مهمة اتقطعت مع نهاية التشغيل: بيتبلغ عنها مرة واحدة، وبتتحول حلقة مفتوحة
  if (interrupted) {
    try {
      const rows = recovery.interruptedTasks(5);
      for (const row of rows) {
        try {
          await notifyOwner(`كنت شغال على «${String(row.objective || '').slice(0, 80)}» واتقطعت مع نهاية التشغيل. اكتب /resume وأنا أكمل من نفس المكان.`);
        } catch (_) {}
        try {
          if (loops) loops.create({
            chatId: String(row.chat_id), kind: 'unfinished', summary: String(row.objective || '').slice(0, 200),
            ask: 'أكمل؟ اكتب /resume.', dueInMinutes: 30, taskId: row.id
          });
        } catch (_) {}
      }
    } catch (err) { logger.warn('interrupted notice failed: ' + err.message); }
  }

  // تقرير فحص الصور: سطر واحد في اليوم، عن يوم كامل عدّى. لو الفحص فشل في
  // صورة، السطر بيقول كده صريح — الفلتر الميت مش بيسيب أثر تاني.
  async function reportImageStats() {
    try {
      const stats = imageStatsRef;
      if (!stats) return;
      const rows = stats.dueBefore(stats.day());
      if (!rows.length) return;
      const scanned = rows.reduce((a, r) => a + r.scanned, 0);
      const failed = rows.reduce((a, r) => a + r.failed, 0);
      await notifyOwner(copy.services.imageScanDaily({ scanned, failed, days: rows.length }));
      for (const r of rows) stats.markReported(r.day);
      logger.info(`تقرير فحص الصور: ${scanned} اتفحصت، ${failed} فشل، ${rows.length} يوم`);
    } catch (err) {
      logger.warn('تقرير فحص الصور فشل —', err && err.message);
    }
  }
  setTimeout(() => { reportImageStats(); }, 20000);
  const imageStatsTimer = setInterval(() => { reportImageStats(); }, 60 * 60 * 1000);
  if (imageStatsTimer.unref) imageStatsTimer.unref();

  // ---------------------------------------------------------------- واتساب
  const qrFile = path.join(config.storage.output, 'wa-qr.png');
  let qrIntroSent = false;

  // رسايل القناة دي بتوصل على تليجرام: صاحب البوت مش بيقرا لوج GitHub Actions.
  async function notifyOwner(text) {
    if (!tg) {
      logger.warn('واتساب: ' + text + ' (مفيش تليجرام يتبعت عليه)');
      return;
    }
    const chatId = config.whatsapp.qrChatId || config.telegram.ownerId;
    try { await tg.sendMessage(chatId, text); } catch (err) { logger.error('مقدرتش أبلغ صاحب البوت —', err.message); }
  }

  // قاعدة البيانات كانت تالفة في التشغيل ده: رسالة واحدة قصيرة، وبعدها العلم
  // بيتمسح عشان مايتكررش كل تشغيل.
  if (db.corruption) {
    conversations.setSession('db_corrupt_notice', db.corruption.movedTo || '1');
  }
  if (tg && conversations.getSession('db_corrupt_notice')) {
    await notifyOwner(copy.services.dbCorrupt);
    conversations.setSession('db_corrupt_notice', '');
  }

  // أسرار كانت متخزنة في رسايل قديمة: بنقوله مرة واحدة إنها اتشالت من السجل.
  if (conversations.getSession('secret_scrub_notice')) {
    await notifyOwner(copy.services.secretsScrubbed);
    conversations.setSession('secret_scrub_notice', '');
  }

  // كود الربط بيتبعت نص على تليجرام. صاحب البوت بيكتبه على الموبايل، مش
  // بيمسح صورة — ومفيش حاجة بتتكتب في لوج Actions بيقراه حد.
  async function deliverPairingCode(code, meta) {
    const number = config.whatsapp.pairNumber;
    const pretty = String(code || '').trim();
    await notifyOwner(copy.services.pairingCode({ code: pretty, number }));
    logger.info(`واتساب: كود الربط اتبعت على تليجرام (محاولة ${meta && meta.attempt})`);
  }

  // صورة QR ممنوعة من غير طلب صريح. لو الكود فشل، بنقول بالكلام إيه اللي حصل
  // وإيه اللي محتاجينه — من غير صورة يمسحها.
  async function deliverQrBlocked(info) {
    const reason = info && info.reason ? ` (السبب: ${info.reason})` : '';
    await notifyOwner(copy.services.qrBlocked({ reason: (info && info.reason) || '' }));
  }

  async function deliverQr(qr, meta) {
    // حاجز تاني: حتى لو القناة نادت، مفيش صورة غير بإذن صريح.
    if (config.whatsapp.linkMode !== 'qr' && config.whatsapp.qrFallback !== true) {
      await deliverQrBlocked({ reason: 'QR مش مفعّل' });
      return;
    }
    await qrToPng(qr, qrFile);
    const caption = `امسح الكود ده من واتساب على الرقم ${config.whatsapp.pairNumber || 'الاحتياطي'}:\nواتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز`;
    if (tg) {
      const chatId = config.whatsapp.qrChatId || config.telegram.ownerId;
      if (!qrIntroSent) {
        qrIntroSent = true;
        await notifyOwner([
          '📱 أول مرة: واتساب محتاج يتوصل.',
          '',
          'افتح واتساب على الرقم الاحتياطي، وبعدين:',
          'الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← امسح الصورة اللي جاية.',
          '',
          'الكود بيتبدل كل شوية، فامسح اللي واصلك آخر واحد. بعد المسح مش هتشوف كود تاني — الجلسة بتتحفظ.'
        ].join('\n'));
      }
      try {
        const res = await tg.sendPhoto(chatId, qrFile, caption);
        if (res && res.ok === false) throw new Error(res.description || 'sendPhoto failed');
        // الصورة اتهمت: بنمسحها من القرص على طول. الـQR جواه بيانات جلسة،
        // ومكانهاش تفضل ملقاة في المخرجات.
        deleteQuietly(qrFile, logger);
        logger.info('واتساب: الـQR اتبعت على تليجرام واتمسح من القرص');
        return;
      } catch (err) {
        logger.error('واتساب: مقدرتش أبعت الـQR على تليجرام —', err.message);
      }
    }
    // آخر حل: الصورة على القرص. على Actions مش هتتبعت لحد، فبنقولها بصراحة.
    logger.warn(`واتساب: الـQR اتحفظ في ${qrFile} — مفيش تليجرام مظبوط يبعته عليه، فلازم يتلقط من مكان تاني أو تشغل تليجرام.`);
  }

  async function onWhatsAppFatal(reason) {
    const map = copy.services.whatsappFatal;
    await notifyOwner(map[reason] || `واتساب قفل: ${reason}`);
  }

  if (whatsapp) {
    try {
      const info = await whatsapp.start();
      const how = whatsapp.linkMode === 'pairing' ? 'كود ربط' : 'QR';
      logger.info(`واتساب شغال (جلسة ${info.kind}، ${info.registered ? 'مسجلة' : 'محتاجة ' + how})`);
    } catch (err) {
      logger.error('واتساب: التشغيل فشل —', err.stack || err.message);
      if (!useTelegram) fail('قناة واتساب فشلت ومفيش قناة تانية. السبب: ' + err.message);
    }
  }

  // ---------------------------------------------------------------- تليجرام
  const isOwner = (id) => String(id) === String(config.telegram.ownerId);

  async function handleCallback(cb) {
    const fromId = String(cb.from && cb.from.id);
    const chatId = String(cb.message && cb.message.chat && cb.message.chat.id);
    if (!isOwner(fromId)) {
      await tg.answerCallback(cb.id, 'مش مسموح');
      return;
    }
    const result = approvals.handleCallback(cb.data, fromId);
    if (!result.handled) {
      await tg.answerCallback(cb.id, 'مش مفهوم');
      return;
    }
    await tg.answerCallback(cb.id, result.text);
    if (result.ok) {
      const label = result.decision === 'yes' ? '✅ اتنفذ' : '❌ اترفض';
      try {
        await tg.editMessage(chatId, cb.message.message_id, `${cb.message.text || ''}\n\n${label}`);
      } catch (err) {
        logger.debug('editMessage failed', err.message);
      }
    }
  }

  let offset = Number(conversations.getSession('tg_offset') || 0);
  let running = true;

  const shutdown = async () => {
    running = false;
    logger.info('بقفل…');
    try { scheduler.stop(); } catch (_) {}
    try { nudger.stop(); } catch (_) {}
    try { jobsRunner.stop(); } catch (_) {}
    try { if (whatsapp) whatsapp.stop(); } catch (_) {}
    try { require('./src/browser/manager').closeAll(); } catch (_) {}
    try { db.close(); } catch (_) {}
    logger.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // خروج عند السكون: العدّاد بيتحرك من مسار الوصول المشترك تحت (onInbound)،
  // فمفيش قناة بتفضل «ساكتة» وهي شغالة. المنطق كله في src/bot/idle.js عشان
  // يتّست من غير ما نشغّل البوت.
  const IDLE_EXIT_MINUTES = Number(process.env.IDLE_EXIT_MINUTES || 5);
  const idle = require('./src/bot/idle').startIdleExit({
    db,
    logger,
    shutdown,
    minutes: IDLE_EXIT_MINUTES,
    tickMs: Number(process.env.IDLE_EXIT_TICK_MS || 60000)
  });

  if (!tg) {
    // من غير حلقة تليجرام مفيش حاجة ماسكة العملية. السوكت بيمسكها، بس
    // وقت إعادة الاتصال ممكن يسيبها، فمؤقت صغير بيضمن إن التشغيل ميقفلش.
    const keepAlive = setInterval(() => {}, 60000);
    if (keepAlive.unref) keepAlive.unref();
    logger.info('شغال على واتساب… بستنى رسايل');
    return;
  }

  // تأكيد التوكن
  try {
    const me = await tg.getMe();
    logger.info(`البوت: @${me.username} (id ${me.id})`);
  } catch (err) {
    fail(`التوكن مش شغال: ${err.message}`);
  }

  await tg.setMyCommands([
    { command: 'start', description: 'بداية' },
    { command: 'help', description: 'الأوامر' },
    { command: 'status', description: 'حالة المهمة' },
    { command: 'new', description: 'مهمة جديدة' },
    { command: 'stop', description: 'وقف المهمة' },
    { command: 'resume', description: 'استكمال' },
    { command: 'history', description: 'آخر المهام' },
    { command: 'memory', description: 'الذاكرة' },
    { command: 'clear', description: 'مسح السياق' },
    { command: 'tools', description: 'الأدوات' },
    { command: 'cost', description: 'التكلفة' }
  ]);

  // رسايل اتسجلت ومانتجتش معالجتها (العملية ماتت في النص): بتتعالج الأول
  // قبل أي رسالة جديدة، بالترتيب اللي وصلت بيه.
  const replayQueue = [];
  try {
    const leftovers = inbox.pending(db);
    if (leftovers.length) logger.info(`فيه ${leftovers.length} رسالة اتسجلت وماتعالجتش — بمعالجها الأول`);
    for (const row of leftovers) {
      try {
        replayQueue.push({ update: JSON.parse(row.payload_json), rowId: row.id });
      } catch (err) {
        logger.error('replay parse failed', err.message);
        inbox.markHandled(db, row.id);
      }
    }
    inbox.prune(db);
  } catch (err) {
    logger.error('inbox replay failed', err.stack || err.message);
  }

  logger.info(`شغال… بستنى رسايل (${useWhatsApp ? 'تليجرام + واتساب' : 'تليجرام'})`);

  while (running) {
    let updates = [];
    try {
      updates = await tg.getUpdates(offset, config.telegram.pollTimeoutSec);
    } catch (err) {
      logger.error('getUpdates فشل —', err.message);
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    const batch = replayQueue.splice(0, replayQueue.length).concat(updates.map((u) => ({ update: u, rowId: 0 })));
    for (const item of batch) {
      const update = item.update;
      idle.touch();
      if (item.rowId) {
        // رسالة من تشغيل سابق: مش بنعيد كتابتها، بنقفلها بعد المعالجة.
      } else {
        offset = update.update_id + 1;
        conversations.setSession('tg_offset', offset);
      }
      // الرسالة بتتسجل قبل ما تتعالج، وبتتقفل بعد ما تتعالج: لو العملية ماتت
      // في النص (والخروج للسكون بيخلي ده يحصل كل مرة)، الصف بيفضل مفتوح
      // ويتعالج على التشغيل الجاي بدل ما يضيع في السكوت.
      let inboxRow = item.rowId || 0;
      if (!inboxRow) {
        try { inboxRow = inbox.save(db, 'telegram', update.update_id, update); } catch (err) { logger.error('inbox save failed', err.message); }
      }
      const settled = (work, label) => Promise.resolve(work)
        .catch((err) => logger.error(label, err.stack || err.message))
        .finally(() => { try { inbox.markHandled(db, inboxRow); } catch (_) {} });
      if (update.callback_query) {
        // الموافقات بتتخدم فوراً — لو استنت في الطابور، المهمة اللي مستنية الموافقة هتوقف كل حاجة
        settled(handleCallback(update.callback_query), 'callback failed');
      } else if (update.message) {
        const msg = update.message;
        const chatKey = String(msg.chat.id);
        const fromId = String(msg.from && msg.from.id);
        // ملف بعته صاحبك: بيتنزّل في مجلد الـsandbox، ومساره بيروح للموديل
        // مع نص الرسالة. من غير كده كان أي ملف بيضيع والبوت يقول "ابعت نص".
        let text = msg.text || msg.caption || '';
        const chatType = (msg.chat && msg.chat.type) || 'private';
        const isGroupChat = chatType === 'group' || chatType === 'supergroup';
        const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
        const hasFile = !!(msg.document || hasPhoto);
        // صور الجروبات بتتفحص من أي عضو — السياسة بتحكمها الحالة (جروب/خاص)
        // مش القناة. الملفات (مش الصور) لسه لصاحب الحساب بس.
        if (hasFile && (isOwner(fromId) || (isGroupChat && hasPhoto))) {
          text = await receiveFile(tg, msg, text);
        }
        settled(handler.handleInbound({
          chatKey,
          fromId,
          text,
          isOwner: isOwner(fromId),
          // نوع الشات هو اللي بيحدد الخاص من الجروب: الخاص لصاحبه بس،
          // والجروب لأي عضو. القرار والحصر في src/security/audience.js.
          chatType: (msg.chat && msg.chat.type) || 'private',
          channel: 'telegram',
          // رقم الرسالة هو اللي الرياكت بيترمى عليه. من غيره البوت بيسكت
          // أو بيكتب بدل ما يريأكت.
          messageId: msg.message_id,
          displayName: (msg.from && msg.from.first_name) || null,
          username: (msg.from && msg.from.username) || null,
          // مكان الشات من تليجرام نفسه: خاص ولا جروب، واسم الجروب. البوت كان
          // بينفي إنه في أي مكان لأنه مكانش عارف هو بيرد فين.
          chatType: (msg.chat && msg.chat.type) || null,
          chatTitle: (msg.chat && msg.chat.title) || null
        }), 'update failed');
      }
    }
  }
}

// Node 22 بيقفل العملية على أي promise مردودة من غير ما حد يمسكها. في تشغيل
// ٥ ساعات ده معناه إن البوت بيموت ويسكت لآخر التشغيل، والتشغيل نفسه يبان ناجح.
process.on('unhandledRejection', (err) => {
  logger.error('promise مردودة من غير ما حد يمسكها — ' + ((err && err.stack) || err));
});
process.on('uncaughtException', (err) => {
  logger.error('خطأ مش متمسوك — ' + ((err && err.stack) || err));
  // بنقفل بنفس مسار الإغلاق العادي عشان الحالة تتكتب قبل الخروج
  try { process.kill(process.pid, 'SIGTERM'); } catch (_) { process.exit(1); }
});

// main() بيشتغل لما الملف ده يتنفذ كبرنامج (node bot.js). لما يتعمله require
// من تيست، بنصدّر receiveFile عشان التيست يدخل من نفس المسار اللي الرسالة
// الحقيقية بتدخل منه.
if (require.main === module) {
  main().catch((err) => {
    logger.error('فشل التشغيل:', err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { receiveFile, __setImageGuardForTest, __setOwnerChatForTest, __setWarningsForTest };
