'use strict';
// عميل متوافق مع OpenAI. مفيش أي مزود مكتوب جوه الكود: العنوان والمفتاح واسم الموديل
// كلهم من .env. DeepSeek أو Gemini أو Groq أو OpenRouter كلهم نفس الشكل.
const { withRetry, classifyError } = require('../utils/retry');
const gemini = require('./gemini');

// محتوى الرسالة ممكن يكون نص، أو أجزاء (نص + صورة). الأجزاء بتعدي زي ما هي
// عشان الموديل يشوف صورة الصفحة. زمان كانت بتتحول لنص وبتضيع الصورة.
function normalizeContent(content) {
  if (content == null) return '';
  if (!Array.isArray(content)) return content;
  const parts = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) parts.push({ type: 'text', text: part });
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text') {
      parts.push({ type: 'text', text: String(part.text == null ? '' : part.text) });
      continue;
    }
    if (part.type === 'image_url') {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url && part.image_url.url;
      if (url) parts.push({ type: 'image_url', image_url: { url } });
      continue;
    }
    if (part.type) parts.push(part);
  }
  return parts.length ? parts : '';
}

function hasImageParts(messages) {
  return (messages || []).some((m) => Array.isArray(m && m.content) && m.content.some((p) => p && p.type === 'image_url'));
}

// لو الموديل أو المزود رفض الصور، بنشيلها وبنكمّل نص. المهمة متقفش عشان صورة.
function stripImages(messages) {
  return (messages || []).map((m) => {
    if (!m || !Array.isArray(m.content)) return m;
    const text = m.content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n');
    return { ...m, content: text };
  });
}

function normalizeMessage(msg) {
  const out = { role: msg.role || 'assistant', content: normalizeContent(msg.content) };
  if (msg.tool_calls && msg.tool_calls.length) {
    out.tool_calls = msg.tool_calls.map((tc, i) => {
      const out_call = {
        id: tc.id || `call_${Date.now()}_${i}`,
        type: 'function',
        function: {
          name: tc.function && tc.function.name,
          arguments: typeof tc.function.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc.function.arguments || {})
        }
      };
      // جوجل (Gemini 3.x) بيرجّع thought_signature جوه extra_content، ولازم ترجعله
      // زي ما هي مع كل tool call، وإلا بيرفض الطلب بـ400 في اللفة اللي بعدها.
      if (tc.extra_content !== undefined) out_call.extra_content = tc.extra_content;
      return out_call;
    });
  }
  return out;
}

// توكنز الاستهلاك بأسماء OpenAI المألوفة، من غير ما نضيّع أي تفصيلة بترجع من
// المزود. Gemini بترجّع الكاش في prompt_tokens_details.cached_tokens (أو
// total_cached_tokens)، وتوكنز التفكير في completion_tokens_details.reasoning_tokens
// وهي متسعّرة بسعر الخرج.
function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const details = usage.prompt_tokens_details || {};
  const outDetails = usage.completion_tokens_details || {};
  const cached = Number(
    usage.cached_tokens ||
    usage.total_cached_tokens ||
    details.cached_tokens ||
    usage.prompt_cache_hit_tokens ||
    0
  );
  const reasoning = Number(outDetails.reasoning_tokens || usage.reasoning_tokens || 0);
  return {
    ...usage,
    prompt_tokens: Number(usage.prompt_tokens || 0),
    completion_tokens: Number(usage.completion_tokens || 0),
    cached_tokens: Number.isFinite(cached) ? cached : 0,
    reasoning_tokens: Number.isFinite(reasoning) ? reasoning : 0
  };
}

function createProvider(config, logger) {
  const base = String(config.model.baseUrl || '').replace(/\/+$/, '');
  // لو المزود رفض صورة مرة، مش بنحاول نبعت صور تاني في نفس التشغيل.
  // كده بنوفّر طلب فاشل مع كل جولة (المجاني عند صاحبك ١٥ طلب في الدقيقة).
  let imagesUnsupported = false;

  async function request(path, body, { timeoutMs = config.model.timeoutMs, method = 'POST' } = {}) {
    if (!config.model.apiKey) throw new Error('مفيش MODEL_API_KEY في .env');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.model.apiKey}`
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
      if (!res.ok) {
        const detail = json && json.error ? (json.error.message || JSON.stringify(json.error)) : text.slice(0, 400);
        const err = new Error(`HTTP ${res.status}: ${detail}`);
        err.status = res.status;
        err.body = json || text;
        // جوجل بتبعت Retry-After على 429. الاستنى اللي هي بتقوله أظبط من أي
        // رقم من عندنا، وبيوفر محاولات فاشلة على الحصة المجانية.
        const retryAfter = Number(res.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
        else {
          const retryDelay = json && json.error && json.error.details &&
            json.error.details.find && json.error.details.find((d) => d && d.retryDelay);
          if (retryDelay) {
            const secs = parseFloat(String(retryDelay.retryDelay));
            if (Number.isFinite(secs) && secs > 0) err.retryAfterMs = secs * 1000;
          }
        }
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  // سلم الموديلات: الموديل الأول، وبعده الاحتياطي. لو الأول خلصت حصته اليومية
  // أو اتخنق بالـ429، بنحول على اللي بعده بدل ما المهمة تفشل.
  const ladder = [config.model.name, ...((config.model && config.model.fallbacks) || [])]
    .map((m) => String(m || '').trim())
    .filter(Boolean)
    .filter((m, i, a) => a.indexOf(m) === i);
  let modelIndex = 0;

  function currentModel() {
    return ladder[Math.min(modelIndex, ladder.length - 1)];
  }

  async function chat({ messages, tools = [], temperature, maxTokens, toolChoice = 'auto', thinkingLevel }) {
    const body = {
      model: currentModel(),
      messages: imagesUnsupported ? stripImages(messages) : messages,
      stream: false
    };
    // Gemini 4 بتبص على temperature/top_p/top_k وبتتجاهلهم (ثابتين 1.0 و0.95 و64).
    // بعتهم بيوهم إن فيه تحكم مش موجود، ورقم برّا المدى بيرجع 400. فمش بنبعتهم.
    if (!gemini.isGemini4(body.model)) {
      body.temperature = temperature === undefined ? config.model.temperature : temperature;
    }
    const wanted = maxTokens || config.model.maxTokens;
    if (wanted) {
      const spec = gemini.specFor(body.model);
      // سقف الطلب الواحد على Helium هو 65,536. فوق كده محتاج long decode
      // (max_output_tokens أكبر + background) وإحنا مش بنعمله هنا.
      body.max_tokens = spec ? Math.min(Number(wanted) || spec.maxOutput, spec.maxOutput) : wanted;
    }
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = toolChoice;
    }
    // مستوى التفكير: الحقل الصح على واجهة OpenAI المتوافقة هو reasoning_effort،
    // وقيمه على Helium هي minimal/low/medium/high/xhigh (openai.md). مبنبعتش
    // المستوى لو الموديل مش بيقبله، ومبنبعتش reasoning_effort وthinking_config
    // مع بعض أبداً — جوجل بتقول إنهم بيتعارضوا.
    const wantedLevel = thinkingLevel || config.model.thinking.level;
    const think = gemini.resolveLevel(body.model, wantedLevel);
    if (think.send) body.reasoning_effort = think.level;
    if (think.clamped) logger.warn(`provider: ${think.reason}`);
    Object.assign(body, config.model.extraBody || {});

    const attemptCall = async (payload) => request('/chat/completions', payload);

    let result = null;
    let lastError = null;
    for (let hop = modelIndex; hop < ladder.length; hop++) {
      body.model = ladder[hop];
      result = await withRetry(async () => {
      try {
        return await attemptCall(body);
      } catch (err) {
        // بعض المزودين المجانيين بيرفضوا tool_choice أو max_tokens، وبعضهم بيرفض
        // الصور. بنشيل اللي اترفض ونجرب تاني بدل ما نفشل المهمة.
        const msg = String(err.message || '');
        if (err.status === 400) {
          const paramIssue = /tool_choice|max_tokens|temperature|reasoning_effort/i.test(msg);
          const imageIssue = !imagesUnsupported && hasImageParts(body.messages) && /image|vision|multimodal|media|attachment/i.test(msg);
          if (paramIssue || imageIssue) {
            const retryBody = { ...body };
            if (paramIssue) {
              logger.warn('provider: retrying without optional params —', msg.slice(0, 200));
              delete retryBody.tool_choice;
              delete retryBody.max_tokens;
              delete retryBody.temperature;
              delete retryBody.reasoning_effort;
            }
            if (imageIssue) {
              logger.warn('provider: الموديل رفض الصور — هكمّل نص بس —', msg.slice(0, 200));
              imagesUnsupported = true;
              retryBody.messages = stripImages(body.messages);
            }
            return await attemptCall(retryBody);
          }
        }
        throw err;
      }
    }, {
      attempts: 4,
      delayMs: 800,
      // 429 على الخطة المجانية معناه تعدّيت الحد في الدقيقة، مش خلصت الحصة.
      // الاستنى القصير مش بينفع، فبنستنى أطول ونحاول تاني.
      delayFor: (err, i) => (err.retryAfterMs ? err.retryAfterMs : (classifyError(err) === 'rate_limit' ? 20000 * i : 800 * Math.pow(2, i - 1))),
      shouldRetry: (err) => {
        const c = classifyError(err);
        return c === 'rate_limit' || c === 'network' || c === 'timeout' || (err.status >= 500);
      },
        onAttempt: (err, i) => logger.warn(`provider: attempt ${i} failed — ${String(err.message).slice(0, 200)}`)
      });

      if (result.ok) break;
      lastError = result.error || new Error('فشل الاتصال بالموديل');
      const cls = classifyError(lastError);
      const nextModel = ladder[hop + 1];
      if (cls === 'rate_limit' && nextModel) {
        logger.warn(`provider: ${ladder[hop]} وقف (${String(lastError.message).slice(0, 80)}) — بحول على ${nextModel}`);
        modelIndex = hop + 1;
        continue;
      }
      break;
    }

    if (!result || !result.ok) {
      const err = lastError || new Error('فشل الاتصال بالموديل');
      err.errorClass = classifyError(err);
      throw err;
    }

    const json = result.value;
    const choice = json && json.choices && json.choices[0];
    if (!choice || !choice.message) throw new Error('رد الموديل فاضي أو مش مفهوم');
    const message = normalizeMessage(choice.message);
    return {
      message,
      usage: normalizeUsage(json.usage),
      // الموديل اللي ردّ فعلاً. السلم ممكن يكون حوّل على الاحتياطي، والتكلفة
      // بتتحسب بسعر الموديل اللي اشتغل مش بسعر اللي في الإعداد.
      model: body.model,
      thinkingLevel: body.reasoning_effort || null,
      raw: json,
      finishReason: choice.finish_reason || null,
      imagesSupported: !imagesUnsupported
    };
  }

  async function listModels() {
    const json = await request('/models', null, { method: 'GET', timeoutMs: 30000 });
    return (json && json.data ? json.data : []).map((m) => m.id).filter(Boolean);
  }

  return { chat, listModels, baseUrl: base, modelName: config.model.name, imagesSupported: () => !imagesUnsupported };
}

module.exports = { createProvider, normalizeMessage, normalizeContent, hasImageParts, stripImages, normalizeUsage };
