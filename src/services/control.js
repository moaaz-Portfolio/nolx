'use strict';
// طلب الإيقاف. /stop كان بيغيّر حالة المهمة في قاعدة البيانات بس، والموديل كان
// بيكمّل شغل عادي لحد ما يخلص أو يوصل حد. الملف ده هو العلم اللي الحلقة بتقراه
// في أول كل جولة وقبل كل أداة، فالإيقاف بيحصل فعلاً.
//
// مفيش حفظ في قاعدة البيانات هنا: الحالة نفسها بتتكتب في جدول tasks زي الأول،
// والملف ده للعمليات اللي شغالة دلوقتي في نفس البرنامج.

const cancelled = new Set();

function key(taskId) {
  return Number(taskId);
}

function cancel(taskId) {
  cancelled.add(key(taskId));
}

function clear(taskId) {
  cancelled.delete(key(taskId));
}

function isCancelled(taskId) {
  return cancelled.has(key(taskId));
}

function reset() {
  cancelled.clear();
}

module.exports = { cancel, clear, isCancelled, reset };
