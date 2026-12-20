'use strict';
// عدّة الاختبارات الكبيرة. الهدف: كل اختبار يتحقق من سلوك حقيقي ممكن يحصل
// مع صاحب البوت — مش تكرار لنفس السطر.
//
// القاعدة: مفيش اختبار بيدّعي نجاح حاجة ما اتنفذتش. اللي محتاج شبكة أو
// متصفح بيتخطى وبيتكتب سببه، وكل اللي بيتحقق هنا بيشتغل على fakes محلية.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');

const results = [];
const queue = [];
let debugBag = [];

function tmpdir(prefix = 'nolx-suite-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function note(msg) {
  debugBag.push(String(msg));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// التسجيل بيحصل وقت التحميل، والتشغيل في الآخر — عشان كل ملف اختبار يبقى
// قايمة واضحة من غير async في المستوى الأعلى.
function test(name, fn, opts = {}) {
  queue.push({ name, fn, opts });
}

async function runOne({ name, fn, opts }) {
  debugBag = [];
  if (opts.skip) {
    results.push({ name, status: 'SKIP', note: opts.reason, area: opts.area });
    console.log(`SKIP  ${name} — ${opts.reason}`);
    return;
  }
  const started = Date.now();
  try {
    await fn();
    results.push({ name, status: 'PASS', ms: Date.now() - started, area: opts.area });
    console.log(`PASS  ${name} (${Date.now() - started}ms)`);
  } catch (err) {
    const extra = debugBag.length ? ' || ' + debugBag.join(' || ') : '';
    const noteText = (err && err.message ? err.message : String(err)) + extra;
    results.push({ name, status: 'FAIL', note: noteText, defect: opts.defect || null, area: opts.area });
    console.log(`FAIL  ${name} — ${noteText}${opts.defect ? ` [عيب في الكود: ${opts.defect}]` : ''}`);
  }
}

async function runQueue() {
  for (const item of queue) await runOne(item);
  return summary();
}

function summary() {
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  return { total: results.length, pass, fail, skip, results };
}

// ---------------------------------------------------------------- الإعدادات
// كل اختبار بياخد مجلد مؤقت خاص بيه، فمفيش حالة بتتسرّب من اختبار للتاني.
function makeConfig(overrides = {}) {
  const dir = overrides.__dir || tmpdir('nolx-cfg-');
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    OWNER_TELEGRAM_ID: '111',
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'fake-model',
    MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
    LOG_LEVEL: 'error',
    NOTIFY_PROGRESS: '0',
    DEFAULT_GRANT: '2',
    DB_PATH: path.join(dir, 'agent.db'),
    LOG_DIR: path.join(dir, 'logs'),
    OUTPUT_DIR: path.join(dir, 'output'),
    SANDBOX_DIR: path.join(dir, 'output', 'sandbox'),
    BROWSER_SESSIONS_DIR: path.join(dir, 'profiles'),
    WA_AUTH_DIR: path.join(dir, 'wa-auth'),
    ENV_FILE: path.join(dir, 'no-such.env'),
    ...(overrides.env || {})
  };
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const config = require('../../src/config').load();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (overrides.patch) deepMerge(config, overrides.patch);
  config.__dir = dir;
  return config;
}

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  for (const [k, v] of Object.entries(extra)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}

function quietLogger() {
  const noop = () => {};
  return { info: noop, warn: noop, error: noop, debug: noop, close: noop, child: () => quietLogger() };
}

// ---------------------------------------------------------------- القنوات
// قناة وهمية بتسجل كل حاجة بتتبعت. من غير أي شبكة.
function fakeChannels({ buttons = true } = {}) {
  const sent = [];
  const edits = [];
  const deleted = [];
  const photos = [];
  const documents = [];
  const actions = [];
  const api = {
    sent, edits, deleted, photos, documents, actions,
    supportsButtons: () => buttons,
    supportsInlineButtons: buttons,
    channelOf: (k) => (String(k).startsWith('wa:') ? 'whatsapp' : 'telegram'),
    isAvailable: () => true,
    async sendMessage(chatId, text, extra = {}) {
      sent.push({ chatId: String(chatId), text: String(text), extra, at: Date.now() });
      return { message_id: sent.length, chat: { id: chatId }, text };
    },
    async editMessage(chatId, messageId, text) {
      edits.push({ chatId: String(chatId), messageId, text: String(text) });
      return { message_id: messageId, text };
    },
    async deleteMessage(chatId, messageId) {
      deleted.push({ chatId: String(chatId), messageId });
      return true;
    },
    async sendChatAction(chatId, action = 'typing') {
      actions.push({ chatId: String(chatId), action });
      return true;
    },
    async sendPhoto(chatId, file, caption) {
      photos.push({ chatId: String(chatId), file, caption });
      return { ok: true };
    },
    async sendDocument(chatId, file, caption) {
      documents.push({ chatId: String(chatId), file, caption });
      return { ok: true };
    },
    async answerCallback(id, text) {
      return { ok: true, id, text };
    },
    texts() {
      return sent.map((s) => s.text);
    },
    last() {
      return sent.length ? sent[sent.length - 1].text : null;
    },
    allText() {
      return sent.map((s) => s.text).join('\n---\n');
    },
    reset() {
      sent.length = 0; edits.length = 0; deleted.length = 0;
      photos.length = 0; documents.length = 0; actions.length = 0;
    }
  };
  return api;
}

// ---------------------------------------------------------------- بوت كامل
// بوت كامل في الذاكرة: نفس الوحدات الحقيقية، وقناة وهمية، ووكيل بسيط
// (أو وكيل حقيقي لو الاختبار محتاج الحلقة كلها).
function buildBot(opts = {}) {
  const config = opts.config || makeConfig(opts.configOverrides || {});
  const logger = opts.logger || quietLogger();
  const database = require('../../src/memory/database');
  const { createTasks } = require('../../src/memory/tasks');
  const { createConversations } = require('../../src/memory/conversations');
  const { createFacts } = require('../../src/memory/facts');
  const { createRecovery } = require('../../src/memory/recovery');
  const { createLoops } = require('../../src/memory/loops');
  const { createResume } = require('../../src/memory/resume');
  const { createAsks } = require('../../src/bot/asks');
  const { createJobs } = require('../../src/memory/jobs');
  const { createApprovals } = require('../../src/bot/approvals');
  const { createCommands } = require('../../src/bot/commands');
  const { createHandler } = require('../../src/bot/handler');
  const { createCostTracker } = require('../../src/services/cost_tracker');
  const { createProgress } = require('../../src/services/progress');
  const human = require('../../src/bot/human');
  const registryLib = require('../../src/tools');

  const db = database.open(config.storage.db);
  const tasks = createTasks(db);
  const conversations = createConversations(db);
  const facts = createFacts(db);
  const recovery = createRecovery({ db, tasks });
  const loops = createLoops({ db, config });
  const resume = createResume({ db });
  const asks = createAsks({ db });
  const jobs = createJobs({ db, config, logger });
  const cost = createCostTracker({ db, config, logger });

  const channels = opts.channels || fakeChannels({ buttons: opts.buttons !== false });
  const approvals = createApprovals({ db, config, tg: channels, human, logger });
  const loaded = registryLib.load(config.tools.dir, null);
  const registry = {
    tools: loaded.tools,
    get: (n) => loaded.tools.get(n),
    schemas: () => registryLib.schemas(loaded.tools),
    list: () => registryLib.list(loaded.tools)
  };

  const agentRuns = [];
  const agent = opts.agent || {
    async run({ task }) {
      return { text: 'تم.', status: 'done', taskId: task.id };
    }
  };
  const wrappedAgent = {
    async run(args) {
      if (!opts.agent) agentRuns.push({ taskId: args.task.id, chatId: String(args.chatId), userText: args.userText, casual: !!args.casual });
      return agent.run(args);
    },
    executeTool: agent.executeTool
  };

  const progressBegins = [];
  const progress = {
    begin(chatId, o) {
      progressBegins.push(String(chatId));
      return {
        async status() {},
        async finish(text) {
          const body = String(text == null ? '' : text);
          if (body.trim()) await channels.sendMessage(chatId, body);
        },
        get closed() { return true; }
      };
    }
  };

  const askAnswers = [];
  const ask = async (chatId, question, timeoutMs) => {
    askAnswers.push({ chatId: String(chatId), question, timeoutMs });
    return { ok: false, reason: 'timeout' };
  };

  const commands = createCommands({
    config, tasks, facts, conversations, cost, registry, recovery, approvals,
    agent: wrappedAgent, tg: channels, logger, progress
  });

  const jobsRunner = opts.jobsRunner || { tick() { return { started: 0, resumed: 0 }; }, start() {}, stop() {} };

  function makeHandler(agentImpl) {
    return createHandler({
      config, logger, db, tasks, conversations, facts, cost, registry, recovery,
      approvals, agent: agentImpl, channels, commands, progress, human,
      loops, resume, deploy: opts.deploy || null, jobs, jobsRunner
    });
  }
  const handler = makeHandler(wrappedAgent);

  return {
    config, db, logger, tasks, conversations, facts, recovery, loops, resume, asks, jobs, cost,
    channels, approvals, registry, agent: wrappedAgent, commands, handler, jobsRunner,
    agentRuns, progressBegins, askAnswers, human,
    // اختبارات الشغل الحقيقي بتحتاج الهاندلر يمشي على الوكيل الحقيقي مش الوهمي
    setAgent(agentImpl) { this.handler = makeHandler(agentImpl); },
    close() { try { db.close(); } catch (_) {} }
  };
}

// ---------------------------------------------------------------- سياق أداة
// سياق أدوات مصغّر: مهمة حقيقية في قاعدة حقيقية، وكل اللي الأداة بتحتاجه.
function toolCtx(bot, { taskId = null, chatId = '111', args = {}, config = null } = {}) {
  const cfg = config || bot.config;
  const task = taskId ? bot.tasks.get(taskId) : bot.tasks.create({
    chatId, objective: 'اختبار أداة', grantLevel: cfg.permissions.defaultGrant, maxMinutes: cfg.limits.maxMinutes
  });
  return {
    config: cfg,
    logger: bot.logger,
    db: bot.db,
    tasks: bot.tasks,
    task,
    chatId,
    tg: bot.channels,
    facts: bot.facts,
    cost: bot.cost,
    ask: async () => ({ ok: true, value: 'رد' }),
    files: { outputDir: cfg.storage.output, sandboxDir: cfg.storage.sandbox },
    callId: 'call-test',
    stepIndex: 1,
    approval: { allowed: true, reason: 'within_grant', approvalId: null },
    loops: bot.loops,
    resume: bot.resume,
    asks: bot.asks,
    jobs: bot.jobs,
    jobsRunner: bot.jobsRunner
  };
}

function assertMatches(value, re, label) {
  assert.ok(re.test(String(value)), `${label || 'النص'}: مش مطابق لـ ${re} — القيمة: ${String(value).slice(0, 200)}`);
}

function assertNotMatches(value, re, label) {
  assert.ok(!re.test(String(value)), `${label || 'النص'}: فيه ${re} — القيمة: ${String(value).slice(0, 200)}`);
}

function assertIncludes(value, needle, label) {
  assert.ok(String(value).includes(needle), `${label || 'النص'}: مش فيه "${needle}" — القيمة: ${String(value).slice(0, 300)}`);
}


// ---------------------------------------------------------------- وكيل حقيقي
// وكيل كامل بحلقة الأدوات الحقيقية، وموديل وهمي بيرد بسكريبت محدّد.
// ده اللي بيخلي الاختبار يشوف اللي بيوصل لصاحب البوت فعلاً.
async function realAgent(bot, script) {
  const fakes = require('../fakes');
  const { createProvider } = require('../../src/ai/provider');
  const { createAgent } = require('../../src/ai/agent');
  const model = await fakes.startFakeModel(script);
  const config = { ...bot.config };
  config.model = { ...config.model, baseUrl: model.baseUrl, name: 'fake-model', apiKey: 'test-key', timeoutMs: 8000, fallbacks: [] };
  const provider = createProvider(config, bot.logger);
  const agent = createAgent({
    config, logger: bot.logger, db: bot.db, tasks: bot.tasks, facts: bot.facts,
    recovery: bot.recovery, provider, registry: bot.registry, approvals: bot.approvals,
    tg: bot.channels, cost: bot.cost, loops: bot.loops, resume: bot.resume, asks: bot.asks,
    jobs: bot.jobs, jobsRunner: bot.jobsRunner,
    ask: async (chatId, q) => { bot.askAnswers.push({ chatId, question: q }); return { ok: false, reason: 'timeout' }; }
  });
  bot.model = model;
  bot.provider = provider;
  bot.realAgent = agent;
  return agent;
}

module.exports = {
  ROOT, test, summary, runQueue, queue, results, tmpdir, sleep, note,
  makeConfig, deepMerge, quietLogger, fakeChannels, buildBot, toolCtx, realAgent,
  assertMatches, assertNotMatches, assertIncludes, assert
};
