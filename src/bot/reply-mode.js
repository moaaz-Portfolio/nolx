'use strict';
// قرار الرد: قبل ما البوت يكتب حرف، بيتقرر واحد من تلاتة:
//   text     كلام
//   react    رياكت إيموجي بس، من غير جملة
//   silence  مفيش أي حاجة
//
// القرار للموديل: الرسالة وحالة الشات بيروحوا في طلب صغير، والموديل بيرجع
// JSON فيه القرار والسبب. الكود مش بيحفظ قايمة كلمات تربط رسالة برد — الكود
// بس بيحمي الحاجات اللي مينفعش تتقال بالطريقة الغلط.
//
// الأرضية (floor) حتمية وبتمسك في حالة واحدة بس: الموديل مش موجود، أو الطلب
// فشل/اتأخر/رجّع كلام مش مفهوم. الأرضية مش القرار، هي الحد الأدنى. وعلى أي
// فشل، صاحبك بيوصله كلام — السكوت والرياكت مش نتيجة فشل أبدًا.
const copy = require('./copy');
const { TASK_WORDS, isMistake, looksLikeStatusQuestion } = require('../ai/guards');

// الإيموجي المسموح للبوتات على تليجرام، من توثيق Bot API الحالي:
// setMessageReaction → ReactionTypeEmoji، ٧٣ إيموجي (اتقرأ من
// core.telegram.org/bots/api النهاردة ٢٠ ديسمبر ٢٠٢٦). أي إيموجي برّه الليستة
// بيترفض من تليجرام، فالقرار مش بينطق غير اللي موجود فيها.
const ALLOWED_REACTIONS = [
  '❤', '👍', '👎', '🔥', '🥰', '👏', '😁', '🤔', '🤯', '😱', '🤬', '😢', '🎉', '🤩', '🤮', '💩',
  '🙏', '👌', '🕊', '🤡', '🥱', '🥴', '😍', '🐳', '❤‍🔥', '🌚', '🌭', '💯', '🤣', '⚡', '🍌', '🏆',
  '💔', '🤨', '😐', '🍓', '🍾', '💋', '🖕', '😈', '😴', '😭', '🤓', '👻', '👨‍💻', '👀', '🎃', '🙈',
  '😇', '😨', '🤝', '✍', '🤗', '🫡', '🎅', '🎄', '☃', '💅', '🤪', '🗿', '🆒', '💘', '🙉', '🦄',
  '😘', '💊', '🙊', '😎', '👾', '🤷‍♂', '🤷', '🤷‍♀', '😡'
];

// اللي بنقوله للموديل يختار منه. قصير بالقصد (البرومبت بيتحاسب عليه كل رسالة)،
// وأي إيموجي بيرجعه برّه الـ٧٣ بيترفض كقرار غلط.
const SHORTLIST = ['👍', '🙏', '❤', '👌', '🫡', '🎉'];

// نفس التأكيد مرتين ورا بعض = تكرار. الرياكت التاني مش بيضيف حاجة.
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------- إشارات الرسالة

const QUESTION_MARK = /[؟?]/;
const QUESTION_WORD = /(^|\s)(ايه|إيه|ليه|لي?ه|فين|امتى|إمتى|ازاي|إزاي|كام|هل|مين|يعني ايه|ايه ده|إيه ده)(\s|$)/i;

const REQUEST = /(ابعت|بعت|هات|جيب|نزّل|نزل|حمّل|حمل|اعمل|أعمل|اعملي|سجّل|سجل|احجز|لخّص|لخص|ترجم|اشرح|اكتب|راجع|قارن|حلّل|حلل|افتح|شوف|شوفلي|وريني|قولّي|قوليلي|عايز اعرف|عايز أعرف|محتاج|معلومات عن|رابط|لينك|طريقة|خطوات|احسب|خطة|تقرير|ايميل|إيميل|رسالة ل|ابحث|بحث|دور على|جرّب|جرب|اختبر|ظبط|رتب|فكرني|نفّذ|نفذ|اصلح|صلح|غيّر|غير|بدّل|بدل|ضيف|شيل|امسح|ادفع|كلّم|كلم|اسأل|لاقي|يعمل|تعمل|يعملي|خليه|خليها|عايزك|محتاجك|ممكن|ينفع|لازم|search|find|book|order|download|summar|test|fix|check|help me)/i;

// خبر وحش أو شكوى. ده بيتمنع على مسار الموديل كمان، مش في الأرضية بس.
const BAD_PHRASES = /(مش شغال|مش شغالة|مش راضي|مش راضية|مش عارف|مش عارفة|مش قادر|مش قادرة|مش لاقي|مش لاقية|مش مبسوط|مش نافع|مفيش فايدة|مفيش فايده|مش عاجبني)/i;
const AR = '[\\u0600-\\u06FF]';
const BAD_WORDS = new RegExp(
  `(?<!${AR})(وقع|وقّع|باظ|باظت|بوظت|فشل|فشلت|خرب|اتلغى|اتلغت|مضايق|زعلان|زعلت|تعبان|خسرت|خسارة|مشكلة|مشكله|غلط|مردتش|مبتعرفش|error|failed|crash|broken)(?!${AR})`,
  'i'
);

const THANKS = /(شكرا|شكرًا|شكراً|متشكر|ميرسي|تسلم|ربنا يكرمك|جزاك الله|thanks|thank you|thx)/i;
const PRAISE = /(حلو|حلوة|جميل|جميلة|عجبني|عجبتني|روش|تحفة|برافو|ممتاز|جامد|nice|great|love it|awesome)/i;
const GREETING = /^(ازيك|إزيك|ازاي الحال|عامل ايه|عاملة ايه|صباح الخير|صباح النور|مساء الخير|مساء النور|هاي|hi|hello|hey|سلام|السلام عليكم)/i;
const CONTINUE = /(^|\s)(استمر|إستمر|كمل|كمّل|كملها|continue|go on)(\s|$)/i;

const FILLER_PHRASES = [
  'زي ما انت عايز', 'زي ما انت عاوز', 'اللي تشوفه', 'يبقى كده', 'كده تمام', 'لا سيبه',
  'مش مهم', 'خلاص كده', 'متفقين', 'اتفقنا', 'براحتك', 'زي ما تحب', 'على فكرة', 'لا يهم'
];
const FILLER_WORDS = [
  'تمام', 'ماشي', 'خلاص', 'اوك', 'اوكي', 'أوكي', 'أوك', 'ok', 'okay', 'حاضر', 'ابشر',
  'تم', 'done', 'سيبه', 'عادي', 'كده', 'يبقى', 'لا', 'لأ', 'اه', 'أه', 'ايوه', 'أيوه',
  'اكيد', 'أكيد', 'no', 'yes', 'يا', 'نولكس', 'بوت', 'شكرا', 'شكرًا', 'شكراً'
];

const EMOJI_ANY = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2764}]/u;
const HAS_LETTER = /[\u0600-\u06FFa-zA-Z0-9]/;

function normalize(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

// الرسالة ناقص الحشو: بنشيل عبارات التأكيد والعلامات والإيموجي، وبعدين نشوف
// فاضل كلام حقيقي ولا لأ.
function leftover(text) {
  let t = ` ${String(text || '').toLowerCase()} `;
  for (const p of FILLER_PHRASES) t = t.split(p).join(' ');
  t = t.replace(/[.,!…،؛:"'“”()\-–—*_]/g, ' ').replace(/[؟?]/g, ' ');
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2764}]/gu, ' ');
  return t.split(/\s+/).filter(Boolean).filter((w) => !FILLER_WORDS.includes(w));
}

function emojiOnly(text) {
  const t = normalize(text);
  return !!t && !HAS_LETTER.test(t) && EMOJI_ANY.test(t);
}

function signals(text) {
  const t = normalize(text);
  const rest = leftover(t);
  return {
    text: t,
    rest,
    words: rest.length,
    command: t.startsWith('/'),
    question: QUESTION_MARK.test(t) || QUESTION_WORD.test(t),
    request: REQUEST.test(t) || TASK_WORDS.test(t),
    badNews: BAD_PHRASES.test(t) || BAD_WORDS.test(t),
    thanks: THANKS.test(t),
    praise: PRAISE.test(t),
    greeting: GREETING.test(t),
    continue: CONTINUE.test(t),
    emojiOnly: emojiOnly(t),
    fillerOnly: rest.length === 0
  };
}

// سحب الطلب: فعل إلغاء أو نسيان (+ مفعوله). قاعدة واحدة على الفعل، مش جدول
// عبارات: «انسى كله»، «بص كنسل»، «الغي الطلب». وحارس isMistake الموجود
// (بالغلط / متجاهل / انسى الموضوع) بيتقرا هنا كمان بدل ما نضيف عبارات جديدة.
// أرضية السحب بس (مطابقة كلمات). القرار الحقيقي intent=withdraw من الموديل؛
// دي بتمسك لما الموديل يقع أو ميتسألش، وبتتسجل في اللوج زي باقي الأرضية.
const WITHDRAW_FLOOR = /(^|\s)(انسى|انسي|أنسى|إنسى|كنسل|كانسل|الغي|ألغي|إلغي|بطل|بطّل)(\s|$)/i;

function isWithdraw(text) {
  const t = normalize(text);
  return isMistake(t) || WITHDRAW_FLOOR.test(t);
}

// المهمة اللي «استمر» معناها كمّلها: موجودة، ومش شغالة، ومش خلصت ولا اتلغت.
// دي الحقيقة البنيوية اللي القرار بيتاخد منها — مش الكلمة.
const RESUMABLE_STATUSES = ['paused', 'interrupted', 'blocked', 'waiting', 'waiting_on_user', 'failed', 'queued'];

// الأرضية بس: مطابقة كلمات للإيقاف والإلغاء. مش القرار — القرار intent من
// الموديل، وده بيمسك لما الموديل يقع/يتأخر/يرجّع نوع ناقص، وبيتسجل في اللوج.
const STOP_FLOOR = /^(وقف|وقفي|بس|كفاية|كفايه|بلاش|إلغاء|الغاء|stop|enough|cancel)$/i;
// بلا g: نفس التعبير بيتفحص بـtest في كذا مكان، و/g بيحرّك lastIndex فيخلّي
// الفحص يفشل مرة ويصح مرة على نفس النص.
const CANCEL_FLOOR_PHRASE = /(لأ\s*خلاص|لا\s*خلاص|مش\s*عايز(ه)?(\s*خلاص)?|سيبه|سيبها|بطّل|بطل|قفلها|مش\s*محتاج(ه)?|الغيه|الغيها)/i;
const CANCEL_FLOOR_ALL = new RegExp(CANCEL_FLOOR_PHRASE.source, 'gi');

// الإيقاف: فعل إيقاف، والرسالة كلها إيقاف (مفيش كلام كتير حواليه).
function stopFloor(text) {
  const s = signals(text);
  if (!s.words && STOP_FLOOR.test(s.text)) return true;
  if (!STOP_FLOOR.test(s.text) && !s.text.split(/\s+/).some((w) => STOP_FLOOR.test(w))) return false;
  const rest = leftover(s.text.split(/\s+/).filter((w) => !STOP_FLOOR.test(w)).join(' '));
  return rest.length <= 2;
}

// الإلغاء: عبارة إلغاء، والرسالة كلها إلغاء — «مش عايز أتكلم في الموضوع ده»
// فيها كلام كتير حوالين العبارة، فمش إلغاء طلب.
function cancelFloor(text) {
  const t = normalize(text);
  if (!CANCEL_FLOOR_PHRASE.test(t)) return false;
  const rest = leftover(t.replace(CANCEL_FLOOR_ALL, ' '));
  return rest.length <= 1;
}

// «استمر» أو «كمل» لوحدهم: كلام عن الشغل الحالي، مش طلب جديد.
function isContinueDirective(text) {
  const s = signals(text);
  return s.continue && !s.request && !s.question;
}

// ---------------------------------------------------------------- الأرضية (الموديل مش موجود)

// القرار الحتمي. ده مش المنتج — ده اللي بيمسك لما الموديل يقع.
function floor({ text, state = {} } = {}) {
  const s = signals(text);
  const waiting = state.waiting || null;
  const running = !!state.running;
  // مهمة موجودة وواقفة (مش شغالة ومش خلصت): دي الحقيقة اللي بتخلي «استمر»
  // قرار، مش تخمين على الكلمة.
  const parked = !!state.parked;
  // مهمة ملغية: مش «مفيش حاجة» — فيه حاجة، بس هو لغاها. القرار بتاعه هو،
  // فالبوت بيقول الحقيقة ويعرض يرجّعها، ومش بيرجّعها لوحده.
  const cancelled = !!state.cancelled;
  // عرض مفتوح (رجّع الشغل اللي اتلغى؟): أيوه منه بتفتحه.
  const offer = state.offer || null;
  const last = state.lastReaction || null;

  const make = (mode, kind, why, intent = 'chat', extra = {}) => ({
    mode, kind, why, intent, emoji: extra.emoji || null, fallbackText: extra.fallbackText || null
  });

  const reactOnce = (kind, emoji, fallbackText = null, intent = 'chat') => {
    const same = last && last.kind === kind && Number.isFinite(Number(last.at))
      && Date.now() - Number(last.at) < DUPLICATE_WINDOW_MS;
    if (same) return make('silence', kind, `already_${kind}`, intent);
    return make('react', kind, kind, intent, { emoji, fallbackText });
  };

  if (!s.text) return make('text', 'empty', 'empty', 'chat');
  if (s.command) return make('text', 'command', 'command', 'request');
  // موافقة مستنية وكلامه فيه رفض/إلغاء = سحب الطلب (أرضية؛ الموديل بيقرر في
  // المسار العادي، والنتيجة نفسها).
  if (waiting === 'approval' && CANCEL_FLOOR_PHRASE.test(s.text)) return make('text', 'withdraw', 'withdraw:approval', 'withdraw');
  if (waiting) return make('text', 'answer', `answer:${waiting}`, 'request');
  // إيقاف/إلغاء: بس لو فيه حاجة شغالة أو قابلة للإلغاء — «وقف» في كلام
  // عادي مش إيقاف لحاجة مش موجودة.
  if (state.running && stopFloor(s.text)) return make('text', 'stop', 'stop', 'stop');
  if (state.cancellable && cancelFloor(s.text)) return make('text', 'cancel', 'cancel', 'cancel');
  // سحب الطلب قبل أي حاجة تانية: الطلب اللي اتسحب مش طلب جديد.
  if (isWithdraw(s.text)) return make('text', 'withdraw', 'withdraw', 'withdraw');
  if (s.badNews) return make('text', 'bad_news', 'bad_news', 'chat');
  if (looksLikeStatusQuestion(s.text)) return make('text', 'status', 'status', 'status');
  if (s.question || s.request) return make('text', 'work', s.question ? 'question' : 'request', 'request');
  if (s.continue) {
    if (running) return reactOnce('continue_running', '👌', null, 'continue');
    // فيه مهمة واقفة فعلاً (الحقيقة البنيوية): «استمر» معناها كمّل من نفس
    // المكان. مفيش مهمة واقفة: مفيش حاجة تتكمل، فالحقيقة في سطر.
    if (parked) return make('text', 'continue_resume', 'continue_resume', 'continue');
    if (cancelled) return make('text', 'continue_cancelled', 'continue_cancelled', 'continue');
    return make('text', 'continue_nothing', 'continue_nothing', 'continue');
  }
  if (s.emojiOnly) return make('silence', 'emoji_only', 'emoji_only', 'chat');
  if (s.thanks) return reactOnce('thanks', '🙏', copy.chat.thanksBack);
  // عرض مفتوح + موافقة صريحة (مش شكر ولا مدح) = رجّع الشغل اللي اتلغى.
  if (offer && s.fillerOnly) return make('text', 'continue_restore', 'continue_restore', 'continue');
  if (s.fillerOnly) return reactOnce('ack', '🫡');
  if (s.praise && s.words <= 2) return reactOnce('praise', '❤');
  if (s.greeting) return make('text', 'greeting', 'greeting', 'chat');
  // الافتراضي في الأرضية «شغل»، مش «كلام»: قياس على ٢٣٣ رسالة من رسايله
  // الحقيقية لقى ١٠٨ خلاف بين الأرضية وطبقة العربي، ٩٥ منهم شغل فعلاً. الأرضية
  // لما تفترض «كلام» طلب حقيقي بياخد رد كلام ومفيش حاجة بتتنفذ؛ لما تفترض
  // «شغل» رسالة كلام بتاخد صف مهمة زيادة ورد غريب — والاتنين مش زي بعض.
  // ده افتراضي الأرضية بس: القرار من الموديل، والمسار العادي مبيعملش مهمة
  // على كلام لأنه بيقرا intent=chat قبل ما يوصل هنا.
  return make('text', 'other', 'default', 'request');
}

// ---------------------------------------------------------------- الموديل

const SYSTEM = [
  'انت بتقرر شكل الرد على رسالة صاحب البوت قبل ما حد يرد عليه. اختار واحد بس:',
  'text = فيه كلام يستحق يتقال (سؤال، طلب، خبر، توضيح، اعتذار).',
  'react = الرسالة مجرد تأكيد أو شكر أو مدح، والرد المناسب إيموجي من غير كلام.',
  'silence = مفيش أي حاجة تتقال (إيموجي لوحده، أو تكرار لكلام اتقال).',
  'قواعد صارمة: خبر وحش أو شكوى أو غلط أو خسارة = text دايمًا، ومفيش رياكت على وجع.',
  'لو فيه أي شك، اختار text. ولو الشات مستني قرار منه، اختار text.',
  'وكمان صنّف الرسالة نفسها: intent واحد من chat | request | status | continue | correct | withdraw | confused | data.',
  'لو فيه سؤال مستني رد منه: حدّد pending = answer لو الرسالة دي رد على السؤال، أو pending = new لو دي حاجة تانية خالص. لو مش متأكد، answer.',
  'intent = confused: الرسالة معناها إنه مش فاهم. الرد يعيد الشرح بكلام أبسط وأقصر، ومينفعش تسأله «تقصد إيه».',
  'intent = status: الشات فيه شغل شغال، والرسالة بتسأل عنه — بيحصل إيه دلوقتي، وصلت لفين، أكمل ولا لأ، إيه اللي اتعمل لحد دلوقتي. دي سؤال عن حالة الشغل الشغال، مش طلب جديد ومش تعليمة عليه.',
  'intent = withdraw: بيسحب طلب قاله أو بيلغي حاجة، مش طلب جديد.',
  'intent = stop: بيطلب توقف الشغل اللي شغال دلوقتي («وقف الشغل»، «بلاش تكمل»، «كفاية كده»). تعديل أو تعليمة على شغل شغال («حمّل الملفات وابعتها»، «زوّد كذا») مش stop — ده correct أو request، والشغل بيكمّل بيها.',
  'intent = cancel: بيلغي طلب أو شغل هو طلبه («لأ خلاص مش عايزه»، «سيبه»). التعبير عن عدم رغبته في الكلام في موضوع مش cancel.',
  `لو react: emoji من دول بس: ${SHORTLIST.join(' ')}`,
  'رد بـJSON في سطر واحد بس، من غير أي كلام تاني: {"intent":"request","answer":"text","emoji":"","pending":"","why":"سبب قصير"}'
].join('\n');

// سؤال واحد صغير وقت ما فيه موافقة مستنية: الرسالة دي سحب للطلب ولا لأ؟
// مش قرار كامل — عشان مفيش خطر إن الرسالة تتحول مهمة جديدة.
const WITHDRAW_SYSTEM = [
  'فيه طلب موافقة مستني رد صاحب البوت.',
  'السؤال الوحيد: الرسالة دي سحب للطلب (هو مش عايزه يتنفذ)، ولا كلام/إجابة عادية؟',
  'السحب معناه إنه بيسحب الطلب نفسه. «لأ» أو «سيبه» أو «بلاش» سحب؛ «تمام» أو سؤال سحب مش.',
  'رد بـJSON بس في سطر واحد: {"withdraw":true} أو {"withdraw":false}'
].join('\n');

function withdrawMessages(text) {
  return [{ role: 'system', content: WITHDRAW_SYSTEM }, { role: 'user', content: `الرسالة: «${normalize(text).slice(0, 300)}»` }];
}

function parseWithdraw(content) {
  const raw = String(content == null ? '' : content).trim();
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj = null;
  try { obj = JSON.parse(m[0]); } catch (_) { return null; }
  if (!obj || typeof obj.withdraw !== 'boolean') return null;
  return obj.withdraw;
}

function buildMessages(text, state = {}) {
  const lines = [`الرسالة: «${normalize(text).slice(0, 500)}»`];
  if (state.offer) lines.push('فيه عرض مفتوح: شغل اتلغى وقولت له تحب أرجّعه. لو ردّه معناه أيوه، intent = continue.');
  if (state.waiting) lines.push(`الشات: فيه ${state.waiting === 'approval' ? 'موافقة' : 'سؤال'} مستني رد منه — دي مش تأكيد.`);
  if (state.pendingQuestion) {
    lines.push(`السؤال المستني: «${String(state.pendingQuestion.text || '').slice(0, 200)}». لو الرسالة دي مش رد عليه، pending = new.`);
  }
  if (state.running) lines.push('الشات: فيه شغل شغال دلوقتي.');
  if (state.lastReaction && state.lastReaction.kind) lines.push(`آخر رياكت: ${state.lastReaction.kind} (${Math.round((Date.now() - Number(state.lastReaction.at || 0)) / 60000)} دقيقة).`);
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: lines.join('\n') }];
}

// تصنيف الرسالة: نفس النداء بيرجّع كمان إيه نوع الرسالة، عشان مايبقاش فيه
// نداءين موديل على الرسالة الواحدة (واحد للنوع وواحد للرد).
const INTENTS = ['chat', 'request', 'status', 'continue', 'correct', 'withdraw', 'confused', 'stop', 'cancel', 'data'];

// JSON من رد الموديل، من غير ما نصدّق شكله. أي حاجة مش مفهومة = مفيش قرار.
function parseDecision(content) {
  const raw = String(content == null ? '' : content).trim();
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj = null;
  try { obj = JSON.parse(m[0]); } catch (_) { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const answerRaw = String(obj.mode || obj.answer || '').trim().toLowerCase();
  // بنقبل الاسمين: react/silence (الداخلي) و reaction/silent (الاسم المشترك مع
  // راوتر النوع)، عشان نداء واحد يخدم الاتنين.
  const answer = { text: 'text', react: 'react', reaction: 'react', silence: 'silence', silent: 'silence' }[answerRaw];
  if (!answer) return null;
  // مفيش intent ≠ chat: النوع الغايب بيرجع null، والقرار بياخد نوع الأرضية.
  // «الموديل قال chat» و«الموديل مقالش» مش نفس الحاجة.
  const rawIntent = String(obj.intent || '').trim().toLowerCase();
  const intent = INTENTS.includes(rawIntent) ? rawIntent : null;
  const why = String(obj.why || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  // قرار السؤال المفتوح: رد ولا طلب جديد. أي قيمة تانية = مفيش قرار (الأرضية
  // بتقرر، وساعتها الافتراضي إنها رد — نفس السلوك القديم، ومعلّم كاحتياطي).
  const pendingRaw = String(obj.pending || '').trim().toLowerCase();
  const pendingReply = { answer: 'answer', new: 'new', 'new_request': 'new' }[pendingRaw] || null;
  if (answer !== 'react') return { intent, mode: answer, emoji: null, why, pendingReply };
  const emoji = String(obj.emoji || '').trim();
  if (!ALLOWED_REACTIONS.includes(emoji)) return null;
  return { intent, mode: answer, emoji, why, pendingReply };
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`قرار الرد اتأخر أكتر من ${ms}ms`)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// قناة مش بتدعم الرياكت: القرار بينزل لكلام بدل رياكت بيضيع.
function applyCapability(d, text, state = {}) {
  if (!d || d.mode !== 'react' || state.reactions !== false) return d;
  const line = signals(text).thanks ? copy.chat.thanksBack : copy.chat.gotIt;
  return { ...d, mode: 'text', emoji: null, why: `${d.why}+no_reaction_support`, fallbackText: line, say: line };
}

// الفشل مبيتحولش لسكوت ولا لرياكت: بيتحول لكلام. الأرضية بتقول نوع الكلام،
// والسطر اللي بيتقال بيتحدد من نوع الرسالة.
function speakOnFailure(decision, text) {
  const s = signals(text);
  // الأرضية قالت كلام (طلب، سؤال، خبر): القرار كلام عادي، والمسار بيكمل زي ما
  // هو — المهمة بتتنفذ والوكيل بيرد. الفشل مش بيقطع الشغل.
  if (decision && decision.mode === 'text') {
    return {
      mode: 'text', kind: decision.kind, why: `${decision.why}+failure`,
      intent: decision.intent || (s.request || s.question ? 'request' : 'chat'),
      emoji: null, fallbackText: null, say: null
    };
  }
  // الأرضية قالت رياكت أو سكوت: الرسالة دي مش طلب، فالفشل بيتحول لكلمة واحدة.
  const line = (decision && decision.fallbackText)
    ? decision.fallbackText
    : (s.thanks ? copy.chat.thanksBack : copy.chat.gotIt);
  return {
    mode: 'text', kind: decision ? decision.kind : 'other', why: `${decision ? decision.why : 'no_floor'}+failure`,
    intent: (decision && decision.intent) || (s.request || s.question ? 'request' : 'chat'),
    emoji: null, fallbackText: line, say: line
  };
}

// القرار النهائي: الموديل بيقرر، والأرضية بتمسك لو وقع.
// بيرجع { mode, kind, why, emoji, fallbackText, source, ms }.
async function decideReply({ text, state = {}, provider = null, cost = null, logger = null, timeoutMs = 8000 } = {}) {
  const started = Date.now();
  const base = floor({ text, state });
  // كل قرار بيعدي من هنا: القدرة، وسطر الكلام لو القرار كلام.
  const finish = (d, source) => {
    let out = { ...applyCapability(d, text, state) };
    // مفيش نوع من اللي قرر = نوع الأرضية، مش chat بالافتراضي. (الترتيب مهم:
    // نوع null جاي من القرار مينفعش يمسح نوع الأرضية.)
    out = { ...out, intent: out.intent || base.intent || null };
    // answer هو نفس mode — الاسم المشترك مع راوتر النوع (نداء واحد للاتنين).
    out = { ...out, answer: out.mode };
    if (out.mode === 'text' && !out.say) {
      if (out.kind === 'continue_nothing') out = { ...out, say: copy.chat.continueNothing };
      else if (out.fallbackText) out = { ...out, say: out.fallbackText };
    }
    return { ...out, source, ms: Date.now() - started };
  };
  const done = finish;
  // الفشل مبيبقاش صامت أبدًا: السبب بيتكتب في اللوج دايمًا، وبيرجع في
  // source/why على القرار، فمستحيل قرار الموديل وقرار الأرضية يبانوا زي بعض.
  const failed = (why, err) => {
    if (logger) logger.warn(`قرار الرد وقع (${why}) — الأرضية قررت${err ? ': ' + err.message : ''}`);
    return finish(speakOnFailure(base, text), why);
  };

  // موافقة مستنية: مفيش قرار يتاخد، الرد هو نفسه القرار.
  // سؤال مستني مختلف: الرسالة ممكن تكون رد، وممكن تكون حاجة تانية خالص —
  // ده قرار معناه، فالموديل بيقرره (والأرضية بترجع لـ«رد» لو الموديل وقع).
  if (state.waiting === 'approval') {
    // موافقة مستنية: بنسأل الموديل سؤال واحد صغير (سحب ولا لأ)، مش قرار كامل —
    // عشان الرسالة متتحولش مهمة جديدة. الأرضية هي اللي بتمسك لو الموديل وقع.
    const answer = () => finish({ mode: 'text', kind: 'answer', why: `structural:${state.waiting}`, intent: 'request', emoji: null, fallbackText: null }, 'structural');
    const withdraw = (why, source) => finish({ ...base, mode: 'text', kind: 'withdraw', intent: 'withdraw', why }, source);
    if (!provider || typeof provider.chat !== 'function') {
      return base.intent === 'withdraw' ? withdraw('floor:withdraw', 'structural') : answer();
    }
    let res = null;
    try {
      res = await withTimeout(provider.chat({ messages: withdrawMessages(text), maxTokens: 128, temperature: 0, thinking: false }), timeoutMs);
    } catch (err) {
      if (logger) logger.warn(`سؤال السحب وقع (${err.message}) — الأرضية قررت`);
      return base.intent === 'withdraw' ? withdraw('floor:withdraw+error', 'structural') : answer();
    }
    try {
      if (cost && res && res.usage) cost.record({ kind: 'withdraw_decision', model: provider.modelName || null, usage: res.usage });
    } catch (_) {}
    const content = res && res.message ? res.message.content : '';
    const said = parseWithdraw(content);
    if (said === null) {
      if (logger) logger.warn('سؤال السحب رجّع رد مش مفهوم — الأرضية قررت');
      return base.intent === 'withdraw' ? withdraw('floor:withdraw+invalid', 'structural') : answer();
    }
    return said ? withdraw('model:withdraw', 'structural') : answer();
  }
  if (!provider || typeof provider.chat !== 'function') return failed('no_model', null);

  let res = null;
  try {
    // ٦٠ توكن مكانتش كفاية لموديل بيفكر الأول: التفكير بيطلع من نفس الميزانية،
    // فالموديل بيرجع نص فاضي بـfinish_reason=length، والقرار بيقع للأرضية من
    // غير ما حد ياخد باله. ٥١٢ بتسيب مساحة للتفكير + الـJSON الصغير (حوالي
    // ٣٠ توكن). الرد الفاضي ليه سبب لوحده تحت، مش «كلام مش مفهوم».
    res = await withTimeout(provider.chat({ messages: buildMessages(text, state), maxTokens: 512, temperature: 0, thinking: false }), timeoutMs);
  } catch (err) {
    return failed(err && /اتأخر/.test(String(err.message)) ? 'timeout' : 'error', err);
  }
  // تكلفة القرار بتتسجل زي أي طلب تاني — وإلا الفاتورة دي بتبقى غير مرئية.
  try {
    if (cost && res && res.usage) cost.record({ kind: 'reply_decision', model: provider.modelName || null, usage: res.usage });
  } catch (_) {}

  // رد فاضي = مفيش قرار، بسبب واضح يتسجل بدل ما يبان زي رد مش مفهوم.
  const content = res && res.message ? res.message.content : '';
  if (!String(content == null ? '' : content).trim()) return failed('empty_reply', null);

  const parsed = parseDecision(content);
  if (!parsed) return failed('invalid', null);

  // قاعدة أمان مش تفضيل: خبر وحش مبياخدش رياكت ولا سكوت، حتى لو الموديل قال كده.
  if (signals(text).badNews && parsed.mode !== 'text') {
    if (logger) logger.warn(`قرار الرد: الموديل قال ${parsed.mode} على خبر وحش — اتحول لكلام`);
    return done({ mode: 'text', kind: 'bad_news', why: `guarded:${parsed.mode}`, emoji: null, fallbackText: null }, 'model_guarded');
  }

  // «استمر»: القرار بيتاخد من الحقيقة البنيوية، مش من الكلمة.
  // فيه مهمة واقفة = كمّل. مفيش = مفيش حاجة تتكمل، فكلام. وفي الحالتين
  // رياكت أو سكوت بيسيبوا المهمة واقفة، فبيتحولوا كلام.
  if (isContinueDirective(text) && !state.running && parsed.mode !== 'text') {
    const kind = state.parked ? 'continue_resume' : 'continue_nothing';
    if (logger) logger.warn(`قرار الرد: الموديل قال ${parsed.mode} على «استمر» — اتحول لكلام (${kind})`);
    return done({ mode: 'text', kind, why: `guarded:${parsed.mode}`, emoji: null, fallbackText: null }, 'model_guarded');
  }

  // إيقاف/إلغاء: القرار من الموديل، والتصرف في المعالج (بنيوي: فيه شغل
  // شغال ولا لأ). الرد نفسه كلام قصير بيقول إيه اللي وقف.
  if (parsed.intent === 'stop' || parsed.intent === 'cancel') {
    return done({ mode: 'text', kind: parsed.intent, intent: parsed.intent, why: `model:${parsed.intent}`, emoji: null, fallbackText: null }, 'model');
  }

  // عرض مفتوح وردّه معناه «أيوه»: بنرجّع الشغل بدل ما نبني مهمة جديدة.
  if (state.offer && ['continue', 'correct'].includes(parsed.intent)) {
    return done({ mode: 'text', kind: 'continue_restore', why: `offer:${parsed.intent}`, emoji: null, fallbackText: null }, 'model');
  }

  return done({ ...parsed, kind: parsed.mode === 'react' ? 'model' : parsed.mode, fallbackText: null }, 'model');
}

module.exports = {
  decideReply, floor, signals, isContinueDirective, stopFloor, cancelFloor, STOP_FLOOR, CANCEL_FLOOR_PHRASE, WITHDRAW_FLOOR, isWithdraw, parseWithdraw, parseDecision, buildMessages, SYSTEM, INTENTS, RESUMABLE_STATUSES,
  ALLOWED_REACTIONS, SHORTLIST, DUPLICATE_WINDOW_MS
};
