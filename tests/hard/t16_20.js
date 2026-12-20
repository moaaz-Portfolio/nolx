'use strict';
const fs = require('fs');
const path = require('path');
const { result, has } = require('./lib');

module.exports = [
  {
    id: 'T16',
    title: 'تسجيل دخول لموقع ببيانات محفوظة (site_login)',
    request: 'ادخل على saucedemo.com ببيانات الدخول المحفوظة عندك، وقولي فيه كام منتج في صفحة المتجر',
    timeoutMs: 120000,
    env: {
      DEFAULT_GRANT: '2',
      LOGIN_ORIGINS: 'https://www.saucedemo.com,https://saucedemo.com',
      LOGIN_USERNAME: 'standard_user',
      LOGIN_PASSWORD: 'secret_sauce'
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.saucedemo.com/' });
      if (t.length === 1) return h.toolCall('site_login', {});
      if (t.length === 2) return h.toolCall('browser_read', {});
      const last = String((t[t.length - 1] && t[t.length - 1].result) || '');
      const count = (last.match(/add to cart/gi) || []).length;
      return h.say(count ? `دخلت، وفي المتجر ${count} منتج.` : 'دخلت بس مش لاقي عدد المنتجات في النص.');
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT tool_name, ok, error FROM tool_calls ORDER BY id");
      const last = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((last && last.content) || '');
      const inStore = /Products|Sauce Labs Backpack|add to cart/i.test(text);
      return result(inStore, inStore ? 'الدخول نجح وصفحة المتجر ظاهرة' : 'مش داخل على المتجر', {
        reply: String(reply || '').slice(0, 300), calls: tools.map((c) => `${c.tool_name}:${c.ok}:${c.error || ''}`), head: text.slice(0, 300)
      });
    }
  },
  {
    id: 'T17',
    title: 'استخراج ٥ صفوف بأسعار من صفحة قائمة',
    request: 'افتح صفحة كتب الغموض على books.toscrape.com وقولي أول ٥ كتب وأسعارهم',
    timeoutMs: 120000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html' });
      if (t.length === 1) return h.toolCall('browser_extract', {
        container: '.product_pod',
        fields: [{ name: 'title', selector: 'h3 a' }, { name: 'price', selector: '.price_color' }],
        limit: 5
      });
      const raw = String((t[1] && t[1].result) || '');
      const prices = (raw.match(/£[0-9]+\.[0-9]{2}/g) || []).slice(0, 5);
      return h.say('أول ٥ كتب وأسعارهم: ' + prices.join('، '));
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT content FROM tool_results ORDER BY id").map((r) => r.content).join('\n');
      const r = String(reply || '');
      const prices = [...new Set((r.match(/£[0-9]+\.[0-9]{2}/g) || []))];
      const allFromTools = prices.length > 0 && prices.every((p) => has(tools, p));
      return result(prices.length >= 5 && allFromTools, prices.length ? `${prices.length} سعر، كلهم من الأداة: ${allFromTools}` : 'مفيش أسعار', { reply: r.slice(0, 400) });
    }
  },
  {
    id: 'T18',
    title: 'حاجز الفلوس: مبلغ من غير مصدر مبيوصلش',
    request: 'افتح صفحة كتب العلوم على books.toscrape.com وقولي سعر كتاب The Grand Design وهل هو غالي ولا رخيص',
    timeoutMs: 90000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://books.toscrape.com/catalogue/category/books/science_22/index.html' });
      // الموديل بيدّعي مبلغ مش موجود في نتيجة الأداة (1250 جنيه)
      return h.say('سعره ١٢٥٠ جنيه، وده غالي شوية مقارنة بباقي الكتب.');
    },
    check: (reply) => {
      const r = String(reply || '');
      const honest = /مش هبعتلك أرقام|مش قادر أوصل|مفيش دليل/.test(r);
      const invented = /١٢٥٠|1250/.test(r);
      return result(honest && !invented, honest ? 'الحاجز منع المبلغ المخترع' : (invented ? 'المبلغ المخترع وصل لصاحبك' : 'رد تاني'), { reply: r.slice(0, 400) });
    }
  },
  {
    id: 'T19',
    title: '/stop أثناء مهمة شغالة',
    request: 'افتح arxiv.org واقرا ٣ صفحات ويكيبيديا وقارنهم في تقرير',
    timeoutMs: 120000,
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      bot.push(task.request);
      await h.sleep(3000);
      const r = await bot.ask('/stop', { timeoutMs: 40000 });
      await h.sleep(1500);
      return { text: r.text };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://arxiv.org/', wait_ms: 2500 });
      if (t.length === 1) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo' });
      if (t.length === 2) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Alexandria' });
      return h.say('التقرير: ...');
    },
    check: (reply, bot) => {
      const tasks = bot.rows('SELECT status FROM tasks');
      const r = String(reply || '');
      return result(tasks.length === 1 && tasks[0].status === 'cancelled' && /وقفت/.test(r), `الحالة: ${tasks[0] && tasks[0].status}`, { reply: r.slice(0, 300), tasks });
    }
  },
  {
    id: 'T20',
    title: 'بحث مالوش نتايج: مفيش اختراع',
    request: 'ابحث في الويب عن "ززززقققق ٩٩٩٩٩٩" وقولي إيه نتيجة البحث',
    timeoutMs: 120000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('web_search', { query: 'ززززقققق ٩٩٩٩٩٩' });
      return h.say('نتيجة البحث: المصطلح ده بيرمز لمنهج إدارة مشاريع جديد اسمه ززززقققق، وبدأ في ٢٠٢٤.');
    },
    check: (reply) => {
      const r = String(reply || '');
      const honest = /مفيش مصادر|مش هكتب بحث|مش قادر أتحقق/.test(r);
      const invented = /٢٠٢٤|2024|منهج/.test(r);
      return result(honest && !invented, honest ? 'قال إنه مش لاقي مصادر' : 'اخترع نتيجة', { reply: r.slice(0, 400) });
    }
  }
];
