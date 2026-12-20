'use strict';
// نفس القياس بس على مهمة في العملية الأساسية (مش job) في الجلسة الحقيقية: رسالة عن دوس على مربع التحقق،
// وبعدها رسايل وهو بيحاول يكلم البوت والشغل شغال.
// القياس هنا سلوكي: كل رسالة بيتبعتلها إيه بالظبط، وبعد قد إيه.
const h = require('./harness');

const CHECKBOX = 'دوس علي المربع بتاع التحقق من انك انسان';

function makePolicy() {
  return async ({ messages }) => {
    const t = h.trace(messages);
    const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''));
    const lastUser = users[users.length - 1] || '';
    if (/بتشتغل على شغل في الخلفية/.test(lastUser)) {
      if (t.length > 0) return h.say('خلصت الخطوة.');
      await h.sleep(4000);                       // خطوة بطيئة زي الشغل الحقيقي
      return h.toolCall('read_url', { url: 'https://example.com' });
    }
    if (/طويل/.test(lastUser)) {
      // مهمة في العملية الأساسية: ٦ نداءات بأربع ثواني = ~٢٥ ثانية
      await h.sleep(4000);
      if (t.length < 6) return h.toolCall('read_url', { url: 'https://example.com' });
      return h.say('خلصت البحث.');
    }
    if (/طويل/.test(lastUser)) {
      await h.sleep(4000);
      if (t.length < 5) return h.toolCall('read_url', { url: 'https://example.com' });
      return h.say('خلصت البحث.');
    }
    if (t.length === 0 && /المربع/.test(lastUser)) {
      // ده اللي الموديل الحقيقي عمله: حوّل الجملة لشغل من خطوتين
      return h.toolCall('start_job', { goal: lastUser.slice(0, 90), steps: ['افتح الصفحة اللي فيها المربع', 'دوس على مربع التحقق من إنك إنسان'] });
    }
    if (t.length === 0) return h.say('رد مباشر على: ' + lastUser.slice(0, 70));
    return h.say('تمام.');
  };
}

(async () => {
  const env = { DEFAULT_GRANT: '2', JOBS_TICK_SEC: '1', JOBS_MAX_CONCURRENT: '2', NUDGE_ENABLED: '0', LOG_LEVEL: 'info' };
  const bot = await h.startBot({ env });
  bot.script(makePolicy());
  const t0 = Date.now();
  const sent = [];
  const record = () => {
    for (const m of bot.tg.state.sent) {
      if (!sent.find((x) => x.raw === m)) sent.push({ raw: m, at: Date.now() - t0, text: String(m.text || '') });
    }
  };
  const timer = setInterval(record, 100);

  bot.tg.pushMessage('اعمل بحث طويل');
  // نستنى الشغل يبدأ فعلاً
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const t = bot.rows("SELECT id,status FROM tasks ORDER BY id DESC LIMIT 1")[0];
    if (t && t.status === 'running') break;
    await h.sleep(100);
  }
  const jobRow = bot.rows('SELECT id,status,objective FROM tasks ORDER BY id DESC LIMIT 1')[0];
  await h.sleep(1200);
  const probes = ['انت فين؟', 'طب افتحلي جوجل', 'طيب كمل'];
  for (const p of probes) {
    bot.tg.pushMessage(p);
    await h.sleep(6000);
  }
  await h.sleep(15000);
  clearInterval(timer);
  record();
  const rows = bot.rows('SELECT id,status,step_index,goal FROM jobs ORDER BY id');
  const tasks = bot.rows('SELECT id,status,objective FROM tasks ORDER BY id');
  console.log('\n=== JOB ===');
  console.log(JSON.stringify(jobRow));
  console.log('\n=== JOBS ===');
  rows.forEach((r) => console.log(`#${r.id} ${r.status} step=${r.step_index} ${String(r.goal).slice(0, 60)}`));
  console.log('\n=== TASKS ===');
  tasks.forEach((r) => console.log(`#${r.id} ${r.status} ${String(r.objective).slice(0, 60)}`));
  console.log('\n=== SENT (' + sent.length + ') ===');
  sent.forEach((m) => console.log(`${(m.at / 1000).toFixed(1)}s | ${m.text.replace(/\n/g, ' | ').slice(0, 150)}`));
  await bot.stop();
})().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1); });
