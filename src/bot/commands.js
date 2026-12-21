'use strict';
// أوامر تليجرام. كل أمر بيرجع نص جاهز للإرسال (أو بينفذ مهمة في حالة /resume).
// كل نص هنا من src/bot/copy.js، ومكتوب بصيغة المخاطب ومن غير لغة داخلية.

const control = require('../services/control');
const copy = require('./copy');

const HELP = copy.HELP;

// حالة المهمة بالعربي: "running" مش كلمة بيقراها صاحبه.
const STATE_WORDS = {
  running: 'شغالة',
  queued: 'مستنية دورها',
  waiting: 'واقفة مستنية ردك',
  blocked: 'واقفة مستنية حاجة منك',
  paused: 'وقفت مؤقتًا',
  interrupted: 'اتقطعت',
  done: 'خلصت',
  failed: 'وقفت بمشكلة',
  cancelled: 'اتلغت'
};

const RISK_WORDS = { 0: 'قراءة بس', 1: 'تعديل محلي', 2: 'حساس', 3: 'مش هينفع أرجعه' };

function stateWord(status) {
  return STATE_WORDS[String(status || '')] || 'شغالة';
}

// من كام دقيقة/ساعة/يوم — بدل تاريخ ISO
function sinceWord(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return '';
  if (mins < 60) return `من ${mins === 1 ? 'دقيقة' : mins === 2 ? 'دقيقتين' : `${mins} دقيقة`}`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `من ${hours === 1 ? 'ساعة' : hours === 2 ? 'ساعتين' : `${hours} ساعة`}`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'من يوم' : `من ${days} أيام`;
}


function createCommands({ config, tasks, facts, conversations, cost, registry, recovery, approvals, agent, tg, logger, progress, jobs = null }) {
  async function handle(command, ctx) {
    const { chatId } = ctx;
    switch (command) {
      case '/start':
        return copy.commands.start;
      case '/help':
        return HELP;

      case '/status': {
        const task = tasks.current(chatId);
        if (!task) return copy.commands.statusNone;
        const p = tasks.progress(task.id);
        const pending = ctx.db.get(
          `SELECT * FROM approvals WHERE chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [String(chatId)]
        );
        let pendingText = null;
        if (pending) {
          let args = {};
          try { args = JSON.parse(pending.args_json || '{}'); } catch (_) {}
          const tool = registry.get(pending.tool_name);
          pendingText = copy.approvals.actionFor({ name: pending.tool_name, args, description: tool && tool.description });
        }
        const errs = tasks.unresolvedErrors(task.id);
        return copy.commands.status({
          objective: task.objective,
          state: stateWord(task.status),
          steps: p.steps,
          toolCalls: p.toolCalls,
          failed: p.failedCalls,
          since: sinceWord(task.created_at),
          lastOk: task.last_success || '',
          lastError: task.last_error || '',
          pending: pendingText,
          openErrors: errs.length
        });
      }

      case '/new':
        conversations.closeConversations(chatId);
        return copy.commands.newPage;

      case '/stop': {
        // /stop بيوقف كل الشغل في الشات، مش «أحدث مهمة» بس: قبل كده كان بيقول
        // «وقفتها» وفيه مهام تانية بتكمّل وتبعت نتايجها.
        const running = ctx.db.all(
          "SELECT id, objective FROM tasks WHERE chat_id = ? AND status IN ('running','waiting','interrupted','paused','blocked')",
          [String(chatId)]
        );
        const stopped = [];
        for (const t of running) {
          // العلم ده هو اللي الحلقة بتقراه. من غيره المهمة كانت بتكمّل شغل
          // والحالة في قاعدة البيانات بس هي اللي بتتغير.
          try { control.cancel(t.id); } catch (_) {}
          tasks.setStatus(t.id, 'cancelled', { last_error: 'اتوقفت بأمر من صاحبها' });
          approvals.audit(t.id, 'task.stopped', 'by owner', 'owner');
          // بالاسم مش بالرقم: صاحب الحساب مش عارف «المهمة #٨٤» إيه (قاعدة ٢ في copy).
          stopped.push(`«${String(t.objective || '').slice(0, 60)}»`);
        }
        // وشغل الخلفية في الشات ده بيتوقف كمان.
        try {
          const rows = (typeof jobs !== 'undefined' && jobs && typeof jobs.active === 'function')
            ? jobs.active().filter((j) => String(j.chat_id) === String(chatId))
            : ctx.db.all("SELECT id, task_id FROM jobs WHERE chat_id = ? AND status IN ('queued','running','waiting_on_user','blocked')", [String(chatId)]);
          for (const j of rows) {
            if (j.task_id) { try { control.cancel(Number(j.task_id)); } catch (_) {} }
            if (typeof jobs !== 'undefined' && jobs && typeof jobs.cancel === 'function') jobs.cancel(j.id, 'اتلغى بأمر صاحبه من الشات');
            else ctx.db.run("UPDATE jobs SET status = 'cancelled', last_error = ?, ended_at = ?, updated_at = ? WHERE id = ?",
              ['اتلغى بأمر صاحبه', new Date().toISOString(), new Date().toISOString(), j.id]);
            approvals.audit(j.task_id || null, 'job.cancelled', { jobId: j.id }, 'owner');
            // رقم الشغل بيفضل زي ما هو: تيست ١٢٨ على main بيثبته، وتغييره
            // قرار للمالك مش تصليح تلقائي.
            stopped.push(`الشغل #${j.id}`);
          }
        } catch (_) {}
        if (!stopped.length) return copy.commands.stopNone;
        // لو فيه شغل خلفية اتوقف: الخطوة اللي شغالة دلوقتي بتخلص عند أول أداة
        // (مفيش قطع في نص كتابة)، وبعدها الشغل بيقف — بنقولها له صريح.
        const tail = stopped.some((x) => String(x).startsWith('الشغل'))
          ? '\nالخطوة اللي كانت شغالة بتخلص الأول (مفيش قطع في نص كتابة)، وبعدها الشغل بيقف خلاص.'
          : '';
        return `وقفت: ${stopped.join('، ')}.${tail}`;
      }

      case '/jobs': {
        if (!jobs) return 'مفيش مدير شغل في التشغيل ده.';
        const rows = jobs.active().filter((j) => String(j.chat_id) === String(chatId));
        if (!rows.length) return 'مفيش شغل شغال في الشات ده.';
        return rows.map((j) => `#${j.id} [${j.status}] ${String(j.goal).slice(0, 80)} — خطوة ${Number(j.step_index) + 1}`).join('\n');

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
        if (!n) return copy.commands.unstickNone;
        return copy.commands.unstickDone({ jobs: jobRows.length, tasks: taskRows.length, approvals: Number(appr.changes || 0) });
      }

      case '/resume': {
        const task = tasks.current(chatId);
        if (!task) return copy.commands.resumeNone;
        if (task.status === 'running') return copy.commands.resumeRunning;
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
        if (!rows.length) return copy.commands.historyNone;
        return [copy.commands.historyHeader].concat(rows.map((t) => copy.commands.historyRow({
          objective: t.objective,
          state: stateWord(t.status),
          when: sinceWord(t.ended_at || t.updated_at || t.created_at)
        }))).join('\n');
      }

      case '/memory': {
        const rows = facts.list(30);
        if (!rows.length) return copy.commands.memoryEmpty;
        return [copy.commands.memoryHeader, ...rows.map((r) => `- ${r.key}: ${String(r.value).slice(0, 200)}`)].join('\n');
      }

      case '/clear': {
        const n = conversations.clearMessages(chatId);
        conversations.closeConversations(chatId);
        return copy.commands.cleared(n);
      }

      case '/tools': {
        const list = registry.list();
        if (!list.length) return copy.commands.toolsNone;
        const lines = [copy.commands.toolsHeader];
        for (const t of list) {
          // اسم الأداة + الفعل بالعربي. وصف الأداة مكتوب للموديل وفيه صيغة
          // غائب، فمش بيتطبع هنا.
          lines.push(copy.commands.toolsRow({
            name: t.name,
            label: copy.agent.toolStatus(t.name),
            riskWord: RISK_WORDS[Number(t.risk)] || ''
          }));
        }
        lines.push('');
        lines.push(copy.commands.toolsGrant(config.permissions.defaultGrant));
        return lines.join('\n');
      }

      case '/cost': {
        const rep = cost.budgetStatus();
        const kinds = cost.monthByKind ? cost.monthByKind() : [];
        const labels = { chat: 'المحادثة', search: 'البحث', fetch: 'قراءة الصفحات' };
        return copy.commands.cost({
          dayReq: rep.day.requests,
          dayCost: rep.day.cost,
          dayLimit: rep.dayLimit,
          monthReq: rep.month.requests,
          monthCost: rep.month.cost,
          monthLimit: rep.monthLimit,
          egyptian: rep.month.cost * 48.5,
          warning: rep.warning ? Math.max(rep.dayRatio, rep.monthRatio) : 0,
          rows: kinds.map((r) => ({ label: labels[r.kind] || r.kind, requests: r.requests, cost: r.cost }))
        });
      }

      default:
        return null;
    }
  }

  return { handle, HELP };
}

module.exports = { createCommands, HELP, stateWord, sinceWord };
