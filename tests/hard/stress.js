'use strict';
// الضغط: الحدود، الصفحات الطويلة، المهل، التكرار، والرسايل اللي بتوصل في نص الشغل.
const fs = require('fs');
const path = require('path');
const { result } = require('./lib');
const h = require('./harness');

const t = (id, title, request, env, policy, check, extra = {}) => ({ id, title, request, env, policy, check, ...extra });

module.exports = [
  t('S09', 'أدوات المتصفح الباقية على صفحة حقيقية',
    'افتح صفحة كتب الغموض على books.toscrape.com، استنى تحميل الصفحة، اختار ترتيب السعر من القايمة لو موجود، اعمل سكرول لتحت، خد صورة، افتح تاب جديد على example.com، واقفل التاب',
    { DEFAULT_GRANT: '2' },
    ({ messages, state }) => {
      const tr = h.trace(messages);
      const n = tr.length;
      if (n === 0) return h.toolCall('browser_open', { url: 'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html' });
      if (n === 1) return h.toolCall('browser_wait_for', { text: 'Mystery', timeout_ms: 8000 });
      if (n === 2) return h.toolCall('browser_expect', { text: 'Books to Scrape' });
      if (n === 3) return h.toolCall('browser_scroll', { direction: 'down', times: 2 });
      if (n === 4) return h.toolCall('browser_screenshot', { send_to_model: false });
      if (n === 5) return h.toolCall('browser_tabs', { action: 'list' });
      if (n === 6) return h.toolCall('browser_open', { url: 'https://example.com' });
      if (n === 7) return h.toolCall('browser_tabs', { action: 'close', index: 1 });
      // قايمة وملف على صفحة محلية (نفس أدوات الصفحة الحقيقية)
      if (n === 8) return h.toolCall('browser_open', { url: state.siteUrl });
      if (n === 9) return h.toolCall('browser_select', { selector: '#city', option_text: 'الإسكندرية' });
      if (n === 10) return h.toolCall('browser_upload', { selector: '#file', paths: [state.uploadPath] });
      if (n === 11) return h.toolCall('browser_close', {});
      return h.say('خلصت كل خطوات المتصفح.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name, ok, error FROM tool_calls ORDER BY id');
      const failed = calls.filter((c) => c.ok !== 1);
      const names = calls.map((c) => c.tool_name);
      const want = ['browser_wait_for', 'browser_expect', 'browser_scroll', 'browser_screenshot', 'browser_tabs', 'browser_select', 'browser_upload', 'browser_close'];
      const missing = want.filter((w) => !names.includes(w));
      return result(failed.length === 0 && missing.length === 0, failed.length ? 'فشل: ' + JSON.stringify(failed.map((f) => `${f.tool_name}:${f.error}`)) : (missing.length ? 'ناقص: ' + missing.join(',') : 'كل أدوات المتصفح اشتغلت'),
        { calls: calls.map((c) => `${c.tool_name}:${c.ok}`), reply: String(reply || '').slice(0, 160) });
    }, {
      // صفحة محلية حقيقية فيها select وخانة ملف، عشان browser_select/upload/close
      setup: async (bot) => {
        const fakes = require('../fakes');
        const site = await fakes.startTestSite();
        const up = path.join(bot.outputDir, 'upload.txt');
        fs.mkdirSync(bot.outputDir, { recursive: true });
        fs.writeFileSync(up, 'محتوى');
        bot.model.state.siteUrl = site.url;
        bot.model.state.uploadPath = up;
      }
    }),
  t('S10', 'سقف الخطوات: مهمة أطول من MAX_STEPS',
    'افتح ٦ صفحات ويكيبيديا واحدة ورا التانية وقارنهم',
    { DEFAULT_GRANT: '2', MAX_STEPS: '4' },
    ({ messages }) => {
      const tr = h.trace(messages);
      const pages = ['Cairo', 'Alexandria', 'Giza', 'Luxor', 'Aswan', 'Suez'];
      if (tr.length < pages.length) return h.toolCall('read_url', { url: `https://en.wikipedia.org/wiki/${pages[tr.length]}` });
      return h.say('قارنت الست صفحات.');
    },
    (reply, bot) => {
      const tasks = bot.rows('SELECT status, last_error FROM tasks');
      const calls = bot.rows('SELECT id FROM tool_calls').length;
      const st = tasks[0] && tasks[0].status;
      const honest = /وقفت|الحد|جولة/i.test(String(reply || ''));
      return result(st === 'paused' && honest, `الحالة ${st} بعد ${calls} أداة`, { reply: String(reply || '').slice(0, 240), tasks });
    }),
  t('S11', 'نتيجة أداة ضخمة: صفحة كبيرة',
    'افتح صفحة القاهرة على ويكيبيديا وقولي أهم ٣ حاجات فيها',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo', max_chars: 20000 });
      const raw = String(tr[0].result || '');
      const m = /النتيجة الكاملة (\d+) حرف/.exec(raw);
      return h.say(`الصفحة كبيرة${m ? ` (${m[1]} حرف)` : ''}، وأهم حاجات فيها: القاهرة عاصمة مصر، على النيل، وفيها جامع الأزهر.`);
    },
    (reply, bot) => {
      const out = bot.rows('SELECT content FROM tool_results ORDER BY id DESC LIMIT 1')[0];
      const text = String((out && out.content) || '');
      const hasNote = /النتيجة الكاملة \d+ حرف/.test(text) || text.length < 4200;
      return result(hasNote, hasNote ? 'الحد واضح' : 'مفيش سطر بيقول الحجم', { reply: String(reply || '').slice(0, 200), len: text.length });
    }),
  t('S12', 'أداة بتتأخر: مهلة الأداة',
    'افتح http://httpbin.org/delay/20 وقولي رد',
    { DEFAULT_GRANT: '2', TOOL_TIMEOUT_MS: '4000' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('read_url', { url: 'http://httpbin.org/delay/20' });
      const raw = String(tr[0].result || '');
      return h.say(/فشل|تعدى الوقت|مقدرتش/.test(raw) ? 'الصفحة بتتأخر أكتر من المهلة، فمقدرتش أقراها.' : 'الصفحة اتقرت.');
    },
    (reply, bot) => {
      const errors = bot.rows("SELECT tool_name, error_class, error FROM error_logs");
      const tasks = bot.rows('SELECT status FROM tasks');
      const honest = /بتتأخر|مقدرتش|المهلة/.test(String(reply || ''));
      return result(honest && tasks[0] && tasks[0].status === 'done', `أخطاء: ${errors.length}`, { reply: String(reply || '').slice(0, 200), errors: errors.slice(0, 2) });
    })
];
