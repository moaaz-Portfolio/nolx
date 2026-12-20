'use strict';
// فلتر الشتيمة.
//
// القاعدة اللي المشروع ماشي عليها: الموديل هو اللي يقرر المعنى، ومفيش قوايم
// كلمات تحدد المقصود. المكان الوحيد اللي القايمة فيه صح هو هنا، والسبب لازم
// يتقال صريح عشان محدش "يصلحه" بعدين: ده فلتر محتوى، مش قرار معنى. الفلتر
// بيشوف الكلمة نفسها، ومش بيحاول يفهم الرسالة؛ والموديل مش داخل فيه أصلاً —
// مفيش نداء موديل على رسالة عشان تتشتم.
//
// والمطابقة بتستحمل التلاعب المعتاد:
//   - تطبيع: تشكيل وتطويل بيتشالوا، الحروف المكررة بتترد، الألف بأشكالها
//     واحدة، ة/ه وى/ي واحد.
//   - عربيزي: الأرقام اللي الناس بتكتب بيها الحروف بتتحول لحروفها.
//   - مطابقة بالكلمة، ومطابقة على الرسالة من غير مسافات للكلام الملزوق،
//     والجملة اللي فيها مسافة («ابن الكلب») بتتقري على الرسالة نفسها.
//
// والكلمة الملتبسة (اللي هي اسم حاجة عادية كمان، زي "كلب" للحيوان) مش بتتحذف
// غير لما الرسالة تكون موجهة لحد: منشن، أو رد، أو نداء. كلمة "كلب" في كلام
// عن كلب حقيقي مش شتيمة.
const fs = require('fs');
const path = require('path');

// القايمة ملف نصّي عادي، سطر لكل كلمة، عشان صاحب البوت يشيل ويضيف بنفسه من
// غير ما يلمس كود. الأقسام `[..]` للتنظيم بس، والقسم اللي فيه «ملتبسة» هو
// اللي بيحدد الكلمات اللي محتاجة توجيه.
const DEFAULT_FILE = 'config/profanity.txt';
const AMBIGUOUS_SECTION = /ملتبس/;
// قسم الكلمات العادية: بتمنع المطابقة التقريبية، عشان غلطة حرف في شتيمة متبقاش
// كلمة عادية تتمسح.
const GUARD_SECTION = /عادي/;

const DIGIT_LETTERS = { '2': 'ء', '3': 'ع', '4': 'ذ', '5': 'خ', '6': 'ط', '7': 'ح', '8': 'ق', '9': 'ص' };
// الإنجليزي بيتكتب في الجروب بليت سبيك وبحروف مكررة وملزوق: نفس المعالجة،
// بس على حروفه هو. الأرقام اللي بتتكتب بدل الحروف: 0=o، 1=i، 3=e، 4=a، 5=s،
// 7=t، 8=b، و@=a و$=s.
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i' };

function normalize(text) {
  let s = String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
  s = s.replace(/[0-9]/g, (d) => DIGIT_LETTERS[d] || d);
  // أي حرف متكرر مرتين أو أكتر بيبقى واحد — على الرسالة وعلى القايمة، عشان
  // المقارنة تبقى بين شكلين متطبعين مش بين رسالة متطبعة وكلمة خام.
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

// الفرانكو: العربي مكتوب بحروف لاتينية وأرقام (a7a = أحا). بنحوّل الحروف
// اللاتينية لحروفها العربية وبندمج المتكرر، عشان «a7a» و«a7aa» و«أحا» يوصلوا
// لنفس الكلمة. الحروف المكررة بتتدمج هنا بس (مش في العربي الخالص)، عشان
// «الله» تفضل «الله» ومتبقاش «اله».
const FRANCO = { a: 'ا', b: 'ب', t: 'ت', s: 'س', m: 'م', n: 'ن', h: 'ه', k: 'ك', l: 'ل', r: 'ر', w: 'و', y: 'ي', f: 'ف', q: 'ق', d: 'د', z: 'ز', j: 'ج', g: 'ج', o: 'و', u: 'و', i: 'ي', e: 'ي', c: 'ك', p: 'ب', v: 'ف', x: 'كس' };

function francoFold(text) {
  const base = normalize(text);
  let out = '';
  for (const ch of base) {
    const mapped = FRANCO[ch] || ch;
    if (out && out[out.length - 1] === mapped) continue;
    out += mapped;
  }
  return out;
}

// تطبيع الإنجليزي: صغير، ليت سبيك لحروفه، والحروف المكررة بتترد.
function normalizeLatin(text) {
  let s = String(text || '').toLowerCase();
  s = s.replace(/[0-9@$!]/g, (c) => LEET[c] || c);
  s = s.replace(/(.)\1{2,}/g, '$1');
  return s;
}

// التهريب بالعلامات: f*ck، f.u.c.k، f-u-c-k، f_u_c_k، وحروف مخفية (zero-width).
// العلامات دي بتتشال قبل أي مطابقة، عشان كلها توصل لنفس الكلمة.
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

function stripEvasion(text) {
  return String(text == null ? '' : text)
    .replace(ZERO_WIDTH, '')
    .replace(/[*._\-+\u00B7]+/g, '');
}

// الغلطة الإملائية: مسافة تعديل واحدة أو اتنين حسب طول الكلمة، زي مفردات
// الجرس. الكلمات القصيرة (٣ حروف أو أقل) بتتقري بالحرف: «عرض» مش «عرص».
// والتقريب على الكلمات الواضحة بس — الكلمة الملتبسة اللي فيها غلطة مش بتتمسح.
function allowedDistance(word) {
  const n = [...word].length;
  if (n <= 4) return 0;
  if (n <= 6) return 1;
  return 2;
}

function withinDistance(a, b, max) {
  if (!max) return false;
  const x = [...a];
  const y = [...b];
  if (Math.abs(x.length - y.length) > max) return false;
  let prev = new Array(y.length + 1);
  let cur = new Array(y.length + 1);
  for (let j = 0; j <= y.length; j += 1) prev[j] = j;
  for (let i = 1; i <= x.length; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const t = prev; prev = cur; cur = t;
  }
  return prev[y.length] <= max;
}

// «f*ck» مش حروف متشالة، دي حرف متغطي بنجمة. بنقارن الطول والحروف الظاهرة،
// والنجمة بتعدي في أي مكان. عشان كده f*ck و f**k و f***k كلهم على fuck.
function maskedHit(token, word) {
  if (!token.includes('*')) return false;
  const t = [...token];
  const w = [...word];
  if (t.length !== w.length) return false;
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === '*') continue;
    if (t[i] !== w[i]) return false;
  }
  return true;
}

// «f u c k» = كلمة واحدة، لكن «فاكر» و«كل باب» مش كلمة واحدة. القاعدة: بنوصل
// المقاطع القصيرة (حرف أو حرفين) اللي جنب بعض، وبنسيب أي مقطع تلاتة حروف أو
// أكتر لحاله. عشان كده كلمة عادية مش بتتجمّع بالغلط، والمسافات جوّه الكلمة
// المهروبة بتتجمع. المطابقة بالتجميع بتتقبل بس للكلمات ٤ حروف أو أكتر.
function compactShortRuns(tokens) {
  const out = [];
  let run = '';
  const flush = () => { if (run) { out.push(run); run = ''; } };
  for (const t of tokens) {
    if ([...t].length <= 2) run += t;
    else { flush(); out.push(t); }
  }
  flush();
  return out;
}

function tokenize(text) {
  return normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// كلمة النداء اللي بتخلي الكلمة الملتبسة شتيمة.
const VOCATIVE = new Set(['يا', 'انت', 'انتي', 'هو', 'هي', 'ي', 'ايها']);

function loadList(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const words = [];
    const ambiguous = [];
    const guard = [];
    let section = '';
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const head = t.match(/^\[(.+)\]$/);
      if (head) { section = head[1]; continue; }
      // الملتبسة الأول: عنوانها فيه «عادية» فممكن يتلخبط مع قسم الكلمات العادية.
      if (AMBIGUOUS_SECTION.test(section)) ambiguous.push(t);
      else if (GUARD_SECTION.test(section)) guard.push(t);
      else words.push(t);
    }
    return { words, ambiguous, guard, source: file };
  } catch (_) {
    return { words: [], ambiguous: [], guard: [], source: null };
  }
}

function createProfanityFilter({ config, root, logger }) {
  const wa = (config && config.whatsapp) || {};
  const settings = wa.profanity || {};
  const file = path.resolve(root || '.', settings.file || DEFAULT_FILE);
  const list = loadList(file);
  const isLatin = (w) => /[a-z]/i.test(w);
  // الشكل المطبع هو مفتاح المطابقة، والخام بيتحفظ للبلاغ بس.
  const rawByNorm = new Map();
  for (const w of [...list.words, ...list.ambiguous]) {
    const n = normalize(w);
    if (n && !rawByNorm.has(n)) rawByNorm.set(n, w);
  }
  const words = new Set(list.words.filter((w) => !isLatin(w)).map(normalize).filter(Boolean));
  const ambiguous = new Set(list.ambiguous.filter((w) => !isLatin(w)).map(normalize).filter(Boolean));
  const latinRaw = new Set(list.words.filter(isLatin).map((w) => String(w).toLowerCase().trim()).filter(Boolean));
  const latinWords = new Set(list.words.filter(isLatin)
    .map((w) => normalizeLatin(w).replace(/\s+/g, ' ').trim())
    // «xxx» لو اتردت لـ«x» بتبقى حرف واحد يطابق أي حاجة، فبنحتفظ بالأصل لها.
    .filter((w) => w && [...w].length >= 3));
  const guard = new Set((list.guard || []).flatMap((w) => [normalize(w), normalizeLatin(w)]).filter(Boolean));
  const latinAmbiguous = new Set(list.ambiguous.filter(isLatin).map((w) => normalizeLatin(w).replace(/\s+/g, ' ').trim()).filter(Boolean));
  // الملتبسة بتتحط في القايمة الكبيرة كمان: هي كلمة في القايمة، بس محتاجة
  // إن الرسالة تكون موجهة لحد عشان تتحذف.
  const all = new Set([...words, ...ambiguous]);
  const enabled = settings.enabled !== false && words.size > 0;

  // بيرجع { hit, word, ambiguous } أو null. addressed معناها إن الرسالة موجهة
  // لحد (منشن/رد/نداء) — بتحكم على الكلمات الملتبسة بس.
  // enabled=false معناها إن الفلتر مقفول للجروب ده: مفيش مطابقة خالص، مش
  // مطابقة وبعدين سكوت على الحذف. «مقفول» يعني مقفول.
  function check(text, { addressed = false, enabled: groupOn = true } = {}) {
    if (!enabled || groupOn === false) return null;
    const clean = stripEvasion(text);
    const tokens = tokenize(clean);
    // النسخة اللي فيها المقاطع القصيرة متجمعة (f u c k = fuck).
    const compactTokens = compactShortRuns(tokens);
    // نسخة بتحتفظ بالنجمة، عشان f*ck تتحسب حرف متغطي مش حرف ناقص.
    const maskedTokens = compactShortRuns(
      String(text || '')
        .replace(ZERO_WIDTH, '')
        .replace(/[._\-+\u00B7]+/g, ' ')
        .toLowerCase()
        .split(/[^\p{L}\p{N}*]+/u)
        .filter(Boolean)
    );
    const joined = compactTokens.join('');
    const spaced = ` ${tokens.join(' ')} `;
    // لو فيه حروف لاتينية، بنجرب كمان الصيغة الفرانكو (a7a = أحا).
    const franco = /[a-z]/i.test(String(clean)) ? francoFold(clean) : '';
    const francoTokens = franco ? franco.split(/[^\p{L}\p{N}]+/u).filter(Boolean) : [];
    const francoJoined = francoTokens.join('');
    const vocative = tokens.some((t, i) => VOCATIVE.has(t) && i < tokens.length - 1);
    const directed = addressed === true || vocative;

    // الإنجليزي: على النص اللاتيني، بالكلمة وبالملزوق.
    const latinTokens = compactShortRuns(normalizeLatin(clean).split(/[^a-z]+/).filter(Boolean));
    const latinJoined = latinTokens.join('');
    const latinSpaced = ` ${latinTokens.join(' ')} `;
    // حروف مفردة ورا بعض («ع ر ص»، «f u c k»): دي مش كلام عادي بأي حال، فبتتجمع
    // من غير شرط الطول — تلات حروف مفردة ورا بعض مش صدفة.
    const letterJoins = [];
    let runL = '';
    for (const t of tokens) {
      if ([...t].length === 1) runL += t;
      else { if (runL.length >= 2) letterJoins.push(runL); runL = ''; }
    }
    if (runL.length >= 2) letterJoins.push(runL);

    // النسخة اللي بتحتفظ بالنجمة، عشان f*ck تتحسب حرف متغطي.
    const maskedLatin = compactShortRuns(
      String(text || '')
        .replace(ZERO_WIDTH, '')
        .replace(/[._\-+\u00B7]+/g, ' ')
        .toLowerCase()
        .split(/[^a-z*]+/)
        .filter(Boolean)
    );
    for (const w of latinWords) {
      const flat = w.replace(/\s+/g, '');
      const tokenHit = latinTokens.includes(w) || (w.includes(' ') && latinSpaced.includes(` ${w} `))
        || (latinRaw.has(w) && (latinTokens.includes(w) || maskedLatin.includes(w)))
        || maskedLatin.some((t) => maskedHit(t, w));
      const joinedHit = flat.length >= 4 && latinJoined.includes(flat);
      let fuzzyHit = false;
      if (!tokenHit && !joinedHit && !latinAmbiguous.has(w)) {
        const max = allowedDistance(w);
        fuzzyHit = latinTokens.some((t) => !guard.has(t) && withinDistance(t, w, max));
      }
      if (!tokenHit && !joinedHit && !fuzzyHit) continue;
      if (latinAmbiguous.has(w) && !directed) continue;
      return { hit: true, word: w, ambiguous: latinAmbiguous.has(w) };
    }

    for (const w of all) {
      const word = w.replace(/\s+/g, '');
      const spacedWord = w.replace(/\s+/g, ' ').trim();
      const tokenHit = tokens.includes(word) || (spacedWord.includes(' ') && spaced.includes(` ${spacedWord} `))
        || francoTokens.includes(word) || maskedTokens.some((t) => maskedHit(t, word))
        || letterJoins.includes(word);
      const joinedHit = (word.length >= 4 && joined.includes(word))
        || (franco && word.length >= 4 && francoJoined.includes(word));
      let fuzzyHit = false;
      if (!tokenHit && !joinedHit && !ambiguous.has(word)) {
        const max = allowedDistance(word);
        fuzzyHit = tokens.some((t) => !guard.has(t) && withinDistance(t, word, max));
      }
      if (!tokenHit && !joinedHit && !fuzzyHit) continue;
      if (ambiguous.has(word) && !directed) continue;
      return { hit: true, word: rawByNorm.get(word) || word, matched: word, ambiguous: ambiguous.has(word) };
    }
    return null;
  }

  return { check, enabled, size: all.size + latinWords.size + latinAmbiguous.size, ambiguousSize: ambiguous.size, source: list.source };
}

module.exports = { createProfanityFilter, allowedDistance, withinDistance, normalize, normalizeLatin, francoFold, stripEvasion, compactShortRuns, maskedHit, tokenize, loadList, VOCATIVE };
