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

const DIGIT_LETTERS = { '2': 'ء', '3': 'ع', '4': 'ذ', '5': 'خ', '6': 'ط', '7': 'ح', '8': 'ق', '9': 'ص' };
// حروف لاتينية بتتكتب بدل العربي في الشتيمة.
const LATIN_LETTERS = { a: 'ا', e: 'ي', o: 'و', u: 'و', i: 'ي', h: 'ه', k: 'ك', b: 'ب', t: 'ت', s: 'س', m: 'م', n: 'ن', r: 'ر', l: 'ل', d: 'د', z: 'ز', f: 'ف', q: 'ق', g: 'ج', w: 'و', y: 'ي', c: 'ك', p: 'ب', v: 'ف', j: 'ج' };

function normalize(text) {
  let s = String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
  s = s.replace(/[0-9]/g, (d) => DIGIT_LETTERS[d] || d);
  s = s.replace(/[a-z]/g, (c) => LATIN_LETTERS[c] || c);
  s = s.replace(/(.)\1{2,}/g, '$1'); // «كلبببب» تبقى «كلب»
  return s;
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
    let section = '';
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const head = t.match(/^\[(.+)\]$/);
      if (head) { section = head[1]; continue; }
      (AMBIGUOUS_SECTION.test(section) ? ambiguous : words).push(t);
    }
    return { words, ambiguous, source: file };
  } catch (_) {
    return { words: [], ambiguous: [], source: null };
  }
}

function createProfanityFilter({ config, root, logger }) {
  const wa = (config && config.whatsapp) || {};
  const settings = wa.profanity || {};
  const file = path.resolve(root || '.', settings.file || DEFAULT_FILE);
  const list = loadList(file);
  const words = new Set(list.words.map(normalize).filter(Boolean));
  const ambiguous = new Set(list.ambiguous.map(normalize).filter(Boolean));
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
    const tokens = tokenize(text);
    const joined = tokens.join('');
    const spaced = ` ${tokens.join(' ')} `;
    const vocative = tokens.some((t, i) => VOCATIVE.has(t) && i < tokens.length - 1);
    const directed = addressed === true || vocative;

    for (const w of all) {
      const word = w.replace(/\s+/g, '');
      const spacedWord = w.replace(/\s+/g, ' ').trim();
      const tokenHit = tokens.includes(word) || (spacedWord.includes(' ') && spaced.includes(` ${spacedWord} `));
      const joinedHit = word.length >= 4 && joined.includes(word);
      if (!tokenHit && !joinedHit) continue;
      if (ambiguous.has(word) && !directed) continue;
      return { hit: true, word, ambiguous: ambiguous.has(word) };
    }
    return null;
  }

  return { check, enabled, size: all.size, ambiguousSize: ambiguous.size, source: list.source };
}

module.exports = { createProfanityFilter, normalize, tokenize, loadList, VOCATIVE };
