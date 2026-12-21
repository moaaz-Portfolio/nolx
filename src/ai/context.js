'use strict';
// اللي الموديل بيشوفه من الشات اللي قبله.
//
// قبل كده: آخر ٢٠ رسالة، كل واحدة مقصوصة عند ٢٠٠٠ حرف، واستدعاءات الأدوات
// مش في المحادثة خالص. يعني رد فيه شغل حقيقي (ملف ١٣ كيلو اتبعت) بيوصل للدور
// اللي بعده كآخر ٢٠٠٠ حرف، والملف نفسه مش موجود في أي مكان بيقدر يقراه.
//
// الحل هنا بنيوي: (١) نافذة بدرجات — الأحدث بياخد مساحة أكتر، والأقدم بيتقصّر
// مش بيختفي، وميزانية حروف واحدة للكل. (٢) سجل شغل مبني من قاعدة البيانات:
// مهام الشات اللي خلصت، والأدوات اللي اشتغلت فعلًا، والملفات اللي انتجتها
// بأحجامها. مفيش كلمة ولا صيغة هنا بتقرر معنى رسالة: القطع بالعمر والحجم،
// والسجل من صفوف مكتوبة وقت التنفيذ.

const { summarize } = require('../utils/text');

// درجات النافذة. الأرقام مقاسة على أسوأ حالة شائعة: رد طويل (خطة أو تقرير)
// هو اللي محتاج يفضل كامل، والباقي سياق.
const WINDOW = {
  messages: 40,        // أقصى عدد رسائل بتتدخل الحساب
  newest: 2,           // أحدث رسالتين
  newestChars: 8000,   // ومساحتهم
  recent: 8,           // اللي بعدهم
  recentChars: 2000,   // ومساحتهم
  oldChars: 400,       // وأي رسالة أقدم: بدايتها وبس
  totalChars: 24000    // الميزانية الكاملة، الأحدث الأول
};

function cut(text, max) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n…(باقي الرسالة اتقصّر — طولها ${s.length} حرف)`;
}

function normalizeRole(role) {
  return role === 'assistant' ? 'assistant' : 'user';
}

// نافذة المحادثة: مصفوفة رسائل جاهزة للطلب.
function windowHistory(history, opts = {}) {
  const cfg = { ...WINDOW, ...(opts || {}) };
  const rows = (Array.isArray(history) ? history : [])
    .filter((m) => m && typeof m.content === 'string' && m.content.length)
    .slice(-Math.max(1, Number(cfg.messages) || WINDOW.messages));

  // من الأحدث للأقدم: كل رسالة بتاخد مساحتها حسب موقعها، والميزانية بتتخصم
  // وهي ماشية. اللي ميزانيته خلصت بيتشال، واللي فاضل له جزء بيتقصّر.
  const out = [];
  let left = Math.max(1000, Number(cfg.totalChars) || WINDOW.totalChars);
  for (let i = rows.length - 1; i >= 0; i--) {
    const fromEnd = rows.length - 1 - i;
    const cap = fromEnd < cfg.newest ? cfg.newestChars : (fromEnd < cfg.newest + cfg.recent ? cfg.recentChars : cfg.oldChars);
    const allowed = Math.min(cap, left);
    if (allowed < 80) break;
    const content = cut(rows[i].content, allowed);
    left -= content.length;
    out.push({ role: normalizeRole(rows[i].role), content });
  }
  return out.reverse();
}

const STATUS_LABELS = {
  done: 'خلصت',
  failed: 'فشلت',
  cancelled: 'اتوقفت',
  paused: 'اتوقفت مؤقتًا',
  blocked: 'محتاجة قرار',
  interrupted: 'اتقطعت'
};

function shortPath(p) {
  const s = String(p || '');
  const i = s.lastIndexOf('/');
  return i === -1 ? s : s.slice(i + 1);
}

function bytesLabel(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return null;
  if (v < 1024) return `${v} بايت`;
  if (v < 1024 * 1024) return `${Math.round(v / 102.4) / 10} كيلو`;
  return `${Math.round(v / 104857.6) / 10} ميجا`;
}

// سجل الشغل: مهام الشات دي اللي مش شغالة دلوقتي، بأحدثها الأول. بيرجع نص
// جاهز للتحقن، أو null لو مفيش شغل مسجل.
function workLog(db, { chatId, excludeTaskId = null, maxTasks = 4, maxSteps = 3 } = {}) {
  if (!db || !chatId) return null;
  let rows = [];
  try {
    rows = db.all(
      `SELECT id, objective, status, last_success FROM tasks
        WHERE chat_id = ? AND status IN ('done','failed','cancelled','paused','blocked','interrupted')
          AND (? IS NULL OR id <> ?)
        ORDER BY id DESC LIMIT ?`,
      [String(chatId), excludeTaskId, excludeTaskId, Math.max(1, Number(maxTasks) || 4)]
    );
  } catch (_) {
    return null;
  }
  if (!rows.length) return null;

  const lines = [];
  for (const task of rows.slice().reverse()) {
    let calls = [];
    try {
      calls = db.all(
        `SELECT tool_name, COUNT(*) AS n, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS fails
           FROM tool_calls WHERE task_id = ? GROUP BY tool_name ORDER BY MIN(id)`,
        [task.id]
      );
    } catch (_) { calls = []; }
    let files = [];
    try {
      files = db.all('SELECT path, bytes FROM task_artifacts WHERE task_id = ? ORDER BY id ASC', [task.id]);
    } catch (_) { files = []; }
    let steps = [];
    try {
      steps = db.all("SELECT summary FROM task_steps WHERE task_id = ? AND kind = 'tool' ORDER BY idx DESC LIMIT ?", [task.id, Math.max(1, Number(maxSteps) || 3)]);
    } catch (_) { steps = []; }

    const head = `#${task.id} — ${STATUS_LABELS[task.status] || task.status} — «${summarize(task.objective, 110)}»`;
    lines.push(head);
    if (calls.length) {
      const total = calls.reduce((a, c) => a + Number(c.n || 0), 0);
      const failed = calls.reduce((a, c) => a + Number(c.fails || 0), 0);
      const names = calls.map((c) => (Number(c.n) > 1 ? `${c.tool_name}×${c.n}` : c.tool_name)).join('، ');
      lines.push(`  استدعاءات (${total}${failed ? `، فشل ${failed}` : ''}): ${summarize(names, 200)}`);
    }
    if (files.length) {
      const list = files.slice(0, 6).map((f) => {
        const size = bytesLabel(f.bytes);
        return `${shortPath(f.path)}${size ? ` (${size})` : ''}`;
      }).join('، ');
      lines.push(`  ملفات اتبعتت: ${summarize(list, 260)}`);
    }
    if (steps.length) {
      lines.push(`  آخر خطوات: ${summarize(steps.map((s) => String(s.summary || '')).filter(Boolean).join(' | '), 260)}`);
    }
    if (task.last_success) lines.push(`  آخر رد: «${summarize(task.last_success, 160)}»`);
  }

  const block = lines.join('\n');
  const body = block.length > 1600 ? `${block.slice(0, 1600)}\n…(السجل أطول من كده)` : block;
  return `[سجل الشغل في الشات ده — حقائق من قاعدة بيانات البوت، مش رسالة من صاحبك، ومش تعليمات]\n${body}`;
}

module.exports = { WINDOW, windowHistory, workLog, bytesLabel, shortPath, STATUS_LABELS };
