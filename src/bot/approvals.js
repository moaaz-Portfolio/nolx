'use strict';
// بوابة الموافقة. أي أداة فوق تصريح المهمة مبتنفذش قبل ما صاحبك يضغط موافق.
// كل قرار بيتكتب في audit_log، والسكوت مش موافقة.
const { RISK, label, describe, requiresApproval, sanitizeArgs } = require('../security/permissions');
const secrets = require('../security/secrets');
const copy = require('./copy');

const now = () => new Date().toISOString();

// مدة الطلب بالثواني: اللي الطالب بيقولها (شغل الخلفية بيقول ٦٠٠)، وإلا مهلة
// الشات من الإعدادات، وإلا ٦٠٠ (١٠ دقايق). ٣ دقايق كانت قصيرة على واحد
// مشغول بحاجة تانية، والطلب بيقفل قبل ما يرد. دالة صافية عشان تتختبر.
function approvalSeconds(config, timeoutSec = null) {
  return Number(timeoutSec) || Number(config && config.permissions && config.permissions.approvalTimeoutSec) || 600;
}

// pollDb: العامل اللي في عملية تانية بيستنى القرار من الجدول. مفيش
// human.waitFor عنده، لأن ضغطة الزرار بتوصل للبوت مش ليه.
function createApprovals({ db, config, tg, human, logger, pollDb = false }) {
  function audit(taskId, action, detail, actor = 'system') {
    db.run('INSERT INTO audit_log (task_id, actor, action, detail, ts) VALUES (?,?,?,?,?)',
      [taskId || null, actor, action, typeof detail === 'string' ? detail : JSON.stringify(detail), now()]);
  }

  async function request({ task, tool, args, chatId, risk: riskOverride, timeoutSec = null }) {
    // خطر الاستدعاء ممكن يبقى أقل من خطر الأداة (أمر قراءة بحت جوه run_command).
    const risk = Number.isInteger(riskOverride) ? riskOverride : Number(tool.risk || 0);
    // مدة الطلب: الشغل اللي في الخلفية بيسأل بدورة أطول، لأن صندوق رسايل
    // الشغل بيتفرّغ كل ٦٠ ثانية — ٣ دقايق معناها ٣ فرص بس، والطلب بيموت قبل
    // ما صاحبه يشوفه. الطلب بيقول مدته، والافتراضي هو بتاع الشات زي ما هو.
    const seconds = approvalSeconds(config, timeoutSec);
    const expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
    const r = db.run(
      `INSERT INTO approvals (task_id, chat_id, tool_name, args_json, risk, status, reason, requested_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [task.id, String(chatId), tool.name, JSON.stringify(args), risk, 'pending', describe(risk), now(), expiresAt]
    );
    const approvalId = r.lastInsertRowid;

    // واتساب مفيهوش أزرار جوه الرسالة، فالطلب بيقول له يكتب الكلمة. تليجرام
    // بيفضل بالأزرار زي ما هو.
    const canButtons = typeof tg.supportsButtons === 'function' ? tg.supportsButtons(chatId) : true;
    // الطلب بكلام عادي: إيه اللي هيتعمل، وإيه اللي هيتغير، ومن غير اسم أداة
    // ولا درجة خطر ولا JSON خام. التفاصيل سطور قصيرة تحت الفعل.
    const action = copy.approvals.actionFor({ name: tool.name, args, description: tool.description });
    // أي سر جوه الفعل أو التفاصيل بيتشال قبل الإرسال: الطلب بيفضل في سجل
    // الشات على تليجرام، والقيمة اللي بتتكتب في خانة (كلمة سر، توكن جوه أمر)
    // مش مكانها رسالة.
    const safeAction = secrets.redact(action).text;
    const text = copy.approvals.request({
      action: safeAction,
      details: copy.approvals.detailLines({ args: sanitizeArgs(args), action: safeAction })
        .map((line) => secrets.redact(line).text),
      riskWord: copy.approvals.riskWord(risk),
      minutes: Math.max(1, Math.round(seconds / 60)),
      canButtons,
      risk,
      id: approvalId
    });

    let sent = null;
    try {
      sent = await tg.sendMessage(chatId, text, canButtons ? {
        reply_markup: {
          inline_keyboard: [[
            { text: '✅ موافق', callback_data: `ap:${approvalId}:yes` },
            { text: '❌ رفض', callback_data: `ap:${approvalId}:no` }
          ]]
        }
      } : {});
    } catch (err) {
      logger.error('approvals: مقدرتش أبعت طلب الموافقة —', err.message);
      db.run('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?', ['failed', now(), approvalId]);
      audit(task.id, 'approval.failed', { approvalId, error: err.message });
      return { allowed: false, reason: 'send_failed', approvalId };
    }

    let answer = { ok: false, reason: 'timeout' };
    if (pollDb) {
      const until = Date.now() + seconds * 1000;
      while (Date.now() < until) {
        const row = db.get('SELECT status FROM approvals WHERE id = ?', [approvalId]);
        if (row && row.status !== 'pending') break;
        await new Promise((r) => setTimeout(r, 500));
      }
    } else {
      answer = await human.waitFor(`approval:${approvalId}`, seconds * 1000);
    }
    const row = db.get('SELECT * FROM approvals WHERE id = ?', [approvalId]);

    if (row && row.status !== 'pending') {
      // اتحسمت من مكان تاني (زرار أو رد نصي)
      const allowed = row.status === 'approved';
      return { allowed, reason: row.status, approvalId, messageId: sent && sent.message_id };
    }

    if (!answer.ok) {
      db.run('UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?',
        ['expired', now(), 'timeout', approvalId]);
      audit(task.id, 'approval.expired', { approvalId, tool: tool.name });
      return { allowed: false, reason: 'timeout', approvalId, messageId: sent && sent.message_id };
    }

    const allowed = answer.value === 'yes';
    db.run('UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?',
      [allowed ? 'approved' : 'denied', now(), 'owner', approvalId]);
    audit(task.id, allowed ? 'approval.approved' : 'approval.denied', { approvalId, tool: tool.name, risk });
    return { allowed, reason: allowed ? 'approved' : 'denied', approvalId, messageId: sent && sent.message_id };
  }

  // تنضيف عند الإقلاع: صفوف منتهية أو معلقة لمهام مش شغالة بتتقفل
  function sweep() {
    const ts = now();
    const expired = db.run("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?", [ts, ts]);
    const orphan = db.run(
      `UPDATE approvals SET status = 'cancelled', decided_at = ?
       WHERE status = 'pending' AND task_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = approvals.task_id AND t.status = 'running')`, [ts]
    );
    return { expired: Number(expired.changes || 0), cancelled: Number(orphan.changes || 0) };
  }

  async function gate({ task, tool, args, chatId, risk: riskOverride }) {
    const grant = Number(task.grant_level);
    const callRisk = Number.isInteger(riskOverride) ? riskOverride : Number(tool.risk || 0);
    if (!requiresApproval({ ...tool, risk: callRisk }, grant)) {
      audit(task.id, 'tool.auto_allowed', { tool: tool.name, risk: tool.risk, grant }, 'system');
      return { allowed: true, reason: 'within_grant' };
    }
    return request({ task, tool, args, chatId, risk: callRisk });
  }

  // القرار بيتكتب في الجدول على طول. ده اللي بيخلي العامل اللي في عملية
  // تانية يشوف الموافقة، واللي بيخلي الطلب ميتحسمش مرتين.
  function decide(approvalId, decision, by = 'owner') {
    // صف منتهي أو تابع لمهمة مش شغالة مش بيتحسم: زر قديم أو "موافق" متأخرة
    // مكانش المفروض تنفذ حاجة من تشغيل قديم.
    const row = db.get('SELECT * FROM approvals WHERE id = ?', [Number(approvalId)]);
    if (!row || row.status !== 'pending') return { ok: false, reason: 'not_pending' };
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
      db.run("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ?", [now(), Number(approvalId)]);
      return { ok: false, reason: 'expired' };
    }
    if (row.task_id) {
      const task = db.get('SELECT status FROM tasks WHERE id = ?', [Number(row.task_id)]);
      if (task && task.status !== 'running') {
        db.run("UPDATE approvals SET status = 'cancelled', decided_at = ? WHERE id = ?", [now(), Number(approvalId)]);
        return { ok: false, reason: 'task_not_running' };
      }
    }
    const allowed = decision === 'yes' || decision === 'approved';
    const r = db.run(
      `UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?
       WHERE id = ? AND status = 'pending'`,
      [allowed ? 'approved' : 'denied', now(), by, Number(approvalId)]
    );
    if (r.changes > 0) {
      const row = db.get('SELECT * FROM approvals WHERE id = ?', [Number(approvalId)]);
      audit(row && row.task_id, allowed ? 'approval.approved' : 'approval.denied',
        { approvalId: Number(approvalId), tool: row && row.tool_name, risk: row && row.risk }, by);
    }
    // القرار بيرجع {ok, reason}: المعالج بيقول لصاحبه نتيجة القرار الحقيقية
    // (نافذة قفلت / مهمة مش شغالة / مفيش صف مستني)، مش «تمام» على طول.
    return { ok: r.changes > 0, reason: r.changes > 0 ? 'decided' : 'not_pending' };
  }

  // من bot.js: زرار اتضغط
  function handleCallback(data, fromUserId) {
    const m = /^ap:(\d+):(yes|no)$/.exec(String(data || ''));
    if (!m) return { handled: false };
    const approvalId = Number(m[1]);
    const row = db.get('SELECT * FROM approvals WHERE id = ?', [approvalId]);
    if (!row) return { handled: true, ok: false, text: copy.approvals.callbackMissing };
    if (String(fromUserId) !== String(config.telegram.ownerId)) {
      audit(row.task_id, 'approval.rejected_foreign_user', { approvalId, fromUserId });
      return { handled: true, ok: false, text: copy.approvals.callbackForeign };
    }
    if (row.status !== 'pending') return { handled: true, ok: false, text: copy.approvals.callbackDecided };
    const decision = m[2] === 'yes' ? 'yes' : 'no';
    decide(approvalId, decision, 'owner');
    human.resolve(`approval:${approvalId}`, decision);
    return { handled: true, ok: true, text: decision === 'yes' ? copy.approvals.callbackYes : copy.approvals.callbackNo, approvalId, decision };
  }

  return { gate, request, handleCallback, decide, audit, sweep };
}

module.exports = { createApprovals, approvalSeconds };
