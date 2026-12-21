'use strict';
// تتبع الاستهلاك والتكلفة. الأسعار من config.pricing (منقولة من صفحة DeepSeek الرسمية)
// والتكلفة بتتحسب من نفس الأرقام، مش من تقديرات مكتوبة بالإيد.

function createCostTracker({ db, config, logger }) {
  const warned = new Set();
  function priceFor(model, kind) {
    const table = config.pricing.models[model];
    if (!table) return null;
    const phase = config.isPeak() ? table.peak : table.offPeak;
    return { phase, kind };
  }

  function estimate({ model, usage, kind = 'chat' }) {
    if (kind === 'search' || kind === 'fetch') {
      const per = config.pricing.perRequest[kind] || 0;
      return per;
    }
    if (!usage) return 0;
    const table = config.pricing.models[model];
    // موديل مش في الجدول = سعره مش معروف، مش صفر. صفر معناه إن حارس الميزانية
    // عمره ما هيقف، والبوت هيقول لصاحبه إنه صرف $0 وهو بيصرف.
    if (!table) return null;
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
    const cost = (cached / 1e6) * phase.cacheHit + (missTokens / 1e6) * phase.input + (outTokens / 1e6) * phase.output;
    return Number(cost.toFixed(8));
  }

  function record({ taskId = null, model = null, usage = null, kind = 'chat', requests = 1, provider = 'openai-compatible', thinking = null }) {
    const cost = estimate({ model: model || config.model.name, usage, kind });
    if (cost === null && logger && !warned.has(model || config.model.name)) {
      warned.add(model || config.model.name);
      logger.warn(`سعر الموديل ${model || config.model.name} مش معروف — التكلفة بتتسجل بلا سعر، مش صفر`);
    }
    db.run(
      `INSERT INTO api_usage (task_id, provider, model, kind, input_tokens, output_tokens, cached_tokens, requests, cost_usd, thinking, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [taskId, provider, model || config.model.name, kind,
        Number((usage && usage.prompt_tokens) || 0),
        Number((usage && usage.completion_tokens) || 0),
        Number(
          usage && (
            usage.prompt_cache_hit_tokens ||
            usage.cached_tokens ||
            (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ||
            (usage.input_tokens_details && usage.input_tokens_details.cached_tokens)
          ) || 0
        ),
        requests, cost, thinking, new Date().toISOString()]
    );
    return cost;
  }

  function totals(sinceIso) {
    const row = db.get(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output,
              COALESCE(SUM(cached_tokens),0) AS cached, COALESCE(SUM(cost_usd),0) AS cost,
              COALESCE(SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END),0) AS unpriced
       FROM api_usage WHERE created_at >= ?`,
      [sinceIso]
    );
    return {
      requests: Number(row.requests),
      input: Number(row.input),
      output: Number(row.output),
      cached: Number(row.cached),
      cost: Number(row.cost),
      unpriced: Number(row.unpriced)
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

  function budgetStatus() {
    const day = totals(startOfDay());
    const month = totals(startOfMonth());
    const dayRatio = config.budget.dailyUsd > 0 ? day.cost / config.budget.dailyUsd : 0;
    const monthRatio = config.budget.monthlyUsd > 0 ? month.cost / config.budget.monthlyUsd : 0;
    return {
      day,
      month,
      dayLimit: config.budget.dailyUsd,
      monthLimit: config.budget.monthlyUsd,
      dayRatio,
      monthRatio,
      exceeded: dayRatio >= 1 || monthRatio >= 1,
      warning: dayRatio >= config.budget.alertAt || monthRatio >= config.budget.alertAt
    };
  }

  // استهلاك الشهر مفصّل بنوع الطلب (محادثة/بحث/قراءة صفحات)
  function monthByKind() {
    return db.all(
      `SELECT kind, COUNT(*) AS requests, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage
       WHERE created_at >= ? GROUP BY kind ORDER BY cost DESC`,
      [startOfMonth()]
    );
  }

  function report() {
    const day = totals(startOfDay());
    const month = totals(startOfMonth());
    const rows = monthByKind();
    const egyptian = 48.5; // سعر تقديري للعرض بس؛ الحساب الحقيقي بالدولار
    const lines = [
      `📊 الاستهلاك`,
      ``,
      `النهاردة: ${day.requests} طلب — ${day.input + day.output} توكن — $${day.cost.toFixed(4)} (حد ${config.budget.dailyUsd}$)`,
      `الشهر: ${month.requests} طلب — ${month.input + month.output} توكن — $${month.cost.toFixed(4)} (حد ${config.budget.monthlyUsd}$)`,
      `كاش: ${month.cached} توكن`,
      `تقديري بالجنيه: ${(month.cost * egyptian).toFixed(2)} ج.م`
    ];
    if (rows.length) {
      lines.push('');
      lines.push('بالتفصيل (الشهر):');
      for (const r of rows) lines.push(`- ${r.kind}: ${r.requests} طلب — $${Number(r.cost).toFixed(4)}`);
    }
    const b = budgetStatus();
    if (b.month.unpriced) {
      lines.push(`\nℹ️ ${b.month.unpriced} طلب من غير سعر معروف — التكلفة الحقيقية أعلى من الرقم اللي فوق.`);
    }
    if (b.warning) lines.push(`\n⚠️ وصلت ${Math.round(Math.max(b.dayRatio, b.monthRatio) * 100)}% من الحد.`);
    return lines.join('\n');
  }

  return { record, totals, budgetStatus, report, estimate, monthByKind };
}

module.exports = { createCostTracker };
