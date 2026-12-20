'use strict';
// عميل تليجرام: long polling + إرسال. مفيش مكتبة خارجية.
const { splitMessage } = require('../utils/text');

function createTelegram(config, logger) {
  const base = `${config.telegram.apiBase}/bot${config.telegram.token}`;
  const sentTimes = [];

  async function call(method, payload, { timeoutMs = 60000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: controller.signal
      });
      const json = await res.json().catch(() => null);
      if (!json || !json.ok) {
        const desc = json && json.description ? json.description : `HTTP ${res.status}`;
        const err = new Error(`telegram ${method}: ${desc}`);
        err.status = res.status;
        err.parameters = json && json.parameters;
        throw err;
      }
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  function rateLimitOk() {
    const now = Date.now();
    while (sentTimes.length && now - sentTimes[0] > 60000) sentTimes.shift();
    if (sentTimes.length >= config.telegram.maxMessagesPerMinute) return false;
    sentTimes.push(now);
    return true;
  }

  async function sendMessage(chatId, text, extra = {}) {
    const parts = splitMessage(text, 3800);
    const results = [];
    for (const part of parts) {
      if (!rateLimitOk()) {
        await new Promise((r) => setTimeout(r, 1500));
        if (!rateLimitOk()) throw new Error('تجاوزنا حد الرسائل في الدقيقة، هدّي شوية');
      }
      try {
        results.push(await call('sendMessage', { chat_id: chatId, text: part, parse_mode: extra.parse_mode, ...extra }));
      } catch (err) {
        // لو Markdown باظ، نبعت نص عادي
        if (err.status === 400 && extra.parse_mode) {
          results.push(await call('sendMessage', { chat_id: chatId, text: part }));
        } else throw err;
      }
    }
    return results[results.length - 1];
  }

  return {
    call,
    sendMessage,
    // رياكت على رسالة صاحبك. البوتات بتحط رياكت واحد لكل رسالة، والإيموجي
    // لازم يكون من الليستة المسموحة في توثيق setMessageReaction.
    supportsReactions: true,
    setReaction: (chatId, messageId, emoji) =>
      call('setMessageReaction', {
        chat_id: chatId,
        message_id: messageId,
        reaction: emoji ? [{ type: 'emoji', emoji }] : []
      }),
    editMessage: (chatId, messageId, text, extra = {}) =>
      call('editMessageText', { chat_id: chatId, message_id: messageId, text, ...extra }),
    // بتستخدمها رسالة الحالة: بنمسحها بعد ما الرد النهائي يوصل
    deleteMessage: (chatId, messageId) =>
      call('deleteMessage', { chat_id: chatId, message_id: messageId }),
    answerCallback: (callbackId, text) => call('answerCallbackQuery', { callback_query_id: callbackId, text }),
    sendChatAction: (chatId, action = 'typing') => call('sendChatAction', { chat_id: chatId, action }).catch(() => null),
    sendPhoto: (chatId, filePath, caption) => {
      const fs = require('fs');
      const form = new FormData();
      form.append('chat_id', String(chatId));
      if (caption) form.append('caption', String(caption).slice(0, 1000));
      form.append('photo', new Blob([fs.readFileSync(filePath)]), require('path').basename(filePath));
      return fetch(`${base}/sendPhoto`, { method: 'POST', body: form }).then((r) => r.json());
    },
    sendDocument: (chatId, filePath, caption) => {
      const fs = require('fs');
      const form = new FormData();
      form.append('chat_id', String(chatId));
      if (caption) form.append('caption', String(caption).slice(0, 1000));
      form.append('document', new Blob([fs.readFileSync(filePath)]), require('path').basename(filePath));
      return fetch(`${base}/sendDocument`, { method: 'POST', body: form }).then((r) => r.json());
    },
    // تنزيل ملف صاحبك اللي بعته على تليجرام. بيرجع المسار اللي اتحفظ فيه.
    downloadFile: async (fileId, destPath) => {
      const fs = require('fs');
      const path = require('path');
      const info = await call('getFile', { file_id: fileId });
      if (!info || !info.file_path) throw new Error('تليجرام مرجّعش مسار الملف');
      // base أصلاً فيها /bot<token>، ورابط الملف بيتبني من apiBase مش منها
      const res = await fetch(`${config.telegram.apiBase}/file/bot${config.telegram.token}/${info.file_path}`);
      if (!res.ok) throw new Error(`تنزيل الملف: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      return { path: destPath, bytes: buf.length, remotePath: info.file_path };
    },
    getUpdates: (offset, timeoutSec) =>
      call('getUpdates', {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message', 'callback_query']
      }, { timeoutMs: (timeoutSec + 15) * 1000 }),
    setMyCommands: (commands) => call('setMyCommands', { commands }).catch(() => null),
    getMe: () => call('getMe')
  };
}

module.exports = { createTelegram };
