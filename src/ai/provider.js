'use strict';
// عميل متوافق مع OpenAI. مفيش أي مزود مكتوب جوه الكود: العنوان والمفتاح واسم الموديل
// كلهم من .env. DeepSeek أو Gemini أو Groq أو OpenRouter كلهم نفس الشكل.
const { withRetry, classifyError } = require('../utils/retry');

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

// الأخطاء المؤقتة: الموديل مشغول أو المزود بيقول «جرّب تاني». دي مش عيب في
// الطلب، ودليلها إن نفس الطلب بينجح على موديل تاني. قبل كده الانتقال للموديل
// اللي بعده كان مشروط بالـ429 بس، فـ503 كان بيرمي والبوت يسكت والموديل
// الاحتياطي موجود وما بيتندهش (رن 50763844628، ٢١ ديسمبر: ٣.٨-فلاش 503
// والبوت مش بيرد، و٣.١-فلاش-لايت رد في ١٥ قرار ورا بعض).
// الأخطاء الدائمة (مفتاح غلط، 400، موديل مش موجود) مش بتلف على السلسلة:
// مفيش موديل هينجح فيها، واللف بيدفن السبب الحقيقي.
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);

function isTransientModelError(err) {
  if (!err) return false;
  if (TRANSIENT_STATUS.has(Number(err.status))) return true;
  return classifyError(err) === 'rate_limit';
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

  async function chat({ messages, tools = [], temperature, maxTokens, toolChoice = 'auto', thinking }) {
    const body = {
      model: currentModel(),
      messages: imagesUnsupported ? stripImages(messages) : messages,
      temperature: temperature === undefined ? config.model.temperature : temperature,
      stream: false
    };
    if (maxTokens || config.model.maxTokens) body.max_tokens = maxTokens || config.model.maxTokens;
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = toolChoice;
    }
    if (config.model.reasoningEffort) body.reasoning_effort = config.model.reasoningEffort;
    // مفتاح وضع التفكير لكل طلب: {thinking:{type:'disabled'|'enabled'}}.
    // undefined = سيب المزوّد على افتراضيه، ومش بنبعت الحقل خالص.
    if (thinking !== undefined) body.thinking = { type: thinking ? 'enabled' : 'disabled' };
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
          const paramIssue = /tool_choice|max_tokens|temperature/i.test(msg);
          const imageIssue = !imagesUnsupported && hasImageParts(body.messages) && /image|vision|multimodal|media|attachment/i.test(msg);
          if (paramIssue || imageIssue) {
            const retryBody = { ...body };
            if (paramIssue) {
              logger.warn('provider: retrying without optional params —', msg.slice(0, 200));
              delete retryBody.tool_choice;
              delete retryBody.max_tokens;
              delete retryBody.temperature;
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
      delayFor: (err, i) => (classifyError(err) === 'rate_limit' ? 20000 * i : 800 * Math.pow(2, i - 1)),
      shouldRetry: (err) => {
        const c = classifyError(err);
        return c === 'rate_limit' || c === 'network' || c === 'timeout' || (err.status >= 500);
      },
        onAttempt: (err, i) => logger.warn(`provider: attempt ${i} failed — ${String(err.message).slice(0, 200)}`)
      });

      if (result.ok) break;
      lastError = result.error || new Error('فشل الاتصال بالموديل');
      const nextModel = ladder[hop + 1];
      if (isTransientModelError(lastError) && nextModel) {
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
    // الموديل اللي رد فعلًا، مش اللي طلبناه: لو السلسلة نزلت على احتياطي،
    // اللوج والرد لازم يقولوا كده بدل ما يفضل الاسم الأول معلّق على كل حاجة.
    const answeredBy = String(body.model || '');
    if (answeredBy && answeredBy !== ladder[0]) {
      logger.warn(`provider: الرد جاي من ${answeredBy} (الأساسي ${ladder[0]})`);
    } else {
      logger.info(`provider: الرد جاي من ${answeredBy}`);
    }
    return {
      message,
      model: answeredBy,
      thinking: thinking === undefined ? null : (thinking ? 'enabled' : 'disabled'),
      usage: json.usage || null,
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

module.exports = { createProvider, normalizeMessage, normalizeContent, hasImageParts, stripImages };
