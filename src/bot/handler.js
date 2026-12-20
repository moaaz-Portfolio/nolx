'use strict';
// منطق الرسالة الداخلة، من غير أي حاجة خاصة بتليجرام.
// كان جوه bot.js وملزوق بـgetUpdates. هنا بقى تليجرام وواتساب الاتنين
// بينادوا نفس الدالة، فالنتيجة: نفس إنشاء المهمة، نفس حلقة الأدوات، نفس
// بوابة الموافقة، ونفس قاعدة "رسالة داخلة = رد واحد خارج".
const control = require('../services/control');
const { looksLikeInstructionDump, looksLikeStatusQuestion, NEUTRAL } = require('../ai/guards');

// كلمات الإيقاف بالكلام العادي. مطابقة الكلمة كاملة بس، عشان "بس" في وسط جملة
// متبقاش إيقاف.
const STOP_WORDS = /^(وقف|وقفي|بس|كفاية|كفايه|بلاش|إلغاء|الغاء|stop|enough|cancel)$/i;
const { isCasual, isMistake } = require('../ai/guards');

const YES_WORDS = /^(موافق|موافقه|موافقة|أيوة|ايوه|yes|ok|تمام|انفذ|نفذ)$/i;
const NO_WORDS = /^(رفض|لأ|لا|no|cancel|الغاء|إلغاء)$/i;
// كلام ختامي: مش موضوع نرجع نفتحه. لو الرسالة الأخيرة من النوع ده، مفيش
// سطر متابعة تلقائي — وإلا بقى عندنا بينج مالوش لازمة.
const CLOSING_WORDS = /^(شكرا|شكراً|تمام|خلاص|ماشي|أوكي|اوكي|اوك|تسلم|ربنا يكرمك|مفيش حاجة|ok|okay|thanks|thank you)[.!،, ]*$/i;

const now = () => new Date().toISOString();

// رسالة صاحبك بترد على أي سؤال مستني؟ أقدم سؤال هو اللي بياخدها، والباقي
// بيرجع في rest عشان يتقال عليه بالاسم — سؤال من غير رد هو سؤال ضاع.
function pickPendingAsk(human, chatId, text) {
  const prefix = `ask:${chatId}:`;
  const keys = human.keysWithPrefix(prefix);
  if (!keys.length) return null;
  const key = keys[0];
  human.resolve(key, text);
  const id = Number(String(key).slice(prefix.length));
  return { key, taskId: Number.isFinite(id) ? id : null, rest: keys.slice(1) };
}

function createHandler({
  config, logger, db, tasks, conversations, facts, cost, registry, recovery,
  approvals, agent, channels, commands, progress, human, loops = null, resume = null, deploy = null,
  jobs = null, jobsRunner = null
}) {
  // المهمة اللي شغالة دلوقتي في كل شات. بتستخدم عشان ردك على سؤال يظهر في
  // رسالة الحالة بدل ما يتبعت رد جديد.
  // أكتر من مهمة ممكن تشتغل في نفس الشات دلوقتي، فالمفتاح هو رقم المهمة مش
  // الشات. الردود بتروح لصاحب الرسالة، والشغل بيكمل لوحده في حاله.
  const activeReporters = new Map();      // taskId -> { chatId, reporter, objective }
  const chatTasks = new Map();            // chatId -> Set(taskId) الشغال دلوقتي
  const lastTaskStarted = new Map();      // chatId -> آخر مهمة بدأت
  async function handleInbound({ chatKey, fromId, text: rawText, isOwner, channel = 'telegram', displayName = null, username = null }) {
    const chatId = String(chatKey);
    const text = String(rawText || '').trim();

    if (!isOwner) {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'unknown', 'access.denied', `${channel} ${fromId} حاول يستخدم البوت`, now()]);
      logger.warn(`رفضت رسالة من ${fromId} على ${channel} (مش المالك)`);
      return { ignored: true };
    }

    // صاحبك كتب = أي سؤال كان مستني رد منه بقى اتجاوب.
    if (loops) { try { loops.closeQuestions(chatId, 'answered'); } catch (_) {} }
    // رد على تشيك-إن النشر: بيقفل، ولو قال مش شغال بتتحول حلقة فوراً.
    if (deploy) { try { deploy.answered(chatId, text); } catch (_) {} }
    // شغل مستني رد في الشات ده: رسالته بترجع الطابور، والمشغّل بيكمّل من
    // نفس الخطوة اللي وقف عندها (نفس مسار المتابعة الموجود).
    // الشغل المستني رد: بس رسالة عادية (مش أمر، ومش سؤال حالة) بتتحسب رد.
    // ولو اتاخدت كرد، الرسالة بتخلص هنا — قبل كده كانت كمان بتعمل مهمة
    // جديدة بنفس النص، فيبقى فيه عمليتين شغالين على نفس الهدف.
    if (jobs && !text.startsWith('/')) {
      try {
        const isQuestion = jobs.looksLikeJobQuestion(text);
        if (!isQuestion) {
          const taken = jobs.onOwnerMessage(chatId, text);
          if (taken) {
            if (jobsRunner) jobsRunner.tick();
            return { handled: 'job_answer', jobs: taken };
          }
        }
      } catch (_) {}
    }
    const user = conversations.ensureUser({ externalId: fromId, username, firstName: displayName, channel });
    const conversation = conversations.openConversation({ chatId, userId: user.id, title: text.slice(0, 60) });
    if (text) conversations.addMessage({ conversationId: conversation.id, chatId, role: 'user', content: text });

    if (!text) {
      await channels.sendMessage(chatId, 'ابعت نص. الصور والملفات مش مدعومة كمدخل لسه.');
      return { handled: 'empty' };
    }

    // الأوامر الأول. زمان كان الرد على سؤال مستني بيتحسب قبلها، فلو المهمة سألتك
    // حاجة وانت كتبت /stop، كان البوت ياخد "/stop" على إنه إجابة على السؤال.
    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].toLowerCase();
      try {
        const out = await commands.handle(cmd, { chatId, db, userId: user.id });
        if (out) {
          conversations.addMessage({ conversationId: conversation.id, chatId, role: 'assistant', content: out });
          await channels.sendMessage(chatId, out);
        } else {
          await channels.sendMessage(chatId, `أمر مش معروف: ${cmd}\n${commands.HELP}`);
        }
      } catch (err) {
        logger.error('command failed', cmd, err.message);
        await channels.sendMessage(chatId, `حصل خطأ في تنفيذ الأمر: ${err.message}`);
      }
      return { handled: 'command', command: cmd };
    }

    // "وقف" بالكلام العادي وقت مهمة شغالة = وقف فورًا، مش مهمة جديدة.
    // من غير ده، الكلمة كانت بتدخل الطابور وتنفذ بعد ما المهمة تخلص.
    if (STOP_WORDS.test(text)) {
      const running = db.all("SELECT id FROM tasks WHERE chat_id = ? AND status = 'running' ORDER BY id", [chatId]);
      if (running.length) {
        for (const row of running) {
          control.cancel(row.id);
          tasks.setStatus(row.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' });
          approvals.audit(row.id, 'task.stopped', 'بالكلام: ' + text.slice(0, 40), 'owner');
        }
        await channels.sendMessage(chatId, `وقفت المهمة #${running[0].id}.` +
          (running.length > 1 ? `\n(كان فيه ${running.length} شغالين — وقفتهم كلهم.)` : ''));
        return { handled: 'stopped', taskId: running[0].id };
      }
    }

    // مفتاح الطوارئ بالكلام العادي كمان، مش بس الأمر
    if (/^(\/unstick|افصل|فصل\s*الشغل|بطّل\s*الشغل|الغي\s*الشغل|الغى\s*الشغل)$/i.test(text)) {
      const out = await commands.handle('/unstick', { chatId, db, userId: user.id });
      if (out) await channels.sendMessage(chatId, out);
      return { handled: 'unstick' };
    }

    // رسالة بالغلط: بتقفل اللي مستني رد، وبتلغي أي شغل لسه ما بدأش، ومبتتحولش
    // لمهمة جديدة. قبل كده كانت بتدخل الطابور وتتعامل كأنها طلب.
    if (isMistake(text)) {
      let cancelled = 0;
      try { for (const k of human.keysWithPrefix(`ask:${chatId}:`)) human.resolve(k, 'متجاهل'); } catch (_) {}
      try {
        const open = tasks.current(chatId);
        if (open && open.status === 'queued') {
          control.cancel(open.id);
          tasks.setStatus(open.id, 'cancelled', { last_error: 'رسالة بالغلط من صاحبها' });
          cancelled++;
        }
      } catch (_) {}
      try { if (loops) loops.closeQuestions(chatId, 'mistake'); } catch (_) {}
      approvals.audit(null, 'chat.mistake', text.slice(0, 120), 'owner');
      await channels.sendMessage(chatId, 'تمام، مشيت عليها. مفيش حاجة مستنية منك دلوقتي.');
      return { handled: 'mistake', cancelled };
    }

    // رد على سؤال مستني. مفيش رسالة تأكيد منفصلة: ردك بيظهر في رسالة الحالة،
    // والرد النهائي للمهمة هو الرسالة الوحيدة اللي بتوصلك.
    // سؤال مستني: المفتاح فيه رقم المهمة، فسؤالين من مهمتين شغالين في نفس
    // الوقت مالهمش نفس المفتاح. الرد بيروح لأقدم سؤال مستني، ولو فيه أسئلة
    // تانية مفتوحة بيتقاله عليها بالاسم — السكوت عليها معناه سؤال ضاع.
    const askPrefix = `ask:${chatId}:`;
    const picked = pickPendingAsk(human, chatId, text);
    if (picked) {
      const pendingAsks = [picked.key].concat(picked.rest);
      const asking = (picked.taskId && tasks.get(picked.taskId)) || tasks.current(chatId);
      const active = asking ? activeReporters.get(asking.id) : null;
      if (active && active.reporter) await active.reporter.status('وصلني ردك، بكمّل…');
      else await channels.sendChatAction(chatId, 'typing');
      if (pendingAsks.length > 1) {
        const rest = pendingAsks.slice(1).map((k) => {
          const id = Number(String(k).slice(askPrefix.length));
          const t = tasks.get(id);
          return `#${id}${t ? ' — ' + String(t.objective).slice(0, 50) : ''}`;
        });
        await channels.sendMessage(chatId, `وصل ردك على المهمة #${asking ? asking.id : '?'}. لسه فيه ${pendingAsks.length - 1} سؤال مفتوح تاني: ${rest.join('، ')} — ابعته في رسالة لوحده.`);
      }
      return { handled: 'answer', taskId: asking ? asking.id : null };
    }

    // موافقة بالنص (لو الأزرار مش متاحة — زي واتساب). الكلمة ممكن تيجي مع رقم
    // الطلب: "موافق 12". خطر 3 مش بيتنفذ بالكلمة لوحدها.
    const approvalWord = /^(موافق|موافقه|موافقة|أيوة|ايوه|yes|ok|تمام|انفذ|نفذ|رفض|لأ|لا|no|cancel|الغاء|إلغاء)\s*#?(\d{1,9})?$/i.exec(text);
    if (approvalWord) {
      const pending = db.get(`SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [chatId]);
      if (pending) {
        const decision = NO_WORDS.test(approvalWord[1]) ? 'no' : 'yes';
        const givenId = approvalWord[2] ? Number(approvalWord[2]) : null;
        const word = decision === 'no' ? 'رفض' : 'موافق';
        if (Number(pending.risk) >= 3 && givenId !== pending.id) {
          await channels.sendMessage(chatId,
            `الطلب ده خطر ${pending.risk} (${pending.tool_name}). عشان أتأكد إنك بتوافق عليه هو بالظبط، اكتب:\n${word} ${pending.id}`);
          return { handled: 'approval_needs_id', approvalId: pending.id };
        }
        if (givenId !== null && givenId !== pending.id) {
          await channels.sendMessage(chatId, `مفيش طلب موافقة مستني بالرقم ${givenId}. آخر طلب مستني ردك: ${pending.id} (${pending.tool_name}).`);
          return { handled: 'approval_unknown_id', approvalId: pending.id };
        }
        // القرار في الجدول كمان، عشان أي عامل شغال في عملية تانية يشوفه
        try { approvals.decide(pending.id, decision, 'owner'); } catch (_) {}
        human.resolve(`approval:${pending.id}`, decision);
        await channels.sendMessage(chatId, decision === 'yes' ? 'اتنفذ.' : 'اترفض.');
        return { handled: 'approval', approvalId: pending.id, decision };
      }
    }

    // الشات مش بيتقفل وهو شغال. سؤال عن الحالة بيتجاوب على طول من حالة الشغل،
    // وأي رسالة تانية بتاخد رد حقيقي على طول — مش "وصلتني" ومش سطر حالة.
    // قبل كده كان كل شات ليه طابور واحد: كل رسالة بتستنى المهمة اللي قبلها،
    // فالرد الوحيد اللي كان بيوصل هو تأكيد استلام. ده اللي اتشال.
    if (chatTasks.has(chatId) && chatTasks.get(chatId).size) {
      const running = tasks.current(chatId);
      if (looksLikeStatusQuestion(text)) {
        await channels.sendMessage(chatId, statusLine(running));
        return { handled: 'status', taskId: running ? running.id : null };
      }
    }

    // مهمة جديدة: بتشتغل على طول، جنب أي شغل شغال في الشات. مفيش طابور واحد
    // بيقفل الشات ورا أطول مهمة.
    const casual = isCasual(text);
    runTask({ chatId, text, userId: user.id, conversationId: conversation.id, casual })
      .catch((err) => logger.error('task failed (async)', err.stack || err.message));
    return { handled: 'task' };
  }

  // سطر واحد من حالة المهمة: بتعمل إيه دلوقتي، وفين وصلت، وبقالها قد إيه.
  // خلصت المهمة: العلم بيتشال، فأول رسالة في المهمة الجديدة ليها تأكيدها
  function statusLine(task) {
    if (!task) return 'مفيش حاجة شغالة دلوقتي.';
    let p = { steps: 0, toolCalls: 0 };
    try { p = tasks.progress(task.id); } catch (_) {}
    const started = Date.parse(task.created_at);
    const mins = Number.isFinite(started) ? Math.max(0, Math.round((Date.now() - started) / 60000)) : null;
    const last = task.last_success ? `\nآخر حاجة خلصتها: ${String(task.last_success).slice(0, 140)}` : '';
    return `شغال دلوقتي على: ${String(task.objective).slice(0, 120)}\n` +
      `${p.steps} خطوة مسجلة، ${p.toolCalls} أداة اتنفذت${mins === null ? '' : `، بقالي ${mins} دقيقة`}${last}`;
  }

  async function runTask({ chatId, text, userId, conversationId, casual = false }) {
    await channels.sendChatAction(chatId, 'typing');
    // رسالة حالة واحدة للمهمة دي. كل خطوة بتعدّلها، والرد النهائي بيروح لوحده
    // في الآخر، فالمخرج النهائي رسالة واحدة. رسالة الحالة بتاعت المهمة نفسها
    // مش بتاعت الشات، عشان مهمتين شغالين في نفس الوقت ميدوسوش على بعض.
    const reporter = progress.begin(chatId);
    // آخر ٢٠ رسالة قبل الحالية، عشان البوت يفتكر اللي قبله
    let history = [];
    try {
      const recent = conversations.messages(chatId, 21);
      history = recent.slice(0, Math.max(0, recent.length - 1))
        .map((m) => ({ role: m.role, content: m.content }))
        .slice(-20);
    } catch (err) { logger.debug('history load failed', err.message); }
    const task = tasks.create({
      chatId, userId, conversationId, objective: text,
      grantLevel: config.permissions.defaultGrant, maxMinutes: config.limits.maxMinutes
    });
    approvals.audit(task.id, 'task.created', text.slice(0, 300), 'owner');
    logger.info(`مهمة #${task.id} بدأت: ${text.slice(0, 80)}`);
    activeReporters.set(task.id, { chatId, reporter, objective: text });
    if (!chatTasks.has(chatId)) chatTasks.set(chatId, new Set());
    chatTasks.get(chatId).add(task.id);
    lastTaskStarted.set(chatId, task.id);

    try {
      const taskStartedAt = now();
      const res = await agent.run({ task, chatId, userText: text, history, reporter, casual });
      // لو الموديل ما كتبش نقطة الكلام بنفسه، بنكتب سطر محايد بيقول الحقيقة:
      // آخر حاجة صاحبك طلبها، منسوبة له. مش تخمين للي كان مهم.
      if (resume && text && !CLOSING_WORDS.test(text.trim())) {
        try {
          const row = resume.get(chatId);
          const modelWrote = row && row.updated_at && row.updated_at >= taskStartedAt;
          if (!modelWrote) {
            resume.save({ chatId, line: `آخر حاجة كنا فيها: ${String(text).slice(0, 200)}`, worth: true, bucket: 'normal' });
          }
        } catch (_) {}
      }
      // مهمة وقفت في النص (وقت/حد أدوات/حد صرف) = حلقة مفتوحة، مش نهاية.
      if (loops && res && (res.status === 'paused' || res.status === 'blocked')) {
        try {
          loops.create({
            chatId, kind: 'unfinished', summary: String(text).slice(0, 200),
            ask: 'تحب نكمل؟ اكتب /resume.', dueInMinutes: 180, taskId: task.id
          });
        } catch (_) {}
      }
      // حاجز أخير قبل الإرسال: لو أي مسار رجّع نص فيه تعليمات البوت،
      // مبيتبعتش ومبيتحفظش. الحاجز الأساسي في الوكيل، وده شبكة تانية.
      const leaked = looksLikeInstructionDump(res.text || '');
      const reply = leaked.leaked
        ? NEUTRAL
        : (res.text && res.text.trim() ? res.text : 'خلصت، ومفيش حاجة أقولها.');
      if (leaked.leaked) logger.warn('handler: رد فيه تعليمات داخلية — اتبدل بسطر محايد (' + leaked.reason + ')');
      if (res.silent) {
        // الإيقاف: أمر /stop (أو كلمة وقف) هو الرد نفسه. مفيش رد تاني.
        await reporter.finish('');
      } else {
        // لو بدأت مهمة تانية بعد المهمة دي، الرد بيقول هو رد على إيه — عشان
        // مايتقريش كأنه إجابة على آخر حاجة كتبها.
        const newer = Number(lastTaskStarted.get(chatId)) > Number(task.id);
        const out = newer ? `(رد على: «${String(text).slice(0, 60)}»)\n${reply}` : reply;
        conversations.addMessage({ conversationId, chatId, role: 'assistant', content: out });
        await reporter.finish(out);
      }
    } catch (err) {
      logger.error('task failed', task.id, err.stack || err.message);
      tasks.recordError({ taskId: task.id, toolName: 'agent', method: 'run', error: err.message, errorClass: 'unknown' });
      tasks.setStatus(task.id, 'failed', { last_error: String(err.message).slice(0, 300) });
      await reporter.finish(`حصل خطأ غير متوقع وأنا بنفذ: ${err.message}\nالمهمة محفوظة، ولو حبيت نكمل اكتب /resume.`);
    } finally {
      activeReporters.delete(task.id);
      const set = chatTasks.get(chatId);
      if (set) {
        set.delete(task.id);
        if (!set.size) chatTasks.delete(chatId);
      }
      control.clear(task.id);
    }
  }

  return { handleInbound, runTask, activeReporters };
}

module.exports = { createHandler, STOP_WORDS, pickPendingAsk };
