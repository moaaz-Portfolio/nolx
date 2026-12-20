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
  '/unstick — فصل أي شغل عالق أو موافقة مستنية (مفتاح الطوارئ)',
  '/resume — استكمال مهمة اتقطعت',
  '/history — آخر المهام',
  '/memory — الحقائق المحفوظة',
  '/clear — مسح سياق المحادثة',
  '/tools — الأدوات المتاحة',
  '/cost — الاستهلاك والتكلفة',
  '',
  'ابعت أي طلب عادي وأنا هنفذه بالأدوات. لو محتاج موافقة، هتوصلك أزرار.'
].join('\n');

function createCommands({ config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg, logger, progress, memory = null }) {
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

      case '/unstick': {
        // مفتاح الطوارئ: بيقفل أي شغل عالق ويمسح أي موافقة مستنية، عشان
        // رسايله الجديدة تتنفذ بدل ما تتاكل.
        const chat = String(chatId);
        const ts = new Date().toISOString();
        const jobRows = ctx.db.all(
          "SELECT id, task_id FROM jobs WHERE chat_id = ? AND status IN ('queued','running','waiting_on_user','blocked')", [chat]
        );
        for (const j of jobRows) {
          ctx.db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
            ['اتقفل بمفتاح الطوارئ', ts, ts, j.id]);
          ctx.db.run("UPDATE job_messages SET status = 'failed', error = ? WHERE job_id = ? AND status = 'pending'", ['اتقفل', j.id]);
          if (j.task_id) { try { control.cancel(Number(j.task_id)); } catch (_) {} }
        }
        const appr = ctx.db.run(
          "UPDATE approvals SET status = 'cancelled', decided_at = ?, decided_by = 'owner' WHERE chat_id = ? AND status = 'pending'",
          [ts, chat]
        );
        const taskRows = ctx.db.all(
          "SELECT id FROM tasks WHERE chat_id = ? AND status IN ('running','queued','paused','blocked')", [chat]
        );
        for (const t of taskRows) {
          try { control.cancel(Number(t.id)); } catch (_) {}
          ctx.db.run("UPDATE tasks SET status = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ?", [ts, ts, t.id]);
        }
        const n = jobRows.length + taskRows.length + Number(appr.changes || 0);
        if (!n) return 'مفيش حاجة عالقة أصلاً. ابعت طلبك عادي.';
        return `فصلت كل حاجة عالقة: ${jobRows.length} شغل، ${taskRows.length} مهمة، ${Number(appr.changes || 0)} موافقة مستنية.\nابعت طلبك من جديد.`;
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
        if (!memory) {
          const rows = facts.list(30);
          if (!rows.length) return 'الذاكرة فاضية. قول لي حاجة تحب أفتكرها وأنا أحفظها.';
          return ['🧠 الذاكرة:', ...rows.map((r) => `- ${r.key}: ${String(r.value).slice(0, 200)}`)].join('\n');
        }
        // /memory بيوري اللي حد كان في الكلام هيفتكره: تفضيلات، قرارات،
        // مرفوض، معلّق — مش آخر ٣٠ حقيقة اتكتبت.
        const st = memory.stats();
        const standing = memory.standing(12);
        const open = memory.openItems(ctx.chatId, 6);
        if (!standing.length && !open.length) {
          return 'الذاكرة فاضية. قول لي حاجة تحب أفتكرها وأنا أحفظها.';
        }
        const labels = { fact: 'معلومة', preference: 'تفضيل', decision: 'قرار', rejection: 'مرفوض', failure: 'فشل', pending: 'معلّق', event: 'حصل' };
        const lines = ['🧠 الذاكرة:' ];;
        for (const m of standing) lines.push(`- [${labels[m.kind] || m.kind}] ${m.subject}: ${String(m.body).slice(0, 160)}`);
        if (open.length) {
          lines.push('', '⏳ لسه معلّق:');
          for (const m of open) lines.push(`- ${m.subject}: ${String(m.body).slice(0, 160)}`);
        }
        lines.push('', `المجموع: ${JSON.stringify(st.byKind)} | رسايل في السجل: ${st.messages}`);
        return lines.join('\n');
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
