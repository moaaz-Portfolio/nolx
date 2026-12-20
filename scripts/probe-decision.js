'use strict';
// قرار الرد من الموديل الحقيقي، من غير بوت ولا تليجرام.
//
// الغرض: نعرف هل القرار جاي من الموديل فعلًا ولا من الأرضية. الفرق مش نظري —
// helium بيفكر وتوكنات التفكير بتتحسب من max_tokens، فلو الميزانية ضيقة الرد
// بيرجع فاضي والقرار بيقع على الأرضية لكل رسالة، وده بيبان «شغال» وهو مش شغال.
const { createProvider } = require('../src/ai/provider');
const { decideReply } = require('../src/bot/reply-mode');
const { load } = require('../src/config');

const SAMPLES = [
  { text: 'اسمك اي', state: {} },
  { text: 'حدد موديل واحد', state: {} },
  { text: 'اوكي استمر', state: { paused: { id: 1, objective: 'تقرير' } } },
  { text: 'مش فاهم', state: {} },
  { text: 'شغال على ايه', state: { running: { id: 2, objective: 'بحث' } } }
];

async function main() {
  const config = load();
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const provider = createProvider(config, logger);
  const timeoutMs = Number(process.env.DECISION_TIMEOUT_MS || 3500);
  console.log(`مهلة القرار: ${timeoutMs}ms`);
  let fromModel = 0;
  const sources = [];
  for (const s of SAMPLES) {
    const d = await decideReply({ text: s.text, state: s.state, provider, logger, timeoutMs });
    if (String(d.source).startsWith('model')) fromModel++;
    sources.push(d.source);
    console.log(JSON.stringify({ text: s.text, intent: d.intent, answer: d.answer, source: d.source, why: d.why || null, ms: d.ms }));
  }
  console.log(`من الموديل: ${fromModel}/${SAMPLES.length}`);
  console.log('المصادر: ' + sources.join(', '));
  console.log(`الموديل: ${config.model.name} | reasoning_effort: ${config.model.reasoningEffort || '(مش مبعوت)'}`);
  process.exit(fromModel === 0 ? 2 : 0);
}

main().catch((err) => { console.error('الفحص وقع:', (err && err.stack) || err); process.exit(1); });
