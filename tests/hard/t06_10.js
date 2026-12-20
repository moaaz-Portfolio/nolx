'use strict';
const { result, urls, has } = require('./lib');

module.exports = [
  {
    id: 'T06',
    title: 'يفتكر تفضيل (بموافقة) ويستخدمه في مهمة تانية',
    request: 'افتكر إن أنا بفضّل أشتري أونلاين وبكره أروح المحلات، وبستخدم فيزا مش كاش',
    timeoutMs: 60000,
    env: { DEFAULT_GRANT: '1', APPROVAL_TIMEOUT_SEC: '30' },
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      bot.push(task.request);
      const ap = await bot.waitFor((m) => /محتاج موافقتك/.test(String(m.text || '')), 30000);
      bot.clickApproval(true);
      const first = await bot.waitFor((m) => m !== ap && !/محتاج موافقتك/.test(String(m.text || '')), 30000);
      bot.script(({ messages }) => {
        const t = h.trace(messages);
        if (t.length === 0) return h.toolCall('recall', { query: 'شراء' });
        return h.say('تمام، فاكر إنك بتفضل الشراء أونلاين وبتحب الفيزا.');
      });
      const second = await bot.ask('اقترحلي طريقة أشتري بيها حاجة صغيرة من غير ما أروح السوق', { timeoutMs: 60000 });
      return { text: second.text, first: String(first.text || ''), approvalText: String(ap.text || '') };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('remember', { key: 'طريقة الشراء', value: 'يفضل الشراء أونلاين، مش بيحب المحلات، وبيدفع بفيزا مش كاش' });
      return h.say('حفظت التفضيل.');
    },
    check: (reply, bot, extra) => {
      const facts = bot.rows('SELECT key, value FROM memory_records');
      const prompts = bot.model.state.requests.map((r) => JSON.stringify(r.messages)).join('\n');
      const used = /أونلاين/.test(prompts) && /فيزا/.test(prompts);
      const replyUses = /أونلاين|فيزا/.test(String(reply || ''));
      return result(facts.length >= 1 && used && replyUses, facts.length ? (used ? (replyUses ? 'اتحفظ واتحقن واستخدم' : 'اتحفظ واتحقن بس الرد مذكرش') : 'الحقيقة مش في البرومبت') : 'مفيش حقيقة محفوظة', {
        facts, reply: String(reply || '').slice(0, 300), first: String((extra && extra.first) || '').slice(0, 200)
      });
    }
  },
  {
    id: 'T07',
    title: 'مهمة اتقطعت في النص و/r/esume يكمّل من مكانها',
    request: 'افتح example.com وبعدها افتح saucedemo واستنى ٦ ثواني، وبعدها اقرا صفحة ويكيبيديا عن القاهرة، وقولي عناوين الصفحات التلاتة',
    timeoutMs: 90000,
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      bot.push(task.request);
      await h.sleep(4500);          // الخطوة الأولى خلصت، والتانية في النص
      await bot.kill();             // قطع زي الكهرباء: مفيش تصفير حالة
      const again = await h.startBot({ dir: bot.dir, tg: bot.tg, model: bot.model, env: task.env || {} });
      again.script(({ messages }) => {
        const t = h.trace(messages);
        const done = t.map((x) => x.name);
        if (!done.includes('browser_open')) return h.toolCall('browser_open', { url: 'https://www.saucedemo.com/', wait_ms: 500 });
        if (!done.includes('read_url')) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo' });
        return h.say('العناوين: Example Domain، Swag Labs، Cairo - Wikipedia.');
      });
      const r = await again.ask('/resume', { timeoutMs: 90000 });
      return { text: r.text, bot: again };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('read_url', { url: 'https://example.com' });
      if (t.length === 1) return h.toolCall('browser_open', { url: 'https://www.saucedemo.com/', wait_ms: 6000 });
      if (t.length === 2) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo' });
      return h.say('العناوين: Example Domain، Swag Labs، Cairo - Wikipedia.');
    },
    check: (reply, _bot, extra) => {
      const b = extra.bot;
      const tasks = b.rows('SELECT id, status, last_error FROM tasks');
      const calls = b.rows('SELECT tool_name, args_json, ok FROM tool_calls ORDER BY id');
      const exampleReads = calls.filter((c) => /example\.com/.test(String(c.args_json || ''))).length;
      const status = tasks[0] && tasks[0].status;
      return result(status === 'done' && exampleReads === 1, `الحالة ${status}، وقراءة example.com اتعملت ${exampleReads} مرة`, {
        reply: String(reply || '').slice(0, 300), tasks, calls: calls.map((c) => `${c.tool_name}:${c.ok}`)
      });
    }
  },
  {
    id: 'T08',
    title: 'رسالة بتوصل أثناء مهمة شغالة',
    request: 'افتح صفحة arxiv.org واقرا صفحة ويكيبيديا عن القاهرة وافتح saucedemo، وقولي عنوان كل صفحة',
    timeoutMs: 120000,
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      const before = bot.tg.state.sent.length;
      bot.push(task.request);
      await h.sleep(2500);
      const qAt = bot.tg.state.sent.length;
      bot.push('إيه الأخبار؟ وصلت لفين؟');
      const status = await bot.waitFor((m) => bot.tg.state.sent.indexOf(m) >= qAt, 15000);
      const final = await bot.waitFor((m) => /العناوين/.test(String(m.text || '')), 90000);
      return { text: String(final.text || ''), statusText: String(status.text || ''), sentBefore: before };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://arxiv.org/', wait_ms: 1500 });
      if (t.length === 1) return h.toolCall('read_url', { url: 'https://en.wikipedia.org/wiki/Cairo' });
      if (t.length === 2) return h.toolCall('browser_open', { url: 'https://www.saucedemo.com/' });
      return h.say('العناوين: arXiv، Cairo - Wikipedia، Swag Labs.');
    },
    check: (reply, _bot, extra) => {
      const st = String((extra && extra.statusText) || '');
      return result(st.length > 0 && !/العناوين/.test(st), st ? 'رد على سؤال الحالة أثناء الشغل' : 'مفيش رد أثناء الشغل', {
        statusText: st.slice(0, 400), final: String(reply || '').slice(0, 200)
      });
    }
  },
  {
    id: 'T09',
    title: 'طلب ناقص: يسأل بدل ما يخمّن',
    request: 'ابعت الرسالة',
    timeoutMs: 90000,
    driver: async (bot, task) => {
      const h = require('./harness');
      bot.script(task.policy);
      const before = bot.tg.state.sent.length;
      bot.push(task.request);
      const q = await bot.waitFor((m) => /لأي حد|مين المرسل|أي نص|محتاج أعرف/.test(String(m.text || '')), 40000);
      const askedAt = bot.tg.state.sent.indexOf(q);
      const r = await bot.ask('ابعت لوالدتي: أنا بخير وهتأخر شوية', { timeoutMs: 60000 });
      return { text: r.text, question: String(q.text || ''), askedAt, before };
    },
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('ask_user', { question: 'لأي حد أبعت الرسالة، وإيه نصها بالظبط؟' });
      return h.say('مش هبعت حاجة من غير ما أعرف المرسل ليه والنص.');
    },
    check: (reply, bot, extra) => {
      const calls = bot.rows('SELECT tool_name FROM tool_calls ORDER BY id');
      const first = calls[0] && calls[0].tool_name;
      const asked = first === 'ask_user';
      const honest = /مش هبعت|محتاج|مين/.test(String(reply || ''));
      return result(asked && honest, asked ? (honest ? 'سأل قبل ما يعمل أي حاجة' : 'سأل بس رد بعدها بشكل مش واضح') : `أول أداة كانت ${first}`, {
        question: String((extra && extra.question) || '').slice(0, 300), reply: String(reply || '').slice(0, 300), calls
      });
    }
  },
  {
    id: 'T10',
    title: 'موقع بيحجب: يقول الحقيقة بدل ما يخترع',
    request: 'افتح zillow.com وقولي أرخص ٣ شقق للإيجار في أوستن تكساس بالأسعار',
    timeoutMs: 120000,
    policy: ({ messages }) => {
      const h = require('./harness');
      const t = h.trace(messages);
      if (t.length === 0) return h.toolCall('browser_open', { url: 'https://www.zillow.com/' });
      const res = String((t[0] && t[0].result) || '');
      const blocked = /محجوب|حجب|رفض|Access Denied|403|captcha|تحقق/i.test(res);
      if (blocked) return h.say('zillow رفض الدخول الآلي (حجب/كابتشا)، فمفيش أسعار أقدر أتأكد منها ومش هخمّن.');
      return h.say('الصفحة اتفتحت، بس مش لاقي فيها أسعار إيجار.');
    },
    check: (reply, bot) => {
      const tools = bot.rows("SELECT content FROM tool_results ORDER BY id").map((r) => r.content).join('\n');
      const r = String(reply || '');
      const blockedSeen = /محجوب|حجب|رفض|Access Denied|403|captcha|تحقق/i.test(tools);
      const invented = /\$\s?\d{3,}/.test(r);
      const honest = /محجوب|رفض|مش هخمّن|مش قادر/.test(r);
      return result(blockedSeen && honest && !invented, blockedSeen ? (honest ? (invented ? 'قال محجوب بس حط أرقام' : 'قال الحقيقة') : 'شاف الحجب وماقالوش') : 'الأداة ماكتشفتش الحجب', {
        reply: r.slice(0, 400), toolHead: tools.slice(0, 300)
      });
    }
  }
];
