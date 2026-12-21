'use strict';
// الاسترجاع بعد أي قطع: مين كان شغال، وقف فين، وإيه اللي فشل.

const now = () => new Date().toISOString();

function createRecovery({ db, tasks }) {
  const api = {
    // عند تشغيل البرنامج: أي مهمة كانت 'running' معناها إن العملية اتقطعت، مش شغالة دلوقتي
    markInterrupted() {
      const rows = db.all(`SELECT id FROM tasks WHERE status = 'running'`);
      for (const row of rows) {
        db.run(`UPDATE tasks SET status = 'interrupted', updated_at = ? WHERE id = ?`, [now(), row.id]);
        db.run(`INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)`,
          [row.id, 'system', 'task.interrupted', 'العملية كانت شغالة وقت الإغلاق', now()]);
      }
      return rows.length;
    },

    // المهام اللي اتقطعت مع نهاية التشغيل، عشان يتقال لصاحبها مرة واحدة.
    // الاستعلام ده كان في bot.js وبيسأل عن عمود channel اللي مش موجود في tasks،
    // فالإبلاغ كان بيفشل بـ«no such column: channel» — يعني شغله بيتقطع وحدش
    // بيقوله. الأعمدة اللي بتتسجل هنا هي اللي موجودة فعلًا.
    interruptedTasks(limit = 5) {
      return db.all(
        "SELECT id, chat_id, objective FROM tasks WHERE status = 'interrupted' ORDER BY id DESC LIMIT ?",
        [Number(limit) || 5]
      );
    },

    // السؤال الأساسي: وقفت فين؟
    resumePoint(taskId) {
      const task = tasks.get(taskId);
      if (!task) return null;
      const steps = tasks.steps(taskId);
      const last = steps.length ? steps[steps.length - 1] : null;
      const pendingApproval = db.get(
        `SELECT * FROM approvals WHERE task_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`, [taskId]
      );
      const errors = tasks.unresolvedErrors(taskId);
      const lastSuccessCall = db.get(
        'SELECT * FROM tool_calls WHERE task_id = ? AND ok = 1 ORDER BY id DESC LIMIT 1', [taskId]
      );
      return {
        task,
        stepCount: steps.length,
        lastStep: last,
        nextIndex: last ? Number(last.idx) + 1 : 0,
        lastKind: last ? last.kind : null,
        lastSummary: last ? last.summary : null,
        pendingApproval,
        errors,
        lastSuccessCall,
        canResume: ['interrupted', 'paused', 'blocked', 'running', 'waiting'].includes(task.status)
      };
    },

    describe(resume) {
      if (!resume) return 'مفيش مهمة محفوظة.';
      const t = resume.task;
      const lines = [];
      lines.push(`المهمة #${t.id}: ${t.objective}`);
      lines.push(`الحالة: ${t.status}`);
      lines.push(`الخطوات المسجلة: ${resume.stepCount}`);
      if (resume.lastStep) {
        lines.push(`آخر خطوة (#${resume.lastStep.idx}): ${resume.lastStep.summary || resume.lastStep.kind}`);
      }
      if (resume.lastSuccessCall) {
        lines.push(`آخر أداة نجحت: ${resume.lastSuccessCall.tool_name}`);
      }
      if (resume.errors.length) {
        lines.push(`فشل مسجل: ${resume.errors.length}`);
        for (const e of resume.errors.slice(0, 3)) {
          lines.push(`  - ${e.tool_name || 'أداة'}: ${String(e.error).slice(0, 160)}`);
        }
      }
      if (resume.pendingApproval) {
        lines.push(`موافقة معلقة: ${resume.pendingApproval.tool_name} (خطر ${resume.pendingApproval.risk})`);
      }
      return lines.join('\n');
    },

    // بناء رسائل الموديل من الخطوات المحفوظة، عشان الاستكمال ميبقاش من الأول
    rebuildMessages(taskId, systemPrompt, limit = 60) {
      const steps = tasks.steps(taskId);
      let slice = steps.slice(-limit);
      // ممنوع نبدأ برسالة tool من غير الـassistant اللي طلبها
      while (slice.length && slice[0].kind === 'tool') slice = slice.slice(1);
      const messages = [];
      if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
      for (const s of slice) {
        try {
          const payload = JSON.parse(s.payload_json);
          if (payload && payload.role) messages.push(payload);
        } catch (_) { /* سطر تالف، نتخطاه */ }
      }
      return messages;
    }
  };
  return api;
}

module.exports = { createRecovery };
