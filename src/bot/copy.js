'use strict';
// كل كلمة البوت بيقولها لصاحبه من هنا، ومفيش نص للمخاطبة مكتوب في أي ملف تاني.
//
// القاعدتين اللي الاختبار بيفحصهم على كل سطر في الملف ده:
//   ١) مخاطبة مباشرة: "انت"، مفيش "صاحبك" ولا "المستخدم" ولا كلام عنه بصيغة الغائب.
//   ٢) من غير لغة داخلية: مفيش أسماء أدوات، ولا أرقام مهام، ولا حالات إنجليزي،
//      ولا درجات خطر، ولا نص من تعليمات الموديل.
// اللي بيشرح أدوات أو تكلفة (أوامر /tools و/cost) متعلّم بـmeta: true، لأنه
// هو نفسه اللي طلبه، ولسه مكتوب بكلام مفهوم.

const pct = (n) => `${Math.round(Number(n) || 0)}%`;

// جمع عربي بسيط للأعداد اللي بتظهر في الكلام (دقايق، خطوات...)
const count = (n, one, two, few) => {
  const v = Number(n) || 0;
  if (v === 1) return one;
  if (v === 2) return two;
  if (v >= 3 && v <= 10) return `${v} ${few}`;
  return `${v} ${one}`;
};

// الطبقة اللي قررت، بكلام مفهوم لصاحب البوت: الأجزاء المكشوفة (NudeNet) ولا
// الصورة كلها (موديل التصنيف). أسماء الفئات الإنجليزية مش بتطلع للناس.
const LAYER_AR = { parts: 'الأجزاء المكشوفة', whole: 'الصورة كلها' };
const WHY_AR = { porn: 'إباحي', 'sexual-sum': 'مجموع الإشارات الجنسية', sexy: 'مثير', hentai: 'هنتاي' };
const decidedBy = (reasons) => {
  const r = Array.isArray(reasons) ? reasons[0] : null;
  if (!r || !r.layer) return '';
  const layer = LAYER_AR[r.layer] || '';
  if (!layer) return '';
  const why = WHY_AR[r.why] || '';
  const sc = r.score != null && Number.isFinite(Number(r.score)) ? ` ${Number(r.score).toFixed(2)}` : '';
  const inside = why && sc ? `${why}${sc}` : (why || sc.trim());
  return `الطبقة اللي قررت: ${layer}${inside ? ` (${inside})` : ''}.`;
};

// مفاتيح الوسائط اللي بتظهر في كارت الموافقة، بالعربي
const ARG_LABELS = {
  to: 'لـ', subject: 'الموضوع', body: 'النص', amount: 'المبلغ', url: 'الرابط',
  command: 'الأمر', filename: 'الملف', path: 'المسار', text: 'النص', query: 'البحث عن',
  message: 'الرسالة', site: 'الموقع', prompt: 'الطلب', goal: 'الهدف', key: 'الاسم'
};

const HELP = [
  'الأوامر:',
  '/start — بداية',
  '/help — الأوامر دي',
  '/status — أنا شغال على إيه دلوقتي',
  '/new — نبدأ صفحة جديدة',
  '/stop — وقف الشغل الحالي (وكمان الشغل في الخلفية)',
  '/jobs — الشغل اللي شغال في الخلفية دلوقتي',
  '/unstick — افصل أي حاجة عالقة',
  '/resume — كمّل مهمة وقفت',
  '/history — آخر الطلبات',
  '/memory — اللي فاكره عنك',
  '/clear — امسح سياق الكلام',
  '/tools — الأدوات اللي معايا',
  '/cost — الاستهلاك',
  '',
  'ابعت طلبك عادي وأنا هنفذه. لو محتاج موافقتك على حاجة، هسألك الأول.'
].join('\n');

// ---------------------------------------------------------------- المحادثة
// اسم النوع بالكلام العادي. القيمة نفسها مش بتظهر هنا أبداً.
const KIND_WORDS = {
  'private-key': 'مفتاح خاص',
  'telegram-token': 'توكن بوت',
  'github-token': 'توكن GitHub',
  'api-key': 'مفتاح API',
  'stripe-key': 'مفتاح دفع',
  'google-key': 'مفتاح Google',
  'aws-key': 'مفتاح AWS',
  'slack-token': 'توكن Slack',
  jwt: 'توكن دخول',
  'labeled-secret': 'كلمة سر',
  'card-number': 'رقم كارت'
};
const kindWord = (kind) => KIND_WORDS[kind] || 'حاجة سرية';

const chat = {
  emptyMessage: 'مش وصلني نص. ابعته تاني، ولو معاك ملف ابعته في نفس الرسالة.',
  unknownCommand: (cmd) => `مش عارف الأمر "${cmd}". دي الأوامر اللي معايا:\n${HELP}`,
  commandFailed: 'الأمر ده وقع وأنا بنفذه. جربه تاني بعد شوية.',
  stopped: 'وقفتها.',
  // تعليمة وسط الشغل: بنقول إنها انضافت لنفس المهمة، عشان يعرف إن الرسالة
  // وصلت والشغل مكمّل — مش تأكيد استلام فاضي.
  steered: () => 'ضفتها للشغل اللي شغال عليه دلوقتي. هكمّل بيها.',
  // طلب جديد بجد والشغل شغال: بياخد دوره، وبيتبعت رد فوري يقول كده.
  // الطلب بيتقال بالاسم: رسالتين مختلفتين مالهمش نفس الرد بالظبط.
  queuedBehind: (id, request = '') => `${request ? `وصلني «${String(request).slice(0, 80)}». ` : ''}هبدأه لما أخلص اللي شغال عليه دلوقتي.`,
  // رسالة وصلت في نفس لحظة الوقف: بتتقال عشان ماتضيعش في السكوت.
  steerAfterStop: (n) => `و${n} رسالة وصلت بعد ما وقفت الشغل، فماتنفذتش. لو لسه محتاجها ابعتها تاني وأنا أبدأ من الأول.`,
  mistake: 'تمام، مشيت عليها. مفيش حاجة مستنية منك.',
  // رسالة كان فيها سر: بنقول إننا شلناه قبل ما يتسجل، وننصحه يغيّره لو كان
  // حقيقي. مفيش أي جزء من القيمة في الرد.
  approvalWithdrawn: 'قفلت طلب الموافقة ومش هنفذ الأمر. لو غيرت رأيك قولي من الأول.',
  secretRemoved: (kinds = []) => {
    const what = kinds.length ? kinds.map(kindWord).join('، ') : 'حاجة سرية';
    return `شيلت من رسالتك ${what} قبل ما تتسجل. مش هتتحفظ ولا هتتبعت لحد، ولو أي واحدة منها كان سر حقيقي غيّره من مكانه.`;
  },
  answerAck: 'وصلني، بكمّل…',
  accessDenied: 'مش مسموح.',
  // عضو في جروب بيطلب أمر: الأوامر بتتحكم في شغل صاحب الحساب، فمش له.
  guestCommands: 'الأوامر دي لصاحب الحساب. اسألني أي حاجة، أو قولي أدور لك على إيه في النت.',
  // بديل الرياكت لما القناة مش بتدعمه: كلمة واحدة، مش فقرة.
  thanksBack: 'العفو.',
  // لما القرار نفسه يقع: كلمة واحدة، مش سكوت.
  gotIt: 'تمام، وصلني.',
  // «وقف»/«الغي» ومفيش حاجة شغالة: الحقيقة، مش إيقاف لحاجة مش موجودة.
  nothingToStop: 'مفيش حاجة شغالة أوقفها دلوقتي.',
  nothingToCancel: 'مفيش شغل مفتوح ألغيه دلوقتي.',
  // «استمر» وفيه شغل هو لغاه: الحقيقة إنه ملغي، والقرار قراره هو.
  continueCancelled: 'الشغل اللي كان ماشي انت لغيه. تحب أرجّعه؟ قولّي أيوه وأنا أبدأه من جديد.',
  // «استمر» ومفيش شغل واقف: الحقيقة في سطر، مش تأكيد فاضي.
  continueNothing: 'مفيش حاجة واقفة أكملها. لو قصدك نكمل حاجة معينة، قولّي هي إيه.',
  // تأكيد استلام طلب جديد. الحالة بتتقال زي ما هي: شغال، مستني موافقة، أو فاضي.
  queuedAck: ({ request = '', state = 'idle' } = {}) => {
    const said = request ? `«${String(request).slice(0, 80)}»` : 'طلبك';
    if (state === 'approval') return `وصلني ${said}. أنا واقف مستني موافقتك على حاجة، وأول ما تحسمها هبدأ فيه.`;
    if (state === 'running') return `وصلني ${said}. لسه بشتغل على اللي قبله، وأول ما أخلص هبدأ فيه.`;
    if (state === 'paused') return `وصلني ${said}. اللي قبله واقف مش شغال، فهبدأ فيه دلوقتي.`;
    return `وصلني ${said}. مفيش حاجة شغالة، فهبدأ فيه دلوقتي.`;
  },
  statusLine: ({ objective = '', steps = 0, minutes = null, last = '', waiting = false } = {}) => {
    const lines = [`شغال على: ${String(objective).slice(0, 120)}`];
    const bits = [];
    if (steps) bits.push(`خلصت ${steps} خطوة`);
    if (minutes !== null && minutes !== undefined) bits.push(`بقالي ${minutes} دقيقة`);
    if (bits.length) lines.push(bits.join('، ') + '.');
    if (last) lines.push(`آخر حاجة: ${String(last).slice(0, 140)}`);
    if (waiting) lines.push('واقف مستني موافقتك عشان أكمل.');
    return lines.join('\n');
  },
  statusNothing: 'مفيش حاجة شغالة دلوقتي. ابعت طلبك وأنا أبدأ.',
  noNews: 'لسه على نفس الحاجة زي آخر مرة سألت، مفيش جديد. هبعتلك أول ما يبقى فيه.',
  approvalNeedsId: ({ action = 'الحاجة دي', id = 0 } = {}) =>
    `عشان أعمل "${String(action).slice(0, 120)}" محتاج تأكيدك بالرقم، عشان مفيش لبس: اكتب «موافق ${id}».`,
  approvalUnknownId: ({ given = 0, action = 'حاجة', id = 0 } = {}) =>
    `مفيش طلب مستني بالرقم ${given}. اللي مستني ردك دلوقتي: "${String(action).slice(0, 120)}" — رقمه ${id}.`,
  approvalAccepted: 'تمام، ماشي.',
  noPendingApproval: 'مفيش طلب موافقة مستني ردك دلوقتي. لو كنت بتوافق على حاجة، قولّي أعملها وأنا هطلبها منك من جديد.',
  greetingWhileBusy: ({ objective = '', again = false } = {}) => (again
    ? `لسه شغال على «${String(objective).slice(0, 80)}». هبعتلك أول ما أخلص.`
    : `أهلاً. أنا وسط شغل على «${String(objective).slice(0, 80)}» — هخلص وأرد عليك. لو مستعجل، اكتب /stop وأنا أسيب اللي في إيدي.`),
  approvalRefused: 'ماشي، مش هعملها.',
  // موافقة وصلت متأخرة أو لمهمة مش شغالة: القرار الحقيقي إنها متنفذتش،
  // والرد بيقول السبب واللي يعمله، مش «تمام، ماشي».
  approvalNotDecided: ({ id, reason, decision } = {}) => {
    const head = decision === 'no' ? 'مرفوض' : 'موافقتك وصلت بعد ما الطلب ده قفل';
    if (reason === 'expired') return `${head}: وقته خلص قبل ما ترد، فمش هينفذ. لو لسه محتاجه قولي وأنا هطلبه منك تاني.`;
    if (reason === 'task_not_running') return `${head}: الطلب #${id} تابع لمهمة مش شغالة دلوقتي، فمش هينفذ. لو لسه محتاجه قولي وأنا هبدأه من الأول.`;
    return `${head}: الطلب #${id} مش مستني موافقة دلوقتي، فمش هينفذ. لو لسه محتاجه قولي وأنا هطلبه منك تاني.`;
  },
  taskFailed: (reason) => `وقفت في نص الشغل: ${String(reason).slice(0, 200)}\nالشغل محفوظ. اكتب /resume وأنا أكمل من نفس النقطة.`,
  askPrefix: (question) => `❓ ${question}`,
  // فلتر الصور لما ياخد إجراء: القرار والسبب والأرقام والطبقة اللي قررت.
  // ده لصاحب الحساب بس — الشات التاني بياخد سطر عام من غيره أرقام.
  imageFilterAction: ({ action = '', level = '', scores = null, reasons = [], inGroup = false, removed = null } = {}) => {
    const what = action === 'warn'
      ? 'مسحت الصورة دي: خادشة للحياء.'
      : (level === 'nude' ? 'مسحت الصورة دي ومنعتها: فيها أجزاء مكشوفة.' : 'مسحت الصورة دي ومنعتها: الفلتر شافها إباحية.');
    const sc = scores
      ? ` الدرجات: إباحي ${Number(scores.porn || 0).toFixed(2)}، مثير ${Number(scores.sexy || 0).toFixed(2)}، هنتاي ${Number(scores.hentai || 0).toFixed(2)}.`
      : '';
    const layer = decidedBy(reasons);
    // نتيجة المسح من الشات نفسه. «اتشالت» بتتقال بس لما الرسالة اتمسحت فعلًا؛
    // لو البوت مش أدمن أو تليجرام رفض، بنقول الحقيقة.
    const where = inGroup
      ? (removed === true ? ' اتمسحت من الجروب.' : (removed === false ? ' مش قادر أمسحها من الجروب (مش أدمن، أو تليجرام رفض).' : ''))
      : (removed === true ? ' اتمسحت من الشات.' : '');
    return `🚫 ${what}${where}${sc}${layer ? ` ${layer}` : ''}`;
  }
};

// نص بيتبعت للموديل بس (ملحق برسالة صاحبه): مش بيتقال له، وبيسمح بأسماء
// الأدوات لأنه هو اللي محتاجها عشان يشتغل.
const model = {
  // السطر ده هو اللي بيفرق بين «وصلتني صورة» و«مفيش حاجة وصلت»: بيقول للموديل
  // الصورة هي الرسالة ولا الكابشن هو الطلب. من غيره كان بيرد «ابعت النص تاني»
  // على رسالة صورة بس.
  fileSavedPhoto: ({ rel = '', bytes = 0, caption = false } = {}) => (caption
    ? `[الصورة محفوظة عندك في ${rel} (${bytes} بايت). الكابشن اللي فوق هو الطلب — نفّذه. شوف الصورة بـview_image من المسار ده لو محتاج تفاصيل منها.]`
    : `[الصورة دي هي الرسالة: محفوظة عندك في ${rel} (${bytes} بايت). افتحها بـview_image من المسار ده ورد على اللي فيها.]`),
  fileSavedDoc: ({ rel = '', bytes = 0 } = {}) => `[بعتلك ملف، محفوظ عندك في ${rel} (${bytes} بايت). اقراه بـread_file من المسار ده.]`,
  fileTooBig: ({ name = 'الملف', mb = 20 } = {}) => `[الملف ${name} أكبر من ${mb} ميجا، فمش هينفع أستلمه من تليجرام.]`,
  fileDownloadFailed: ({ kind = 'الملف', reason = '' } = {}) => `[${kind} وصل بس التنزيل فشل: ${String(reason).slice(0, 120)}]`,
  // فلتر الصور: الصورة المرفوضة مش بتوصل للموديل خالص، وبتتمسح من القرص.
  imageBlocked: ({ level = '' } = {}) => (level === 'nude'
    ? '[الصورة دي اتقفلت: فيها أجزاء مكشوفة. مسحتها ومش هحللها.]'
    : '[الصورة دي اتقفلت: الفلتر شافها إباحية. مسحتها ومش هحللها.]'),
  imageSuggestive: () => '[الفلتر شاف الصورة دي مثير (مش إباحي) — مسحتها ومش هحللها.]',
  imageSkippedMinor: () => '[الصورة دي في سياق فيه أطفال، فمش بفحصها خالص. مش عملت فيها حاجة.]',
  imageCheckFailed: ({ reason = '' } = {}) => `[فلتر الصور وقع وأنا بفحص الصورة (${String(reason).slice(0, 100)}) — سيبتها تعدي زي ما هي.]`
};

// ---------------------------------------------------------------- الأوامر
const commands = {
  start: 'أهلاً. ابعت طلبك وأنا هنفذه: بحث، قراءة صفحات، متصفح، ملفات، وذاكرة.\n\n' + HELP,
  newPage: 'تمام، صفحة جديدة. ابعت الطلب الجديد.',
  statusNone: 'مفيش شغل شغال دلوقتي. ابعت طلبك وأنا أبدأ.',
  status: ({ objective = '', state = '', steps = 0, toolCalls = 0, failed = 0, since = '', lastOk = '', lastError = '', pending = null, openErrors = 0 } = {}) => {
    const lines = [`شغال على: ${String(objective).slice(0, 200)}`];
    lines.push(`الحالة: ${state}`);
    if (steps || toolCalls) lines.push(`خلصت ${steps} خطوة، و${toolCalls} حاجة اتنفذت${failed ? ` (${failed} وقعت)` : ''}.`);
    if (since) lines.push(`بدأت ${since}`);
    if (lastOk) lines.push(`آخر حاجة نجحت: ${String(lastOk).slice(0, 160)}`);
    if (lastError) lines.push(`آخر حاجة وقفت: ${String(lastError).slice(0, 160)}`);
    if (pending) lines.push(`واقف مستني موافقتك على: ${String(pending).slice(0, 120)}`);
    if (openErrors) lines.push(`فيه ${openErrors} مشكلة لسه محلولة.`);
    return lines.join('\n');
  },
  stopNone: 'مفيش شغل شغال عشان أوقفه.',
  stopDone: 'وقفتها.',
  unstickNone: 'مفيش حاجة عالقة. ابعت طلبك عادي.',
  unstickDone: ({ jobs = 0, tasks = 0, approvals = 0 } = {}) => {
    const bits = [];
    if (jobs) bits.push(`${jobs} شغل`);
    if (tasks) bits.push(`${tasks} مهمة`);
    if (approvals) bits.push(`${approvals} موافقة مستنية`);
    return `فصلت كل حاجة عالقة: ${bits.join('، ')}.\nابعت طلبك من جديد.`;
  },
  resumeNone: 'مفيش مهمة محفوظة أقدر أكملها.',
  resumeRunning: 'لسه شغال عليها. هبعتلك أول ما يخلص.',
  historyNone: 'مفيش طلبات قبل كده.',
  historyHeader: 'آخر الطلبات:',
  historyRow: ({ objective = '', state = '', when = '' } = {}) =>
    `- ${String(objective).slice(0, 80)} — ${state}${when ? `، ${when}` : ''}`,
  memoryEmpty: 'مفيش حاجة محفوظة عنك. قول لي حاجة تحبني أفتكرها وأنا أحفظها.',
  memoryHeader: 'اللي فاكره عنك:',
  cleared: (n) => `مسحت ${n} رسالة من سياق الكلام. اللي فاكره عنك زي ما هو.`,
  toolsNone: 'مفيش أدوات متاحة دلوقتي.',
  toolsHeader: 'الأدوات اللي معايا:',
  toolsRow: ({ name = '', label = '', riskWord = '' } = {}) => `- ${name}: ${label}${riskWord ? ` — ${riskWord}` : ''}`,
  toolsGrant: (n) => `أعلى حاجة مسموحة من غير موافقة: ${n}.`,
  cost: ({ dayReq = 0, dayCost = 0, dayLimit = 0, monthReq = 0, monthCost = 0, monthLimit = 0, egyptian = 0, warning = 0, rows = [] } = {}) => {
    const lines = [
      'الاستهلاك:',
      `النهاردة: ${dayReq} طلب — $${Number(dayCost).toFixed(4)} من حد $${dayLimit}`,
      `الشهر: ${monthReq} طلب — $${Number(monthCost).toFixed(4)} من حد $${monthLimit}`,
      `يعني حوالي ${Number(egyptian).toFixed(2)} ج.م الشهر ده`
    ];
    if (rows.length) {
      lines.push('', 'التفصيل:');
      for (const r of rows) lines.push(`- ${r.label}: ${r.requests} طلب — $${Number(r.cost).toFixed(4)}`);
    }
    if (warning) lines.push('', `⚠️ وصلت ${pct(warning)} من الحد.`);
    return lines.join('\n');
  }
};

// ---------------------------------------------------------------- الموافقات
const approvals = {
  // عنوان الطلب: إيه اللي هيتعمل، وبكلام عادي.
  request: ({ action = '', details = [], riskWord = '', minutes = 3, canButtons = true, risk = 1, id = 0 } = {}) => {
    const lines = ['محتاج موافقتك قبل ما أعملها:', '', String(action).slice(0, 400)];
    if (details.length) {
      lines.push('');
      for (const d of details.slice(0, 4)) lines.push(`• ${String(d).slice(0, 200)}`);
    }
    if (riskWord) lines.push('', riskWord);
    lines.push('', `عندك ${count(minutes, 'دقيقة', 'دقيقتين', 'دقايق')}. لو مردتش، مش هعمل حاجة.`);
    lines.push('');
    if (canButtons) lines.push('دوس ✅ موافق أو ❌ رفض.');
    // فورمات واحد للطلب الواحد: لو الطلب بيطلب الرقم، الطلب نفسه بيقول الرقم
    // في السطرين — قبل كده كان سطر بيقول «موافق» وسطر بعده بيطلب «موافق ٩».
    else if (Number(risk) >= 3) lines.push(`اكتب: موافق ${id} — أو — رفض ${id}. الرقم ده بيخص الطلب ده بالظبط.`);
    else lines.push(`اكتب: موافق ${id} — أو — رفض ${id}.`);
    return lines.join('\n');
  },
  riskWord: (risk) => {
    if (Number(risk) >= 3) return 'ده فعل مش هينفع أرجعه لو حصل.';
    if (Number(risk) === 2) return 'ده بيغيّر حاجة عندك أو في حسابك.';
    return 'ده تغيير محلي ينفع أرجعه.';
  },
  actionFor: ({ name = '', args = {}, description = '' } = {}) => {
    const a = args || {};
    const click = a.text || a.label || a.selector;
    if (name === 'browser_click') return `هدوس على «${String(click || 'الزرار').slice(0, 80)}» في الصفحة`;
    if (name === 'browser_type' || name === 'browser_fill_form') return 'هكتب في خانة في الصفحة';
    if (name === 'run_command') return `هنفذ الأمر: ${String(a.command || '').slice(0, 160)}`;
    if (name === 'run_python') return 'هشغل كود على الجهاز';
    if (name === 'write_file') return `هكتب ملف ${String(a.filename || a.path || '').slice(0, 80)}`;
    if (name === 'site_login') return `هدخل على ${String(a.url || a.site || 'الموقع').slice(0, 80)} بحسابك`;
    if (name === 'schedule_task') return `هجدول: ${String(a.prompt || '').slice(0, 120)}`;
    if (name === 'start_job') return `هبدأ شغل في الخلفية: ${String(a.goal || '').slice(0, 120)}`;
    if (name === 'remember') return `هحفظ معلومة عنك: ${String(a.key || '')}`;
    const first = String(description || '').split('\n')[0].split('—')[0].trim();
    return first ? `${first}` : 'هعمل خطوة في المهمة اللي شغال عليها';
  },
  // تفاصيل قصيرة تحت الفعل: القيمة اللي اتقالت في الفعل نفسه مش بتتكرر
  detailLines: ({ args = {}, action = '' } = {}) => {
    const out = [];
    for (const [k, v] of Object.entries(args || {})) {
      if (v === null || v === undefined || v === '') continue;
      const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (val && String(action).includes(val.slice(0, 40))) continue;
      const label = ARG_LABELS[k];
      out.push(label ? `${label}: ${val.slice(0, 120)}` : val.slice(0, 120));
    }
    return out;
  },
  callbackMissing: 'الطلب ده مش موجود.',
  callbackForeign: 'مش مسموح.',
  callbackDecided: 'الطلب ده اتحسم خلاص.',
  callbackYes: 'تمام.',
  callbackNo: 'ماشي.',
  answeredYes: 'تمام، ماشي.',
  answeredNo: 'ماشي، مش هعملها.'
};

// ---------------------------------------------------------------- الوكيل
const agent = {
  // اسم الأداة بيتحوّل لفعل بالعربي في سطر الحالة، مش اسم إنجليزي في وشه.
  toolStatus: (name) => {
    const map = {
      web_search: 'بدور على المعلومة',
      read_url: 'بقرا الصفحة',
      fetch_url: 'بقرا الصفحة',
      browser_open: 'بفتح الصفحة',
      browser_read: 'بقرا الصفحة',
      browser_snapshot: 'بشوف الصفحة',
      browser_click: 'بدوس في الصفحة',
      browser_type: 'بكتب في الصفحة',
      browser_fill_form: 'بملا الخانات',
      browser_select: 'بختار من الصفحة',
      browser_scroll: 'بتنقل في الصفحة',
      browser_screenshot: 'باخد صورة للصفحة',
      browser_tabs: 'بتنقل بين التابات',
      browser_wait_for: 'بستنى الصفحة',
      browser_expect: 'بتأكد من الصفحة',
      browser_extract: 'بجمع من الصفحة',
      browser_upload: 'برفع ملف',
      browser_close: 'بقفل الصفحة',
      read_file: 'بقرا الملف',
      list_files: 'بشوف الملفات',
      write_file: 'بكتب الملف',
      view_image: 'بشوف الصورة',
      run_command: 'بنفذ الأمر',
      run_python: 'بشغل الكود',
      sysinfo: 'بشوف حالة الجهاز',
      remember: 'بحفظ المعلومة',
      recall: 'براجع اللي فاكره',
      ask_user: 'بستنى ردك',
      plan: 'برتب الخطوات',
      note_resume: 'بسجل وقفت فين',
      note_loop: 'بسجل متابعة',
      close_loop: 'بقفل متابعة',
      schedule_task: 'بظبط الموعد',
      site_login: 'بدخل على الموقع',
      start_job: 'بجهز شغل في الخلفية',
      job_status: 'بشوف الشغل',
      login: 'بدخل على الموقع'
    };
    return map[name] || 'بشتغل على طلبك';
  },
  photoCaption: 'الصورة اللي شفتها',
  documentCaption: 'الملف اللي طلبته',
  modelAuthError: 'الموديل رافض المفتاح. راجع MODEL_API_KEY في ملف الإعدادات، وبعدها ابعت الطلب تاني.',
  modelDown: 'الموديل مش راد دلوقتي. جرب تاني بعد شوية، والشغل اللي فات محفوظ.',
  blockedApproval: ({ reason = 'timeout' } = {}) => {
    if (reason === 'unknown_outcome') return 'الفعل ده كان بدأ قبل كده وما اتأكدش إنه خلص — يعني يمكن يكون حصل فعلاً. مش هعيده لوحدي. قولّي: أعيده، ولا نعتبره خلص؟';
    if (reason === 'denied') return 'ماشي، مش هعملها. وقفت المهمة، ولو غيرت رأيك قولّي.';
    if (reason === 'send_failed') return 'مقدرتش أبعتلك طلب الموافقة، فوقفت قبل ما أعمل أي حاجة. جرب تاني.';
    return 'مردتش على طلب الموافقة، فقفلته ومش هعمل حاجة. لو لسه عايزها، قولّي وأنا أطلبه تاني.';
  },
  pausedTime: ({ minutes = 0 } = {}) => `وقفت مؤقتًا بعد ${minutes} دقيقة شغل. الشغل محفوظ — اكتب /resume وأنا أكمل من مكاني.`,
  pausedBudget: ({ day = 0, month = 0 } = {}) => `وقفت مؤقتًا: وصلنا لحد الصرف المسموح ($${day} في اليوم / $${month} في الشهر). /cost بيوريك التفاصيل.`,
  pausedSteps: 'وقفت مؤقتًا — الشغل طال أكتر من المسموح في المرة الواحدة. الشغل محفوظ، واكتب /resume عشان نكمل.',
  pausedTools: 'وقفت مؤقتًا — عملت خطوات كتير في المرة الواحدة. الشغل محفوظ، واكتب /resume عشان نكمل.',
  neutral: 'معلش، ضاعت مني الصياغة. عيد السؤال وأنا أجاوبك على طول.',
  noSource: 'مفيش مصادر أقدر أتأكد منها، فمش هكتب بحث من دماغي. لو عندك لينك، أو تحب أجرب تاني، قولّي.',
  noEvidence: 'مش قادر أتأكد من الرقم ده من مصدر، ومش هبعته وأنا مش متأكد. عندك لينك؟ أو أجرب تاني؟',
  // الرد فيه كلام صح وكلام مش متأكد منه: بنشيل اللي مش متأكد منه بس.
  cannotConfirm: 'مش قادر أتأكد إن ده حصل فعلاً، فمش هقوله كأنه حصل. تحب أجرب تاني؟',
  noEvidenceClaim: 'مش قادر أتأكد إن ده حصل، ومش هقوله كأنه حصل. تحب أجرب تاني؟',
  cannotConfirmMoney: 'مش قادر أتأكد من السعر ده من مصدر، ومش هبعته وأنا مش متأكد.'
};

// ---------------------------------------------------------------- المتابعة
const nudge = {
  question: ({ summary = '', attempt = 1 } = {}) => (Number(attempt) <= 1
    ? `سألتك: ${String(summary).slice(0, 240)}\nلسه محتاج ردك عشان أكمل.`
    : `لسه مستني ردك على: ${String(summary).slice(0, 240)}`),
  promise: ({ summary = '' } = {}) => `وعدتك إني ${String(summary).slice(0, 240)} — لسه مخلصتوش.`,
  unfinished: ({ summary = '' } = {}) => `فاضل من اللي كنا فيه: ${String(summary).slice(0, 240)}`,
  resume: ({ line = '', attempt = 1 } = {}) => (Number(attempt) <= 1
    ? `آخر حاجة كنا فيها: ${String(line).slice(0, 240)}\nتحب نكمل فيها؟`
    : `لسه فيه حاجة مفتوحة من كلامنا: ${String(line).slice(0, 240)}`)
};

// ---------------------------------------------------------------- الشغل الطويل
const jobs = {
  resultHeader: ({ goal = '' } = {}) => `خلصت: ${String(goal).slice(0, 160)}`,
  resultFile: ({ names = [] } = {}) => `الملف: ${names.slice(0, 3).join('، ')}`,
  resultNoOutput: 'خلص من غير نتيجة أكتبها، ومفيش ملف أبعته.',
  resultFileOnly: 'الناتج في الملف اللي فوق.',
  stopped: ({ goal = '', reason = '' } = {}) => `وقفت في: ${String(goal).slice(0, 160)}\n${String(reason).slice(0, 500)}\n\nرد عليّ هنا وأنا أكمل من نفس النقطة.`,
  // وقف نهائي: مفيش «رد وأنا أكمل»، لأن الشغل مش هيكمل. الرسالة بتقول اللي
  // حصل والحل الوحيد اللي فاضل (يطلبه من جديد).
  // شغل كان مستني رد وقفل من الوقفة: صاحبه لازم يعرف إنه ضاع، مش يسيب ردّه
  // يبدأ من الأول وهو فاكر إن الشغل ماشي.
  parkedClosed: ({ goal = '', why = '' } = {}) =>
    `الشغل «${String(goal).slice(0, 80)}» كان واقف مستني ردك من فترة${why ? ' (' + why + ')' : ''}، فقفلته. رسالتك دي هتتعامل كطلب جديد من الأول. لو عايز الشغل ده تحديدًا يكمل، قولي وأنا أبدأه تاني.`,
  gaveUp: ({ goal = '', reason = '' } = {}) => `وقفت الشغل ده خلاص: ${String(goal).slice(0, 160)}\n${String(reason).slice(0, 400)}\n\nمش هحاول تاني لوحده. لو لسه محتاجه، ابعته من جديد.`,
  approvalDead: 'قفلت الشغل اللي كان مستني موافقة، لأن الموافقة انتهت من غير رد. ابعت الطلب تاني لو لسه محتاجه.',
  waiting: ({ goal = '', why = '' } = {}) => `وقفت في: ${String(goal).slice(0, 140)}\n${String(why).slice(0, 600)}\n\nرد هنا وأنا أكمل. ولو مش عايز نكمل، اكتب /unstick وأنا أقفل الشغل.`,
  channelFallback: ({ label = '' } = {}) => `(مقدرتش أوصل ${label}، بكتبلك هنا)`
};

// ---------------------------------------------------------------- حاجات متفرقة
// أفعال الجروب ومنطق فشلها. المفاتيح دي جاية من عمليات واتساب نفسها
// (أكواد الأخطاء)، والرد بيقول اللي حصل بالعربي من غير ما يقول أي اسم داخلي.
const GROUP_VERBS = {
  kick: 'طرد',
  ban: 'طرد وحظر',
  subject: 'تغيير اسم الجروب',
  description: 'تغيير وصف الجروب',
  photo: 'تغيير صورة الجروب',
  announce: 'قفل الكتابة للأدمن',
  open_group: 'فتح الكتابة للكل',
  approve_join: 'قبول طلب انضمام',
  reject_join: 'رفض طلب انضمام',
  add: 'إضافة عضو',
  invite_link: 'عرض لينك الدعوة',
  join_requests: 'عرض طلبات الانضمام',
  block: 'حظر',
  unblock: 'فك حظر',
  restrict: 'تقييد',
  delete: 'مسح رسالة',
  pin: 'تثبيت رسالة',
  mention: 'منشن',
  warn: 'تحذير',
  warnings: 'عرض التحذيرات',
  reset_warn: 'تصفير التحذيرات',
  revoke: 'تصفير لينك الدعوة',
  revoke_invite: 'تصفير لينك الدعوة'
};

const GROUP_FAILURES = {
  bot_not_admin: 'مش أدمن في الجروب، فمقدرش أنفذ ده. رقّيني أدمن وأنا أنفذه.',
  target_is_admin: 'اللي طلبته أدمن في الجروب، ومش هشيله.',
  target_is_bot: 'ده أنا نفسي.',
  target_is_owner: 'ده رقمك أنت، ومش هعمل ده.',
  target_not_found: 'مش لاقي الشخص ده في الجروب.',
  target_ambiguous: 'فيه أكتر من واحد بالاسم ده، ومش هخمن.',
  unsupported: 'واتساب مش بيسمح بتقييد عضو واحد. أقدر أطرده، أو أخلي الكتابة للأدمن بس.',
  not_connected: 'واتساب مش متصل دلوقتي، فمفيش حاجة اتنفذت.',
  not_group: 'الشات ده مش جروب.',
  bad_target: 'مش واضح مين المقصود، فمفيش حاجة اتنفذت.',
  // واتساب رفض الفعل (403 مثلاً). الجملة دي بتقول إن حاجة اتعملت ولا لأ، لأن
  // الغلط هنا إعلان طرد شخص لسه موجود.
  whatsapp_refused: 'واتساب رفض الطلب، ومفيش حاجة اتعملت. الشخص لسه زي ما هو.'
};

const services = {
  scheduledDone: ({ text = '' } = {}) => (String(text || '').trim() ? String(text) : 'خلصت المهمة المجدولة، ومفيش نتيجة أكتبها.'),
  scheduledFailed: 'المهمة المجدولة وقعت وأنا بنفذها. جرب تاني بعد شوية.',
  // مهمة كانت 'running' وقت ما العملية قفلت: مش هتتنفذ تاني لوحدها (ممكن تكون
  // نفذت فعل بالفعل)، وصاحبها لازم يعرف إنها مكملتش.
  scheduledInterrupted: ({ prompt = '' } = {}) =>
    `المهمة المجدولة «${String(prompt).slice(0, 80)}» كانت شغالة وقت ما البوت قفل، ومكملتش. مش هعيدها لوحدي — ممكن تكون عملت حاجة قبل ما تقف. قولي لو تحب أعيدها.`,
  deployCheckin: ({ what = '', hint = '' } = {}) => `نزل تحديث: ${what}.\nجرّب: ${hint}.\nاشتغل ولا لأ؟`,
  dbCorrupt: [
    'قاعدة البيانات كانت تالفة في التشغيل ده، فبدأت واحدة جديدة نضيفة.',
    'اللي كان جواها مش موجود دلوقتي، ولو حصل تاني هقولك.'
  ].join('\n'),
  secretsScrubbed: [
    'كان فيه رسايل قديمة اتكتب فيها مفاتيح أو كلمات سر، وشيلتها من السجل.',
    'لو أي واحد منها كان سر حقيقي، غيّره من مكانه — التسجيل القديم كان بيتبعت للموديل كل مرة.'
  ].join('\n'),
  whatsappConnected: 'واتساب اتوصل. ابعت رسالتك عادي.',
  whatsappNewDevice: 'واتساب اتوصل، وجهاز جديد اتضاف.',
  pairingCode: ({ code = '', number = '' } = {}) => [
    `كود ربط واتساب: ${code}`,
    '',
    `على الموبايل اللي فيه الرقم ${number}:`,
    'واتساب ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← ربط برقم الهاتف ← اكتب الكود.',
    '',
    'الكود صالح دقايق قليلة. لو انتهى، هبعتلك واحد جديد.'
  ].join('\n'),
  qrBlocked: ({ reason = '' } = {}) => [
    'واتساب محتاج ربط جديد، وكود الربط مشتغلش' + (reason ? ` (${reason})` : '') + '.',
    '',
    'مش هبعتلك صورة QR لأنك طلبت كود. لو عايز تمسح الصورة، فعّل WA_QR_FALLBACK=1.',
    'غير كده استنى التشغيل الجاي وأنا هبعت كود جديد.'
  ].join('\n'),
  whatsappFatal: {
    loggedOut: 'واتساب: الجلسة اتلغت من الموبايل. التشغيل الجاي هيطلع كود ربط جديد.',
    forbidden: 'واتساب: الرقم مرفوض (403)، غالبًا محظور. مش هعيد المحاولة.',
    multideviceMismatch: 'واتساب: مشكلة في الجهاز المرتبط. محتاج ربط جديد.',
    connectionReplaced: 'واتساب: نسخة تانية فتحت بنفس الجلسة، فقفلت القناة.',
    reconnectLimit: 'واتساب: الاتصال بيفصل ورا بعضه، فوقفت المحاولات بدل ما الرقم يتحظر. التشغيل الجاي هيحاول من الأول.',
    pairTimeout: 'واتساب: الكود ماتكتبش في الوقت المحدد، فقفلت القناة. شغلني تاني لما تكون جاهز.'
  },

  // ------------- أوامر الجروب -------------
  // كل سطر هنا بيتقال في الجروب، فمخاطبة مباشرة ومفيش أي لغة داخلية.
  groupConfirmRequest: ({ actions = [], minutes = 2, group = '' } = {}) => {
    const list = actions
      .map((a) => `• ${GROUP_VERBS[a.action] || 'أمر'}${a.target ? ' ' + String(a.target) : ''}`)
      .join('\n');
    return [
      group ? `هعمل ده في «${group}»:` : 'هعمل ده:',
      list,
      '',
      'رد «أيوه» لو ده اللي عايزه، أو «لأ» لو مش عايزه.',
      `لو مردتش في خلال ${count(minutes, 'دقيقة', 'دقيقتين', 'دقايق')}، الطلب بيتلغي لوحده.`
    ].filter((l) => l !== null && l !== undefined).join('\n');
  },
  groupConfirmExpired: 'الطلب اللي كان مستني تأكيد فات وقته واتلغى. اكتب الأمر تاني لو لسه عايزه.',
  groupCancelled: 'تمام، لغيت الطلب. مفيش حاجة اتنفذت.',
  groupCantRead: 'مش فاهم الرسالة دي كأمر. اكتبها أوضح، زي: اطرد محمد.',
  groupNotAnOrder: 'دي مش أمر إداري، فمفيش حاجة هتتنفذ.',
  // لينك الدعوة بيتقال في الشات الخاص بس، ومفيش نسخة منه في الجروب.
  groupInviteLink: ({ link = '' } = {}) => [
    `لينك الدعوة: ${link}`,
    'اللينك ده باب دخول الجروب، فمتبعتوش لحد مش عايزه يدخل.'
  ].join('\n'),
  groupJoinRequests: ({ requests = [] } = {}) => {
    if (!requests.length) return 'مفيش طلبات انضمام مستنية.';
    return ['طلبات الانضمام المستنية:', ...requests.map((r) => `• ${r.number || r.jid || ''}`)].join('\n');
  },
  groupInviteNotSent: () => 'مقدرتش أبعتلك لينك الدعوة في الخاص. مش هبعته هنا؛ جرّب تطلبه تاني.',
  groupInviteSent: ({ hasLink = false } = {}) => (hasLink
    ? 'لينك الدعوة بعته لك في الخاص، مش في الجروب.'
    : 'مقدرتش أجيب لينك الدعوة دلوقتي.'),
  groupWarn: ({ name = '', count = 1, limit = 3 } = {}) => `تحذير لـ ${name} (${count} من ${limit}).`,
  groupWarnRemoved: ({ name = '', count = 3, limit = 3 } = {}) => `${name} وصل ${count} من ${limit} تحذيرات، فطردته.`,
  // سطر الفلتر اللي بيشوفه الجروب كله: القرار بس. مفيش أرقام ولا طبقات —
  // دي لصاحب الحساب في الخاص.
  // السطر ده بيتقال للجروب. «اتشالت» بتتقال بس لما الرسالة اتمسحت فعلًا من
  // الشات؛ لو مش قادرين نمسحها (مش أدمن، أو تليجرام/واتساب رفض) بنقول الحقيقة
  // اللي حصلت: الصورة مش هتتبعت للبوت. كلام غلط في جروب أسوأ من السكوت.
  imageRemovedNotice: ({ name = '', kicked = false, removed = true } = {}) => (kicked
    ? `${name || 'عضو'} خرج من الجروب، وصورته اتشالت — مخالفة قواعد الصور.`
    : (removed
      // اتمسحت والعضو لسه: بنقول الحقيقة الكاملة، مش «اتشالت» بس.
      ? `صورة ${name || 'عضو'} اتشالت، والعضو لسه في الجروب — مخالفة قواعد الصور.`
      : `صورة ${name || 'عضو'} مش هتتبعت للبوت — مخالفة قواعد الصور.`)),
  groupWarnThreshold: ({ name = '', count = 1, limit = 3 } = {}) => `وصل تحذير ${name} للحد (${limit}). أطرده؟ رد «أيوه» أو «لأ».`,
  groupWarnReset: ({ name = '' } = {}) => `صفّرت تحذيرات ${name}. العدّ رجع من الأول.`,
  groupWarnList: ({ rows = [] } = {}) => {
    if (!rows.length) return 'مفيش تحذيرات مسجلة لحد.';
    const lines = rows.map((r) => `• ${r.name || r.number || 'عضو'} — ${r.count}`);
    return ['التحذيرات في الجروب:', ...lines].join('\n');
  },
  // بلاغ الحذف لصاحبه في الخاص: مين، وإيه اللي اتمسح. الحذف نفسه ساكت في
  // الجروب، فمن غير البلاغ ده محدش يعرف إن حاجة اتمسحت.
  // الرقم دايماً مع الاسم: الاسم اللي بيكتبه صاحبه مش دليل هو مين، والرقم هو.
  groupProfanity: ({ from = '', number = '', word = '' } = {}) => {
    const who = from && number && from !== number ? `${from} (${number})` : (from || number || 'حد');
    return `مسحت رسالة من ${who} في الجروب: فيها «${word}».`;
  },
  // سطر واحد في اليوم عن صحة الفلتر. الفشل معناه صور عدّت من غير فحص.
  imageScanDaily: ({ scanned = 0, failed = 0, days = 1 } = {}) => (failed
    ? `فحص الصور (${days} يوم): ${scanned} صورة اتفحصت، و${failed} فحص فشل — يعني ${failed} صورة عدّت من غير فحص.`
    : `فحص الصور (${days} يوم): ${scanned} صورة اتفحصت، ومفيش فحص فشل.`),
  // بلاغ صورة في الجروب. الحذف ساكت في الجروب، والكلام هنا لصاحبه بس —
  // نص من غير الصورة: مين، الدرجات، اللي حصل، والوقت.
  groupImage: ({ from = '', number = '', level = '', action = '', removed = false, scores = null, reasons = [], self = false, inPrivate = false, error = null, at = null } = {}) => {
    const who = self ? 'منك' : `من ${from && number && from !== number ? `${from} (${number})` : (from || number || 'حد')}`;
    // المكان الحقيقي اللي الإجراء حصل فيه: الشات الخاص ولا الجروب. السطر كان
    // بيقول «في الجروب» حتى لما الصورة تكون في شات صاحبه الخاص.
    const place = inPrivate ? 'في الشات الخاص' : 'في الجروب';
    const when = at ? new Date(at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' }) : '';
    const tail = when ? ` — ${when}` : '';
    if (action === 'skip-minor') return `صورة ${who} ${place} — سياق فيه أطفال، مش بفحصها. سيبتها زي ما هي${tail}.`;
    if (error) return `صورة ${who} ${place} — فلتر الصور وقع (${String(error).slice(0, 80)}). سيبتها تعدي${tail}.`;
    const sc = scores
      ? ` الدرجات: إباحي ${Number(scores.porn || 0).toFixed(2)}، مثير ${Number(scores.sexy || 0).toFixed(2)}، هنتاي ${Number(scores.hentai || 0).toFixed(2)}.`
      : '';
    // الطبقة اللي قررت جزء من البلاغ: صاحبه لازم يعرف القرار جه من الأجزاء
    // المكشوفة ولا من الصورة كلها.
    const layer = decidedBy(reasons);
    const extra = `${sc}${layer ? ` ${layer}` : ''}`;
    if (action === 'warn') {
      // في الخاص مفيش مسح على «مثير»: الصورة بتفضل وبتوصل للموديل بملاحظة.
      if (inPrivate) return `صورة ${who} ${place}: خادشة للحياء. سيبتها زي ما هي، والموديل شافها مع ملاحظة إنها مثير.${extra}${tail}`;
      if (removed) return `مسحت صورة ${who} ${place}: خادشة للحياء، وده كان آخر إنذار فاتطرد.${extra}${tail}`;
      return `مسحت صورة ${who} ${place}: خادشة للحياء، وإنذرته في الجروب.${extra}${tail}`;
    }
    // الطرد مش مضمون: أدمن، أو صاحب البوت، أو واتساب رفض. بنقول اللي حصل
    // بالظبط، مش «طردته» وهو لسه في الجروب.
    if (!removed) return `مسحت صورة ${who} ${place}، بس مش قادر أشيله (أدمن، أو واتساب رفض). لسه في الجروب.${extra}${tail}`;
    if (level === 'nude') return `مسحت صورة ${who} ${place} وطردته: فيها أجزاء مكشوفة.${extra}${tail}`;
    return `مسحت صورة ${who} ${place} وطردته: الفلتر شافها إباحية.${extra}${tail}`;
  },
  // الإنذار اللي بيتكتب في الجروب نفسه. مفيش وصف للصورة ولا درجات هنا:
  // الجروب كله بيقرا الرسالة دي.
  groupImageWarning: ({ name = 'العضو' } = {}) => `${name}، الصورة اللي بعتها اتشالت: خادشة للحياء. تكررها = طرد.`,
  groupProfanityOff: () => 'قفلت فلتر الشتيمة في الجروب ده. مش بمسح حاجة ومش ببلغك.',
  groupProfanityOn: () => 'شغّلت فلتر الشتيمة في الجروب ده. اللي فيه شتيمة بيتمسح وبيتبلغلك.',
  groupProfanityStatus: ({ on = true } = {}) => (on ? 'فلتر الشتيمة شغال في الجروب ده.' : 'فلتر الشتيمة مقفول في الجروب ده.'),
  groupNeedClarify: ({ question = '' } = {}) => `محتاج توضيح قبل ما أعمل حاجة: ${question}`,
  // الاحتياطي لما الموديل ما يردش: نفس المعلومات بصيغة ثابتة، ومعلّم إنه احتياطي.
  groupDoneFallback: ({ actions = [] } = {}) => (actions.length
    ? `اتنفذ: ${actions.map((a) => GROUP_VERBS[a] || a).join('، ')}.`
    : 'مفيش حاجة اتنفذت.'),
  groupDone: ({ actions = [] } = {}) => `اتنفذ: ${actions.map((a) => GROUP_VERBS[a] || a).join('، ')}.`,
  groupFailure: ({ code = '', candidates = null } = {}) => {
    const base = GROUP_FAILURES[String(code || '')] || 'مش قادر أنفذ الطلب ده، ومفيش حاجة اتعملت.';
    // اسم بيطابق أكتر من واحد: بنسمّي المرشحين بدل ما نختار واحد منهم.
    if (String(code) !== 'target_ambiguous' || !Array.isArray(candidates) || !candidates.length) return base;
    const lines = candidates.map((c) => `• ${c.name || '(من غير اسم)'} — ${c.number || ''}`.trimEnd());
    return [base, ...lines, 'اكتب رقم اللي تقصده.'].join('\n');
  },
  groupNoSocket: 'واتساب مش متصل دلوقتي، فمفيش حاجة اتنفذت. جرب بعد شوية.',
  groupNoGroup: 'مفيش جروب متسجل في الإعدادات، فمفيش جروب أشتغل فيه.',
  groupWrongChat: 'الأمر ده بيتنفذ من شاتك أنت بس، مش من جوه الجروب.',
  groupManyGroups: ({ groups = [] } = {}) => [
    'فيه أكتر من جروب متسجل، ومحتاج أعرف أنهي واحد:',
    ...groups.map((g) => `• ${g}`),
    '',
    'اكتب اسم الجروب اللي عايزه مع الأمر.'
  ].join('\n')
};

// كل سطر بيوصل لصاحبه، مفلطح: { key, text, meta }. الدالة دي بتستخدمها
// الاختبارات عشان تفحص كل نص مرة واحدة، وأي نص جديد بيتفحص لوحده من غير ما
// حد يفتكر يضيفه في قايمة.
const SAMPLES = {
  'chat.unknownCommand': { cmd: '/xyz' },
  'chat.queuedAck': { request: 'هاتلي ملخص', state: 'running' },
  'chat.steered': {},
  'chat.queuedBehind': { request: 'هاتلي ملخص' },
  'chat.statusLine': { objective: 'بحث', steps: 3, minutes: 4, last: 'فتحت الصفحة', waiting: true },
  'chat.approvalNeedsId': { action: 'أبعت إيميل', id: 12 },
  'chat.approvalUnknownId': { given: 9, action: 'أبعت إيميل', id: 12 },
  'chat.taskFailed': { reason: 'الشبكة قطعت' },
  'chat.fileSavedPhoto': { rel: 'sandbox/a.jpg', bytes: 1200 },
  'chat.fileSavedDoc': { rel: 'sandbox/a.pdf', bytes: 1200 },
  'chat.fileTooBig': { name: 'a.zip', mb: 20 },
  'chat.fileDownloadFailed': { kind: 'الصورة', reason: 'timeout' },
  'chat.imageBlocked': { level: 'porn' },
  'chat.imageSuggestive': {},
  'chat.imageSkippedMinor': {},
  'chat.imageCheckFailed': { reason: 'timeout' },
  'services.imageScanDaily': { scanned: 12, failed: 1, days: 1 },
  'services.groupImage': { from: 'محمد', number: '201000000002', level: 'porn', action: 'kick', scores: { porn: 0.93, sexy: 0.03, hentai: 0.03 }, at: 1766260000000 },
  'services.groupImageWarning': { name: 'محمد' },
  'chat.greetingWhileBusy': { objective: 'بحث' },
  'chat.askPrefix': { question: 'أي حساب؟' },
  'chat.secretRemoved': { kinds: ['telegram-token'] },
  'commands.status': { objective: 'بحث', state: 'شغالة', steps: 3, toolCalls: 4, failed: 1, since: 'من ٣ دقايق', lastOk: 'فتحت الصفحة', lastError: 'الصفحة رفضت', pending: 'أبعت إيميل', openErrors: 1 },
  'commands.unstickDone': { jobs: 1, tasks: 1, approvals: 1 },
  'commands.historyRow': { objective: 'بحث', state: 'خلصت', when: 'من ساعة' },
  'commands.cleared': { n: 3 },
  'commands.toolsRow': { name: 'web_search', label: 'بحث في الويب', riskWord: 'قراءة بس' },
  'commands.toolsGrant': { n: 2 },
  'commands.cost': { dayReq: 3, dayCost: 0.01, dayLimit: 1, monthReq: 9, monthCost: 0.2, monthLimit: 10, egyptian: 9.7, warning: 0.2, rows: [{ label: 'المحادثة', requests: 9, cost: 0.2 }] },
  'approvals.request': { action: 'هدوس على «اشتري» في الصفحة', details: ['المبلغ: 500'], riskWord: 'ده فعل مش هينفع أرجعه لو حصل.', minutes: 3, canButtons: false, risk: 3, id: 7 },
  'approvals.riskWord': { risk: 3 },
  'approvals.actionFor': { name: 'browser_click', args: { text: 'اشتري' }, description: 'ضغط على زرار' },
  'approvals.detailLines': { args: { to: 'a@b.c', amount: 500 }, action: '' },
  'agent.toolStatus': { name: 'web_search' },
  'agent.blockedApproval': { reason: 'timeout' },
  'agent.pausedTime': { minutes: 15 },
  'agent.pausedBudget': { day: 1, month: 10 },
  'nudge.question': { summary: 'أي حساب؟', attempt: 1 },
  'nudge.promise': { summary: 'أبعت التقرير' },
  'nudge.unfinished': { summary: 'ملف القرض' },
  'nudge.resume': { line: 'كنا بنجهز الملف', attempt: 1 },
  'jobs.resultHeader': { goal: 'تقرير' },
  'jobs.resultFile': { names: ['a.md'] },
  'jobs.stopped': { goal: 'تقرير', reason: 'النت مقطوع' },
  'jobs.waiting': { goal: 'تقرير', why: 'محتاج كود' },
  'jobs.channelFallback': { label: 'واتساب' },
  'services.scheduledDone': { text: 'خلصت' },
  'services.groupConfirmRequest': { actions: [{ action: 'kick', target: 'محمد' }], minutes: 2 },
  'services.groupDone': { actions: ['kick', 'mention'] },
  'services.groupDoneFallback': { actions: ['kick'] },
  'services.groupProfanity': { from: 'محمد', number: '201000000002', word: 'كلب' },
  'services.groupProfanityOff': {},
  'services.groupProfanityOn': {},
  'services.groupProfanityStatus': { on: false },
  'services.groupNeedClarify': { question: 'أطرده ولا أحظره؟' },
  'services.groupInviteLink': { link: 'https://chat.whatsapp.com/XXXX' },
  'services.groupInviteSent': { hasLink: true },
  'services.groupInviteNotSent': {},
  'services.groupJoinRequests': { requests: [{ number: '201000000007' }] },
  'services.groupWarn': { name: 'محمد', count: 1, limit: 3 },
  'services.groupWarnThreshold': { name: 'محمد', count: 3, limit: 3 },
  'services.groupWarnRemoved': { name: 'محمد', count: 3, limit: 3 },
  'services.groupWarnReset': { name: 'محمد' },
  'services.groupWarnList': { rows: [{ name: 'محمد', number: '2010', count: 2 }] },
  'services.groupFailure': { code: 'target_is_admin', action: 'kick' },
  'services.groupManyGroups': { groups: ['جروب العيلة'] },
  'services.deployCheckin': { what: 'بيحفظ حالته', hint: 'ابعتله طلب' },
  'services.pairingCode': { code: 'ABCD-EFGH', number: '2010' },
  'services.qrBlocked': { reason: 'الكود فشل' }
};

function __all() {
  const out = [];
  const walk = (node, path) => {
    if (typeof node === 'string') { out.push({ key: path, text: node }); return; }
    if (typeof node === 'function') {
      const sample = SAMPLES[path] || {};
      let text;
      try { text = String(node(sample)); } catch (err) { text = ''; }
      out.push({ key: path, text });
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k);
    }
  };
  walk({ HELP, chat, commands, approvals, agent, nudge, jobs, services }, '');
  // الأوامر اللي بتشرح الأدوات والتكلفة بيتكلم عنها هو نفسه، فمسموح فيها
  // أسماء أدوات وأرقام — بس لسه ممنوع فيها صيغة الغائب وتعليمات الموديل.
  return out.map((r) => ({ ...r, meta: /^(commands\.tools|commands\.cost)/.test(r.key) }));
}

module.exports = { HELP, chat, model, commands, approvals, agent, nudge, jobs, services, __all };
