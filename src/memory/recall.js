'use strict';
// الاسترجاع: قبل ما البوت يرد، بيدوّر على القليل اللي ليه علاقة — في الذاكرة
// وفي الكلام القديم اللي خرج من السياق — وبعدين بيرد.
//
// الملف ده هو المكان الوحيد اللي بيقرر "فاهم ولا مش فاهم". كل حاجة تانية
// (البرومبت، أداة recall، الحاجز في الوكيل) بتقرا من هنا، عشان الحكم يبقى
// واحد: إما فيه دليل، أو مفيش — ومفيش حالة تالتة اسمها "أهو غالبًا".
const { tokens, looksLikePastReference, looksLikeSharedReference } = require('./text');

// أقل درجة نعتبر بيها إن الكلام القديم ليه علاقة بالسؤال. أقل من كده =
// تشابه عابر (كلمة مشتركة زي "الشغل")، ولو دخل البرومبت هيلخبط مش هيساعد.
const HISTORY_MIN = 0.22;

const KIND_LABEL = {
  fact: 'معلومة',
  preference: 'تفضيل',
  decision: 'قرار',
  rejection: 'مرفوض',
  failure: 'فشل قبل كده',
  pending: 'لسه معلّق',
  event: 'حصل'
};

function day(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toISOString().slice(0, 10);
}

function createRecall({ memory, conversations = null, config = {} }) {
  const cfg = config.memory || {};
  const historyDays = Math.max(1, Number(cfg.historyDays) || 30);
  const maxRelevant = Math.max(1, Number(cfg.maxRelevant) || 4);
  const maxHistory = Math.max(0, Number(cfg.maxHistory) || 3);

  // كل اللي البوت محتاجه عشان يرد على الرسالة دي، في استدعاء واحد.
  function gather(query, { chatId = null, limit = maxRelevant, excludeIds = [], excludeTaskId = null } = {}) {
    const text = String(query || '');
    const mem = memory.recall(text, { limit, scope: chatId ? `chat:${chatId}` : null });
    let hist = { found: false, items: [], scanned: 0 };
    if (conversations && tokens(text).length) {
      try {
        hist = conversations.search(text, { chatId, limit: Math.max(1, maxHistory), days: historyDays, excludeIds });
      } catch (_) { /* البحث فشل: بنكمل بالذاكرة، ومش بنخمّن */ }
    }
    const historyHits = (hist.items || []).filter((h) => h.score >= HISTORY_MIN);
    const pastRef = looksLikePastReference(text);
    // إحالة صريحة لكلام بينّا إحنا الاتنين — دي اللي بتستوجب حكم "فاهم/مش فاهم"
    const sharedRef = looksLikeSharedReference(text);
    // إحالة من غير كلام: "اللي عملته امبارح" مفيهاش كلمة تطابق حاجة. الحل
    // مش بحث بكلمات — الحل إننا نرجّع آخر حاجة اشتغلنا عليها فعلاً.
    let recent = [];
    if (sharedRef && memory.recentWork) {
      try { recent = memory.recentWork(chatId, { limit: 4, days: historyDays, excludeTaskId }); } catch (_) { recent = []; }
    }
    const hasEvidence = Boolean((mem.confident && mem.items.length) || historyHits.length || recent.length);
    return {
      query: text,
      pastReference: pastRef,
      sharedReference: sharedRef,
      memories: mem.items || [],
      memoryConfident: Boolean(mem.confident),
      history: historyHits,
      recent,
      scanned: { memories: mem.scanned || 0, messages: hist.scanned || 0 },
      // فيه دليل حقيقي: ذاكرة واثقة، أو كلام قديم قريب من السؤال.
      // "إحالة لكلام قديم" من غير أي دليل = مش فاهم، ولازم يقول كده.
      found: hasEvidence,
      missing: sharedRef && !hasEvidence
    };
  }

  // السطر اللي بيتقال لما مفيش حاجة: صريح، وقصير، ومن غير أي تخمين.
  function notFoundLine(query) {
    const q = String(query || '').trim().slice(0, 60);
    return q
      ? `مفيش عندي حاجة محفوظة عن «${q}»، ومفيش كلام قديم في السجل يخصه. مش هخمّن — قولي إنت كنت بتتكلم عن إيه وأنا أمشي عليه.`
      : 'مفيش عندي حاجة محفوظة عن ده، ومش هخمّن. قولي إنت كنت بتتكلم عن إيه.';
  }

  function formatMemory(row) {
    const label = KIND_LABEL[row.kind] || row.kind;
    const when = day(row.updated_at);
    return `- [${label}${when ? ' · ' + when : ''}] ${row.subject}: ${row.body}`;
  }

  function formatHistory(hit) {
    const who = hit.role === 'assistant' ? 'أنا' : 'إنت';
    const when = String(hit.at || '').slice(0, 16).replace('T', ' ');
    const where = hit.sameChat ? '' : ' (من قناة/شات تاني)';
    return `- ${who}${where}${when ? ' · ' + when : ''}: ${hit.content}`;
  }

  // نص واحد للأداة: الدليل اللي اتلقى، أو إن مفيش دليل بصراحة.
  function describe(result) {
    if (!result.found) return notFoundLine(result.query);
    const lines = [];
    if (result.memories.length) {
      lines.push('من الذاكرة:');
      for (const m of result.memories) lines.push(formatMemory(m));
    }
    if (result.history.length) {
      lines.push('من الكلام القديم:');
      for (const h of result.history) lines.push(formatHistory(h));
    }
    if (result.recent && result.recent.length) {
      lines.push('آخر حاجة اشتغلنا عليها:');
      for (const r of result.recent) lines.push(`- ${day(r.at)}: ${String(r.body || '').slice(0, 200)}`);
    }
    if (!lines.length) return notFoundLine(result.query);
    return lines.join('\n');
  }

  return { gather, describe, notFoundLine, formatMemory, formatHistory, KIND_LABEL, HISTORY_MIN };
}

module.exports = { createRecall, KIND_LABEL, HISTORY_MIN };
