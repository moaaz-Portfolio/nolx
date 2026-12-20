'use strict';
// طبقة العربي: تطبيع النص، وصلة نتايج البحث، وسحب الرسالة، والأرضية الاحتياطية
// لقرار النية.
//
// **مهم**: قرار "الرسالة دي شغل ولا كلام" في المنتج مش من هنا. الموديل هو اللي
// بيقرره في نفس النداء اللي بيرد بيه (شوف src/ai/prompts.js وsrc/ai/agent.js):
// الأدوات متاحة دايماً، ولو الرسالة كلام بيرد سطر من غير أداة. مفيش قايمة كلمات
// بتقرر معنى رسالة في المسار العادي.
//
// اللي هنا حاجتين مختلفين:
//   1) تطبيع ومطابقة (normalize/tokens/scoreResult/relevant): مسألة نص، مش معنى.
//      بتقارن كلمات الطلب بكلمات الصفحة، ومش بتقرر إيه اللي صاحبه عايزه.
//   2) fallbackIntent + retraction: **الأرضية** لما مفيش موديل خالص (المفتاح غلط،
//      المزود واقع، أو مسار مش بيتنادى فيه الموديل زي "كلام وسط شغل"). دي قايمة
//      كلمات بتخمّن المعنى، وبتتسمى كده في الكود عشان محدش يحسبها المنتج. لما
//      الموديل يرجع، الأرضية دي بتتشال.

// ------------------------------------------------------------------ التطبيع

// أرقام عربية وفارسية -> لاتينية، عشان "١٠" و"10" يتقارنوا.
const AR_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
const DIGIT_MAP = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

function toLatinDigits(text) {
  return String(text == null ? '' : text).replace(AR_DIGITS, (d) => {
    if (DIGIT_MAP[d] !== undefined) return DIGIT_MAP[d];
    return String(d.charCodeAt(0) - 0x06F0);
  });
}

// تطبيع واحد لكل حاجة: تشكيل وتطويل، همزات، ألف مقصورة، تاء مربوطة، حروف مكررة
// (لاااا -> لا)، ومسافات. اللي بيتطبع هنا هو اللي بيتقارن في كل مكان تاني.
function normalize(text) {
  let t = toLatinDigits(String(text == null ? '' : text)).toLowerCase();
  t = t.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '');
  t = t.replace(/[\u0623\u0625\u0622\u0671\u0672\u0673]/g, '\u0627');
  t = t.replace(/[\u0649\u0626]/g, '\u064A');
  t = t.replace(/[\u0629\u06C0]/g, '\u0647');
  t = t.replace(/\u0624/g, '\u0648');
  // حرف واحد متكرر تلات مرات أو أكتر = حرف واحد. "لاااا" و"هههههه" بيتقروا صح،
  // و"الله" (لام مضعّفة مرتين) بتفضل زي ما هي.
  t = t.replace(/(.)\1{2,}/g, '$1');
  t = t.replace(/[^\p{L}\p{N}\s:/?=&._%#@+-]/gu, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

function tokens(text) {
  return normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function hasArabic(text) {
  return /[\u0600-\u06FF]/.test(String(text == null ? '' : text));
}

// ------------------------------------------------------------------- الكلمات

const set = (arr) => new Set(arr.map((w) => normalize(w)));

// أفعال الأمر اللي بيستخدمها كل يوم: مصري وعربي فصحى. دي مش قايمة رسايل، دي
// أفعال. أي رسالة شكلها أمر وبتتقرا من الشكل حتى لو الفعل مش هنا.
const IMPERATIVES = set([
  'شيل', 'نضف', 'نظف', 'ظبط', 'ضبط', 'روح', 'راح', 'كلم', 'جرب', 'افتح', 'فتح',
  'اكتب', 'كتب', 'اعمل', 'عمل', 'ابعت', 'بعت', 'هات', 'جيب', 'سيب', 'خد', 'حط',
  'شوف', 'بص', 'قول', 'رجع', 'نزل', 'طلع', 'اقفل', 'قفل', 'امسح', 'مسح', 'امحي',
  'غير', 'بدل', 'زود', 'قلل', 'رتب', 'نظم', 'وصل', 'فصل', 'شغل', 'صور', 'سجل',
  'احسب', 'حسب', 'لخص', 'ترجم', 'اشرح', 'راجع', 'قارن', 'حلل', 'دور', 'ابحث',
  'بحث', 'حول', 'ادفع', 'دفع', 'اسال', 'جاوب', 'اختار', 'اختر', 'حاول', 'كمل',
  'اكمل', 'ابدا', 'استني', 'ركز', 'اقرا', 'اسمع', 'فكر', 'ذاكر', 'اتعلم', 'صلح',
  'ركب', 'فك', 'اشتري', 'احجز', 'ارفع', 'حمل', 'دوس', 'اضغط', 'اسحب', 'ساعدني',
  'ساعدنى', 'ريفرش', 'افصل', 'احفظ', 'انضف', 'اتفضل', 'خدني', 'وديني', 'بلغني',
  'بلغ', 'اعلن', 'اتصل', 'بصلي', 'وريني', 'قوليلي', 'شوفلي', 'هاتلي', 'بعتلي',
  'سجللي', 'ظبطلي', 'اعملي', 'جبلي', 'سيبلي', 'دورلي', 'ابعتلي', 'حطلي',
  'نضفلي', 'قفللي', 'غيرلي', 'صلحلي', 'رجعلي', 'وصلني', 'نبهني', 'فكرني',
  'افتكرني', 'ذكرني', 'قارنلي', 'لخصلي', 'اقرالي', 'اشرحلي', 'ترجملي', 'احسبلي',
  'جربلي', 'كلمني', 'شغلها', 'شغله', 'شيلها', 'امسحها', 'افتحلي', 'ابعتله'
]);

// اللواحق اللي بتتعلق بالفعل: ظبط+لي، كلم+ه، وريني.
const CLITICS = ['لي', 'لى', 'لها', 'له', 'لهم', 'هم', 'ها', 'ني', 'نى', 'نا', 'ه', 'ك'];

// طلبات فيها نفس معنى الأمر بس مش بصيغة الأمر.
const REQUEST_FRAMES = set([
  'ممكن', 'لو', 'سمحت', 'ياريت', 'عايز', 'عاوز', 'عايزه', 'عاوزه', 'محتاج',
  'محتاجه', 'نفسي', 'تحب', 'تقدر', 'ينفع', 'عايزك', 'عاوزك', 'محتاجك',
  'خليني', 'خلينا', 'ممكنلي', 'بتقدر', 'هتقدر'
]);

// طلب بالإنجليزي. الرسالة اللي بتطلب شغل مش بتتحول كلام عادي لأنها إنجليزي.
const ENGLISH_TASK = set([
  'search', 'find', 'book', 'order', 'download', 'upload', 'summarize',
  'summarise', 'translate', 'explain', 'write', 'compare', 'analyze',
  'analyse', 'open', 'check', 'send', 'buy', 'call', 'look', 'get', 'show',
  'tell', 'fix', 'install', 'run', 'make', 'create', 'plan', 'calculate',
  'review', 'read', 'build', 'update', 'delete', 'remove', 'track', 'price',
  'cost', 'how', 'what', 'where', 'when', 'which', 'who', 'why'
]);

// سؤال = طلب معلومة، مش كلام عادي.
const QUESTION_WORDS = set([
  'ايه', 'ايش', 'فين', 'امتي', 'امتى', 'ازاي', 'ازاى', 'ليه', 'ليش', 'كام',
  'بكام', 'مين', 'هل', 'هو', 'هي', 'مينفعش', 'بكام', 'يعني', 'قد', 'قدايه',
  'قدايش', 'كامله', 'وصلت', 'خلصت', 'لسه', 'بقى', 'بقي'
]);

// سؤال عن البوت نفسه: ده كلام، مش شغل.
const SELF_QUESTIONS = set([
  'مين', 'انت', 'اسمك', 'اسمه', 'بتفهم', 'فاهم', 'شغال', 'بوت', 'روبوت',
  'بتعمل', 'بتعرف', 'تعرف', 'عندك', 'معاك', 'بتتكلم', 'بتكلم'
]);

// كلام اجتماعي. لو الرسالة كلها من النوع ده، القرار كلام على طول.
const CHAT_WORDS = set([
  'تمام', 'ماشي', 'اوكي', 'اوك', 'اوكيه', 'ok', 'okay', 'خلاص', 'اه', 'ايوه',
  'ايوة', 'لا', 'لاء', 'لأ', 'تسلم', 'شكرا', 'متشكر', 'صباح', 'مساء', 'الخير',
  'النور', 'ازيك', 'ازاى', 'عامل', 'اخبارك', 'هه', 'ههه', 'هاها',
  'lol', 'hi', 'hey', 'hello', 'nice', 'good', 'برافو', 'جامد', 'حلو', 'الله',
  'ينور', 'نورت', 'تصبح', 'صح', 'اكيد', 'مؤكد', 'دوري', 'دورك', 'العب',
  'العبي', 'لعبت', 'خدت', 'كسبت', 'خسرت', 'بحبك', 'وحشتني', 'يسطا', 'يبني',
  'باشا', 'بيه', 'حبيبي', 'يا', 'نولكس', 'تم', 'ها', 'هاا', 'اها', 'امم',
  'اممم', 'طيب', 'طب', 'بص', 'يعني', 'خلينا', 'يلا', 'يلّا', 'عظيم', 'جميل',
  'الف', 'شكرن', 'ثانكس', 'thanks', 'thank', 'you', 'morning', 'night',
  'السلام', 'عليكم', 'سلام', 'السلامه', 'سلامه', 'خير', 'اخباره',
  'اخباركم', 'معلش', 'معليش', 'باي', 'bye', 'sure', 'cool', 'wow', 'yes',
  'no', 'هستنى', 'ردك', 'سيبك', 'اهو', 'مم', 'اوكية', 'هاي', 'هالو',
  'كفايه', 'كفاية', 'بلاش', 'بس', 'ربنا', 'يكرمك', 'مفيش'
]);

// حشو ومنادي بيتشالوا قبل ما نحسب شكل الجملة.
const FILLER = set(['يا', 'يسطا', 'يبني', 'باشا', 'بيه', 'حبيبي', 'نولكس', 'لو', 'سمحت', 'بقي', 'بقا', 'كده', 'كدا', 'بس']);

const PREPOSITIONS = set([
  'ل', 'ب', 'ف', 'ك', 'علي', 'في', 'من', 'مع', 'عشان', 'علشان', 'لحد', 'الي',
  'على', 'عن', 'ضد', 'بعد', 'قبل', 'عند', 'جنب', 'تحت', 'فوق', 'عبر', 'خلال'
]);

// كلمات مش بتحمل موضوع: ضماير وأدوات.
const STOP = set([
  'في', 'من', 'علي', 'على', 'عن', 'الي', 'مع', 'و', 'او', 'ثم', 'ان', 'انه',
  'انها', 'اللي', 'التي', 'الذي', 'هو', 'هي', 'انا', 'انت', 'احنا', 'هما', 'ده',
  'دا', 'دي', 'كده', 'كدا', 'كمان', 'برضو', 'برضه', 'لان', 'لو', 'اذا', 'كل',
  'اي', 'بس', 'تاني', 'تانى', 'أوي', 'اوي', 'خالص', 'كويس', 'شويه', 'شوية',
  'حاجه', 'حاجة', 'حوايج', 'منه', 'منها', 'منهم', 'مني', 'عنه', 'عنها', 'ليه',
  'ليها', 'فيه', 'فيها', 'كده', 'كدا'
]);

// علامات إن اللي قدامه مش فاهم أو مش مقتنع: بيتشرح له، مش رد اجتماعي.
const CONFUSION = set(['فاهم', 'واضح', 'مفهوم', 'عارف', 'فهمت', 'استوعبت']);

// ------------------------------------------------------------------ الإشارات

function hasAny(tokensList, dict) {
  for (const t of tokensList) if (dict.has(t)) return t;
  return null;
}

// "الاخبار" و"اخبارك" نفس "اخبار": بنشيل "ال" والضمير قبل ما نشوفها كلام اجتماعي.
function isChatWord(word) {
  const w = normalize(word);
  if (!w) return false;
  if (CHAT_WORDS.has(w)) return true;
  const bare = w.replace(/^(وال|بال|كال|فال|ال|لل)/, '');
  if (CHAT_WORDS.has(bare)) return true;
  const noClitic = bare.replace(/(ك|ي|ه|ها|كم|هم|نا)$/, '');
  return noClitic.length >= 3 && CHAT_WORDS.has(noClitic);
}

// فعل أمر؟ الكلمة زي ما هي، أو من غير لاحقة الضمير (ظبطلي -> ظبط، كلمه -> كلم).
function isImperative(word) {
  const w = normalize(word);
  if (!w) return false;
  if (IMPERATIVES.has(w)) return true;
  for (const c of CLITICS) {
    if (w.length - c.length >= 2 && w.endsWith(c)) {
      const stem = w.slice(0, -c.length);
      if (IMPERATIVES.has(stem)) return true;
      // "وريني" -> "ورين" -> "وري"
      if (IMPERATIVES.has(stem + 'ي')) return true;
    }
  }
  return false;
}

// حاجة ملموسة في الرسالة: لينك، إيميل، ملف، مبلغ، رقم تليفون.
function artifacts(raw) {
  const t = String(raw == null ? '' : raw);
  const found = [];
  if (/https?:\/\/|www\.|\b[\w-]+\.(com|net|org|eg|io|me|app|dev|info|shop|edu|gov)\b/i.test(t)) found.push('url');
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t)) found.push('email');
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|csv|json|zip|png|jpe?g|rar)\b/i.test(t)) found.push('file');
  if (/(\d[\d.,]*)\s*(جنيه|جنية|ج\.م|دولار|ريال|درهم|دينار|يورو|egp|usd|sar|aed|eur)/i.test(toLatinDigits(t))) found.push('money');
  if (/\b01[0-9]{9}\b/.test(toLatinDigits(t))) found.push('phone');
  return found;
}

const SOCIAL_QUESTION = /^(انت|انتي)\s+(مين|ازاي|إزاي|بوت|روبوت|شغال|فاهم|بتفهم|بتعرف|تعرف|بتعمل|بتشتغل|اسمك)|^(اسمك|اسم حضرتك)(\s|$)|^مين\s+(انت|انتي)/;
const STATUS_ASK = /(وصلت\s*(لفين|فين)|شغال\s*(علي|في|على)\s*(ايه)|عملت\s*(ايه)|خلصت\s*(ولا|لسه)|فاضل\s*(كام|قد))|^كمل\s*(ولا|ولا لا)/i;

// -------------------------------------------------------------------- النية

// خريطة التشخيص: النية -> الأدوات اللي لازم تكون متاحة. مش بنقفل أدوات، بس
// بنضمن إن الأداة اللي النية بتقول عليها موجودة فعلاً في السجل.
const ACTION_TOOLS = {
  chat: [],
  retract: [],
  ask: [],
  search: ['web_search'],
  read: ['read_url'],
  document: ['read_document'],
  image: ['view_image'],
  file: ['write_file', 'list_files'],
  device: ['sysinfo'],
  schedule: ['schedule_task'],
  remember: ['remember'],
  plan: ['plan'],
  browse: ['browser_open'],
  message: []
};

// الحدود: فوق 2.5 شغل، تحت 0.5 كلام، وما بينهم غامض (بيتحول لمهمة بأدوات).
const TASK_AT = 2.5;
const CHAT_AT = 0.5;

// الاحتياطي: تخمين النية من شكل الرسالة لما مفيش موديل. **مش** قرار المنتج.
function fallbackIntent(text) {
  const raw = String(text == null ? '' : text);
  const norm = normalize(raw);
  const w = tokens(norm);
  const signals = [];
  const add = (name, weight) => { signals.push(`${name}${weight ? ':' + weight : ''}`); return weight; };

  if (!w.length) return { route: 'chat', score: 0, action: 'chat', signals: ['empty'] };

  // سحب الرسالة اللي قبلها مش طلب جديد. (المعالج بيسأل isMistake قبل ده،
  // بس القرار هنا كمان عشان الاختبار والقراءة يبقوا واضحين.)
  const retract = retraction(raw);
  // سحب + طلب جديد في نفس الرسالة = تصحيح: الطلب الجديد هو اللي بيتنفذ.
  if (retract.is && !isCorrection(raw)) {
    return { route: 'chat', score: -10, action: 'retract', signals: ['retraction:' + retract.reason] };
  }
  if (retract.is) signals.push('correction:' + retract.reason);

  // كلام عن البوت نفسه.
  if (SOCIAL_QUESTION.test(norm)) return { route: 'chat', score: -3, action: 'chat', signals: ['self-question'] };
  // تحية سؤال عن حاله: "إيه الأخبار"، "اخبارك"، "اخبار ايه". "أخبار مصر" مش تحية.
  if (/^(ايه|إيه|اخبار|أخبار|الاخبار)?\s*(ايه|إيه|الاخبار|اخبارك|اخبار ايه)?$/.test(norm) && /(اخبار|أخبار)/.test(norm)) {
    return { route: 'chat', score: -3, action: 'chat', signals: ['greeting'] };
  }

  const fillerFree = w.filter((t) => !FILLER.has(t));
  const body = fillerFree.length ? fillerFree : w;
  const chatHit = w.find((t) => isChatWord(t)) || null;
  const allChat = body.every((t) => isChatWord(t) || /^\d$/.test(t) || /^(.)\1*$/.test(t) && t.length <= 2);
  if (allChat) return { route: 'chat', score: -10, action: 'chat', signals: ['all-chat'] };

  let score = 0;
  const first = body[0];
  const rest = body.slice(1);
  // فعل الأمر مش لازم يكون أول كلمة: "خش بسرعه اعملي صفحه". بس برضه لازم يكون
  // في أول الكلام — فعل أمر في آخر جملة طويلة مش أمر.
  const imper = body.slice(0, 6).find((t) => isImperative(t)) || null;
  const objectNext = rest.some((t) => PREPOSITIONS.has(t) || /^ال/.test(t) || /^[وفبك]?ال/.test(t));
  const hasRequest = body.some((t) => REQUEST_FRAMES.has(t)) || body.some((t) => isImperative(t));

  if (imper) score += add('imperative:' + imper, 3);
  else if (first.length >= 3 && !/^ال/.test(first) && !CHAT_WORDS.has(first) && !QUESTION_WORDS.has(first) && objectNext && body.length >= 2 && body.length <= 6) {
    // الشكل نفسه أمر: كلمة أولى مش معروفة + مفعول واضح ("زقزق الملفات").
    // وزن أقل من فعل الأمر المعروف، عشان لو طلع اسم علم مش يبقى أمر مؤكد.
    score += add('command-shape', 1.5);
  }

  if (hasAny(body, REQUEST_FRAMES)) score += add('request', 2.5);
  const english = body.find((t) => ENGLISH_TASK.has(t));
  if (english) score += add('english-task:' + english, 3);
  // "أقصد التاني" / "قصدي التاني": بيصحح الوجهة، والطلب الجديد هو اللي يتنفذ.
  if (body.some((t) => /^ا?قصد/.test(t))) score += add('redirect', 2);
  const q = hasAny(body, QUESTION_WORDS);
  if (q) {
    // "ايه ده" و"هو ايه" من غير موضوع = كلام. أي سؤال تاني = طلب معلومة.
    const content = body.filter((t) => !QUESTION_WORDS.has(t) && !STOP.has(t) && !isChatWord(t));
    if (!content.length && ['ايه', 'ايش', 'هو', 'هل', 'يعني'].includes(q)) {
      return { route: 'chat', score: -1, action: 'chat', signals: ['question-no-topic'] };
    }
    score += add('question', 2.5);
  }
  const art = artifacts(raw);
  if (art.length) score += add('artifact:' + art.join('+'), 2.5);
  if (/\?|؟/.test(raw)) score += add('question-mark', 1);
  // "مش فاهم" / "مش واضح": عايز شرح، مش هزار.
  if (body.includes('مش') && hasAny(body, CONFUSION)) score += add('confusion', 1.5);
  if (STATUS_ASK.test(norm)) score += add('status-ask', 2);
  // موضوع من غير طلب: "أحمد شوقي"، "سمارت اكاديمي". كلمة عربي مش معروفة ومش
  // كلام اجتماعي = في حاجة اسمها كده، واللي بيبعتها لبوت بيقصد يعرف عنها حاجة.
  const topic = body.find((t) => hasArabic(t) && t.length >= 3 && !isChatWord(t) && !STOP.has(t) && !QUESTION_WORDS.has(t) && !FILLER.has(t));
  // رقم/موديل في الرسالة ("4060"، "5986493287") حاجة ملموسة، مش هزار.
  const numeric = body.find((t) => /\d/.test(t) && t.length >= 2);
  if (topic && !imper && !q) score += add('topic:' + topic, 1);
  else if (numeric && !imper && !q && !chatHit) score += add('numeric:' + numeric, 1);
  if (chatHit) score += add('chat-marker', -1.5);
  if (body.length >= 6 && !chatHit) score += add('long', 0.5);

  let route = score >= TASK_AT ? 'task' : score <= CHAT_AT ? 'chat' : 'unclear';
  if (route === 'unclear') {
    // الغامض بيتساب للموديل: مش بنحوله لكلام عادي ومش بنحوله لرد جاهز.
    // المعالج بياخده كمهمة بأدوات، والموديل يقرر.
    signals.push('unclear->task');
  }
  return { route, score: Number(score.toFixed(2)), action: actionFor(route, body, norm, art), signals };
}

// النية العملية (للتشخيص والاختبار): إيه نوع الشغل المطلوب.
function actionFor(route, body, norm, art) {
  if (route === 'chat') return 'chat';
  if (art.includes('url')) return 'read';
  // مسح/شيل: لو فيه ملفات يبقى ملف، غير كده مفيش أداة بتشيل رسالة من الشات.
  if (/(امسح|شيل|حذف|مسح|نضف)/.test(norm)) return /(ملف|ملفات|فولدر|مجلد)/.test(norm) ? 'file' : 'ask';
  if (/(ابحث|بحث|دور|هات|جيب|عايز اعرف|عاوز اعرف|معلومات|اخبار|اسعار|سعر|بكام|كام)/.test(norm)) return 'search';
  if (/(ملف|ملفات|فولدر|مجلد|pdf|وورد|اكسل)/.test(norm)) return 'file';
  if (/(صوره|صورة|صور|فيديو|سكرين)/.test(norm)) return 'image';
  if (/(رام|مساحه|مساحة|جهاز|مواصفات|معالج|هارد|ديسك|نواه|انويه)/.test(norm)) return 'device';
  if (/(فكرني|نبهني|افتكرني|كل يوم|كل اسبوع|بكره|بعد ساعه|بعد ساعة|بعد نص ساعه)/.test(norm)) return 'schedule';
  if (/(افتكر|احفظ|سجل|متنساش|متنساني)/.test(norm)) return 'remember';
  if (/(خطه|خطة|خطوات|رتبلي|نظملي)/.test(norm)) return 'plan';
  if (/(ابعت|بعت|ايميل|ايميل|كلم|اتصل|رساله|رسالة)/.test(norm)) return 'message';
  if (/(افتح|ادخل|خش|سجل دخول|الموقع|صفحه|صفحة)/.test(norm)) return 'browse';
  return 'ask';
}

// الاحتياطي: تخمين النية من شكل الرسالة لما مفيش موديل. **مش** قرار المنتج.
function isChatFallback(text) {
  return fallbackIntent(text).route === 'chat';
}

function isTaskFallback(text) {
  const r = fallbackIntent(text).route;
  return r === 'task' || r === 'unclear';
}

// -------------------------------------------------------------- سحب الرسالة

// "مش قصدي" بأي كتابة، وبأي ترتيب، ومعاها كل صيغ الاعتذار عن الرسالة اللي
// فاتت. القاعدة على الجذر (قصد/قاصد/مقصد) جنب نفي، مش على جملة محفوظة.
const NEG = set(['مش', 'لا', 'ما', 'مالك', 'مفيش', 'موش', 'مانا', 'مكنش', 'ماكنش', 'مانيش', 'مكنتش', 'ماكنتش']);
const RETRACT_TOPIC = set(['الموضوع', 'الرساله', 'الرسالة', 'كله', 'كل', 'خلاص', 'ده', 'دا', 'دي', 'اللي']);

// الاحتياطي كمان: "سحب الرسالة" بيتعرف عليه من جذر "قصد" جنب نفي. الموديل شايف
// الشات والتاريخ، فهو أقدر يقرر إن الرسالة دي سحب — ده بديل مقترح، مش منفذ.
function retraction(text) {
  const norm = normalize(text);
  const w = tokens(norm);
  if (!w.length) return { is: false, reason: null };
  const has = (re) => re.test(norm);

  // 1) نفي + جذر "قصد" في أي مكان قريب: مش قصدي، لا قصدى، مش ده قصدي،
  //    مقصدش، مقصدتش، ماكنتش قاصد، مش قاصد.
  for (let i = 0; i < w.length; i++) {
    if (!/^(م?ق[او]?ص[وي]?د|م?قا?صد)/.test(w[i])) continue;
    const window = w.slice(Math.max(0, i - 3), i + 1);
    if (window.some((t) => NEG.has(t))) return { is: true, reason: 'negated-intent' };
  }
  if (/^(مقصدش|مقصدتش|مقصدكش|مقصدناش)$/.test(w[0]) || /مقصد(ش|تش)/.test(norm)) return { is: true, reason: 'negated-intent' };
  // النفي مدموج في الكلمة: مقصودش، مقصدتوش، مقصدتهاش.
  if (/^(مقصد|مقصود)\S*ش$/.test(w[0])) return { is: true, reason: 'negated-intent' };
  // "مشقصدي" من غير مسافة
  if (/مشقصد|مشقصود/.test(norm)) return { is: true, reason: 'negated-intent' };

  // 1ب) نفي بصيغة الماضي: مكنتش اقصد، ماكنتش قاصد، مانيش قاصد.
  if (/(مكنتش|ماكنتش|مانيش|مانا)\s*\S*ق[او]?ص[وي]?د/.test(norm)) return { is: true, reason: 'negated-intent' };

  // 2) "قصدي حاجة تانية" / "قصدي غير كده" / "قصدي مش كده"
  if (has(/قصد[يى]\s*(حاجه|حاجة|غير|تاني|تانيه|تانى|مش|مش كده|مش كدا)/)) return { is: true, reason: 'other-intent' };

  // 3) بالغلط: كتبتها بالغلط، بالغلط خلاص.
  if (has(/بالغلط|بالغلط\s|غلط\s*في\s*الكتابه|غلط\s*في\s*الكتابة/)) return { is: true, reason: 'by-mistake' };
  // "كتبتها غلط" من غير "بالغلط": فعل الكتابة جنب "غلط".
  if (has(/(كتبت|كتبتها|كتبته|كتبتوا)\S*\s+\S*غلط|غلط\s+(في\s+)?(الكتابه|الكتابة)/)) return { is: true, reason: 'by-mistake' };

  // 4) الرسالة نفسها غلط.
  if (has(/(الرساله|الرسالة)\s*(دي|دى|ده)?\s*غلط/) || has(/غلط\s*(الرساله|الرسالة)/)) return { is: true, reason: 'wrong-message' };

  // 5) تجاهل / انسى.
  // العلامة ممكن تيجي بعد كلمة تأدب: "معلش تجاهل الرسالة".
  if (has(/(^|\s)(متجاهل|تجاهل|انس[يى]|سيبه|سيبها|بلاش|اتلغى|الغي)/) && hasAny(w, RETRACT_TOPIC)) return { is: true, reason: 'ignore' };
  if (has(/^(متجاهلها|متجاهله|تجاهلها|تجاهله|انساها|انساه|انسى)$/)) return { is: true, reason: 'ignore' };

  // 6) "مش ده اللي أنا عايزه" / "مش كده" + كلام عن الرسالة.
  if (has(/(مش|لا)\s*(ده|دا|كده|كدا)\s*(اللي|المقصود|قصدي|انا)/)) return { is: true, reason: 'not-that' };

  // 7) إنجليزي: my bad / wrong message / ignore that.
  if (has(/\b(my bad|wrong message|ignore (that|this|it)|never ?mind|nvm)\b/)) return { is: true, reason: 'english' };

  return { is: false, reason: null };
}

// تصحيح: سحب + طلب جديد في نفس الرسالة ("لأ مش قصدي، عايز حاجة تانية"). الطلب
// الجديد هو اللي بيتنفذ، مش بيتقفل على إنه رسالة بالغلط.
function isCorrection(text) {
  const r = retraction(text);
  if (!r.is) return false;
  const w = tokens(text).filter((t) => !FILLER.has(t));
  return w.some((t) => REQUEST_FRAMES.has(t)) || w.slice(0, 6).some((t) => isImperative(t));
}

// ------------------------------------------------------- صلة نتايج البحث

// كلمات في السؤال مش جزء من هوية الحاجة اللي بندور عليها: "بكام ايفون 16 في
// مصر" هويته "ايفون 16". لو خدناها كلمة مميزة، كل نتيجة فيها "سعر" تبقى متعلقة.
const QUERY_STOP = set([
  'سعر', 'اسعار', 'بكام', 'كام', 'فين', 'ايه', 'ايش', 'من', 'في', 'علي', 'على',
  'عن', 'هو', 'هي', 'اللي', 'افضل', 'احسن', 'ارخص', 'اجدد', 'احدث', 'معلومات',
  'بحث', 'ابحث', 'دور', 'لينك', 'رابط', 'رقم', 'تليفون', 'صوره', 'صور', 'فيديو',
  'شرح', 'طريقه', 'ازاي', 'امتي', 'مين', 'هل', 'و', 'او', 'مع', 'عشان', 'ده',
  'دي', 'دا', 'منصه', 'موقع', 'الموقع', 'بتاع', 'بتاعه', 'of', 'the', 'in', 'and',
  'for', 'is', 'to', 'a', 'an', 'on', 'at', 'by', 'with', 'vs', 'what', 'how',
  'when', 'where', 'who', 'best', 'top', 'price', 'buy', 'near', 'me'
]);

// وزن الكلمة في المطابقة. الكلمة القصيرة مش صفر: "شوقي" اسم، ومش هيتلاقى غير
// لو حاسبناها. الطويلة بتوزن أكتر لأنها أندر.
function termWeight(t) {
  if (/^\d+$/.test(t)) return 2;
  return Math.max(1, Math.min(5, t.length - 2));
}

// جذع خفيف: "ال" ولواحق الجمع والضمير. مش جذع لغوي كامل، بس يكفي إن
// "الأكاديمية" و"اكاديمي" يتقابلوا.
function stem(word) {
  let t = normalize(word);
  if (t.length > 4 && /^(وال|بال|كال|فال|ال|لل)/.test(t)) t = t.replace(/^(وال|بال|كال|فال|ال|لل)/, '');
  if (t.length > 4) t = t.replace(/(ات|ين|ون|ها|هم|هن|كم|نا|ي|ه)$/, '');
  return t;
}

function editDistance(a, b, max = 1) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

function tokenMatch(term, token) {
  if (term === token) return true;
  const a = stem(term);
  const b = stem(token);
  if (a === b) return true;
  // "اكاديمي" و"اكاديميه": واحدة بداية التانية.
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  // غلطة حرف واحد في كلمة طويلة: "صالح" و"صلاح".
  if (a.length >= 4 && b.length >= 4 && editDistance(a, b, 1) <= 1) return true;
  return false;
}

function queryTerms(query) {
  const out = [];
  for (const t of tokens(query)) {
    if (QUERY_STOP.has(t)) continue;
    if (t.length < 2 && !/\d/.test(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

// كام كلمة من الطلب اتلاقت في النتيجة (وزنها بكام).
function matchCount(result, query) {
  const terms = queryTerms(query);
  if (!terms.length) return 0;
  const text = normalize(`${result && result.title ? result.title : ''} ${result && result.snippet ? result.snippet : ''} ${result && result.url ? result.url : ''}`);
  const toks = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let hits = 0;
  for (const term of terms) {
    if (toks.some((t) => tokenMatch(term, t))) hits++;
  }
  return hits;
}

// نسبة التطابق من 0 لـ1، ووزن الكلمات مش عددها.
function scoreResult(result, query) {
  const terms = queryTerms(query);
  if (!terms.length) return 1; // مفيش كلمة تدور عليها: مفيش حاجة تتفلتر
  const text = normalize(`${result && result.title ? result.title : ''} ${result && result.snippet ? result.snippet : ''} ${result && result.url ? result.url : ''}`);
  const toks = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  // العبارة كاملة موجودة زي ما هي: أقوى دليل (اسم زي "أحمد شوقي").
  if (terms.length > 1 && text.includes(terms.join(' '))) return 1;

  let total = 0;
  let got = 0;
  for (const term of terms) {
    const weight = termWeight(term);
    total += weight;
    if (toks.some((t) => tokenMatch(term, t))) got += weight;
  }
  return total ? got / total : 0;
}

// نتيجة "متعلقة" بجد: نص الكلمات المميزة على الأقل، ومش كلمة واحدة مشتركة في
// سؤال من كلمتين (زي "prime" في Prime Video).
function relevant(results, query) {
  const list = Array.isArray(results) ? results : [results];
  const terms = queryTerms(query);
  const need = Math.min(2, terms.length) || 1;
  return list.some((r) => scoreResult(r, query) >= 0.5 && matchCount(r, query) >= need);
}

module.exports = {
  normalize, tokens, toLatinDigits, hasArabic, stem, editDistance, tokenMatch,
  fallbackIntent, isChatFallback, isTaskFallback, actionFor, ACTION_TOOLS, TASK_AT, CHAT_AT,
  retraction, isRetraction: (t) => retraction(t).is, isCorrection,
  queryTerms, scoreResult, matchCount, relevant, termWeight,
  IMPERATIVES, REQUEST_FRAMES, QUESTION_WORDS, CHAT_WORDS
};
