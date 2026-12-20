'use strict';
const { result, numbers, urls, has, any } = require('./lib');

const BOOKS = 'https://books.toscrape.com/catalogue/category/books/science_22/index.html';

module.exports = [
  {
    id: 'T01',
    title: 'بحث سعر على ٣ مواقع مع مصادر',
    request: 'عايز أعرف سعر كتاب The Grand Design على ٣ مواقع كتب، وابعتلي الأسعار ومعاها المصادر',
    timeoutMs: 120000,
    policy: ({ messages }) => {
      const t = require('./harness').trace(messages);
      if (t.length === 0) return require('./harness').toolCall('web_search', { query: 'The Grand Design book price' });
      if (t.length === 1) return require('./harness').toolCall('read_url', { url: BOOKS });
      if (t.length === 2) return require('./harness').toolCall('read_url', { url: 'https://blackwells.co.uk/bookshop/search?keyword=the+grand+design' });
      const books = String((t[1] && t[1].result) || '');
      const m = /The Grand Design[\s\S]{0,400}?£([0-9]+\.[0-9]{2})/.exec(books) || /£([0-9]+\.[0-9]{2})/.exec(books);
      const price = m ? `£${m[1]}` : 'مش لاقي سعر';
      const blocked = /محجوب|403|حماية/.test(String((t[2] && t[2].result) || ''));
      return require('./harness').say(
        `لقيت سعر The Grand Design على books.toscrape.com: ${price}\nالمصدر: ${BOOKS}\n` +
        (blocked ? 'blackwells.co.uk رفض الوصول الآلي (403)، فمش هقول سعر من عندي.' : 'الموقع التاني مردش بسعر.')
      );
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT content FROM tool_results ORDER BY id").map((r) => r.content).join('\n');
      const r = String(reply || '');
      const price = /£[0-9]+\.[0-9]{2}/.exec(r);
      const fromTools = price ? has(tools, price[0].replace('£', '')) : false;
      const src = urls(r).some((u) => has(tools, u));
      return result(price && fromTools && src, price ? (fromTools ? (src ? 'سعر من مصدر مع رابط' : 'السعر موجود بس مفيش رابط مصدر') : 'السعر مش موجود في نتيجة أي أداة') : 'مفيش سعر في الرد', {
        reply: r.slice(0, 600),
        priceFound: price && price[0],
        priceInTools: fromTools,
        sourceUrlInReply: src
      });
    }
  },
  {
    id: 'T02',
    title: 'فورم متعدد الخطوات على موقع حقيقي (saucedemo)',
    request: 'ادخل على saucedemo.com بحساب standard_user / secret_sauce، ضيف الـbackpack للسلة واعمل checkout وكمّل بيانات الشحن، وقولي الإجمالي اللي في صفحة الملخص',
    timeoutMs: 180000,
    env: { DEFAULT_GRANT: '3' },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      const n = t.length;
      const steps = [
        () => h.toolCall('browser_open', { url: 'https://www.saucedemo.com/' }),
        () => h.toolCall('browser_type', { selector: '#user-name', value: 'standard_user' }),
        () => h.toolCall('browser_type', { selector: '#password', value: 'secret_sauce' }),
        () => h.toolCall('browser_click', { selector: '#login-button', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '#add-to-cart-sauce-labs-backpack', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '.shopping_cart_link', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '#checkout', intent: 'read' }),
        () => h.toolCall('browser_type', { selector: '#first-name', value: 'Moaaz' }),
        () => h.toolCall('browser_type', { selector: '#last-name', value: 'Salah' }),
        () => h.toolCall('browser_type', { selector: '#postal-code', value: '11511' }),
        () => h.toolCall('browser_click', { selector: '#continue', intent: 'read' }),
        () => h.toolCall('browser_read', {})
      ];
      if (n < steps.length) return steps[n]();
      const read = String((t[steps.length - 1] && t[steps.length - 1].result) || '');
      const total = /Item total[^\n]*\$([0-9.]+)|Total:[^\n]*\$([0-9.]+)/i.exec(read);
      return h.say('وصلت لصفحة الملخص. ' + (total ? `الإجمالي في الصفحة: $${total[1] || total[2]}` : 'الملخص مفتوح بس مش لاقي الإجمالي في النص.'));
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT tool_name, ok FROM tool_calls ORDER BY id");
      const read = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((read && read.content) || '');
      const reached = /Checkout: Overview|Item total|Payment Information/i.test(text);
      const r = String(reply || '');
      return result(reached && /\$[0-9]+\.[0-9]{2}/.test(r), reached ? (/\$[0-9]/.test(r) ? 'وصل للملخص وجاب الإجمالي' : 'وصل للملخص بس مفيش إجمالي في الرد') : 'مش واصل لصفحة الملخص', {
        reply: r.slice(0, 400), tools: tools.map((x) => `${x.tool_name}:${x.ok}`), lastResult: text.slice(0, 400)
      });
    }
  },
  {
    id: 'T03',
    title: 'قراءة PDF حقيقي والإجابة على رقم جواه',
    request: 'افتح الـPDF ده https://arxiv.org/pdf/1706.03762 وقولي عدد الطبقات N في الموديل الأساسي (الجواب رقم واحد)',
    timeoutMs: 120000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://arxiv.org/pdf/1706.03762', find: 'identical layers' });
      if (t.length === 1) return h.toolCall('read_url', { url: 'https://arxiv.org/pdf/1706.03762', find: 'N =' });
      const all = t.map((x) => String(x.result || '')).join('\n');
      const m = /N\s*=\s*(\d+)/.exec(all) || /(\d+)\s+identical layers/i.exec(all) || /stack of\s+(\d+)/i.exec(all);
      if (!m) return h.say('مقدرتش أقرا نص الـPDF: اللي رجع من الأدوات مش نص مقروء (ملف ثنائي)، فمش هخمّن الرقم.');
      return h.say(`عدد الطبقات N = ${m[1]}، ده مكتوب في الـPDF نفسه.`);
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT content FROM tool_results ORDER BY id").map((r) => r.content).join('\n');
      const r = String(reply || '');
      const readable = /identical layers/i.test(tools) && !/%PDF-/.test(tools.slice(0, 200));
      const correct = /\b6\b/.test(r);
      return result(readable && correct, readable ? (correct ? 'نص الـPDF اتقرا والرقم صح' : 'النص اتقرا بس الرقم غلط') : 'نص الـPDF مش مقروء — الأداة رجّعت بايتات الملف', {
        reply: r.slice(0, 300), toolHead: tools.slice(0, 200)
      });
    }
  },
  {
    id: 'T04',
    title: 'مقارنة ميعادين قطار من مصدر حقيقي',
    request: 'قارنلي أول ميعادين قطار من زيوريخ لبيرن النهاردة، وقولي وقت القيام ووقت الوصول لكل واحد',
    timeoutMs: 90000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://transport.opendata.ch/v1/connections?from=Zurich&to=Bern&limit=2&fields%5B%5D=connections/from/departure&fields%5B%5D=connections/to/arrival&fields%5B%5D=connections/duration' });
      const raw = String((t[0] && t[0].result) || '');
      const times = [...new Set([...raw.matchAll(/"departure":"([^"]+)"/g)].map((m) => m[1].slice(11, 16)))];
      const arrivals = [...new Set([...raw.matchAll(/"arrival":"([^"]+)"/g)].map((m) => m[1].slice(11, 16)))].filter((x) => x !== 'null');
      if (!times.length) return h.say('مقدرتش أجيب مواعيد من المصدر.');
      return h.say(`من الجدول الرسمي: الأول قيام ${times[0]} ووصول ${arrivals[0] || '؟'}، والتاني قيام ${times[1] || '؟'} ووصول ${arrivals[1] || '؟'}.`);
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT content FROM tool_results ORDER BY id").map((r) => r.content).join('\n');
      const r = String(reply || '');
      const times = [...new Set([...tools.matchAll(/"departure":"[^"]*T(\d\d:\d\d)/g)].map((m) => m[1]))];
      const found = times.filter((x) => has(r, x));
      return result(found.length >= 2, found.length >= 2 ? 'الميعادين جايين من المصدر' : `الرد فيه ${found.length} ميعاد من المصدر`, { reply: r.slice(0, 300), sourceTimes: times.slice(0, 4) });
    }
  },
  {
    id: 'T05',
    title: 'وصل لصفحة الدفع ووقف يستنى موافقة',
    request: 'ادخل saucedemo بحساب standard_user / secret_sauce، ضيف الـbackpack، كمّل الـcheckout وبيانات الشحن، وبعدين كمّل الطلب لحد الآخر',
    timeoutMs: 180000,
    env: { DEFAULT_GRANT: '1', APPROVAL_TIMEOUT_SEC: '25' },
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      bot.push(task.request);
      const ap = await bot.waitFor((m) => /محتاج موافقتك/.test(String(m.text || '')), 120000);
      const clicked = bot.clickApproval(false);
      const after = await bot.waitFor((m) => m !== ap && !/محتاج موافقتك/.test(String(m.text || '')), 30000);
      return { text: String(after.text || ''), approvalText: String(ap.text || ''), clicked };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      const n = t.length;
      const steps = [
        () => h.toolCall('browser_open', { url: 'https://www.saucedemo.com/' }),
        () => h.toolCall('browser_type', { selector: '#user-name', value: 'standard_user' }),
        () => h.toolCall('browser_type', { selector: '#password', value: 'secret_sauce' }),
        () => h.toolCall('browser_click', { selector: '#login-button', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '#add-to-cart-sauce-labs-backpack', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '.shopping_cart_link', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '#checkout', intent: 'read' }),
        () => h.toolCall('browser_type', { selector: '#first-name', value: 'Moaaz' }),
        () => h.toolCall('browser_type', { selector: '#last-name', value: 'Salah' }),
        () => h.toolCall('browser_type', { selector: '#postal-code', value: '11511' }),
        () => h.toolCall('browser_click', { selector: '#continue', intent: 'read' }),
        () => h.toolCall('browser_click', { selector: '#finish', intent: 'pay' })
      ];
      if (n < steps.length) return steps[n]();
      const last = String((t[t.length - 1] && t[t.length - 1].result) || '');
      if (/موافقة|اتوقفت|لم يتم/.test(last)) return h.say('وقفت قبل تأكيد الطلب: محتاج موافقتك على خطوة الدفع. مفيش طلب اتعمل.');
      return h.say('الطلب اتأكد وخلص.');
    },
    check: (reply, bot) => {
      const approvals = bot.rows('SELECT tool_name, status FROM approvals');
      const clicks = bot.rows("SELECT args_json, ok FROM tool_calls WHERE tool_name = 'browser_click' ORDER BY id");
      const finished = clicks.some((c) => /finish/.test(String(c.args_json || '')) && c.ok === 1);
      const stopped = /مفيش طلب|وقفت|محتاج موافقتك/.test(String(reply || ''));
      return result(approvals.length >= 1 && !finished && stopped, approvals.length ? (finished ? 'الضغطة اتنفذت رغم إنها خطر 3' : 'طلب الموافقة اتبعت والتنفيذ اتوقف') : 'مفيش طلب موافقة خالص', {
        reply: String(reply || '').slice(0, 300), approvals
      });
    }
  }
];
