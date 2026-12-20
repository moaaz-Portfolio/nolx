'use strict';
// مرحلة التزامن: كذا شغل في نفس الوقت، وفي النص بنبعت طلبات ونسأل ونوقف
// ونعيد التشغيل. بنسجّل الخط الزمني وهو بيحصل، مش بعد ما يخلص.
const h = require('./harness');
const fs = require('fs');

const steps = (tag) => [
  `هات عنوان example.com للشغل ${tag}`,
  `هات عنوان ويكيبيديا القاهرة للشغل ${tag}`,
  `اكتب ملف ${tag}.txt فيه النتيجتين`
];

function policy({ messages }) {
  const t = h.trace(messages);
  const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''));
  const lastUser = users[users.length - 1] || '';
  if (/بتشتغل على شغل في الخلفية/.test(lastUser)) {
    if (t.length === 0) return h.toolCall('read_url', { url: 'https://example.com' });
    return h.say('خلصت الخطوة.');
  }
  if (/اعمل شغل/.test(lastUser) && t.length === 0) {
    const tag = (lastUser.match(/شغل\s+([a-z0-9]+)/i) || [])[1] || 'x';
    return h.toolCall('start_job', { goal: `شغل ${tag}`, steps: steps(tag) });
  }
  return h.say('تمام، شفت رسالتك.');
}

async function main() {
  const bot = await h.startBot({ env: { DEFAULT_GRANT: '2', JOBS_MAX_CONCURRENT: '3', JOBS_TICK_SEC: '5', NUDGE_ENABLED: '0' } });
  bot.script(policy);
  const timeline = [];
  let sampling = true;
  const t0 = Date.now();
  const sample = () => {
    try {
      const jobs = bot.rows('SELECT id, chat_id, status, step_index, goal FROM jobs ORDER BY id');
      timeline.push({ at: Date.now() - t0, jobs: jobs.map((j) => `${j.id}:${j.status}:${j.step_index}`), sent: bot.tg.state.sent.length });
    } catch (err) {
      timeline.push({ at: Date.now() - t0, error: String(err.message).slice(0, 120) });
    }
  };
  const timer = setInterval(sample, 300);
  const sent = [];
  const say = async (chatId, text, waitMs = 1500) => {
    bot.tg.pushMessage(text, { chatId, fromId: '111' });
    sent.push({ at: Date.now() - t0, chatId, text });
    await h.sleep(waitMs);
  };

  await say('111', 'اعمل شغل aaa في الخلفية من ٣ خطوات');
  await say('111', 'اعمل شغل bbb في الخلفية من ٣ خطوات');
  await say('111', 'اعمل شغل ccc في الخلفية من ٣ خطوات');
  await say('222', 'اعمل شغل ddd في الخلفية من ٣ خطوات');
  await say('111', 'اعمل شغل eee في الخلفية من ٣ خطوات');   // فوق السقف (٣)
  await say('111', 'إيه الأخبار؟ وصلت لفين؟', 2000);        // سؤال حالة أثناء الشغل
  await say('111', 'اعمل شغل fff في الخلفية من ٣ خطوات');   // طلب جديد أثناء الشغل
  await h.sleep(4000);
  // إعادة تشغيل العملية في النص
  await bot.kill();
  const restarted = await h.startBot({ dir: bot.dir, tg: bot.tg, model: bot.model, env: { DEFAULT_GRANT: '2', JOBS_MAX_CONCURRENT: '3', JOBS_TICK_SEC: '5', NUDGE_ENABLED: '0' } });
  restarted.script(policy);
  await h.sleep(15000);
  clearInterval(timer);
  sampling = false;

  const jobs = restarted.rows('SELECT id, chat_id, goal, status, step_index, result, last_error FROM jobs ORDER BY id');
  const msgs = restarted.tg.state.sent.map((m) => String(m.text || ''));
  const outbox = restarted.rows('SELECT job_id, text, sent_at FROM job_messages ORDER BY id').map((r) => `${r.job_id}:${r.text.slice(0, 30)}:${r.sent_at ? 'sent' : 'pending'}`);
  const calls = restarted.rows('SELECT tool_name, ok FROM tool_calls').reduce((acc, r) => { acc[r.tool_name] = (acc[r.tool_name] || 0) + 1; return acc; }, {});
  const files = fs.existsSync(restarted.outputDir) ? fs.readdirSync(restarted.outputDir).filter((f) => /\.txt$/.test(f)) : [];

  console.log('\n=== JOBS ===');
  for (const j of jobs) console.log(`#${j.id} chat=${j.chat_id} ${j.goal} → ${j.status} step=${j.step_index} ${j.last_error || ''}`);
  console.log('\n=== MESSAGES (' + msgs.length + ') ===');
  msgs.forEach((m, i) => console.log(`${i}: ${m.replace(/\n/g, ' | ').slice(0, 120)}`));
  console.log('\n=== OUTBOX ===\n' + outbox.join('\n'));
  console.log('\n=== FILES ===\n' + files.join(', '));
  console.log('\n=== TOOL COUNTS ===\n' + JSON.stringify(calls));
  const dup = msgs.filter((m, i) => msgs.indexOf(m) !== i);
  console.log('\n=== DUPLICATE MESSAGES ===\n' + (dup.length ? dup.map((d) => d.slice(0, 80)).join('\n') : 'none'));
  console.log('\n=== TIMELINE (every 5th) ===');
  timeline.filter((_, i) => i % 5 === 0).forEach((s) => console.log(`${s.at}ms ${s.jobs ? s.jobs.join(' ') : 'ERR ' + s.error}`));
  fs.writeFileSync('/tmp/conc-timeline.json', JSON.stringify({ timeline, sent, jobs, msgs }, null, 2));
  await restarted.stop();
}
main().catch((e) => { console.error('ERR', e); process.exit(1); });
