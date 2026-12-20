'use strict';
// الحلقات المفتوحة: واجهة قديمة على نفس المخزن الجديد (outcomes).
//
// كل حاجة هنا بقت صف في جدول outcomes. مفيش جدول تاني للحلقات، ولا نسخة
// تانية من الحالة: الحلقة والسؤال والطلب والوعد كلهم نتيجة مفتوحة بمالك
// ووقت نظرة جاية. الملف ده بيفضل عشان الأدوات والمتابعة اللي بتتكلم بلغة
// "حلقة" متتكسرش، لكن اللي بيحكم بقى outcomes.js.
function createLoops({ db, config, outcomes = null }) {
  // eslint-disable-next-line global-require
  const store = outcomes || require('./outcomes').createOutcomes({ db, config });
  const cfg = (config && config.nudge) || {};

  function create({ chatId, kind = 'unfinished', summary, ask = '', dueInMinutes = 120, taskId = null, owner = null, stakes = 'normal' }) {
    const row = store.create({
      chatId,
      kind,
      owner,
      title: summary,
      ask,
      stakes,
      dueInMinutes,
      taskId
    });
    if (!row) return null;
    return { id: row.id, dueAt: row.next_look_at };
  }

  // أسماء قديمة على نفس الصف: أي كود لسه بيقرا summary/due_at يشتغل.
  const legacy = (row) => ({ ...row, summary: row.title, due_at: row.next_look_at });

  // الحلقات اللي وقتها جه ولسه مفتوحة، مرتبة بالأولوية (مش بالأقدم بس).
  function due(max = store.maxNudges) {
    return store.due(max).map(legacy);
  }

  function markNudged(id) {
    store.nudge(id, { asked: true });
  }

  function close(id, reason = 'closed') {
    store.close(id, { status: reason === 'declined' ? 'cancelled' : 'done', reason });
  }

  // صاحبك رد أو كتب أي حاجة = الأسئلة اللي كانت مستنية رد بقت خلصت.
  function closeQuestions(chatId, reason = 'answered') {
    store.clearQuestions(chatId, reason);
  }

  function open(chatId = null) {
    return store.open(chatId).map(legacy);
  }

  return { create, due, markNudged, close, closeQuestions, open, maxNudges: store.maxNudges, store };
}

module.exports = { createLoops };
