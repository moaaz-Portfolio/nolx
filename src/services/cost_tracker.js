'use strict';
// تتبع الاستهلاك والتكلفة. الأسعار من config.pricing، والتكلفة بتتحسب من نفس
// الأرقام مش من تقديرات مكتوبة بالإيد.
//
// فيه حاجتين مختلفين بيتحسبوا:
// 1) الفلوس المدفوعة فعلاً (billed): على الخطة المجانية = صفر.
// 2) سعر الظل (shadow): نفس التوكنز بالأسعار المدفوعة. ده اللي حد الصرف بيعد
//    عليه على المجاني، وإلا الحد كان بيقول صفر وميوقفش حاجة أبداً.
//
// ملاحظة مهمة في Helium: توكنز التفكير بتتحسب وتتسعّر بسعر الخرج. فالخرج مش
// "الرد" بس — اللي بيتحسب هو completion_tokens كاملة زي ما المزود رجّعها.
const gemini = require('../ai/gemini');

function createCostTracker({ db, config, logger }) {
  function serviceTier() {
    const t = String((config.model && config.model.serviceTier) || 'standard').toLowerCase();
    return ['standard', 'batch', 'flex', 'priority'].includes(t) ? t : 'standard';
  }

  function userTier() {
    return config.model && config.model.tier === 'paid' ? 'paid' : 'free';
  }

  // أسعار موديل Gemini: بيرجع {rates, shadowRates, cacheDiscount} أو null.
  function geminiRates(model) {
    const entry = config.pricing.gemini && config.pricing.gemini[model];
    if (!entry) return null;
    const tier = userTier();
    const paid = entry.tiers.paid[serviceTier()] || entry.tiers.paid.standard;
    return {
      rates: tier === 'paid' ? paid : entry.tiers.free,
      shadowRates: entry.tiers.paid.standard,
      cacheDiscount: gemini.specFor(model) ? gemini.specFor(model).cacheDiscount : 0.95
    };
  }

  function tokensOf(usage) {
    const cached = Number(usage.cached_tokens || (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0);
    const input = Number(usage.prompt_tokens || 0);
    const output = Number(usage.completion_tokens || 0);
    const reasoning = Number(usage.reasoning_tokens || (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens) || 0);
    return {
      input,
      output,
      cached: Math.min(cached, input || cached),
      // الجزء اللي مش في الكاش بيتسعّر بالسعر الكامل.
      miss: Math.max(0, input - Math.min(cached, input || cached)),
      reasoning
    };
  }

  function costFromRates(t, rates) {
    if (!rates) return 0;
    return (t.cached / 1e6) * Number(rates.cachedInput || 0) +
      (t.miss / 1e6) * Number(rates.input || 0) +
      (t.output / 1e6) * Number(rates.output || 0);
  }

  // التكلفة القديمة (DeepSeek): ذروة وغير ذروة، من config.pricing.models.
  function legacyCost(model, usage) {
    const table = config.pricing.models[model];
    if (!table || !usage) return null;
    const phase = config.isPeak() ? table.peak : table.offPeak;
    const cached = Number(
      usage.prompt_cache_hit_tokens ||
      usage.cached_tokens ||
      (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ||
      (usage.input_tokens_details && usage.input_tokens_details.cached_tokens) ||
      0
    );
    const promptTokens = Number(usage.prompt_tokens || 0);
    const missTokens = Number(usage.prompt_cache_miss_tokens || Math.max(0, promptTokens - cached));
    const outTokens = Number(usage.completion_tokens || 0);
    return (cached / 1e6) * phase.cacheHit + (missTokens / 1e6) * phase.input + (outTokens / 1e6) * phase.output;
  }

  // التفصيل الكامل: billed (اللي هتدفعه) و shadow (اللي بيتحسب بأسعار مدفوعة).
  function detail({ model, usage, kind = 'chat' }) {
    if (kind === 'search' || kind === 'fetch') {
      const per = config.pricing.perRequest[kind] || 0;
      return { usd: per, shadowUsd: per, tokens: { input: 0, output: 0, cached: 0, miss: 0, reasoning: 0 } };
    }
    const t = usage ? tokensOf(usage) : { input: 0, output: 0, cached: 0, miss: 0, reasoning: 0 };
    const g = geminiRates(model);
    if (g) {
      const usd = costFromRates(t, g.rates);
      const shadowUsd = costFromRates(t, g.shadowRates);
      return { usd: Number(usd.toFixed(8)), shadowUsd: Number(shadowUsd.toFixed(8)), tokens: t, tier: userTier(), serviceTier: serviceTier() };
    }
    const legacy = usage ? legacyCost(model, usage) : null;
    if (legacy == null) return { usd: 0, shadowUsd: 0, tokens: t };
    return { usd: Number(legacy.toFixed(8)), shadowUsd: Number(legacy.toFixed(8)), tokens: t };
  }

  function estimate(args) {
    return detail(args).usd;
  }

  function record({ taskId = null, model = null, usage = null, kind = 'chat', requests = 1, provider = 'openai-compatible' }) {
    const usedModel = model || config.model.name;
    const d = detail({ model: usedModel, usage, kind });
    db.run(
      `INSERT INTO api_usage (task_id, provider, model, kind, input_tokens, output_tokens, cached_tokens, requests, cost_usd, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [taskId, provider, usedModel, kind,
        d.tokens.input,
        d.tokens.output,
        d.tokens.cached,
        requests, d.usd, new Date().toISOString()]
    );
    return d.usd;
  }

  // سعر الظل لسطر محفوظ. الموديلات القديمة (DeepSeek) تكلفتها محفوظة أصلاً
  // في cost_usd، فبنستخدمها زي ما هي.
  function shadowOfRow(row) {
    const g = geminiRates(row.model);
    if (!g) return Number(row.cost || 0);
    const input = Number(row.input || 0);
    const cached = Number(row.cached || 0);
    const output = Number(row.output || 0);
    return costFromRates({ input, output, cached: Math.min(cached, input), miss: Math.max(0, input - Math.min(cached, input)), reasoning: 0 }, g.shadowRates);
  }

  function totals(sinceIso) {
    const row = db.get(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output,
              COALESCE(SUM(cached_tokens),0) AS cached, COALESCE(SUM(cost_usd),0) AS cost
       FROM api_usage WHERE created_at >= ?`,
      [sinceIso]
    );
    const rows = db.all(
      `SELECT model, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output,
              COALESCE(SUM(cached_tokens),0) AS cached, COALESCE(SUM(cost_usd),0) AS cost
       FROM api_usage WHERE created_at >= ? GROUP BY model`,
      [sinceIso]
    );
    const shadow = rows.reduce((sum, r) => sum + shadowOfRow(r), 0);
    return {
      requests: Number(row.requests),
      input: Number(row.input),
      output: Number(row.output),
      cached: Number(row.cached),
      cost: Number(row.cost),
      shadow: Number(shadow.toFixed(8))
    };
  }

  function startOfDay() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  function startOfMonth() {
    const d = new Date();
    d.setDate(1);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  // حد الصرف. على المجاني الفلوس المدفوعة صفر دايماً، فبنعد على سعر الظل.
  // وفيه كمان سقوف توكنز/طلبات (لو المستخدم حطها) عشان الحد يبقى له معنى
  // على المجاني حتى لو الأسعار صفر.
  function budgetStatus() {
    const day = totals(startOfDay());
    const month = totals(startOfMonth());
    const tier = userTier();
    const dayLimit = tier === 'paid' ? config.budget.dailyUsd : config.budget.shadowDailyUsd;
    const monthLimit = tier === 'paid' ? config.budget.monthlyUsd : config.budget.shadowMonthlyUsd;
    const daySpend = tier === 'paid' ? day.cost : day.shadow;
    const monthSpend = tier === 'paid' ? month.cost : month.shadow;
    const dayRatio = dayLimit > 0 ? daySpend / dayLimit : 0;
    const monthRatio = monthLimit > 0 ? monthSpend / monthLimit : 0;
    const tokenLimit = Number(config.budget.dailyTokens || 0);
    const requestLimit = Number(config.budget.dailyRequests || 0);
    const tokenRatio = tokenLimit > 0 ? (day.input + day.output) / tokenLimit : 0;
    const requestRatio = requestLimit > 0 ? day.requests / requestLimit : 0;
    return {
      tier,
      day,
      month,
      dayLimit,
      monthLimit,
      daySpend,
      monthSpend,
      dayRatio,
      monthRatio,
      tokenLimit,
      requestLimit,
      tokenRatio,
      requestRatio,
      basis: tier === 'paid' ? 'billed' : 'shadow',
      exceeded: dayRatio >= 1 || monthRatio >= 1 || tokenRatio >= 1 || requestRatio >= 1,
      warning: dayRatio >= config.budget.alertAt || monthRatio >= config.budget.alertAt ||
        tokenRatio >= config.budget.alertAt || requestRatio >= config.budget.alertAt
    };
  }

  function report() {
    const day = totals(startOfDay());
    const month = totals(startOfMonth());
    const rows = db.all(
      `SELECT kind, COUNT(*) AS requests, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage
       WHERE created_at >= ? GROUP BY kind ORDER BY cost DESC`,
      [startOfMonth()]
    );
    const egyptian = 48.5; // سعر تقديري للعرض بس؛ الحساب الحقيقي بالدولار
    const b = budgetStatus();
    const paid = b.tier === 'paid';
    const lines = [
      `📊 الاستهلاك`,
      ``,
      `النهاردة: ${day.requests} طلب — ${day.input + day.output} توكن — ${paid ? `$${day.cost.toFixed(4)}` : `ظل $${day.shadow.toFixed(4)}`} (حد ${paid ? `$${b.dayLimit}` : `ظل $${b.dayLimit}`})`,
      `الشهر: ${month.requests} طلب — ${month.input + month.output} توكن — ${paid ? `$${month.cost.toFixed(4)}` : `ظل $${month.shadow.toFixed(4)}`} (حد ${paid ? `$${b.monthLimit}` : `ظل $${b.monthLimit}`})`,
      `كاش: ${month.cached} توكن`,
      `الخطة: ${paid ? 'مدفوعة' : 'مجانية'} — ${config.model.name} بمستوى تفكير ${config.model.thinking.level}`
    ];
    if (!paid && month.shadow > 0) {
      lines.push(`لو كنت على المدفوع: $${month.shadow.toFixed(4)} (ده اللي بنعد عليه في الحد)`);
    }
    lines.push(`تقديري بالجنيه: ${((paid ? month.cost : month.shadow) * egyptian).toFixed(2)} ج.م`);
    if (b.tokenLimit > 0) lines.push(`توكنز النهاردة: ${day.input + day.output} من ${b.tokenLimit}`);
    if (b.requestLimit > 0) lines.push(`طلبات النهاردة: ${day.requests} من ${b.requestLimit}`);
    if (rows.length) {
      lines.push('');
      lines.push('بالتفصيل (الشهر):');
      for (const r of rows) lines.push(`- ${r.kind}: ${r.requests} طلب — $${Number(r.cost).toFixed(4)}`);
    }
    if (b.warning) lines.push(`\n⚠️ وصلت ${Math.round(Math.max(b.dayRatio, b.monthRatio, b.tokenRatio, b.requestRatio) * 100)}% من الحد.`);
    return lines.join('\n');
  }

  return { record, totals, budgetStatus, report, estimate, detail, userTier, serviceTier };
}

module.exports = { createCostTracker };
