'use strict';
// بحث في الويب. الترتيب: DeepSeek Search API (لو في مفتاح) → DuckDuckGo Instant Answer (من غير مفتاح).
// لو الاتنين فشلوا، بترجع رسالة واضحة للموديل بدل نتيجة وهمية.
const DEEPSEEK_SEARCH_PATH = '/v1/tools/search';
const DDG_URL = 'https://api.duckduckgo.com/';

async function searchDeepSeek({ query, count, ctx }) {
  const modelBase = String((ctx.config.model && ctx.config.model.baseUrl) || '');
  const key = ctx.config.search.deepseekKey || (modelBase.includes('deepseek') && ctx.config.model ? ctx.config.model.apiKey : '');
  if (!key) throw new Error('مفيش مفتاح DeepSeek للبحث');
  const base = String(ctx.config.search.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${base}${DEEPSEEK_SEARCH_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, count, need_content: false }),
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) throw new Error(`Search API: HTTP ${res.status} ${text.slice(0, 200)}`);
    if (!json || !Array.isArray(json.results)) throw new Error('Search API: رد غير متوقع');
    if (ctx.cost) ctx.cost.record({ taskId: ctx.task.id, kind: 'search', model: 'deepseek-search' });
    return json.results.map((r) => ({
      title: r.title, url: r.url, snippet: r.summary || r.snippet || '',
      date: r.date || null, site: r.site_name || null, score: r.rerank_score || 0
    }));
  } finally {
    clearTimeout(timer);
  }
}

async function searchDuckDuckGo({ query, count, ctx }) {
  const url = `${DDG_URL}?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' }
    });
    if (!res.ok) throw new Error(`DuckDuckGo: HTTP ${res.status}`);
    const json = await res.json();
    const out = [];
    if (json.AbstractText) {
      out.push({ title: json.Heading || query, url: json.AbstractURL || '', snippet: json.AbstractText, site: 'DuckDuckGo', date: null, score: 2 });
    }
    const walk = (topics) => {
      for (const t of topics || []) {
        if (t.Topics) walk(t.Topics);
        else if (t.FirstURL && t.Text) out.push({ title: (t.Text || '').slice(0, 90), url: t.FirstURL, snippet: t.Text, site: 'DuckDuckGo', date: null, score: 1 });
      }
    };
    walk(json.RelatedTopics);
    for (const r of json.Results || []) {
      if (r.FirstURL) out.push({ title: (r.Text || '').slice(0, 90), url: r.FirstURL, snippet: r.Text, site: 'DuckDuckGo', date: null, score: 1 });
    }
    if (ctx.cost) ctx.cost.record({ taskId: ctx.task.id, kind: 'search', model: 'duckduckgo', requests: 1 });
    return out.slice(0, count);
  } finally {
    clearTimeout(timer);
  }
}

// بحث حقيقي من المتصفح. ده اللي بيشتغل فعليًا، لأن DuckDuckGo Instant Answer
// مش محرك بحث، ده تعريفات. بنجرب أكتر من محرك لأن بعضهم بيحجب الـ IP.
// منطقة البحث: استعلام عربي من غير kl بيرجع نتايج عامة مش عربية.
function regionFor(query) {
  return /[\u0600-\u06FF]/.test(String(query || '')) ? '&kl=eg-ar' : '';
}

const BROWSER_ENGINES = [
  { name: 'duckduckgo', url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}${regionFor(q)}` },
  { name: 'bing', url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=ar` },
  { name: 'mojeek', url: (q) => `https://www.mojeek.com/search?q=${encodeURIComponent(q)}` }
];

async function extractResults(page) {
  return page.evaluate(() => {
    const out = [];
    const push = (title, href, snippet) => {
      if (!title || !href) return;
      if (!/^https?:\/\//i.test(href)) return;
      out.push({ title: String(title).trim(), url: href, snippet: String(snippet || '').trim() });
    };
    document.querySelectorAll('.result__a').forEach((a) => {
      let href = a.getAttribute('href') || '';
      const m = href.match(/[?&]uddg=([^&]+)/);
      if (m) { try { href = decodeURIComponent(m[1]); } catch (_) {} }
      if (href.startsWith('//')) href = 'https:' + href;
      const box = a.closest('.result, .web-result');
      const sn = box && box.querySelector('.result__snippet');
      push(a.textContent, href, sn && sn.textContent);
    });
    document.querySelectorAll('li.b_algo').forEach((li) => {
      const a = li.querySelector('h2 a');
      if (!a) return;
      let href = a.getAttribute('href') || '';
      const b = href.match(/[?&]u=a1([^&]+)/);
      if (b) {
        try {
          const b64 = b[1].replace(/-/g, '+').replace(/_/g, '/');
          href = decodeURIComponent(escape(atob(b64)));
        } catch (_) {}
      }
      const p = li.querySelector('.b_caption p') || li.querySelector('p');
      push(a.textContent, href, p && p.textContent);
    });
    document.querySelectorAll('ul.results-standard li a.title').forEach((a) => {
      const li = a.closest('li');
      const p = li && li.querySelector('p.s');
      push(a.textContent, a.href, p && p.textContent);
    });
    return out.slice(0, 25);
  });
}

async function searchBrowser({ query, count, ctx }) {
  if (ctx.config.browser && ctx.config.browser.enabled === false) throw new Error('المتصفح مقفول في الإعدادات');
  const manager = require('../browser/manager');
  const nav = require('../browser/navigation');
  const session = await manager.getSession(ctx.config, ctx.logger, ctx.config.browser.defaultSession);
  const page = session.page;
  const tried = [];
  for (const engine of BROWSER_ENGINES) {
    try {
      await nav.goto(page, engine.url(query), ctx.config.browser.timeoutMs);
      const block = await nav.detectBlock(page);
      if (block.blocked) { tried.push(`${engine.name}: محجوب`); continue; }
      const rows = await extractResults(page);
      if (!rows.length) { tried.push(`${engine.name}: مفيش نتايج`); continue; }
      if (ctx.cost) ctx.cost.record({ taskId: ctx.task.id, kind: 'search', model: `browser-${engine.name}`, requests: 1 });
      return rows.slice(0, count).map((r) => ({ ...r, site: engine.name, date: null, score: 3 }));
    } catch (err) {
      tried.push(`${engine.name}: ${err.message}`);
    }
  }
  throw new Error(`البحث في المتصفح فشل (${tried.join(' | ')})`);
}

function format(results, query) {
  if (!results.length) return `مفيش نتائج لـ "${query}".`;
  const lines = [`نتائج البحث عن: ${query}`, ''];
  results.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.title}`);
    if (r.url) lines.push(`   ${r.url}`);
    if (r.snippet) lines.push(`   ${String(r.snippet).replace(/\s+/g, ' ').slice(0, 320)}`);
    if (r.date) lines.push(`   تاريخ: ${r.date}`);
    lines.push('');
  });
  lines.push('ملاحظة: النتايج مش حقائق مؤكدة. أي رقم أو قرار مهم لازم يتأكد من المصدر نفسه.');
  return lines.join('\n');
}

// كلمة مميزة في الاستعلام: 5 حروف أو أكتر. "منصة" مش كفاية، "اكاديمي" كفاية.
function distinctiveWords(query) {
  return String(query).toLowerCase().split(/[\s,،.؟?!]+/).filter((w) => w.length >= 5);
}

// تطبيع عربي: الهمزات والألف المقصورة والتاء المربوطة والتشكيل.
// من غيره "أكاديميا" بتطابق "أكاديمي" وده بيلخبط الفلتر.
function normalizeArabic(s) {
  return String(s)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647');
}

// المطابقة بكلمة كاملة، مش بجزء من كلمة.
// كام كلمة مميزة من الطلب موجودة في النتيجة (بعد التطبيع العربي).
function matchCount(result, query) {
  const words = distinctiveWords(query).map(normalizeArabic).filter(Boolean);
  if (!words.length) return 0;
  const text = normalizeArabic(`${result.title || ''} ${result.snippet || ''} ${result.url || ''}`);
  const tokens = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  return words.filter((w) => tokens.has(w)).length;
}

// نتيجة "متعلقة" بجد: لازم تطابق أكتر من كلمة مميزة لما الطلب فيه كلمتين
// أو أكتر. كلمة واحدة مشتركة (زي "prime" في Prime Video) مش دليل.
function relevant(results, query) {
  const words = distinctiveWords(query).map(normalizeArabic).filter(Boolean);
  const need = Math.min(2, words.length) || 1;
  return (results || []).some((r) => matchCount(r, query) >= need);
}

function relevantOld(results, query) {
  const words = distinctiveWords(query).map(normalizeArabic).filter(Boolean);
  if (!words.length) return results.length > 0;
  const tokens = new Set();
  for (const r of results) {
    const text = normalizeArabic(`${r.title || ''} ${r.snippet || ''}`);
    for (const t of text.split(/[^\p{L}\p{N}]+/u)) {
      if (t) tokens.add(t);
    }
  }
  return words.some((w) => tokens.has(w));
}

// الموديلات الضعيفة بتميل تدمج اسمين في استعلام واحد ("منصة سمارت اكاديمي محمد طلبة")
// والنتيجة بتبقى أي كلام. فلو الاستعلام طويل والنتايج مش فيها كلمة مميزة، بنجرب
// تقطيع الاستعلام ونضم النتايج كلها بدل ما نسيب الموديل يضيع.
function queryVariants(q) {
  const words = String(q).trim().split(/\s+/).filter(Boolean);
  const out = [q];
  if (words.length >= 3) {
    const first3 = words.slice(0, 3).join(' ');
    const last2 = words.slice(-2).join(' ');
    if (!out.includes(first3)) out.push(first3);
    if (!out.includes(last2)) out.push(last2);
  }
  return out.slice(0, 3);
}

// حكم الملاءمة من الموديل: هو اللي يقرا الطلب والنتايج ويقول أنهي واحدة ليها
// علاقة. مطابقة الكلمات بقت احتياطي لما النداء يفشل (أو مفيش مزود).
const RELEVANCE_MARKER = 'SEARCH_RELEVANCE_V1';

async function modelRelevance({ results, query, ctx }) {
  if (!ctx.provider || !results.length) return null;
  const list = results.slice(0, 12).map((r, i) => `${i + 1}. ${r.title}
   ${r.url}
   ${String(r.snippet || '').slice(0, 200)}`).join('\n');
  try {
    const res = await ctx.provider.chat({
      tools: [],
      messages: [
        { role: 'system', content: `${RELEVANCE_MARKER}\nإنت مدقق نتايج بحث. عندك طلب صاحبي ونتايج من محرك بحث. حدد أنهي نتايج ليها علاقة حقيقية بالطلب (مش كلمة مشتركة، ولا إعلان، ولا صفحة عامة). لو مفيش ولا واحدة ليها علاقة، رجّع قايمة فاضية. رد بـJSON بس: {"relevant":[1,2]}` },
        { role: 'user', content: `الطلب: ${query}\n\nالنتايج:\n${list}` }
      ]
    });
    const text = String((res && res.message && res.message.content) || '');
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return null;
    const obj = JSON.parse(m[0]);
    if (!Array.isArray(obj.relevant)) return null;
    const idx = obj.relevant.map((n) => Number(n) - 1).filter((n) => Number.isInteger(n) && n >= 0 && n < results.length);
    return idx.map((i) => results[i]);
  } catch (_) {
    return null;
  }
}

// الفلتر الاحتياطي للملاءمة. القرار للموديل (modelRelevance فوق)؛ ده اللي
// بيشتغل بس لما مفيش مزود أو النداء فشل. فرع fix/arabic-intent عنده سكورر
// عربي موزون لنفس الحالة — بيسجّل نفسه هنا بـsetRelevanceFallback، فالسطر
// اللي بيقرر يفضل واحد ومفيش دمج بالإيد.
let fallbackScorer = { name: 'tokens', score: null };

function setRelevanceFallback({ name, score }) {
  if (!name || typeof score !== 'function') throw new Error('fallback محتاج name وscore');
  fallbackScorer = { name, score };
}

function resetRelevanceFallback() {
  fallbackScorer = { name: 'tokens', score: null };
}

function fallbackRelevance({ results, query, usedQueries }) {
  if (typeof fallbackScorer.score === 'function') {
    return { name: fallbackScorer.name, results: fallbackScorer.score({ results, query, usedQueries }) };
  }
  return {
    name: 'tokens',
    results: (results || []).filter((r) => relevant([r], query) || (usedQueries || []).some((q) => relevant([r], q)))
  };
}

module.exports = {
  modelRelevance,
  RELEVANCE_MARKER,
  setRelevanceFallback,
  resetRelevanceFallback,
  fallbackRelevance,
  // بتتصدّر عشان تتختبر لوحدها
  relevant,
  matchCount,
  normalizeArabic,
  distinctiveWords,
  name: 'web_search',
  description: 'بحث في الويب وإرجاع نتائج بعناوين وروابط ومقتطفات. استخدمه لأي معلومة خارجية حديثة. يقبل أكتر من استعلام.',
  risk: 0,
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'استعلام البحث', minLength: 2, maxLength: 400 },
      extra_queries: { type: 'array', description: 'استعلامات إضافية (اختياري)', items: { type: 'string', maxLength: 400 }, maxItems: 3 },
      count: { type: 'integer', description: 'عدد النتائج لكل استعلام (1-10)', minimum: 1, maximum: 10 }
    },
    required: ['query']
  },
  async handler(args, ctx) {
    const count = Math.min(10, Math.max(1, args.count || ctx.config.search.count || 5));
    const queries = [args.query, ...(args.extra_queries || [])].filter(Boolean).slice(0, 4);
    const all = [];
    const seen = new Set();
    const failures = [];
    const usedQueries = [];

    const chain = ctx.config.search.provider === 'duckduckgo'
      ? [searchDuckDuckGo, searchBrowser]
      : ctx.config.search.provider === 'deepseek'
        ? [searchDeepSeek, searchBrowser]
        : ctx.config.search.provider === 'browser'
          ? [searchBrowser]
          : [searchDeepSeek, searchDuckDuckGo, searchBrowser];

    const runOne = async (q) => {
      for (const fn of chain) {
        try {
          const res = await fn({ query: q, count, ctx });
          if (res && res.length) return res;
          failures.push(`${fn.name}: مفيش نتايج`);
        } catch (err) {
          failures.push(`${fn.name}: ${err.message}`);
        }
      }
      return [];
    };

    for (const q of queries) {
      const variants = queryVariants(q);
      const buckets = [];
      let total = 0;
      for (let i = 0; i < variants.length; i++) {
        const res = await runOne(variants[i]);
        buckets.push({ q: variants[i], res, ok: relevant(res, variants[i]) });
        total += res.length;
        if (i === 0 && buckets[0].ok) break;
        if (total > 40) break;
      }
      const good = buckets.filter((b) => b.ok);
      const chosen = good.length ? good : buckets;
      for (const b of chosen) usedQueries.push(b.q);
      const merged = chosen.flatMap((b) => b.res);
      for (const r of merged) {
        const key = r.url || `${r.title}|${String(r.snippet).slice(0, 50)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(r);
      }
    }

    if (!all.length) {
      return `مفيش مصادر: البحث رجع فاضي من كل الطرق. ${failures.length ? 'التفاصيل: ' + failures.join(' | ') + '\n' : ''}يعني مفيش مصدر تتحقق منه دلوقتي — متكتبش بحث ولا أرقام من دماغك. جرّب read_url على رابط انت عارفه أو browser_open على الموقع مباشرة، ولو لسه مفيش، قولّي إنك مش لاقي مصادر.`;
    }
    // الفلتر الأخير: الموديل هو اللي يحكم إذا كانت النتيجة ليها علاقة بالطلب.
    // مطابقة الكلمات احتياطي لما النداء يفشل. "صدق في مصدر غلط" أوحش من "مفيش مصادر".
    const judged = await modelRelevance({ results: all, query: args.query, ctx });
    const fallback = judged === null ? fallbackRelevance({ results: all, query: args.query, usedQueries }) : null;
    const onTopic = judged !== null ? judged : fallback.results;
    const decidedBy = judged !== null ? 'model' : `fallback:${fallback.name}`;
    if (!onTopic.length) {
      return `مفيش مصادر: كل اللي رجع من البحث مش متعلق بالطلب (${all.length} نتيجة، والقرار من ${decidedBy}). مش هقدّمها كمصادر ومش هكتب من دماغي. جرّب صياغة تانية أو read_url على مصدر انت عارفه.`;
    }
    const header = failures.length ? `(فشلت بعض الطرق: ${failures.length})\n\n` : '';
    return header + format(onTopic.slice(0, count * Math.max(1, usedQueries.length)), usedQueries.join(' + '));
  }
};
