'use strict';
// عدّة تشغيل المهام الصعبة: البوت الحقيقي (bot.js) على تليجرام وهمي وموديل وهمي،
// ومتصفح كروم حقيقي على صفحات عامة حقيقية.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const fakes = require('../fakes');

const ROOT = path.resolve(__dirname, '..', '..');
const OWNER = '111';

function tmpdir(prefix = 'hard-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function baseEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SYSTEMROOT: process.env.SYSTEMROOT || '',
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    OWNER_TELEGRAM_ID: OWNER,
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'fake-model',
    MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
    TELEGRAM_POLL_TIMEOUT_SEC: '1',
    TELEGRAM_API_BASE: 'http://127.0.0.1:1',
    LOG_LEVEL: 'info',
    NOTIFY_PROGRESS: '0',
    DEFAULT_GRANT: '2',
    BROWSER_HEADLESS: '1',
    BROWSER_CHANNEL: 'chromium',
    BROWSER_TIMEOUT_MS: '45000',
    SEARCH_PROVIDER: 'auto',
    NUDGE_ENABLED: '0',
    ...extra
  };
}

// ---------------------------------------------------------------- قوالب ردود
function toolCall(name, args, id = null) {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [{
      id: id || `call_${Math.random().toString(36).slice(2, 8)}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args || {}) }
    }]
  };
}

function say(content) {
  return { role: 'assistant', content };
}

function safeJson(s) {
  try { return JSON.parse(s || '{}'); } catch (_) { return {}; }
}

// سجل المكالمات من رسائل الموديل: الاسم والوسائط والنتيجة
function trace(messages) {
  const byId = new Map();
  const out = [];
  for (const m of messages) {
    if (m && m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) {
        const entry = { id: c.id, name: c.function && c.function.name, args: safeJson(c.function && c.function.arguments), result: null };
        byId.set(c.id, entry);
        out.push(entry);
      }
    } else if (m && m.role === 'tool') {
      const e = byId.get(m.tool_call_id);
      if (e) e.result = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    }
  }
  return out;
}

function lastResult(messages) {
  const t = trace(messages);
  return t.length ? String(t[t.length - 1].result || '') : '';
}

// ------------------------------------------------------------------ تشغيل بوت
// opts: { dir, tg, model, env } — لو dir موجود بنعيد استخدام نفس قاعدة البيانات
// (عشان اختبار القطع والاستكمال).
async function startBot(opts = {}) {
  const dir = opts.dir || tmpdir();
  const tg = opts.tg || await fakes.startFakeTelegram();
  const model = opts.model || await fakes.startFakeModel([say('جاهز.')]);
  const env = baseEnv({
    TELEGRAM_API_BASE: tg.apiBase,
    MODEL_BASE_URL: model.baseUrl,
    DB_PATH: path.join(dir, 'agent.db'),
    OUTPUT_DIR: path.join(dir, 'output'),
    LOG_DIR: path.join(dir, 'logs'),
    BROWSER_SESSIONS_DIR: path.join(dir, 'profiles'),
    ...(opts.env || {})
  });
  const child = spawn(process.execPath, ['bot.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { err += d.toString(); });
  const baseline = tg.state.getUpdatesCalls;
  const ready = new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (child.exitCode !== null) {
        clearInterval(tick);
        return reject(new Error(`البوت قفل بدري (code ${child.exitCode}). stdout: ${out.slice(-800)} stderr: ${err.slice(-800)}`));
      }
      if (tg.state.getUpdatesCalls > baseline) { clearInterval(tick); resolve(); }
      else if (Date.now() - started > 20000) {
        clearInterval(tick);
        reject(new Error(`البوت مقلعش. stdout: ${out.slice(-800)} stderr: ${err.slice(-800)}`));
      }
    }, 40);
  });

  const api = {
    dir,
    tg,
    model,
    child,
    ready,
    env,
    dbFile: env.DB_PATH,
    outputDir: env.OUTPUT_DIR,
    logDir: env.LOG_DIR,
    stdout: () => out,
    stderr: () => err,
    logTail: (n = 200) => {
      try {
        const files = fs.readdirSync(env.LOG_DIR).filter((f) => f.endsWith('.log'));
        if (!files.length) return '';
        const all = fs.readFileSync(path.join(env.LOG_DIR, files[0]), 'utf8').split('\n');
        return all.slice(-n).join('\n');
      } catch (_) { return ''; }
    },
    script: (fn) => { model.state.script = [fn]; model.state.served = 0; },
    // إرسال رسالة من صاحب البوت وانتظار أول رد جديد
    ask: async (text, { timeoutMs = 60000, match = null } = {}) => {
      const before = tg.state.sent.length;
      tg.pushMessage(text);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const fresh = tg.state.sent.slice(before);
        const hit = match ? fresh.find(match) : fresh[0];
        if (hit) return { text: String(hit.text || ''), raw: hit, all: fresh };
        await sleep(100);
      }
      throw new Error(`مفيش رد على "${text}" خلال ${timeoutMs}ms`);
    },
    push: (text) => tg.pushMessage(text),
    waitFor: async (predicate, timeoutMs = 30000) => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const hit = tg.state.sent.find(predicate);
        if (hit) return hit;
        await sleep(100);
      }
      throw new Error('مفيش رسالة مطابقة');
    },
    sendsSince: (n) => tg.state.sent.slice(n),
    // آخر طلب موافقة اتبعت: أزراره ورقمه
    lastApproval: () => {
      for (let i = tg.state.sent.length - 1; i >= 0; i--) {
        const m = tg.state.sent[i];
        const kb = m.reply_markup && m.reply_markup.inline_keyboard;
        if (!kb || !kb[0] || !kb[0][0]) continue;
        const data = String(kb[0][0].callback_data || '');
        if (!data.startsWith('ap:')) continue;
        return { index: i, text: m.text, id: Number(data.split(':')[1]), yes: data, no: kb[0][1] && kb[0][1].callback_data };
      }
      return null;
    },
    clickApproval: (yes = true) => {
      const ap = api.lastApproval();
      if (!ap) throw new Error('مفيش طلب موافقة مفتوح');
      tg.pushCallback(yes ? ap.yes : ap.no);
      return ap;
    },
    stop: async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await Promise.race([
          new Promise((r) => child.on('exit', r)),
          sleep(5000).then(() => { try { child.kill('SIGKILL'); } catch (_) {} })
        ]);
      }
      try { await tg.close(); } catch (_) {}
      try { await model.close(); } catch (_) {}
    },
    // إيقاف العملية زي قطع الكهرباء، من غير تصفير حالة
    kill: async () => {
      try { child.kill('SIGKILL'); } catch (_) {}
      await sleep(300);
    },
    // صفوف الحالة (بعد إيقاف البوت)
    rows: (sql, params = []) => {
      const database = require('../../src/memory/database');
      const db = database.open(env.DB_PATH);
      try { return db.all(sql, params); } finally { db.close(); }
    }
  };
  await ready;
  return api;
}

// صورة للصفحة وقت الفشل: ملف لوحده لكل فشل.
async function shoot(url, file) {
  const { chromium } = require('playwright');
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.join(os.tmpdir(), 'shot-' + Date.now()), { headless: true, locale: 'ar-EG', timezoneId: 'Africa/Cairo' });
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: file, fullPage: false });
    return file;
  } finally {
    await ctx.close().catch(() => {});
  }
}

module.exports = { startBot, toolCall, say, trace, lastResult, sleep, tmpdir, ROOT, OWNER, shoot };
