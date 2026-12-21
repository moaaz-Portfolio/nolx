'use strict';
// منطق الرسالة الداخلة، من غير أي حاجة خاصة بتليجرام.
// كان جوه bot.js وملزوق بـgetUpdates. هنا بقى تليجرام وواتساب الاتنين
// بينادوا نفس الدالة، فالنتيجة: نفس إنشاء المهمة، نفس حلقة الأدوات، نفس
// بوابة الموافقة، ونفس قاعدة "رسالة داخلة = رد واحد خارج".
const control = require('../services/control');
const logsafe = require('../security/logsafe');
const copy = require('./copy');
const { looksLikeInstructionDump, looksLikeStatusQuestion, NEUTRAL } = require('../ai/guards');
const secrets = require('../security/secrets');

// الإيقاف والإلغاء بقوا قرار: intent من الموديل. الأرضية stopFloor/cancelFloor
// في reply-mode هي اللي بتمسك لو الموديل وقع، وهي المسجّلة هناك باسمها.
// "كمّل" بعد توقف = استكمال، مش كلام عادي.
const CONTINUE_WORD = /^(كمّل|كمل|كمّل\s*كده|كمل\s*كده|continue|resume)$/i;
const { isCasual, isMistake } = require('../ai/guards');
const { createPendingQuestions } = require('./pending-questions');
const { decideReply, RESUMABLE_STATUSES, stopFloor, cancelFloor } = require('./reply-mode');
const audience = require('../security/audience');
// برومبت الكلام العادي: الهوية ومكان الشات جواه، مش في نص تاني. الرد على
// «اسمك إيه» بيمشي من المسار ده، فمن غيره الموديل بيرد بهويته الأصلية.
const { buildChatPrompt } = require('../ai/prompts');
// نافذة المحادثة وسجل الشغل: اللي الموديل بيشوفه من اللي حصل فعلًا، مبني من
// الصفوف مش من نص بيتقص.
const { windowHistory, workLog } = require('../ai/context');

// كلمات الموافقة ضيقة بالقصد: "تمام" و"ok" كلام حشو، ومينفعش يبقوا موافقة
// على فلوس أو إرسال باسمه أو حذف. الموافقة كلمة واحدة صريحة + رقم الطلب.
const YES_WORDS = /^(موافق|موافقة|موافقه)$/i;
const NO_WORDS = /^(رفض)$/i;
// كلام ختامي: مش موضوع نرجع نفتحه. القرار بقى من نوع الرسالة اللي الموديل
// رجّعه (intent=chat معناها مفيش طلب يستاهل سطر متابعة). الليستة دي أرضية بس،
// بتشتغل لما مفيش قرار أصلاً (رسالة مش عدّت على المعالج، زي تشغيل مجدول).
const CLOSING_WORDS = /^(شكرا|شكراً|تمام|خلاص|ماشي|أوكي|اوكي|اوك|تسلم|ربنا يكرمك|مفيش حاجة|ok|okay|thanks|thank you)[.!،, ]*$/i;

const now = () => new Date().toISOString();

// رسالة صاحبك بترد على أي سؤال مستني؟ أقدم سؤال هو اللي بياخدها، والباقي
// بيرجع في rest عشان يتقال عليه بالاسم — سؤال من غير رد هو سؤال ضاع.
function pickPendingAsk(human, chatId, text) {
  const prefix = `ask:${chatId}:`;
  // أي بديل لـhuman في الاختبارات (أو نسخة أقدم) ممكن ميكونش فيه keysWithPrefix:
  // بنرجع للمفتاح القديم بدل ما نقع.
  const keys = typeof human.keysWithPrefix === 'function'
    ? human.keysWithPrefix(prefix)
    : (human.has && human.has(`ask:${chatId}`) ? [`ask:${chatId}`] : []);
  if (!keys.length) return null;
  const key = keys[0];
  human.resolve(key, text);
  const tail = String(key).slice(prefix.length);
  const id = /^\d+$/.test(tail) ? Number(tail) : null;
  return { key, taskId: id, rest: keys.slice(1) };
}

function createHandler({
  config, logger, db, tasks, conversations, facts, cost, registry, recovery,
  approvals, agent, channels, commands, progress, human, loops = null, resume = null, deploy = null,
  jobs = null, jobsRunner = null, provider = null, pendingQuestions = null
}) {
  // الأسئلة المفتوحة: عمر محدود لكل سؤال، والحقيقة البنيوية اللي قرار الرد
  // بيشوفها (فيه سؤال مستني، ونصه إيه).
  const questions = pendingQuestions || createPendingQuestions({});
  // المهمة اللي شغالة دلوقتي في كل شات. بتستخدم عشان ردك على سؤال يظهر في
  // رسالة الحالة بدل ما يتبعت رد جديد.
  // أكتر من مهمة ممكن تشتغل في نفس الشات دلوقتي، فالمفتاح هو رقم المهمة مش
  // الشات. الردود بتروح لصاحب الرسالة، والشغل بيكمل لوحده في حاله.
  const activeReporters = new Map();      // taskId -> { chatId, reporter, objective }
  const chatTasks = new Map();            // chatId -> Set(taskId) الشغال دلوقتي
  // طلبات جديدة وصلت والشغل شغال: بتستنى دورها وتبدأ لما المهمة الحالية
  // تخلص — مش بتشتغل جنبها ومش بتتبلع.
  const queuedRequests = new Map();       // chatId -> [طلب مستني]
  const lastTaskStarted = new Map();      // chatId -> آخر مهمة بدأت
  // إيقاف/إلغاء الشغل: نفس الميكانيكا اللي كانت في فرع الكلمات، بس اللي
  // بيوصلها بقى intent من الموديل (أو الأرضية لو وقع) — مش مطابقة كلمة.
  // 'stop' بيوقف الشغل الشغال، و'cancel' بيلغي الشغل اللي هو طلبه (شغال أو واقف).
  async function stopWork(chatId, text, mode = 'stop') {
    const wanted = mode === 'cancel'
      ? ['running', 'queued', 'paused', 'interrupted', 'blocked', 'waiting']
      : ['running'];
    // تعليمات وصلت في نفس لحظة الوقف: الحلقة بترجع عند الوقف قبل ما تسحبها،
    // فلو سيبناها في الطابور كانت هتضيع في السكوت. بنسحبها وبنقولها له صريح.
    const dropped = [];
    // الشغل في الخلفية في عملية تانية: بنعدّه الأول، ومبنلغيهوش قبل ما نقرر.
    let jobRows = [];
    try {
      jobRows = db.all("SELECT id, task_id FROM jobs WHERE chat_id = ? AND status IN ('queued','running','waiting_on_user','blocked')", [String(chatId)]);
    } catch (_) { jobRows = []; }
    // كل المهام اللي عليها الدور بتتحسب، مش آخر واحدة بس.
    const marks = wanted.map(() => '?').join(',');
    const rows = db.all(`SELECT id, objective FROM tasks WHERE chat_id = ? AND status IN (${marks}) ORDER BY id`, [String(chatId), ...wanted]);
    const total = rows.length + jobRows.length;

    // أكتر من حاجة شغالة = مفيش إلغاء. «لأ خلاص مش عايزه» مش معناها إنه يلغي
    // كل حاجة في الشات من غير ما يسمّيها. بنسأله عن أنهي واحدة، بأسماء الشغل
    // مش بأرقام داخلية.
    if (mode === 'cancel' && total > 1) {
      const names = rows.map((r) => `«${String(r.objective || '').slice(0, 60)}»`);
      if (jobRows.length) names.push(`${jobRows.length} شغل في الخلفية`);
      await channels.sendMessage(chatId, `فيه ${total} حاجة شغالة، ومش هلغي حاجة منهم من غير ما تقولي أنهي واحدة: ${names.join('، ')}.`);
      return { handled: 'cancel_which', tasks: rows.length, jobs: jobRows.length };
    }
    if (mode === 'stop' && rows.length > 1) {
      const names = rows.map((r) => `«${String(r.objective || '').slice(0, 60)}»`);
      await channels.sendMessage(chatId, `فيه ${rows.length} مهام شغالة، ومش هوقف حاجة منهم من غير ما تقولي أنهي واحدة: ${names.join('، ')}.`);
      return { handled: 'stop_which', tasks: rows.length };
    }

    let stoppedJob = 0;
    for (const j of jobRows) {
      db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
        ['اتوقف بأمر من صاحبه', new Date().toISOString(), new Date().toISOString(), j.id]);
      if (j.task_id) { try { control.cancel(Number(j.task_id)); } catch (_) {} }
      stoppedJob++;
    }
    if (rows.length) {
      for (const row of rows) {
        try { const pend = control.takeNotes(row.id); if (pend && pend.length) dropped.push(...pend); } catch (_) {}
        try { control.cancel(row.id); } catch (_) {}
        tasks.setStatus(row.id, 'cancelled', { last_error: mode === 'cancel' ? 'اتلغى بأمر من صاحبه' : 'اتوقفت بأمر من صاحبها' });
        approvals.audit(row.id, mode === 'cancel' ? 'task.cancelled' : 'task.stopped', 'بالكلام: ' + text.slice(0, 40), 'owner');
      }
      // بالاسم مش بالرقم: صاحب الحساب مش عارف «المهمة #٨٤» إيه.
      const names = rows.map((r) => `«${String(r.objective || '').slice(0, 60)}»`);
      if (stoppedJob) names.push(`${stoppedJob} شغل في الخلفية`);
      await channels.sendMessage(chatId, mode === 'cancel' ? `لغيت: ${names.join('، ')}.` : `وقفت: ${names.join('، ')}.`);
      if (dropped.length) await channels.sendMessage(chatId, copy.chat.steerAfterStop(dropped.length));
      return { handled: mode === 'cancel' ? 'cancelled' : 'stopped', taskId: rows[0].id, tasks: rows.length, jobs: stoppedJob };
    }
    if (stoppedJob) {
      await channels.sendMessage(chatId, copy.chat.stopped);
      return { handled: 'stopped', jobs: stoppedJob };
    }
    return null;
  }
  // تعليمة وسط الشغل: بتتضاف لنفس المهمة، والشغل بيكمّل بيها. مش وقف، ومش
  // مهمة تانية من غير سياق. ده المسار اللي بيخلي «حملي الملفات وابعتها» تعديل
  // على الطلب بدل ما توقف المهمة اللي شغالة.
  async function steerTask(task, text, chatId, role = audience.ROLES.OWNER) {
    if (!task || !task.id) return null;
    // التعليمة بتتضاف لمهمة صاحب الحساب وبس: عضو في جروب مايقدرش يوجّه شغل
    // شغال لصاحب الحساب، ومافيش رسالة بتغيّر تصريح المهمة أو جمهورها.
    if (role !== audience.ROLES.OWNER) return null;
    let queued = false;
    try { queued = control.note(task.id, text); } catch (_) { queued = false; }
    if (!queued) return null;
    // الخطوة بتتسجل عشان المهمة لو اتوقفت واتكملت بعدين تفضل شايفة التعليمة.
    try {
      tasks.appendStep(task.id, {
        kind: 'user',
        summary: String(text).slice(0, 100),
        payload: { role: 'user', content: String(text).slice(0, 2000), steer: true }
      });
    } catch (_) {}
    try { approvals.audit(task.id, 'task.steered', String(text).slice(0, 200), 'owner'); } catch (_) {}
    await channels.sendMessage(chatId, copy.chat.steered(task.id));
    return { handled: 'steered', taskId: task.id };
  }
  // إيه اللي بيحصل دلوقتي فعلاً: شغال، واقف مستني موافقة، واقف مش شغال، أو مفيش حاجة.
  function busyState(chatId, task) {
    const pending = db.get(
      `SELECT id, expires_at FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [String(chatId)]
    );
    if (pending) {
      // صف منتهي وقته ولسه 'pending' = مفيش حد مستني، ومفيش حاجة هتحسمه.
      // قبل كده الشات كان بيفضل يقول «واقف مستني موافقتك» للأبد على صف ميت.
      if (pending.expires_at && Date.parse(pending.expires_at) < Date.now()) {
        try { db.run("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'", [new Date().toISOString(), pending.id]); } catch (_) {}
      } else {
        return 'approval';
      }
    }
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
  // عرض «أرجّع الشغل اللي اتلغى؟»: بيتحفظ في الجلسة بعمر محدود، عشان لو
  // ردّ بعد ساعة ميفتحش شغل قديم بالغلط.
  const OFFER_TTL_MS = 30 * 60 * 1000;
  const offerKey = (chatId) => `restore_offer:${chatId}`;
  function saveOffer(chatId, taskId) {
    try { conversations.setSession(offerKey(chatId), JSON.stringify({ taskId, at: Date.now() })); } catch (_) {}
  }
  function readOffer(chatId) {
    try {
      const raw = conversations.getSession(offerKey(chatId));
      if (!raw) return null;
      const row = JSON.parse(raw);
      if (!row || !row.taskId) return null;
      if (Date.now() - Number(row.at || 0) > OFFER_TTL_MS) { clearOffer(chatId); return null; }
      return row.taskId;
    } catch (_) { return null; }
  }
  function clearOffer(chatId) {
    try { conversations.setSession(offerKey(chatId), ''); } catch (_) {}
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

  async function handleInbound({ chatKey, fromId, text: rawText, isOwner, chatType = 'private', channel = 'telegram', displayName = null, username = null, messageId = null, chatTitle = null }) {
    const chatId = String(chatKey);
    // مكان الشات: القناة هي اللي عارفة هو خاص ولا جروب واسم الجروب إيه،
    // فالحقيقة دي بتتبني هنا وبتوصل للموديل مع البرومبت. مفيش تخمين.
    const chat = chatType ? { type: String(chatType), title: chatTitle == null ? null : String(chatTitle), channel } : null;
    // حاجز الأسرار: توكن أو مفتاح أو كلمة سر في الرسالة بيتشال قبل أي حاجة —
    // قبل التخزين، وقبل ما تتبعت للموديل في أي دور جاي، وقبل ما تبقى مهمة أو
    // إجابة على سؤال. اللي بيفضل في النص هو نوع الحاجة، مش قيمتها.
    const scan = secrets.redact(String(rawText || ''));
    const text = scan.text.trim();

    // مين اللي بيكلم: القرار في security/audience، وفي سطر لوج واحد لكل رسالة
    // داخلة — الشات ونوعه والمرسل، واتقبلت ولا اترفضت وليه. الرسالة اللي مش
    // بتوصل للبوت أصلاً (privacy mode في تليجرام) مش بتعدي من هنا، فغياب
    // السطر نفسه معناه إن البوت مش شايفها، مش إنه شايفها واتجاهلها.
    // corr: معرّف ربط ٨ حروف مشتق من الشات — بيربط سطور الرسالة الواحدة
    // والشغل اللي طلع منها من غير ما يقول الشات ولا الرقم.
    const corr = logsafe.corr(chatId);
    const access = audience.decide({ channel, chatType, isOwner, corr });
    logger.info(access.line);
    if (!access.allowed) {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'unknown', 'access.denied', `${channel} ${fromId} حاول يستخدم البوت (${chatType})`, now()]);
      return { ignored: true };
    }
    const role = access.role;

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

    // عضو في جروب (مش صاحب الحساب): مساره بسيط ومقفول — كلام وأدوات قراءة
    // آمنة وبس. مش بيروح لمسار صاحب الحساب خالص: مفيش أوامر، مفيش موافقات،
    // مفيش إيقاف شغل، مفيش أسئلة معلّقة، ومفيش رد على شغل في الخلفية — كل دي
    // بتتحكم في شغل صاحب الحساب، ومينفعش عضو في الجروب يوقفها أو يجاوب عليها.
    if (role === audience.ROLES.GUEST) {
      return await handleGuest({ chatId, fromId, text, channel, displayName, username });
    }

    // سؤال عدّى وقته بيتقفل وصاحبه بيتبلغ — سؤال بيموت في السكوت أسوأ من
    // سؤال مردش عليه.
    try {
      for (const dead of questions.expire()) {
        if (String(dead.chatId) !== String(chatId)) continue;
        // مش بنحل السؤال بقيمة فاضية: ده كان هيبقى «صاحبك رد بلا حاجة».
        // المهمة اللي سألت عندها مهلة السؤال بتاعتها، وهي اللي هتقفل المسار.
        await channels.sendMessage(chatId,
          `سؤالي اللي كان مفتوح انتهى وقته: «${String(dead.text).slice(0, 120)}». لو لسه محتاجه، قولي وأنا هسأل تاني.`);
      }
    } catch (err) { logger.debug('questions expire failed: ' + err.message); }

    // صاحبك كتب = أي سؤال كان مستني رد منه بقى اتجاوب.
    if (loops) { try { loops.closeQuestions(chatId, 'answered'); } catch (_) {} }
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
    if (jobs && !text.startsWith('/') && !stopFloor(text) && !isMistake(text)
        && !/^(موافق|موافقة|موافقه|رفض)\s*#?\d{1,9}$/i.test(text)
        && !cancelFloor(text)) {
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
    //
    // ولو فيه طلب موافقة مستني، الصيغة دي سحب للطلب مش «رسالة بالغلط»: المسار
    // ده بيسيب طلب الموافقة مفتوح والزرار شغال، بينما قرار الرد بيسأل الموديل
    // سؤال السحب ويقفل الطلب. الأسوأ إن الشغل اللي اتسحب يتنفذ بضغطة على زرار قديم.
    const pendingApproval = (() => {
      try { return db.get("SELECT id FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", [String(chatId)]); }
      catch (_) { return null; }
    })();
    if (isMistake(text) && !pendingApproval) {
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
      await channels.sendMessage(chatId, copy.chat.mistake);
      return { handled: 'mistake', cancelled };
    }

    // رد على سؤال مستني. مفيش رسالة تأكيد منفصلة: ردك بيظهر في رسالة الحالة،
    // والرد النهائي للمهمة هو الرسالة الوحيدة اللي بتوصلك.
    // «وقف» وهو مستني إجابة: الإيقاف أهم من إن الكلمة تتحول إجابة على السؤال.
    // المسار ده بيتخطى الموديل (رد على سؤال بنيوي)، فالأرضية المسجّلة هي اللي
    // بتقرا الإيقاف — ولو مفيش شغل شغال، الكلمة بتكمل إجابة عادي.
    if (stopFloor(text)) {
      const runningNow = tasks.current(chatId);
      if (runningNow && String(runningNow.status) === 'running') {
        const stopped = await stopWork(chatId, text, 'stop');
        if (stopped) return stopped;
      }
    }

    // فيه سؤال مستني في الشات؟ القرار (الموديل) هو اللي بيقول الرسالة دي رد
    // عليه ولا طلب جديد — الحقيقة البنية هنا بس.
    let openHere = questions.forChat(chatId);
    let pendingQ = openHere.length ? openHere[0] : null;

    // موافقة بالنص (لو الأزرار مش متاحة — زي واتساب). الكلمة ممكن تيجي مع رقم
    // الطلب: "موافق 12". خطر 3 مش بيتنفذ بالكلمة لوحدها.
    // الموافقة ممكن تيجي جوّه جملة: "تمام يا نولكس، موافق 12". بنقبلها بس لو
    // فيه طلب مفتوح بالرقم ده فعلاً — والرقم هو اللي بيختار الصف.
    // نفي قبل كلمة الموافقة = رفض، مش موافقة: «مش موافق 1» مش «موافق 1».
    // قاعدة أمان: الموافقة بتفتح فعل خطر عالي.
    // الأرقام العربية بتتحول لاتينية قبل القراءة: «مش موافق ١٢» كان بيتقري
    // «موافق» ويوافق، لأن \d مش بيمسك ١٢.
    const approvalText = require('../ai/arabic').toLatinDigits(text);
    const NEGATED = /(?:^|\s)(مش|ما|مابت|لا|غير|not|never)\s+(موافق|موافقه|موافقة|رفض)\s*#?(\d{1,9})?/i;
    if (NEGATED.test(approvalText)) {
      const idm = NEGATED.exec(approvalText);
      const wanted = idm && idm[3] ? Number(idm[3]) : null;
      const pendingRow = wanted
        ? db.get(`SELECT * FROM approvals WHERE chat_id = ? AND id = ? AND status = 'pending'`, [chatId, wanted])
        : db.get(`SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [chatId]);
      if (pendingRow) {
        let res = null;
        try { res = approvals.decide(pendingRow.id, 'no', 'owner'); } catch (e) { logger.warn('approval decide failed: ' + e.message); }
        if (res && res.ok) {
          human.resolve(`approval:${pendingRow.id}`, 'no');
          await channels.sendMessage(chatId, copy.chat.approvalRefused);
          return { handled: 'approval_refused', approvalId: pendingRow.id };
        }
      }
      await channels.sendMessage(chatId, copy.chat.approvalNone || 'مفيش طلب موافقة مستني ردك دلوقتي.');
      return { handled: 'approval_negated', approvalId: pendingRow ? pendingRow.id : null };
    }
    const inSentence = /(?:^|\s)(موافق|موافقه|موافقة|رفض)\s*#?(\d{1,9})(?=\s|$|[.!،,؟?])/i.exec(approvalText);
    const approvalWord = inSentence
      || /^(موافق|موافقه|موافقة|رفض)\s*#?(\d{1,9})?$/i.exec(approvalText);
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
        // القرار في الجدول كمان، عشان أي عامل شغال في عملية تانية يشوفه.
        // الرد بيقول نتيجة القرار الحقيقية: decide() بيرفض لو النافذة قفلت أو
        // المهمة مش شغالة، وقبل كده كان «تمام، ماشي» بيتبعت على طول — يعني
        // موافقة اترفضت واتقالت مقبولة، والشغل ماحصلش من غير ما حد يعرف.
        let result = null;
        try { result = approvals.decide(pending.id, decision, 'owner'); } catch (e) { logger.warn('approval decide failed: ' + e.message); result = null; }
        if (result && result.ok) {
          human.resolve(`approval:${pending.id}`, decision);
          await channels.sendMessage(chatId, decision === 'yes' ? copy.chat.approvalAccepted : copy.chat.approvalRefused);
          return { handled: 'approval', approvalId: pending.id, decision };
        }
        // مرفوض: بنقفل الانتظار عشان المهمة ماتفضلش معلقة، وبنقول السبب بكلامه.
        try { human.resolve(`approval:${pending.id}`, 'denied'); } catch (_) {}
        await channels.sendMessage(chatId, copy.chat.approvalNotDecided({
          id: pending.id, reason: (result && result.reason) || 'unknown', decision
        }));
        return { handled: 'approval_not_decided', approvalId: pending.id, reason: (result && result.reason) || 'unknown' };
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
    // المهمة الملغية مش بترجع من tasks.current (ده بيجيب اللي لسه قابلة للشغل)،
    // فبنبص على آخر مهمة فعلاً في الشات.
    const latestTask = (() => {
      try { return db.get('SELECT id, status FROM tasks WHERE chat_id = ? ORDER BY id DESC LIMIT 1', [String(chatId)]) || null; }
      catch (_) { return null; }
    })();
    const cancelledTask = !!latestTask && String(latestTask.status) === 'cancelled';
    // عرض مفتوح (رجّع الشغل اللي اتلغى؟) — عمره نص ساعة، وبعده بيتنسي.
    const offer = readOffer(chatId);
    const decision = await decideReply({
      text,
      provider,
      cost,
      logger,
      timeoutMs: (config.replyMode && config.replyMode.timeoutMs) || 8000,
      state: {
        waiting: busy === 'approval' ? 'approval' : (pendingQ ? 'question' : null),
        pendingQuestion: pendingQ ? { text: pendingQ.text, taskId: pendingQ.taskId } : null,
        running: busy === 'running' || (chatTasks.get(chatId) ? chatTasks.get(chatId).size > 0 : false),
        parked,
        // فيه حاجة قابلة للإلغاء؟ (بنيوي: مهمة موجودة بأي حالة غير منتهية)
        cancellable: !!currentTask || cancelledTask,
        cancelled: cancelledTask,
        offer,
        reactions: typeof channels.supportsReactions === 'function' ? channels.supportsReactions(chatId) : false,
        lastReaction: lastReaction(chatId)
      }
    });
    approvals.audit(null, `reply.${decision.mode}`, `${decision.source} | ${decision.intent} | ${decision.why || ''} | ${decision.ms}ms | ${text.slice(0, 60)}`, 'system');

    // سحب الطلب بيلغي طلب الموافقة نفسه. قبل كده هو يقول «لأ مش عايز أشغل
    // حاجة» والبوت يرد «واقف مستني موافقتك»، والزرار القديم يفضل شغال وينفذ
    // الأمر لما يدوسه — يعني الشغل اللي اتلغى بيتنفذ بضغطة على زرار قديم.
    if (decision.intent === 'withdraw') {
      let closed = 0;
      try {
        const rows = db.all("SELECT id FROM approvals WHERE chat_id = ? AND status = 'pending'", [String(chatId)]);
        for (const a of rows) {
          db.run("UPDATE approvals SET status = 'cancelled' WHERE id = ? AND status = 'pending'", [a.id]);
          approvals.audit(null, 'approval.withdrawn', `طلب #${a.id} اتقفل بسحب صاحبه`, 'owner');
          closed++;
        }
      } catch (_) {}
      try {
        const running = db.all("SELECT id FROM tasks WHERE chat_id = ? AND status IN ('running','waiting','paused','blocked','interrupted')", [String(chatId)]);
        for (const t of running) {
          try { control.cancel(t.id); } catch (_) {}
          tasks.setStatus(t.id, 'cancelled', { last_error: 'اتسحب الطلب' });
        }
      } catch (_) {}
      if (closed) {
        await channels.sendMessage(chatId, copy.chat.approvalWithdrawn);
        return { handled: 'approval_withdrawn', closed };
      }
    }

    // الطلب اللي اتسحب مبقاش فيه سؤال مستني: الأسئلة بتتقفل معاه، وإلا رسالة
    // جاية بعده بتتحسب رد على سؤال مهمة اتلغت خلاص.
    if (decision.intent === 'withdraw') {
      try { for (const q of openHere) questions.clear(q.key); } catch (_) {}
      openHere = questions.forChat(chatId);
      pendingQ = openHere[0] || null;
    }
    // سؤال مفتوح: الموديل قرر الرسالة دي رد ولا طلب جديد.
    if (pendingQ) {
      const wantsNew = decision.pendingReply === 'new';
      if (!wantsNew) {
        // رد على السؤال: بيتقفل، والمهمة اللي سألت بتكمّل من نفس الخطوة.
        const asking = (pendingQ.taskId && tasks.get(pendingQ.taskId)) || tasks.current(chatId);
        const active = asking ? activeReporters.get(asking.id) : null;
        if (human.has(pendingQ.key)) { try { human.resolve(pendingQ.key, text); } catch (_) {} }
        questions.clear(pendingQ.key);
        if (active && active.reporter) await active.reporter.status(copy.chat.answerAck);
        else await channels.sendChatAction(chatId, 'typing');
        if (openHere.length > 1) {
          const rest = openHere.slice(1).map((q) => `#${q.taskId || '?'} — ${String(q.text).slice(0, 60)}`);
          await channels.sendMessage(chatId,
            `لسه فيه ${openHere.length - 1} سؤال مفتوح تاني: ${rest.join('، ')} — ابعته في رسالة لوحده.`);
        }
        return { handled: 'answer', taskId: asking ? asking.id : null, source: decision.source };
      }
      // طلب جديد: السؤال بيفضل مفتوح، وبيتقوله سطر واحد عشان مايضيعش.
      await channels.sendMessage(chatId,
        `سؤالي لسه مفتوح: «${String(pendingQ.text).slice(0, 140)}» — رد عليه في رسالة لوحده وأنا هكمّل.`);
    }

    // إيقاف وإلغاء: القرار من الموديل (intent=stop/cancel)، والتصرف بنيوي:
    // مفيش شغل يتوقف = مفيش وقف، ومفيش مهمة بتتعمل من كلمة «وقف».
    // قاعدة أمان مش تفضيل: الإيقاف بالكلام. لو الموديل قال إيقاف/إلغاء والكلام
    // نفسه مش إيقاف (stopFloor/cancelFloor) وفيه شغل شغال، الرسالة بتتحول
    // تعليمة على نفس المهمة — مش وقف. قبل كده أي رسالة الموديل شافها إيقاف
    // كانت بتلغي الشغل الشغال، حتى لو كانت تعديل على الطلب.
    if (decision.intent === 'stop' || decision.intent === 'cancel') {
      // كلام الإيقاف نفسه اتقرا قبل الموديل (فوق، stopFloor/cancelFloor)،
      // فلو وصلنا هنا والشغل شغال يبقى الكلام مش كلام إيقاف: القرار بس هو
      // اللي قاله. الحالة دي بتتحول تعليمة، والشغل بيكمّل.
      const runningNow = tasks.current(chatId);
      if (runningNow && String(runningNow.status) === 'running') {
        const steered = await steerTask(runningNow, text, chatId, role);
        if (steered) return steered;
      }
      const out = await stopWork(chatId, text, decision.intent);
      if (out) return out;
      await channels.sendMessage(chatId, decision.intent === 'cancel' ? copy.chat.nothingToCancel : copy.chat.nothingToStop);
      return { handled: `${decision.intent}_none`, source: decision.source };
    }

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

    // «استمر» وفيه مهمة ملغية: بنقول الحقيقة (هو لغاها) ونعرض نرجّعها.
    // مفيش استكمال تلقائي ومفيش مهمة جديدة — القرار قراره.
    if (decision.kind === 'continue_cancelled') {
      saveOffer(chatId, latestTask.id);
      await channels.sendMessage(chatId, copy.chat.continueCancelled);
      return { handled: 'continue_cancelled', taskId: latestTask.id };
    }

    // «أيوه» على عرض الرجوع: بنرجّع الشغل اللي اتلغى، والعرض بيتقفل.
    if (decision.kind === 'continue_restore') {
      const id = readOffer(chatId);
      clearOffer(chatId);
      let out = null;
      if (id) {
        try {
          // المهمة الملغية لازم ترجع لطابور الشغل الأول (/resume بيبص على
          // المهام القابلة للاستكمال بس)، وبعدين /resume بيكمّلها.
          const row = db.get('SELECT id, status FROM tasks WHERE id = ?', [id]);
          if (row && String(row.status) === 'cancelled') tasks.setStatus(id, 'paused');
          out = await commands.handle('/resume', { chatId, db, userId: user.id });
        } catch (err) { logger.error('restore failed', err.message); }
      }
      await channels.sendMessage(chatId, out || copy.chat.resumeNone);
      return { handled: 'continue_restore', taskId: id };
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

    // الشات مش بيتقفل وهو شغال: سؤال عن الحالة بيتجاوب بحالة حقيقية، وأي رسالة
    // تانية بتاخد رد حقيقي على طول — مش تأكيد استلام ومش مستنية الشغل يخلص.
    // قبل كده كان كل شات ليه طابور واحد ورا المهمة الشغالة.
    if (chatTasks.has(chatId) && chatTasks.get(chatId).size) {
      const running = tasks.current(chatId);
      if (looksLikeStatusQuestion(text)) {
        await channels.sendMessage(chatId, statusLine(running));
        return { handled: 'status', taskId: running ? running.id : null };
      }
      // طلب أو تصحيح والشغل شغال = تعليمة على نفس الطلب، مش مهمة تانية من
      // غير سياق. الكلام العادي (intent=chat) بيفضل كلام زي ما هو، والسؤال
      // عن الحالة فوق، و«كمّل» ليها مسارها.
      // أي حاجة مش كلام عادي ومش سؤال حالة ومش «كمّل» ومش موافقة: دي تعليمة
      // على الشغل الشغال. القرار ممكن يرجع من غير intent خالص (الأرضية)،
      // والحالة دي بتتوجّه هنا كمان — مش مهمة تانية.
      if (running && String(running.status) === 'running') {
        // القرار ممكن يرجع من غير نوع خالص؛ الأرضية المسجّلة هي isCasual —
        // «ازيك» وهو مستني موافقة بتاخد رد كلام، مش إقرار طابور.
        // القرار البنيوي (فيه موافقة مستنية) بيسمّي كل رسالة «طلب» من غير ما
        // يسأل الموديل — فكلام زي «ازيك» كان بياخد إقرار طابور. الأرضية
        // المسجّلة (isCasual) هي اللي بترجّعه كلام لما القرار ماسمّاش نوع بجد.
        const forced = decision.source === 'structural' && !decision.modelIntent;
        let intent = decision.intent || '';
        if ((!intent || forced) && isCasual(text)) intent = 'chat';
        // تصنيف «كلام» على رسالة مش كلام وهو شغال = تعليمة ضاعت. رسالة في
        // مهمة شغالة ومش كلام عادي بتتحول تعليمة على نفس المهمة، مش رد كلام.
        // سؤال بيتسأل (؟) بيفضل كلام وبياخد رد، مش تعليمة على الشغل.
        if (intent === 'chat' && !isCasual(text) && !/[؟?]/.test(text)) intent = 'correct';
        // سؤال عن الشغل الشغال: بيتجاوب من حالة المهمة نفسها، مش إقرار طابور.
        if (intent === 'status') {
          await channels.sendMessage(chatId, statusLine(running));
          return { handled: 'status', taskId: running.id, source: 'model' };
        }
        // تصحيح أو إضافة للطلب الشغال، أو كلمة إيقاف: بتتضاف لنفس المهمة.
        if (intent === 'correct' || intent === 'stop' || intent === 'cancel') {
          const steered = await steerTask(running, text, chatId, role);
          if (steered) return steered;
        } else if (intent !== 'chat') {
          // الموديل مش متاح؟ الأرضية هي اللي قررت، والأرضية مابتفرّقش بين
          // سؤال عن الشغل وطلب جديد. في الحالة دي الرسالة بتتضاف للشغل
          // الشغال — مفيش حاجة بتضيع، ومفيش حاجة بتشتغل بالتوازي، وبيشوف
          // الشغل واقف فين. لما الموديل يقرر، الطابور زي ما هو.
          const modelDecided = decision.source === 'model' || decision.source === 'model_guarded';
          if (!modelDecided) {
            const steered = await steerTask(running, text, chatId, role);
            if (steered) {
              await channels.sendMessage(chatId, statusLine(running));
              return { handled: 'steered', taskId: running.id, degraded: true };
            }
          }
          // طلب جديد بجد: بيستنى دوره. الرد الفوري الأول — الحاجة الوحيدة
          // اللي اتوعد بيها — وبعدين الصف. أي غلط في الصف مبيبلعش الرد.
          const qState = busyState(chatId, running);
          await channels.sendMessage(chatId, qState === 'approval'
            ? copy.chat.queuedAck({ request: text, state: 'approval' })
            : copy.chat.queuedBehind(running.id, text));
          try {
            if (!queuedRequests.has(String(chatId))) queuedRequests.set(String(chatId), []);
            queuedRequests.get(String(chatId)).push({ chatId, text, userId: user.id, conversationId: conversation.id, casual: false, decision, role, chat });
          } catch (err) {
            logger.error('queue push failed', err.stack || err.message);
          }
          return { handled: 'queued', taskId: running.id };
        }
      }
    }

    // بوابة المهمة: القرار هو اللي بيقول الرسالة دي شغل ولا كلام. الكلام مالوش
    // صف مهمة، ولا reporter، ولا أودت task.created. قبل كده كل رسالة بتوصل هنا
    // كانت بتعمل صف مهمة — «تمام» و«ازيك» بقوا مهام، وهو ده اللي بيشتكي منه.
    // خبر وحش مستثنى: القرار بيتحول لكلام بالقصد، والرد عليه محتاج المسار
    // الكامل مش سطر كلام عادي. القاعدة أمان، مش تفضيل.
    // سؤال حالة ومفيش شغل شغال: الحقيقة إن مفيش حاجة شغالة، مش مهمة جديدة
    // هدفها السؤال نفسه.
    // الحالة ومفيش شغل شغال: بنرد بالحقيقة بس لو الرسالة سؤال حالة بجد حسب
    // الأرضية المسجّلة (looksLikeStatusQuestion). القرار لوحده مش كفاية —
    // كان بيسحب رسايل عادية ويجاوبها «مفيش حاجة شغالة» بدل رد الموديل.
    if (decision.intent === 'chat' && decision.kind !== 'bad_news') {
      await replyChat({ chatId, text, conversationId: conversation.id, chat, role });
      return { handled: 'chat', source: decision.source };
    }

    // مهمة جديدة: بتشتغل على طول، جنب أي شغل شغال في الشات.
    // «كلام ولا شغل» ده قرار، والقرار اللي أخده فوق هو اللي بيقول: الوكيل بياخد
    // الأدوات إلا لما القرار يقول إن الرسالة مش محتاجة فعل (intent = chat).
    // قبل كده كان تخمين كلمات (isCasual) بيشيل الأدوات من تحت الموديل حتى لو
    // القرار نفسه قال إن الرسالة طلب — الموديل بيشوف والسلاح مش في إيده.
    // isCasual فضلت أرضية لما القرار يرجع من غير نوع خالص (مسار من غير موديل)،
    // وهي معلّمة كده في guards.
    const casual = decision.intent ? decision.intent === 'chat' : isCasual(text);
    runTask({ chatId, text, userId: user.id, conversationId: conversation.id, casual, decision, chat })
      .catch((err) => logger.error('task failed (async)', err.stack || err.message));
    return { handled: 'task' };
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

  // رد على كلام: نداء واحد بالتاريخ، من غير أدوات ومن غير صف مهمة. الرد
  // بيتسجل في المحادثة والتكلفة زي أي رد — اللي مش بيتعمل هو المهمة.
  async function replyChat({ chatId, text, conversationId, chat = null, role = audience.ROLES.OWNER }) {
    let history = [];
    try {
      const recent = conversations.messages(chatId, 41);
      history = windowHistory(recent.slice(0, Math.max(0, recent.length - 1)));
    } catch (err) { logger.debug('chat history load failed', err.message); }
    // الرد العادي كمان بيشوف سجل الشغل: «خلصت؟» و«علمت الموقع ولا لسه؟» غالبًا
    // كلام مش مهمة، وكانوا بيتجاوبوا من آخر ٢٠ رسالة مقصوصة — يعني البوت
    // بينسى شغل عمله بنفسه قبلها بدقايق.
    // سجل الشغل لصاحب الحساب بس: عضو الجروب مش من حقه يشوف شغل صاحب الحساب.
    let work = null;
    if (role !== audience.ROLES.GUEST) {
      try { work = workLog(db, { chatId }); } catch (err) { logger.debug('work log failed', err.message); }
    }
    let said = '';
    try {
      if (provider && typeof provider.chat === 'function') {
        const res = await provider.chat({
          messages: [
            { role: 'system', content: buildChatPrompt({ chat, role }) },
            ...history,
            ...(work ? [{ role: 'system', content: work }] : []),
            { role: 'user', content: text }
          ],
          tools: [], maxTokens: 300, temperature: 0.4
        });
        if (cost && res && res.usage) cost.record({ usage: res.usage, model: config.model && config.model.name });
        said = res && res.message ? String(res.message.content || '').trim() : '';
      }
    } catch (err) {
      logger.warn('رد الكلام وقع — بنقول حقيقة إننا مش قادرين: ' + err.message);
    }
    const leaked = looksLikeInstructionDump(said || '');
    if (leaked.leaked) logger.warn('handler: رد كلام فيه تعليمات داخلية — اتبدل بسطر محايد (' + leaked.reason + ')');
    const reply = leaked.leaked ? NEUTRAL : (said || copy.chat.gotIt);
    try { conversations.addMessage({ conversationId, chatId, role: 'assistant', content: reply }); } catch (_) {}
    await channels.sendMessage(chatId, reply);
    return reply;
  }

  // عضو في جروب مش صاحب الحساب: كلام وأدوات قراءة آمنة وبس.
  // المسار ده مقفول بالقصد: مش بيعدي على الأوامر ولا الموافقات ولا الشغل
  // المستني رد ولا الأسئلة المعلّقة ولا إيقاف الشغل. كل دي بتتحكم في شغل صاحب
  // الحساب، ومينفعش عضو في الجروب يوقف شغله أو يجاوب على سؤاله.
  async function handleGuest({ chatId, fromId, text, channel, displayName, username }) {
    if (!text) {
      await channels.sendMessage(chatId, copy.chat.emptyMessage);
      return { handled: 'empty', role: audience.ROLES.GUEST };
    }
    const user = conversations.ensureUser({ externalId: fromId, username, firstName: displayName, channel });
    const conversation = conversations.openConversation({ chatId, userId: user.id, title: text.slice(0, 60) });
    conversations.addMessage({ conversationId: conversation.id, chatId, role: 'user', content: text });
    if (text.startsWith('/')) {
      await channels.sendMessage(chatId, copy.chat.guestCommands);
      return { handled: 'guest_command', role: audience.ROLES.GUEST };
    }
    try {
      db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
        [null, 'guest', 'guest.message', `${channel} ${fromId}: ${text.slice(0, 120)}`, now()]);
    } catch (_) {}
    runTask({ chatId, text, userId: user.id, conversationId: conversation.id, role: audience.ROLES.GUEST })
      .catch((err) => logger.error('guest task failed', err.stack || err.message));
    return { handled: 'guest_task', role: audience.ROLES.GUEST };
  }

  async function runTask({ chatId, text, userId, conversationId, casual = false, decision = null, role = audience.ROLES.OWNER, chat = null }) {
    await channels.sendChatAction(chatId, 'typing');
    // رسالة حالة واحدة للمهمة دي. كل خطوة بتعدّلها، والرد النهائي بيروح لوحده
    // في الآخر، فالمخرج النهائي رسالة واحدة.
    const reporter = progress.begin(chatId);
    // آخر الرسايل قبل الحالية. القطع مش هنا: النافذة بدرجات في ai/context
    // (الأحدث مساحته أكبر، والأقدم بيتقصّر)، والسجل بيجي من قاعدة البيانات.
    let history = [];
    try {
      const recent = conversations.messages(chatId, 41);
      history = recent.slice(0, Math.max(0, recent.length - 1))
        .map((m) => ({ role: m.role, content: String(m.content || '') }))
        .filter((m) => m.content);
    } catch (err) { logger.debug('history load failed', err.message); }
    const task = tasks.create({
      chatId, userId, conversationId, objective: text,
      // العضو في الجروب تصريحه صفر: الأدوات اللي معاه كلها قراءة، وأي حاجة
      // أعلى من كده مش بتوصل له من الأصل (الحصر في security/audience).
      grantLevel: role === audience.ROLES.GUEST ? 0 : config.permissions.defaultGrant,
      audience: role,
      maxMinutes: config.limits.maxMinutes
    });
    approvals.audit(task.id, 'task.created', text.slice(0, 300), role === audience.ROLES.GUEST ? 'guest' : 'owner');
    activeReporters.set(task.id, { chatId, reporter, objective: text });
    if (!chatTasks.has(chatId)) chatTasks.set(chatId, new Set());
    chatTasks.get(chatId).add(task.id);
    lastTaskStarted.set(chatId, task.id);
    logger.info(`مهمة #${task.id} بدأت corr=${logsafe.corr(chatId)}`);
    logsafe.textLine(logger, `مهمة #${task.id} نصها: ${text.slice(0, 80)}`);

    try {
      const taskStartedAt = now();
      const res = await agent.run({ task, chatId, userText: text, history, reporter, casual, chat });
      // لو الموديل ما كتبش نقطة الكلام بنفسه، بنكتب سطر محايد بيقول الحقيقة:
      // آخر حاجة صاحبك طلبها، منسوبة له. مش تخمين للي كان مهم.
      // «كلام ختامي»: نوع الرسالة من الموديل (intent=chat) هو اللي بيقول إنها
      // مش طلب يستاهل سطر متابعة؛ والليستة أرضية لو مفيش قرار.
      const closing = decision ? decision.intent === 'chat' : CLOSING_WORDS.test(text.trim());
      // المتابعة والحلقات المفتوحة بتاعة صاحب الحساب: شغل العضو في الجروب
      // مبيعملش له سطر متابعة ولا حلقة تفضل معلّقة عليه.
      if (role !== audience.ROLES.GUEST && resume && text && !closing) {
        try {
          const row = resume.get(chatId);
          const modelWrote = row && row.updated_at && row.updated_at >= taskStartedAt;
          if (!modelWrote) {
            resume.save({ chatId, line: `آخر حاجة كنا فيها: ${String(text).slice(0, 200)}`, worth: true, bucket: 'normal' });
          }
        } catch (_) {}
      }
      // مهمة وقفت في النص (وقت/حد أدوات/حد صرف) = حلقة مفتوحة، مش نهاية.
      if (role !== audience.ROLES.GUEST && loops && res && (res.status === 'paused' || res.status === 'blocked')) {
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
        // طلب مستني دوره في نفس الشات بيخلي الرد يحتاج علامة زي مهمة جديدة:
        // آخر حاجة كتبها كانت الطلب المستني، مش اللي الرد ده بيجاوب عليه.
        const waiting = (queuedRequests.get(String(chatId)) || []).length > 0;
        const newer = waiting || Number(lastTaskStarted.get(chatId)) > Number(task.id);
        const out = newer ? `(رد على: «${String(text).slice(0, 60)}»)\n${reply}` : reply;
        conversations.addMessage({ conversationId, chatId, role: 'assistant', content: out });
        // سطر الملفات: المهمة اللي بعدها مابتشوفش استدعاءات الأدوات، فالسطر
        // ده هو اللي بيقولها إن الملف اتكتب واتبعت — حتى لو الرد كان طويل
        // ومقصوص في التاريخ.
        try {
          const artifacts = require('../services/artifacts');
          const made = artifacts.list(task.id);
          const line = made.length ? artifacts.line(task.id, made) : null;
          if (line) conversations.addMessage({ conversationId, chatId, role: 'assistant', content: line });
          artifacts.clear(task.id);
        } catch (err) { logger.debug('artifacts line failed: ' + err.message); }
        await reporter.finish(out);
      }
    } catch (err) {
      logger.error('task failed', task.id, err.stack || err.message);
      tasks.recordError({ taskId: task.id, toolName: 'agent', method: 'run', error: err.message, errorClass: 'unknown' });
      tasks.setStatus(task.id, 'failed', { last_error: String(err.message).slice(0, 300) });
      await reporter.finish(copy.chat.taskFailed(err.message));
    } finally {
      activeReporters.delete(task.id);
      const live = chatTasks.get(chatId);
      if (live) {
        live.delete(task.id);
        if (!live.size) chatTasks.delete(chatId);
      }
      control.clear(task.id);
      // التنضيف في نهاية المهمة نفسها: مهمة بتخلص من غير ما توصل لسطر الرد
      // كانت بتسيب مدخلاتها في الذاكرة لعمر العملية.
      try { require('../services/artifacts').clear(task.id); } catch (_) {}
      // طلب كان مستني الدور: بيبدأ دلوقتي، واحد ورا التاني في نفس الشات.
      const queue = queuedRequests.get(String(chatId));
      if (queue && queue.length) {
        const next = queue.shift();
        if (!queue.length) queuedRequests.delete(String(chatId));
        Promise.resolve().then(() => runTask(next)).catch((err) => logger.error('queued task failed', err.message));
      }
    }
  }

  // steerTask مكشوف للاختبار بس: مسار الرسايل اليوم مابيوصلش له بدور غير
  // المالك (handleInbound بيقفل العضو في سطر ٢٤١ قبل الفرع ده)، فالفحص هنا
  // دفاع في العمق على حدود التصريح — وبيتختبر على طول عشان مايعفّنش.
  return { handleInbound, runTask, activeReporters, steerTask };
}

module.exports = { createHandler, pickPendingAsk };
