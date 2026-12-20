'use strict';
// فحص الموديل من جوه عميل البوت نفسه، مش بـcurl.
//
// الفرق مهم: HTTP 200 على /chat/completions بيقول إن الموديل موجود. مش بيقول
// إن البوت يقدر يكلمه. البوت بيبعت reasoning_effort مع كل طلب، ولو الموديل
// رفض الحقل ده كل طلب هيفشل ويرجع للموديل الاحتياطي — وساعتها إحنا فاكرين إننا
// على helium وهو مش على helium. السكربت ده بيسأل بنفس البادي اللي البوت بيبعته
// وبيطبع: الحالة، نص الرد، وهل الحقل اترفض ولا اتقبل.
//
// الاستخدام: MODEL_API_KEY=... MODEL_NAME=gemini-helium node scripts/probe-model.js
const { createProvider } = require('../src/ai/provider');
const { load } = require('../src/config');

async function main() {
  const config = load();
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const provider = createProvider(config, logger);
  const model = config.model.name;
  const effort = config.model.reasoningEffort || '(مش مبعوت)';
  console.log(`الموديل: ${model}`);
  console.log(`reasoning_effort: ${effort}`);
  console.log(`base: ${config.model.baseUrl}`);
  try {
    const res = await provider.chat({
      messages: [{ role: 'user', content: 'قول كلمة واحدة بس: تمام' }],
      tools: [],
      maxTokens: 32
    });
    const text = res && res.message ? String(res.message.content || '') : '';
    console.log('النتيجة: نجح');
    console.log('نص الرد: ' + JSON.stringify(text.slice(0, 200)));
    console.log('الموديل اللي رد فعلاً: ' + (res && res.model ? res.model : '(مش مذكور في الرد)'));
    console.log('usage: ' + JSON.stringify((res && res.usage) || null));
    console.log('reasoning_effort: اتقبل');
    process.exit(0);
  } catch (err) {
    const msg = String((err && err.message) || err);
    console.log('النتيجة: فشل');
    console.log('الخطأ: ' + msg.slice(0, 400));
    const code = err && (err.status || err.code);
    if (code) console.log('كود: ' + code);
    // رفض الحقل نفسه بييجي عادة 400 مع اسم الحقل في الرسالة
    if (/reasoning_effort|unknown field|invalid argument|unsupported/i.test(msg)) {
      console.log('reasoning_effort: اترفض — لازم يتشال لموديل helium على main');
    } else {
      console.log('reasoning_effort: مش واضح من الرسالة');
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('الفحص نفسه وقع:', (err && err.stack) || err);
  process.exit(1);
});
