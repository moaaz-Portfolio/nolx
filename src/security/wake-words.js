'use strict';
// مفردات جرس الباب: الأسماء اللي البوت بيفتح بيها الكلام في الجروب من غير منشن.
//
// ده trigger مش معنى، والفرق مقصود: الاسم بيفتح الباب بس، وبعد كده الموديل هو
// اللي بيقرر الرسالة عايزة إيه. عشان كده مفيش تعارض مع قاعدة صاحب البوت — إنه
// مش عايز قايمة كلمات تحدد المعنى؛ الاسم هنا مفتاح دخول مش فهم. اللي بيعدّل
// الملف ده بعدين: ميحوّلهوش لقايمة أوامر، وميشيلهوش بحجة إنه "قايمة كلمات".
//
// والمفردات كلها مولّدة مش مكتوبة: الأسماء (اللي هو بيعدّلها) × أشكال النداء
// اللي قبل الاسم × الأشكال اللي بعده. من سبع أسماء وتلات قوايم صغيرة بيطلع
// أكتر من ألفين عبارة، ومسحها كلها على رسالة واحدة رخيص.
//
// الحد الحقيقي: دي لسه قايمة مقفولة. صيغة محدش ولّدها مش بتصحّي البوت، حتى لو
// كانت واضحة. ده الثمن اللي اختاره مقابل إنه ميدفعش نداء موديل على كل رسالة
// في الجروب، ولازم يتقال صريح مش يتخفى.
//
// والمطابقة بتستحمل الغلطات الإملائية بقدر محسوب:
//   - تطبيع الأول (أ إ آ → ا، ة → ه، ى → ي، تشكيل وتطويل بيتشالوا، الحروف
//     المكررة تلات مرات أو أكتر بتترد لحرف واحد، لاتيني lowercase).
//   - مسافة تحرير واحدة للأسماء من ٤ لـ٥ حروف، واتنين للأسماء ٦ وأكتر.
//   - الأسماء القصيرة (٣ حروف زي «بوت») مسافتها صفر في العموم، والاستثناء
//     الوحيد إبدال حرف بحرف من نفس مجموعة الحروف المتشابهة (ت/ط، س/ص...) —
//     ده اختلاف رسم مش تخمين، وعشان كده «بوط» بتفتح و«موت» مش بتفتح.
const fs = require('fs');
const path = require('path');

// الأسماء الافتراضية. القايمة دي هي الحاجة الوحيدة اللي بيتعدّل منها الكلام:
// زوّد اسم هنا وكل صيغه بتتولد لوحدها.
//
// تحذير مقصود: فيه أسماء هنا كلمة عادية في الكلام اليومي، فهي هتصحّي البوت كل
// ما حد يقولها: «بوت» (جزمة)، «مساعد» (أي حد بيساعد)، «ai» و«bot» (كلمات
// إنجليزي). محطوطة عن قصد لأنها أسماء معروفة، ومعلّمة هنا عشان تبان.
const DEFAULT_NAMES = ['بوت', 'نولكس', 'nolx', 'bot', 'ai', 'روبوت', 'مساعد'];
// كلمات عادية بتتصادم مع الأسماء: بتتطبع في التقرير، ومش بتتشال لوحدها.
const ORDINARY_WORD_NAMES = ['بوت', 'مساعد', 'ai', 'bot'];

// أشكال النداء اللي بتيجي قبل الاسم في المصري.
const DEFAULT_PREFIXES = [
  '', 'يا ', 'ي ', 'هي ', 'هو ', 'انت ', 'انت يا ', 'لو سمحت يا ', 'من فضلك يا ',
  'بص يا ', 'اسمع يا ', 'ايوة يا ', 'طب يا ', 'طيب يا ', 'حبيبي يا ', 'يا حبيبي ',
  'يا واد يا ', 'قول يا '
];

// أشكال بتيجي بعد الاسم.
const DEFAULT_SUFFIXES = [
  '', ' انت', ' يا', ' تعالى', ' اسمع', ' لو سمحت', ' من فضلك', ' بسرعة', ' فينك',
  ' موجود', ' معايا', ' دلوقتي', ' حالا', ' بكلمك'
];

// حروف بتتبدل في الكتابة المصرية: نفس الصوت أو نفس الرسم تقريبًا.
// كلمات النداء اللي قبل الاسم. الاسم الملتبس محتاج واحدة منها.
const VOCATIVE = new Set(['يا', 'ya', 'hey', 'هو', 'هي', 'انت', 'بص', 'اسمع', 'قول', 'طب', 'طيب', 'ايوة', 'حبيبي', 'صباح', 'مساء']);

const CONFUSABLE = [['ت', 'ط'], ['س', 'ص'], ['د', 'ض'], ['ذ', 'ز', 'ظ'], ['ا', 'ه'], ['ك', 'ق']];

function normalize(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '') // تشكيل وتطويل
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/(.)\1{2,}/g, '$1') // «بوووت» تبقى «بوت»
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function tokenize(text) {
  return normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function loadFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = Array.isArray(raw.names) ? raw.names.filter(Boolean) : null;
    if (!names || !names.length) return null;
    return {
      names,
      prefixes: Array.isArray(raw.prefixes) && raw.prefixes.length ? raw.prefixes : DEFAULT_PREFIXES,
      suffixes: Array.isArray(raw.suffixes) && raw.suffixes.length ? raw.suffixes : DEFAULT_SUFFIXES,
      source: file
    };
  } catch (_) {
    return null;
  }
}

// قايمة العبارات: الأسماء × النداء اللي قبلها × اللي بعدها، من غير تكرار.
// كل عبارة معاها اسمها وهل قبلها نداء، لأن الاسم اللي هو كلمة عادية بيحتاج
// نداء («يا بوت») عشان يفتح الباب، مش كلمة عادية في نص الكلام.
function buildPhrases({ names = DEFAULT_NAMES, prefixes = DEFAULT_PREFIXES, suffixes = DEFAULT_SUFFIXES } = {}) {
  const byPhrase = new Map();
  for (const name of names) {
    const n = normalize(name);
    if (!n) continue;
    for (const pre of prefixes) {
      for (const suf of suffixes) {
        const phrase = normalize(`${pre}${name}${suf}`);
        if (!phrase) continue;
        const prev = byPhrase.get(phrase);
        // لو نفس العبارة طلعت من أكتر من صيغة، بنحتفظ باللي ليها نداء.
        if (!prev || (!prev.prefix && pre)) byPhrase.set(phrase, { phrase, name: n, prefix: normalize(pre) });
      }
    }
  }
  return [...byPhrase.values()];
}

// العبارة كلمة كاملة مش جزء من كلمة: «بوت» جوه «تابوت» مش تنبيه.
function containsPhrase(hay, phrase) {
  if (!hay || !phrase) return false;
  let from = 0;
  for (;;) {
    const at = hay.indexOf(phrase, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : hay[at - 1];
    const after = at + phrase.length >= hay.length ? '' : hay[at + phrase.length];
    const letter = /[\p{L}\p{N}]/u;
    if (!letter.test(before) && !letter.test(after)) return true;
    from = at + 1;
  }
}

// مسافة التحرير المسموحة حسب طول الاسم. القصير بيبقى صفر لأن حرف واحد في اسم
// من تلات حروف بيلاقي كلمة عادية على طول.
function allowedDistance(name) {
  const n = normalize(name);
  if (n.length >= 6) return 2;
  if (n.length >= 4) return 1;
  return 0;
}

function withinDistance(a, b, max) {
  if (a === b) return true;
  if (max <= 0) return false;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > max) return false;
  let prev = new Array(n + 1).fill(0).map((_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let best = cur[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[n] <= max;
}

// إبدال حرف واحد بحرف من نفس مجموعة الحروف المتشابهة. الأسماء القصيرة بس،
// وبس لما الطولين يبقوا زي بعض: ده اختلاف رسم، مش تخمين.
function sameShape(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    diff++;
    if (diff > 1) return false;
    const classOf = (ch) => CONFUSABLE.findIndex((group) => group.includes(ch));
    const ca = classOf(a[i]);
    const cb = classOf(b[i]);
    if (ca < 0 || ca !== cb) return false;
  }
  return diff === 1;
}

function stripVocativePrefix(token) {
  const prefixes = ['وال', 'بال', 'كال', 'فال', 'ال', 'يا', 'و', 'ف', 'ب', 'ك', 'ل'];
  for (const p of prefixes) {
    if (token.length > p.length && token.startsWith(p)) {
      const rest = token.slice(p.length);
      // «بوت» نفسها مبيتشالش منها حاجة.
      if (rest.length >= 2) return rest;
    }
  }
  return token;
}

function matchesWakeWord(text, vocab = {}) {
  const hay = normalize(text);
  if (!hay) return { hit: false, via: null };
  const phrases = vocab.phrases || buildPhrases(vocab);
  const ambiguous = new Set((vocab.ordinary || ORDINARY_WORD_NAMES).map(normalize));
  for (const item of phrases) {
    const phrase = typeof item === 'string' ? item : item.phrase;
    const name = typeof item === 'string' ? '' : item.name;
    const prefix = typeof item === 'string' ? '' : item.prefix;
    if (!containsPhrase(hay, phrase)) continue;
    // الاسم اللي هو كلمة عادية («بوت» = جزمة) بيفتح الباب بس لما قبله نداء.
    if (name && ambiguous.has(name) && !prefix) continue;
    return { hit: true, via: 'phrase', phrase };
  }
  const tokens = tokenize(hay);
  const names = (vocab.names || DEFAULT_NAMES).map(normalize).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const addressed = i > 0 && VOCATIVE.has(tokens[i - 1]);
    // الكلمة زي ما هي، والكلمة من غير سابقة. «بوط» لازم تتقارن زي ما هي، لأن
    // شيل «ب» منها بيسيب «وط» ومش بيلاقي «بوت».
    const forms = new Set([token, stripVocativePrefix(token)]);
    for (const bare of forms) {
      for (const name of names) {
        // اسم ملتبس من غير نداء قبلية ولا «يا» ملزوقة: مش تنبيه.
        if (ambiguous.has(name) && !addressed && !token.startsWith('يا')) continue;
        if (bare === name) return { hit: true, via: 'name', name };
        const max = allowedDistance(name);
        if (max > 0 && withinDistance(bare, name, max)) return { hit: true, via: 'typo', name };
        if (max === 0 && sameShape(bare, name)) return { hit: true, via: 'shape', name };
      }
    }
  }
  return { hit: false, via: null };
}

// مفردات جاهزة من ملف (لو موجود) أو الافتراضي.
function loadVocabulary(file) {
  const fromFile = file ? loadFile(file) : null;
  const vocab = fromFile || { names: DEFAULT_NAMES, prefixes: DEFAULT_PREFIXES, suffixes: DEFAULT_SUFFIXES, source: null };
  const phrases = buildPhrases(vocab);
  return { ...vocab, phrases, count: phrases.length, ordinary: ORDINARY_WORD_NAMES };
}

module.exports = {
  matchesWakeWord,
  VOCATIVE,
  loadVocabulary,
  buildPhrases,
  normalize,
  tokenize,
  allowedDistance,
  withinDistance,
  sameShape,
  containsPhrase,
  DEFAULT_NAMES,
  DEFAULT_PREFIXES,
  DEFAULT_SUFFIXES,
  ORDINARY_WORD_NAMES
};
