'use strict';
// ملفات المهام: كل ملف مهمة كتبته وبعته بيتسجل هنا بصف.
//
// ليه في قاعدة البيانات ومش سطر في المحادثة: السطر في المحادثة بيتقص مع
// الوقت (آخر ٢٠ رسالة، وكل رسالة مقصوصة)، فالسؤال «علمت الموقع ولا لسه؟»
// بعد رد طويل كان بيترد عليه من الذاكرة الضايعة. الصف هنا بيفضل بعد إعادة
// التشغيل، وبيتقري بالاستعلام، ومعه الحجم والمهمة والاستدعاء اللي عمله.
const fs = require('fs');

const now = () => new Date().toISOString();

function sizeOf(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() ? Number(st.size) : null;
  } catch (_) {
    return null;
  }
}

function createArtifacts(db) {
  const api = {
    // بيفشل مفتوح على الأداة: لو التسجيل وقع، الأداة نفسها لازم تكمّل.
    // بس مش بيسكت: بيرجع null واللي بينادي بيقرر.
    record({ chatId, taskId = null, toolCallId = null, toolName = null, kind = 'document', path: filePath = null, bytes = null, label = null, messageId = null }) {
      if (!filePath) return null;
      // الحجم من القرص لما مفيش رقم جاي من الأداة. null مش صفر: Number(null)
      // بتدي ٠، والملف اللي حجمه مسجل صفر وهو ١٣ كيلو أسوأ من مفيش حجم.
      const given = bytes === null || bytes === undefined || bytes === '' ? null : Number(bytes);
      const size = Number.isFinite(given) ? given : sizeOf(filePath);
      const r = db.run(
        `INSERT INTO task_artifacts (chat_id, task_id, tool_call_id, tool_name, kind, path, bytes, label, message_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [String(chatId), taskId, toolCallId, toolName, kind, String(filePath), size, label, messageId, now()]
      );
      return r.lastInsertRowid;
    },

    // نتيجة أداة فيها مستندات أو صور: كل واحد بياخد صف. الحجم من القرص وقت
    // التسجيل، مش تخمين من نص النتيجة.
    recordResult({ chatId, taskId = null, toolCallId = null, toolName = null, documents = [], photos = [], messageIds = [] }) {
      const ids = [];
      for (const p of documents || []) {
        try { ids.push(api.record({ chatId, taskId, toolCallId, toolName, kind: 'document', path: p, messageId: messageIds[0] || null })); } catch (_) {}
      }
      for (const p of photos || []) {
        try { ids.push(api.record({ chatId, taskId, toolCallId, toolName, kind: 'photo', path: p })); } catch (_) {}
      }
      return ids.filter((x) => x !== null && x !== undefined);
    },

    forTask(taskId) {
      return db.all('SELECT * FROM task_artifacts WHERE task_id = ? ORDER BY id ASC', [taskId]);
    },

    forChat(chatId, limit = 30) {
      return db.all('SELECT * FROM task_artifacts WHERE chat_id = ? ORDER BY id DESC LIMIT ?', [String(chatId), Number(limit) || 30]).reverse();
    }
  };
  return api;
}

module.exports = { createArtifacts, sizeOf };
