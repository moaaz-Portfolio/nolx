'use strict';
// أوامر تليجرام. كل أمر بيرجع نص جاهز للإرسال (أو بينفذ مهمة في حالة /resume).

const control = require('../services/control');

const HELP = [
  'الأوامر:',
  '/start — بداية وترحيب',
  '/help — الأوامر دي',
  '/status — المهمة الحالية ووصلت فين',
  '/new — مهمة جديدة من الأول',
  '/stop — وقف المهمة الحالية',
  '/resume — استكمال مهمة اتقطعت',
  '/history — آخر المهام',
  '/memory — الحقائق المحفوظة',
  '/clear — مسح سياق المحادثة',
  '/tools — الأدوات المتاحة',
  '/cost — الاستهلاك والتكلفة',
  '',
  'ابعت أي طلب عادي وأنا هنفذه بالأدوات. لو محتاج موافقة، هتوصلك أزرار.'
].join('\n');

function createCommands({ config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg, logger, progress }) {
  async function handle(command, ctx) {
    const { chatId } = ctx;
    switch (command) {
      case '/start': {
        return [
          'أهلاً 👋',
          '',
          'أنا مساعدك. ابعتلي طلب بأي لغة، وأنا هنفذه بالأدوات المتاحة عندي: بحث، قراءة صفحات، متصفح حقيقي، ملفات، وذاكرة.',
          '',
          HELP
        ].join('\n');
      }
      case '/help':
        return HELP;

      case '/status': {
        const task = tasks.current(chatId);
        if (!task) return 'مفيش مهمة شغالة دلوقتي. ابعت طلبك وأنا أبدأ.';
        const p = tasks.progress(task.id);
        const lines = [
          `المهمة #${task.id}: ${task.objective}`,
          `الحالة: ${task.status}`,
          `الخطوات المسجلة: ${p.steps}`,
          `أدوات اتنفذت: ${p.toolCalls} — فشل: ${p.failedCalls}`,
          `بدأت: ${task.created_at}`
        ];
        if (task.last_success) lines.push(`آخر نجاح: ${String(task.last_success).slice(0, 200)}`);
        if (task.last_error) lines.push(`آخر خطأ: ${String(task.last_error).slice(0, 200)}`);
        const pending = ctx.db.get(
          `SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [String(chatId)]
        );
        if (pending) lines.push(`⏳ موافقة مستنية ردك: ${pending.tool_name} (خطر ${pending.risk})`);
        const errs = tasks.unresolvedErrors(task.id);
        if (errs.length) lines.push(`أخطاء مش محلولة: ${errs.length} — /status بيوري آخر واحد: ${String(errs[0].error).slice(0, 150)}`);
        return lines.join('\n');
      }

      case '/new':
        conversations.closeConversations(chatId);
        return 'تمام، بدأنا صفحة جديدة. ابعت المهمة الجديدة.';

      case '/stop': {
        const task = tasks.current(chatId);
        if (!task) return 'مفيش مهمة شغالة عشان أوقفها.';
        // العلم ده هو اللي الحلقة بتقراه. من غيره المهمة كانت بتكمّل شغل
        // والحالة في قاعدة البيانات بس هي اللي بتتغير.
        control.cancel(task.id);
        tasks.setStatus(task.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' });
        approvals.audit(task.id, 'task.stopped', 'by owner', 'owner');
        return `وقفت المهمة #${task.id}.`;
      }

      case '/resume': {
        const task = tasks.current(chatId);
        if (!task) return 'مفيش مهمة محفوظة أقدر أكملها.';
        if (task.status === 'running') return `المهمة #${task.id} شغالة بالفعل.`;
        control.clear(task.id);
        tasks.setStatus(task.id, 'running');
        approvals.audit(task.id, 'task.resumed', `من حالة ${task.status}`, 'owner');
        // الاستكمال بياخد رسالة حالة زي أي مهمة، ورد واحد في الآخر
        const reporter = progress ? progress.begin(chatId) : null;
        try {
          const res = await agent.run({ task: tasks.get(task.id), chatId, resume: true, reporter });
          return res.text;
        } finally {
          if (reporter) await reporter.finish('');
        }
      }

      case '/history': {
        const rows = tasks.recent(chatId, 10);
        if (!rows.length) return 'مفيش مهام سابقة.';
        return rows.map((t) => `#${t.id} [${t.status}] ${String(t.objective).slice(0, 70)} — ${t.created_at.slice(0, 16)}`).join('\n');
      }

      case '/memory': {
        const rows = facts.list(30);
        if (!rows.length) return 'الذاكرة فاضية. قول لي حاجة تحب أفتكرها وأنا أحفظها.';
        return ['🧠 الذاكرة:', ...rows.map((r) => `- ${r.key}: ${String(r.value).slice(0, 200)}`)].join('\n');
      }

      case '/clear': {
        const n = conversations.clearMessages(chatId);
        conversations.closeConversations(chatId);
        return `مسحت ${n} رسالة من سياق المحادثة. الذاكرة والحقائق زي ما هي.`;
      }

      case '/tools': {
        const list = registry.list();
        if (!list.length) return 'مفيش أدوات محملة.';
        const lines = ['🧰 الأدوات:'];
        for (const t of list) {
          lines.push(`- ${t.name} [خطر ${t.risk}] — ${t.description}`);
        }
        lines.push('');
        lines.push(`أعلى خطر مسموح من غير موافقة: ${config.permissions.defaultGrant}`);
        return lines.join('\n');
      }

      case '/cost':
        return cost.report();

      default:
        return null;
    }
  }

  return { handle, HELP };
}

module.exports = { createCommands, HELP };
