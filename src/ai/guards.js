'use strict';
// حواجز الكلام: حاجتين مينفعش يوصلوا لصاحبك — تعليمات البوت نفسه، وإن البوت
// يرد على كلام عادي (لعبة، سلام، هزار) كأنه شغل.
//
// الحاجز مش بيعتمد على كلمات محفوظة بس: بيقارن الرد بالبرومبت الحقيقي اللي
// اتبعت في الجولة دي. أي جملة طويلة متطابقة معاه = تسريب.
const copy = require('../bot/copy');
const arabic = require('./arabic');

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
const TASK_WORDS = /(ابحث|دور على|هات|جيب|نزّل|نزل|حمّل|حمل|اعمل|اعملي|سجّل|سجل|احجز|بعت|ابعت|لخّص|لخص|ترجم|اشرح|اكتب|راجع|قارن|حلّل|حلل|افتح|شوف|شوفلي|وريني|قوليلي|قولّي|عايز اعرف|عايز أعرف|معلومات عن|رابط|لينك|سعر|بكام|إزاي|ازاي|طريقة|خطوات|احسب|خطة|تقرير|ايميل|إيميل|رسالة ل|search|find|book|order|download|summar)/i;

// كلام عادي: لعب، سلام، هزار، ردود قصيرة. ده مش شغل ومش محتاج أدوات.
const CASUAL = /^(x|o|×|او|أو|اكس|دوري|العب|العبي|لعبت|خد|خدت|كسبت|كسبان|خسرت|يلا|يلّا|تمام|ماشي|اه|أه|لأ|لا|ايوه|أيوه|هه+|هههه+|هاها+|hi|hey|hello|ok|okay|lol|nice|good|👍|🙂|😂|❤️|شكرا|شكراً|تسلم|صباح|مساء|ازيك|إزيك|عامل ايه|إيه الأخبار|اخبارك)[\s!؟?.,،…]*$/i;

// "كتبتها بالغلط"، "مش قصدي"، "متجاهلها": دي مش طلب — دي سحب للرسالة اللي قبلها.
// القرار في طبقة العربي (نفي + جذر "قصد"، مش جملة محفوظة)، ولو معاها طلب جديد
// ("لأ مش قصدي، عايز حاجة تانية") دي تصحيح: الطلب الجديد بيتنفذ.
// لسه احتياطي: reply-mode بيقرر النية بالموديل، والدالة دي أرضيته.
function isMistake(text) {
  return arabic.retraction(text).is && !arabic.isCorrection(text);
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

const NO_SOURCE_LINE = copy.agent.noSource;

// أرقام عربية -> لاتينية عشان نلاقي المبالغ بأي كتابة
function toLatinDigits(text) {
  return String(text == null ? '' : text).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

// كل المبالغ اللي في نص: ١٢٥٠ جنيه، 150 EGP، 3.5 دولار
// مبلغ بكلمة عملة، أو بمعامل (مليون/ألف)، أو رقم كبير لوحده.
// الرقم الكبير لوحده اتضاف لأن اللي بيهمّه في الرد أرقام يتصرف عليها: سعر،
// عدد، رقم طلب. «1300» و«ال 250» و«4 مليون» كانوا بيفوتوا الحارس لأن مفيش
// كلمة عملة، والنتيجة رقم مخترع بيوصل له. التمني: عدد كبير جاي من نتيجة أداة
// (زي «٣٠٠ نتيجة») بيتحسب مبلغ وبيتطلب مصدره مرة واحدة — الحارس بيزوّد سؤال
// واحد بعد كده بيقول الحقيقة، مش بيسكت ومش بيخترع.
const MONEY_RE = /(\d[\d.,]*)\s*(?:جنيه|ج\.م|جنية|ريال|درهم|دينار|دولار|يورو|EGP|USD|SAR|AED|EUR|مليون|مليار|ألف|الف|آلاف)/gi;
// رقم من ٣ خانات أو أكتر، من غير كلمة عملة (بعد ما شيلنا اللي اتقروا فوق).
const BIG_NUMBER_RE = /(?:^|[^\d.,])(\d[\d.,]{2,})(?![\d])/g;

function moneyAmounts(text) {
  // الروابط وعناوين الـIP بتتشال قبل العد: البورت و«127.0.0.1» أرقام، بس
  // مش مبالغ ولا أرقام يتصرف عليها — كانت هتخلي كل رد فيه لينك يتطلب مصدر.
  const t = toLatinDigits(text)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, ' ');
  const out = [];
  let m;
  MONEY_RE.lastIndex = 0;
  while ((m = MONEY_RE.exec(t))) out.push(String(m[1]).replace(/[.,]+$/, ''));
  BIG_NUMBER_RE.lastIndex = 0;
  while ((m = BIG_NUMBER_RE.exec(t))) {
    const n = String(m[1]).replace(/[.,]+$/, '');
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

// ادعاءات عن أحداث برّه البوت: "تم الإرسال"، "وصل الكود"، "تم التسجيل"، "مسحت".
// كل واحدة ليها كلمات تدل عليها في نتيجة أداة حقيقية. الادعاء من غير أداة
// رجّعت نفس المعنى = كلام من دماغ الموديل، مش حدث.
const CLAIM_RULES = [
  { kind: 'code', claim: /(تم\s*إرسال|اترسل|اتبعت|بعتنا|وصل)\s*(لك\s*)?(رمز|كود)|(رمز|كود)\s*(التحقق\s*)?(وصل|اترسل)/i, proof: /(code\s*(we\s*)?(sent|was sent|has been sent)|sent\s*(a\s*)?(code|verification)|verification\s*code|enter the code|رمز\s*التحقق|تم\s*إرسال\s*(رمز|كود)|اترسل\s*(رمز|كود)|otp)/i },
  { kind: 'sent', claim: /(تم\s*(الإرسال|الارسال|إرسال|ارسال)|اتبعت(ت)?\s*(الرسالة|الرساله|الإيميل|الايميل)?|بعتت\s*(الرسالة|الرساله|الإيميل|الايميل)|الرسالة\s*اتبعتت)/i, proof: /(sent|message_id|تم الإرسال|delivered|ok:\s*true)/i },
  // "اتسجلت" لوحدها مش ادعاء حساب: البوت بيقول "الخطة اتسجلت" و"الحلقة اتسجلت"
  // وده كلام عن شغله هو، مش عن تسجيل في موقع. لازم يبقى فيه حساب في الكلام.
  { kind: 'signup', claim: /(تم\s*(إنشاء|انشاء|عمل|تسجيل)\s*(الحساب|حساب)|(الحساب|حساب)\s*(اتعمل|اتسجل|اتنشأ)|سجلت\s*(حساب|في\s*الموقع)|(sign\s*up|signed\s*up|create[d]?\s+account))/i, proof: /(sign|register|welcome|dashboard|حساب)/i },
  { kind: 'delete', claim: /(تم\s*(الحذف|حذف)|مسحت|اتحذف|حذفت)/i, proof: /(delet|remove|حذف|اتحذف|مسحت)/i },
  // الشراء والدفع: أخطر ادعاء في الليستة. «تم الحجز» أو «دفعت» من غير أثر
  // من أداة معناها إنه بيقول لصاحبه إن حاجة اتحجزت أو فلوسه اتصرفت، وهي
  // محصلتش. الجرد لقى الحالة دي مش مغطاة خالص.
  { kind: 'purchase', claim: /(تم\s*(الحجز|الشراء|الدفع|الخصم)|اشتريت(ه|ها)?(\s*لك)?|دفعت|اتدفع|حجزت|اتحجز|اتشرى)/i, proof: /(order|booking|receipt|paid|payment|confirmed|تم الحجز|تم الشراء|تم الدفع|رقم الطلب|تأكيد الحجز|فاتورة)/i }
];

function claimsWithoutProof(draftText, toolText, userText = '') {
  const draft = String(draftText || '');
  const tools = String(toolText || '');
  const user = toLatinDigits(String(userText || ''));
  return CLAIM_RULES
    .filter((r) => {
      const m = r.claim.exec(draft);
      if (!m) return false;
      // هو اللي قالها: «دفعت الفاتورة» في كلامه مش ادعاء من البوت.
      if (user && user.includes(String(m[0]).trim())) return false;
      return !r.proof.test(tools);
    })
    .map((r) => r.kind);
}

// كل المحاولات فشلت والرد كان بيدّعي نتيجة برقم: ده اللي بيوصل لصاحبك بدالها.
const NO_EVIDENCE_LINE = copy.agent.noEvidence;

// سؤال عن الحالة: "وصلت لفين"، "شغال على إيه"، "عملت إيه". ده مش طلب جديد،
// ده سؤال بيتجاوب من حالة الشغل الحالية على طول.
const STATUS_ASK = /(وصلت\s*(لفين|فين|لحد\s*فين)|شغال\s*(على|في|علي)\s*(ايه|إيه)|بتعمل\s*(ايه|إيه)|عملت\s*(ايه|إيه)|بقالك\s*(قد\s*ايه|قد\s*إيه|كام)|فاضل\s*(قد\s*ايه|قد\s*إيه)|خلصت\s*(ولا|لسه)|إيه\s*الأخبار|اخبار\s*ايه)/i;

function looksLikeStatusQuestion(text) {
  return STATUS_ASK.test(String(text || ''));
}

// احتياطي فقط: قرار "كلام ولا شغل" بقى من reply-mode (الموديل)، والمسار
// العادي مبيستخدمش الدالة دي. اللي بيستخدمها: الكوربس (tests/arabic.js) عشان
// تفضل الأرضية مقاسة، وأي مسار لسه بيتنادى فيه من غير موديل.
function isCasual(text) {
  return arabic.fallbackIntent(text).route === 'chat';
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

const NEUTRAL = copy.agent.neutral;

module.exports = {
  MARKERS, TASK_WORDS, NEUTRAL,
  looksLikeInstructionDump, isCasual, sanitizeHistory, hasMarker, looksNumbered, sharedShingles, looksLikeStatusQuestion, looksLikeResearch, NO_SOURCE_LINE, NO_EVIDENCE_LINE, moneyAmounts, toLatinDigits, claimsWithoutProof, CLAIM_RULES, isMistake, PERSONA_DRIFT
};
