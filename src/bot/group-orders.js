'use strict';
// معاني الأوامر اللي صاحب البوت حددها بنفسه، من غير موديل.
//
// هو قال بالنص: «الحظر يمنعه إنه يكلم البوت خاص». فالخريطة دي مش تخمين ولا
// قرار موديل، هي ترجمة جملة قالها:
//   «اطرده»        = طرد من الجروب بس.
//   «احظره»        = حظر الحساب بس (مبيعدرش يبعت للبوت في الخاص)، مش طرد.
//   «اطرد واحظر»   = الاتنين مع بعض.
//
// اللي مش من التلاتة دول بيروح للموديل زي الأول. الفايدة إن الجمل اللي قالها
// بنفسه بتتنفذ بنفس المعنى كل مرة، ومن غير ما تستهلك نداء للموديل.
const REMOVE_VERBS = ['اطرد', 'اطرده', 'اطردو', 'اطردوه', 'طرده', 'شيله', 'شيلوه', 'اخرجه', 'اخرجوه'];
const BLOCK_VERBS = ['احظر', 'احظره', 'احظروه', 'حظره', 'حظر', 'بلوك'];
// أفعال تانية في نفس الجملة معناها إن الرسالة مركبة، والمركبة بتروح للموديل:
// «اطرد محمد واعمله منشن» مش جملة من التلاتة اللي هو حددها.
const OTHER_ACTIONS = ['منشن', 'امسح', 'ثبت', 'لينك', 'تحذير', 'انذر', 'صفّر', 'صفر', 'فك'];

// كلمات مش جزء من اسم اللي بيتطرد.
const FILLER = new Set([
  'من', 'فى', 'في', 'الجروب', 'جروب', 'الچروب', 'بره', 'برا', 'دلوقتي', 'حالا',
  'لو', 'سمحت', 'يا', 'بوت', 'bot', 'ai', 'نولكس', 'nolx', 'ده', 'دي', 'علي', 'طول',
  'و', 'ثم'
]);

function stripConjunction(token) {
  return String(token || '').replace(/^و/, '');
}

function verbOf(token) {
  const t = stripConjunction(token);
  if (REMOVE_VERBS.includes(t)) return 'remove';
  if (BLOCK_VERBS.includes(t)) return 'block';
  return null;
}

// بيرجع { actions: [...] } لو الجملة واحدة من التلاتة اللي قالها، أو null
// لو مش واحدة منهم (وقتها الموديل هو اللي يقراها).
function parseFixedOrder(text, { tokenize } = {}) {
  if (typeof tokenize !== 'function') return null;
  const tokens = tokenize(text);
  if (!tokens.length) return null;

  const verbs = [];
  tokens.forEach((tok, i) => {
    const v = verbOf(tok);
    if (v) verbs.push({ kind: v, index: i });
  });
  if (!verbs.length) return null;

  // رسالة فيها أكتر من فعل: مش من التلاتة، الموديل يقراها.
  if (tokens.some((t) => OTHER_ACTIONS.includes(stripConjunction(t)))) return null;

  const hasRemove = verbs.some((v) => v.kind === 'remove');
  const hasBlock = verbs.some((v) => v.kind === 'block');

  // الهدف: اللي بعد أول فعل، من غير الأفعال وكلمات الحشو. ولازم يبقى اسم
  // قصير أو رقم: جملة طويلة معناها إن ده مش أمر بسيط، فبتروح للموديل.
  const first = verbs[0].index;
  const rest = tokens.slice(first + 1).filter((t) => !verbOf(t) && !FILLER.has(t));
  if (!rest.length || rest.length > 3) return null;
  const asNumber = rest.find((t) => /^[0-9]{6,}$/.test(t));
  const target = (asNumber || rest.join(' ')).trim();
  if (!target) return null;

  if (hasRemove && hasBlock) {
    return { actions: [{ action: 'kick', target }, { action: 'block', target }], fixed: 'remove_and_block' };
  }
  if (hasBlock) return { actions: [{ action: 'block', target }], fixed: 'block' };
  return { actions: [{ action: 'kick', target }], fixed: 'remove' };
}

module.exports = { parseFixedOrder, REMOVE_VERBS, BLOCK_VERBS, FILLER, OTHER_ACTIONS };
