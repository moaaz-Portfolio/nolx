'use strict';
// إعادة تشغيل رسايل صاحب البوت الحقيقية على البوت الحقيقي.
//
// القناة وهمية (بنسجل كل حاجة بتتبعت)، والموديل وهمي (ردود ثابتة)، لكن كل
// الطبقات اللي بتاخد القرار هي الحقيقية: الحواجز، الأوامر، الطابور، بوابة
// الموافقة، رسالة الحالة، والرد النهائي.
//
//   node tests/replay.js                       # كل الرسايل في الـfixture
//   node tests/replay.js --from 0 --to 60      # شريحة
//   node tests/replay.js --out /tmp/replay.json
//
// النتيجة: سطر لكل رسالة (القرار، الردود، الوقت)، وفي الآخر ملخص.
// ملف JSON فيه نفس الحاجة لو حبيت تحلله.
const fs = require('fs');
const os = require('os');
const path = require('path');
const fakes = require('./fakes');

const ROOT = path.resolve(__dirname, '..');
const CHAT = '111';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpdir = (p = 'replay-') => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ردود الموديل الوهمي. ثابتة بالقصد: إحنا بنحكم على قرار البوت وكلامه هو،
// مش على صياغة موديل مش موجود.
const STUB = {
  casual: 'تمام، معاك.',
  task: 'استلمت طلبك وهبدأ فيه.'
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = val;
  }
  return out;
}

// قناة وهمية: نفس الواجهة اللي channels/progress/approvals بينادوا بيها.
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
    editMessage: async (chatId, id, text) => { log.push({ kind: 'edit', chatId, id, text: String(text), at: Date.now() }); return { ok: true }; },
    deleteMessage: async (chatId, id) => { log.push({ kind: 'delete', chatId, id, at: Date.now() }); return { ok: true }; },
    sendChatAction: async () => ({ ok: true }),
    sendPhoto: async (chatId, file, caption) => { log.push({ kind: 'photo', chatId, text: String(caption || ''), at: Date.now() }); return { ok: true }; },
    sendDocument: async (chatId, file, caption) => { log.push({ kind: 'document', chatId, text: String(caption || ''), at: Date.now() }); return { ok: true }; },
    answerCallback: async () => ({ ok: true })
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixturePath = args.fixture || path.join(__dirname, 'fixtures', 'replay', 'messages.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const from = args.from === undefined ? 0 : Number(args.from);
  const to = args.to === undefined ? fixture.length : Number(args.to);
  const slice = fixture.slice(from, to);
  const gapMs = Number(args.gap === undefined ? 150 : args.gap);
  const casualMs = Number(args['casual-ms'] === undefined ? 400 : args['casual-ms']);
  const taskMs = Number(args['task-ms'] === undefined ? 1200 : args['task-ms']);
  const quietMs = Number(args.quiet === undefined ? 120 : args.quiet);

  // موديل وهمي متوافق مع OpenAI: بيرد بسطر ثابت، وبياخد وقت حقيقي عشان
  // الشات يتصرف زي ما بيتصرف مع موديل بطيء.
  const model = await fakes.startFakeModel([async ({ messages }) => {
    const casual = (messages || []).some((m) => m.role === 'system' && String(m.content).includes('كلام عادي مش مهمة'));
    await sleep(casual ? casualMs : taskMs);
    return { role: 'assistant', content: casual ? STUB.casual : STUB.task };
  }]);

  const dbFile = args.db || path.join(tmpdir('replay-db-'), 'nolx.db');
  const outDir = path.join(path.dirname(dbFile), 'out');
  Object.assign(process.env, {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'fake-model',
    MODEL_BASE_URL: model.baseUrl,
    DB_PATH: dbFile,
    OUTPUT_DIR: outDir,
    LOG_LEVEL: 'error',
    NOTIFY_PROGRESS: '1',
    PROGRESS_MIN_EDIT_MS: '0',
    DEFAULT_GRANT: '2',
    CHANNELS: 'telegram',
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    OWNER_TELEGRAM_ID: CHAT,
    TELEGRAM_API_BASE: 'http://127.0.0.1:1',
    TELEGRAM_POLL_TIMEOUT_SEC: '1',
    BROWSER_HEADLESS: '1'
  });

  const config = require('../src/config').load();
  const logs = [];
  const logger = {
    info: (...a) => logs.push(['info', ...a]),
    warn: (...a) => logs.push(['warn', ...a]),
    error: (...a) => logs.push(['error', ...a]),
    debug: () => {},
    close: () => {}
  };

  const database = require('../src/memory/database');
  const { createTasks } = require('../src/memory/tasks');
  const { createConversations } = require('../src/memory/conversations');
  const { createFacts } = require('../src/memory/facts');
  const { createRecovery } = require('../src/memory/recovery');
  const { createProvider } = require('../src/ai/provider');
  const { createAgent } = require('../src/ai/agent');
  const { createChannels } = require('../src/bot/channels');
  const { createHandler } = require('../src/bot/handler');
  const { createApprovals } = require('../src/bot/approvals');
  const { createCommands } = require('../src/bot/commands');
  const { createProgress } = require('../src/services/progress');
  const { createCostTracker } = require('../src/services/cost_tracker');
  const { createLoops } = require('../src/memory/loops');
  const { createResume } = require('../src/memory/resume');
  const { createAsks } = require('../src/bot/asks');
  const { createJobs } = require('../src/memory/jobs');
  const { createRunner } = require('../src/jobs/runner');
  const registryLib = require('../src/tools');
  const human = require('../src/bot/human');
  const copy = require('../src/bot/copy');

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

  const ask = async (chatId, question, timeoutMs) => {
    await channels.sendMessage(chatId, copy.chat.askPrefix(question));
    return human.waitFor(`ask:${chatId}`, timeoutMs);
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
    agent, channels, commands, progress, human, loops, resume, deploy: null, jobs, jobsRunner
  });

  // الشات بيسكن لما مفيش مهمة شغالة ومفيش حاجة بتتبعت
  async function settle(since) {
    const started = Date.now();
    let last = Date.now();
    let lastSize = -1;
    while (Date.now() - started < 25000) {
      await sleep(15);
      const size = sentLog.length + handler.activeReporters.size;
      if (size !== lastSize) { lastSize = size; last = Date.now(); }
      if (handler.activeReporters.size === 0 && Date.now() - last > quietMs) return;
    }
  }

  const records = [];
  for (let i = 0; i < slice.length; i++) {
    const msg = slice[i];
    if (i > 0) await sleep(gapMs);
    const modelBefore = model.state.requests.length;
    const logBefore = sentLog.length;
    const t0 = Date.now();
    let res = {};
    try {
      res = await handler.handleInbound({
        chatKey: CHAT,
        fromId: CHAT,
        text: msg.text,
        isOwner: true,
        channel: 'telegram',
        displayName: 'owner',
        username: 'owner'
      });
    } catch (err) {
      res = { handled: 'threw', error: String(err && err.message) };
    }
    await settle(t0);

    const out = sentLog.slice(logBefore);
    const modelCalls = model.state.requests.length - modelBefore;
    const casualToModel = model.state.requests.slice(modelBefore).some((r) => (r.messages || []).some(
      (m) => m.role === 'system' && String(m.content).includes('كلام عادي مش مهمة')
    ));
    const lastTask = db.get('SELECT id, objective, status FROM tasks WHERE chat_id = ? ORDER BY id DESC LIMIT 1', [CHAT]);
    const taskNow = lastTask && out.length && (res.handled === 'task' || res.handled === 'job_answer') ? lastTask : null;

    const replies = out.map((o) => {
      const text = String(o.text || '');
      let kind = 'bot';
      if (o.kind !== 'send') kind = o.kind;
      else if (text.startsWith('⏳')) kind = 'status';
      else if (text === STUB.casual || text === STUB.task) kind = 'model';
      return { kind, text, ms: o.at - t0 };
    });

    // آخر رسايل من الشات اللي اتدييت للموديل في الطلب الأخير
    const lastReq = model.state.requests[model.state.requests.length - 1];
    const history = lastReq ? (lastReq.messages || []).filter((m) => m.role !== 'system').length : 0;

    const rec = {
      i: from + i,
      day: msg.day,
      time: msg.time,
      text: msg.text,
      redacted: msg.redacted || [],
      handled: res.handled || 'none',
      history,
      extra: { cancelled: res.cancelled, command: res.command, taskId: res.taskId, decision: res.decision, approvalId: res.approvalId },
      modelCalls,
      casualToModel,
      task: taskNow ? { id: taskNow.id, objective: taskNow.objective, status: taskNow.status } : null,
      replies,
      ms: out.length ? out[out.length - 1].at - t0 : null
    };
    records.push(rec);

    // سطر واحد للقراية
    const verdict = rec.task ? `${rec.casualToModel ? 'casual' : 'task'}#${rec.task.id}` : rec.handled;
    const first = replies.find((r) => r.kind !== 'status');
    const head = `#${String(rec.i).padStart(3, '0')} ${msg.day} ${msg.time} [${verdict}] ${rec.ms === null ? '-' : (rec.ms / 1000).toFixed(1) + 's'}`;
    console.log(`${head} | ${String(msg.text).replace(/\n/g, ' ⏎ ').slice(0, 160)}`);
    for (const r of replies) {
      console.log(`      ${r.kind} ${(r.ms / 1000).toFixed(1)}s: ${String(r.text).replace(/\n/g, ' ⏎ ').slice(0, 220)}`);
    }
    if (!replies.length) console.log('      (مفيش أي حاجة اتبعتت)');
  }

  // الملخص
  const byHandled = {};
  for (const r of records) byHandled[r.handled] = (byHandled[r.handled] || 0) + 1;
  const withTask = records.filter((r) => r.task).length;
  const silent = records.filter((r) => !r.replies.length).length;
  const times = records.filter((r) => r.ms !== null).map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p) => (times.length ? times[Math.min(times.length - 1, Math.floor(times.length * p))] : 0);
  const errors = logs.filter((l) => l[0] === 'error').length;
  const warnings = logs.filter((l) => l[0] === 'warn').length;

  console.log('\n=== ملخص ===');
  console.log(`رسايل: ${records.length} — منها ${withTask} عملت مهمة، ${silent} مردّتش بحاجة.`);
  console.log(`القرارات: ${JSON.stringify(byHandled)}`);
  console.log(`الوقت لحد آخر رد: متوسط ${Math.round(times.reduce((a, b) => a + b, 0) / (times.length || 1))}ms، وسيط ${pct(0.5)}ms، ٩٠٪ ${pct(0.9)}ms، أطول ${pct(1)}ms`);
  console.log(`لوج: ${errors} error، ${warnings} warn`);

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify({ records, summary: { byHandled, withTask, silent } }, null, 1));
    console.log(`اتكتب: ${args.out}`);
  }
  db.close();
  await model.close();
}

main().catch((err) => { console.error('الريبلاي وقع:', err && (err.stack || err)); process.exit(1); });
