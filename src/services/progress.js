'use strict';
// رسالة حالة واحدة لكل مهمة.
//
// المشكلة القديمة: كل استدعاء أداة كان بيبعت رسالة تليجرام جديدة، فطلب واحد كان
// بيطلع ٦-٧ رسايل ورا بعض. هنا بنبعت رسالة واحدة بس، ونعدّلها مع كل خطوة.
// ولما المهمة تخلص، رسالة الحالة بتتحوّل لحالتها الأخيرة (تعديل)، مش بتتمسح:
// المسح في واتساب بيبان في الشات «تم حذف هذه الرسالة» تحت رسالة صاحبك، وده
// بيتقري كأن رسالته هي اللي اتمسحت.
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
    const startedAt = Date.now();
    let chain = Promise.resolve();

    // كل التعديلات بتمشي في طابور واحد عشان ميحصلش تعديلين على نفس الرسالة في نفس اللحظة
    const run = (fn) => {
      chain = chain.then(fn).catch((err) => {
        if (logger) logger.debug('progress: ' + ((err && err.message) || err));
      });
      return chain;
    };

    // نهاية المهمة: رسالة الحالة بتتحول لحالتها الأخيرة، مش بتتمسح. المسح في
    // واتساب بيطلع في الشات «تم حذف هذه الرسالة» تحت رسالة صاحبك. ولو التعديل
    // مش متاح، بنسيب الرسالة زي ما هي — أحسن من سطر حذف مش مفهوم.
    async function settleStatus() {
      if (!messageId) return;
      const id = messageId;
      messageId = null;
      const mins = Math.max(0, Math.round((Date.now() - startedAt) / 60000));
      const finalLine = mins >= 1 ? `✅ تم في ${mins} دقيقة` : '✅ تم';
      try {
        await tg.editMessage(chatId, id, finalLine, { allowResend: false });
      } catch (err) {
        if (logger) logger.debug('progress: تعديل رسالة الحالة الأخير فشل — ' + ((err && err.message) || err));
      }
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
          await settleStatus();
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
