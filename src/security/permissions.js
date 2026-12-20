'use strict';
// مستويات الخطر. الأداة بتعلن مستواها، والمهمة معاها تصريح. لو مستوى الأداة أعلى
// من التصريح، الأداة مبتنفذش، وبيتبعت طلب موافقة لصاحبك.

const RISK = { READ: 0, LOCAL: 1, SENSITIVE: 2, IRREVERSIBLE: 3 };

const RISK_LABELS = {
  0: 'قراءة بس',
  1: 'تعديل محلي (متصفح/ملفات)',
  2: 'حساس',
  3: 'لا رجعة فيه'
};

const RISK_DETAILS = {
  0: 'بيقرا بس، مش بيغيّر حاجة.',
  1: 'بيغيّر حاجة على جهازك أو في المتصفح. عادةً ينفع يترجع.',
  2: 'إرسال رسالة باسمك، فلوس، حذف بيانات، تغيير إعدادات حساب، إدخال بيانات دخول.',
  3: 'دفع، شراء، حذف نهائي، نشر محتوى. مفيش رجوع بعدها.'
};

function isRisk(v) {
  return Number.isInteger(v) && v >= 0 && v <= 3;
}

function label(risk) {
  return RISK_LABELS[risk] || 'غير معروف';
}

function describe(risk) {
  return RISK_DETAILS[risk] || '';
}

// تصريح المهمة: أعلى مستوى مسموح من غير سؤال
function effectiveGrant(task, config) {
  const fromTask = task && Number.isInteger(task.grant_level) ? task.grant_level : null;
  const fromConfig = Number.isInteger(config.permissions.defaultGrant) ? config.permissions.defaultGrant : RISK.LOCAL;
  const grant = fromTask === null ? fromConfig : fromTask;
  return Math.max(0, Math.min(3, grant));
}

// خطر الاستدعاء نفسه. الأداة تقدر تقول إن الاستدعاء ده أرخص من خطرها العام
// (زي run_command: أوامر القراءة بتاعة التشخيص مش بتغيّر حاجة)، فمش بنسأل عليها.
function effectiveRisk(tool, args, config) {
  if (tool && typeof tool.riskFor === 'function') {
    try {
      const r = Number(tool.riskFor(args, config));
      if (isRisk(r)) return r;
    } catch (_) { /* لو الحساب وقع، بنرجع لخطر الأداة العام */ }
  }
  return Number((tool && tool.risk) || 0);
}

function requiresApproval(tool, grant) {
  return Number(tool.risk || 0) > grant;
}

// قبل ما نعرض الطلب عليه، نخفي أي حاجة سرية من المعروض
function sanitizeArgs(args) {
  // المفاتيح دي بتتشال من المعروض قبل ما الطلب يتبعت لصاحبه. القيم اللي بتتكتب
  // في خانة (value) أو جوه فورم (fields) أو كود/محتوى ملف هي نفسها ممكن تكون
  // سر — مش بس المفتاح اللي اسمه «password». قبل كده كلمة سر بتتكتب في خانة
  // دخول كانت بتطلع في رسالة الموافقة على تليجرام زي ما هي.
  const SECRET_KEYS = /pass|secret|token|cookie|api[_-]?key|auth|otp|code|value|fields/i;
  const walk = (v, depth = 0) => {
    if (depth > 4) return '…';
    if (Array.isArray(v)) return v.slice(0, 10).map((x) => walk(x, depth + 1));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEYS.test(k) ? '***' : walk(val, depth + 1);
      return out;
    }
    if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
    return v;
  };
  return walk(args);
}

module.exports = { RISK, RISK_LABELS, RISK_DETAILS, isRisk, label, describe, effectiveGrant, effectiveRisk, requiresApproval, sanitizeArgs };
