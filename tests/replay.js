'use strict';
// إعادة تشغيل رسايل صاحب البوت الحقيقية على البوت الحقيقي.
//
// القناة وهمية (بنسجل كل حاجة بتتبعت)، والموديل وهمي (ردود ثابتة)، لكن كل
// الطبقات اللي بتاخد القرار هي الحقيقية: الحواجز، الأوامر، الطابور، بوابة
// الموافقة، رسالة الحالة، والرد النهائي.
//
//   node tests/replay.js                       # كل الرسايل في الـfixture
//   node tests/replay.js --from 0 --to 60      # شريحة
//   node tests/replay.js --out /tmp/replay.json
//
// النتيجة: سطر لكل رسالة (القرار، الردود، الوقت)، وفي الآخر ملخص.
// ملف JSON فيه نفس الحاجة لو حبيت تحلله.
//
// **الريبلاي مش مقياس.** قرار الرد (reply-mode) معناه من الموديل، والريبلاي
// بيشغّل موديل وهمي، فقراره سطر ثابت ({"mode":"text"}). يعني كل رسالة بتاخد
// «كلام» وبتتحسب كأنها اتعاملت صح، والرقم اللي بيطلع من كده بيقيس السطر
// الثابت مش الراوتر. اللي بيتقاس هنا حاجة واحدة: إن الرسالة بتوصل للهاندلر
// من غير ما ترمي، وإيه اللي بيتبعت. أي رقم للراوتر لازم يجي من
// tests/bench/run.js بتسجيل حقيقي.
//
// المحرك نفسه في tests/bench/harness.js — نفس اللي بيشغّل المقياس، عشان
// مايبقاش عندنا محركين بيقيسوا حاجتين مختلفتين.
const fs = require('fs');
const path = require('path');
const { boot } = require('./bench/harness');

// ردود الموديل الوهمي. ثابتة بالقصد: إحنا بنحكم على قرار البوت وكلامه هو،
// مش على صياغة موديل مش موجود.
const STUB = {
  casual: 'تمام، معاك.',
  task: 'استلمت طلبك وهبدأ فيه.'
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = val;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixturePath = args.fixture || path.join(__dirname, 'fixtures', 'replay', 'messages.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const from = args.from === undefined ? 0 : Number(args.from);
  const to = args.to === undefined ? fixture.length : Number(args.to);
  const slice = fixture.slice(from, to);
  const gapMs = Number(args.gap === undefined ? 150 : args.gap);
  const casualMs = Number(args['casual-ms'] === undefined ? 400 : args['casual-ms']);
  const taskMs = Number(args['task-ms'] === undefined ? 1200 : args['task-ms']);
  const quietMs = Number(args.quiet === undefined ? 120 : args.quiet);

  // موديل وهمي متوافق مع OpenAI: بيرد بسطر ثابت، وبياخد وقت حقيقي عشان
  // الشات يتصرف زي ما بيتصرف مع موديل بطيء.
  const modelScript = [async ({ messages }) => {
    const casual = (messages || []).some((m) => m.role === 'system' && String(m.content).includes('كلام عادي مش مهمة'));
    await new Promise((r) => setTimeout(r, casual ? casualMs : taskMs));
    return { role: 'assistant', content: casual ? STUB.casual : STUB.task };
  }];

  const h = await boot({ modelScript, env: args.db ? { DB_PATH: args.db } : {} });
  const { handler, db, model } = h;
  const modelState = model.state;

  const records = [];
  for (let i = 0; i < slice.length; i++) {
    const msg = slice[i];
    if (i > 0) await new Promise((r) => setTimeout(r, gapMs));
    const modelBefore = modelState.requests.length;
    const logBefore = h.sentLog.length;
    const t0 = Date.now();
    let res = {};
    try {
      res = await handler.handleInbound({
        chatKey: h.chat,
        fromId: h.chat,
        text: msg.text,
        isOwner: true,
        channel: 'telegram',
        displayName: 'owner',
        username: 'owner'
      });
    } catch (err) {
      res = { handled: 'threw', error: String(err && err.message) };
    }
    await h.idle({ quietMs, maxMs: 25000 });

    const out = h.sentLog.slice(logBefore);
    const modelCalls = modelState.requests.length - modelBefore;
    const casualToModel = modelState.requests.slice(modelBefore).some((r) => (r.messages || []).some(
      (m) => m.role === 'system' && String(m.content).includes('كلام عادي مش مهمة')
    ));
    const lastTask = db.get('SELECT id, objective, status FROM tasks WHERE chat_id = ? ORDER BY id DESC LIMIT 1', [h.chat]);
    const taskNow = lastTask && out.length && (res.handled === 'task' || res.handled === 'job_answer') ? lastTask : null;

    const replies = out.map((o) => {
      const text = String(o.text || '');
      let kind = 'bot';
      if (o.kind !== 'send') kind = o.kind;
      else if (text.startsWith('⏳')) kind = 'status';
      else if (text === STUB.casual || text === STUB.task) kind = 'model';
      return { kind, text, ms: o.at - t0 };
    });

    // آخر رسايل من الشات اللي اتدييت للموديل في الطلب الأخير
    const lastReq = modelState.requests[modelState.requests.length - 1];
    const history = lastReq ? (lastReq.messages || []).filter((m) => m.role !== 'system').length : 0;

    const rec = {
      i: from + i,
      day: msg.day,
      time: msg.time,
      text: msg.text,
      redacted: msg.redacted || [],
      handled: res.handled || 'none',
      history,
      extra: { cancelled: res.cancelled, command: res.command, taskId: res.taskId, decision: res.decision, approvalId: res.approvalId },
      modelCalls,
      casualToModel,
      task: taskNow ? { id: taskNow.id, objective: taskNow.objective, status: taskNow.status } : null,
      replies,
      ms: out.length ? out[out.length - 1].at - t0 : null
    };
    records.push(rec);

    // سطر واحد للقراية
    const verdict = rec.task ? `${rec.casualToModel ? 'casual' : 'task'}#${rec.task.id}` : rec.handled;
    const first = replies.find((r) => r.kind !== 'status');
    const head = `#${String(rec.i).padStart(3, '0')} ${msg.day} ${msg.time} [${verdict}] ${rec.ms === null ? '-' : (rec.ms / 1000).toFixed(1) + 's'}`;
    console.log(`${head} | ${String(msg.text).replace(/\n/g, ' ⏎ ').slice(0, 160)}`);
    for (const r of replies) {
      console.log(`      ${r.kind} ${(r.ms / 1000).toFixed(1)}s: ${String(r.text).replace(/\n/g, ' ⏎ ').slice(0, 220)}`);
    }
    if (!replies.length) console.log('      (مفيش أي حاجة اتبعتت)');
    void first;
  }

  // الملخص
  const byHandled = {};
  for (const r of records) byHandled[r.handled] = (byHandled[r.handled] || 0) + 1;
  const withTask = records.filter((r) => r.task).length;
  const silent = records.filter((r) => !r.replies.length).length;
  const times = records.filter((r) => r.ms !== null).map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p) => (times.length ? times[Math.min(times.length - 1, Math.floor(times.length * p))] : 0);
  const errors = h.logs.filter((l) => l[0] === 'error').length;
  const warnings = h.logs.filter((l) => l[0] === 'warn').length;

  const fakeDecisions = modelState.fakeDecisions || 0;
  const allDecisions = (modelState.decisions || []).length;
  const realDecisions = Math.max(0, allDecisions - fakeDecisions);

  console.log('\n=== ملخص ===');
  console.log('تشخيص، مش نتيجة: قرار الرد في الريبلاي وهمي (سطر ثابت)، فالرقم اللي تحت مش بيقيس الراوتر.');
  console.log(`قرارات الرد: ${realDecisions} مسجّل من موديل حقيقي، ${fakeDecisions} وهمي.`);
  console.log(`رسايل: ${records.length} — منها ${withTask} عملت مهمة، ${silent} مردّتش بحاجة.`);
  console.log(`القرارات: ${JSON.stringify(byHandled)}`);
  console.log(`الوقت لحد آخر رد: متوسط ${Math.round(times.reduce((a, b) => a + b, 0) / (times.length || 1))}ms، وسيط ${pct(0.5)}ms، ٩٠٪ ${pct(0.9)}ms، أطول ${pct(1)}ms`);
  console.log(`لوج: ${errors} error، ${warnings} warn`);

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify({ records, summary: { byHandled, withTask, silent } }, null, 1));
    console.log(`اتكتب: ${args.out}`);
  }
  await h.close();
}

main().catch((err) => { console.error('الريبلاي وقع:', err && (err.stack || err)); process.exit(1); });
