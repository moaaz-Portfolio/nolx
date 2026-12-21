'use strict';
// صف واحد لكل شات على المتصفح.
//
// جلسة المتصفح مفتاحها الشات، مش المهمة. مهمتين في نفس الشات بيشتغلوا على نفس
// الصفحة: واحد بيدوس وواحد بيقرا في نفس اللحظة، فالقراءة بترجع صفحة اتغيّرت تحت
// إيد اللي بيقرا، والموديل بيبني جوابه على حاجة مش موجودة. الصف ده بيخلي كل نداء
// متصفح في الشات يستنى اللي قبله — ترتيب، مش رفض ومش رمي.
//
// الشاتات المختلفة مابتستناش بعض: المفتاح هو الشات.
const queues = new Map();

// بينادي fn بعد ما كل اللي قبله على نفس المفتاح يخلص (نجح أو فشل).
function run(key, fn) {
  const k = String(key == null || key === '' ? 'default' : key);
  const prev = queues.get(k) || Promise.resolve();
  const current = prev.then(() => fn(), () => fn());
  // السلسلة بتفضل حية من غير ما ترجّع رفض لعنصر مش مستني.
  const tail = current.then(() => {}, () => {});
  queues.set(k, tail);
  return current.finally(() => {
    // آخر واحد في الصف بينضّف المفتاح، عشان الخريطة ماتكبرش مع كل شات.
    if (queues.get(k) === tail) queues.delete(k);
  });
}

// بيلفّ هاندلر أداة: نفس التوقيع (args, ctx)، والنداء بيعدي من الصف بتاع الشات.
function wrap(handler, keyOf) {
  return (args, ctx) => {
    const key = keyOf ? keyOf(args, ctx) : (ctx && ctx.chatId);
    return run(key, () => handler(args, ctx));
  };
}

function pending(key) {
  return queues.has(String(key == null || key === '' ? 'default' : key));
}

function reset() {
  queues.clear();
}

module.exports = { run, wrap, pending, reset };
