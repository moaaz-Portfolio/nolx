'use strict';
// خطة المهمة: قايمة خطوات بحالة، محفوظة في SQLite مع المهمة نفسها.
//
// ليه؟ المهام الطويلة بتضيع: الموديل بينسى هو كان بيعمل إيه وليه، فيبدأ يخمّن.
// الخطة بترجّعه للنقطة اللي هو فيها، وهي كمان اللي بتقول إن الفعل الجاي كان
// مخطّط له مش ارتجال.

const STATUSES = ['todo', 'doing', 'done', 'blocked'];
const LABELS = { todo: 'لسه', doing: 'شغال', done: 'تم', blocked: 'متوقف' };

function normalizeSteps(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((s) => {
      if (typeof s === 'string') {
        const step = s.trim();
        // خطوة فاضية مش خطوة: كانت بتتحفظ «لسه» وتتحسب في عد الخطوات، فالخطة
        // تبقى ٤ خطوات وواحدة منهم مفيهاش حاجة، والعامل ياخد خطوة فاضية.
        return step ? { step, status: 'todo', note: null } : null;
      }
      if (!s || typeof s !== 'object') return null;
      const step = String(s.step || s.text || '').trim();
      if (!step) return null;
      const status = STATUSES.includes(s.status) ? s.status : 'todo';
      return { step, status, note: s.note ? String(s.note).slice(0, 300) : null };
    })
    .filter(Boolean)
    .slice(0, 40);
}

function readPlan(db, taskId) {
  const row = db.get('SELECT plan_json FROM tasks WHERE id = ?', [taskId]);
  if (!row || !row.plan_json) return [];
  try {
    const parsed = JSON.parse(row.plan_json);
    return Array.isArray(parsed) ? normalizeSteps(parsed) : [];
  } catch (_) {
    return [];
  }
}

function writePlan(db, taskId, steps) {
  const clean = normalizeSteps(steps);
  db.run('UPDATE tasks SET plan_json = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(clean), new Date().toISOString(), taskId]);
  return clean;
}

function formatPlan(steps) {
  if (!steps || !steps.length) return 'مفيش خطة مكتوبة للمهمة دي.';
  const done = steps.filter((s) => s.status === 'done').length;
  const lines = [`الخطة (${done}/${steps.length} خلصوا):`];
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. [${LABELS[s.status] || s.status}] ${s.step}${s.note ? ' — ' + s.note : ''}`);
  });
  return lines.join('\n');
}

module.exports = { readPlan, writePlan, normalizeSteps, formatPlan, STATUSES, LABELS };
