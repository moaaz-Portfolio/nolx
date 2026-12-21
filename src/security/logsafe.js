'use strict';
// سطر اللوج مش مكان البيانات الشخصية.
//
// الريبو عام، ولوجات GitHub Actions مقروءة لأي حد عنده وصول للريبو. الـchat id،
// ورقم المرسل، ونص رسالة، واسم ملف بعته — كلها بيانات شخصية، ومش لازم تطلع في
// لوج بيتقرا من برّه. اللي محتاجينه للتشخيص: القناة، نوع الشات، الدور، القرار،
// ومعرّف ربط قصير يربط السطور ببعض من غير ما يقول مين ولا فين.
//
// اللي بيتسجل: channel/type/role/decision/corr. اللي مبيتسجلش خالص: chat id،
// رقم، نص، اسم ملف. ولو حد محتاج النص على جهاز محلي، NOLX_LOG_TEXT=1 بيشغّله،
// وبعدها النص بيروح على مستوى debug مش info.
const crypto = require('crypto');

// معرّف ربط ٨ حروف hex: ثابت للشات الواحد، ومش بيرجع منه الـid.
function corr(chatId) {
  const s = String(chatId == null ? '' : chatId);
  if (!s) return '--------';
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
}

// أي قيمة حساسة (رقم، jid، اسم ملف) بتتسجل كـtag مش كنصها.
function tag(value) {
  const s = String(value == null ? '' : value);
  if (!s) return '-';
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
}

// النص بيتسجل بس على جهاز محلي فتحه بنفسه.
function textEnabled() {
  return String(process.env.NOLX_LOG_TEXT || '') === '1';
}

// سطر نص حر (رسالة، خطوة، رد) — بيطلع على debug، وبس لو المفتاح مفتوح.
function textLine(logger, line) {
  if (!textEnabled() || !logger || typeof logger.debug !== 'function') return;
  logger.debug(line);
}

module.exports = { corr, tag, textEnabled, textLine };
