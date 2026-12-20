'use strict';
// نقطة التشغيل. long polling على تليجرام، رسالة داخلة = رد واحد خارج.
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
const { createApprovals } = require('./src/bot/approvals');
const { createCommands } = require('./src/bot/commands');
const { createCostTracker } = require('./src/services/cost_tracker');
const { createProgress } = require('./src/services/progress');
const control = require('./src/services/control');
const { createScheduler } = require('./src/services/scheduler');
const registryLib = require('./src/tools');
const human = require('./src/bot/human');
const { RISK } = require('./src/security/permissions');

// كلمات الإيقاف بالكلام العادي. مطابقة الكلمة كاملة بس، عشان "بس" في وسط جملة
// متبقاش إيقاف.
const STOP_WORDS = /^(وقف|وقفي|بس|كفاية|كفايه|بلاش|إلغاء|الغاء|stop|enough|cancel)$/i;

function fail(message) {
  logger.error(message);
  console.error('\n' + message + '\n');
  process.exit(1);
}

async function main() {
  if (!config.telegram.token) fail('مفيش TELEGRAM_BOT_TOKEN. انسخ .env.example لـ .env وحط التوكن.');
  if (!config.telegram.ownerId) fail('مفيش OWNER_TELEGRAM_ID. لازم تحدد صاحب البوت، وإلا أي حد يقدر يتحكم فيه.');
  if (!config.model.apiKey) logger.warn('مفيش MODEL_API_KEY — البوت هيشتغل بس مش هيرد على المهام.');

  const db = database.open(config.storage.db);
  logger.info(`قاعدة البيانات: ${config.storage.db} (${db.driver})`);

  const tasks = createTasks(db);
  const conversations = createConversations(db);
  const facts = createFacts(db);
  const recovery = createRecovery({ db, tasks });
  const provider = createProvider(config, logger);
  const tg = createTelegram(config, logger);
  const cost = createCostTracker({ db, config, logger });
  const progress = createProgress({ tg, logger, config });
  // المهمة اللي شغالة دلوقتي في كل شات. بتستخدم عشان ردك على سؤال يظهر في
  // رسالة الحالة بدل ما يتبعت رد جديد.
  const activeReporters = new Map();
  const approvals = createApprovals({ db, config, tg, human, logger });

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
    await tg.sendMessage(chatId, `❓ ${question}`);
    return human.waitFor(`ask:${chatId}`, timeoutMs);
  };

  const agent = createAgent({
    config, logger, db, tasks, facts, recovery, provider, registry, approvals, tg, cost, ask
  });

  const scheduler = createScheduler({ db, config, agent, tasks, tg, logger });
  scheduler.start(30000);

  const commands = createCommands({
    config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg, logger, progress
  });

  // استرجاع بعد أي قطع
  const interrupted = recovery.markInterrupted();
  if (interrupted) logger.warn(`فيه ${interrupted} مهمة كانت شغالة وقت الإغلاق — اتحولت لـ interrupted. /resume بيكملها.`);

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

  const isOwner = (id) => String(id) === String(config.telegram.ownerId);
  let taskQueue = Promise.resolve();

  async function handleMessage(msg) {
    const chatId = String(msg.chat.id);
    const fromId = String(msg.from && msg.from.id);
    const text = (msg.text || msg.caption || '').trim();

    if (!isOwner(fromId)) {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'unknown', 'access.denied', `chat ${chatId} حاول يستخدم البوت`, new Date().toISOString()]);
      logger.warn(`رفضت رسالة من ${fromId} (مش المالك)`);
      return; // مش بنرد على الغرب
    }

    const user = conversations.ensureUser({ telegramId: fromId, username: msg.from && msg.from.username, firstName: msg.from && msg.from.first_name });
    const conversation = conversations.openConversation({ chatId, userId: user.id, title: text.slice(0, 60) });
    if (text) conversations.addMessage({ conversationId: conversation.id, chatId, role: 'user', content: text });

    if (!text) {
      await tg.sendMessage(chatId, 'ابعت نص. الصور والملفات مش مدعومة كمدخل لسه.');
      return;
    }

    // الأوامر الأول. زمان كان الرد على سؤال مستني بيتحسب قبلها، فلو المهمة سألتك
    // حاجة وانت كتبت /stop، كان البوت ياخد "/stop" على إنه إجابة على السؤال.
    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].toLowerCase();
      try {
        const out = await commands.handle(cmd, { chatId, db, userId: user.id });
        if (out) {
          conversations.addMessage({ conversationId: conversation.id, chatId, role: 'assistant', content: out });
          await tg.sendMessage(chatId, out);
        } else {
          await tg.sendMessage(chatId, `أمر مش معروف: ${cmd}\n${commands.HELP}`);
        }
      } catch (err) {
        logger.error('command failed', cmd, err.message);
        await tg.sendMessage(chatId, `حصل خطأ في تنفيذ الأمر: ${err.message}`);
      }
      return;
    }

    // "وقف" بالكلام العادي وقت مهمة شغالة = وقف فورًا، مش مهمة جديدة.
    // من غير ده، الكلمة كانت بتدخل الطابور وتنفذ بعد ما المهمة تخلص.
    if (STOP_WORDS.test(text)) {
      const running = tasks.current(chatId);
      if (running && running.status === 'running') {
        control.cancel(running.id);
        tasks.setStatus(running.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' });
        approvals.audit(running.id, 'task.stopped', 'بالكلام: ' + text.slice(0, 40), 'owner');
        await tg.sendMessage(chatId, `وقفت المهمة #${running.id}.`);
        return;
      }
    }

    // رد على سؤال مستني. مفيش رسالة تأكيد منفصلة: ردك بيظهر في رسالة الحالة،
    // والرد النهائي للمهمة هو الرسالة الوحيدة اللي بتوصلك.
    if (human.has(`ask:${chatId}`)) {
      human.resolve(`ask:${chatId}`, text);
      const active = activeReporters.get(chatId);
      if (active) await active.status('وصلني ردك، بكمّل…');
      else await tg.sendChatAction(chatId, 'typing');
      return;
    }

    // موافقة بالنص (لو الأزرار مش متاحة)
    if (/^(موافق|موافقه|موافقة|أيوة|ايوه|yes|ok|تمام|انفذ|نفذ)$/i.test(text) || /^(رفض|لأ|لا|no|cancel|الغاء|إلغاء)$/i.test(text)) {
      const pending = db.get(`SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [chatId]);
      if (pending) {
        const decision = /^(رفض|لأ|لا|no|cancel|الغاء|إلغاء)$/i.test(text) ? 'no' : 'yes';
        human.resolve(`approval:${pending.id}`, decision);
        await tg.sendMessage(chatId, decision === 'yes' ? 'اتنفذ.' : 'اترفض.');
        return;
      }
    }

    // مهمة جديدة: بتتحط في طابور عشان رسايل تانية (وموافقات) تتخدم وهي شغالة
    taskQueue = taskQueue.then(() => runTask({ chatId, text, userId: user.id, conversationId: conversation.id }))
      .catch((err) => logger.error('task queue failed', err.stack || err.message));
  }

  async function runTask({ chatId, text, userId, conversationId }) {
    await tg.sendChatAction(chatId, 'typing');
    // رسالة حالة واحدة للمهمة دي. كل خطوة بتعدّلها، والرد النهائي بيروح لوحده
    // في الآخر، فالمخرج النهائي رسالة واحدة.
    const reporter = progress.begin(chatId);
    activeReporters.set(chatId, reporter);
    // آخر ٢٠ رسالة قبل الحالية، عشان البوت يفتكر اللي قبله
    let history = [];
    try {
      const recent = conversations.messages(chatId, 21);
      history = recent.slice(0, Math.max(0, recent.length - 1))
        .map((m) => ({ role: m.role, content: m.content }))
        .slice(-20);
    } catch (err) { logger.debug('history load failed', err.message); }
    const task = tasks.create({
      chatId, userId, conversationId, objective: text,
      grantLevel: config.permissions.defaultGrant, maxMinutes: config.limits.maxMinutes
    });
    approvals.audit(task.id, 'task.created', text.slice(0, 300), 'owner');
    logger.info(`مهمة #${task.id} بدأت: ${text.slice(0, 80)}`);

    try {
      const res = await agent.run({ task, chatId, userText: text, history, reporter });
      const reply = res.text && res.text.trim() ? res.text : 'خلصت، ومفيش حاجة أقولها.';
      if (res.silent) {
        // الإيقاف: أمر /stop (أو كلمة وقف) هو الرد نفسه. مفيش رد تاني.
        await reporter.finish('');
      } else {
        conversations.addMessage({ conversationId, chatId, role: 'assistant', content: reply });
        await reporter.finish(reply);
      }
    } catch (err) {
      logger.error('task failed', task.id, err.stack || err.message);
      tasks.recordError({ taskId: task.id, toolName: 'agent', method: 'run', error: err.message, errorClass: 'unknown' });
      tasks.setStatus(task.id, 'failed', { last_error: String(err.message).slice(0, 300) });
      await reporter.finish(`حصل خطأ غير متوقع وأنا بنفذ: ${err.message}\nالمهمة محفوظة، ولو حبيت نكمل اكتب /resume.`);
    } finally {
      activeReporters.delete(chatId);
      control.clear(task.id);
    }
  }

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
    try { require('./src/browser/manager').closeAll(); } catch (_) {}
    try { db.close(); } catch (_) {}
    logger.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logger.info('شغال… بستنى رسايل');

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
        handleMessage(update.message).catch((err) => logger.error('update failed', err.stack || err.message));
      }
    }
  }
}

main().catch((err) => {
  logger.error('فشل التشغيل:', err.stack || err.message);
  process.exit(1);
});
