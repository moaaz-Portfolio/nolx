'use strict';
// عامل الشغل الطويل: عملية لوحدها، بنفس الأدوات ونفس بوابة الموافقة.
// القاعدة الوحيدة اللي الملف ده مبني عليها: الخطوة بتتكتب خلصت في الجدول
// قبل ما اللي بعدها تبدأ. لو العملية اتقتلت في أي لحظة، اللي بعدها بيكمل
// من step_index — مش من الأول، ومش بيعيد فعل حصل.
const config = require('../config').load();
const logsafe = require('../security/logsafe');
const { createLogger } = require('../logger');
const logger = createLogger({ level: config.logLevel, dir: config.storage.logs });

const database = require('../memory/database');
const { createJobs } = require('../memory/jobs');
const { createTasks } = require('../memory/tasks');
const { createFacts } = require('../memory/facts');
const { createRecovery } = require('../memory/recovery');
const { createLoops } = require('../memory/loops');
const { createResume } = require('../memory/resume');
const { createAsks } = require('../bot/asks');
const { createProvider } = require('../ai/provider');
const { createAgent } = require('../ai/agent');
const { createTelegram } = require('../bot/telegram');
const { createChannels } = require('../bot/channels');
const { createApprovals } = require('../bot/approvals');
const { jobApprovals } = require('./approval-window');
const { createCostTracker } = require('../services/cost_tracker');
const { jobScope } = require('./scope');
const registryLib = require('../tools');
const stats = require('./stats');
const copy = require('../bot/copy');

const JOB_ID = Number(process.env.JOB_ID || 0);
// توكن ملكية الشغل: العملية دي بس هي اللي تقدر تكتب على الصف. لو الصف اتسحب
// منها (اتلغى، أو التشغيل اللي بعده لقطه)، كل كتابة بترجع false والعملية بتخرج
// من غير ما تدوس على شغل حد تاني.
const CLAIM_TOKEN = require('crypto').randomUUID();

function logLine(text) {
  logger.info(`[شغل #${JOB_ID}] ${text}`);
}

function stepPrompt({ job, step, index, total, userReply }) {
  const lines = [
    `إنت بتشتغل على شغل في الخلفية. الهدف كله: ${job.goal}`,
    ``,
    `دي الخطوة ${index + 1} من ${total}: ${step}`,
    ``,
    'نفّذ الخطوة دي بس. متبعتش رسالة في الآخر — الرسالة بتتبعت مرة واحدة لما الشغل كله يخلص.',
    'لو محتاج معلومة منه، استخدم ask_user، ولو مش عارف تكمل قول بصراحة إيه اللي وقفك.'
  ];
  if (userReply) lines.push('', `الرد على اللي كان مستني: ${userReply}`);
  return lines.join('\n');
}

// رسالة النهاية بتقول: إيه اللي اتعمل، وفين (اسم الملف لو فيه)، وأول سطرين
// من الناتج — عشان يعرف إيه اللي وصله من غير ما يفتح حاجة.
function resultMessage(job, text, files = []) {
  const clean = String(text || '').trim();
  const lines = [copy.jobs.resultHeader({ goal: job.goal })];
  if (files.length) lines.push(copy.jobs.resultFile({ names: files }));
  if (clean) {
    const first = clean.split(/\n+/).filter(Boolean).slice(0, 3).join('\n');
    lines.push('', first.slice(0, 600));
  } else if (!files.length) {
    lines.push('', copy.jobs.resultNoOutput);
  } else {
    lines.push('', copy.jobs.resultFileOnly);
  }
  return lines.join('\n');
}

// ملفات الشغل: من سجل الاستدعاءات الناجحة
function filesOf(db, taskId) {
  try {
    const rows = db.all("SELECT args_json FROM tool_calls WHERE task_id = ? AND tool_name = 'write_file' AND ok = 1 ORDER BY id", [taskId]);
    const names = [];
    for (const row of rows) {
      try {
        const args = JSON.parse(row.args_json || '{}');
        if (args && args.filename && !names.includes(args.filename)) names.push(String(args.filename));
      } catch (_) {}
    }
    return names;
  } catch (_) {
    return [];
  }
}

function stoppedMessage(job, reason) {
  return copy.jobs.stopped({ goal: job.goal, reason });
}

async function main() {
  if (!JOB_ID) {
    logger.error('worker: مفيش JOB_ID');
    process.exit(1);
  }
  const db = database.open(config.storage.db);
  const jobs = createJobs({ db, config, logger });
  const job = jobs.get(JOB_ID);
  if (!job) {
    logger.error(`worker: شغل #${JOB_ID} مش موجود`);
    db.close();
    process.exit(0);
  }
  if (jobs.TERMINAL.includes(job.status)) {
    logLine(`خلص خلاص (${job.status}) — مفيش حاجة تتعمل`);
    db.close();
    process.exit(0);
  }
  // الحجز: لو عامل تاني شغال عليه، منعملش حاجة. مبنلمسش الصف خالص.
  if (!jobs.claim(job.id, CLAIM_TOKEN, process.pid)) {
    // الحجز بيترفض لحاجتين: حد تاني ماسك الصف، أو الشغل عدّى سقف إعادة
    // التشغيل واتقفل. الاتنين مش حاجة واحدة، واللوج لازم يقول أنهي واحدة.
    logLine(jobs.claimRefusal(jobs.get(job.id) || {}));
    db.close();
    process.exit(0);
  }
  // ملكية الصف اتسحبت مننا (إلغاء من الشات، أو تشغيل تاني لقط الشغل بعد ما
  // العملية دي اتقطعت): بنخرج فورًا بدل ما نكتب على شغل حد تاني.
  const stillMine = () => jobs.owns(job.id, CLAIM_TOKEN);

  // نبضة كل ٢٠ ثانية: الخطوة الواحدة في المتصفح ممكن تاخد دقايق، والمشغّل
  // بيعتبر الشغل ميت لو آخر نبضة بقت أقدم من ٥ دقايق، فيفتحله عامل تاني
  // وينفّذ نفس الخطوة مرتين. النبضة دي هي اللي بتخلي "شغال" تفضل شغال.
  const heartbeatTimer = setInterval(() => {
    try { jobs.heartbeat(job.id); } catch (_) {}
  }, 20000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();

  const steps = jobs.planOf(job);
  if (!steps.length) {
    jobs.fail(job.id, 'الخطة فاضية', CLAIM_TOKEN);
    db.close();
    process.exit(0);
  }

  // الرسايل بترجع على القناة اللي الشغل جاي منها، والبوت الأساسي هو اللي
  // بيبعتها (جلسة واتساب عنده هو). العامل بيكتبها في job_messages وخلاص.
  const scope = jobScope({ job, config });
  const originChat = scope.chatId;
  const originChannel = scope.channel;
  // التنفيذ في شات الشغل نفسه — مفيش تحويل على تليجرام. الشات هو اللي بيحدد
  // مين يشوف الشغل: صفوف المهمة، والمتصفح، والأسئلة، كلها تحت مفتاحه.
  const chatId = originChat;
  const tg = config.telegram.token ? createTelegram(config, logger) : null;
  const channels = createChannels({ logger, telegram: tg, whatsapp: null });

  // واجهة الشات اللي العامل بيبعت عليها: تليجرام مباشرة لو هي القناة الأصلية،
  // وغير كده (واتساب) الرسالة بتدخل صندوق الشغل والمضيف بيبعتها على قناتها.
  // أي محاولة تبعت على شات غير شات الشغل بترفض.
  function crossChatError(target) {
    const err = new Error(`الشغل ده بتاع شات ${originChat}، ومينفعش يبعت على ${target}.`);
    err.code = 'CROSS_CHAT_ACCESS';
    return err;
  }
  const jobTg = {
    supportsButtons: (target) => scope.canSendDirect && String(target) === originChat,
    sendMessage: async (target, text, extra = {}) => {
      if (String(target) !== originChat) throw crossChatError(target);
      if (scope.canSendDirect) return channels.sendMessage(originChat, text, extra);
      jobs.enqueueMessage({ jobId: job.id, chatId: originChat, channel: originChannel, text: String(text || '') });
      return { message_id: null, queued: true };
    },
    sendPhoto: async (target, filePath, caption = '') => {
      if (String(target) !== originChat) throw crossChatError(target);
      if (scope.canSendDirect) return channels.sendPhoto(originChat, filePath, caption);
      jobs.enqueueMessage({ jobId: job.id, chatId: originChat, channel: originChannel, text: String(caption || ''), mediaPath: filePath });
      return { message_id: null, queued: true };
    },
    sendDocument: async (target, filePath, caption = '') => {
      if (String(target) !== originChat) throw crossChatError(target);
      if (scope.canSendDirect) return channels.sendDocument(originChat, filePath, caption);
      jobs.enqueueMessage({ jobId: job.id, chatId: originChat, channel: originChannel, text: String(caption || ''), mediaPath: filePath });
      return { message_id: null, queued: true };
    }
  };

  const tasks = createTasks(db);
  const facts = createFacts(db);
  const recovery = createRecovery({ db, tasks });
  const provider = createProvider(config, logger);
  const loops = createLoops({ db, config });
  const resume = createResume({ db });
  const asks = createAsks({ db });
  const cost = createCostTracker({ db, config, logger });
  const approvals = createApprovals({ db, config, tg: jobTg, human: null, logger, pollDb: true });
  // مهلة الموافقة في شغل الخلفية ١٠ دقايق بدل ملة الشات (شوف approval-window.js).
  const approvalsWithJobWindow = jobApprovals(approvals);

  const loaded = registryLib.load(config.tools.dir, logger);
  // بنقيس وقت المتصفح لوحده: هو اللي بياكل الوقت والرام في الشغل ده.
  const measured = stats.wrapRegistry({
    tools: loaded.tools,
    get: (name) => loaded.tools.get(name),
    schemas: () => registryLib.schemas(loaded.tools),
    list: () => registryLib.list(loaded.tools)
  });
  // الشغل في الخلفية بيسأل صاحبه فعلًا: السؤال بيتبعت على الشات، والشغل
  // بيستنى رده في الجدول (waiting_on_user)، وأول ما يرد بيكمّل من نفس الخطوة.
  // قبل كده كان ask_user متشال من أدوات العامل والبرومبت لسه بيقوله استخدمه.
  const baseRegistry = measured.registry;
  const registry = baseRegistry;
  const ASK_TIMEOUT_MS = 30 * 60 * 1000;
  const askOwner = async (askChatId, question, timeoutMs) => {
    const q = String(question || '').slice(0, 1000);
    if (!q) return { ok: false, reason: 'empty' };
    try {
      await jobTg.sendMessage(String(askChatId || chatId), `❓ شغل #${job.id} مستني ردك:\n${q}\n\nابعت ردك هنا وأنا هكمّل من نفس الخطوة.`);
    } catch (err) {
      logger.warn(`worker: مقدرتش أبعت سؤال الشغل #${job.id} — ${err.message}`);
      return { ok: false, reason: 'send_failed' };
    }
    jobs.waitForUser(job.id, q, CLAIM_TOKEN);
    const until = Date.now() + Math.min(Number(timeoutMs) || ASK_TIMEOUT_MS, ASK_TIMEOUT_MS);
    while (Date.now() < until) {
      const row = jobs.get(job.id);
      if (row && row.user_reply) {
        // الملكية بتتأكد قبل ما نكمّل: لو الصف اتسحب مننا (اتلغى، أو تشغيل
        // تاني لقطه)، كمّلنا هنا معناه نفس الخطوة تتنفذ مرتين.
        if (!jobs.resume(job.id, CLAIM_TOKEN) || !stillMine()) {
          logLine('الصف مش ملكي بعد رد صاحبه — بخرج');
          db.close();
          process.exit(0);
        }
        logLine(`صاحبه رد على السؤال corr=${logsafe.corr(chatId)}`);
        logsafe.textLine(logger, `رد صاحبه: ${String(row.user_reply).slice(0, 80)}`);
        return { ok: true, value: row.user_reply };
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    jobs.resume(job.id, CLAIM_TOKEN);
    return { ok: false, reason: 'timeout' };
  };
  const agent = createAgent({
    config, logger, db, tasks, facts, recovery, provider, registry, approvals: approvalsWithJobWindow,
    tg: jobTg, cost, loops, resume, asks, jobs,
    ask: askOwner
  });

  // المهمة بتاعت الشغل: واحدة لكل شغل، عشان حماية "الفعل اللي اتنفذ خلاص"
  // تشوف استدعاءات الخطوات اللي قبلها لو الشغل اترجع بعد مقاطعة.
  let task = job.task_id ? tasks.get(job.task_id) : null;
  if (!task) {
    task = tasks.create({
      chatId, objective: String(job.goal), grantLevel: config.permissions.defaultGrant, maxMinutes: config.jobs.maxMinutes
    });
    db.run('UPDATE jobs SET task_id = ? WHERE id = ?', [task.id, job.id]);
  }

  // ميزانية الوقت لكل تشغيل، مش من أول لحظة اتفتح فيها الشغل: الشغل اللي
  // اتقطع بيرجع ولسه عنده وقت، بدل ما يلاقي ميزانيته خلصت من ساعات فيقفل نفسه.
  const startedAt = Date.now();
  const maxMs = Math.max(1, Number(config.jobs.maxMinutes) || 180) * 60000;
  const stepCap = Math.max(1, Number(config.jobs.maxSteps) || 12);

  // مفيش إرسال مباشر من هنا: بنسجل الرسالة على قناة الشغل الأصلية، والبوت
  // بيبعتها. لو العملية دي ماتت بعد الكتابة، الرسالة بتتبعت في التشغيل الجاي.
  function notify(text) {
    try {
      jobs.enqueueMessage({ jobId: job.id, chatId: originChat, channel: originChannel, text });
    } catch (err) {
      logger.error('worker: مقدرتش أسجل الرسالة — ' + err.message);
    }
  }

  let lastText = '';
  // نافذة الدليل: الخطوة بتقدر تعتمد على استدعاءات الشغل اللي قبلها، مش على
  // اللي حصل جواها. بداية النافذة بتتقدم لما خطوة تخلص بس، ونهاية النافذة
  // بتتقفل قبل أول محاولة للخطوة — فمحاولة اتقطعت في النص استدعاءاتها تفضل
  // بره النافذة، ومش بتتحسب دليل على حاجة.
  const maxCallId = () => {
    try {
      const row = db.get('SELECT COALESCE(MAX(id), 0) AS m FROM tool_calls WHERE task_id = ?', [task.id]);
      return Number((row && row.m) || 0);
    } catch (_) { return 0; }
  };
  // بداية النافذة: من أول الشغل. بتتقدم لما خطوة تخلص في التشغيل ده، فالشغل
  // اللي بيرجع بعد مقاطعة بيلاقي استدعاءات الخطوات اللي خلصت قبله.
  let windowStart = 0;
  for (let i = Number(job.step_index) || 0; i < steps.length; i++) {
    if (i >= stepCap) {
      const why = `الخطوات عدّت الحد (${stepCap}).`;
      jobs.fail(job.id, why, CLAIM_TOKEN);
      await notify(stoppedMessage(job, why));
      db.close();
      process.exit(0);
    }
    if (Date.now() - startedAt > maxMs) {
      const why = `الشغل عدّى الوقت المسموح (${Math.round(maxMs / 60000)} دقيقة). هكمّل من هنا في التشغيل الجاي.`;
      jobs.waitForUser(job.id, why, CLAIM_TOKEN);
      loops.create({ chatId, kind: 'unfinished', summary: `شغل #${job.id}: ${String(job.goal).slice(0, 160)}`, ask: 'أكمل الشغل؟', dueInMinutes: 60, taskId: task.id });
      await notify(stoppedMessage(job, why));
      db.close();
      process.exit(0);
    }

    if (!stillMine()) {
      logLine('الصف مش ملكي — بخرج من غير ما أكتب عليه');
      db.close();
      process.exit(0);
    }
    jobs.heartbeat(job.id, CLAIM_TOKEN);
    tasks.update(task.id, { status: 'running' });
    const prompt = stepPrompt({
      job, step: steps[i], index: i, total: steps.length,
      userReply: i === (Number(job.step_index) || 0) ? job.user_reply : null
    });
    logLine(`الخطوة ${i + 1}/${steps.length} corr=${logsafe.corr(chatId)}`);
    logsafe.textLine(logger, `نص الخطوة ${i + 1}: ${String(steps[i]).slice(0, 80)}`);

    const stepStarted = Date.now();
    const browserBefore = measured.stats.browserMs;
    const windowEnd = maxCallId();
    let res;
    try {
      res = await agent.run({ task, chatId, userText: prompt, background: true, seedFrom: windowStart, seedBefore: windowEnd });
    } catch (err) {
      const why = `الخطوة ${i + 1} وقعت: ${String(err.message).slice(0, 300)}`;
      jobs.fail(job.id, why, CLAIM_TOKEN);
      await notify(stoppedMessage(job, why));
      db.close();
      process.exit(0);
    }

    if (res && res.status === 'cancelled') {
      jobs.cancel(job.id, 'اتلغى');
      db.close();
      process.exit(0);
    }

    logger.info(stats.stepLine({
      jobId: job.id, index: i, total: steps.length, step: steps[i], corr: logsafe.corr(chatId),
      wallMs: Date.now() - stepStarted, browserMs: measured.stats.browserMs - browserBefore
    }));

    if (res && res.status === 'done') {
      // السطر اللي كل حاجة بتعتمد عليه: نكتب إن الخطوة خلصت قبل اللي بعدها.
      // لو الكتابة رجعت false يبقى الصف اتسحب مننا في النص (إلغاء أو تشغيل
      // تاني لقط الشغل) — بنخرج بدل ما نكتب على شغل حد تاني.
      if (!jobs.completeStep(job.id, i, CLAIM_TOKEN)) {
        logLine('الصف اتسحب مني وأنا بسجّل الخطوة — بخرج');
        db.close();
        process.exit(0);
      }
      // والنافذة بتتقدم للخطوة اللي خلصت: الخطوة الجاية تقدر تستشهد بيها،
      // ومحاولة اتقطعت في خطوة قبل كده تفضل بره النافذة.
      windowStart = windowEnd;
      lastText = String(res.text || '').trim();
      continue;
    }

    // مش done: يا إما محتاج حاجة من صاحبك، يا إما وقع.
    const why = String((res && res.text) || 'الشغل وقف من غير سبب واضح').slice(0, 800);
    if (res && (res.status === 'blocked' || res.status === 'paused')) {
      // موافقة انتهت أو اتلغت من غير تنفيذ: الشغل بيتقفل بدل ما يفضل واقف
      // للأبد يستنى رد مش جاي.
      const dead = db.get(
        "SELECT id FROM approvals WHERE task_id = ? AND status IN ('expired','failed','cancelled') ORDER BY id DESC LIMIT 1",
        [task.id]
      );
      if (dead) {
        jobs.fail(job.id, 'الموافقة انتهت من غير رد — الشغل اتقفل. ابعت الطلب تاني لو لسه محتاجه.', CLAIM_TOKEN);
        await notify(copy.jobs.approvalDead);
        db.close();
        return;
      }
      jobs.waitForUser(job.id, why, CLAIM_TOKEN);
      loops.create({
        chatId, kind: 'question', summary: `شغل #${job.id} مستني منك: ${why.slice(0, 200)}`,
        ask: why.slice(0, 200), dueInMinutes: 60, taskId: task.id
      });
      await notify(copy.jobs.waiting({ goal: job.goal, why }));
    } else {
      jobs.fail(job.id, why, CLAIM_TOKEN);
      await notify(stoppedMessage(job, why));
    }
    db.close();
    process.exit(0);
  }

  jobs.finish(job.id, lastText, CLAIM_TOKEN);
  logger.info(stats.totalLine({
    jobId: job.id, steps: steps.length,
    wallMs: Date.now() - startedAt, browserMs: measured.stats.browserMs
  }));
  logger.info(stats.peakRssLine(job.id));
  await notify(resultMessage(job, lastText, filesOf(db, task.id)));
  logLine('خلص');
  db.close();
  process.exit(0);
}

main().catch((err) => {
  logger.error('worker: وقع — ' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
