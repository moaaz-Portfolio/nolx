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
//
// corr مفتاح HMAC بمفتاح سرّي (LOG_CORR_KEY)، مش hash عادي: الـid هنا رقم
// تليفون، وsha256 عريان على رقم بيتفك بالبحث — فضائته ٢^٣٢ والمرشحين ٤×١٠^٨،
// يعني مطابقة واحدة بتقول الرقم. من غير المفتاح مفيش corr خالص (fail closed).
const crypto = require('crypto');

// المفتاح مش موجود = corr مقفول، والقيمة دي بتتسجل بدل الهاش.
const PLACEHOLDER = 'disabled';
const CORR_LEN = 16;
let warned = false;

function secretKey() {
  return String(process.env.LOG_CORR_KEY || '').trim();
}

function digest(value, len) {
  const s = String(value == null ? '' : value);
  const k = secretKey();
  if (!k) {
    if (!warned) {
      warned = true;
      console.error('logsafe: LOG_CORR_KEY مش مضبوط — corr مقفول، وبيتسجل corr=' + PLACEHOLDER);
    }
    return PLACEHOLDER;
  }
  return crypto.createHmac('sha256', k).update(s).digest('hex').slice(0, len);
}

// معرّف ربط ١٦ حرف hex: ثابت للشات الواحد، ومش بيرجع منه الـid من غير المفتاح.
function corr(chatId) {
  const s = String(chatId == null ? '' : chatId);
  if (!s) return '--------';
  return digest(s, CORR_LEN);
}

// أي قيمة حساسة (رقم، jid، اسم ملف) بتتسجل كـtag مش كنصها.
function tag(value) {
  const s = String(value == null ? '' : value);
  if (!s) return '-';
  return digest(s, CORR_LEN);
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
