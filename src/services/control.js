'use strict';
// طلب الإيقاف. /stop كان بيغيّر حالة المهمة في قاعدة البيانات بس، والموديل كان
// بيكمّل شغل عادي لحد ما يخلص أو يوصل حد. الملف ده هو العلم اللي الحلقة بتقراه
// في أول كل جولة وقبل كل أداة، فالإيقاف بيحصل فعلاً.
//
// مفيش حفظ في قاعدة البيانات هنا: الحالة نفسها بتتكتب في جدول tasks زي الأول،
// والملف ده للعمليات اللي شغالة دلوقتي في نفس البرنامج.

const cancelled = new Set();
// تعليمات وسط الشغل: رسالة بتوصل والمهمة شغالة بتتحط هنا، والحلقة بتسحبها
// قبل كل جولة. الطابور ده هو اللي بيخلي الشغل ياخد تصحيح من غير ما يتوقف.
const notes = new Map();

function key(taskId) {
  return Number(taskId);
}

function cancel(taskId) {
  cancelled.add(key(taskId));
}

// بيضيف تعليمة للمهمة الشغالة. بيرجع false لو مفيش نص.
function note(taskId, text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return false;
  const k = key(taskId);
  if (!notes.has(k)) notes.set(k, []);
  notes.get(k).push(body);
  return true;
}

// بيسحب كل التعليمات المعلّقة مرة واحدة (الحلقة بتناديها قبل كل جولة).
function takeNotes(taskId) {
  const k = key(taskId);
  const list = notes.get(k) || [];
  notes.delete(k);
  return list;
}

function clear(taskId) {
  cancelled.delete(key(taskId));
  notes.delete(key(taskId));
}

function isCancelled(taskId) {
  return cancelled.has(key(taskId));
}

function reset() {
  cancelled.clear();
  notes.clear();
}

module.exports = { cancel, clear, isCancelled, reset, note, takeNotes };
