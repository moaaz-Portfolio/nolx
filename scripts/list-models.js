'use strict';
// بيجيب أسماء الموديلات المتاحة من المزود اللي في .env، بدل التخمين.
const config = require('../src/config').load();
const { createProvider } = require('../src/ai/provider');

(async () => {
  console.log(`المزود: ${config.model.baseUrl}`);
  if (!config.model.apiKey) {
    console.log('مفيش MODEL_API_KEY في .env');
    process.exit(1);
  }
  try {
    const provider = createProvider(config, { info() {}, warn() {}, error() {}, debug() {} });
    const models = await provider.listModels();
    if (!models.length) {
      console.log('المزود رجّع قائمة فاضية.');
      process.exit(0);
    }
    console.log('الموديلات المتاحة:');
    for (const m of models) console.log(`- ${m}`);
    console.log(`\nحط اللي تحبه في MODEL_NAME. الحالي: ${config.model.name}`);
  } catch (err) {
    console.error('فشل جلب الموديلات:', err.message);
    process.exit(1);
  }
})();
