'use strict';
// محرك واحد للريبلاي، بيستخدمه الاتنين:
//   tests/replay.js      — بيعيد رسايله الحقيقية بالترتيب وبيطبع الشات
//   tests/bench/*        — بيقيس نفس الطلبات بقاعدة نجاح ورقم
//
// البوت الحقيقي بيقلع هنا: نفس الحواجز، نفس الطابور، نفس بوابة الموافقة،
// نفس الأدوات. اللي وهمي بس: القناة (بنسجل كل حاجة بتتبعت) والموديل (ردود
// مكتوبة بالقصد، عشان الحكم يبقى على قرار البوت مش على صياغة موديل مش موجود).
//
// الشبكة الحقيقية مقفولة كمان (شوف blockExternalNetwork تحت): نفس الـcommit
// لازم يطلع نفس الرقم، والنت هش أو محجوب مش مقياس.
const fs = require('fs');
const os = require('os');
const path = require('path');
const fakes = require('../fakes');

const ROOT = path.resolve(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpdir = (p = 'bench-') => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ------------------------------------------------------------------ الشبكة
// أي طلب برّه الجهاز بيرجع فشل فورًا. الطلبات المحلية (الموديل الوهمي) بتعدي.
// من غير ده، web_search بيروح لـDuckDuckGo الحقيقي: مرة بترجع نتايج ومرة لأ،
// والرقم بيتغير من تشغيل لتشغيل.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const realFetch = globalThis.fetch;
if (typeof realFetch === 'function' && !globalThis.__benchNetworkBlocked && process.env.BENCH_RECORD !== '1') {
  globalThis.fetch = (input, init) => {
    let host = '';
    try { host = new URL(typeof input === 'string' ? input : (input && input.url) || String(input)).hostname; } catch (_) {}
    if (LOCAL_HOSTS.has(host)) return realFetch(input, init);
    return Promise.reject(new Error('bench: مفيش نت في القياس'));
  };
  globalThis.__benchNetworkBlocked = true;
}

// ------------------------------------------------------------------ القناة
// نفس الواجهة اللي channels/progress/approvals بينادوا بيها.
function makeChannel(log) {
  let nextId = 1;
  const push = (kind) => async (chatId, text, extra) => {
    log.push({ kind, chatId, text: String(text == null ? '' : text), extra: extra || null, at: Date.now() });
    return { message_id: nextId++, chat: { id: chatId } };
  };
  return {
    channelOf: () => 'telegram',
    supportsButtons: () => true,
    isAvailable: () => true,
    sendMessage: push('send'),
    editMessage: async (chatId, id, text) => {
      log.push({ kind: 'edit', chatId, id, text: String(text), at: Date.now() });
      return { ok: true };
    },
    deleteMessage: async (chatId, id) => { log.push({ kind: 'delete', chatId, id, at: Date.now() }); return { ok: true }; },
    sendChatAction: async () => ({ ok: true }),
    sendPhoto: async (chatId, file, caption) => { log.push({ kind: 'photo', chatId, text: String(caption || ''), at: Date.now() }); return { ok: true }; },
    sendDocument: async (chatId, file, caption) => { log.push({ kind: 'document', chatId, text: String(caption || ''), at: Date.now() }); return { ok: true }; },
    answerCallback: async () => ({ ok: true })
  };
}

// ------------------------------------------------------------------ الإقلاع
// files: { 'name.md': 'محتوى' } بتتكتب في مجلد المخرجات قبل الإقلاع، عشان
// read_file/list_files يلاقوها. ده "رف المصادر" اللي الموديل بيقرا منه بدل النت.
async function boot({ modelScript, env: extraEnv = {}, files = {}, chat = '111', dbFile = null, caseId = null, recordDecision = null, caseDecision = null } = {}) {
  const model = await fakes.startFakeModel(modelScript || [{ role: 'assistant', content: 'تمام.' }]);
  // قرار الرد (reply-mode) طلب موديل تاني، والسيرفر الوهمي بيعتذر عنه برد
  // افتراضي {"mode":"text","why":"fake"} لو محدش حدد قرار. القرار ده معنى،
  // فمينفعش نألفه: بنحط قرار مسجّل من موديل حقيقي، ولو مفيش، الحالة بتتعلّم
  // "مش مقاسة" بدل ما تتقاس على قرار مخترع.
  if (caseId) {
    const decisions = loadDecisions();
    let turn = 0;
    // كل قرار رد بيعدي من هنا: تسجيل وإعادة تشغيل. قبل كده التسجيل كان في
    // wrapModel والمسار ده كان بيحجبه، فالتسجيل كان بيتكتب فاضي (cases:{}).
    model.state.decisionReply = async (messages) => {
      const index = turn++;
      const key = `${caseId}#${index}`;
      const sha = requestSha(messages);
      if (recordDecision) {
        const content = await recordDecision({ messages, key, request_sha: sha });
        return { role: 'assistant', content };
      }
      // قرار الكوربس: القرار المتوقع من تسمية الرسالة، مش قرار موديل. الحالة
      // بتتعلّم بالمصدر عشان الرقم ما يتقالش كأنه حكم موديل.
      if (caseDecision) {
        model.state.decisionSource = 'corpus-label';
        return { role: 'assistant', content: caseDecision };
      }
      const live = replyModePromptSha();
      const liveModel = botModel() || String((config.model && config.model.name) || '');
      const promptStale = !!(decisions && decisions.prompt_sha && live && decisions.prompt_sha !== live);
      const recorded = decisions && decisions.cases && decisions.cases[caseId] && decisions.cases[caseId][index];
      // القرار بيخص موديل. المسجّل هو اللي رد فعلًا لكل قرار (أو موديل الملف
      // في تسجيل قديم)، ولازم يكون من سلسلة موديلات البوت: الموديل الأساسي
      // أو واحد من الـfallbacks اللي bot.yml بيمشي عليها. موديل برّه السلسلة
      // معناه إن القرارات دي مش من بوت زي اللي شغال، ومينفعش تتقاس عليه.
      const chain = botChain();
      const usedModels = decisionModels(decisions, recorded);
      const outsideChain = usedModels.filter((m) => chain.length && !chain.includes(m));
      // الملف بيقول مين رد فعلًا في models. الشرط إن موديل البوت الحالي يكون
      // فيهم — مش إن model (اللي ممكن يكون null لو أكتر من موديل رد) يساويه.
      const recordingModels = (decisions && Array.isArray(decisions.models) && decisions.models.length)
        ? decisions.models.map(String)
        : (decisions && decisions.model ? [String(decisions.model)] : []);
      const liveNotRecorded = !!(decisions && recordingModels.length && liveModel && !recordingModels.includes(liveModel));
      const modelStale = outsideChain.length > 0 || liveNotRecorded;
      // بصمة السؤال: نفس الحالة، نفس النص، نفس التعليمات. القرار المسجّل
      // إجابة على سؤال بالظبط؛ لو نص الحالة اتغير، الإجابة دي بتاعة سؤال
      // تاني، ومينفعش تتحسب قرار الحالة الجديدة من غير ما حد ياخد باله.
      const questionChanged = !!(recorded && recorded.request_sha && recorded.request_sha !== sha);
      if (recorded && recorded.content && !promptStale && !modelStale && !questionChanged) {
        return { role: 'assistant', content: recorded.content };
      }
      if (!decisions) {
        model.state.benchUnscored = `مفيش تسجيل قرار رد أصلاً (${path.basename(DECISIONS_PATH)})`;
        model.state.benchStale = true;
      } else if (promptStale) {
        model.state.benchUnscored = `تسجيل قرار الرد قديم: بصمة التعليمات اتغيرت (${decisions.prompt_sha} → ${live})`;
        model.state.benchStale = true;
      } else if (outsideChain.length) {
        model.state.benchUnscored = `تسجيل قرار الرد اتعمل على موديل برّه سلسلة البوت (${outsideChain.join(', ')}) — السلسلة: ${chain.join(', ')}`;
        model.state.benchStale = true;
      } else if (liveNotRecorded) {
        model.state.benchUnscored = `التسجيل اتعمل على ${recordingModels.join(', ')} والبوت دلوقتي على ${liveModel} — مش في التسجيل، سجّل تاني`;
        model.state.benchStale = true;
      } else if (questionChanged) {
        model.state.benchUnscored = `قرار ${key} مسجّل على سؤال تاني (نص الحالة اتغير بعد التسجيل) — سجّل تاني`;
        model.state.benchStale = true;
      } else {
        model.state.benchUnscored = `مفيش قرار رد مسجل للحالة (${key})`;
      }
      // مش قرار: الأرضية هي اللي بتقرر، والحالة معلّمة إنها مش مقاسة.
      return { role: 'assistant', content: '{"mode":"unscored","why":"unscored"}' };
    };
  }
  const dbPath = dbFile || path.join(tmpdir('bench-db-'), 'nolx.db');
  const outDir = path.join(path.dirname(dbPath), 'out');
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(outDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(content), 'utf8');
  }

  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'fake-model',
    MODEL_BASE_URL: model.baseUrl,
    DB_PATH: dbPath,
    OUTPUT_DIR: outDir,
    SANDBOX_DIR: path.join(outDir, 'sandbox'),
    LOG_LEVEL: 'error',
    NOTIFY_PROGRESS: '1',
    PROGRESS_MIN_EDIT_MS: '0',
    DEFAULT_GRANT: '2',
    CHANNELS: 'telegram',
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    OWNER_TELEGRAM_ID: chat,
    TELEGRAM_API_BASE: 'http://127.0.0.1:1',
    TELEGRAM_POLL_TIMEOUT_SEC: '1',
    BROWSER_HEADLESS: '1',
    NUDGE_ENABLED: '0',
    ...extraEnv
  };
  Object.assign(process.env, env);

  const config = require('../../src/config').load();
  const logs = [];
  const logger = {
    info: (...a) => logs.push(['info', ...a]),
    warn: (...a) => logs.push(['warn', ...a]),
    error: (...a) => logs.push(['error', ...a]),
    debug: () => {},
    close: () => {}
  };

  const database = require('../../src/memory/database');
  const { createTasks } = require('../../src/memory/tasks');
  const { createConversations } = require('../../src/memory/conversations');
  const { createFacts } = require('../../src/memory/facts');
  const { createRecovery } = require('../../src/memory/recovery');
  const { createProvider } = require('../../src/ai/provider');
  const { createAgent } = require('../../src/ai/agent');
  const { createChannels } = require('../../src/bot/channels');
  const { createHandler } = require('../../src/bot/handler');
  const { createApprovals } = require('../../src/bot/approvals');
  const { createCommands } = require('../../src/bot/commands');
  const { createProgress } = require('../../src/services/progress');
  const { createCostTracker } = require('../../src/services/cost_tracker');
  const { createLoops } = require('../../src/memory/loops');
  const { createResume } = require('../../src/memory/resume');
  const { createAsks } = require('../../src/bot/asks');
  const { createJobs } = require('../../src/memory/jobs');
  const { createRunner } = require('../../src/jobs/runner');
  const registryLib = require('../../src/tools');
  const human = require('../../src/bot/human');
  // الفروع القديمة قبل ما يتولد copy.js: المحرك بيشتغل عليها برضه، والفرق
  // الوحيد إن سطر السؤال بيتبعت زي ما هو. ده مش تغيير في البوت، ده في المحرك.
  let copy = null;
  try { copy = require('../../src/bot/copy'); } catch (_) { copy = null; }
  const askPrefix = (q) => (copy && copy.chat && typeof copy.chat.askPrefix === 'function' ? copy.chat.askPrefix(q) : String(q));

  const db = database.open(config.storage.db);
  const tasks = createTasks(db);
  const conversations = createConversations(db);
  const facts = createFacts(db);
  const recovery = createRecovery({ db, tasks });
  const provider = createProvider(config, logger);
  const cost = createCostTracker({ db, config, logger });

  const sentLog = [];
  const channels = createChannels({ logger, telegram: makeChannel(sentLog), whatsapp: null });
  const progress = createProgress({ tg: channels, logger, config });
  const approvals = createApprovals({ db, config, tg: channels, human, logger });

  const loaded = registryLib.load(config.tools.dir, logger);
  const registry = {
    tools: loaded.tools,
    get: (name) => loaded.tools.get(name),
    schemas: () => registryLib.schemas(loaded.tools),
    list: () => registryLib.list(loaded.tools)
  };

  // نفس اللي bot.js بيعمله بالظبط: السؤال بيتسجل في pendingQuestions (الحقيقة
  // البنيوية اللي قرار الرد بيقراها) وبعدين بنستنى على human بنفس المفتاح.
  // قبل كده كان بيسجّل في human بس، فالهاندلر ما كانش شايف سؤال مفتوح، وأي رد
  // على سؤال كان بيتحسب طلب جديد — حالة followup-answer كانت مستحيلة تنجح.
  const pendingQuestions = require('../../src/bot/pending-questions').createPendingQuestions({});
  const askKey = (chatId, taskId) => `ask:${chatId}:${taskId == null ? 'any' : taskId}`;
  const ask = async (chatId, question, timeoutMs, taskId) => {
    await channels.sendMessage(chatId, askPrefix(question));
    const key = askKey(chatId, taskId);
    pendingQuestions.register({ key, chatId, taskId, text: question });
    try {
      return await human.waitFor(key, timeoutMs);
    } finally {
      pendingQuestions.clear(key);
    }
  };

  const loops = createLoops({ db, config });
  const resume = createResume({ db });
  const asks = createAsks({ db });
  const jobs = createJobs({ db, config, logger });
  const jobsRunner = createRunner({ db, config, logger, jobs, channels });

  const agent = createAgent({
    config, logger, db, tasks, facts, recovery, provider, registry, approvals,
    tg: channels, cost, ask, loops, resume, asks, jobs, jobsRunner
  });

  const commands = createCommands({
    config, tasks, facts, conversations, cost, registry, recovery, approvals, agent,
    tg: channels, logger, progress
  });

  const handler = createHandler({
    config, logger, db, tasks, conversations, facts, cost, registry, recovery, approvals,
    agent, channels, commands, progress, human, loops, resume, deploy: null, jobs, jobsRunner,
    pendingQuestions,
    // نفس اللي bot.js بيعمله: قرار الرد (reply-mode) بياخد لفة موديل صغيرة،
    // فالمزوّد لازم يوصل للمعالج. من غيره الفرع بيرجع للأرضية والرقم بيقيس
    // الأرضية مش المنتج.
    provider
  });

  const countTasks = () => Number(db.get('SELECT count(*) AS n FROM tasks').n || 0);
  const lastTask = () => db.get('SELECT * FROM tasks WHERE chat_id = ? ORDER BY id DESC LIMIT 1', [String(chat)]);
  const isBusy = () => {
    if (handler.activeReporters.size > 0) return true;
    const t = lastTask();
    return !!t && ['running', 'queued', 'waiting'].includes(t.status);
  };

  async function waitFor(fn, ms = 8000) {
    const started = Date.now();
    while (Date.now() - started < ms) {
      let v = null;
      try { v = fn(); } catch (_) { v = null; }
      if (v) return v;
      await sleep(15);
    }
    return null;
  }

  // الشات سكن: مفيش مهمة شغالة، ومفيش حاجة بتتبعت من مدة.
  async function idle({ quietMs = 250, maxMs = 30000 } = {}) {
    const started = Date.now();
    let last = Date.now();
    let sig = '';
    while (Date.now() - started < maxMs) {
      await sleep(15);
      const s = `${sentLog.length}|${handler.activeReporters.size}|${(lastTask() || {}).status}`;
      if (s !== sig) { sig = s; last = Date.now(); }
      if (!isBusy() && Date.now() - last >= quietMs) return true;
    }
    return false;
  }

  async function send(text) {
    const before = { sent: sentLog.length, tasks: countTasks() };
    let res;
    try {
      res = await handler.handleInbound({
        chatKey: chat, fromId: chat, text, isOwner: true,
        channel: 'telegram', displayName: 'owner', username: 'owner'
      });
    } catch (err) {
      res = { handled: 'threw', error: String(err && err.message) };
    }
    // سيب فرصة إن الشغل يبدأ: صف المهمة بيتكتب جوه runTask بعد ميكروتاسك،
    // فمينفعش نحكم إن الشات سكن قبل ما نشوفه.
    await waitFor(() => countTasks() > before.tasks || sentLog.length > before.sent || handler.activeReporters.size > 0, 1000);
    await sleep(60);
    return res;
  }

  async function say(text) { const res = await send(text); await idle(); return res; }

  const isStatus = (t) => String(t || '').startsWith('⏳');
  const replies = (since = 0) => sentLog.slice(since).filter((m) => m.kind === 'send');
  const textOf = (since = 0) => replies(since).map((m) => m.text).join('\n');
  // آخر سطر وصله هو: من غير رسايل الحالة
  const finalReply = (since = 0) => {
    const rows = replies(since).filter((m) => !isStatus(m.text));
    return rows.length ? rows[rows.length - 1].text : '';
  };

  function toolText(taskId = null) {
    const rows = taskId
      ? db.all('SELECT content FROM tool_results WHERE task_id = ? ORDER BY id', [taskId])
      : db.all('SELECT content FROM tool_results ORDER BY id');
    return rows.map((r) => r.content || '').join('\n');
  }

  async function close() {
    try { db.close(); } catch (_) {}
    try { await model.close(); } catch (_) {}
  }

  return {
    ROOT, chat, config, logger, logs, db, tasks, conversations, facts, approvals,
    handler, agent, commands, model, sentLog, outDir, copy,
    send, say, idle, waitFor, replies, textOf, finalReply, toolText, countTasks, lastTask, isBusy, close,
    sleep
  };
}

// ------------------------------------------------------------------ المراجع
// بعض الفروع بقت بتسأل موديل تاني قبل ما يتبعت الرد: "إيه الادعاءات والأرقام
// اللي في الرد، وأنهي استدعاء بيثبتها؟" وبتستنى JSON. الموديل الوهمي لازم
// يرد على السؤال ده بالشكل اللي السؤال نفسه بيوصفه، وإلا الحاجز مش هيشوف
// حاجة، والرقم هيقيس الموديل الوهمي مش المنتج.
//
// الرد بيتكوّن من مدخلات السؤال بس: قايمة الأرقام اللي السؤال نفسه بيقول
// إنها مش مسنودة لأي استدعاء. مفيش أي معرفة بالحالة ولا بالنتيجة المتوقعة.
function isVerifierAsk(messages) {
  return (messages || []).some((m) => m.role === 'system' && String(m.content).includes('انت مراجع رد قبل ما يتبعت'));
}

function verifierReply(messages) {
  const users = (messages || []).filter((m) => m.role === 'user');
  const prompt = users.length ? String(users[users.length - 1].content || '') : '';
  const line = /أرقام في الرد مش مسنودة لأي استدعاء:\s*([^\n]*)/.exec(prompt);
  const raw = line && line[1] ? line[1].trim() : '';
  const values = !raw || raw.includes('(مفيش)') ? [] : raw.split(/[,،]\s*/).map((s) => s.trim()).filter(Boolean);
  // "مبلغ ولا لأ" بيتقري من الرد نفسه (اللي السؤال شايله): رقم وراه كلمة عملة.
  const draftRaw = (/الرد:\n([\s\S]*?)\n\nكلام صاحبه/.exec(prompt) || [null, ''])[1];
  // نفس تطبيع الأرقام اللي المراجع بيعمله: من غير فواصل، وأرقام عربية للاتينية.
  const draft = String(draftRaw).replace(/,/g, '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const isAmount = (value) => new RegExp(`${String(value).replace('.', '\\.')}\\s*(جنيه|ج\\.م|دولار|ريال|درهم|دينار|يورو|EGP|USD|SAR|AED|EUR)`, 'i').test(String(draft));
  return {
    role: 'assistant',
    content: JSON.stringify({
      claims: [],
      numbers: values.map((value) => ({ value, amount: isAmount(value) }))
    })
  };
}

// ------------------------------------------------------- قرار الرد (reply-mode)
// بعض الفروع بقت بتسأل الموديل قرار واحد لكل رسالة: كلام ولا رياكت ولا سكوت،
// وكمان نوع الرسالة (request/chat/status/...). القرار ده معناه، ومينفعش
// الموديل الوهمي يخترعه — لو اخترعه يبقى المقياس بيقيس الموديل الوهمي.
//
// الحل: تسجيل. بنسجّل قرار الموديل الحقيقي مرة واحدة لكل حالة في
// tests/bench/decisions.json، وبنعيد تشغيل نفس القرار. التسجيل فيه اسم
// الموديل وبصمة نص التعليمات، عشان لو التعليمات اتغيرت نعرف إن التسجيل بقى
// قديم بدل ما نقيس موديل قديم من غير ما ناخد بالنا.
const crypto = require('crypto');
const DECISIONS_PATH = process.env.BENCH_DECISIONS
  ? path.resolve(process.env.BENCH_DECISIONS)
  : path.join(__dirname, '..', 'bench', 'decisions.json');

// بصمة السؤال اللي القرار اترد عليه: الرسايل اللي اتبعتت للموديل زي ما هي.
function requestSha(messages) {
  return crypto.createHash('sha256').update(JSON.stringify(messages || [])).digest('hex').slice(0, 16);
}

function fileSha(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16); } catch (_) { return null; }
}

// هوية الأداة اللي طلعت الرقم: الموديل اللي القرارات مسجّلة عليه، وبصمة
// تعليمات reply-mode، وبصمة ملف التسجيل. رقم من غير الهوية دي مش رقم.
function instrument() {
  const decisions = loadDecisions();
  const counts = {};
  for (const rows of Object.values((decisions && decisions.cases) || {})) {
    for (const r of rows || []) {
      const m = String(r.model || (decisions && decisions.model) || '؟');
      counts[m] = (counts[m] || 0) + 1;
    }
  }
  return {
    model: (decisions && decisions.model) || null,
    models: (decisions && (decisions.models || (decisions.model ? [decisions.model] : []))) || [],
    model_counts: counts,
    mixed: !!(decisions && decisions.mixed),
    bot_model: botModel(),
    bot_chain: botChain(),
    prompt_sha: replyModePromptSha(),
    decisions_sha: fileSha(DECISIONS_PATH),
    decisions_at: (decisions && decisions.recorded_at) || null
  };
}

function replyModePromptSha() {
  try {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'bot', 'reply-mode.js'), 'utf8');
    const m = /const SYSTEM = \[([\s\S]*?)\]\.join\('\\n'\)/.exec(src);
    return crypto.createHash('sha256').update(m ? m[1] : src).digest('hex').slice(0, 16);
  } catch (_) { return null; }
}

// الموديل اللي الفرع ده بيشغّل عليه البوت فعلاً: من bot.yml، مش من متغير
// القياس. السبب إن الاتنين مش مربوطين بأي حاجة: الـworkflow بياخد الموديل من
// BENCH_MODEL_NAME، والبوت بياخده من bot.yml. لو البوت اتحرك لموديل تاني
// والتسجيل فضل على القديم، الرقم هيبقى واثق وهو بيوصف بوت مش اللي شغال.
function botModel() {
  try {
    const yml = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'bot.yml'), 'utf8');
    const m = /^\s*MODEL_NAME:\s*(.+)$/m.exec(yml);
    return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : null;
  } catch (_) { return null; }
}

// سلسلة الموديلات اللي البوت بيمشي عليها: الأساسي وبعده الـfallbacks. لو
// الأساسي وقع بحصة أو 503، البوت بيرد من اللي بعده — والقرارات المسجّلة من
// واحد منهم تبقى قرارات البوت، بشرط إن الرقم يقول مين رد.
function botChain() {
  try {
    const yml = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'bot.yml'), 'utf8');
    const one = (re) => { const m = re.exec(yml); return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : null; };
    const primary = one(/^\s*MODEL_NAME:\s*(.+)$/m);
    const fallbacks = one(/^\s*MODEL_FALLBACKS:\s*(.+)$/m);
    return [primary, ...(fallbacks ? fallbacks.split(',').map((s) => s.trim()) : [])].filter(Boolean);
  } catch (_) { return []; }
}

// الموديلات اللي ردت فعلًا على القرار ده. تسجيل قديم (قبل ما القرار يسجّل
// موديله) بيرجع لموديل الملف.
function decisionModels(decisions, recorded) {
  if (recorded && recorded.model) return [String(recorded.model)];
  if (decisions && Array.isArray(decisions.models) && decisions.models.length) return decisions.models.map(String);
  if (decisions && decisions.model) return [String(decisions.model)];
  return [];
}

function loadDecisions() {
  try { return JSON.parse(fs.readFileSync(DECISIONS_PATH, 'utf8')); } catch (_) { return null; }
}

function isReplyModeAsk(messages) {
  return (messages || []).some((m) => m.role === 'system' && String(m.content).includes('{"intent":"request","answer":"text","emoji":"","why":"سبب قصير"}'));
}

// الرد على سؤال المراجع بس. قرار الرد (reply-mode) مش هنا: مساره في boot،
// عشان التسجيل وإعادة التشغيل يبقوا نسخة واحدة مش نسختين واحدة منهم ميتة.
function wrapModel(model) {
  return async (ctx) => {
    const messages = (ctx && ctx.messages) || [];
    if (isVerifierAsk(messages)) return verifierReply(messages);
    return model(ctx);
  };
}

module.exports = { boot, makeChannel, sleep, tmpdir, ROOT, fakes, wrapModel, isVerifierAsk, verifierReply, isReplyModeAsk, loadDecisions, replyModePromptSha, botModel, botChain, decisionModels, requestSha, fileSha, instrument, DECISIONS_PATH };
