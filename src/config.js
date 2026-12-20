'use strict';
// كل الإعدادات من .env (أو متغيرات البيئة). مفيش أي مفتاح مكتوب في الكود.
const fs = require('fs');
const path = require('path');
const gemini = require('./ai/gemini');

const ROOT = path.resolve(__dirname, '..');

function parseEnvFile(text) {
  const out = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.length > 1 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadEnvFile() {
  const file = process.env.ENV_FILE || path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  const parsed = parseEnvFile(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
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

// أسعار DeepSeek الرسمية، مقروءة من صفحة الأسعار في 19 ديسمبر 2026.
// سعر الوحدة: دولار لكل مليون توكن.
const PRICING = {
  source: 'https://api-docs.deepseek.com/quick_start/pricing',
  checkedAt: '2026-12-19',
  currency: 'USD',
  // أسعار Gemini 4 (Helium) من توثيق جوجل: مش بالذروة وغير الذروة زي DeepSeek،
  // بس بمستوي خدمة (standard/batch/flex/priority) وبتير (مجاني/مدفوع).
  // التفاصيل في src/ai/gemini.js.
  gemini: gemini.PRICING,
  models: {
    'deepseek-flash': {
      peak: { cacheHit: 0.006, input: 0.30, output: 1.20 },
      offPeak: { cacheHit: 0.003, input: 0.15, output: 0.60 }
    },
    'deepseek-v4-pro': {
      peak: { cacheHit: 0.044, input: 1.32, output: 3.96 },
      offPeak: { cacheHit: 0.022, input: 0.66, output: 1.98 }
    }
  },
  perRequest: { search: 0.00075, fetch: 0.00075 }
};

// ساعات الذروة بتوقيت UTC: 01:00-04:00 و 06:00-10:00، من الاثنين للجمعة.
function isPeakUtc(date = new Date()) {
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = date.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

// القنوات: telegram | whatsapp | both. أي حاجة تانية = تليجرام بس، ومفيش تخمين.
function parseChannels(raw) {
  const v = String(raw || 'telegram').trim().toLowerCase();
  if (v === 'both') return { telegram: true, whatsapp: true, raw: v };
  if (v === 'whatsapp') return { telegram: false, whatsapp: true, raw: v };
  if (v === 'telegram' || v === '') return { telegram: true, whatsapp: false, raw: v || 'telegram' };
  return { telegram: true, whatsapp: false, raw: v, unknown: true };
}

// أرقام واتساب: أرقام دولية من غير + ولا مسافات. أي حاجة تانية بتتشال.
function parseNumbers(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.replace(/[^0-9]/g, ''))
    .filter(Boolean);
}

function load() {
  loadEnvFile();
  const env = process.env;

  const cfg = {
    root: ROOT,
    telegram: {
      token: env.TELEGRAM_BOT_TOKEN || '',
      ownerId: env.OWNER_TELEGRAM_ID ? String(env.OWNER_TELEGRAM_ID).trim() : '',
      apiBase: env.TELEGRAM_API_BASE || 'https://api.telegram.org',
      pollTimeoutSec: num(env.TELEGRAM_POLL_TIMEOUT_SEC, 25),
      maxMessagesPerMinute: num(env.TELEGRAM_RATE_LIMIT, 20)
    },
    channels: parseChannels(env.CHANNELS),
    whatsapp: {
      // مجلد الجلسة. لازم يتحفظ بين تشغيلات GitHub Actions وإلا الـQR بيتطلب كل مرة.
      authDir: path.resolve(ROOT, env.WA_AUTH_DIR || 'wa-auth'),
      // أرقام صاحب البوت. فاضية = قناة واتساب مش هتشتغل، وده عن قصد.
      ownerNumbers: parseNumbers(env.WA_OWNER_NUMBERS),
      // احتياطي: LID بتاع صاحب البوت، لو واتساب مش باعت الرقم في الرسالة.
      ownerLids: String(env.WA_OWNER_LIDS || '')
        .split(',')
        .map((s) => s.replace(/[^0-9]/g, ''))
        .filter(Boolean),
      // طريقة الربط: pairing = كود 8 حروف يتكتب على الموبايل (الافتراضي)،
      // qr = صورة تتلقط بالكاميرا.
      linkMode: String(env.WA_LINK_MODE || 'pairing').trim().toLowerCase() === 'qr' ? 'qr' : 'pairing',
      // صورة QR مبتتبعتش غير لما حد يطلبها بكلمة صريحة. الافتراضي: كود ربط،
      // ولو فشل بنقول بالكلام مش بنبعت صورة يمسحها.
      qrFallback: env.WA_QR_FALLBACK === '1',
      // رقم الحساب اللي البوت هيشتغل عليه (الرقم الاحتياطي) — بالكود الدولي، أرقام بس.
      pairNumber: String(env.WA_PAIR_NUMBER || '').replace(/[^0-9]/g, ''),
      // مش بنطلب كود جديد كل ما واتساب يبعت QR؛ الكود الواحد بيكفي دقيقتين.
      pairRetryMs: num(env.WA_PAIR_RETRY_MS, 90000),
      maxPairAttempts: num(env.WA_MAX_PAIR_ATTEMPTS, 3),
      // أقل مدة بين صورتين QR على تليجرام. واتساب بيجدد الكود كل شوية،
      // ومن غير الحد ده الشات بيغرق صور.
      qrMinIntervalMs: num(env.WA_QR_MIN_INTERVAL_MS, 45000),
      // لو مفيش مسح خلال المدة دي، القناة بتقفل بدل ما تفضل معلقة للأبد.
      pairTimeoutMs: num(env.WA_PAIR_TIMEOUT_MS, 600000),
      // مش بنلمس إشعارات الموبايل: البوت مش بيعلن إنه أونلاين.
      markOnline: env.WA_MARK_ONLINE === '1',
      // شات تليجرام اللي الـQR بيتبعت عليه. فاضي = OWNER_TELEGRAM_ID.
      qrChatId: String(env.WA_QR_CHAT_ID || '').trim(),
      // سقف إعادة المحاولة في التشغيل الواحد. رقم اتحظر قبل كده، فحلقة
      // إعادة اتصال لا نهائية هي أسرع طريق لحظر تاني.
      maxReconnects: num(env.WA_MAX_RECONNECTS, 4),
      connectTimeoutMs: num(env.WA_CONNECT_TIMEOUT_MS, 60000)
    },
    model: {
      // Gemini Helium على الواجهة المتوافقة مع OpenAI. أي مزود تاني بنفس الشكل:
      // بدّل العنوان واسم الموديل في .env وبس.
      baseUrl: env.MODEL_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: env.MODEL_API_KEY || '',
      name: env.MODEL_NAME || 'gemini-helium',
      // سلم موديلات: لو الأول خلصت حصته بنحول على اللي بعده بدل ما المهمة تفشل.
      // لو مش محدد وانت على Gemini، الافتراضي هو Flash-Lite: أرخص ومتاح على المجاني.
      fallbacks: (() => {
        const raw = String(env.MODEL_FALLBACKS || '').split(',').map((x) => x.trim()).filter(Boolean);
        if (raw.length) return raw;
        const name = env.MODEL_NAME || 'gemini-helium';
        return gemini.isGemini(name) && name !== 'gemini-3.5-flash-lite' ? ['gemini-3.5-flash-lite'] : [];
      })(),
      // مستوى التفكير. الحقل اللي بيتبعت للمزود هو reasoning_effort (اسم OpenAI)،
      // وقيمه على Helium: minimal/low/medium/high/xhigh. REASONING_EFFORT اسم قديم
      // بنقراه للتوافق مع .env اللي قبله.
      thinking: {
        level: String(env.THINKING_LEVEL || env.REASONING_EFFORT || 'high').trim().toLowerCase(),
        floor: String(env.THINKING_FLOOR || gemini.FLOOR).trim().toLowerCase(),
        // المستوى بيتحدد لكل مهمة، ومبيتغيرش في نصها: تغييره بيكسر الكاش
        // الضمني كله (100% من البريّفكس) وبيقطع thought_signature.
        perTask: true
      },
      // مجاني ولا مدفوع. بيأثر على حساب الفلوس بس (المجاني صفر، والمدفوع
      // بالأسعار الرسمية)، والاتنين بيتحسب لهم "سعر ظل" بالأسعار المدفوعة
      // عشان حد الصرف يبقى له معنى.
      tier: String(env.MODEL_TIER || 'free').trim().toLowerCase() === 'paid' ? 'paid' : 'free',
      // مستوى الخدمة: standard | batch | flex | priority. بيغيّر السعر.
      serviceTier: String(env.MODEL_SERVICE_TIER || 'standard').trim().toLowerCase(),
      temperature: num(env.MODEL_TEMPERATURE, 0.3),
      maxTokens: env.MODEL_MAX_TOKENS ? num(env.MODEL_MAX_TOKENS, null) : null,
      timeoutMs: num(env.MODEL_TIMEOUT_MS, 120000),
      extraBody: {}
    },
    search: {
      provider: env.SEARCH_PROVIDER || 'auto',
      count: num(env.SEARCH_COUNT, 5),
      deepseekBaseUrl: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      deepseekKey: env.DEEPSEEK_API_KEY || ''
    },
    credentials: {
      username: env.LOGIN_USERNAME || '',
      password: env.LOGIN_PASSWORD || '',
      // النطاقات المسموح فيها بالدخول التلقائي. فاضية = مفيش دخول تلقائي خالص.
      // من غير القايمة دي الباسورد ممكن يتكتب في صفحة مزيّفة أو بعد تحويل.
      origins: String(env.LOGIN_ORIGINS || '')
        .split(',')
        .map((o) => o.trim().replace(/\/+$/, ''))
        .filter(Boolean)
    },
    browser: {
      engine: env.BROWSER_ENGINE || 'patchright',
      channel: env.BROWSER_CHANNEL || 'chrome',
      headless: env.BROWSER_HEADLESS === '1',
      sessionsDir: env.BROWSER_SESSIONS_DIR || (process.platform === 'win32' && process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'DeepSeekAgent', 'profiles')
        : path.join(ROOT, 'profiles')),
      defaultSession: env.BROWSER_DEFAULT_SESSION || 'default',
      timeoutMs: num(env.BROWSER_TIMEOUT_MS, 45000),
      // وسائط إضافية للمتصفح. على السيرفر (Docker) لازم --no-sandbox.
      extraArgs: String(env.BROWSER_ARGS || '').split(',').map((a) => a.trim()).filter(Boolean),
      // aria = شجرة العناصر الحقيقية من Playwright (أسماء وأدوار مضبوطة).
      // dom = الطريقة القديمة. أي مشكلة في aria بترجع لـdom لوحدها.
      tree: env.BROWSER_TREE || 'aria',
      locale: env.BROWSER_LOCALE || 'ar-EG',
      timezoneId: env.BROWSER_TIMEZONE || 'Africa/Cairo',
      viewport: null
    },
    vision: {
      // صورة الصفحة للموديل. لو الموديل مش بيقبل صور، الكود بيكمّل نص لوحده.
      enabled: env.VISION_ENABLED !== '0',
      maxWidth: num(env.VISION_MAX_WIDTH, 1100),
      quality: num(env.VISION_QUALITY, 60)
    },
    security: {
      // فاضي = كل النطاقات مسموحة. أول ما تحدد نطاقات، البوت يرفض أي رابط برّاها.
      allowedHosts: (env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean)
    },
    permissions: {
      defaultGrant: num(env.DEFAULT_GRANT, 1),
      approvalTimeoutSec: num(env.APPROVAL_TIMEOUT_SEC, 180),
      askTimeoutSec: num(env.ASK_TIMEOUT_SEC, 300)
    },
    limits: {
      maxToolCalls: num(env.MAX_TOOL_CALLS, 20),
      maxSteps: num(env.MAX_STEPS, 40),
      maxMinutes: num(env.MAX_MINUTES, 15),
      maxRetriesPerMethod: num(env.MAX_RETRIES_PER_METHOD, 2),
      maxRetriesPerStep: num(env.MAX_RETRIES_PER_STEP, 6),
      maxSameCallRepeats: num(env.MAX_SAME_CALL_REPEATS, 2),
      toolTimeoutMs: num(env.TOOL_TIMEOUT_MS, 90000)
    },
    budget: {
      dailyUsd: num(env.DAILY_BUDGET_USD, 1),
      monthlyUsd: num(env.MONTHLY_BUDGET_USD, 10),
      alertAt: num(env.BUDGET_ALERT_AT, 0.8),
      // حد الصرف على المجاني: بنحسب نفس التوكنز بالأسعار المدفوعة (سعر ظل)
      // عشان الحساب يبقى رقم حقيقي، مش صفر. افتراضياً نفس حدود الفلوس.
      shadowDailyUsd: num(env.SHADOW_DAILY_BUDGET_USD, num(env.DAILY_BUDGET_USD, 1)),
      shadowMonthlyUsd: num(env.SHADOW_MONTHLY_BUDGET_USD, num(env.MONTHLY_BUDGET_USD, 10)),
      // سقوف غير الفلوس، عشان حد الصرف يعد على المجاني كمان. صفر = مقفول.
      // أرقام الخطة المجانية لموديل Helium مش منشورة في التوثيق: بتشوفها في
      // صفحة rate limits في AI Studio وتحطها هنا.
      dailyTokens: num(env.DAILY_TOKEN_LIMIT, 0),
      dailyRequests: num(env.DAILY_REQUEST_LIMIT, 0)
    },
    pricing: PRICING,
    storage: {
      db: path.resolve(ROOT, env.DB_PATH || 'storage/agent.db'),
      logs: path.resolve(ROOT, env.LOG_DIR || 'logs'),
      output: path.resolve(ROOT, env.OUTPUT_DIR || 'output'),
      sandbox: path.resolve(ROOT, env.SANDBOX_DIR || 'output/sandbox')
    },
    python: {
      enabled: env.PYTHON_ENABLED === '1',
      bin: env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
      timeoutMs: num(env.PYTHON_TIMEOUT_MS, 60000),
      maxOutputChars: num(env.PYTHON_MAX_OUTPUT, 8000)
    },
    // متابعة من البوت نفسه: رسالة واحدة في التشغيل، وبفترة طويلة بينها وبين اللي قبلها.
    nudge: {
      enabled: env.NUDGE_ENABLED !== '0',
      intervalMin: num(env.NUDGE_INTERVAL_MIN, 180),
      cooldownMin: num(env.NUDGE_COOLDOWN_MIN, 240),
      maxNudges: num(env.NUDGE_MAX, 2),
      ttlDays: num(env.NUDGE_TTL_DAYS, 7),
      // إمتى نرجع نفتح الكلام: المستعجل بعد ساعتين سكوت، والعادي بعد ٨
      resumeUrgentHours: num(env.NUDGE_RESUME_URGENT_HOURS, 2),
      resumeNormalHours: num(env.NUDGE_RESUME_NORMAL_HOURS, 8)
    },
    // الشغل الطويل: كل شغل بيمشي في عملية لوحدها، والجدول هو مصدر الحقيقة.
    jobs: {
      enabled: env.JOBS_ENABLED !== '0',
      // أقصى عدد شغل شغالين في نفس الوقت
      maxConcurrent: num(env.JOBS_MAX_CONCURRENT, 5),
      // سقف الخطوات وسقف الوقت لكل شغل
      maxSteps: num(env.JOBS_MAX_STEPS, 12),
      maxMinutes: num(env.JOBS_MAX_MINUTES, 180),
      // نبضة الشغل: أقل من كده يعني العملية ماتت والتشغيل الجاي بيكمّل
      heartbeatStaleMin: num(env.JOBS_HEARTBEAT_STALE_MIN, 5),
      // كل قد إيه نشوف الطابور
      tickSec: num(env.JOBS_TICK_SEC, 60)
    },
    // تشيك-إن بعد النشر: الكوميت اللي شغال، وملف فيه آخر الكوميتات
    deploy: {
      commit: String(env.GITHUB_SHA || '').trim(),
      logPath: path.resolve(ROOT, env.DEPLOY_LOG || 'deploy-log.txt')
    },
    shell: {
      enabled: env.SHELL_ENABLED === '1',
      timeoutMs: num(env.SHELL_TIMEOUT_MS, 30000),
      maxOutputChars: num(env.SHELL_MAX_OUTPUT, 4000),
      allowlist: (env.SHELL_ALLOWLIST || 'dir,echo,whoami,node --version,python --version,where').split(',').map((s) => s.trim()).filter(Boolean),
      // أوامر قراءة بحتة للتشخيص: بتتنفذ من غير موافقة، لأنها مش بتغيّر حاجة.
      // أي حاجة بتكتب أو تحذف أو تنزّل أو تروح الشبكة بتفضل محتاجة موافقة.
      readOnly: (env.SHELL_READONLY || 'free,df,du,ls,nproc,uname,uptime,ps')
        .split(',').map((s) => s.trim()).filter(Boolean)
    },
    tools: {
      dir: path.resolve(ROOT, env.TOOLS_DIR || 'src/tools')
    },
    progress: {
      // أقل مدة بين تعديلين على رسالة الحالة. أقل من كده التعديل بيتشال
      // عشان منغرقش تليجرام ونحافظ على آخر حالة مفيدة.
      minEditMs: num(env.PROGRESS_MIN_EDIT_MS, 1200)
    },
    logLevel: env.LOG_LEVEL || 'info',
    notifyProgress: env.NOTIFY_PROGRESS !== '0'
  };

  const configFile = process.env.CONFIG_FILE;
  if (configFile && fs.existsSync(configFile)) {
    deepMerge(cfg, JSON.parse(fs.readFileSync(configFile, 'utf8')));
  }

  // مسارات مطلقة دايماً
  cfg.storage.db = path.resolve(ROOT, cfg.storage.db);
  cfg.storage.logs = path.resolve(ROOT, cfg.storage.logs);
  cfg.storage.output = path.resolve(ROOT, cfg.storage.output);
  cfg.storage.sandbox = path.resolve(ROOT, cfg.storage.sandbox);
  cfg.browser.sessionsDir = path.resolve(ROOT, cfg.browser.sessionsDir);
  cfg.tools.dir = path.resolve(ROOT, cfg.tools.dir);
  cfg.whatsapp.authDir = path.resolve(ROOT, cfg.whatsapp.authDir);

  for (const dir of [path.dirname(cfg.storage.db), cfg.storage.logs, cfg.storage.output, cfg.storage.sandbox, cfg.browser.sessionsDir, cfg.whatsapp.authDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  cfg.isPeak = isPeakUtc;
  return cfg;
}

module.exports = { load, PRICING, isPeakUtc, parseEnvFile, parseChannels, parseNumbers, ROOT };
