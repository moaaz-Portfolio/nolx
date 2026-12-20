'use strict';
// مرحلة التزامن: شغل كتير في نفس الوقت، وبنعمل كل حاجة ممكنة وهو شغال.
// بنسجّل كل انتقال حالة وكل رسالة، ونقارن آخر الأمر: مفيش رسالة اتوهت ولا اتكررت.
const h = require('./harness');
const fs = require('fs');

const SLOW = 2200;   // كل خطوة شغل بتاخد وقت، عشان التزامن يبان فعلاً

const stepsFor = (tag) => [
  `هات عنوان example.com للشغل ${tag}`,
  `هات عنوان ويكيبيديا القاهرة للشغل ${tag}`,
  `اكتب ملف ${tag}.txt فيه النتيجتين`
];

function makePolicy() {
  return async ({ messages }) => {
    const t = h.trace(messages);
    const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''));
    const lastUser = users[users.length - 1] || '';
    if (/بتشتغل على شغل في الخلفية/.test(lastUser)) {
      await h.sleep(SLOW);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://example.com' });
      if (t.length === 1) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo' });
      // بعد الكتابة لازم الخطوة تقفل بنص، وإلا السكربت بيفضل يكتب للأبد لحد
      // سقف الأدوات والشغل يوقف على "استخدمت 20 أداة" — ده كان بيخلي كل شغل
      // في الاختبار ده يوصل waiting_on_user بدل done.
      if (t.length >= 3) return h.say('خلصت الخطوة.');
      const tag = (lastUser.match(/شغل\s+([a-z0-9]+)/i) || [])[1] || 'x';
      return h.toolCall('write_file', { filename: `${tag}.txt`, content: `ناتج ${tag}`, send_to_telegram: false });
    }
    if (/اعمل شغل/.test(lastUser) && t.length === 0) {
      const tag = (lastUser.match(/شغل\s+([a-z0-9]+)/i) || [])[1] || 'x';
      return h.toolCall('start_job', { goal: `شغل ${tag}`, steps: stepsFor(tag) });
    }
    return h.say('تمام، شفت رسالتك.');
  };
}

async function main() {
  const env = { DEFAULT_GRANT: '2', JOBS_MAX_CONCURRENT: '3', JOBS_TICK_SEC: '3', NUDGE_ENABLED: '0' };
  const bot = await h.startBot({ env });
  bot.script(makePolicy());

  const t0 = Date.now();
  const transitions = [];
  const last = new Map();
  let running = true;
  const sample = () => {
    try {
      const jobs = bot.rows('SELECT id, chat_id, status, step_index FROM jobs ORDER BY id');
      for (const j of jobs) {
        const key = `${j.status}:${j.step_index}`;
        if (last.get(j.id) !== key) {
          last.set(j.id, key);
          transitions.push({ at: Date.now() - t0, job: j.id, chat: j.chat_id, state: key });
        }
      }
    } catch (_) { /* القاعدة مقفولة لحظة الكتابة */ }
  };
  const timer = setInterval(sample, 200);

  const send = async (chatId, text, wait = 800) => {
    bot.tg.pushMessage(text, { chatId, fromId: '111' });
    await h.sleep(wait);
  };

  await send('111', 'اعمل شغل aaa في الخلفية من ٣ خطوات', 600);
  await send('111', 'اعمل شغل bbb في الخلفية من ٣ خطوات', 600);
  await send('111', 'اعمل شغل ccc في الخلفية من ٣ خطوات', 600);
  await send('222', 'اعمل شغل ddd في الخلفية من ٣ خطوات', 600);
  await send('111', 'اعمل شغل eee في الخلفية من ٣ خطوات', 600);     // الخامس، فوق السقف
  await send('111', 'إيه الأخبار؟ وصلت لفين؟', 1500);               // سؤال حالة وسط الشغل
  await send('111', 'لخّصلي أهم حاجة في الشغل اللي شغال ده', 1500);  // طلب جديد وسط الشغل
  await send('111', 'تصحيح: اسم الملف يبقى aaa-final.txt', 1500);    // تصحيح لشغل شغال
  await h.sleep(2500);

  // إعادة تشغيل العملية في نص الشغل
  const beforeKill = bot.rows('SELECT id, status, step_index FROM jobs ORDER BY id');
  await bot.kill();
  const restarted = await h.startBot({ dir: bot.dir, tg: bot.tg, model: bot.model, env });
  restarted.script(makePolicy());
  await h.sleep(40000);
  clearInterval(timer);
  running = false;

  const jobs = restarted.rows('SELECT id, chat_id, goal, status, step_index, result, last_error FROM jobs ORDER BY id');
  const msgs = restarted.tg.state.sent.map((m) => ({ text: String(m.text || ''), at: Date.now() }));
  const files = fs.existsSync(restarted.outputDir) ? fs.readdirSync(restarted.outputDir).filter((f) => f.endsWith('.txt')) : [];
  const modelCalls = restarted.model.state.served;
  const dbSize = fs.existsSync(restarted.dbFile) ? fs.statSync(restarted.dbFile).size : 0;

  console.log('\n=== JOBS ===');
  for (const j of jobs) console.log(`#${j.id} chat=${j.chat_id} ${j.goal} → ${j.status} step=${j.step_index} ${j.last_error || ''}`);
  console.log('\n=== TRANSITIONS ===');
  transitions.forEach((x) => console.log(`${x.at}ms #${x.job} chat${x.chat} ${x.state}`));
  console.log('\n=== MESSAGES (' + msgs.length + ') ===');
  msgs.forEach((m, i) => console.log(`${i}: ${m.text.replace(/\n/g, ' | ').slice(0, 110)}`));
  const texts = msgs.map((m) => m.text);
  const dupes = texts.filter((t, i) => texts.indexOf(t) !== i && t.length > 10);
  console.log('\n=== DUPLICATES ===\n' + (dupes.length ? [...new Set(dupes)].map((d) => d.slice(0, 90)).join('\n') : 'none'));
  console.log('\n=== FILES ===\n' + (files.join(', ') || 'none'));
  console.log('\n=== METRICS ===');
  console.log('model calls:', modelCalls, '| db bytes:', dbSize, '| jobs done:', jobs.filter((j) => j.status === 'done').length, '/', jobs.length);
  console.log('before kill:', JSON.stringify(beforeKill));
  fs.writeFileSync('/tmp/conc-timeline.json', JSON.stringify({ transitions, jobs, msgs, files, modelCalls, dbSize, beforeKill }, null, 2));
  await restarted.stop();
}
main().catch((e) => { console.error('ERR', e); process.exit(1); });
