'use strict';
// مخزن الدروس. البوت بيسجّل اللي اتعلمه (إيه اللي فشل، وإيه اللي نفع) في جدول
// في قاعدة بياناته، وبيقراه قبل ما يبدأ شغل جديد على نفسه. الكتابة خطر 3 —
// ده تغيير في حالة البوت المحفوظة، مش ملاحظة عابرة.
const MAX_LESSON = 2000;

function ensure(db) {
  if (!db) throw Object.assign(new Error('مفيش قاعدة بيانات'), { code: 'NO_DB' });
}

function add(db, { topic, lesson, evidence = null, tags = null, taskId = null }) {
  ensure(db);
  const cleanTopic = String(topic || '').trim().slice(0, 120);
  const cleanLesson = String(lesson || '').trim().slice(0, MAX_LESSON);
  if (cleanTopic.length < 2) throw Object.assign(new Error('لازم موضوع للدرس (حرفين على الأقل)'), { code: 'BAD_TOPIC' });
  if (cleanLesson.length < 10) throw Object.assign(new Error('الدرس قصير أوي — اكتب اللي اتعلمته بالتفصيل'), { code: 'BAD_LESSON' });
  const now = new Date().toISOString();
  const r = db.run(
    'INSERT INTO dev_lessons (task_id, topic, lesson, evidence, tags, created_at) VALUES (?,?,?,?,?,?)',
    [taskId, cleanTopic, cleanLesson, evidence ? String(evidence).slice(0, 2000) : null, tags ? String(tags).slice(0, 300) : null, now]
  );
  return { id: Number(r.lastInsertRowid), topic: cleanTopic, lesson: cleanLesson, createdAt: now };
}

function list(db, { limit = 20, topic = null } = {}) {
  ensure(db);
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  const rows = topic
    ? db.all('SELECT id, topic, lesson, evidence, tags, created_at FROM dev_lessons WHERE topic = ? ORDER BY id DESC LIMIT ?', [String(topic), n])
    : db.all('SELECT id, topic, lesson, evidence, tags, created_at FROM dev_lessons ORDER BY id DESC LIMIT ?', [n]);
  return rows.map((r) => ({ id: r.id, topic: r.topic, lesson: r.lesson, evidence: r.evidence, tags: r.tags, createdAt: r.created_at }));
}

function search(db, query, { limit = 20 } = {}) {
  ensure(db);
  const q = String(query || '').trim();
  if (q.length < 2) throw Object.assign(new Error('كلمة البحث قصيرة أوي'), { code: 'BAD_QUERY' });
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  const like = `%${q}%`;
  const rows = db.all(
    'SELECT id, topic, lesson, evidence, tags, created_at FROM dev_lessons WHERE lesson LIKE ? OR topic LIKE ? OR tags LIKE ? ORDER BY id DESC LIMIT ?',
    [like, like, like, n]
  );
  return rows.map((r) => ({ id: r.id, topic: r.topic, lesson: r.lesson, evidence: r.evidence, tags: r.tags, createdAt: r.created_at }));
}

function count(db) {
  ensure(db);
  const row = db.get('SELECT COUNT(*) AS n FROM dev_lessons');
  return Number(row && row.n) || 0;
}

module.exports = { add, list, search, count };
