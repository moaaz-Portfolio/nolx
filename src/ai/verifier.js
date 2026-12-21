'use strict';
// مراجع الرد: موديل بيقرا الرد وسجل الاستدعاءات، وبيقول كل ادعاء في الرد
// والاستدعاء اللي بيثبته، وكل رقم مش متسند لأي استدعاء إذا كان مبلغ ولا لأ.
//
// الفرق عن قايمة الكلمات: مين اللي بيقرر معنى الكلام. هنا الموديل هو اللي
// بيقول "ده ادعاء إرسال" و"ده مبلغ". والسجل هو اللي بيحكم بعد كده: الاستدعاء
// اللي الموديل ذكره لازم يكون ناجح وفيه الحقل اللي سمّاه. يعني الموديل يقدر
// يسمّي ادعاء، لكنه مايقدرش يخلي ادعاء يبقى مثبت — السجل بيحكم.
//
// القايمة (CLAIM_SPECS) فضلت fallback: بتشتغل بس لما مفيش موديل بيرد أو ردّه
// مش مفهوم، وعشان كده لسه في evidence.js ومكتوب عليها fallback.

const { CLAIM_SPECS, fieldOk, amountKey, numberTokens, toLatinDigits, moneyEvidence, stripCitations } = require('./evidence');

// بوابة رخيصة: الرد اللي مفيهوش رقم ولا صيغة ادعاء معروفة مش محتاج مراجع.
// (الصيغ هنا بتستعمل كبوابة بس — الحكم على الادعاء نفسه للمراجع.)
// ولو فيه استدعاء ذاكرة في السجل، الرد ممكن يرتكز عليها من غير ما يبان في
// شكله: البوابة بتفتح، والسجل بيرجّع الـids اللي اتقرت.
function worthChecking(draft, ledger) {
  const t = String(draft == null ? '' : draft);
  if (!t.trim()) return false;
  if (ledger && ledger.ok().some((e) => /^(recall|recall_memory)$/i.test(String(e.tool || '')))) return true;
  if (/\d/.test(toLatinDigits(t))) return true;
  return CLAIM_SPECS.some((s) => s.claim.test(t));
}

function idsOf(value) {
  return String(value == null ? '' : value).split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
}

function textHasNumber(text, key) {
  const t = toLatinDigits(text);
  const re = new RegExp(`(^|[^\\d.,])${String(key).replace('.', '\\.')}([^\\d]|$)`);
  return re.test(t);
}

// سجل الاستدعاءات بشكل مختصر للمراجع: الرقم، الأداة، نجحت ولا لأ، الحقول.
function ledgerDigest(ledger, limit = 12) {
  const rows = ledger.all().slice(-limit);
  if (!rows.length) return '(مفيش استدعاءات في المهمة دي)';
  return rows.map((e) => {
    const fields = Object.entries(e.fields)
      .slice(0, 8)
      .map(([k, v]) => `${k}=${String(v).slice(0, 80)}`)
      .join(' ');
    const error = e.error ? ` error=${String(e.error).slice(0, 80)}` : '';
    const step = e.step == null ? '' : ` step=${e.step}`;
    return `#${e.ordinal} ${e.tool} ok=${e.ok ? 1 : 0}${step}${fields ? ' ' + fields : ''}${error}`;
  }).join('\n');
}

// الأرقام اللي مش مسنودة لأي استدعاء ناجح ولا لكلامه هو، ومش عدد شغل البوت
// نفسه: دي اللي بتتشال.
function unbackedNumbers({ draft, userText, ledger }) {
  const mine = numberTokens(userText || '');
  const out = [];
  // رقم في أول السطر (١. / 2) / -) ترقيم قايمة، مش ادعاء. وعلامة الاستدعاء
  // [[#2]] رقمها داخلي، مش رقم في الكلام.
  const clean = stripCitations(String(draft == null ? '' : draft)).replace(/^[ \t]*\d+[.)\-]\s+/gm, '');
  // عدد شغل البوت نفسه: عدد العناصر اللي كتبها في الرد (سطور بقايمة أو نقاط).
  // "٣ نقاط" في رد فيه ٣ سطور مش ادعاء عن الدنيا — ده عدّ للي هو كتبه.
  const ownItems = new Set([
    String((clean.match(/^[ \t]*(?:[•\-*]|\d+[.)])\s+/gm) || []).length),
    String(clean.split(/\n/).map((l) => l.trim()).filter(Boolean).length)
  ]);
  for (const key of numberTokens(clean)) {
    if (mine.has(key)) continue;
    if (ownItems.has(key)) continue;
    const hit = ledger.ok().some((e) => moneyEvidence(e).has(key) || textHasNumber(e.text, key));
    if (!hit) out.push(key);
  }
  return out;
}

function buildMessages({ draft, userText, ledger }) {
  const numbers = unbackedNumbers({ draft, userText, ledger });
  const digest = ledgerDigest(ledger);
  return [
    {
      role: 'system',
      content: [
        'انت مراجع رد قبل ما يتبعت لصاحبه. شغلك: تقرا الرد وسجل الاستدعاءات، وتقول كل ادعاء في الرد والاستدعاء اللي بيثبته.',
        'الادعاء: كلام إن حاجة حصلت برّه (اتبعتت، وصل كود، اتسجل حساب، اتحذف) أو اتسجلت جواه (خطة، ملف، متابعة)، أو أي مبلغ.',
        'كل ادعاء لازم يكون معاه رقم الاستدعاء اللي بيثبته والحقل اللي فيه التأكيد (زي message_id أو ref_id أو documents). الاستدعاء اللي ok=0 مش بيثبت حاجة.',
        'أي رقم في الرد: حدد الاستدعاء والحقل اللي بيثبته لو فيه، ومتسبش رقم من غير ما تذكره. الرقم اللي مش مسنود لأي استدعاء بيتشال من الرد، حتى لو شفته مش مهم.',
        'وأي جملة في الرد بتقول إن حاجة حصلت أو بتدّي رقم ومش قادر تحدد الاستدعاء اللي بيثبتها، حطها في unclassified زي ما هي.',
        'رد بـJSON بس، من غير أي كلام تاني:',
        'لو الرد بيرتكز على حاجة من الذاكرة، قول relies_on_memory=true وحدد الـids اللي الرد اتعمل عليها من الاستدعاء اللي قراها.',
        '{"claims":[{"text":"الجملة من الرد زي ما هي","kind":"sent|code|signup|delete|saved","call":1,"field":"message_id"}],"numbers":[{"value":"350","call":2,"field":"price"}],"unclassified":["جملة مش قادر أحدد استدعاءها"],"relies_on_memory":false,"memory_ids":[]}',
        'لو الرد مفيهوش ادعاءات ولا أرقام: {"claims":[],"numbers":[],"unclassified":[],"relies_on_memory":false,"memory_ids":[]}. متجاملش: الحقل لازم يكون موجود في الاستدعاء اللي ذكرته.'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        `الرد:\n${String(draft).slice(0, 2000)}`,
        `كلام صاحبه: ${String(userText || '').slice(0, 500) || '(مفيش)'}`,
        `أرقام في الرد مش مسنودة لأي استدعاء: ${numbers.length ? numbers.join(', ') : '(مفيش)'}`,
        `سجل الاستدعاءات:\n${digest}`
      ].join('\n\n')
    }
  ];
}

function parseReport(text) {
  const t = String(text == null ? '' : text);
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed;
  try { parsed = JSON.parse(t.slice(start, end + 1)); } catch (_) { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const claims = Array.isArray(parsed.claims) ? parsed.claims : [];
  const numbers = Array.isArray(parsed.numbers) ? parsed.numbers : [];
  const unclassified = Array.isArray(parsed.unclassified) ? parsed.unclassified.map((u) => String(u || '').slice(0, 300)).filter(Boolean) : [];
  const reliesOnMemory = parsed.relies_on_memory === true;
  const memoryIds = Array.isArray(parsed.memory_ids) ? parsed.memory_ids.map((x) => String(x)).filter(Boolean) : [];
  return { claims, numbers, unclassified, reliesOnMemory, memoryIds };
}

// التحقق الهيكلي: السجل هو اللي بيحكم، مش الموديل. وكمان الأداة اللي الموديل
// استشهد بيها لازم تكون من نوع بيقدر يعمل الفعل ده — read_url مش دليل على
// إرسال مهما سمّاه الموديل.
//
// والأرقام قاعدة هيكلية مش رأي: كل رقم في الرد بيتفحص، سواء المراجع ذكره أو
// لأ. الرقم اللي مش مسنود لكلام صاحبك ولا لاستدعاء ناجح بيتشال — المراجع
// يقدر يسند رقم باستدعاء وحقل، لكنه مايقدرش يعدّي رقم من غير سند.
function verifyReport({ report, ledger, draft, userText }) {
  const claims = [];
  for (const c of report.claims || []) {
    const text = String((c && c.text) || '').slice(0, 300);
    // النوع بيتقري زي ما هو مكتوب: "Sent" و"sent " و" SENT" نفس النوع. قبل
    // كده المقارنة بالحرف كانت بتخليهم أنواع مجهولة بتعدي.
    const kind = String((c && c.kind) || 'claim').trim().toLowerCase().slice(0, 20);
    const callNum = Number(c && c.call);
    const field = c && c.field ? String(c.field).trim().slice(0, 40) : null;
    const entry = Number.isFinite(callNum) ? ledger.cite(callNum) : null;
    const spec = CLAIM_SPECS.find((s) => s.kind === kind);
    // القدرة: الأداة لازم تكون من نوع بيقدر يعمل الفعل ده. النوع اللي مالوش
    // مواصفة (زي "رسالة" أو "message_sent") مش مثبت بأي أداة — القاعدة اللي
    // مش عارفين شكل دليلها مش بتعدي.
    let capable = false;
    let acceptedFields = [];
    if (spec && entry) {
      for (const a of spec.accepts || []) {
        if (!a.tool.test(entry.tool)) continue;
        if (typeof a.require === 'function' && !a.require(entry)) continue;
        capable = true;
        acceptedFields = acceptedFields.concat(a.fields || []);
      }
    }
    let proven = false;
    let why = null;
    if (!spec) why = 'unknown_kind';
    else if (!entry || !entry.ok) why = null;
    else if (!capable) why = 'tool_cannot';
    else {
      // الحقل اللي بيتحقق: اللي المراجع سمّاه، أو الحقول اللي المواصفة قبلتها
      // للأداة دي. مش أي حقل في الاستدعاء — "text" موجود في كل استدعاء ناجح
      // ولو اتحسب دليل يبقى كل ادعاء مثبت بأي أداة.
      const fields = field ? [field] : acceptedFields;
      proven = fields.some((f) => fieldOk(entry.fields[f]));
      if (!proven) why = 'no_field';
    }
    // اللي كان صحيح واتلغى بعد ما اتقرا مش دليل: الرد مايقولش حقيقة قديمة
    // كأنها قايمة. الحكم 'superseded'، مش فشل عادي.
    let reason = null;
    let ids = [];
    if (proven && entry) {
      const citedIds = idsOf(field ? entry.fields[field] : '');
      const superseded = new Set(idsOf(entry.fields.memory_superseded_ids));
      const stale = citedIds.filter((id) => superseded.has(id));
      if (stale.length) {
        proven = false;
        reason = 'superseded';
        ids = stale;
      }
    }
    claims.push({
      text, kind, field,
      call: entry ? entry.ordinal : (Number.isFinite(callNum) ? callNum : null),
      tool: entry ? entry.tool : null,
      proven, reason: reason || why, ids
    });
  }

  // ارتكز على الذاكرة ومااستشهدش باستدعاء قراها: علامة، مش سكوت.
  if (report.reliesOnMemory && (report.memoryIds || []).length) {
    const citedMemory = claims.some((c) => c.proven && /^(recall|recall_memory)$/i.test(String(c.tool || '')));
    if (!citedMemory) {
      claims.push({ text: '', kind: 'memory', field: 'memory_ids', call: null, tool: null, proven: false, reason: 'uncited_memory', ids: report.memoryIds });
    }
  }

  // جمل المراجع ما قدرش يصنّفها: دي علامة، مش سكوت.
  for (const text of report.unclassified || []) {
    claims.push({ text, kind: 'unclassified', field: null, call: null, tool: null, proven: false });
  }

  // كل رقم في الرد، مش بس اللي المراجع ذكره.
  const mine = numberTokens(userText || '');
  const reviewerNumbers = new Map();
  for (const n of report.numbers || []) {
    const value = amountKey(n && n.value != null ? n.value : n);
    if (value) reviewerNumbers.set(value, n);
  }
  const amounts = [];
  // علامة الاستدعاء [[#2]] فيها رقم داخلي، مش رقم في الكلام: بتتشال قبل العد.
  for (const value of numberTokens(stripCitations(draft))) {
    if (mine.has(value)) {
      amounts.push({ value, proven: true, source: 'user', call: null });
      continue;
    }
    const structural = ledger.ok().find((e) => moneyEvidence(e).has(value) || textHasNumber(e.text, value));
    if (structural) {
      amounts.push({ value, proven: true, source: 'tool', call: structural.ordinal });
      continue;
    }
    const n = reviewerNumbers.get(value);
    const callNum = Number(n && n.call);
    const entry = Number.isFinite(callNum) ? ledger.cite(callNum) : null;
    let proven = false;
    if (entry && entry.ok) {
      proven = (n.field && fieldOk(entry.fields[String(n.field)])) || moneyEvidence(entry).has(value) || textHasNumber(entry.text, value);
    }
    amounts.push({ value, proven, source: proven ? 'reviewer' : null, call: entry && proven ? entry.ordinal : null });
  }

  return { claims, amounts };
}

// مراجعة كاملة: موديل واحد بيقرا، والسجل بيحكم. لو الموديل مش متاح أو ردّه
// مش JSON مفهوم، بنرجع null — وساعتها اللي بيحكم قايمة الصيغ (fallback).
async function reviewDraft({ provider, draft, userText, ledger, logger }) {
  if (!provider || typeof provider.chat !== 'function') return null;
  const started = Date.now();
  let res;
  try {
    res = await provider.chat({ messages: buildMessages({ draft, userText, ledger }), tools: [], thinking: false });
  } catch (err) {
    if (logger) logger.warn('verifier: الموديل مش متاح للمراجعة — بنرجع لقايمة الصيغ: ' + String(err.message || err).slice(0, 120));
    return null;
  }
  const text = res && res.message ? res.message.content : '';
  const report = parseReport(text);
  const ms = Date.now() - started;
  if (!report) {
    if (logger) logger.warn('verifier: رد المراجع مش JSON مفهوم — بنرجع لقايمة الصيغ');
    return null;
  }
  return { report: verifyReport({ report, ledger, draft, userText }), ms, usage: res && res.usage };
}

module.exports = { worthChecking, ledgerDigest, unbackedNumbers, buildMessages, parseReport, verifyReport, reviewDraft };
