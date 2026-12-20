'use strict';
// حواجز الكلام: حاجتين مينفعش يوصلوا لصاحبك — تعليمات البوت نفسه، وإن البوت
// يرد على كلام عادي (لعبة، سلام، هزار) كأنه شغل.
//
// الحاجز مش بيعتمد على كلمات محفوظة بس: بيقارن الرد بالبرومبت الحقيقي اللي
// اتبعت في الجولة دي. أي جملة طويلة متطابقة معاه = تسريب.

// علامات صريحة. دي بتشتغل حتى لو البرومبت مش متاح (زي نص محفوظ في الشات).
const MARKERS = [
  /تعليمات\s*النظام/,
  /قواعد\s*شغلي/,
  /قواعد\s*الشغل\s*اللي/,
  /بداية\s*السيستم/,
  /system\s*prompt/i,
  /system\s*message/i,
  /البرومبت/,
  /prompt\s*السيستم/i
];

// كلمات الشغل الحقيقي. لو مفيش ولا واحدة فيهم، الرسالة بتتعامل على إنها كلام عادي.
const TASK_WORDS = /(ابحث|دور على|هات|جيب|نزّل|نزل|حمّل|حمل|اعمل|اعملي|سجّل|سجل|احجز|بعت|ابعت|لخّص|لخص|ترجم|اشرح|اكتب|راجع|قارن|حلّل|حلل|افتح|قوليلي عن|عايز اعرف|عايز أعرف|معلومات عن|رابط|لينك|سعر|بكام|إزاي|ازاي|طريقة|خطوات|احسب|خطة|تقرير|ايميل|إيميل|رسالة ل|search|find|book|order|download|summar)/i;

// كلام عادي: لعب، سلام، هزار، ردود قصيرة. ده مش شغل ومش محتاج أدوات.
const CASUAL = /^(x|o|×|او|أو|اكس|دوري|العب|العبي|لعبت|خد|خدت|كسبت|كسبان|خسرت|يلا|يلّا|تمام|ماشي|اه|أه|لأ|لا|ايوه|أيوه|هه+|هههه+|هاها+|hi|hey|hello|ok|okay|lol|nice|good|👍|🙂|😂|❤️|شكرا|شكراً|تسلم|صباح|مساء|ازيك|إزيك|عامل ايه|إيه الأخبار|اخبارك)[\s!؟?.,،…]*$/i;

// "كتبتها بالغلط"، "متجاهل"، "مش قاصد": دي مش طلب — دي سحب للرسالة اللي قبلها.
const MISTAKE = /(كتبته\s*ا?\s*بالغلط|كتبتها\s*بالغلط|بالغلط\s*خلاص|غلط\s*في\s*الكتابة|مش\s*قاصد|مقصدتش|متجاهل(ها|ه|وها)?|تجاهل(ها|ه)?|انسى\s*(الموضوع|الرسالة|الرساله)|انسي\s*(الموضوع|الرسالة|الرساله)|مقصودش|مش\s*ده\s*المقصود|الرسالة\s*دي\s*غلط|الرساله\s*دي\s*غلط)/i;

function isMistake(text) {
  return MISTAKE.test(String(text || ''));
}

// كلام عن قعدة/صحبة/جسد: البوت مساعد، مش رفيق. السطور دي مش بتتبعت لصاحبه.
const PERSONA_DRIFT = /(الكنبة|الصوفا|نقعد\s*مع\s*بعض|نتكلم\s*على\s*الكنبة|حضن|نشرب\s*شاي\s*مع\s*بعض|قعدة\s*مع\s*بعض|أنا\s*جنبك\s*على)/i;

function normalize(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function words(text) {
  return normalize(text).toLowerCase().split(' ').filter(Boolean);
}

// كل سلسلة متتالية من n كلمة في النص
function shingles(text, n) {
  const w = words(text);
  const out = new Set();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

// كام كلمة من الرد موجودة في البرومبت كسلسلة متتالية؟
function longestSharedRun(reply, prompt) {
  const r = words(reply);
  const p = new Set();
  const pw = words(prompt);
  for (let i = 0; i < pw.length; i++) p.add(pw[i]);
  let best = 0;
  let run = 0;
  const pset = shingles(prompt, 1);
  for (const w of r) {
    if (pset.has(w)) { run++; if (run > best) best = run; } else run = 0;
  }
  return best;
}

// أسطر البرومبت المميزة: بنشوف كام سلسلة من ٦ كلمات في الرد موجودة حرفياً في البرومبت
function sharedShingles(reply, prompt, n = 6) {
  const a = shingles(reply, n);
  if (!a.size) return 0;
  const b = shingles(prompt, n);
  let hits = 0;
  for (const s of a) if (b.has(s)) hits++;
  return hits / a.size;
}

function hasMarker(text) {
  return MARKERS.some((re) => re.test(String(text || '')));
}

// ملاحظة: الترقيم مش علامة تسريب. أي رد فيه قايمة مرقّمة (خطة، خطوات،
// ترتيب شغل) طبيعي ومينفعش يتقفل. الحاجز بيقف على العلامات الصريحة وعلى
// التطابق الحرفي مع البرومبت بس.
function looksNumbered() {
  return false;
}

// هل النص ده جزء من تعليمات البوت؟ بيرجع { leaked, reason }
function looksLikeInstructionDump(text, systemPrompt = '') {
  const t = String(text || '');
  if (!t.trim()) return { leaked: false, reason: null };
  if (hasMarker(t)) return { leaked: true, reason: 'marker' };
  // التطابق الحرفي مع البرومبت: نص الرد لازم يكون أكتره من البرومبت نفسه
  // عشان يتقفل. نص عادي فيه كلمة أو جملة مشتركة مش تسريب.
  if (systemPrompt) {
    const ratio = sharedShingles(t, systemPrompt, 6);
    if (ratio >= 0.5) return { leaked: true, reason: 'overlap:' + ratio.toFixed(2) };
  }
  return { leaked: false, reason: null };
}

// طلب بحث: لازم مصدر لكل معلومة. البحث من غير مصدر = كلام من الذاكرة.
const RESEARCH_ASK = /(ابحث|بحث\s*(معمق|عميق|سريع)|مصادر|أحدث|احدث|تريند|اتجاهات|إحصائيات|احصائيات|دراسة|دراسات|benchmark|survey|research|deep\s*search)/i;

function looksLikeResearch(text) {
  return RESEARCH_ASK.test(String(text || ''));
}

const NO_SOURCE_LINE = 'مفيش مصادر أقدر أتحقق منها، فمش هكتب بحث من دماغي. لو تحب أجرب بحث تاني قولي وأنا أحاول.';

// أرقام عربية -> لاتينية عشان نلاقي المبالغ بأي كتابة
function toLatinDigits(text) {
  return String(text == null ? '' : text).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

// كل المبالغ اللي في نص: ١٢٥٠ جنيه، 150 EGP، 3.5 دولار
const MONEY_RE = /(\d[\d.,]*)\s*(?:جنيه|ج\.م|جنية|ريال|درهم|دينار|دولار|يورو|EGP|USD|SAR|AED|EUR)/gi;

function moneyAmounts(text) {
  const t = toLatinDigits(text);
  const out = [];
  let m;
  MONEY_RE.lastIndex = 0;
  while ((m = MONEY_RE.exec(t))) out.push(String(m[1]).replace(/[.,]+$/, ''));
  return out;
}

// ادعاءات عن أحداث برّه البوت: "تم الإرسال"، "وصل الكود"، "تم التسجيل"، "مسحت".
// كل واحدة ليها كلمات تدل عليها في نتيجة أداة حقيقية. الادعاء من غير أداة
// رجّعت نفس المعنى = كلام من دماغ الموديل، مش حدث.
const CLAIM_RULES = [
  { kind: 'code', claim: /(تم\s*إرسال|اترسل|اتبعت|بعتنا|وصل)\s*(لك\s*)?(رمز|كود)|(رمز|كود)\s*(التحقق\s*)?(وصل|اترسل)/i, proof: /(code\s*(we\s*)?(sent|was sent|has been sent)|sent\s*(a\s*)?(code|verification)|verification\s*code|enter the code|رمز\s*التحقق|تم\s*إرسال\s*(رمز|كود)|اترسل\s*(رمز|كود)|otp)/i },
  { kind: 'sent', claim: /(تم\s*(الإرسال|الارسال)|اتبعت(ت)?\s*(الرسالة|الرساله|الإيميل|الايميل)?|بعتت\s*(الرسالة|الرساله|الإيميل|الايميل)|الرسالة\s*اتبعتت)/i, proof: /(sent|message_id|تم الإرسال|delivered|ok:\s*true)/i },
  { kind: 'signup', claim: /(تم\s*(إنشاء\s*الحساب|انشاء\s*الحساب|التسجيل)|اتسجلت|الحساب\s*اتعمل|اتعمل\s*الحساب)/i, proof: /(sign|register|welcome|dashboard|حساب)/i },
  { kind: 'delete', claim: /(تم\s*(الحذف|حذف)|مسحت|اتحذف|حذفت)/i, proof: /(delet|remove|حذف|اتحذف|مسحت)/i }
];

function claimsWithoutProof(draftText, toolText) {
  const draft = String(draftText || '');
  const tools = String(toolText || '');
  return CLAIM_RULES
    .filter((r) => r.claim.test(draft) && !r.proof.test(tools))
    .map((r) => r.kind);
}

// كل المحاولات فشلت والرد كان بيدّعي نتيجة برقم: ده اللي بيوصل لصاحبك بدالها.
const NO_EVIDENCE_LINE = 'مش قادر أوصل للمعلومة دي من مصدر، ومش هبعتلك أرقام من غير ما أتأكد منها. لو عندك لينك تاني أو تحب أجرب تاني قولي.';

// سؤال عن الحالة: "وصلت لفين"، "شغال على إيه"، "عملت إيه". ده مش طلب جديد،
// ده سؤال بيتجاوب من حالة الشغل الحالية على طول.
const STATUS_ASK = /(وصلت\s*(لفين|فين|لحد\s*فين)|شغال\s*(على|في|علي)\s*(ايه|إيه)|بتعمل\s*(ايه|إيه)|عملت\s*(ايه|إيه)|بقالك\s*(قد\s*ايه|قد\s*إيه|كام)|فاضل\s*(قد\s*ايه|قد\s*إيه)|خلصت\s*(ولا|لسه)|إيه\s*الأخبار|اخبار\s*ايه)/i;

function looksLikeStatusQuestion(text) {
  return STATUS_ASK.test(String(text || ''));
}

// كلام عادي مش محتاج أدوات: قصير ومفيهوش كلمة شغل.
// حاجات مينفعش تكون "كلام عادي" حتى لو قصيرة: فلوس، لينك، سؤال، وقت/موعد.
// الكلام العادي بيشتغل من غير أدوات، فلو دخل فيه سؤال عن فلوس الإجابة تبقى
// تخمين من غير ما أي أداة تشتغل.
const NOT_CASUAL = /(جنيه|ج\.م|دولار|ريال|درهم|دينار|يورو|egp|usd|sar|aed|eur|https?:\/\/|www\.|\?|؟|بكام|سعر|رصيد|حسابي|فلوس|امتى|إمتى|فين|ازاي|إزاي|كام)/i;

function isCasual(text) {
  const t = normalize(text);
  if (NOT_CASUAL.test(t)) return false;
  if (!t) return true;
  if (CASUAL.test(t)) return true;
  const w = words(t);
  if (w.length <= 3 && !TASK_WORDS.test(t)) return true;
  if (w.length <= 12 && !TASK_WORDS.test(t)) return true;
  return false;
}

// تنضيف تاريخ المحادثة: أي رسالة قديمة فيها تسريب مبتتبعتش للموديل تاني.
function sanitizeHistory(history, systemPrompt = '') {
  const kept = [];
  for (const h of history || []) {
    const content = String((h && h.content) || '');
    if (!content) continue;
    const check = looksLikeInstructionDump(content, systemPrompt);
    if (check.leaked) continue;
    kept.push({ ...h, content });
  }
  return kept;
}

const NEUTRAL = 'معلش، مش هقدر أرد على ده. تحب نجرب حاجة تانية؟';

// الاعتراف الصريح: "مش معايا"، "مش فاكر"، "معنديش". ده الرد الصح لما صاحبك
// يشاور على كلام قديم ومفيش عنه أي حاجة — وده اللي بيمنع البوت إنه يخمّن
// بثقة ويضحك عليه.
const HONEST_ADMISSION = /(مش\s*(معايا|فاكر|فاكرة|متذكر|متذكرة|عارف|عارفة|عندي|متأكد)|معنديش|مفيش\s*عندي|مفيش\s*حاجة\s*(عندي|محفوظة)|مش\s*قادر\s*(أفتكر|افتكر|أتذكر)|مش\s*واضح\s*ليا|قولي\s*(ليا)?\s*(إنت\s*)?(كنت\s*)?بتتكلم|i\s*(don'?t|do\s*not)\s*(have|remember|know|recall)|no\s*(record|memory)\s*of|not\s*sure\s*what)/i;

function admitsNotKnowing(text) {
  return HONEST_ADMISSION.test(String(text || ''));
}

module.exports = {
  MARKERS, TASK_WORDS, NEUTRAL,
  looksLikeInstructionDump, isCasual, sanitizeHistory, hasMarker, looksNumbered, sharedShingles, looksLikeStatusQuestion, looksLikeResearch, NO_SOURCE_LINE, NO_EVIDENCE_LINE, moneyAmounts, toLatinDigits, claimsWithoutProof, CLAIM_RULES, isMistake, PERSONA_DRIFT,
  HONEST_ADMISSION, admitsNotKnowing
};
