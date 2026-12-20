'use strict';
// قياس الاسترجاع بعد kill -9 على الحقيقي: البوت الحقيقي، عامل حقيقي، قاعدة حقيقية.
// سيناريو A: البوت نفسه اتقتل بـ SIGKILL والعامل لسه شغال — العامل بيكمّل،
//            والتشغيل الجديد مبيفتحش عامل تاني على شغل حي.
// سيناريو B: العامل نفسه اتقتل (زي ما الكونتينر كله يقع) — الصف بيتلقط في
//            التكة اللي بعدها، مش بعد ٥ دقايق، وصاحبه بيتبعتله إشعار واحد.
const h = require('./harness');
const fs = require('fs');
const path = require('path');

const SLOW = 3000;

function makePolicy(tag) {
  return async ({ messages }) => {
    const t = h.trace(messages);
    const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''));
    const lastUser = users[users.length - 1] || '';
    if (/بتشتغل على شغل في الخلفية/.test(lastUser)) {
      const n = Number((lastUser.match(/الخطوة\s+(\d+)\s+من/) || [])[1] || 1);
      if (t.length > 0) return h.say('خلصت الخطوة.');
      if (n === 2) await h.sleep(SLOW);
      return h.toolCall('write_file', { filename: `${tag}-step${n}.txt`, content: `خطوة ${n}`, send_to_telegram: false });
    }
    if (/اعمل شغل/.test(lastUser) && t.length === 0) {
      return h.toolCall('start_job', { goal: `شغل ${tag}`, steps: [`اكتب ملف ${tag}-step1.txt`, `اكتب ملف ${tag}-step2.txt`, `اكتب ملف ${tag}-step3.txt`] });
    }
    return h.say('تمام.');
  };
}

const env = { DEFAULT_GRANT: '2', JOBS_TICK_SEC: '2', JOBS_MAX_CONCURRENT: '2', NUDGE_ENABLED: '0', LOG_LEVEL: 'info' };

function jobRow(bot) {
  return bot.rows('SELECT * FROM jobs ORDER BY id DESC LIMIT 1')[0] || null;
}

async function waitFor(fn, ms, every = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return { value: v, ms: Date.now() - t0 };
    await h.sleep(every);
  }
  return { value: null, ms: Date.now() - t0 };
}

function writes(bot) {
  return bot.rows("SELECT args_json FROM tool_calls WHERE tool_name = 'write_file' AND ok = 1").map((r) => {
    try { return JSON.parse(r.args_json || '{}').filename; } catch (_) { return null; }
  }).filter(Boolean);
}

async function scenarioA() {
  const tag = 'aa';
  const bot = await h.startBot({ env });
  bot.script(makePolicy(tag));
  const out = { name: 'A: البوت اتقتل والعامل لسه شغال' };
  bot.tg.pushMessage('اعمل شغل aaa في الخلفية من ٣ خطوات');
  const running = await waitFor(() => { const j = jobRow(bot); return j && j.status === 'running' && j.owner_pid ? j : null; }, 30000);
  out.workerPid = running.value && running.value.owner_pid;
  if (!running.value) { out.error = 'الشغل مجاش running'; await bot.stop(); return out; }
  out.msToRunning = running.ms;
  await h.sleep(1500);
  const beforeKill = jobRow(bot);
  out.beforeKill = { status: beforeKill.status, step: beforeKill.step_index, pid: beforeKill.owner_pid, heartbeat: beforeKill.last_heartbeat };
  const sendsBefore = bot.tg.state.sent.length;
  await bot.kill();                       // SIGKILL للبوت بس
  const restarted = await h.startBot({ dir: bot.dir, tg: bot.tg, model: bot.model, env });
  restarted.script(makePolicy(tag));
  const done = await waitFor(() => { const j = jobRow(restarted); return j && ['done', 'failed', 'cancelled'].includes(j.status) ? j : null; }, 45000);
  out.final = done.value && { status: done.value.status, step: done.value.step_index, error: done.value.last_error, pid: done.value.owner_pid };
  out.msToTerminalAfterRestart = done.ms;
  // رسالة الخلاص ممكن تطلع بعد آخر خطوة بلحظة (العامل بيسجلها والبوت بيبعتها)
  await waitFor(() => restarted.tg.state.sent.slice(sendsBefore).some((m) => String(m.text || '').includes('خلصت')), 15000);
  out.msgs = restarted.tg.state.sent.slice(sendsBefore).map((m) => String(m.text || ''));
  out.outbox = restarted.rows('SELECT id, status, error FROM job_messages');
  out.sameOwnerThroughout = !!(out.beforeKill && out.final && out.beforeKill.pid === out.final.pid);
  out.recoveryMsgs = out.msgs.filter((t) => t.includes('♻️')).length;
  out.completionMsgs = out.msgs.filter((t) => t.includes('خلصت')).length;
  out.writes = writes(restarted);
  await restarted.stop();
  return out;
}

async function scenarioB() {
  const tag = 'bb';
  const bot = await h.startBot({ env });
  bot.script(makePolicy(tag));
  const out = { name: 'B: العامل اتقتل (زي ما الكونتينر يقع)' };
  bot.tg.pushMessage('اعمل شغل bbb في الخلفية من ٣ خطوات');
  const running = await waitFor(() => { const j = jobRow(bot); return j && j.status === 'running' && j.step_index >= 1 && j.owner_pid ? j : null; }, 40000);
  out.msToStep1 = running.ms;
  const row = running.value;
  if (!row) { out.error = 'الشغل مجاش running بخطوة مسجلة'; await bot.stop(); return out; }
  out.ownerPid = row.owner_pid;
  out.stepAtKill = row.step_index;
  out.heartbeatAgeMsAtKill = row.last_heartbeat ? Date.now() - Date.parse(row.last_heartbeat) : null;
  const sendsBefore = bot.tg.state.sent.length;
  try { process.kill(row.owner_pid, 'SIGKILL'); } catch (err) { out.killError = err.code; }
  out.killedAt = Date.now();
  const requeued = await waitFor(() => { const j = jobRow(bot); return j && (j.status === 'queued' || j.status === 'running') && j.owner_pid !== row.owner_pid ? j : null; }, 30000);
  out.msToRequeue = requeued.value ? requeued.ms : null;
  const notice = await waitFor(() => {
    const t = bot.tg.state.sent.slice(sendsBefore).map((m) => String(m.text || ''));
    return t.find((x) => x.includes('♻️')) || null;
  }, 30000);
  out.msToNotice = notice.value ? notice.ms : null;
  out.notice = notice.value ? notice.value.replace(/\n/g, ' | ') : null;
  const done = await waitFor(() => { const j = jobRow(bot); return j && ['done', 'failed', 'cancelled'].includes(j.status) ? j : null; }, 60000);
  out.final = done.value && { status: done.value.status, step: done.value.step_index, error: done.value.last_error, pid: done.value.owner_pid };
  out.msToTerminal = done.ms;
  out.msgs = bot.tg.state.sent.slice(sendsBefore).map((m) => String(m.text || ''));
  out.recoveryMsgs = out.msgs.filter((t) => t.includes('♻️')).length;
  out.writes = writes(bot);
  out.log = bot.logTail(400).split('\n').filter((l) => /شغل #1|jobs:/.test(l)).slice(-14);
  await bot.stop();
  return out;
}

async function main() {
  const a = await scenarioA();
  console.log('\n=== A ===\n' + JSON.stringify(a, null, 2));
  const b = await scenarioB();
  console.log('\n=== B ===\n' + JSON.stringify(b, null, 2));
  fs.writeFileSync('/tmp/orphan-timeline.json', JSON.stringify({ a, b }, null, 2));
  const dupWrites = (list) => {
    const counts = {};
    list.forEach((f) => { counts[f] = (counts[f] || 0) + 1; });
    return Object.entries(counts).filter(([, n]) => n > 1);
  };
  console.log('\n=== VERDICT ===');
  console.log('A: terminal=' + (a.final && a.final.status) + ' step=' + (a.final && a.final.step) + ' recoveryMsgs=' + a.recoveryMsgs + ' completionMsgs=' + a.completionMsgs + ' dupWrites=' + JSON.stringify(dupWrites(a.writes)));
  console.log('B: requeueIn=' + b.msToRequeue + 'ms noticeIn=' + b.msToNotice + 'ms terminal=' + (b.final && b.final.status) + ' step=' + (b.final && b.final.step) + ' recoveryMsgs=' + b.recoveryMsgs + ' dupWrites=' + JSON.stringify(dupWrites(b.writes)) + ' heartbeatAgeAtKill=' + b.heartbeatAgeMsAtKill + 'ms');
}
main().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1); });
