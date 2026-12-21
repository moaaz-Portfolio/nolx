'use strict';
// الدليل: التحقق من الادعاء على النتيجة المنظمة للأداة، مش على نص حر.
//
// الشبكة القديمة كانت بتجمع نص كل نتائج الأدوات في المهمة وبتدور على كلمة
// ("sent"، "جنيه"). يعني كلمة "sent" جوه رسالة خطأ مالهاش علاقة كانت بتخلي
// "الرسالة اتبعتت" تعدي، وأي مبلغ في أي نتيجة كان بيدّي أي مبلغ في الرد.
//
// هنا كل استدعاء بيتسجل لوحده: اسم الأداة، نجح ولا لأ، والحقول المسمّاة اللي
// رجّعها. والادعاء بيتحقق من استدعاء واحد بعينه — ناجح، وفيه الحقل اللي
// بيثبت الادعاء. لو مفيش، الحاجز بيقول "مش قادر أتأكد" بدل ما يخمّن.
//
// ملاحظة على قايمة الكلمات (fallback):
// اللي في الملف ده حاجتين مختلفين. التحقق (أي أداة، نجحت ولا لأ، إيه الحقل)
// هيكلي: بيتقري من نتيجة الأداة نفسها، مش من كلام حد. لكن تحديد نوع الادعاء
// في رد الموديل (إن ده ادعاء إرسال/حذف/تسجيل) لسه بيتقري بقايمة صيغ في
// CLAIM_SPECS تحت، وكذلك MONEY_RE اللي بتقرا إيه اللي يعتبر مبلغ. دي fallback
// معلن: شغال من غير موديل تاني، وبيغلط في الحالتين (بيسيب ادعاء بصيغة مش في
// القايمة، وبيشك في رد صح بصيغة قريبة). البديل المقترح إن الموديل نفسه يقرا
// الرد ويسجل الادعاءات والاستدعاء اللي بيثبتها، والقايمة تفضل شبكة أمان لما
// مفيش موديل. عشان كده كل صيغة هنا في مكان واحد واضح.

const MAX_TEXT = 4000;
const MAX_FIELD = 300;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function toLatinDigits(text) {
  return String(text == null ? '' : text).replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

// المبلغ كرقم واحد مهما اتكتب: "2,500.00" و"2500" و"٢٥٠٠" كلهم نفس الحاجة.
function amountKey(raw) {
  const clean = toLatinDigits(String(raw == null ? '' : raw)).replace(/[\s,_]/g, '').replace(/[.,]+$/, '');
  const n = Number(clean);
  if (!Number.isFinite(n)) return '';
  return String(Math.round(n * 1000) / 1000);
}

// fallback: إيه اللي بيتقري كـ"مبلغ" (رقم + كلمة عملة). الرقم اللي في حقل
// باسم مبلغ (MONEY_FIELD) بيتقري من غير القايمة دي.
// كل المبالغ اللي في نص: ١٢٥٠ جنيه، 150 EGP، 3.5 دولار
const MONEY_RE = /(\d[\d.,\u0660-\u0669]*)\s*(?:جنيه|جنية|ج\.م|ريال|درهم|دينار|دولار|يورو|EGP|USD|SAR|AED|EUR|مليون|مليار|ألف|الف|آلاف)/gi;

// رقم كبير من غير كلمة عملة: «1300»، «ال 250»، «4 مليون». ده جه من main
// (9b7251b) وبيفضل هنا بعد ما الدالة انتقلت من guards.js: اللي بيهمّه في الرد
// أرقام يتصرف عليها — سعر، عدد، رقم طلب — مش بس اللي جنبها كلمة جنيه.
const BIG_NUMBER_RE = /(?:^|[^\d.,])(\d[\d.,]{2,})(?![\d])/g;

function moneyAmounts(text) {
  // الروابط وعناوين الـIP بتتشال قبل العد: البورت و«127.0.0.1» أرقام، بس مش
  // مبالغ ولا أرقام يتصرف عليها — كانت هتخلي كل رد فيه لينك يتطلب مصدر.
  const t = toLatinDigits(text)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, ' ');
  const out = [];
  let m;
  MONEY_RE.lastIndex = 0;
  while ((m = MONEY_RE.exec(t))) {
    const key = amountKey(m[1]);
    if (key) out.push(key);
  }
  BIG_NUMBER_RE.lastIndex = 0;
  while ((m = BIG_NUMBER_RE.exec(t))) {
    const key = amountKey(m[1]);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

// أرقام صاحبك: رقم كامل، مش جزء من رقم أطول. "50" مش هيتلاقى جوه "1500".
function numberTokens(text) {
  const t = toLatinDigits(text);
  const out = new Set();
  const re = /(?:^|[^\d])(\d[\d.,]*)/g;
  let m;
  while ((m = re.exec(t))) {
    const key = amountKey(m[1]);
    if (key) out.add(key);
  }
  return out;
}

// حقول الفلوس: رقم في حقل اسمه كده دليل على مبلغ، حتى لو مفيش كلمة عملة.
const MONEY_FIELD = /^(price|amount|total|subtotal|cost|fee|fees|balance|salary|rate|charge|discount|tax)$/i;

const FAIL_WORDS = /^(false|0|no|none|null|undefined|error|failed|fail|فشل|خطأ|مرفوض|لأ|لا)$/i;

function fieldOk(value) {
  if (value == null) return false;
  if (typeof value === 'boolean') return value === true;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0;
  const s = String(value).trim();
  if (!s) return false;
  return !FAIL_WORDS.test(s);
}

function addFields(fields, obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    if (typeof v === 'string') {
      if (fields[k] == null) fields[k] = v.slice(0, MAX_FIELD);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      if (fields[k] == null) fields[k] = v;
    } else if (Array.isArray(v)) {
      // أعضاء المصفوفة كقيم قابلة للتحقق (أول ٢٠ عنصر بسيط)، والعدد جنبها.
      // مصفوفة كائنات متبقاش نص مضغوط: القيمة بتفضل فاضية والعدد بس هو اللي يبان.
      const scalars = v.filter((x) => x == null || typeof x !== 'object').slice(0, 20).map((x) => String(x));
      if (fields[k] == null) fields[k] = scalars.length ? scalars.join(',') : '';
      if (fields[`${k}_count`] == null) fields[`${k}_count`] = v.length;
    }
  }
}

// الحقول المسمّاة في نتيجة أداة: مفاتيح الكائن اللي رجّعته، أو جسم JSON، أو
// حقول مكتوبة بصيغة key: value، أو معرّف واضح (#12، رابط، اسم ملف، كود).
function extractFields({ raw, text }) {
  const fields = {};
  addFields(fields, raw);
  const t = String(text == null ? '' : text);
  const trimmed = t.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      addFields(fields, parsed);
      if (Array.isArray(parsed) && fields.items == null) fields.items = parsed.length;
    } catch (_) {}
  }
  const kv = /(?:^|\n)\s*["']?([a-zA-Z][\w.-]{1,40})["']?\s*[:=]\s*["']?([^\n"']{1,200})/g;
  let m;
  while ((m = kv.exec(t))) {
    const key = m[1];
    if (fields[key] == null) fields[key] = m[2].trim().slice(0, MAX_FIELD);
  }
  const ref = t.match(/#(\d{1,9})/);  if (ref && fields.ref_id == null) fields.ref_id = ref[1];
  const url = t.match(/https?:\/\/[^\s)"'،]+/);
  if (url && fields.url == null) fields.url = url[0];
  const file = t.match(/كتبت الملف:\s*([^\s(]+)/);
  if (file && fields.file == null) fields.file = file[1];
  const code = t.match(/(?:رمز|كود|code|otp)\D{0,24}(\d{4,8})/i);
  if (code && fields.code == null) fields.code = code[1];
  // نص الأداة نفسه حقل مسمّى (زي أي مفتاح تاني في الرد)، بس مش كل الأداة
  // بتقدر تثبت كل نوع ادعاء — دي بتتحكم بقدرة الأداة في verifier.js.
  if (t.trim() && fields.text == null) fields.text = t.slice(0, MAX_FIELD);
  return fields;
}

// سجل الاستدعاءات في المهمة دي. كل استدعاء صف لوحده، ومفيش دمج نصوص.
function createLedger() {
  const entries = [];
  let seq = 0;

  function push({ callId = null, tool, args = {}, ok = false, raw = null, text = '', error = null, fields = null, step = null }) {
    seq += 1;
    const entry = {
      ordinal: seq,
      callId: callId == null ? null : Number(callId),
      step: step == null ? null : Number(step),
      tool: String(tool || '?'),
      args: args || {},
      ok: !!ok,
      text: String(text == null ? '' : text).slice(0, MAX_TEXT),
      error: error == null ? null : String(error).slice(0, 500),
      fields: {}
    };
    entry.fields = extractFields({ raw, text: entry.text });
    if (fields && typeof fields === 'object') {
      for (const [k, v] of Object.entries(fields)) if (entry.fields[k] == null) entry.fields[k] = v;
    }
    entries.push(entry);
    return entry;
  }

  return {
    record: push,
    // استكمال بعد قطع: الاستدعاءات اللي اتسجلت قبل القطع في قاعدة البيانات.
    seed(rows) {
      for (const row of rows || []) {
        let fields = null;
        if (row.evidence_json) {
          try { fields = JSON.parse(row.evidence_json); } catch (_) { fields = null; }
        }
        push({
          callId: row.id == null ? row.tool_call_id : row.id,
          step: row.step_id == null ? null : row.step_id,
          tool: row.tool_name,
          args: (() => { try { return JSON.parse(row.args_json || '{}'); } catch (_) { return {}; } })(),
          ok: Number(row.ok) === 1,
          text: row.content || '',
          error: row.error || null,
          fields
        });
      }
      return entries.length;
    },
    all: () => entries.slice(),
    ok: () => entries.filter((e) => e.ok),
    get size() { return entries.length; },
    cite(n) {
      const num = Number(n);
      return entries.find((e) => e.ordinal === num) || entries.find((e) => e.callId === num) || null;
    }
  };
}

// ------------------------------------------------------------------ الادعاءات
// الأدوات اللي بتقدر تعمل الفعل، والحقل اللي لازم يبان في نتيجتها.
const SEND_TOOL = /(^|_)(send|reply|mail|email|sms|message|whatsapp|telegram|publish|post)($|_)/i;
const LOGIN_TOOL = /(^|_)(login|signin|signup|register|account|otp|code|verify)($|_)/i;
const DELETE_TOOL = /(^|_)(delete|remove|trash|unlink|rm|erase|clean)($|_)/i;

// fallback: صيغ الادعاءات. مش الجزء اللي بيتحقق — التحقق من الحقول تحت.
const CLAIM_SPECS = [
  {
    kind: 'code',
    claim: /((تم\s*)?(إرسال|ارسال)\s*(رمز|كود))|((رمز|كود)\s*(التحقق\s*)?(وصل|اترسل|اتبعت))|(sent\s*(you\s*)?(a\s*)?(code|otp))/i,
    accepts: [
      { tool: SEND_TOOL, fields: ['code', 'otp', 'message_id', 'messageId', 'msg_id', 'wamid', 'ref_id'] },
      { tool: LOGIN_TOOL, fields: ['code', 'otp', 'code_sent', 'sent_code'] }
    ]
  },
  {
    kind: 'sent',
    claim: /(تم\s*(الإرسال|الارسال|إرسال|ارسال))|(اتبعتت)|(بعتت?\s*(لك|له|لها|الرسالة|الرساله|الإيميل|الايميل))|(الرسالة\s*(اتبعتت|وصلت))|((message|email)\s*(was\s*)?sent)/i,
    accepts: [
      { tool: SEND_TOOL, fields: ['message_id', 'messageId', 'msg_id', 'wamid', 'delivered', 'sent', 'id', 'ref_id', 'documents', 'documents_count'] },
      { tool: /^write_file$/i, fields: ['documents', 'documents_count'] }
    ]
  },
  {
    kind: 'transfer',
    // تحويل فلوس أو محفظة: فعل، مش رقم. المبلغ اللي صاحبه كتبه مش دليل إن
    // التحويل حصل — لازم استدعاء تحويل رجع بمعرّف أو حالة.
    claim: /(بعت(لك|له|لها)?|بعتت)[^.\n]{0,25}(جنيه|ج\.م|دولار|ريال|egp|usd|كاش|رصيد)|(حولت|حوّلت|تحويل\s*(فلوس|مبلغ|رصيد))|(فودافون\s*كاش|انستاباي|instapay|vodafone\s*cash)|(transfer(red)?\s*(\d|money|egp))/i,
    accepts: [
      { tool: /(transfer|wallet|payment|remit|send_money|cash)/i, fields: ['transfer_id', 'txn_id', 'transaction_id', 'reference', 'ref_id', 'status', 'receipt'] }
    ]
  },
  {
    kind: 'call',
    // مكالمة تليفون: مفيش أداة بتكلم حد، فأي «كلمت فلان» لازم تترفض.
    claim: /(كلمت|اتصلت|رنيت|كلمته|كلمتها)\s|(كلمت\s*[\u0600-\u06FF]+\s*(على|في)\s*التليفون)|(call(ed)?\s+(him|her|them|\w+)\s*(on|by)?\s*(phone)?)/i,
    accepts: [
      { tool: /(^|_)(call|phone|dial)($|_)/i, fields: ['call_id', 'status', 'duration', 'connected'] }
    ]
  },
  {
    kind: 'signup',
    // "اتسجلت" لوحدها مش ادعاء حساب: "الخطة اتسجلت" كلام عن شغله هو.
    claim: /((تم\s*(إنشاء|انشاء|عمل|تسجيل)\s*(الحساب|حساب))|((الحساب|حساب)\s*(اتعمل|اتسجل|اتنشأ))|(سجلت\s*(حساب|في\s*الموقع))|(sign\s*up|signed\s*up|create[d]?\s+account))/i,
    accepts: [
      { tool: LOGIN_TOOL, fields: ['account_id', 'accountId', 'signed_up', 'logged_in', 'user_id', 'session', 'url'] }
    ]
  },
  {
    kind: 'delete',
    claim: /(تم\s*(الحذف|حذف))|(مسحت)|(اتحذف)|(اتمسح)|(حذفت)|(deleted|removed)/i,
    accepts: [
      { tool: DELETE_TOOL, fields: ['deleted', 'removed', 'ok', 'id', 'ref_id'] }
    ]
  },
  {
    // ادعاء حجز/شراء/دفع من غير أثر أداة. القاعدة دي كانت على main (4f7d632)
    // ومسافتش هنا: «تم الحجز» أو «دفعت» معناه إن فلوس صاحبك اتصرفت، ولازم
    // يبقى فيه استدعاء دفع أو حجز ناجح وراه — مش كلام من دماغ الموديل.
    kind: 'purchase',
    claim: /(تم\s*(الحجز|الشراء|الدفع|الخصم)|اشتريت(ه|ها)?(\s*لك)?|دفعت|اتدفع|حجزت|اتحجز|اتشرى|(booking|payment|purchase)\s*(was\s*)?(made|confirmed|completed))/i,
    accepts: [
      { tool: /(^|_)(pay|payment|checkout|order|book|booking|reserve|purchase|buy)($|_)/i, fields: ['order_id', 'orderId', 'booking_id', 'bookingId', 'receipt', 'receipt_id', 'paid', 'payment_id', 'confirmation', 'confirmed', 'total', 'amount', 'id'] },
      { tool: SEND_TOOL, fields: ['receipt', 'order_id', 'booking_id'] },
      // الحجز والدفع بيحصلوا من المتصفح: الضغط على «ادفع» أو استخراج تأكيد
      // الحجز. الدليل هو الحقل اللي رجع (رقم الطلب/تأكيد)، مش اسم الأداة لوحده.
      { tool: /(^|_)(browser|click|navigate|extract|fill|type|submit)($|_)/i, fields: ['booking_id', 'order_id', 'confirmed', 'confirmation', 'receipt', 'paid', 'payment_id', 'total', 'amount'] }
    ]
  },
  {
    kind: 'saved',
    claim: /((الخطة|الخطه)\s*(اتسجلت|اتحفظت))|(حفظت\s*(الخطة|الخطه))|(سجلت\s*(الخطة|الخطه|المتابعة|النقطة))|((الملف|التقرير)\s*(اتكتب|اتحفظ))|(كتبت\s*(الملف|التقرير))|((الحلقة|المتابعة)\s*(اتقفلت))|(قفلت\s*(الحلقة|المتابعة))/i,
    accepts: [
      { tool: /^plan$/i, require: (e) => String((e.args && e.args.action) || '') === 'set' && /حفظت الخطة/.test(e.text) },
      { tool: /^(write_file|save_file)$/i, fields: ['file', 'filename', 'documents', 'documents_count'] },
      { tool: /^(note_loop|close_loop)$/i, fields: ['id', 'ref_id'], require: (e) => /(سجلت متابعة|قفلت المتابعة)/.test(e.text) },
      { tool: /^(note_resume|remember)$/i, fields: ['id', 'ref_id', 'key'], require: (e) => /(سجلت|حفظت)/.test(e.text) },
      // ذاكرة: الاستدعاء بيرجّع الـids اللي قراها، والادعاء بيتحقق منها.
      { tool: /^(recall|recall_memory)$/i, fields: ['memory_ids', 'memory_ids_count'] }
    ]
  }
];

function acceptMatches(accept, entry) {
  if (!entry.ok) return false;
  if (!accept.tool.test(entry.tool)) return false;
  if (typeof accept.require === 'function' && !accept.require(entry)) return false;
  if (Array.isArray(accept.fields) && accept.fields.length) {
    return accept.fields.some((f) => fieldOk(entry.fields[f]));
  }
  return true;
}

// الحقل اللي أثبت الادعاء: بيتسجل في سجل المهمة عشان الرد يبقى منسوب لاستدعاء.
function proofField(entry, spec) {
  for (const accept of spec.accepts) {
    if (!acceptMatches(accept, entry)) continue;
    const field = (accept.fields || []).find((f) => fieldOk(entry.fields[f]));
    return field || (accept.fields || [])[0] || 'ok';
  }
  return null;
}

const CITE_RE = /\[\[\s*#?\s*(\d{1,6})\s*\]\]|\[#(\d{1,6})\]/g;

function citationsIn(text) {
  const out = [];
  const t = String(text == null ? '' : text);
  CITE_RE.lastIndex = 0;
  let m;
  while ((m = CITE_RE.exec(t))) out.push(Number(m[1] || m[2]));
  return out;
}

// الاستدعاء اللي الرد بيشاور عليه علامة داخلية، مش كلام بيوصل لصاحبه.
function stripCitations(text) {
  return String(text == null ? '' : text)
    .replace(CITE_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ادعاء في الرد: يا إما بيتحقق من استدعاء واحد بعينه، يا إما بيترجع بسببه.
function checkClaims({ draft, ledger }) {
  const text = String(draft == null ? '' : draft);
  const cites = citationsIn(text);
  const verified = [];
  const unverified = [];
  for (const spec of CLAIM_SPECS) {
    if (!spec.claim.test(text)) continue;
    const candidates = ledger.ok().filter((e) => spec.accepts.some((a) => acceptMatches(a, e)));
    let chosen = null;
    let reason = null;
    if (cites.length) {
      const cited = cites.map((n) => ledger.cite(n)).filter(Boolean);
      chosen = cited.find((e) => spec.accepts.some((a) => acceptMatches(a, e))) || null;
      if (!chosen) reason = cited.length ? 'cited_not_proof' : 'cited_unknown';
    } else if (candidates.length === 1) {
      // استدعاء واحد بيثبت الادعاء: النسبة واضحة، مش محتاج علامة في الرد.
      chosen = candidates[0];
    } else if (candidates.length > 1) {
      reason = 'ambiguous';
    } else {
      reason = 'no_call';
    }
    if (chosen) {
      verified.push({ kind: spec.kind, call: chosen.ordinal, callId: chosen.callId, tool: chosen.tool, field: proofField(chosen, spec) });
    } else {
      unverified.push({ kind: spec.kind, reason, candidates: candidates.map((c) => c.ordinal) });
    }
  }
  return { verified, unverified, cites };
}

// --------------------------------------------------------------------- الفلوس
function moneyEvidence(entry) {
  const out = new Set();
  for (const [k, v] of Object.entries(entry.fields)) {
    if (!MONEY_FIELD.test(k)) continue;
    const key = amountKey(String(v).replace(/[^\d.,-]/g, ''));
    if (key) out.add(key);
  }
  for (const a of moneyAmounts(entry.text)) out.add(a);
  return out;
}

// كل مبلغ في الرد لازم يكون من كلام صاحبك، أو من نتيجة استدعاء ناجح واحد
// فيه المبلغ ده. مبلغ في نتيجة استدعاء تاني مش دليل على المبلغ ده.
function checkMoney({ draft, userText, ledger }) {
  const mine = numberTokens(userText || '');
  const sourced = [];
  const unsourced = [];
  // علامة الاستدعاء بتتشال قبل قراءة الأرقام: رقمها داخلي ومش رقم في الكلام.
  for (const amount of moneyAmounts(stripCitations(draft))) {
    if (mine.has(amount)) {
      sourced.push({ amount, source: 'user' });
      continue;
    }
    const hit = ledger.ok().find((e) => moneyEvidence(e).has(amount));
    if (hit) sourced.push({ amount, source: 'tool', call: hit.ordinal, callId: hit.callId, tool: hit.tool });
    else unsourced.push(amount);
  }
  return { sourced, unsourced };
}

// ------------------------------------------------------------------- التنضيف
function sentences(text) {
  return String(text == null ? '' : text)
    .split(/\n/)
    .map((line) => line.split(/(?<=[.!؟?])\s+|(?<=،)\s+/))
    .flat()
    .map((s) => s.trim());
}

function rebuild(text, keep) {
  const lines = String(text == null ? '' : text).split(/\n/);
  const kept = [];
  for (const line of lines) {
    const parts = line.split(/(?<=[.!؟?])\s+|(?<=،)\s+/).map((s) => s.trim()).filter(Boolean);
    const survivors = parts.filter(keep);
    if (survivors.length) kept.push(survivors.join(' '));
  }
  return kept.join('\n').trim();
}

// بنشيل الجملة اللي فيها رقم من غير دليل، وبنسيب باقي الرد. الرقم بيتقارن
// كرقم كامل (مش جزء من رقم أطول)، وبكلمة عملة أو من غيرها — نفس اللي اتقرر
// إنه مش مسنود.
function stripAmounts(text, amounts) {
  const keys = new Set((amounts || []).map((a) => amountKey(a)).filter(Boolean));
  if (!keys.size) return String(text == null ? '' : text).trim();
  return rebuild(text, (sentence) => {
    if (moneyAmounts(sentence).some((a) => keys.has(a))) return false;
    return ![...numberTokens(sentence)].some((t) => keys.has(t));
  });
}

// وبنشيل كمان جملة الادعاء من غير دليل، مش الرد كله.
function stripClaims(text, kinds) {
  const specs = CLAIM_SPECS.filter((s) => kinds.includes(s.kind));
  if (!specs.length) return String(text == null ? '' : text).trim();
  return rebuild(text, (sentence) => !specs.some((s) => s.claim.test(sentence)));
}

// وبنشيل الجملة اللي المراجع سمّاها كادعاء من غير دليل، بالجملة نفسها مش
// بقايمة كلمات.
function stripClaimTexts(text, claimTexts) {
  const needles = (claimTexts || []).map((t) => String(t == null ? '' : t).trim()).filter((t) => t.length > 3);
  if (!needles.length) return String(text == null ? '' : text).trim();
  return rebuild(text, (sentence) => !needles.some((n) => sentence.includes(n) || (sentence.length > 3 && n.includes(sentence))));
}

module.exports = {
  createLedger,
  extractFields,
  fieldOk,
  checkClaims,
  checkMoney,
  moneyAmounts,
  moneyEvidence,
  numberTokens,
  amountKey,
  citationsIn,
  stripCitations,
  stripAmounts,
  stripClaims,
  stripClaimTexts,
  sentences,
  CLAIM_SPECS,
  toLatinDigits
};
