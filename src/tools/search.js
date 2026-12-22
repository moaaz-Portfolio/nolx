'use strict';
// بحث في الويب. الترتيب: DeepSeek Search API (لو في مفتاح) → DuckDuckGo Instant Answer (من غير مفتاح).
// لو الاتنين فشلوا، بترجع رسالة واضحة للموديل بدل نتيجة وهمية.
const arabic = require('../ai/arabic');
const DEEPSEEK_SEARCH_PATH = '/v1/tools/search';
const DDG_URL = 'https://api.duckduckgo.com/';


/**
 * Tavily search: بيرجع روابط ومقاطع محتوى وتواريخ نشر جاهزة للوكيل.
 * الاستعلامات الإضافية تُنفذ بالتوازي حتى لا يطول البحث تسلسليًا.
 */
async function searchTavily({ query, extraQueries = [], count, searchDepth = 'basic', topic = null, timeRange = null, ctx }) {
  const key = String(ctx.config.search && ctx.config.search.tavilyKey || '').trim();
  if (!key) throw new Error('مفتاح TAVILY_API_KEY مش متضبط');

  const queries = [query, ...(extraQueries || [])]
    .map((q) => String(q || '').trim())
    .filter(Boolean)
    .filter((q, i, all) => all.indexOf(q) === i)
    .slice(0, 4);
  if (!queries.length) throw new Error('استعلام البحث فاضي');

  const depth = ['fast', 'basic', 'advanced'].includes(searchDepth) ? searchDepth : 'basic';
  const newsHint = /\b(news|latest|breaking|today|current|recent|update)\b|أخبار|اخبار|خبر|أحدث|احدث|آخر|اخر|اليوم|النهارده|دلوقتي|حالي|مستجدات/i;
  const financeHint = /stock|share price|exchange rate|currency|market|financial|أسهم|سهم|بورصة|سعر الصرف|عملة|دولار|اقتصاد/i;
  const selectedTopic = ['general', 'news', 'finance'].includes(topic)
    ? topic
    : (financeHint.test(query) ? 'finance' : (newsHint.test(query) ? 'news' : 'general'));
  const selectedRange = ['day', 'week', 'month', 'year'].includes(timeRange)
    ? timeRange
    : (/today|breaking|النهارده|اليوم/i.test(query) ? 'day'
      : (/latest|this week|recent|أحدث|آخر|اخر|مستجدات/i.test(query) ? 'week' : undefined));

  const started = Date.now();
  const failures = [];
  const batches = await Promise.all(queries.map(async (q) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const body = {
        query: q,
        search_depth: depth,
        topic: selectedTopic,
        max_results: Math.max(3, Math.min(10, Number(count) || 5)),
        include_answer: false,
        include_raw_content: false,
        include_images: false,
        include_published_date: true,
        include_usage: true
      };
      if (selectedRange) body.time_range = selectedRange;
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const raw = await res.text();
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
      if (!res.ok) {
        const detail = (json && (json.detail || json.message)) || raw.slice(0, 350);
        throw new Error('Tavily HTTP ' + res.status + ': ' + detail);
      }
      return {
        query: q,
        results: Array.isArray(json && json.results) ? json.results : [],
        credits: Number(json && json.usage && json.usage.credits) || null
      };
    } catch (err) {
      failures.push(q + ': ' + String(err.message || err).slice(0, 160));
      return { query: q, results: [], credits: null };
    } finally {
      clearTimeout(timer);
    }
  }));

  const seen = new Set();
  const merged = [];
  let credits = 0;
  for (const batch of batches) {
    if (batch.credits !== null) credits += batch.credits;
    for (const item of batch.results) {
      const url = String(item && item.url || '').trim();
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      let site = null;
      try { site = new URL(url).hostname; } catch (_) {}
      merged.push({
        title: String(item.title || url).trim(),
        url,
        snippet: String(item.content || item.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 900),
        date: item.published_date || null,
        site,
        score: Number(item.score) || 0
      });
    }
  }

  if (!merged.length) {
    throw new Error(failures.length ? failures.join(' | ') : 'Tavily لم يرجع نتائج');
  }
  merged.sort((a, b) => b.score - a.score);
  const used = batches.filter((b) => b.results.length).map((b) => b.query);
  const resultCount = Math.min(12, Math.max(Number(count) || 5, (Number(count) || 5) * used.length));
  const resultText = format(merged.slice(0, resultCount), used.join(' + '));
  const prefix = failures.length
    ? 'تعذر تنفيذ بعض الاستعلامات (' + failures.length + ')، لكن البحث الأساسي نجح.\n\n'
    : '';

  if (ctx.logger) {
    ctx.logger.info(
      'search: Tavily نجح — ' + used.length + '/' + queries.length +
      ' استعلام، ' + merged.length + ' نتيجة، ' + (credits || 'credits غير متاحة') +
      ' credits، ' + (Date.now() - started) + 'ms'
    );
  }
  return prefix + resultText;
}


/**
 * بحث ويب مؤسس على Google Search عبر Gemini Interactions API.
 * Gemini ينشئ استعلاماته ويبحث ويجمع الإجابة مع إحالات المصادر في طلب واحد.
 * نستخدم نفس مفتاح Gemini الموجود، من غير مفتاح بحث إضافي.
 */
async function searchGeminiGrounded({ query, extraQueries = [], ctx }) {
  const model = String(ctx.config.model && ctx.config.model.name || '').trim();
  const apiKey = String(ctx.config.model && ctx.config.model.apiKey || '').trim();
  const baseUrl = String(ctx.config.model && ctx.config.model.baseUrl || '');
  if (!model || !apiKey || !/generativelanguage\.googleapis\.com/i.test(baseUrl)) {
    throw new Error('Google grounding مش متاح: إعداد Gemini أو المفتاح ناقص');
  }

  const base = new URL(baseUrl);
  const endpoint = `${base.protocol}//${base.host}/v1beta/interactions`;
  const subQuestions = (extraQueries || []).map((q) => String(q || '').trim()).filter(Boolean).slice(0, 3);
  const prompt = [
    'أنت باحث ويب دقيق. استخدم أداة Google Search للبحث الفعلي قبل الإجابة.',
    'أجب بلغة المستخدم وبأسلوب واضح ومباشر.',
    'اعتمد على المصادر التي وجدتها فقط، ولا تخترع معلومة أو رابطًا أو تاريخًا.',
    'للمعلومات الحديثة: ميّز بين تاريخ نشر المصدر وتاريخ وقوع الحدث، وفضّل المصادر الرسمية والأصلية والمصادر الحديثة.',
    'قارن المصادر المستقلة عند وجود معلومة مهمة أو متضاربة، واذكر بوضوح أي اختلاف أو عدم يقين.',
    'قدّم إجابة مفيدة ومركزة، مع إحالات المصادر التي تسند الادعاءات.',
    `طلب المستخدم: ${String(query || '').trim()}`,
    subQuestions.length ? `نقاط إضافية للتحقق:\n${subQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')}` : ''
  ].filter(Boolean).join('\n\n');

  const controller = new AbortController();
  const timeoutMs = Math.max(15000, Math.min(60000, Number(ctx.config.model.timeoutMs) || 60000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model,
        input: prompt,
        tools: [{ type: 'google_search' }, { type: 'url_context' }]
      }),
      signal: controller.signal
    });

    const raw = await res.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
    if (!res.ok) {
      const detail = json && json.error && json.error.message || raw.slice(0, 500);
      throw new Error(`Google Search grounding HTTP ${res.status}: ${detail}`);
    }

    const steps = Array.isArray(json && json.steps) ? json.steps : [];
    const sources = [];
    const sourceIndex = new Map();
    const queries = [];
    const outputParts = [];

    for (const step of steps) {
      if (step && step.type === 'google_search_call') {
        const found = step.arguments && step.arguments.queries;
        if (Array.isArray(found)) {
          for (const q of found) if (typeof q === 'string' && q.trim() && !queries.includes(q.trim())) queries.push(q.trim());
        }
      }
      if (!step || step.type !== 'model_output' || !Array.isArray(step.content)) continue;

      for (const block of step.content) {
        if (!block || block.type !== 'text' || typeof block.text !== 'string') continue;
        let text = block.text;
        if (!text.trim()) continue;

        const annotations = Array.isArray(block.annotations) ? block.annotations : [];
        const marks = new Map();
        for (const annotation of annotations) {
          if (!annotation || annotation.type !== 'url_citation') continue;
          const rawUrl = annotation.url || annotation.uri;
          let url = '';
          try {
            const parsed = new URL(String(rawUrl || ''));
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.toString();
          } catch (_) {}
          if (!url) continue;

          let number = sourceIndex.get(url);
          if (!number) {
            number = sources.length + 1;
            sourceIndex.set(url, number);
            sources.push({ title: String(annotation.title || new URL(url).hostname).slice(0, 120), url });
          }

          const end = Number(annotation.endIndex !== undefined ? annotation.endIndex : annotation.end_index);
          if (Number.isInteger(end) && end >= 0 && end <= text.length) {
            if (!marks.has(end)) marks.set(end, new Set());
            marks.get(end).add(number);
          }
        }

        // مواضع الإحالات من واجهة Gemini هي مواضع نصية؛ نضيف أرقام المصادر من
        // النهاية للبداية حتى لا تتغير إحداثيات الإحالات التالية.
        for (const [position, numbers] of [...marks.entries()].sort((a, b) => b[0] - a[0])) {
          const marker = ` [${[...numbers].sort((a, b) => a - b).join(',')}]`;
          text = text.slice(0, position) + marker + text.slice(position);
        }
        outputParts.push(text.trim());
      }
    }

    if (!outputParts.length && json && typeof json.output_text === 'string') {
      outputParts.push(json.output_text.trim());
    }
    const answer = outputParts.join('\n\n').trim();
    if (!answer) throw new Error('Google Search رجّع ردًا فارغًا');

    const lines = [answer];
    if (sources.length) {
      lines.push('', 'المصادر:');
      sources.slice(0, 12).forEach((source, i) => lines.push(`[${i + 1}] ${source.title} — ${source.url}`));
    }
    if (queries.length) {
      lines.push('', `عمليات البحث: ${queries.slice(0, 5).join(' | ')}`);
    }

    if (ctx.logger) {
      ctx.logger.info(`search: Google grounding نجح — ${queries.length} استعلام، ${sources.length} مصدر، ${Date.now() - started}ms`);
    }
    return lines.join('\n');
  } finally {
    clearTimeout(timer);
  }
}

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

// الصلة والتطبيع من طبقة العربي (src/ai/arabic.js). قبل كده كان هنا فلتر بياخد
// الكلمات اللي ٥ حروف أو أكتر بس على إنها "مميزة" — فاسم زي "أحمد شوقي" (كل
// كلماته أقصر من كده) مبقاش له ولا كلمة: على فرع hard-task كل النتايج بقت
// "مش متعلقة"، وعلى main كل النتايج بقت "متعلقة" حتى لو مالها علاقة.
// الاسم القصير اسم: بيتحسب، والوزن بيفرق بينه وبين كلمة عادية.
function normalizeArabic(text) {
  return arabic.normalize(text);
}

function relevant(results, query) {
  return arabic.relevant(results, query);
}

function matchCount(result, query) {
  return arabic.matchCount(result, query);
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
// إعادة صياغة الاستعلام قبل البحث: طلب صاحبه بالعربي بيوصل للمحرك زي ما هو،
// والكلام الزايد بيغرق الكلمة التقنية، والاستعلام العربي بيتقفل على منطقة عربية.
// التحويل بيحصل قبل البحث، مرة واحدة، وبلغة المصادر.
const QUERY_REWRITE_MARKER = 'SEARCH_QUERY_V1';

async function rewriteQueries({ query, ctx }) {
  const text = String(query || '');
  if (!ctx || !ctx.provider || !/[\u0600-\u06FF]/.test(text)) return null;
  try {
    const res = await ctx.provider.chat({
      tools: [],
      messages: [
        { role: 'system', content: `${QUERY_REWRITE_MARKER}\nإنت بتحوّل طلب صاحبه لاستعلامات بحث. طلبه بالعربي، والمصادر اللي هو عايزها غالبًا مش عربية. رجّع من ١ لـ٣ استعلامات قصيرة باللغة اللي المصادر بها — الأسماء والمصطلحات التقنية بتفضل زي ما هي بالحروف اللاتينية، والكلام الزايد بيتشال. لو الطلب هاتلي ريبوهات او مشاريع او كود، ضيف تلميح الموقع github.com. ممنوع تخترع اسم أو معلومة مش في طلبه. رد بـJSON بس: {"queries":["...","..."]}` },
        { role: 'user', content: `الطلب: ${text}` }
      ]
    });
    const raw = String((res && res.message && res.message.content) || '');
    const m = /\{[\s\S]*\}/.exec(raw);
    if (!m) return null;
    const obj = JSON.parse(m[0]);
    if (!Array.isArray(obj.queries)) return null;
    const out = obj.queries
      .map((q) => String(q == null ? '' : q).trim())
      .filter((q) => q.length >= 2 && q.length <= 400)
      .slice(0, 3);
    return out.length ? out : null;
  } catch (_) {
    return null;
  }
}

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
  searchTavily,
  searchGeminiGrounded,
  modelRelevance,
  rewriteQueries,
  QUERY_REWRITE_MARKER,
  RELEVANCE_MARKER,
  setRelevanceFallback,
  resetRelevanceFallback,
  fallbackRelevance,
  // بتتصدّر عشان تتختبر لوحدها
  relevant,
  matchCount,
  normalizeArabic,
  scoreResult: arabic.scoreResult,
  name: 'web_search',
  // بحث بس: قراءة من غير حساب ولا ملف — عشان كده متاحة لعضو في الجروب كمان.
  audience: 'guest',
  description: 'بحث ويب حقيقي بمصادر وروابط ومقتطفات وتواريخ نشر. استخدم basic للأسئلة المعتادة وadvanced للبحث المتشعب، وtopic=news للأخبار الحديثة. تقدر تبعت extra_queries بالتوازي، وبعدها افتح المصادر المهمة بـread_url للتحقق من التفاصيل قبل الإجابة.',
  risk: 0,
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'استعلام البحث', minLength: 2, maxLength: 400 },
      extra_queries: { type: 'array', description: 'استعلامات إضافية (اختياري)', items: { type: 'string', maxLength: 400 }, maxItems: 3 },
      count: { type: 'integer', description: 'عدد النتائج لكل استعلام (1-10)', minimum: 1, maximum: 10 },
      search_depth: { type: 'string', enum: ['fast', 'basic', 'advanced'], description: 'سرعة أو عمق البحث؛ basic افتراضي وadvanced للبحث المتشعب' },
      topic: { type: 'string', enum: ['general', 'news', 'finance'], description: 'نوع المصدر المطلوب' },
      time_range: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: 'تصفية النتائج حسب تاريخ النشر عند الحاجة' }
    },
    required: ['query']
  },
  async handler(args, ctx) {
    const count = Math.min(10, Math.max(1, args.count || ctx.config.search.count || 5));

    // في إعداد Gemini التلقائي: استخدم البحث الأصلي من Google بدل إعادة
    // صياغة السؤال ثم تجربة المحركات واحدًا واحدًا ثم تصفية النتائج بنداءات أخرى.
    const searchProvider = String(ctx.config.search.provider || 'auto').toLowerCase();
    const tavilyKey = String(ctx.config.search.tavilyKey || '').trim();
    if (tavilyKey && ['auto', 'tavily'].includes(searchProvider)) {
      try {
        return await searchTavily({
          query: args.query,
          extraQueries: args.extra_queries || [],
          count,
          searchDepth: args.search_depth || 'basic',
          topic: args.topic || null,
          timeRange: args.time_range || null,
          ctx
        });
      } catch (err) {
        ctx.logger && ctx.logger.warn('search: Tavily فشل — هجرّب المسار الاحتياطي —', String(err.message || err).slice(0, 220));
      }
    }

    // Google Grounding اختياري فقط؛ Gemini 3 على الخطة المجانية لا يدعمه.
    const isGoogleGemini = /generativelanguage\.googleapis\.com/i.test(String(ctx.config.model && ctx.config.model.baseUrl || ''));
    if (ctx.config.search.googleGrounding === true && isGoogleGemini && ['auto', 'google', 'gemini'].includes(searchProvider)) {
      try {
        return await searchGeminiGrounded({ query: args.query, extraQueries: args.extra_queries || [], ctx });
      } catch (err) {
        ctx.logger && ctx.logger.warn('search: Google grounding فشل — هجرّب المسار الاحتياطي —', String(err.message || err).slice(0, 220));
      }
    }
    // طلب عربي: بيتحوّل لاستعلامات بلغة المصادر قبل البحث. الأصل بيفضل آخر
    // بديل، فلو التحويل وقع أو رجع فاضي البحث بيكمل زي ما كان.
    const rewritten = await rewriteQueries({ query: args.query, ctx });
    const queries = (rewritten
      ? [...rewritten, args.query, ...(args.extra_queries || [])]
      : [args.query, ...(args.extra_queries || [])]).filter(Boolean).slice(0, 4);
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
    const judge = async (results) => {
      const judged = await modelRelevance({ results, query: args.query, ctx });
      if (judged !== null) return { onTopic: judged, decidedBy: 'model' };
      const fb = fallbackRelevance({ results, query: args.query, usedQueries });
      return { onTopic: fb.results, decidedBy: `fallback:${fb.name}` };
    };
    let verdict = await judge(all);
    // النتايج رجعت بس مفيش ولا واحدة ليها علاقة: بنجرب المتصفح بالاستعلام
    // المُعاد صياغته قبل ما نقول مفيش مصادر — الإجابة نفسها مش كفاية لما فيه
    // طريقة تانية لسه ماتجربتش.
    let browsed = false;
    if (!verdict.onTopic.length) {
      const bq = (rewritten && rewritten[0]) || args.query;
      try {
        const rows = await searchBrowser({ query: bq, count, ctx });
        if (rows && rows.length) {
          browsed = true;
          usedQueries.push(bq);
          for (const r of rows) {
            const key = r.url || `${r.title}|${String(r.snippet).slice(0, 50)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            all.push(r);
          }
          verdict = await judge(all);
        }
      } catch (err) {
        failures.push(`browser: ${err.message}`);
      }
    }
    const onTopic = verdict.onTopic;
    const decidedBy = verdict.decidedBy;
    if (!onTopic.length) {
      // الرد بيقول جرّب إيه بالظبط، عشان طلب تاني بنفس الصياغة يبان إنه عمل
      // حاجة مختلفة مش نفس الجملة.
      const triedList = [
        `${all.length} نتيجة من ${usedQueries.length} استعلام`,
        browsed ? 'والمتصفح كمان' : 'والمتصفح ماجابش حاجة',
        failures.length ? `(${failures.slice(0, 2).join(' | ')})` : ''
      ].filter(Boolean).join('، ');
      return `مفيش مصادر: كل اللي رجع من البحث مش متعلق بالطلب — جرّبت: ${triedList}. مش هقدّمها كمصادر ومش هكتب من دماغي. جرّب صياغة تانية أو read_url على مصدر انت عارفه.`;
    }
    const header = failures.length ? `(فشلت بعض الطرق: ${failures.length})\n\n` : '';
    return header + format(onTopic.slice(0, count * Math.max(1, usedQueries.length)), usedQueries.join(' + '));
  }
};
