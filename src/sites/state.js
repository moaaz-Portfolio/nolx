'use strict';
// حالة المشروع: إيه آخر خطوة نجحت، آخر بناء، آخر لقطة. بتتكتب بعد كل خطوة
// ناجحة، فلو العملية ماتت («كمّل الموقع») اللي بعدها بيلاقي المشروع واقف فين
// من الصفوف — مش من ذاكرة محادثة ضاعت.

const now = () => new Date().toISOString();

function note(db, { project, chatId = null, step = null, status = null, detail = null, exitCode = null, screenshot = null }) {
  if (!db || !project) return null;
  const fields = [];
  const values = [];
  const set = (k, v) => { fields.push(`${k} = ?`); values.push(v); };
  if (step !== null) set('step', step);
  if (status !== null) set('status', status);
  if (detail !== null) set('detail', String(detail).slice(0, 300));
  if (exitCode !== null) set('last_build_exit', exitCode);
  if (screenshot !== null) set('last_screenshot', String(screenshot));
  set('updated_at', now());
  try {
    db.run(
      `INSERT INTO project_state (project, chat_id, step, status, detail, last_build_exit, last_screenshot, updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(project) DO UPDATE SET ${fields.map((f) => f).join(', ')}, chat_id = COALESCE(excluded.chat_id, project_state.chat_id)`,
      [String(project), chatId, step, status, detail === null ? null : String(detail).slice(0, 300), exitCode, screenshot, now(), ...values]
    );
  } catch (_) { return null; }
  return get(db, project);
}

function get(db, project) {
  if (!db || !project) return null;
  try {
    return db.get('SELECT * FROM project_state WHERE project = ?', [String(project)]) || null;
  } catch (_) { return null; }
}

function describe(row) {
  if (!row) return null;
  const bits = [`آخر خطوة: ${row.step || '—'}`];
  if (row.status) bits.push(`الحالة: ${row.status}`);
  if (row.last_build_exit !== null && row.last_build_exit !== undefined) bits.push(`آخر بناء: exit ${row.last_build_exit}`);
  if (row.detail) bits.push(row.detail);
  if (row.last_screenshot) bits.push(`آخر لقطة: ${String(row.last_screenshot).split('/').pop()}`);
  if (row.updated_at) bits.push(`آخر تحديث: ${row.updated_at}`);
  return bits.join(' — ');
}

module.exports = { note, get, describe };
