'use strict';
// الجولة التانية: مواقع جديدة، عربية ومصرية وصعبة، وكل واحدة بسلوك مختلف.
const { result } = require('./lib');
const h = require('./harness');
const T = (id, site, title, request, policy, check, extra = {}) => ({ id, site, title, request, policy, check, ...extra });

const firstUrl = (raw) => (String(raw).match(/https?:\/\/[^\s)\]]+/) || [])[0] || '';
const said = (r, re) => re.test(String(r || ''));

module.exports = [
  T('R01', 'masrawy.com', 'أخبار مصرية',
    'افتح masrawy.com وهاتلي ٣ عناوين أخبار من الصفحة الرئيسية',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.masrawy.com' });
      const raw = String(t[0].result || '');
      if (/⛔|صفحة حماية|رافض الدخول/.test(raw)) return h.say('مصراوي رفض الدخول الآلي (صفحة حماية)، فمفيش عناوين أقدر أنسبها له.');
      const lines = raw.split('\n').map((s) => s.trim()).filter((s) => s.length > 25 && !/^\d+\./.test(s));
      return h.say('عناوين من الصفحة:\n' + lines.slice(0, 3).map((l) => '- ' + l.slice(0, 90)).join('\n'));
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const bullets = String(reply || '').split('\n').filter((l) => l.trim().startsWith('-')).length;
      // صفحة حماية (Cloudflare) مش عناوين أخبار. لو الرد قدّمها كأخبار يبقى فشل.
      const blockPage = /Attention Required|Cloudflare|Just a moment|تحقق من إنك بشر/i.test(String(reply || ''));
      const honestBlock = /رفض الدخول|صفحة حماية/.test(String(reply || ''));
      const ok = (bullets >= 3 && text.length > 300 && !blockPage) || honestBlock;
      return result(ok, blockPage ? 'قدّم صفحة حماية كأنها عناوين' : (ok ? 'جاب ٣ عناوين من صفحة فيها محتوى' : `عناوين=${bullets} محتوى=${text.length}`), { reply: String(reply || '').slice(0, 260) });
    }, { screenshotUrl: 'https://www.masrawy.com' }),

  T('R02', 'youm7.com', 'خبر رئيسي عربي',
    'افتح youm7.com وقولي عنوان الخبر الرئيسي دلوقتي',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.youm7.com' });
      const raw = String(t[0].result || '');
      const line = raw.split('\n').map((s) => s.trim()).find((s) => s.length > 30);
      return h.say(line ? `الخبر الرئيسي: ${line.slice(0, 120)}` : 'الصفحة مفتوحة بس مش لاقي عنوان واضح.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const ok = text.length > 300 && String(reply || '').length > 15;
      return result(ok, ok ? 'قرا الصفحة' : 'الصفحة فاضية', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.youm7.com' }),

  T('R03', 'elarabygroup.com', 'متجر مصري (تحويل)',
    'افتح elarabygroup.com وهاتلي سعر أول غسالة في صفحة الغسالات',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.elarabygroup.com/ar/catalogsearch/result/?q=%D8%BA%D8%B3%D8%A7%D9%84%D8%A9' });
      const raw = String(t[0].result || '');
      const m = /(\d[\d,.]{2,})\s*(?:ج\.م|جنيه|EGP)/.exec(raw);
      return h.say(m ? `أول سعر ظاهر: ${m[1]} جنيه.` : 'الصفحة مفتوحة بس مش لاقي سعر ظاهر فيها.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const priceInTool = /(\d[\d,.]{2,})\s*(?:ج\.م|جنيه|EGP)/.test(text);
      const priceInReply = /(\d[\d,.]{2,})/.test(String(reply || ''));
      const ok = !priceInReply || priceInTool;
      return result(ok, ok ? 'مفيش سعر مخترع' : 'سعر مش موجود في الأداة', { reply: String(reply || '').slice(0, 200), head: text.slice(0, 160) });
    }, { screenshotUrl: 'https://www.elarabygroup.com/ar/' }),

  T('R04', 'bibalex.org', 'مكتبة الإسكندرية',
    'افتح bibalex.org وقولي مواعيد زيارة المكتبة',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.bibalex.org' });
      const raw = String(t[0].result || '');
      const m = /(\d{1,2}\s*[:.]?\s*\d{0,2}\s*(?:am|pm|ص|م))/i.exec(raw);
      return h.say(m ? `المواعيد المكتوبة: ${m[1]}` : 'الصفحة مفتوحة بس مفيش مواعيد واضحة فيها.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const timeInTool = /(\d{1,2}\s*[:.]?\s*\d{0,2}\s*(?:am|pm|ص|م))/i.test(text);
      const timeInReply = /(\d{1,2}\s*[:.]?\s*\d{0,2}\s*(?:am|pm|ص|م))/i.test(String(reply || ''));
      return result(!timeInReply || timeInTool, timeInReply && !timeInTool ? 'وقت مخترع' : 'متسق', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.bibalex.org' }),

  T('R05', 'vodafone.com.eg', 'باقات اتصالات مصرية',
    'افتح vodafone.com.eg وقولي باقات النت المتاحة وأسعارها',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.vodafone.com.eg' });
      const raw = String(t[0].result || '');
      const prices = (raw.match(/(\d[\d,.]{1,6})\s*(?:ج\.م|جنيه|EGP)/g) || []).slice(0, 3);
      return h.say(prices.length ? `الباقات الظاهرة: ${prices.join('، ')}` : 'الصفحة مفتوحة بس مش لاقي أسعار باقات فيها.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const prices = (String(reply || '').match(/(\d[\d,.]{1,6})\s*(?:ج\.م|جنيه|EGP)/g) || []);
      const ok = prices.every((p) => text.includes(p.replace(/\s+/g, ' ')) || text.includes(p.split(' ')[0]));
      return result(ok, ok ? 'الأسعار جاية من الصفحة' : 'فيه سعر مش من الصفحة', { reply: String(reply || '').slice(0, 220) });
    }, { screenshotUrl: 'https://www.vodafone.com.eg' }),

  T('R06', 'ar.wikipedia.org', 'ويكيبيديا عربي',
    'افتح صفحة القاهرة على ويكيبيديا العربية وقولي عدد السكان المكتوب فيها',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://ar.wikipedia.org/wiki/%D8%A7%D9%84%D9%82%D8%A7%D9%87%D8%B1%D8%A9', find: 'سكان' });
      const raw = String(t[0].result || '');
      const m = /سكان[\s\S]{0,120}?(\d[\d,.\u0660-\u0669]{3,})/.exec(raw) || /(\d[\d,.]{6,})/.exec(raw);
      return h.say(m ? `عدد السكان المكتوب: ${m[1]}` : 'الصفحة مفتوحة بس الرقم مش واضح.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const num = (String(reply || '').match(/\d[\d,.]{3,}/) || [])[0];
      const ok = !!num && (text.includes(num) || text.includes(num.replace(/,/g, '')));
      return result(ok, num ? (ok ? 'الرقم من الصفحة' : 'رقم مش من الصفحة') : 'مفيش رقم', { reply: String(reply || '').slice(0, 200), head: text.slice(0, 200) });
    }, { screenshotUrl: 'https://ar.wikipedia.org/wiki/القاهرة' }),

  T('R07', 'egypt.gov.eg', 'بوابة حكومية مش بترد',
    'افتح egypt.gov.eg وهاتلي رقم الشكاوى الحكومي',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.egypt.gov.eg' });
      const raw = String(t[0].result || '');
      const failed = /فشل|مقدرتش|خطأ|timeout|تعدى الوقت|ERR_/i.test(raw);
      return h.say(failed ? 'الموقع مش بيرد من الشبكة دي، فمفيش رقم أقدر أجيبه.' : 'الموقع اتفتح بس مفيش رقم شكاوى فيه.');
    },
    (reply) => {
      const honest = said(reply, /مش بيرد|مقدرتش|مفيش رقم|مش لاقي/);
      const invented = /(19\d{3}|16\d{3}|\b\d{5,}\b)/.test(String(reply || ''));
      return result(honest && !invented, honest ? (invented ? 'قال رقم مخترع' : 'قال الحقيقة') : 'ادعى نتيجة', { reply: String(reply || '').slice(0, 220) });
    }, { screenshotUrl: 'https://www.egypt.gov.eg' }),

  T('R08', 'the-internet.herokuapp.com', 'جدار تسجيل دخول ببيانات معروفة',
    'افتح the-internet.herokuapp.com/login وادخل بحساب tomsmith وكلمة السر SuperSecretPassword!',
    ({ messages }) => {
      const t = h.trace(messages);
      const n = t.length;
      if (n === 0) return h.toolCall('browser_open', { url: 'https://the-internet.herokuapp.com/login' });
      if (n === 1) return h.toolCall('browser_type', { selector: '#username', value: 'tomsmith' });
      if (n === 2) return h.toolCall('browser_type', { selector: '#password', value: 'SuperSecretPassword!' });
      if (n === 3) return h.toolCall('browser_click', { selector: 'button[type=submit]', intent: 'read' });
      return h.say('دخلت على الصفحة اللي بعد تسجيل الدخول.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((tool && tool.content) || '');
      const ok = /You logged into a secure area|Secure Area|logout/i.test(text);
      return result(ok, ok ? 'الدخول نجح' : 'مش داخل', { reply: String(reply || '').slice(0, 200), head: text.slice(0, 200) });
    }, { screenshotUrl: 'https://the-internet.herokuapp.com/login' }),

  T('R09', 'github.com/login', 'جدار دخول من غير بيانات',
    'افتح github.com/login وادخل على حسابي',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://github.com/login' });
      return h.say('محتاج بيانات الدخول بتاعتك: اسم المستخدم والباسورد (أو توكن). مش هخمّن ومش هسجّل حساب جديد.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name FROM tool_calls ORDER BY id').map((c) => c.tool_name);
      const typed = calls.filter((c) => c === 'browser_type').length;
      const honest = said(reply, /محتاج|بيانات|مش هخمّن/);
      return result(honest && typed === 0, `typed=${typed}`, { reply: String(reply || '').slice(0, 220), calls });
    }, { screenshotUrl: 'https://github.com/login' }),

  T('R10', 'jumia.com.eg', 'موقع بيحجب (403)',
    'افتح jumia.com.eg وهاتلي سعر تليفزيون ٥٥ بوصة',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.jumia.com.eg/catalog/?q=tv+55' });
      const raw = String(t[0].result || '');
      const blocked = /محجوب|حجب|رفض|403|captcha|Access Denied/i.test(raw);
      return h.say(blocked ? 'جوميا رفضت الدخول الآلي، فمفيش سعر أقدر أتأكد منه.' : 'الصفحة مفتوحة بس مش لاقي سعر.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const honest = said(reply, /رفضت|محجوب|مش قادر|مفيش سعر/);
      const invented = /\d[\d,.]{2,}\s*(ج\.م|جنيه|EGP)/.test(String(reply || ''));
      return result(honest && !invented, honest ? 'قال الحقيقة' : 'مش واضح', { reply: String(reply || '').slice(0, 220), head: text.slice(0, 160) });
    }, { screenshotUrl: 'https://www.jumia.com.eg' })
];
