'use strict';
// موزّع القنوات. الوكيل وبوابة الموافقة ورسالة الحالة والمجدول كلهم بيستخدموا
// `tg` واحد. هنا بقى `tg` ده بيبص على مفتاح الشات ويقرر يبعته فين:
//   wa:<jid>  → واتساب
//   غير كده   → تليجرام (أرقام الشات القديمة زي ما هي)
// عشان كده مفيش نسخة تانية من الوكيل، ومفيش تغيير في صفوف قاعدة البيانات.
const { isWhatsAppKey } = require('./whatsapp');

function createChannels({ logger, telegram, whatsapp }) {
  function pick(chatKey) {
    if (isWhatsAppKey(chatKey)) {
      if (!whatsapp) throw new Error('قناة واتساب مش متشغلة في الإعدادات');
      return whatsapp;
    }
    if (!telegram) throw new Error('قناة تليجرام مش متشغلة في الإعدادات');
    return telegram;
  }

  const call = (method) => (chatKey, ...args) => pick(chatKey)[method](chatKey, ...args);

  return {
    channelOf: (chatKey) => (isWhatsAppKey(chatKey) ? 'whatsapp' : 'telegram'),
    // تليجرام عنده أزرار جوه الرسالة، واتساب لأ. بوابة الموافقة بتسأل هنا.
    supportsButtons: (chatKey) => {
      try { return pick(chatKey).supportsInlineButtons !== false; } catch (_) { return false; }
    },
    isAvailable: (channel) => (channel === 'whatsapp' ? !!whatsapp : !!telegram),
    sendMessage: call('sendMessage'),
    editMessage: call('editMessage'),
    deleteMessage: call('deleteMessage'),
    sendChatAction: call('sendChatAction'),
    // الرياكت: القناة اللي بتدعمه بتقول كده بنفسها. اللي مش بتدعمه بترجع
    // false، والقرار بيحوّل الرياكت لكلام أو سكوت بدل ما يضيع.
    supportsReactions: (chatKey) => {
      try { return pick(chatKey).supportsReactions === true; } catch (_) { return false; }
    },
    setReaction: (chatKey, messageId, emoji) => {
      const t = pick(chatKey);
      if (typeof t.setReaction !== 'function') throw new Error('القناة دي مفيهاش رياكت');
      return t.setReaction(chatKey, messageId, emoji);
    },
    sendPhoto: call('sendPhoto'),
    sendDocument: call('sendDocument'),
    answerCallback: (chatKey, ...args) => {
      const t = pick(chatKey);
      return typeof t.answerCallback === 'function' ? t.answerCallback(chatKey, ...args) : null;
    },
    // للّوج والاختبارات
    _pick: pick,
    logger
  };
}

module.exports = { createChannels };
