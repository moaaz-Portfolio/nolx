'use strict';
// مين اللي بيتكلم: صاحب الحساب ولا عضو في جروب.
//
// الحصر كله هنا وفي مكان واحد: الدور بيتحسب من نوع الشات، وأنهي أدوات مسموحة
// لكل دور. مفيش مطابقة أسماء أدوات ولا قايمة كلمات — الأداة اللي عايزة تبقى
// متاحة لعضو عادي بتقولها بنفسها (`audience: 'guest'` في تعريفها)، والغياب
// معناه صاحب الحساب بس. يعني أداة جديدة تتضاف ومحدش كتب عنها حاجة = مقفولة
// على العضو، مش مفتوحة بالغلط.
const { RISK } = require('./permissions');

const ROLES = { OWNER: 'owner', GUEST: 'guest' };

// تليجرام: group و supergroup جروبات. القناة (channel) مش جروب — البوت
// مبيقدرش يرد فيها — والخاص (private) مش جروب.
const GROUP_TYPES = new Set(['group', 'supergroup']);

function isGroupChat(chatType) {
  return GROUP_TYPES.has(String(chatType || '').toLowerCase());
}

// القرار الوحيد: الخاص لصاحبه بس زي ما كان، والجروب لأي عضو.
// `isOwner` جاي من القناة نفسها (تليجرام بيقارن رقم المرسل، واتساب بيقارن رقم
// صاحبه) — مش بيتحسب هنا، عشان يفضل مصدر واحد للحقيقة.
function roleFor({ chatType, isOwner }) {
  if (isGroupChat(chatType)) return isOwner ? ROLES.OWNER : ROLES.GUEST;
  return isOwner ? ROLES.OWNER : null;
}

// الأداة آمنة لعضو عادي لما تكون بتقرا بس (خطر ٠)، والأداة نفسها معلنة إنها
// للعضو. الشرطين مع بعض: إعلان الأداة لوحده مش كفاية، وقراءة بس لوحدها مش
// كفاية (قراءة ملفات صاحب الحساب قراءة برضه).
function allows(role, tool) {
  if (role === ROLES.OWNER) return true;
  if (role !== ROLES.GUEST) return false;
  return !!tool && tool.audience === ROLES.GUEST && Number(tool.risk) === RISK.READ;
}

function filter(role, tools) {
  const out = new Map();
  for (const [name, tool] of tools) if (allows(role, tool)) out.set(name, tool);
  return out;
}

// قرار واحد بيرجّع الدور وسطر اللوج. السطر بيتكتب لكل رسالة داخلة، وبيقول
// الشات ونوعه والمرسل والنتيجة وليه — الرسالة اللي مبتوصلش خالص (زي privacy
// mode في تليجرام) مش بتعدي من هنا، فغياب السطر نفسه معناه إن البوت مش شايفها.
function decide({ channel, chatType, isOwner, corr = '--------' }) {
  const type = String(chatType || 'private');
  const role = roleFor({ chatType: type, isOwner });
  const who = `channel=${channel} type=${type} corr=${corr}`;
  if (!role) return { role: null, allowed: false, line: `${who} role=none decision=denied` };
  return { role, allowed: true, line: `${who} role=${role} decision=accepted` };
}

// كل نداء أداة لازم يكون معاه دور اللي طالبها. الأدوات اللي بتقرا الدور
// (زي التنزيل اللي بيكتب ملف) بتفشل مفتوحة لو الدور غاب، فبنقفلها من نقطة
// واحدة قبل ما الأداة تشتغل. دالة صافية عشان الاختبار يمسكها من غير وكيل.
function requireRole(ctx) {
  const role = ctx && ctx.role;
  if (!role) throw new Error('نداء أداة من غير دور: مين اللي طالبها مش معروف');
  return role;
}

module.exports = { ROLES, GROUP_TYPES, isGroupChat, roleFor, allows, filter, decide, requireRole };
