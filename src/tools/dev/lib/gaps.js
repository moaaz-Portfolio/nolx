'use strict';
// سجل فجوات القدرة. لما البوت يلاقي مهمة مش قادر عليها، الفشل بيسمّي القدرة
// الناقصة، وده اللي بيتحفظ هنا: المهمة، القدرة، الأداة اللي اتبنت، والنتيجة
// قبل وبعد. الحلقة: probe → open → (بناء أداة) → retry → resolve.
const MAX = 2000;

function ensure(db) {
  if (!db) throw Object.assign(new Error('مفيش قاعدة بيانات'), { code: 'NO_DB' });
}

function now() {
  return new Date().toISOString();
}

function open(db, { taskText, capability, detail = null, probeTool = null, probeArgs = null, beforeResult = null, taskId = null }) {
  ensure(db);
  const task = String(taskText || '').trim().slice(0, 500);
  const cap = String(capability || '').trim().slice(0, 120);
  if (task.length < 5) throw Object.assign(new Error('لازم وصف المهمة اللي مش قادر عليها'), { code: 'BAD_TASK' });
  if (cap.length < 3) throw Object.assign(new Error('لازم اسم القدرة الناقصة، مثل ocr أو asr أو form_fill'), { code: 'BAD_CAPABILITY' });
  const ts = now();
  const r = db.run(
    `INSERT INTO dev_gaps (task_id, task_text, capability, detail, probe_tool, probe_args, before_result, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [taskId, task, cap, detail ? String(detail).slice(0, MAX) : null, probeTool, probeArgs ? JSON.stringify(probeArgs).slice(0, MAX) : null, beforeResult ? String(beforeResult).slice(0, MAX) : null, 'open', ts, ts]
  );
  return { id: Number(r.lastInsertRowid), task, capability: cap, status: 'open', createdAt: ts };
}

function get(db, id) {
  ensure(db);
  return db.get('SELECT * FROM dev_gaps WHERE id = ?', [Number(id)]) || null;
}

function update(db, id, fields) {
  ensure(db);
  const row = get(db, id);
  if (!row) throw Object.assign(new Error(`مفيش فجوة #${id}`), { code: 'NO_GAP' });
  const sets = [];
  const params = [];
  for (const key of ['after_result', 'tool_built', 'status', 'notes', 'detail']) {
    if (fields[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(fields[key] == null ? null : String(fields[key]).slice(0, MAX));
    }
  }
  if (fields.resolved === true) { sets.push('resolved_at = ?'); params.push(now()); }
  sets.push('updated_at = ?');
  params.push(now());
  params.push(Number(id));
  db.run(`UPDATE dev_gaps SET ${sets.join(', ')} WHERE id = ?`, params);
  return get(db, id);
}

function resolve(db, id, { toolBuilt, afterResult = null, notes = null }) {
  const tool = String(toolBuilt || '').trim();
  if (tool.length < 3) throw Object.assign(new Error('لازم اسم الأداة اللي اتبنت أو اتظبطت'), { code: 'BAD_TOOL' });
  return update(db, id, { tool_built: tool, after_result: afterResult, notes, status: 'resolved', resolved: true });
}

function list(db, { status = null, limit = 20 } = {}) {
  ensure(db);
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  return status
    ? db.all('SELECT * FROM dev_gaps WHERE status = ? ORDER BY id DESC LIMIT ?', [String(status), n])
    : db.all('SELECT * FROM dev_gaps ORDER BY id DESC LIMIT ?', [n]);
}

function counts(db) {
  ensure(db);
  const rows = db.all('SELECT status, COUNT(*) AS n FROM dev_gaps GROUP BY status');
  const out = { open: 0, resolved: 0, blocked: 0 };
  for (const r of rows) out[r.status] = Number(r.n);
  return out;
}

module.exports = { open, get, update, resolve, list, counts };
