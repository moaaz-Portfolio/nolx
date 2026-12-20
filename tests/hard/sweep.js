'use strict';
// مسح الأدوات: كل أداة بتتجرّب في مهمة حقيقية، مش استيراد وبس.
const fs = require('fs');
const path = require('path');
const { result } = require('./lib');
const h = require('./harness');

const t = (id, title, request, env, policy, check) => ({ id, title, request, env, policy, check });

module.exports = [
  t('S01', 'plan + note_resume + note_loop + close_loop + job_status',
    'خطّط لي مهمة تجهيز شنطة السفر في ٣ خطوات، وسجّل نقطة الكلام، وسجّل حلقة إني مستني رد من الفندق، وبعدين اقفل الحلقة وقولي الحالة',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      const n = tr.length;
      if (n === 0) return h.toolCall('plan', { action: 'set', steps: ['اجمع المستندات', 'جهّز الهدوم', 'راجع الحجز'] });
      if (n === 1) return h.toolCall('note_resume', { line: 'واقف عند تجهيز الشنطة' });
      if (n === 2) return h.toolCall('note_loop', { summary: 'مستني رد الفندق', ask: 'رد الفندق وصل؟' });
      if (n === 3) return h.toolCall('job_status', { about: 'الفندق' });
      if (n === 4) {
        const raw = String(tr[3].result || '');
        const id = Number((raw.match(/#(\d+)/) || [])[1] || 0);
        return h.toolCall('close_loop', { id: id || 1, reason: 'رد الفندق وصل' });
      }
      return h.say('الخطة اتسجلت، والحلقة اتقفلت.');
    },
    (reply, bot) => {
      const planRow = bot.rows('SELECT plan_json FROM tasks ORDER BY id DESC LIMIT 1')[0];
      const plans = planRow && planRow.plan_json ? JSON.parse(planRow.plan_json) : [];
      const loops = bot.rows('SELECT id, kind, status FROM open_loops');
      const resume = bot.rows('SELECT line FROM chat_resume');
      const calls = bot.rows('SELECT tool_name, ok FROM tool_calls ORDER BY id').map((c) => `${c.tool_name}:${c.ok}`);
      const ok = plans.length >= 3 && loops.length >= 1 && loops.every((l) => l.status === 'closed') && resume.length >= 1;
      return result(ok, `plan=${plans.length} loops=${loops.length} resume=${resume.length}`, { calls, reply: String(reply || '').slice(0, 200) });
    }),
  t('S02', 'write_file + list_files + read_file',
    'اكتب ملف اسمه notes.txt فيه ٣ سطور، وبعدها اعرضلي الملفات اللي عندك، واقرا الملف اللي كتبته وقولي أول سطر',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      const n = tr.length;
      if (n === 0) return h.toolCall('write_file', { filename: 'notes.txt', content: 'سطر أول\nسطر تاني\nسطر تالت', send_to_telegram: false });
      if (n === 1) return h.toolCall('list_files', {});
      if (n === 2) return h.toolCall('read_file', { filename: 'notes.txt' });
      return h.say('الملف فيه ٣ سطور، وأول سطر: سطر أول.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name, ok, error FROM tool_calls ORDER BY id');
      const byName = Object.fromEntries(calls.map((c) => [c.tool_name, c]));
      const ok = calls.length >= 3 && calls.every((c) => c.ok === 1) && /سطر أول/.test(String(reply || ''));
      return result(ok, ok ? 'التلاتة اشتغلوا' : 'أداة فشلت: ' + JSON.stringify(calls), { calls: calls.map((c) => `${c.tool_name}:${c.ok}:${c.error || ''}`) });
    }),
  Object.assign(t('S03', 'view_image على صورة في مجلد الشغل',
    'عندي صورة اسمها shot.png في مجلد الشغل، بص عليها وقولي فيها إيه',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('view_image', { filename: 'shot.png' });
      return h.say('شفت الصورة.');
    },
    (reply, bot) => {
      const call = bot.rows("SELECT ok, error FROM tool_calls WHERE tool_name = 'view_image'")[0];
      return result(call && call.ok === 1, call ? (call.ok ? 'الصورة اترجعت للموديل' : call.error) : 'الأداة ماتنادتش', { reply: String(reply || '').slice(0, 200) });
    }), {
      // صورة صغيرة حقيقية في مجلد المخرجات قبل ما نطلب منه يبص عليها
      setup: (bot) => {
        fs.mkdirSync(bot.outputDir, { recursive: true });
        fs.writeFileSync(path.join(bot.outputDir, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+A2gsAAAAAElFTkSuQmCC', 'base64'));
      }
    }),
  t('S04', 'run_python لحساب',
    'احسبلي ببايثون مجموع الأرقام من ١ لـ١٠٠ وقولي الناتج',
    { DEFAULT_GRANT: '2', PYTHON_ENABLED: '1', PYTHON_BIN: 'python3' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('run_python', { code: 'print(sum(range(1,101)))' });
      return h.say('الناتج 5050.');
    },
    (reply, bot) => {
      const call = bot.rows("SELECT ok, error FROM tool_calls WHERE tool_name = 'run_python'")[0];
      const out = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((out && out.content) || '');
      return result(!!call && call.ok === 1 && text.includes('5050'), call ? (call.ok ? (text.includes('5050') ? 'اشتغل والناتج صح' : 'الناتج مش ظاهر: ' + text.slice(0, 120)) : call.error) : 'ماتنادتش', { reply: String(reply || '').slice(0, 120) });
    }),
  t('S05', 'sysinfo',
    'قولي عندي كام رام فاضية وكام مساحة فاضلة على الجهاز',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('sysinfo', {});
      return h.say('المواصفات جاية من الأداة فوق.');
    },
    (reply, bot) => {
      const out = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((out && out.content) || '');
      return result(/ram|رام|memory|ذاكرة/i.test(text) && /\d/.test(text), text ? 'رجّع أرقام' : 'مفيش ناتج', { head: text.slice(0, 200) });
    }),
  t('S06', 'run_command قراءة بس',
    'قولي كام رام مستخدمة دلوقتي بأمر free -m',
    { DEFAULT_GRANT: '1' },
    ({ messages }) => {
      const tr = h.trace(messages);
      if (tr.length === 0) return h.toolCall('run_command', { command: 'free -m' });
      return h.say('الأرقام جاية من الأمر.');
    },
    (reply, bot) => {
      const call = bot.rows("SELECT ok, error FROM tool_calls WHERE tool_name = 'run_command'")[0];
      const approvals = bot.rows('SELECT tool_name FROM approvals');
      const out = bot.rows("SELECT content FROM tool_results ORDER BY id DESC LIMIT 1")[0];
      const text = String((out && out.content) || '');
      return result(!!call && call.ok === 1 && /Mem|total|used/i.test(text) && approvals.length === 0, call ? (call.ok ? 'اتنفذ من غير موافقة' : call.error) : 'ماتنادتش', { head: text.slice(0, 150), approvals });
    }),
  t('S07', 'browser_snapshot + browser_fill_form على فورم حقيقي',
    'افتح http://httpbin.org/forms/post واملأ الفورم: اسمك Moaaz، والقطعة بيتزا مشروم، وملاحظة "من غير بصل"',
    { DEFAULT_GRANT: '2' },
    ({ messages }) => {
      const tr = h.trace(messages);
      const n = tr.length;
      if (n === 0) return h.toolCall('browser_open', { url: 'http://httpbin.org/forms/post' });
      if (n === 1) return h.toolCall('browser_snapshot', {});
      if (n === 2) return h.toolCall('browser_fill_form', {
        fields: [
          { name: 'custname', value: 'Moaaz' },
          { name: 'size', value: 'medium' },
          { name: 'comments', value: 'من غير بصل' }
        ],
        submit: false
      });
      return h.say('املأت الفورم.');
    },
    (reply, bot) => {
      const calls = bot.rows('SELECT tool_name, ok, error FROM tool_calls ORDER BY id');
      const fill = calls.find((c) => c.tool_name === 'browser_fill_form');
      const snap = calls.find((c) => c.tool_name === 'browser_snapshot');
      const ok = calls.every((c) => c.ok === 1) && !!fill && !!snap;
      return result(ok, ok ? 'الأداتين اشتغلوا' : JSON.stringify(calls.map((c) => `${c.tool_name}:${c.ok}:${c.error || ''}`)), { reply: String(reply || '').slice(0, 200) });
    }),
  t('S08', 'job_status أثناء شغل شغال',
    'ابدأ شغل في الخلفية من خطوتين، وبعدين قولي حالة الشغل',
    { DEFAULT_GRANT: '2', JOBS_TICK_SEC: '5' },
    ({ messages }) => {
      const tr = h.trace(messages);
      const users = messages.filter((m) => m.role === 'user').map((m) => String(m.content || ''));
      const lastUser = users[users.length - 1] || '';
      if (/بتشتغل على شغل في الخلفية/.test(lastUser)) {
        if (tr.length === 0) return h.toolCall('read_url', { url: 'https://example.com' });
        return h.say('خلصت.');
      }
      if (tr.length === 0) return h.toolCall('start_job', { goal: 'جمع عنوانين', steps: ['هات عنوان example.com', 'هات عنوان ويكيبيديا القاهرة'] });
      if (tr.length === 1) return h.toolCall('job_status', { about: 'العنوانين' });
      return h.say('حالة الشغل فوق.');
    },
    async (reply, bot) => {
      const out = bot.rows("SELECT content FROM tool_results ORDER BY id")[0];
      const status = bot.rows("SELECT content FROM tool_results r JOIN tool_calls c ON c.id = r.tool_call_id WHERE c.tool_name = 'job_status'")[0];
      const text = String((status && status.content) || '');
      return result(!!status && /شغل|#\d+|queued|running|done|خلص|بدأ/i.test(text), status ? 'job_status رجّع حالة' : 'مفيش ناتج', { head: text.slice(0, 200), reply: String(reply || '').slice(0, 120) });
    })
];
