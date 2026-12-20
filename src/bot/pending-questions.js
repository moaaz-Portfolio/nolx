'use strict';
// الأسئلة المفتوحة: كل سؤال ليه عمر محدود. من غير العمر ده، سؤال بيتسأل
// النهاردة ممكن يتجاوب عليه بكرة، والرد بيروح لحاجة صاحبك نسيها.
//
// المفتاح هو نفس مفتاح human (ask:<chat>:<task>)، فاللي بيسأل بيسجّل هنا
// وبيرجع ينتظر على human زي ما هو. الموديول ده مش بيمسك الوعود، بيمسك الحقيقة
// البنيوية: إيه الأسئلة المفتوحة دلوقتي، وامتى السؤال ده يعتبر انتهى وقته.

// الافتراضي ١٠ دقايق. الأقل من كده مسموح عشان الاختبارات (بتحتاج عمر قصير).
const DEFAULT_TTL_MIN = Math.max(0.02, Number(process.env.QUESTION_TTL_MIN) || 10);

function createPendingQuestions({ ttlMinutes = DEFAULT_TTL_MIN, now = () => Date.now() } = {}) {
  const open = new Map(); // key -> { chatId, taskId, text, askedAt }

  function register({ key, chatId, taskId, text }) {
    open.set(String(key), {
      chatId: String(chatId), taskId: taskId == null ? null : Number(taskId),
      text: String(text || '').slice(0, 500), askedAt: now()
    });
  }

  function get(key) {
    return open.get(String(key)) || null;
  }

  function forChat(chatId) {
    const id = String(chatId);
    return [...open.entries()].filter(([, v]) => v.chatId === id).map(([key, v]) => ({ key, ...v }));
  }

  function clear(key) {
    return open.delete(String(key));
  }

  function clearTask(chatId, taskId) {
    const prefix = `ask:${chatId}:`;
    for (const key of [...open.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const tail = key.slice(prefix.length);
      if (taskId == null || String(taskId) === tail) open.delete(key);
    }
  }

  // الأسئلة اللي عدّى وقتها. بتتشال من الجدول وبترجع عشان اللي برّه يقول
  // لصاحبه إن السؤال انتهى — السكوت على سؤال انتهى هو نفس المشكلة.
  function expire() {
    const dead = [];
    const ttl = Math.max(0.02, Number(ttlMinutes) || DEFAULT_TTL_MIN) * 60000;
    for (const [key, v] of [...open.entries()]) {
      if (now() - v.askedAt < ttl) continue;
      open.delete(key);
      dead.push({ key, ...v });
    }
    return dead;
  }

  return { register, get, forChat, clear, clearTask, expire, size: () => open.size, ttlMinutes };
}

module.exports = { createPendingQuestions, DEFAULT_TTL_MIN };
