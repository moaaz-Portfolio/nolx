'use strict';
// حالة المحادثة: مفتاح واحد لكل شات، والقناة جزء من المفتاح.
//
// اللي حصل في الاستخدام الحقيقي: صاحب الحساب فتح موقع في محادثة واتساب، وبعدها
// سأل في تليجرام، فالبوت رد عليه كأنه لسه في واتساب وكرر إن الموقع مفتوح.
// السبب إن الحالة (الصفحة المفتوحة، والشغل، والسياق المعلّق) كانت واحدة
// للعملية كلها، مش لكل شات.
//
// القاعدة هنا: المفتاح هو القناة + رقم الشات، مش رقم الشات لوحده. واتساب
// بيستخدم `wa:<jid>` كرقم شات من الأول، فالقناة باينة في المفتاح؛ تليجرام
// أرقامه عريانة، فبنضيف القناة. النتيجة مفتاح واحد شكل ثابت:
//   telegram:9281883187
//   whatsapp:201156323742@s.whatsapp.net
//   whatsapp:120363000000000000@g.us
//
// ومحاولة تقرا شات تاني بترمي CROSS_CHAT_ACCESS برسالة واضحة، مش بترجع
// بيانات شات تاني. الفشل مقفول: اللي مش متسجل تحت مفتاح الشات الحالي مش موجود.

const WA_PREFIX = 'wa:';
// مفتاح الشات الوهمي: للنداءات اللي مش جاية من شات أصلاً (اختبار، سطر أوامر).
// مش حالة عالمية — ده مفتاح زي أي مفتاح، ومحدش بيوصله من شات حقيقي.
const DEFAULT_SCOPE = 'default';

function isWhatsAppChat(chatKey) {
  return String(chatKey == null ? '' : chatKey).startsWith(WA_PREFIX);
}

// scopeOf بياخد { chatId, channel } أو رقم شات لوحده. القناة اللي بتتقال صراحة
// بتغلب اللي بتتفهم من الشكل، والرقم بيتشال منه بادئة واتساب عشان المفتاح
// مايبقاش فيه القناة مرتين.
function scopeOf(input) {
  const raw = (input && typeof input === 'object') ? input : { chatId: input };
  const chatId = String(raw.chatId == null ? '' : raw.chatId).trim();
  if (!chatId) return DEFAULT_SCOPE;
  const wa = isWhatsAppChat(chatId);
  const declared = String(raw.channel == null ? '' : raw.channel).trim().toLowerCase();
  const channel = declared || (wa ? 'whatsapp' : 'telegram');
  const id = wa ? chatId.slice(WA_PREFIX.length) : chatId;
  return `${channel}:${id}`;
}

function sameScope(a, b) {
  return String(a == null ? '' : a).trim() === String(b == null ? '' : b).trim();
}

// الحاجز. بيرمي، مش بيرجع بوليان: اللي بينده لازم يوقف، مش يكمّل بالغلط.
function assertScope(current, requested) {
  const here = String(current == null ? '' : current).trim();
  const want = String(requested == null ? '' : requested).trim();
  if (!want || want === here) return here;
  const err = new Error(`الجلسة "${want}" مش بتاعة الشات ده ("${here}"). كل شات ليه حالته لوحده — مفيش قراءة ولا كتابة بين الشاتات.`);
  err.code = 'CROSS_CHAT_ACCESS';
  err.currentScope = here;
  err.requestedScope = want;
  throw err;
}

// مخزن الحالة: شات -> مفاتيح. كل شات ليه دلو لوحده، ومفيش دلو مشترك.
// ttlMs اختياري: صفر معناه مفيش صلاحية، واللي بيسأل هو اللي يقرر.
function createChatState({ ttlMs = 0, now = () => Date.now() } = {}) {
  const buckets = new Map(); // scope -> Map(key -> { value, at })
  const keyOf = (scope) => String(scope == null || scope === '' ? DEFAULT_SCOPE : scope);

  function bucket(scope) {
    const k = keyOf(scope);
    if (!buckets.has(k)) buckets.set(k, new Map());
    return buckets.get(k);
  }

  function alive(row) {
    if (!row) return false;
    if (!ttlMs) return true;
    return (now() - Number(row.at || 0)) < ttlMs;
  }

  function get(scope, key) {
    const b = bucket(scope);
    const k = String(key);
    const row = b.get(k);
    if (!alive(row)) { b.delete(k); return null; }
    return row.value;
  }

  function has(scope, key) {
    const b = bucket(scope);
    const k = String(key);
    const row = b.get(k);
    if (!alive(row)) { b.delete(k); return false; }
    return true;
  }

  function set(scope, key, value) {
    bucket(scope).set(String(key), { value, at: now() });
    return value;
  }

  function clear(scope, key) {
    return bucket(scope).delete(String(key));
  }

  function clearScope(scope) {
    return buckets.delete(keyOf(scope));
  }

  function keys(scope) {
    return [...bucket(scope).keys()];
  }

  function scopes() {
    return [...buckets.keys()];
  }

  return { get, has, set, clear, clearScope, keys, scopes, assertScope, scopeOf };
}

module.exports = {
  createChatState,
  scopeOf,
  assertScope,
  sameScope,
  isWhatsAppChat,
  WA_PREFIX,
  DEFAULT_SCOPE
};
