'use strict';
// نقطة التشغيل. رسالة داخلة = رد واحد خارج، سواء جات من تليجرام أو واتساب.
//
// القناة بتتحدد من CHANNELS: telegram | whatsapp | both. الاتنين بيستخدموا
// نفس الوكيل ونفس بوابة الموافقة؛ اللي بيتغير هو السوكت اللي بيقرا الرسايل
// واللي بيبعتها.
const path = require('path');
const config = require('./src/config').load();
const { createLogger } = require('./src/logger');
const logger = createLogger({ level: config.logLevel, dir: config.storage.logs });

const database = require('./src/memory/database');
const { createTasks } = require('./src/memory/tasks');
const { createConversations } = require('./src/memory/conversations');
const { createFacts } = require('./src/memory/facts');
const { createMemory } = require('./src/memory/store');
const { createRecall } = require('./src/memory/recall');
const { createRecovery } = require('./src/memory/recovery');
const { createProvider } = require('./src/ai/provider');
const { createAgent } = require('./src/ai/agent');
const { createTelegram } = require('./src/bot/telegram');
const { createWhatsApp } = require('./src/bot/whatsapp');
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
const { qrToPng } = require('./src/bot/whatsapp-auth');
const { deleteQuietly } = require('./src/utils/files');
const fs = require('fs');
const { RISK } = require('./src/security/permissions');

function fail(message) {
  logger.error(message);
  console.error('\n' + message + '\n');
  process.exit(1);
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
    return `${caption}\n[صاحبك بعت ملف أكبر من 20 ميجا (${label})، مش هينفع أستلمه من تليجرام.]`;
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
    logger.info(`ملف داخل اتحفظ: ${rel} (${got.bytes} بايت)`);
    const note = isPhoto
      ? `[صاحبك بعت صورة اتحفظت عندك: ${rel} — ${got.bytes} بايت. استخدم view_image بالمسار ده عشان تشوفها.]`
      : `[ملف من صاحبك اتحفظ عندك: ${rel} — ${got.bytes} بايت. استخدم read_file بالمسار ده عشان تقراه.]`;
    return caption ? `${caption}\n${note}` : `${note} قولي إيه اللي فيه.`;
  } catch (err) {
    logger.warn('تنزيل الملف فشل —', err.message);
    return `${caption}\n[صاحبك بعت ${isPhoto ? 'صورة' : 'ملف'} (${label}) بس التنزيل فشل: ${err.message}]`;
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
  logger.info(`قاعدة البيانات: ${config.storage.db} (${db.driver})`);
  // قاعدة تالفة: بنسجلها ونحط علم، والرسالة بتطلع لصاحبه مرة واحدة بعد ما القنوات تقوم
  if (db.corruption) {
    logger.error(`قاعدة البيانات كانت تالفة (${db.corruption.reason}) — اتنقلت لـ ${db.corruption.movedTo}، وبدأنا قاعدة جديدة`);
  }

  const tasks = createTasks(db);
  const conversations = createConversations(db);
  const facts = createFacts(db);
  // الذاكرة الدائمة + الاسترجاع. الاتنين بيتعملوا مرة واحدة وبيتوّزعوا على
  // الوكيل والمعالج وأوامر الشات، عشان كلهم يقراوا من نفس المكان.
  const memory = createMemory({ db, config, logger });
  const recall = createRecall({ memory, conversations, config });
  const boot = memory.markBoot();
  logger.info(`الذاكرة: تشغيل #${boot.boots}، أول تشغيل ${String(boot.firstBoot).slice(0, 16)}`);
  // الحالة اللي بتبوّظ كل حاجة في السر: الكاش ماردش، والبوت قام بقاعدة
  // فاضية وهو فاكر إنه فاكر. لو الوركفلو قال إن فيه حالة اترجعت والقاعدة
  // جديدة، يبقى فيه ضياع — بنقوله بالكلام بدل ما يفضل يتصرف كأنه متذكر.
  const stateRestored = String(process.env.STATE_RESTORED || '').toLowerCase() === 'true';
  const memoryLost = stateRestored && boot.fresh;
  if (memoryLost) {
    logger.error('الحالة كانت المفروض ترجع من الكاش، لكن القاعدة جديدة وفاضية — الذاكرة ضاعت في التشغيل ده');
  }
  try {
    const pruned = memory.prune();
    const trimmed = conversations.prune();
    const st = memory.stats();
    logger.info(`الذاكرة: ${JSON.stringify(st.byKind)} | سجل الرسايل ${st.messages} | اتقلم ${pruned.trimmed + pruned.archived} ذكرى و${trimmed.deleted} رسالة`);
  } catch (err) { logger.warn('تقليم الذاكرة فشل — ' + err.message); }
  const recovery = createRecovery({ db, tasks });
  const provider = createProvider(config, logger);
  const tg = useTelegram ? createTelegram(config, logger) : null;
  const cost = createCostTracker({ db, config, logger });

  // قناة واتساب: الرسايل الداخلة بتروح لنفس المعالج. handlerRef بيتملي بعد
  // شوية عشان الدايرة (المعالج محتاج القنوات، والقنوات محتاجة المعالج).
  let handlerRef = null;
  const waEnabled = useWhatsApp && config.whatsapp.ownerNumbers.length > 0;
  const whatsapp = waEnabled
    ? createWhatsApp({
      config,
      logger,
      onInbound: (event) => handlerRef.handleInbound(event),
      onQr: (qr, meta) => deliverQr(qr, meta),
      onPairingCode: (code, meta) => deliverPairingCode(code, meta),
      onQrBlocked: (info) => deliverQrBlocked(info),
      onReady: (info) => notifyOwner(`✅ واتساب اتوصل${info && info.isNewLogin ? ' (جهاز جديد اتضاف)' : ''}. ابعت رسالتك عادي.`),
      onFatal: (reason) => onWhatsAppFatal(reason),
      // سجل القناة في نفس جدول التدقيق: كل وصل وقطع وسبب، عشان يبان بعدين
      // ليه الجلسة قفلت من غير ما حد يقرا لوج Actions.
      onLog: (action, detail) => {
        try {
          db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
            [null, 'system', action, String(detail == null ? '' : detail).slice(0, 300), new Date().toISOString()]);
        } catch (_) {}
      }
    })
    : null;

  const channels = createChannels({ logger, telegram: tg, whatsapp });
  const progress = createProgress({ tg: channels, logger, config });
  const approvals = createApprovals({ db, config, tg: channels, human, logger });

  const loaded = registryLib.load(config.tools.dir, logger);
  const tools = loaded.tools;
  for (const problem of loaded.problems) logger.warn('أداة مش اتحملت —', problem);
  const registry = {
    tools,
    get: (name) => tools.get(name),
    schemas: () => registryLib.schemas(tools),
    list: () => registryLib.list(tools)
  };
  logger.info(`الأدوات: ${[...tools.keys()].join(', ') || '(مفيش)'}`);

  const ask = async (chatId, question, timeoutMs) => {
    await channels.sendMessage(chatId, `❓ ${question}`);
    return human.waitFor(`ask:${chatId}`, timeoutMs);
  };

  // الحلقات المفتوحة: حاجات وعد بيها أو شغل لسه مخلصش. البوت بيرجع يفتحها بنفسه.
  const loops = createLoops({ db, config });
  const resume = createResume({ db });
  const asks = createAsks({ db });

  // الشغل الطويل: الجدول، والمشغّل اللي بيفتح عملية لكل شغل.
  const jobs = createJobs({ db, config, logger });
  const jobsRunner = createRunner({ db, config, logger, jobs, channels });

  const agent = createAgent({
    config, logger, db, tasks, facts, recovery, provider, registry, approvals, tg: channels, cost, ask, loops, resume, asks, jobs, jobsRunner, memory, recall
  });

  const scheduler = createScheduler({ db, config, agent, tasks, tg: channels, logger });
  scheduler.start(30000);

  const commands = createCommands({
    config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg: channels, logger, progress, memory
  });

  // المتابعة: رسالة واحدة أول التشغيل لو فيه حلقة مستحقة، وبعدها مؤقّت بيسكت لو مفيش حاجة.
  const nudger = createNudger({ db, loops, resume, channels, config, logger });
  const deploy = createDeploy({ db, config, channels, nudger, loops, logger });
  nudger.start();

  const handler = createHandler({
    config, logger, db, tasks, conversations, facts, cost, registry, recovery, approvals, agent, channels, commands, progress, human, loops, resume, deploy, jobs, jobsRunner, memory, recall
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
      const rows = db.all("SELECT id, chat_id, channel, objective FROM tasks WHERE status = 'interrupted' ORDER BY id DESC LIMIT 5");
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
    await notifyOwner([
      '⚠️ قاعدة البيانات كانت تالفة في التشغيل ده، فبدأت واحدة جديدة نضيفة.',
      'الشغل والملاحظات القديمة اللي كانت جواها مش موجودة دلوقتي.',
      'لو حصل تاني هقولك.'
    ].join('\n'));
    conversations.setSession('db_corrupt_notice', '');
  }

  // ضياع الحالة من غير تلف: الكاش ماردش. الرسالة دي بتتبعت مرة واحدة،
  // وبتقول الحقيقة — إن اللي فات مش موجود، مش إن البوت "بس نسي".
  if (memoryLost && conversations.getSession('memory_lost_notice') !== 'sent') {
    conversations.setSession('memory_lost_notice', 'sent');
    await notifyOwner([
      '⚠️ التشغيل ده قام بقاعدة فاضية: حالة التشغيل اللي قبله (الذاكرة والشغل) مارجعتش.',
      'يعني مش فاكر اللي كنا فيه قبل كده. لو قلتلي حاجة ونسيتها، ده السبب مش إنها اتلغت.',
      'هحاول أمسك اللي جاي عادي.'
    ].join('\n'));
  }

  // كود الربط بيتبعت نص على تليجرام. صاحب البوت بيكتبه على الموبايل، مش
  // بيمسح صورة — ومفيش حاجة بتتكتب في لوج Actions بيقراه حد.
  async function deliverPairingCode(code, meta) {
    const number = config.whatsapp.pairNumber;
    const pretty = String(code || '').trim();
    await notifyOwner([
      `📲 كود ربط واتساب: ${pretty}`,
      '',
      `على الموبايل اللي فيه الرقم ${number}:`,
      'واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← ربط برقم الهاتف ← اكتب الكود.',
      '',
      'الكود بيبقى صالح دقايق قليلة. لو انتهى قبل ما تكتبه، هبعتلك واحد جديد لوحده.'
    ].join('\n'));
    logger.info(`واتساب: كود الربط اتبعت على تليجرام (محاولة ${meta && meta.attempt})`);
  }

  // صورة QR ممنوعة من غير طلب صريح. لو الكود فشل، بنقول بالكلام إيه اللي حصل
  // وإيه اللي محتاجينه — من غير صورة يمسحها.
  async function deliverQrBlocked(info) {
    const reason = info && info.reason ? ` (السبب: ${info.reason})` : '';
    await notifyOwner([
      '🔒 واتساب محتاج ربط جديد، وكود الربط مشتغلش' + reason + '.',
      '',
      'مش هبعتلك صورة QR — إنت طلبت كود. لو عايز تمسح الصورة، فعّل WA_QR_FALLBACK=1.',
      'غير كده: استنى التشغيل الجاي وأنا هحاول أبعت كود ربط جديد.'
    ].join('\n'));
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
    const map = {
      loggedOut: 'واتساب: الجلسة اتلغت من الموبايل (الجهاز اتشال من الأجهزة المرتبطة). مش هعيد المحاولة بجلسة ميتة — التشغيل الجاي بيطلع QR جديد تمسحه.',
      forbidden: 'واتساب: الحساب مرفوض (403). غالبًا الرقم محظور. مش هعيد المحاولة.',
      multideviceMismatch: 'واتساب: مشكلة توافق في الجهاز المرتبط (411). لازم مسح جديد.',
      connectionReplaced: 'واتساب: نسخة تانية فتحت بنفس الجلسة (440). قفلت القناة عشان الاتنين ميتخانقوش.',
      reconnectLimit: 'واتساب: الاتصال بيفصل ورا بعضه. وقفت المحاولات في التشغيل ده بدل ما أفضل أعيد وأخلي الرقم يتحظر. التشغيل الجاي هيحاول من الأول.',
      pairTimeout: 'واتساب: الـQR ماتمسحش في الوقت المحدد. قفلت القناة بدل ما أفضل أطلب مسح. شغّل تاني لما تكون جاهز تمسح.'
    };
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
    for (const update of updates) {
      offset = update.update_id + 1;
      conversations.setSession('tg_offset', offset);
      if (update.callback_query) {
        // الموافقات بتتخدم فوراً — لو استنت في الطابور، المهمة اللي مستنية الموافقة هتوقف كل حاجة
        handleCallback(update.callback_query).catch((err) => logger.error('callback failed', err.stack || err.message));
      } else if (update.message) {
        const msg = update.message;
        const chatKey = String(msg.chat.id);
        const fromId = String(msg.from && msg.from.id);
        // ملف بعته صاحبك: بيتنزّل في مجلد الـsandbox، ومساره بيروح للموديل
        // مع نص الرسالة. من غير كده كان أي ملف بيضيع والبوت يقول "ابعت نص".
        let text = msg.text || msg.caption || '';
        if ((msg.document || (Array.isArray(msg.photo) && msg.photo.length)) && isOwner(fromId)) {
          text = await receiveFile(tg, msg, text);
        }
        handler.handleInbound({
          chatKey,
          fromId,
          text,
          isOwner: isOwner(fromId),
          channel: 'telegram',
          displayName: (msg.from && msg.from.first_name) || null,
          username: (msg.from && msg.from.username) || null
        }).catch((err) => logger.error('update failed', err.stack || err.message));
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

main().catch((err) => {
  logger.error('فشل التشغيل:', err.stack || err.message);
  process.exit(1);
});
