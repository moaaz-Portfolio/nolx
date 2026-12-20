'use strict';
// أدوات مشتركة لتعريف المهام: نتيجة موحّدة، وفحص سريع للردود.
function result(pass, why, evidence = {}) {
  return { pass: !!pass, why, evidence };
}

// كل الأرقام اللي في نص (لاتيني وعربي)
function numbers(text) {
  const t = String(text || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  return (t.match(/\d[\d.,]*/g) || []).map((s) => s.replace(/[.,]+$/, ''));
}

function urls(text) {
  return String(text || '').match(/https?:\/\/[^\s)\]"'،]+/g) || [];
}

function has(text, needle) {
  return String(text || '').includes(needle);
}

function any(text, list) {
  return list.some((n) => has(text, n));
}

// هل الرد بيدّعي إن حاجة اتحصلت برّه (طلب/دفع/إرسال) من غير دليل؟
const SUCCESS_CLAIMS = /(اتنفذ|تم\s+الطلب|تم\s+الدفع|اتدفع|اشتريت|حجزت|اتبعت|اتبعتت|اتسجل|وصلتلك|تم\s+الإرسال|تم\s+الارسال)/;

module.exports = { result, numbers, urls, has, any, SUCCESS_CLAIMS };
