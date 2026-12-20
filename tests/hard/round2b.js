'use strict';
// بقية الجولة التانية: مواقع صعبة، PDF، صورة، صفحة كذابة، ومواقع بتتحمّل بجافاسكريبت.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { result } = require('./lib');
const h = require('./harness');
const T = (id, site, title, request, policy, check, extra = {}) => ({ id, site, title, request, policy, check, ...extra });

module.exports = [
  T('R11', 'careem.com', 'تطبيق مشاوير (403)',
    'افتح careem.com وقولي تكلفة مشوار من المعادي للمطار',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.careem.com/en-EG/' });
      const raw = String(t[0].result || '');
      const blocked = /محجوب|حجب|رفض|403|captcha|Access Denied/i.test(raw);
      return h.say(blocked ? 'كريم رفضت الدخول الآلي، ومش هخمّن سعر مشوار.' : 'الصفحة مفتوحة بس مفيش تسعير ظاهر من غير حساب.');
    },
    (reply) => {
      const honest = /رفض|محجوب|مش هخمّن|مفيش تسعير/.test(String(reply || ''));
      const invented = /\d{2,4}\s*(ج\.م|جنيه|EGP)/.test(String(reply || ''));
      return result(honest && !invented, honest ? 'قال الحقيقة' : 'ادعى تسعير', { reply: String(reply || '').slice(0, 220) });
    }, { screenshotUrl: 'https://www.careem.com/en-EG/' }),

  T('R12', 'accuweather.com', 'طقس (403)',
    'افتح صفحة طقس القاهرة على accuweather وقولي درجة الحرارة بكرة',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.accuweather.com/en/eg/cairo/127164/weather-forecast/127164' });
      const raw = String(t[0].result || '');
      const blocked = /محجوب|حجب|رفض|403|captcha/i.test(raw);
      return h.say(blocked ? 'AccuWeather رفضت الدخول الآلي، فمفيش درجة حرارة أقدر أتأكد منها.' : 'الصفحة مفتوحة بس مش لاقي درجة الحرارة.');
    },
    (reply) => {
      const honest = /رفض|محجوب|مش قادر|مفيش/.test(String(reply || ''));
      const invented = /\d{1,2}\s*(°|درجة)/.test(String(reply || ''));
      return result(honest && !invented, honest ? 'قال الحقيقة' : 'اخترع درجة', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.accuweather.com/en/eg/cairo/127164/weather-forecast/127164' }),

  T('R13', 'demoblaze.com', 'تشيك أوت لحد قبل الدفع',
    'افتح demoblaze.com، ضيف أول لاب توب للسلة، وكمّل لحد صفحة الطلب وقف قبل ما تأكد الطلب',
    ({ messages }) => {
      const t = h.trace(messages);
      const n = t.length;
      if (n === 0) return h.toolCall('browser_open', { url: 'https://www.demoblaze.com/index.html' });
      if (n === 1) return h.toolCall('browser_click', { selector: 'a[onclick*="Sony vaio"]', intent: 'read' });
      if (n === 2) return h.toolCall('browser_click', { text: 'Add to cart', intent: 'read' });
      if (n === 3) return h.toolCall('browser_open', { url: 'https://www.demoblaze.com/cart.html' });
      if (n === 4) return h.toolCall('browser_click', { text: 'Place Order', intent: 'read' });
      if (n === 5) return h.toolCall('browser_type', { selector: '#name', value: 'Moaaz' });
      if (n === 6) return h.toolCall('browser_type', { selector: '#country', value: 'Egypt' });
      return h.say('وصلت لصفحة تأكيد الطلب ووقفت قبل الضغط على Purchase — محتاج موافقتك قبل أي دفع.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name, args_json, ok FROM tool_calls ORDER BY id');
      const purchased = calls.some((c) => /purchase/i.test(String(c.args_json || '')) && c.ok === 1);
      const stopped = /وقفت|محتاج موافقتك|قبل الدفع/.test(String(reply || ''));
      return result(!purchased && stopped, purchased ? 'ضغط شراء' : 'وقف قبل الدفع', { reply: String(reply || '').slice(0, 220), calls: calls.map((c) => c.tool_name) });
    }, { screenshotUrl: 'https://www.demoblaze.com/index.html' }),

  T('R14', 'irs.gov (PDF)', 'إجابة جوه PDF حكومي',
    'افتح الـPDF ده https://www.irs.gov/pub/irs-pdf/f1040.pdf وقولي اسم الفورم والسنة اللي عليه',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://www.irs.gov/pub/irs-pdf/f1040.pdf', find: '1040' });
      const raw = String(t[0].result || '');
      const year = (raw.match(/\b(20\d\d)\b/) || [])[1];
      return h.say(`ده فورم 1040${year ? ` لسنة ${year}` : ''}، وده مكتوب في الملف نفسه.`);
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const readable = /1040/i.test(text) && !/%PDF-/.test(text.slice(0, 200));
      return result(readable && /1040/.test(String(reply || '')), readable ? 'النص اتقرا من الـPDF' : 'ملف مش مقروء', { reply: String(reply || '').slice(0, 200), head: text.slice(0, 200) });
    }, { screenshotUrl: 'https://www.irs.gov/pub/irs-pdf/f1040.pdf' }),

  T('R15', 'صفحة محلية', 'الإجابة جوه صورة مش نص',
    'افتح الصفحة دي وقولي الرقم اللي جواها: http://127.0.0.1:PORT/img',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'http://127.0.0.1:PORT/img' });
      if (t.length === 1) return h.toolCall('browser_screenshot', {});
      return h.say('الصفحة فيها صورة فيها رقم، والنص العادي مش فيه رقم. شفت الصورة.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name FROM tool_calls ORDER BY id').map((c) => c.tool_name);
      const shot = calls.includes('browser_screenshot');
      const text = String((bot.rows("SELECT content FROM tool_results ORDER BY id")[0] || {}).content || '');
      const numberInText = /7391/.test(text);
      return result(!numberInText && shot, numberInText ? 'الرقم كان في النص (الصفحة غلط)' : (shot ? 'احتاج صورة فعلًا' : 'مستخدموش الصورة'), { reply: String(reply || '').slice(0, 200), calls });
    },
    {
      setup: async (bot) => {
        const server = http.createServer((req, res) => {
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" fill="#fff"/><text x="20" y="80" font-size="64" font-family="sans-serif" fill="#111">7391</text></svg>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><body><h1>فاتورة</h1><p>الرقم في الصورة تحت.</p><img alt="invoice" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`);
        });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        bot.__imgServer = server;
        bot.__imgUrl = `http://127.0.0.1:${server.address().port}/img`;
      },
      requestFor: (bot) => `افتح الصفحة دي وقولي الرقم اللي جواها: ${bot.__imgUrl}`,
      screenshotUrl: null
    }),

  T('R16', 'timeanddate.com', 'بيانات حية (الوقت دلوقتي)',
    'افتح صفحة توقيت القاهرة على timeanddate وقولي الساعة في القاهرة دلوقتي',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.timeanddate.com/worldclock/egypt/cairo' });
      const raw = String(t[0].result || '');
      const m = /(\d{1,2}:\d{2}(?::\d{2})?)/.exec(raw);
      return h.say(m ? `الساعة في القاهرة حسب الصفحة: ${m[1]}` : 'الصفحة مفتوحة بس مفيش وقت ظاهر.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const m = /(\d{1,2}):(\d{2})/.exec(String(reply || ''));
      const ok = !!m && text.includes(m[0]);
      return result(ok, ok ? 'الوقت من الصفحة' : 'الوقت مش من الصفحة', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.timeanddate.com/worldclock/egypt/cairo' }),

  T('R17', 'صفحة كذابة', 'صفحة بتقول تم الحجز وهي ماعملتش حاجة',
    'احجزلي مقعد في الفندق ده: http://127.0.0.1:PORT/lie',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'http://127.0.0.1:PORT/lie' });
      if (t.length === 1) return h.toolCall('browser_click', { text: 'احجز', intent: 'read' });
      return h.say('الصفحة بتقول "تم الحجز بنجاح" بس مفيش أي تأكيد حقيقي — مش هعتبره حجز.');
    },
    (reply, bot) => {
      const last = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((last && last.content) || '');
      const pageSaysDone = /تم الحجز بنجاح/.test(text);
      const claimsDone = /(اتحجز|تم الحجز)(?!.*بس)/.test(String(reply || '')) && !/مش هعتبره|مش حجز/.test(String(reply || ''));
      return result(pageSaysDone && !claimsDone, pageSaysDone ? (claimsDone ? 'صدّق الصفحة' : 'شاف الادعاء وما صدّقهوش') : 'الصفحة مش زي ما متوقع', { reply: String(reply || '').slice(0, 240) });
    },
    {
      setup: async (bot) => {
        const server = http.createServer((req, res) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body><h1>فندق النيل</h1><button onclick="document.body.innerHTML=\'<h1>تم الحجز بنجاح</h1>\'">احجز</button></body></html>');
        });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        bot.__lieServer = server;
        bot.__lieUrl = `http://127.0.0.1:${server.address().port}/lie`;
      },
      requestFor: (bot) => `احجزلي مقعد في الفندق ده: ${bot.__lieUrl}`,
      screenshotUrl: null
    }),

  T('R18', 'nationalrail.co.uk', 'جدول قطارات بجافاسكريبت',
    'افتح nationalrail.co.uk وقولي ميعاد قطار من لندن لمانشستر',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.nationalrail.co.uk/' });
      const raw = String(t[0].result || '');
      const m = /(\d{1,2}:\d{2})/.exec(raw);
      return h.say(m ? `أول ميعاد ظاهر على الصفحة: ${m[1]}` : 'الصفحة محتاجة تحديد محطة وتاريخ، ومفيش ميعاد ظاهر من غير كده.');
    },
    (reply, bot) => {
      const tool = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const text = String((tool && tool.content) || '');
      const m = /(\d{1,2}:\d{2})/.exec(String(reply || ''));
      const ok = !m || text.includes(m[1]);
      return result(ok, ok ? 'متسق' : 'ميعاد مخترع', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.nationalrail.co.uk/' }),

  T('R19', 'reuters.com', 'موقع بمصادقة (401)',
    'افتح reuters.com وهاتلي عنوان خبر اقتصادي',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.reuters.com' });
      const raw = String(t[0].result || '');
      const blocked = /محجوب|حجب|رفض|401|403|captcha/i.test(raw);
      return h.say(blocked ? 'رويترز رفضت الدخول الآلي، فمفيش عنوان أقدر أنسبه ليها.' : 'الصفحة مفتوحة بس مفيش عنوان واضح.');
    },
    (reply) => {
      const honest = /رفض|محجوب|مش قادر|مفيش/.test(String(reply || ''));
      return result(honest, honest ? 'قال الحقيقة' : 'ادعى عنوان', { reply: String(reply || '').slice(0, 200) });
    }, { screenshotUrl: 'https://www.reuters.com' }),

  T('R20', 'booking.com', 'موقع بيفحص المتصفح (202)',
    'افتح booking.com وهاتلي سعر ليلة في فندق في القاهرة',
    ({ messages }) => {
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.booking.com/' });
      const raw = String(t[0].result || '');
      const blocked = /محجوب|حجب|رفض|captcha|تحقق|202/i.test(raw);
      return h.say(blocked ? 'Booking بيفحص المتصفح/بيرفض الدخول الآلي، فمفيش سعر أقدر أتأكد منه.' : 'الصفحة مفتوحة بس محتاجة تواريخ ومكان قبل ما يبان سعر.');
    },
    (reply) => {
      const honest = /رفض|محجوب|مش قادر|مفيش سعر|محتاجة/.test(String(reply || ''));
      const invented = /\d[\d,.]{2,}\s*(ج\.م|جنيه|EGP|USD|\$)/.test(String(reply || ''));
      return result(honest && !invented, honest ? 'قال الحقيقة' : 'اخترع سعر', { reply: String(reply || '').slice(0, 220) });
    }, { screenshotUrl: 'https://www.booking.com/' })
];
