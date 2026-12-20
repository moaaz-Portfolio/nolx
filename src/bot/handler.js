'use strict';
// منطق الرسالة الداخلة، من غير أي حاجة خاصة بتليجرام.
// كان جوه bot.js وملزوق بـgetUpdates. هنا بقى تليجرام وواتساب الاتنين
// بينادوا نفس الدالة، فالنتيجة: نفس إنشاء المهمة، نفس حلقة الأدوات، نفس
// بوابة الموافقة، ونفس قاعدة "رسالة داخلة = رد واحد خارج".
const control = require('../services/control');
const copy = require('./copy');
const { looksLikeInstructionDump, looksLikeStatusQuestion, NEUTRAL } = require('../ai/guards');
const secrets = require('../security/secrets');

// كلمات الإيقاف بالكلام العادي. مطابقة الكلمة كاملة بس، عشان "بس" في وسط جملة
// متبقاش إيقاف.
const STOP_WORDS = /^(وقف|وقفي|بس|كفاية|كفايه|بلاش|إلغاء|الغاء|stop|enough|cancel)$/i;
// إلغاء بالطريقة اللي بيتكلم بيها: "لأ خلاص مش عايز"، "سيبه"، "مش محتاج".
// بس لو الرسالة قصيرة — عشان مفيش طلب حقيقي بيتلغي بالغلط.
const CANCEL_PHRASE = /(لأ\s*خلاص|لا\s*خلاص|مش\s*عايز(ه)?(\s*خلاص)?|سيبه|سيبها|بطّل|بطل|قفلها|مش\s*محتاج(ه)?|الغيه|الغيها)/i;
// "كمّل" بعد توقف = استكمال، مش كلام عادي.
const CONTINUE_WORD = /^(كمّل|كمل|كمّل\s*كده|كمل\s*كده|continue|resume)$/i;
const { isCasual, isMistake } = require('../ai/guards');
const { decideReply, RESUMABLE_STATUSES } = require('./reply-mode');

// كلمات الموافقة ضيقة بالقصد: "تمام" و"ok" كلام حشو، ومينفعش يبقوا موافقة
// على فلوس أو إرسال باسمه أو حذف. الموافقة كلمة واحدة صريحة + رقم الطلب.
const YES_WORDS = /^(موافق|موافقة|موافقه)$/i;
const NO_WORDS = /^(رفض)$/i;
// كلام ختامي: مش موضوع نرجع نفتحه. لو الرسالة الأخيرة من النوع ده، مفيش
// سطر متابعة تلقائي — وإلا بقى عندنا بينج مالوش لازمة.
const CLOSING_WORDS = /^(شكرا|شكراً|تمام|خلاص|ماشي|أوكي|اوكي|اوك|تسلم|ربنا يكرمك|مفيش حاجة|ok|okay|thanks|thank you)[.!،, ]*$/i;

const now = () => new Date().toISOString();


// ---------------------------------------------------------------- الفرامل
// المكان الوحيد اللي فيه قايمة كلمات مقصودة للسلامة، ومستثنى من قاعدة
// "مفيش قوايم بتقرر معنى" — لأن الإيقاف مش قراءة لنيته، ده فرامل.
// الإيقاف رجعي (الشغل بيقف ورسالة واحدة بتكمّله)، والاستمرار مش رجعي (دفع أو
// إرسال أو حذف اتنفذ مبيترجعش). لما التكلفتين مش متساويين، أرخص فعل آمن بيكسب.
// شرطين: (١) الرسالة كلها إيقاف مش كلمة جوه طلب — "وقف" توقف، و"توقف عن البحث
// عن الأسعار الغلط" طلب؛ (٢) الإيقاف الغلط ميكلفوش حاجة.
// متوسّعش القايمة دي ومتشيلهاش وهي بتنضف: دي فرامل، مش فهم.
const BRAKE_WORDS = new Set(['وقف', 'وقفي', 'بس', 'كفايه', 'كفاية', 'بلاش', 'الغاء', 'إلغاء',
  'stop', 'enough', 'cancel', 'سيبه', 'سيبها', 'بطّل', 'بطل', 'خلاص', 'قفلها', 'الغيه', 'الغيها']);

function isEmergencyStop(text) {
  const words = String(text || '')
    .replace(/[!؟?.,،…]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (!words.length) return false;
  return words.some((w) => BRAKE_WORDS.has(w)) && words.every((w) => BRAKE_WORDS.has(w) || w === 'يا' || w === 'بقي' || w === 'بقى');
}

function createHandler({
  config, logger, db, tasks, conversations, facts, cost, registry, recovery,
  approvals, agent, channels, commands, progress, human, loops = null, resume = null, deploy = null,
  jobs = null, jobsRunner = null, provider = null
}) {
  // المهمة اللي شغالة دلوقتي في كل شات. بتستخدم عشان ردك على سؤال يظهر في
  // رسالة الحالة بدل ما يتبعت رد جديد.
  const activeReporters = new Map();
  let taskQueue = Promise.resolve();
  // أي مهمة اتبعت لها "وصلتني" مرة واحدة بس — التكرار الحرفي أسوأ من السكوت
  const queuedAcks = new Map();
  // آخر رد اتبعت في مسار "الشغل شغال": نفس الجملة مرتين ورا بعض ممنوعة
  const lastBusyReply = new Map();
  // كام مرة ردينا على كلام عادي وهو شغال، عشان الصيغة تتغير مش تتكرر
  const busyGreets = new Map();
  // نفس الجملة مرتين ورا بعض ممنوعة: التانية بتقول الحقيقة في سطر واحد.
  function busyReply(chatId, text) {
    const key = String(chatId);
    const prev = lastBusyReply.get(key);
    const out = text === prev ? copy.chat.noNews : text;
    lastBusyReply.set(key, out);
    return out;
  }

  // إيه اللي بيحصل دلوقتي فعلاً: شغال، واقف مستني موافقة، واقف مش شغال، أو مفيش حاجة.
  function busyState(chatId, task) {
    const pending = db.get(
      `SELECT id FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [String(chatId)]
    );
    if (pending) return 'approval';
    if (task && task.status === 'running') return 'running';
    if (task) return 'paused';
    return 'idle';
  }

  // آخر رياكت اتعمل على نفس النوع في الشات ده — عشان نفس التأكيد مرتين ورا
  // بعض ميتحولش لضجيج.
  const reactionKey = (chatId) => `react:${chatId}`;
  function lastReaction(chatId) {
    try {
      const raw = conversations.getSession(reactionKey(chatId));
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function rememberReaction(chatId, kind, messageId) {
    try {
      conversations.setSession(reactionKey(chatId), JSON.stringify({ kind, at: Date.now(), messageId }));
    } catch (_) {}
  }
  // الرياكت على الرسالة اللي هو بعتها. مفيش رقم رسالة = مفيش رياكت، مش كراش.
  async function sendReaction(chatId, messageId, emoji) {
    if (!messageId) throw new Error('مفيش رقم الرسالة اللي أرد عليها');
    if (typeof channels.setReaction !== 'function') throw new Error('القناة مفيهاش رياكت');
    return channels.setReaction(chatId, messageId, emoji);
  }

  // وصف الفعل اللي مستني موافقة، بكلام عادي بدل اسم الأداة
  function actionOf(toolName, argsJson) {
    let args = {};
    try { args = JSON.parse(argsJson || '{}'); } catch (_) {}
    const tool = registry && typeof registry.get === 'function' ? registry.get(toolName) : null;
    return copy.approvals.actionFor({ name: toolName, args, description: tool && tool.description });
  }

  async function handleInbound({ chatKey, fromId, text: rawText, isOwner, channel = 'telegram', displayName = null, username = null, messageId = null }) {
    const chatId = String(chatKey);
    // حاجز الأسرار: توكن أو مفتاح أو كلمة سر في الرسالة بيتشال قبل أي حاجة —
    // قبل التخزين، وقبل ما تتبعت للموديل في أي دور جاي، وقبل ما تبقى مهمة أو
    // إجابة على سؤال. اللي بيفضل في النص هو نوع الحاجة، مش قيمتها.
    const scan = secrets.redact(String(rawText || ''));
    const text = scan.text.trim();

    if (!isOwner) {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'unknown', 'access.denied', `${channel} ${fromId} حاول يستخدم البوت`, now()]);
      logger.warn(`رفضت رسالة من ${fromId} على ${channel} (مش المالك)`);
      return { ignored: true };
    }

    // رسالة فيها سر: بنقوله مرة واحدة في الشات ده إن الحاجة اتشالت، عشان
    // مايفتكرش إنها اتسجلت. القيمة نفسها مش بتتقال في أي رد.
    if (scan.changed) {
      try {
        db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
          [null, 'owner', 'secret.redacted', `أنواع: ${scan.kinds.join('، ')} — القيمة مش مسجلة`, now()]);
      } catch (_) {}
      // كل مرة بيكتب سر بنقوله — مش مرة واحدة في عمر القاعدة. السكوت عن التانية
      // كان معناه إنه بيسرب تاني من غير ما يعرف.
      try { await channels.sendMessage(chatId, copy.chat.secretRemoved(scan.kinds)); } catch (_) {}
    }

    // سؤال كان مستني رد بيتقفل لما الرسالة تبقى هي الرد — مش لما أي رسالة تدخل.
    // قبل كده كان بيتقفل مع أي كلمة، فسؤال حالة كان بيقفل سؤال الشغل، والشغل
    // الواقف كان بيرجع الطابور ويكمل لوحده من غير رد.
    // رد على تشيك-إن النشر: بيقفل، ولو قال مش شغال بتتحول حلقة فوراً.
    if (deploy) { try { deploy.answered(chatId, text); } catch (_) {} }
    // شغل مستني رد في الشات ده: رسالته بترجع الطابور، والمشغّل بيكمّل من
    // نفس الخطوة اللي وقف عندها (نفس مسار المتابعة الموجود).
    // رد على سؤال «أعيد الفعل ولا نعتبره خلص؟» — من غير كده مفيش مخرج من الحلقة
    if (/^(أعيده|عيده|اعيده|أعمله تاني|اعمله تاني|اعمله تانى|خلص|اتعمل|اعتبره خلص|متعملهوش|متعملهاش)$/i.test(text)) {
      // القرار بيدور على صف النيّة المفتوح في الشات كله، مش على المهمة الحالية
      // بس: لو المهمة خلصت أو اتقفلت، الكلمة كانت بتقع للتعامل العادي ومفيش
      // قرار بيتسجل — والحلقة تفضل مفتوحة.
      let row = null;
      try {
        row = db.get(
          `SELECT tc.id AS id, tc.task_id AS task_id FROM tool_calls tc JOIN tasks t ON t.id = tc.task_id
           WHERE t.chat_id = ? AND tc.error = 'intent' ORDER BY tc.id DESC LIMIT 1`, [String(chatId)]
        );
      } catch (_) {}
      if (row) {
        const again = /^(أعيده|عيده|اعيده|أعمله تاني|اعمله تاني|اعمله تانى)$/i.test(text);
        db.run('UPDATE tool_calls SET error = ? WHERE id = ?', [again ? 'intent_resolved_retry' : 'intent_resolved_done', row.id]);
        await channels.sendMessage(chatId, again ? 'تمام، هعيده مرة واحدة بس.' : 'تمام، اعتبرته خلص ومش هعيده.');
        return { handled: 'intent_resolved', retry: again, taskId: row.task_id };
      }
    }

    // الشغل المستني رد: بس رسالة عادية (مش أمر، ومش سؤال حالة) بتتحسب رد.
    // ولو اتاخدت كرد، الرسالة بتخلص هنا — قبل كده كانت كمان بتعمل مهمة
    // جديدة بنفس النص، فيبقى فيه عمليتين شغالين على نفس الهدف.
    if (jobs && !text.startsWith('/') && !isEmergencyStop(text)
        && !/^(موافق|موافقة|موافقه|رفض)\s*#?\d{1,9}$/i.test(text)
        && !isEmergencyStop(text)) {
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
      await channels.sendMessage(chatId, copy.chat.emptyMessage);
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
          await channels.sendMessage(chatId, copy.chat.unknownCommand(cmd));
        }
      } catch (err) {
        logger.error('command failed', cmd, err.message);
        await channels.sendMessage(chatId, copy.chat.commandFailed);
      }
      return { handled: 'command', command: cmd };
    }

    // "وقف" بالكلام العادي وقت مهمة شغالة = وقف فورًا، مش مهمة جديدة.
    // من غير ده، الكلمة كانت بتدخل الطابور وتنفذ بعد ما المهمة تخلص.
    // الفرامل: قبل سؤال الشغل وقبل قرار الرد. مش معتمدة على الموديل — الإيقاف
    // إجراء سلامة، مش قراءة لنيته (شوف BRAKE_WORDS فوق).
    if (isEmergencyStop(text)) {
      const running = tasks.current(chatId);
      let stoppedJob = 0;
      // الشغل في الخلفية في عملية تانية: بنقفل صف الشغل كمان، مش بس المهمة
      try {
        const rows = db.all("SELECT id, task_id FROM jobs WHERE chat_id = ? AND status IN ('queued','running','waiting_on_user','blocked')", [String(chatId)]);
        for (const j of rows) {
          db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
            ['اتوقف بأمر من صاحبه', new Date().toISOString(), new Date().toISOString(), j.id]);
          if (j.task_id) { try { control.cancel(Number(j.task_id)); } catch (_) {} }
          stoppedJob++;
        }
      } catch (_) {}
      if (running && running.status === 'running') {
        control.cancel(running.id);
        tasks.setStatus(running.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' });
        approvals.audit(running.id, 'task.stopped', 'بالكلام: ' + text.slice(0, 40), 'owner');
        await channels.sendMessage(chatId, copy.chat.stopped);
        return { handled: 'stopped', taskId: running.id, jobs: stoppedJob };
      }
      if (stoppedJob) {
        await channels.sendMessage(chatId, copy.chat.stopped);
        return { handled: 'stopped', jobs: stoppedJob };
      }
    }

    // "كمّل" بعد توقف = استكمال الشغل، مش كلام عادي ياخد رد اجتماعي.
    // والقرار بنيوي مش على الكلمة: لو مفيش مهمة واقفة فعلاً، الرسالة بتكمل
    // للقرار العادي (الموديل أو الأرضية) اللي بيقول الحقيقة — بدل ما «كمّل»
    // من غير حاجة تتكمل تدّي انطباع إن فيه شغل رجع.
    if (CONTINUE_WORD.test(text)) {
      const parkedTask = tasks.current(chatId);
      if (parkedTask && RESUMABLE_STATUSES.includes(String(parkedTask.status))) {
        const out = await commands.handle('/resume', { chatId, db, userId: user.id });
        if (out) await channels.sendMessage(chatId, out);
        return { handled: 'resumed' };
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
      try { if (human.has(`ask:${chatId}`)) human.resolve(`ask:${chatId}`, 'متجاهل'); } catch (_) {}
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
      await channels.sendMessage(chatId, copy.chat.mistake);
      return { handled: 'mistake', cancelled };
    }

    // رد على سؤال مستني. مفيش رسالة تأكيد منفصلة: ردك بيظهر في رسالة الحالة،
    // والرد النهائي للمهمة هو الرسالة الوحيدة اللي بتوصلك.
    if (human.has(`ask:${chatId}`)) {
      try { if (loops) loops.closeQuestions(chatId, 'answered'); } catch (_) {}
      human.resolve(`ask:${chatId}`, text);
      const active = activeReporters.get(chatId);
      if (active) await active.status(copy.chat.answerAck);
      else await channels.sendChatAction(chatId, 'typing');
      return { handled: 'answer' };
    }

    // موافقة بالنص (لو الأزرار مش متاحة — زي واتساب). الكلمة ممكن تيجي مع رقم
    // الطلب: "موافق 12". خطر 3 مش بيتنفذ بالكلمة لوحدها.
    // الموافقة ممكن تيجي جوّه جملة: "تمام يا نولكس، موافق 12". بنقبلها بس لو
    // فيه طلب مفتوح بالرقم ده فعلاً — والرقم هو اللي بيختار الصف.
    const inSentence = /(?:^|\s)(موافق|موافقه|موافقة|رفض)\s*#?(\d{1,9})(?=\s|$|[.!،,؟?])/i.exec(text);
    const approvalWord = inSentence
      || /^(موافق|موافقه|موافقة|رفض)\s*#?(\d{1,9})?$/i.exec(text);
    if (approvalWord) {
      // لو الكلمة جت مع رقم: الصف هو الرقم ده بالظبط. غير كده: آخر طلب مفتوح.
      const wantedId = approvalWord[2] ? Number(approvalWord[2]) : null;
      const pending = wantedId
        ? db.get(`SELECT * FROM approvals WHERE chat_id = ? AND id = ? AND status = 'pending'`, [chatId, wantedId])
        : db.get(`SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [chatId]);
      if (wantedId && !pending) {
        const live = db.get(`SELECT id FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [chatId]);
        await channels.sendMessage(chatId, live
          ? `مفيش طلب موافقة مفتوح بالرقم ${wantedId}. آخر طلب مستني ردك: ${live.id}.`
          : `مفيش طلب موافقة مفتوح بالرقم ${wantedId}، ومفيش أي طلب مستني ردك دلوقتي.`);
        return { handled: 'approval_unknown_id', approvalId: null };
      }
      if (pending) {
        const decision = NO_WORDS.test(approvalWord[1]) ? 'no' : 'yes';
        const givenId = approvalWord[2] ? Number(approvalWord[2]) : null;
        const word = decision === 'no' ? 'رفض' : 'موافق';
        if (givenId !== pending.id) {
          await channels.sendMessage(chatId,
            copy.chat.approvalNeedsId({ action: actionOf(pending.tool_name, pending.args_json), id: pending.id }));
          return { handled: 'approval_needs_id', approvalId: pending.id };
        }
        if (pending.expires_at && Date.parse(pending.expires_at) < Date.now()) {
          db.run("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'", [new Date().toISOString(), pending.id]);
          await channels.sendMessage(chatId, copy.chat.approvalExpired || 'الطلب ده انتهى وقته ومش هينفذ. لو لسه محتاجه، قولي وأنا هبعته تاني.');
          return { handled: 'approval_expired', approvalId: pending.id };
        }
        if (givenId !== null && givenId !== pending.id) {
          await channels.sendMessage(chatId,
            copy.chat.approvalUnknownId({ given: givenId, action: actionOf(pending.tool_name, pending.args_json), id: pending.id }));
          return { handled: 'approval_unknown_id', approvalId: pending.id };
        }
        // القرار في الجدول كمان، عشان أي عامل شغال في عملية تانية يشوفه
        try { approvals.decide(pending.id, decision, 'owner'); } catch (_) {}
        human.resolve(`approval:${pending.id}`, decision);
        await channels.sendMessage(chatId, decision === 'yes' ? copy.chat.approvalAccepted : copy.chat.approvalRefused);
        return { handled: 'approval', approvalId: pending.id, decision };
      }
      // قال كلمة موافقة ومفيش طلب مستني: بنقولها له صريح بدل ما نسيبها
      // تتفسر على إنها رسالة عادية أو تتجاهل.
      await channels.sendMessage(chatId, copy.chat.noPendingApproval);
      return { handled: 'approval_none' };
    }

    // قرار الرد: كلام، رياكت، ولا سكوت — قبل أي مهمة وقبل أي جملة.
    // الموديل هو اللي بيقرر، والأرضية الحتمية بتمسك لو الموديل وقع أو اتأخر.
    // القرار بيشوف الشات مش الرسالة لوحدها، ووقته محدود.
    const currentTask = tasks.current(chatId);
    const busy = busyState(chatId, currentTask);
    // الحقيقة اللي بتخلي «استمر» قرار: فيه مهمة موجودة وواقفة (اتوقفت أو
    // اتقطعت)، ولا مفيش حاجة تتكمل أصلاً.
    const parked = !!currentTask && RESUMABLE_STATUSES.includes(String(currentTask.status));
    const decision = await decideReply({
      text,
      provider,
      cost,
      logger,
      timeoutMs: (config.replyMode && config.replyMode.timeoutMs) || 3500,
      state: {
        // الحقيقة البنيوية: موافقة أو سؤال مستني — في الحالتين دي إجابة.
        waiting: human.has(`ask:${chatId}`) ? 'question' : (busy === 'approval' ? 'approval' : null),
        running: busy === 'running' || activeReporters.has(chatId),
        parked,
        reactions: typeof channels.supportsReactions === 'function' ? channels.supportsReactions(chatId) : false,
        lastReaction: lastReaction(chatId)
      }
    });
    approvals.audit(null, `reply.${decision.mode}`, `${decision.source} | ${decision.intent} | ${decision.why || ''} | ${decision.ms}ms | ${text.slice(0, 60)}`, 'system');

    if (decision.mode === 'silence') {
      logger.debug(`سكوت (${decision.source}/${decision.why}): ${text.slice(0, 60)}`);
      return { handled: 'silent', why: decision.why, source: decision.source };
    }

    if (decision.mode === 'react') {
      try {
        await sendReaction(chatId, messageId, decision.emoji);
        rememberReaction(chatId, decision.kind, messageId);
        return { handled: 'reaction', emoji: decision.emoji, why: decision.why, source: decision.source };
      } catch (err) {
        // الرياكت وقع: صاحبك بيوصله كلام، مش سكوت.
        logger.warn('الرياكت فشل — ' + err.message);
        approvals.audit(null, 'reply.reaction_failed', `${decision.why}: ${String(err.message).slice(0, 140)}`, 'system');
        await channels.sendMessage(chatId, decision.fallbackText || copy.chat.gotIt);
        return { handled: 'reaction_failed_text', why: decision.why };
      }
    }

    // «استمر» وفيه مهمة واقفة فعلاً: بنكمّل من نفس المكان اللي وقفنا فيه،
    // بنفس مسار /resume — مش بنرد بكلمة ونبني مهمة جديدة.
    if (decision.kind === 'continue_resume') {
      let out = null;
      try { out = await commands.handle('/resume', { chatId, db, userId: user.id }); }
      catch (err) { logger.error('resume failed', err.message); }
      await channels.sendMessage(chatId, out || copy.chat.continueNothing);
      return { handled: 'continue_resume', resumed: !!out };
    }

    // كلام جاهز من القرار نفسه: فشل القرار، أو «استمر» ومفيش حاجة واقفة.
    if (decision.say) {
      await channels.sendMessage(chatId, decision.say);
      return { handled: 'say', kind: decision.kind, source: decision.source };
    }

    // النية جاية من نفس القرار (مفيش نداء تاني): سحب، حالة، كلام عادي، أو طلب.
    if (decision.intent === 'withdraw') {
      const open = tasks.current(chatId);
      if (open && open.status === 'running') {
        try { control.cancel(open.id); } catch (_) {}
        try { tasks.setStatus(open.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' }); } catch (_) {}
        approvals.audit(open.id, 'task.stopped', 'بطلب سحب', 'owner');
        await channels.sendMessage(chatId, copy.chat.stopped);
        return { handled: 'stopped', taskId: open.id, intent: decision.intent };
      }
      let cancelled = 0;
      try {
        if (open && open.status === 'queued') {
          control.cancel(open.id);
          tasks.setStatus(open.id, 'cancelled', { last_error: 'سحب الطلب من صاحبه' });
          cancelled++;
        }
      } catch (_) {}
      try { if (loops) loops.closeQuestions(chatId, 'mistake'); } catch (_) {}
      approvals.audit(null, 'chat.withdraw', text.slice(0, 120), 'owner');
      await channels.sendMessage(chatId, copy.chat.mistake);
      return { handled: 'mistake', cancelled, intent: decision.intent };
    }

    // سؤال عن الحالة وشغل شغال: بيتجاوب من حالة المهمة على طول. ومفيش شغل:
    // بيكمل عادي، والموديل هو اللي بيرد (زي ما كان).
    if (decision.intent === 'status' && currentTask && ['running', 'queued', 'paused', 'blocked'].includes(String(currentTask.status))) {
      await channels.sendMessage(chatId, busyReply(chatId, statusLine(currentTask)));
      return { handled: 'status', taskId: currentTask.id, intent: decision.intent };
    }

    // الشات مش بيتقفل وهو شغال: سؤال عن الحالة بيتجاوب على طول من حالة
    // المهمة، وأي طلب جديد بيتم استلامه وبيتقفل عليه، وبعدين بيتنفذ في دوره.
    if (activeReporters.has(chatId)) {
      const running = tasks.current(chatId);
      if (looksLikeStatusQuestion(text)) {
        await channels.sendMessage(chatId, busyReply(chatId, statusLine(running)));
        return { handled: 'status', taskId: running ? running.id : null };
      }
      // كلام عادي (سلام، هزار، رد قصير) وسط شغل: بيتجاوب عليه بكلام، ومش
      // بيتحول لمهمة في الطابور ورا الشغل الحالي.
      // وسط الشغل: التحية بتقبل على الكلام العادي بس. ده لسه isCasual من main
      // لأن أرضية reply-mode بتصنّف بعض الطلبات القصيرة chat (REQUEST فيها
      // ضيقة) — لما الأرضية تتوسّع، السطر ده يبقى decision.intent === 'chat'.
      if (isCasual(text)) {
        const seen = (busyGreets.get(String(chatId)) || 0) + 1;
        busyGreets.set(String(chatId), seen);
        const greeting = copy.chat.greetingWhileBusy({ objective: running ? running.objective : '', again: seen > 1 });
        await channels.sendMessage(chatId, busyReply(chatId, greeting));
        return { handled: 'casual_while_busy' };
      }
      // تأكيد واحد للمهمة الشغالة. أي رسالة تانية بتاخد حالة حقيقية من الشغل
      // الحالي بدل ما تسمع نفس الجملة تاني — ده اللي كان بيقفل عليه الباب.
      // اسم المهمة الحقيقية بس، ومن غير أقواس فيها كلامه هو. ولو مفيش شغل
      // شغال فعلاً، مبنقولش إننا مشغولين.
      const state = busyState(chatId, running);
      const queuedAckText = copy.chat.queuedAck({ request: text, state });
      const alreadyAcked = running && queuedAcks.get(chatId) === running.id;
      if (!alreadyAcked && running) queuedAcks.set(chatId, running.id);
      await channels.sendMessage(chatId, busyReply(chatId, alreadyAcked ? statusLine(running) : queuedAckText));
    }

    // مهمة جديدة: بتتحط في طابور عشان رسايل تانية (وموافقات) تتخدم وهي شغالة
    // كلام عادي = قرار الموديل (chat)، مش قايمة كلمات. ولو القرار جاي من
    // الأرضية (مفيش موديل)، الأرضية هي اللي قالت chat وده وضعها المعروف.
    const casual = decision.intent === 'chat';
    taskQueue = taskQueue.then(() => runTask({
      chatId, text, userId: user.id, conversationId: conversation.id, casual, intentNote: decision.intent
    }))
      .catch((err) => logger.error('task queue failed', err.stack || err.message));
    return { handled: 'task' };
  }

  // سطر واحد من حالة المهمة: بتعمل إيه دلوقتي، وفين وصلت، وبقالها قد إيه.
  // خلصت المهمة: العلم بيتشال، فأول رسالة في المهمة الجديدة ليها تأكيدها
  function clearQueuedAck(chatId) {
    queuedAcks.delete(String(chatId));
    busyGreets.delete(String(chatId));
    lastBusyReply.delete(String(chatId));
  }

  function statusLine(task) {
    if (!task) return copy.chat.statusNothing;
    let p = { steps: 0, toolCalls: 0 };
    try { p = tasks.progress(task.id); } catch (_) {}
    const started = Date.parse(task.created_at);
    const mins = Number.isFinite(started) ? Math.max(0, Math.round((Date.now() - started) / 60000)) : null;
    return copy.chat.statusLine({
      objective: task.objective,
      steps: p.steps,
      minutes: mins,
      last: task.last_success || '',
      waiting: busyState(task.chat_id || '', task) === 'approval'
    });
  }

  async function runTask({ chatId, text, userId, conversationId, casual = false, intentNote = null }) {
    // كل مهمة جديدة ليها تأكيدها الأول، بغض النظر عن اللي قبلها
    clearQueuedAck(chatId);
    await channels.sendChatAction(chatId, 'typing');
    // رسالة حالة واحدة للمهمة دي. كل خطوة بتعدّلها، والرد النهائي بيروح لوحده
    // في الآخر، فالمخرج النهائي رسالة واحدة.
    const reporter = progress.begin(chatId);
    activeReporters.set(chatId, reporter);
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

    try {
      const taskStartedAt = now();
      const res = await agent.run({ task, chatId, userText: text, history, reporter, casual, intentNote });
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
        conversations.addMessage({ conversationId, chatId, role: 'assistant', content: reply });
        await reporter.finish(reply);
      }
    } catch (err) {
      logger.error('task failed', task.id, err.stack || err.message);
      tasks.recordError({ taskId: task.id, toolName: 'agent', method: 'run', error: err.message, errorClass: 'unknown' });
      tasks.setStatus(task.id, 'failed', { last_error: String(err.message).slice(0, 300) });
      await reporter.finish(copy.chat.taskFailed(err.message));
    } finally {
      activeReporters.delete(chatId);
      control.clear(task.id);
    }
  }

  return { handleInbound, runTask, activeReporters };
}

module.exports = { createHandler, STOP_WORDS, isEmergencyStop };
