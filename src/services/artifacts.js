'use strict';
// الملفات اللي المهمة طلّعتها فعلًا. المهمة اللي بعدها مابتشوفش استدعاءات الأدوات
// ولا نتايجها — بتشوف نص المحادثة بس، ومقصوص. فالسطر ده بيتكتب في المحادثة بعد
// ما المهمة تخلص، قصير وواضح، عشان اللي بعدها يعرف إن الملف موجود وماتبعتش تاني.

const byTask = new Map();

function note(taskId, item) {
  const id = String(taskId == null ? '' : taskId);
  if (!id || !item || !item.name) return;
  if (!byTask.has(id)) byTask.set(id, []);
  const list = byTask.get(id);
  if (list.some((x) => x.name === item.name && x.messageId === item.messageId)) return;
  list.push({
    name: String(item.name),
    size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
    messageId: item.messageId == null ? null : String(item.messageId)
  });
}

function list(taskId) {
  return (byTask.get(String(taskId == null ? '' : taskId)) || []).slice();
}

function clear(taskId) {
  byTask.delete(String(taskId == null ? '' : taskId));
}

// السطر اللي بيتكتب في المحادثة. قصير دايمًا: اسم الملف وحجمه والرسالة اللي
// اتبعت فيها. مفيش محتوى الملف هنا.
function line(taskId, items) {
  const rows = (items || []).filter((x) => x && x.name);
  if (!rows.length) return null;
  const parts = rows.map((x) => {
    const size = x.size == null ? '' : ` — ${x.size} بايت`;
    const msg = x.messageId ? ` — اتبعت كرسالة ${x.messageId}` : '';
    return `${x.name}${size}${msg}`;
  });
  return `[ملفات المهمة #${taskId}] ${parts.join(' | ')}`;
}

module.exports = { note, list, clear, line };
