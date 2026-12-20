'use strict';
// نص عربي/إنجليزي للاسترجاع من الذاكرة.
//
// المشكلة اللي الملف ده بيحلها: صاحبك بيكتب "اللي قلتلك عليه" و"نفس اللي عملته
// امبارح". الكلام ده ملهوش كلمة مفتاحية واحدة تطابق حاجة محفوظة حرفياً، فالبحث
// بـLIKE (اللي كان موجود) بيرجع ولا حاجة، والموديل بيخمّن. هنا بنطبّع العربي
// (تشكيل، همزات، تاء مربوطة)، وبنشيل كلمات الحشو، وبنقصّ اللواحق الشائعة،
// وبعدها المطابقة بتشتغل على جذور الكلام مش على رسمه.

// تشكيل + تطويل. التطويل (ـ) بيتكتب جوه الكلمة وبيخلّي "محمـد" مش "محمد".
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

// كلمات الحشو: لو سيبناها، أي سؤال عن أي حاجة بيطابق أي حاجة.
// (ضمير + حرف جر + أداة ربط، مصري وفصحى وإنجليزي)
const STOP = new Set([
  'من', 'في', 'على', 'علي', 'عن', 'الي', 'اللي', 'ان', 'انه', 'انها', 'انا', 'انت', 'انتي',
  'هو', 'هي', 'هما', 'احنا', 'هم', 'كنت', 'كان', 'كانت', 'كانوا', 'يكون', 'تكون', 'بقى', 'بقي',
  'ده', 'دي', 'دا', 'دول', 'كده', 'كدا', 'ذلك', 'هذا', 'هذه', 'كل', 'بعد', 'قبل', 'مع', 'او',
  'ولا', 'لكن', 'بس', 'برضه', 'كمان', 'تاني', 'تانى', 'زي', 'زى', 'عشان', 'علشان', 'مشان',
  'ليه', 'ليش', 'ايه', 'إيه', 'يعني', 'ممكن', 'مش', 'مفيش', 'فيه', 'فيها', 'عندي', 'عندك',
  'عليه', 'عليها', 'عليك', 'ليا', 'لي', 'لك', 'له', 'لها', 'بيه', 'بيها', 'منه', 'منها',
  'لو', 'اذا', 'إذا', 'لما', 'امتى', 'فين', 'ازاي', 'إزاي', 'قد', 'ايه؟', 'يا', 'ما', 'لا',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'was', 'are', 'were',
  'it', 'that', 'this', 'these', 'those', 'with', 'my', 'me', 'i', 'you', 'we', 'they', 'he',
  'she', 'at', 'by', 'as', 'be', 'been', 'do', 'did', 'does', 'so', 'if', 'then', 'than',
  'about', 'from', 'what', 'when', 'where', 'how', 'which', 'there', 'here', 'have', 'has'
]);

// لواحق شائعة: ها، هم، كم، نا، ات، ين، ون، ه، ي، ك.
// بنشيلها مرة واحدة بس، وبس لو الكلمة لسه ٣ حروف على الأقل — عشان "بيت" متبقاش "بي".
const SUFFIXES = ['هما', 'هم', 'ها', 'كم', 'كن', 'نا', 'ات', 'ين', 'ون', 'يه', 'ه', 'ي', 'ك'];

function normalize(input) {
  return String(input == null ? '' : input)
    .replace(DIACRITICS, '')
    // الهمزات والألف المقصورة: نفس الحرف بأشكال كتابة مختلفة
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    // أي حاجة مش حرف ولا رقم = فاصل
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stem(word) {
  let w = word;
  if (w.length > 4 && w.startsWith('وال')) w = w.slice(2);
  else if (w.length > 4 && w.startsWith('بال')) w = w.slice(2);
  else if (w.length > 3 && w.startsWith('ال')) w = w.slice(2);
  else if (w.length > 4 && w.startsWith('و')) w = w.slice(1);
  for (const suf of SUFFIXES) {
    if (w.length - suf.length >= 3 && w.endsWith(suf)) {
      w = w.slice(0, -suf.length);
      break;
    }
  }
  // إنجليزي: جمع بسيط
  if (/^[a-z]+$/.test(w) && w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}

// كلمات المحتوى بس: من غير حشو، من غير كلمة حرف واحد.
function tokens(input) {
  const out = [];
  for (const raw of normalize(input).split(' ')) {
    if (!raw || raw.length < 2) continue;
    if (STOP.has(raw)) continue;
    const s = stem(raw);
    if (!s || s.length < 2 || STOP.has(s)) continue;
    out.push(s);
  }
  return out;
}

function unique(list) {
  return [...new Set(list)];
}

// idf: الكلمة اللي موجودة في كل حاجة مش بتفرّق بينهم. بندي وزن أعلى
// للكلمة اللي بتظهر في قليل من السجلات.
function idfOf(docsTokens) {
  const df = new Map();
  for (const doc of docsTokens) {
    for (const t of unique(doc)) df.set(t, (df.get(t) || 0) + 1);
  }
  const n = Math.max(1, docsTokens.length);
  const idf = new Map();
  for (const [t, d] of df) idf.set(t, Math.log(1 + n / d));
  // كلمة مش موجودة في أي سجل: وزنها زي كلمة نادرة، مش صفر
  return { idf, fallback: Math.log(1 + n) };
}

// تشابه بين كلمات سؤال وكلمات سجل: مجموع أوزان الكلمات المشتركة،
// مقسوم على جذر الطولين عشان السجل الطويل مايكسبش على طوله.
function overlap(queryTokens, docTokens, idf) {
  if (!queryTokens.length || !docTokens.length) return 0;
  const docSet = new Set(docTokens);
  let matched = 0;
  let qWeight = 0;
  for (const t of unique(queryTokens)) {
    const w = (idf && idf.idf.get(t)) || (idf && idf.fallback) || 1;
    qWeight += w;
    if (docSet.has(t)) matched += w;
  }
  if (!matched) return 0;
  const dWeight = Math.sqrt(unique(docTokens).length);
  const score = matched / (Math.sqrt(qWeight) * dWeight);
  // نسبة التغطية: كام من كلام السؤال اتلاقى. سؤال من كلمة واحدة موجودة = تغطية كاملة.
  const coverage = matched / qWeight;
  return score * (0.35 + 0.65 * coverage);
}

// إحالة لكلام قديم بينّا إحنا الاتنين: "اللي قلتلك عليه"، "زي ما اتفقنا"،
// "نفس اللي عملته امبارح". ده مش طلب بحث، ده إحالة لكلام مشترك — ولو مفيش
// كلام مشترك، الصح إننا نقول كده بدل ما نخمّن.
const SHARED_REFERENCE = /((اللي|الي)\s*(قلتلك|قولتلك|اتكلمنا\s*عليه|كنا\s*فيه|عملناه|عملته|اتفقنا\s*عليه|اتفقنا)|(زي|زى|نفس)\s*(اللي|الي)?\s*(ما|اللي)?\s*(قلت|قولت|عملت|اتفقنا|اتكلمنا)|(قولت|قلت)\s*ليا\s*(امبارح|قبل)|اتفقنا\s*(امبارح|قبل\s*كده|قبل\s*كدا)|(what|that)\s+i\s+(told|said)|as\s+(i|we)\s+(said|agreed)|we\s+agreed|last\s+time\s+(we|i)|(the|that)\s+(thing|stuff)\s+(i|we)\s+(told|did))/i;

// إحالة زمنية عامة (امبارح، من شوية). لوحدها مش دليل إنه بيتكلم عن كلام
// بينّا، فمش بنبني عليها حكم "مش فاهم" — بس بنستخدمها ندوّر أوسع.
const TIME_REFERENCE = /(امبارح|امس|المشاريه|من\s*شويه|من\s*شوية|لسه\s*شويه|قبل\s*كده|قبل\s*كدا|yesterday|earlier\s+today|last\s+night)/i;

function looksLikePastReference(text) {
  const t = normalizePreserving(text);
  return SHARED_REFERENCE.test(t) || TIME_REFERENCE.test(t);
}

// الإحالة اللي بتفرض حكم صريح: كلام مشترك بينّا.
function looksLikeSharedReference(text) {
  return SHARED_REFERENCE.test(normalizePreserving(text));
}

// normalizePreserving: للكشف بس — بنشيل التشكيل ونوحّد الهمزات، من غير ما
// نلمس المسافات أو نطبّع الحروف اللي الكلام بيعتمد عليها.
function normalizePreserving(text) {
  return String(text == null ? '' : text).replace(DIACRITICS, '').replace(/[أإآ]/g, 'ا');
}

module.exports = { normalize, stem, tokens, unique, idfOf, overlap, looksLikePastReference, looksLikeSharedReference, STOP, DIACRITICS };
