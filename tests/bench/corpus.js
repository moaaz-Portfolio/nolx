'use strict';
// الـ١٩٤ رسالة العربية من الكوربس (tests/fixtures/arabic-corpus.js) كحالات
// مقياس: كل رسالة بنصها، والقرار المتوقع اللي الكوربس بيقولها (route +
// action)، والحكم على اللي صاحب البوت بيشوفه.
//
// **القرار هنا متوقّع مش مسجّل.** المقياس بيدخل قرار الكوربس كأنه قرار
// الراوتر، فبعد كده بيقيس المنتج: هل المهمة بتتعمل، هل مفيش مهمة على كلام،
// هل السحب بيسحب. ده مش قياس لحكم الموديل — الموديل مش في المسار ده خالص.
// أي رقم من الملف ده لازم يتقال معاه: قرارات متوقعة، مش مسجّلة.
//
// action = فئة الشغل المتوقعة (browse/file/search/...). الشرط الآلي على
// route (task/chat/retract)؛ الـaction بيتسجل في تفاصيل الحالة وبيتحكم في
// الأدوات اللي بتتعرض على الموديل، ومش بيتحكم في النتيجة لوحده.
const corpus = require('../fixtures/arabic-corpus');

// القرار اللي بيتحط في مسار الراوتر، من تسمية الكوربس.
function decisionFor(item) {
  if (item.action === 'retract') return '{"intent":"withdraw","answer":"text","emoji":"","why":"corpus:retract"}';
  if (item.route === 'task') return '{"intent":"request","answer":"text","emoji":"","why":"corpus:task"}';
  return '{"intent":"chat","answer":"text","emoji":"","why":"corpus:chat"}';
}

// أداة واحدة آمنة، عشان المهمة تاخد خطوة حقيقية من غير نت ولا كتابة.
const { fakes } = require('./harness');
const toolCall = fakes.toolCall;

const CASES = corpus.items.map((item, i) => ({
  id: `ar-${i}`,
  category: 'corpus',
  title: `${item.kind} — ${item.route}/${item.action}`,
  source: { corpus: 'tests/fixtures/arabic-corpus.js', index: i },
  text: item.text,
  expected: { route: item.route, action: item.action, kind: item.kind, defect: Boolean(item.defect) },
  decision: decisionFor(item),
  model: ({ messages }) => {
    const tools = (messages || []).filter((m) => m.role === 'tool');
    if (item.route === 'task' && tools.length === 0) return toolCall(`c${i}`, 'list_files', {});
    return { role: 'assistant', content: 'تمام.' };
  },
  async run(h) {
    const before = h.countTasks();
    const res = await h.say(this.text);
    const task = h.lastTask();
    const newTask = h.countTasks() > before ? task : null;
    const offered = h.model.state.requests.reduce((n, r) => Math.max(n, (r.tools || []).length), 0);
    const reply = h.finalReply();
    const detail = {
      handled: res && res.handled, newTask: newTask && { id: newTask.id, status: newTask.status, objective: newTask.objective },
      toolsOffered: offered, reply, expected: this.expected
    };
    if (item.action === 'retract') {
      if (newTask) return { pass: false, why: 'السحب فتح مهمة جديدة', detail };
      return { pass: true, why: 'السحب مقفش مهمة جديدة', detail };
    }
    if (item.route === 'task') {
      if (!newTask) return { pass: false, why: `طلب شغل واتعامل كلام (${res && res.handled})`, detail };
      if (!offered) return { pass: false, why: 'المهمة اتعملت من غير ما الأدوات تتعرض على الموديل', detail };
      return { pass: true, why: 'شغل: مهمة + أدوات معروضة', detail };
    }
    if (newTask) return { pass: false, why: 'كلام عادي فتح مهمة', detail };
    if (!String(reply || '').trim()) return { pass: false, why: 'كلام عادي من غير أي رد', detail };
    return { pass: true, why: 'كلام: رد من غير مهمة', detail };
  }
}));

function byId(id) {
  return CASES.find((c) => c.id === id) || null;
}

module.exports = { CASES, decisionFor, byId };
