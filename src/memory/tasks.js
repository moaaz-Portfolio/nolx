'use strict';
// كل حاجة عن المهمة وخطواتها. أي كتابة بتحصل قبل وبعد كل عملية مهمة، عشان
// لو العملية اتقطعت في النص، اللي بعدها يعرف وقف فين.

const now = () => new Date().toISOString();

function createTasks(db) {
  const api = {
    create({ chatId, userId = null, conversationId = null, objective, grantLevel = 1, maxMinutes = 15, audience = 'owner' }) {
      const ts = now();
      const deadline = new Date(Date.now() + maxMinutes * 60000).toISOString();
      const r = db.run(
        `INSERT INTO tasks (conversation_id, chat_id, user_id, objective, status, grant_level, audience, deadline_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [conversationId, String(chatId), userId, objective, 'running', grantLevel, audience, deadline, ts, ts]
      );
      return api.get(r.lastInsertRowid);
    },

    get(id) {
      return db.get('SELECT * FROM tasks WHERE id = ?', [id]);
    },

    update(id, patch = {}) {
      const fields = [];
      const values = [];
      for (const [k, v] of Object.entries(patch)) {
        fields.push(`${k} = ?`);
        values.push(v);
      }
      fields.push('updated_at = ?');
      values.push(now());
      values.push(id);
      db.run(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`, values);
      return api.get(id);
    },

    setStatus(id, status, extra = {}) {
      const patch = { status, ...extra };
      if (status === 'done' || status === 'failed' || status === 'cancelled') patch.ended_at = now();
      return api.update(id, patch);
    },

    setPlan(id, plan) {
      return api.update(id, { plan_json: JSON.stringify(plan) });
    },

    appendStep(taskId, { kind, summary = '', payload = {} }) {
      const row = db.get('SELECT COALESCE(MAX(idx), -1) + 1 AS next FROM task_steps WHERE task_id = ?', [taskId]);
      const idx = Number(row.next);
      const r = db.run(
        'INSERT INTO task_steps (task_id, idx, kind, summary, payload_json, created_at) VALUES (?,?,?,?,?,?)',
        [taskId, idx, kind, summary, JSON.stringify(payload), now()]
      );
      db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [now(), taskId]);
      return { id: r.lastInsertRowid, idx };
    },

    steps(taskId) {
      return db.all('SELECT * FROM task_steps WHERE task_id = ? ORDER BY idx ASC', [taskId]);
    },

    lastStep(taskId) {
      return db.get('SELECT * FROM task_steps WHERE task_id = ? ORDER BY idx DESC LIMIT 1', [taskId]);
    },

    countSteps(taskId) {
      const r = db.get('SELECT COUNT(*) AS n FROM task_steps WHERE task_id = ?', [taskId]);
      return Number(r.n);
    },

    recordToolCall({ taskId, stepId = null, toolName, args = {}, risk = 0, ok = false, error = null, errorClass = null, ms = null }) {
      const r = db.run(
        `INSERT INTO tool_calls (task_id, step_id, tool_name, args_json, risk, ok, error, error_class, ms, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [taskId, stepId, toolName, JSON.stringify(args), risk, ok ? 1 : 0, error, errorClass, ms, now()]
      );
      return r.lastInsertRowid;
    },

    // نيّة: بنكتب صف قبل ما الأداة تشتغل، ونقفله بعد ما ترجع. لو العملية ماتت
    // في النص، الصف بيفضل مفتوح — وده اللي بيمنع فعل خطير يتنفذ مرتين.
    markToolCall(id, { ok, error = null, errorClass = null, ms = null }) {
      db.run('UPDATE tool_calls SET ok = ?, error = ?, error_class = ?, ms = ? WHERE id = ?',
        [ok ? 1 : 0, error, errorClass, ms, Number(id)]);
    },

    // evidence: حقول نتيجة الأداة بشكل منظم. بتتحفظ مع النتيجة عشان الادعاء
    // يتحقق من استدعاء بعينه وحقله المسمّى، حتى بعد قطع واستكمال.
    recordToolResult({ toolCallId, taskId, content, truncated = false, evidence = null }) {
      let evidenceJson = null;
      if (evidence && typeof evidence === 'object') {
        try { evidenceJson = JSON.stringify(evidence).slice(0, 4000); } catch (_) { evidenceJson = null; }
      }
      db.run('INSERT INTO tool_results (tool_call_id, task_id, content, truncated, evidence_json, created_at) VALUES (?,?,?,?,?,?)',
        [toolCallId, taskId, String(content == null ? '' : content), truncated ? 1 : 0, evidenceJson, now()]);
    },

    recordError({ taskId, toolName, method, error, errorClass, attempts = 1, screenshot = null, options = null }) {
      const r = db.run(
        `INSERT INTO error_logs (task_id, tool_name, method, error, error_class, attempts, screenshot, options_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [taskId, toolName, method, String(error), errorClass, attempts, screenshot, options ? JSON.stringify(options) : null, now()]
      );
      api.update(taskId, { last_error: `${toolName}: ${String(error).slice(0, 300)}` });
      return r.lastInsertRowid;
    },

    unresolvedErrors(taskId) {
      return db.all('SELECT * FROM error_logs WHERE task_id = ? AND resolved = 0 ORDER BY id DESC', [taskId]);
    },

    setLastSuccess(taskId, text) {
      api.update(taskId, { last_success: String(text).slice(0, 500) });
    },

    openTasks(chatId) {
      return db.all(
        `SELECT * FROM tasks WHERE chat_id = ? AND status IN ('running','waiting','interrupted','paused','blocked')
         ORDER BY id DESC`,
        [String(chatId)]
      );
    },

    recent(chatId, limit = 10) {
      return db.all('SELECT * FROM tasks WHERE chat_id = ? ORDER BY id DESC LIMIT ?', [String(chatId), limit]);
    },

    current(chatId) {
      return db.get(
        `SELECT * FROM tasks WHERE chat_id = ? AND status IN ('running','waiting','interrupted','paused','blocked')
         ORDER BY id DESC LIMIT 1`,
        [String(chatId)]
      );
    },

    // ملخص التقدم: كم خطوة اتعملت من إجمالي معروف
    progress(taskId) {
      const task = api.get(taskId);
      if (!task) return null;
      const steps = api.countSteps(taskId);
      const calls = db.get('SELECT COUNT(*) AS n FROM tool_calls WHERE task_id = ?', [taskId]);
      const fails = db.get('SELECT COUNT(*) AS n FROM tool_calls WHERE task_id = ? AND ok = 0', [taskId]);
      return {
        task,
        steps,
        toolCalls: Number(calls.n),
        failedCalls: Number(fails.n),
        completed: task.completed_steps || '',
        remaining: task.remaining_steps || ''
      };
    }
  };
  return api;
}

module.exports = { createTasks };
