'use strict';
// رسالة حالة واحدة لكل مهمة.
//
// المشكلة القديمة: كل استدعاء أداة كان بيبعت رسالة تليجرام جديدة، فطلب واحد كان
// بيطلع ٦-٧ رسايل ورا بعض. هنا بنبعت رسالة واحدة بس، ونعدّلها مع كل خطوة.
// ولما المهمة تخلص بنمسح رسالة الحالة، فبيفضل في الشات رد واحد: الرد النهائي.
//
// القاعدة اللي بيحرسها الملف ده: رسالة داخلة من صاحبك = رسالة واحدة خارجة.

function createProgress({ tg, logger, config = {} }) {
  const enabled = config.notifyProgress !== false;
  const configuredMinEditMs = Number(config.progress && config.progress.minEditMs);
  const defaultMinEditMs = Number.isFinite(configuredMinEditMs) ? configuredMinEditMs : 1200;

  function begin(chatId, opts = {}) {
    const minEditMs = opts.minEditMs === undefined ? defaultMinEditMs : Number(opts.minEditMs) || 0;
    let messageId = null;
    let lastText = '';
    let lastEditAt = 0;
    let closed = false;
    let chain = Promise.resolve();

    // كل التعديلات بتمشي في طابور واحد عشان ميحصلش تعديلين على نفس الرسالة في نفس اللحظة
    const run = (fn) => {
      chain = chain.then(fn).catch((err) => {
        if (logger) logger.debug('progress: ' + ((err && err.message) || err));
      });
      return chain;
    };

    async function clearStatus() {
      if (!messageId) return;
      const id = messageId;
      messageId = null;
      try {
        if (typeof tg.deleteMessage === 'function') {
          await tg.deleteMessage(chatId, id);
          return;
        }
      } catch (err) {
        if (logger) logger.debug('progress: مسح رسالة الحالة فشل — ' + ((err && err.message) || err));
      }
      // لو المسح مش متاح، بنحوّلها لعلامة صغيرة بدل ما نسيبها على "بستخدم…"
      try { await tg.editMessage(chatId, id, '✅'); } catch (_) {}
    }

    // تعديل رسالة الحالة. بتتنده كتير، فبتهدّي نفسها: نفس النص مش بيتكرر،
    // والتعديلات المتلاحقة أسرع من minEditMs بتتشال.
    function status(line) {
      const text = String(line == null ? '' : line).trim();
      if (!enabled || closed || !text) return Promise.resolve();
      if (text === lastText) return Promise.resolve();
      const now = Date.now();
      if (messageId && now - lastEditAt < minEditMs) return Promise.resolve();
      lastEditAt = now;
      return run(async () => {
        if (!messageId) {
          const sent = await tg.sendMessage(chatId, `⏳ ${text}`);
          messageId = (sent && sent.message_id) || null;
        } else {
          await tg.editMessage(chatId, messageId, `⏳ ${text}`);
        }
        lastText = text;
      });
    }

    // نهاية المهمة: رد واحد بس، وبعدها مسح رسالة الحالة.
    // الرد بيتبعت الأول عشان لو المسح فشل يبقى الرد وصل مش العكس.
    function finish(text) {
      if (closed) return chain;
      closed = true;
      const body = String(text == null ? '' : text);
      return run(async () => {
        let sent = null;
        try {
          if (body.trim()) {
            try {
              sent = await tg.sendMessage(chatId, body);
            } catch (err) {
              if (logger) logger.error('progress: مقدرتش أبعت الرد النهائي — ' + ((err && err.message) || err));
            }
          }
        } finally {
          await clearStatus();
        }
        return sent;
      });
    }

    return {
      status,
      finish,
      get messageId() { return messageId; },
      get closed() { return closed; }
    };
  }

  return { begin, enabled };
}

module.exports = { createProgress };
