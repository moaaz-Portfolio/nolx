'use strict';
// الأسئلة اللي مستنية رد: مين سأل إيه، واتسأل كام مرة، وهل صاحبه رفض.
// الحالة كلها على جدول outcomes نفسه (kind='question') — مفيش جدول جديد.
const MAX_ASKS = 2;

function createAsks({ db, outcomes = null }) {
  // eslint-disable-next-line global-require
  const store = outcomes || require('../memory/outcomes').createOutcomes({ db, config: {} });
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);

  function get(chatId) {
    return store.findQuestion(chatId);
  }

  function start(chatId, question) {
    return store.startQuestion(chatId, norm(question));
  }

  function bump(chatId, question) {
    return store.bumpQuestion(chatId, norm(question));
  }

  function attempts(chatId) {
    const row = get(chatId);
    return row ? Number(row.attempts || 0) : 0;
  }

  function declined(chatId, question = '') {
    return store.declined(chatId, norm(question));
  }

  function decline(chatId, question) {
    store.declineQuestion(chatId, norm(question));
  }

  // اترد عليه = مفيش سؤال معلّق تاني
  function clear(chatId) {
    store.clearQuestions(chatId, 'answered');
  }

  return { get, start, bump, attempts, declined, decline, clear, MAX_ASKS };
}

module.exports = { createAsks };
