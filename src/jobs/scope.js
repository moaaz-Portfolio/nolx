'use strict';
// نطاق الشغل في الخلفية.
//
// الشغل بيفضل في الشات اللي طلبه. قبل كده العامل كان بيحوّل شغل واتساب على
// رقم صاحب الحساب في تليجرام، بحجة إن العامل مالوش جلسة واتساب — فالنتيجة إن
// مهمة اتطلبت في واتساب كانت بتتعمل في تليجرام: صفوف المهمة، وأدوات المتصفح،
// والأسئلة، كلها بتظهر في شات تاني. ده تسريب بين شاتين، ومش حل لمشكلة الإرسال.
//
// الحل الصح: التنفيذ في شات الشغل زي ما هو، والإرسال اللي العامل مش قادر
// يوصّله بيمر على صندوق رسايل الشغل (job_messages) والمضيف بيبعته على قناته.
const WA_PREFIX = 'wa:';

function jobScope({ job, config } = {}) {
  const row = job || {};
  const chatId = String(row.chat_id == null ? '' : row.chat_id);
  const channel = String(row.channel || (chatId.startsWith(WA_PREFIX) ? 'whatsapp' : 'telegram'));
  // القناة اللي العملية دي تقدر تبعت عليها بنفسها: تليجرام بس، ولو التوكن موجود.
  // واتساب جلسة العامل مش معاها، فرسايله بتمر على صندوق الشغل.
  const canSendDirect = channel === 'telegram' && !!(config && config.telegram && config.telegram.token);
  return { chatId, channel, canSendDirect };
}

module.exports = { jobScope };
