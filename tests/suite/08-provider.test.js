'use strict';
// ٨) مزود الموديل: الشكل اللي بيتبعت، التعامل مع أخطاء المزود، سلم الموديلات،
// والصور. كل اختبار بيحاكي سيرفر HTTP حقيقي على 127.0.0.1 — مفيش شبكة برّه.
const http = require('http');
const { test, buildBot, makeConfig, assert } = require('./harness');
const providerLib = require('../../src/ai/provider');

const AREA = 'provider';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// سيرفر موديل بيسجل الطلبات ويرد باللي بنحدده.
async function serve(replies) {
  const state = { requests: [], served: 0 };
  const queue = Array.isArray(replies) ? replies.slice() : [replies];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let json = {};
      try { json = JSON.parse(body || '{}'); } catch (_) {}
      state.requests.push({ url: req.url, body: json });
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }));
      }
      const reply = queue[Math.min(state.served, queue.length - 1)];
      state.served++;
      if (typeof reply === 'function') return reply(req, res, json, state);
      if (reply.status) {
        res.writeHead(reply.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(reply.body || { error: { message: reply.message || 'err' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: reply.message || { role: 'assistant', content: 'تمام' }, finish_reason: 'stop' }],
        usage: reply.usage || { prompt_tokens: 10, completion_tokens: 5 }
      }));
    });
  });
  const port = await listen(server);
  return { baseUrl: `http://127.0.0.1:${port}/v1`, state, close: () => new Promise((r) => server.close(r)) };
}

async function providerWith(replies, over = {}) {
  const srv = await serve(replies);
  const config = makeConfig({ patch: { model: { baseUrl: srv.baseUrl, apiKey: 'k', name: 'm1', timeoutMs: 5000, fallbacks: [], temperature: 0.3, maxTokens: null, reasoningEffort: '', extraBody: {} } } });
  Object.assign(config.model, over.model || {});
  const provider = providerLib.createProvider(config, { warn() {}, error() {}, info() {}, debug() {} });
  return { srv, provider, config };
}

// ---------------------------------------------------------------- ١. الشكل
test('normalizeContent: النص العادي بيفضل زي ما هو', async () => {
  assert.strictEqual(providerLib.normalizeContent('نص'), 'نص');
  assert.strictEqual(providerLib.normalizeContent(null), '');
}, { area: AREA });

test('normalizeContent: الأجزاء بتتحول لشكل OpenAI', async () => {
  const out = providerLib.normalizeContent([{ type: 'text', text: 'مرحبا' }, { type: 'image_url', image_url: { url: 'data:x' } }]);
  assert.deepStrictEqual(out[0], { type: 'text', text: 'مرحبا' });
  assert.deepStrictEqual(out[1], { type: 'image_url', image_url: { url: 'data:x' } });
}, { area: AREA });

test('normalizeContent: صورة كسلسلة نصية بتتحول لشكل موحد', async () => {
  const out = providerLib.normalizeContent([{ type: 'image_url', image_url: 'data:image/png;base64,AAA' }]);
  assert.strictEqual(out[0].image_url.url, 'data:image/png;base64,AAA');
}, { area: AREA });

test('hasImageParts: بيلقط الصور وبيتجاهل النص', async () => {
  assert.strictEqual(providerLib.hasImageParts([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }]), true);
  assert.strictEqual(providerLib.hasImageParts([{ role: 'user', content: 'نص' }]), false);
}, { area: AREA });

test('stripImages: بيشيل الصور وبيسيب النص', async () => {
  const out = providerLib.stripImages([{ role: 'tool', content: [{ type: 'text', text: 'نص' }, { type: 'image_url', image_url: { url: 'x' } }] }]);
  assert.strictEqual(out[0].content, 'نص');
}, { area: AREA });

test('normalizeMessage: وسائط الأداة بتتحول لنص JSON', async () => {
  const out = providerLib.normalizeMessage({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'x', arguments: { a: 1 } } }] });
  assert.strictEqual(out.tool_calls[0].function.arguments, '{"a":1}');
}, { area: AREA });

test('normalizeMessage: tool call من غير id بياخد id', async () => {
  const out = providerLib.normalizeMessage({ role: 'assistant', tool_calls: [{ function: { name: 'x', arguments: '{}' } }] });
  assert.ok(out.tool_calls[0].id.startsWith('call_'));
}, { area: AREA });

test('normalizeMessage: extra_content بتاع جوجل بيتحفظ زي ما هو', async () => {
  const out = providerLib.normalizeMessage({ role: 'assistant', tool_calls: [{ id: 'c', extra_content: { thought_signature: 'sig' }, function: { name: 'x', arguments: '{}' } }] });
  assert.deepStrictEqual(out.tool_calls[0].extra_content, { thought_signature: 'sig' });
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الطلب
test('الطلب: الموديل والرسايل والـtemperature بيتحسبوا صح', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'أهلاً' } });
  try {
    const res = await provider.chat({ messages: [{ role: 'user', content: 'هاي' }] });
    const body = srv.state.requests[0].body;
    assert.strictEqual(body.model, 'm1');
    assert.strictEqual(body.temperature, 0.3);
    assert.strictEqual(body.stream, false);
    assert.strictEqual(res.message.content, 'أهلاً');
  } finally { await srv.close(); }
}, { area: AREA });

test('الطلب: الأدوات بتتبعت بس لما تكون موجودة', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' } });
  try {
    await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(srv.state.requests[0].body.tools, undefined);
    await provider.chat({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'a' } }] });
    assert.strictEqual(srv.state.requests[1].body.tools.length, 1);
    assert.strictEqual(srv.state.requests[1].body.tool_choice, 'auto');
  } finally { await srv.close(); }
}, { area: AREA });

test('الطلب: max_tokens و reasoning_effort بيتحسبوا لو متحددين', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' } }, { model: { maxTokens: 512, reasoningEffort: 'low' } });
  try {
    await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(srv.state.requests[0].body.max_tokens, 512);
    assert.strictEqual(srv.state.requests[0].body.reasoning_effort, 'low');
  } finally { await srv.close(); }
}, { area: AREA });

test('الطلب: الاستهلاك بيرجع زي ما المزود قاله', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' }, usage: { prompt_tokens: 7, completion_tokens: 3 } });
  try {
    const res = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(res.usage.prompt_tokens, 7);
  } finally { await srv.close(); }
}, { area: AREA });

test('الطلب: من غير مفتاح بيرمي خطأ واضح قبل أي شبكة', async () => {
  const config = makeConfig({ patch: { model: { apiKey: '' } } });
  const provider = providerLib.createProvider(config, { warn() {}, error() {}, info() {}, debug() {} });
  await assert.rejects(() => provider.chat({ messages: [] }), /MODEL_API_KEY/);
}, { area: AREA });

test('الطلب: رد فاضي من المزود بيرمي خطأ مفهوم', async () => {
  const { srv, provider } = await providerWith((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [] }));
  });
  try {
    await assert.rejects(() => provider.chat({ messages: [{ role: 'user', content: 'x' }] }), /فاضي|مش مفهوم/);
  } finally { await srv.close(); }
}, { area: AREA });

// ---------------------------------------------------------------- ٣. أخطاء المزود
test('400 على tool_choice: بيعيد المحاولة من غير المعاملات الاختيارية', async () => {
  let calls = 0;
  const { srv, provider } = await providerWith([
    (req, res) => { calls++; res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'tool_choice is not supported' } })); },
    { message: { role: 'assistant', content: 'تمام' } }
  ]);
  try {
    const res = await provider.chat({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'a' } }] });
    assert.strictEqual(calls, 1);
    assert.strictEqual(srv.state.requests[1].body.tool_choice, undefined, 'المعامل المرفوض لازم يتشال');
    assert.strictEqual(res.message.content, 'تمام');
  } finally { await srv.close(); }
}, { area: AREA });

test('400 على الصور: بيكمل نص من غير صور وبيفضل كده للمهمة', async () => {
  const { srv, provider } = await providerWith([
    (req, res) => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'image input is not supported' } })); },
    { message: { role: 'assistant', content: 'نص بس' } },
    { message: { role: 'assistant', content: 'تاني' } }
  ]);
  try {
    const withImage = [{ role: 'user', content: [{ type: 'text', text: 'شوف' }, { type: 'image_url', image_url: { url: 'data:x' } }] }];
    const first = await provider.chat({ messages: withImage });
    assert.strictEqual(first.imagesSupported, false);
    await provider.chat({ messages: withImage });
    const last = srv.state.requests[srv.state.requests.length - 1].body.messages;
    assert.strictEqual(Array.isArray(last[0].content), false, 'مفيش صور تتبعت تاني');
  } finally { await srv.close(); }
}, { area: AREA });

test('429: بعد ما المحاولات تخلص بيحول للموديل التالي في السلم', async () => {
  // التهدئة الحقيقية بين محاولات 429 عشرين ثانية، فبنشيل التهدئة بس (مش المؤقتات)
  // عشان الاختبار يقيس منطق السلم مش وقت الانتظار.
  const retryPath = require.resolve('../../src/utils/retry');
  const providerPath = require.resolve('../../src/ai/provider');
  const retryMod = require(retryPath);
  const originalWithRetry = retryMod.withRetry;
  retryMod.withRetry = (fn, opts = {}) => originalWithRetry(fn, { ...opts, delayFor: () => 0 });
  delete require.cache[providerPath];
  const fresh = require(providerPath);
  const { srv, config } = await providerWith((req, res, body) => {
    if (body.model === 'm2') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'من الموديل التاني' } }] }));
    }
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'rate limit' } }));
  }, { model: { fallbacks: ['m2'] } });
  try {
    const p2 = fresh.createProvider(config, { warn() {}, error() {}, info() {}, debug() {} });
    const res = await p2.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(res.message.content, 'من الموديل التاني');
    const models = srv.state.requests.map((r) => r.body.model);
    assert.strictEqual(models[0], 'm1');
    assert.strictEqual(models[models.length - 1], 'm2', 'آخر طلب لازم يبقى للموديل التاني');
  } finally {
    retryMod.withRetry = originalWithRetry;
    delete require.cache[providerPath];
    await srv.close();
  }
}, { area: AREA });

test('401: بيرمي خطأ مصنف auth ومبيحاولش تاني', async () => {
  let calls = 0;
  const { srv, provider } = await providerWith([(req, res) => { calls++; res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'unauthorized' } })); }]);
  try {
    await assert.rejects(() => provider.chat({ messages: [{ role: 'user', content: 'x' }] }), (err) => err.errorClass === 'auth' || /401/.test(err.message));
    assert.strictEqual(calls, 1, 'المفتاح الغلط مش بيتصلح بإعادة المحاولة');
  } finally { await srv.close(); }
}, { area: AREA });

test('500 متكرر: بيعيد المحاولة وبعدها بيرمي', async () => {
  let calls = 0;
  const { srv, provider } = await providerWith([(req, res) => { calls++; res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'boom' } })); }]);
  try {
    await assert.rejects(() => provider.chat({ messages: [{ role: 'user', content: 'x' }] }));
    assert.ok(calls >= 2, `المحاولات ${calls}`);
  } finally { await srv.close(); }
}, { area: AREA });

test('رد JSON تالف: بيرمي خطأ مش بيرجع رسالة فاضية', async () => {
  const { srv, provider } = await providerWith([(req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('not json'); }]);
  try {
    await assert.rejects(() => provider.chat({ messages: [{ role: 'user', content: 'x' }] }));
  } finally { await srv.close(); }
}, { area: AREA });

test('listModels: بيرجع أسماء الموديلات المتاحة', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' } });
  try {
    assert.deepStrictEqual(await provider.listModels(), ['m1', 'm2']);
  } finally { await srv.close(); }
}, { area: AREA });

test('baseUrl: الشرطة الأخيرة بتتشال', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' } }, { model: { baseUrl: 'http://127.0.0.1:1/v1/' } });
  try {
    assert.strictEqual(provider.baseUrl.endsWith('/'), false);
  } finally { await srv.close(); }
}, { area: AREA });

test('سلم الموديلات: نفس الموديل المكرر بيشال', async () => {
  const { srv, provider } = await providerWith({ message: { role: 'assistant', content: 'x' } }, { model: { fallbacks: ['m1', 'm2', 'm2'] } });
  try {
    await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.strictEqual(srv.state.requests[0].body.model, 'm1');
  } finally { await srv.close(); }
}, { area: AREA });
