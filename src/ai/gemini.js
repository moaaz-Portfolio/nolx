'use strict';
// كل حاجة عن موديلات Gemini 4 (Helium وأخواته) في مكان واحد: مستويات التفكير،
// وحدود الموديل، وأسعاره. الأرقام كلها من توثيق جوجل نفسه، مش من مدونات:
// - https://aistudio.google.com/docs/models/gemini-helium
// - https://aistudio.google.com/docs/whats-new-gemini-helium
// - https://aistudio.google.com/docs/thinking
// - https://aistudio.google.com/docs/openai        (الواجهة المتوافقة مع OpenAI)
// - https://aistudio.google.com/docs/document-processing
// - https://aistudio.google.com/docs/caching
// - https://docs.cloud.google.com/gemini/platform/models/guides/gemini-helium
//
// الفكرة: أي حد في الكود عايز يعرف "الموديل ده بياخد أنهي مستويات" أو "التوكن
// بكام" يسأل هنا، مش يكتب رقم في مكان تاني.

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'];

// المستويات اللي كل موديل بيقبلها فعلاً. المستوى الغلط بيرجع 400 من المزود،
// و"minimal" على هيدروجين/نيون/كاربون بترجع 400 صراحةً (توثيق openai.md).
const SUPPORTED = {
  'gemini-helium': ['minimal', 'low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
  'gemini-3.7-flash': ['low', 'medium', 'high'],
  'gemini-3.6-flash': ['minimal', 'low', 'medium', 'high'],
  'gemini-3.5-flash': ['minimal', 'low', 'medium', 'high'],
  'gemini-3.5-flash-lite': ['minimal', 'low', 'medium', 'high'],
  'gemini-3-flash-preview': ['minimal', 'low', 'medium', 'high'],
  'gemini-3.1-pro-preview': ['low', 'medium', 'high'],
  'gemini-3-pro-preview': ['low', 'high'],
  'gemini-2.5-pro': ['low', 'medium', 'high'],
  'gemini-2.5-flash': ['low', 'medium', 'high'],
  'gemini-2.5-flash-lite': ['low', 'medium', 'high']
};

// موديلات الجيل الرابع: سياق واحد مليون مشترك بين الدخل والتفكير والخرج،
// وسقف 65,536 توكن في الطلب الواحد (فوق كده = long decode بـbackground).
const LIMITS = {
  'gemini-helium': {
    contextWindow: 1048576,
    maxOutput: 65536,
    // مستندات: 50 ميجا للملف، 1,000 صفحة PDF، 2,000 صفحة Office.
    maxDocumentBytes: 50 * 1024 * 1024,
    maxPdfPages: 1000,
    maxOfficePages: 2000,
    // صورة الصفحة بتتحسب بالتوكن مش بالحجم: 288 DPI، والمقاس بيتحكم فيه
    // media_resolution. Helium بيرندر صفحة الصورة بس افتراضياً (من غير نص مستخرج).
    pageImageTokens: { low: 280, medium: 560, high: 1120 },
    // الكاش الضمني: بيشتغل لوحده على بريفكس 4,096 توكن أو أكتر، وبيخصم 95%.
    minCacheTokens: 4096,
    cacheDiscount: 0.95
  }
};

// الأسعار بالدولار لكل مليون توكن. مجاني = صفر، بس التوكنز بتتحسب برضه
// (سعر ظل) عشان حد الصرف يبقى له معنى على الخطة المجانية.
const PRICING = {
  'gemini-helium': {
    source: 'https://aistudio.google.com/docs/models/gemini-helium',
    checkedAt: '2026-12-20',
    tiers: {
      free: { input: 0, output: 0, cachedInput: 0 },
      paid: {
        standard: { input: 1.5, output: 7.5, cachedInput: 0.075 },
        batch: { input: 0.75, output: 3.75, cachedInput: 0.0375 },
        flex: { input: 0.75, output: 3.75, cachedInput: 0.0375 },
        priority: { input: 2.7, output: 13.5, cachedInput: 0.135 }
      }
    },
    // كل توكن بيتحسب، بما فيه توكنز التفكير (بتتسعّر بسعر الخرج).
    thinkingBilledAsOutput: true
  }
};

function name(model) {
  return String(model || '').trim().toLowerCase();
}

function isGemini(model) {
  return /^gemini-/.test(name(model));
}

// Gemini 4 (Helium وكل gemini-4-*): بيتجاهل temperature/top_p/top_k، وبيشارك
// سياق واحد بين الدخل والخرج.
function isGemini4(model) {
  const n = name(model);
  return n === 'gemini-helium' || n.startsWith('gemini-4-');
}

function levelsFor(model) {
  return SUPPORTED[name(model)] || null;
}

function supportsThinking(model) {
  return !!levelsFor(model);
}

function specFor(model) {
  return LIMITS[name(model)] || null;
}

function priceFor(model) {
  return PRICING[name(model)] || null;
}

// نزّل المستوى لأقرب مستوى أقل مدعوم. عمرنا ما بنرفع المستوى غصب عن الإعداد،
// ومبنبعتش مستوى الموديل مش بيقبله (ده 400 مش استنتاج).
function resolveLevel(model, requested) {
  const want = name(requested);
  if (!LEVELS.includes(want)) {
    return { level: null, send: false, reason: `مستوى مش معروف: ${requested || '(فاضي)'}` };
  }
  const ok = levelsFor(model);
  if (!ok) {
    return { level: null, send: false, reason: `${model} مش من موديلات Gemini اللي بتقبل reasoning_effort` };
  }
  if (ok.includes(want)) return { level: want, send: true, clamped: false };
  const wantIdx = LEVELS.indexOf(want);
  const lower = ok.filter((l) => LEVELS.indexOf(l) <= wantIdx);
  const pick = lower.length ? lower[lower.length - 1] : ok[0];
  return { level: pick, send: true, clamped: true, reason: `${model} مش بيقبل ${want} — هنبعت ${pick}` };
}

function rank(level) {
  return LEVELS.indexOf(name(level));
}

function atLeast(level, floor) {
  return rank(level) >= rank(floor) ? name(level) : name(floor);
}

// أرضية التفكير. أي مهمة بتستخدم أدوات أو بتقول معلومة عن الدنيا مش بتنزل
// تحت high: توثيق Helium بيقول ابدأ من high لمعظم الشغل، و"minimal" معرّفة
// كتفكير شبه مطفّي ومعاها تحذير صريح "اتأكد من الدقة قبل ما تنزل".
// التكلفة الحقيقية للنزول مش التوكنز: معلومة غلط بترجع لصاحبك.
const FLOOR = 'high';

// نوع المهمة → المستوى. اختيار واحد لكل مهمة، مش لكل خطوة.
// تغيير المستوى في نص الجلسة بيكسر الكاش الضمني بالكامل (توثيق caching:
// "Changing thinking_level mid-session → 100% of the prompt prefix")، وكمان
// بيقطع تسلسل thought_signature. فالمستوى بيتحدد مرة واحدة أول المهمة.
const TASK_LEVEL = {
  casual: 'low', // كلام عادي: مفيش أدوات ومفيش حقائق عن الدنيا
  extract: 'medium', // سحب بيانات من نص إحنا جبناه بنفسنا
  lookup: 'high',
  research: 'high',
  document: 'high',
  agent: 'high',
  hard: 'xhigh'
};

// المستويات اللي مبنختارهاش لوحدنا أبداً: minimal للتصنيف والتوجيه بكميات
// كبيرة، وإحنا مش بنعمل ده؛ وxhigh بيتطلب صراحةً.
const NEVER_AUTO = ['minimal'];

function chooseLevel({ kind = 'agent', hasTools = true, base = FLOOR, floor = FLOOR } = {}) {
  const k = TASK_LEVEL[kind] ? kind : 'agent';
  // كلام عادي من غير أدوات: مفيش ادعاء عن الدنيا، فمش محتاج تفكير غالي.
  if (k === 'casual' && !hasTools) return 'low';
  // base = مستوى الإعداد، وبيحكم الشغل العادي بس (agent). باقي الأنواع ليها
  // مستواها من الجدول، والأرضية بترفع أي حاجة بتستخدم أدوات.
  const mapped = k === 'agent' ? base : TASK_LEVEL[k];
  return atLeast(mapped, hasTools ? floor : 'low');
}

// وصف قصير للوج: بيظهر في /cost وفي اللوج عشان تعرف إيه اللي اشتغل فعلاً.
function describe(level) {
  const l = name(level);
  const notes = {
    minimal: 'أقل زمن رد، تفكير شبه مطفّي',
    low: 'سريع ورخيص',
    medium: 'متوازن',
    high: 'الافتراضي',
    xhigh: 'أعمق تفكير، أبطأ وأغلى'
  };
  return notes[l] ? `${l} (${notes[l]})` : l;
}

module.exports = {
  LEVELS, SUPPORTED, LIMITS, PRICING, FLOOR, TASK_LEVEL, NEVER_AUTO,
  isGemini, isGemini4, levelsFor, supportsThinking, specFor, priceFor,
  resolveLevel, chooseLevel, atLeast, rank, describe
};
