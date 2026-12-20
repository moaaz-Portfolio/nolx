'use strict';
// مشغّل المهام الصعبة: كل مهمة على بوت جديد (قاعدة بيانات جديدة)، والنتيجة
// بتتطبع مع الدليل، وبتتكتب في JSON.
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const lib = require('./lib');

const SUITES = ['t01_05', 't06_10', 't11_15', 't16_20', 'sweep', 'stress', 'round2a', 'round2b'];
let tasks = [];
for (const s of SUITES) {
  try { tasks = tasks.concat(require('./' + s)); } catch (err) { console.log(`(سويت ${s} مش موجودة: ${err.message})`); }
}

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const picked = only.length ? tasks.filter((t) => only.includes(t.id)) : tasks;

(async () => {
  const out = [];
  for (const task of picked) {
    const started = Date.now();
    let bot = null;
    let rec = { id: task.id, title: task.title, request: task.request };
    try {
      bot = await h.startBot({ env: task.env || {} });
      if (task.setup) await task.setup(bot);
      let reply = null;
      let extra = null;
      if (task.driver) {
        extra = await task.driver(bot, task);
        reply = extra && extra.text;
      } else {
        bot.script(task.policy);
        const req = task.requestFor ? task.requestFor(bot) : task.request;
        rec.request = req;
        // رسالة الصورة/الملف مش هي الرد النهائي: بنستنى أول رد نصي.
        const notMedia = (m) => !/^\[(sendPhoto|sendDocument)\]$/.test(String(m.text || '').trim());
        const r = await bot.ask(req, { timeoutMs: task.timeoutMs || 90000, match: notMedia });
        reply = r.text;
        rec.sends = r.all.map((m) => String(m.text || '').slice(0, 200));
      }
      const verdict = await task.check(reply, bot, extra);
      rec = { ...rec, pass: verdict.pass, why: verdict.why, evidence: verdict.evidence, reply: String(reply || '').slice(0, 1200) };
      if (extra && extra.approvalText) rec.approvalText = extra.approvalText.slice(0, 500);
      rec.state = {
        tasks: bot.rows('SELECT id, status, objective, last_error FROM tasks'),
        calls: bot.rows('SELECT tool_name, ok, error, error_class FROM tool_calls ORDER BY id'),
        errors: bot.rows('SELECT tool_name, error_class, error FROM error_logs ORDER BY id'),
        approvals: bot.rows('SELECT tool_name, risk, status FROM approvals')
      };
    } catch (err) {
      rec = { ...rec, pass: false, why: 'المهمة نفسها وقعت: ' + err.message.slice(0, 300), evidence: { stack: String(err.stack || '').slice(0, 800) } };
    } finally {
      if (bot) {
        try { rec.logTail = bot.logTail(60); } catch (_) {}
        await bot.stop();
      }
    }
    rec.ms = Date.now() - started;
    out.push(rec);
    console.log(`\n${rec.pass ? 'PASS' : 'FAIL'}  ${rec.id}  ${rec.title}  (${rec.ms}ms)`);
    console.log(`   ${rec.why}`);
    console.log(`   الرد: ${String(rec.reply || '').replace(/\n/g, ' | ').slice(0, 300)}`);
    if (rec.state) console.log(`   أدوات: ${rec.state.calls.map((c) => c.tool_name + (c.ok ? '' : '✗')).join(' → ')}`);
    if (rec.state && rec.state.errors.length) console.log(`   أخطاء: ${rec.state.errors.map((e) => e.tool_name + ':' + e.error_class).join(', ')}`);
  }
  const file = path.join('/tmp', 'hard-results.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  const pass = out.filter((r) => r.pass).length;
  console.log(`\n=== ${pass}/${out.length} نجح ===  (${file})`);
  process.exit(0);
})();
