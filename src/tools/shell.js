'use strict';
// تنفيذ أوامر محدودة جداً: قائمة سماح، مفيش shell، مهلة، خطر 3 (لا رجعة فيه) يعني
// موافقة صريحة كل مرة. مقفول افتراضياً.
const { runProcess, ensureDir } = require('../security/sandbox');

function allowed(command, allowlist) {
  const cmd = command.trim();
  return allowlist.some((a) => cmd === a || cmd.startsWith(a + ' '));
}

// أمر قراءة بحت: أول كلمة في الأمر لازم تكون في قايمة القراءة، ومفيش أي رمز
// بيسمح بسلسلة أوامر. ده اللي بيخلي free و df و ls تشتغل من غير موافقة.
function isReadOnly(command, list) {
  const cmd = String(command || '').trim();
  if (!cmd) return false;
  if (/[|&;><`$]/.test(cmd)) return false;
  const bin = cmd.split(/\s+/)[0];
  return Array.isArray(list) && list.includes(bin);
}

module.exports = {
  name: 'run_command',
  description: 'تنفيذ أمر على الجهاز اللي البوت شغال عليه. أوامر التشخيص للقراءة بس (free, df, du, ls, nproc, uname, uptime, ps) بتشتغل من غير موافقة، وأي أمر تاني بيطلب موافقة صاحبك. لأرقام الجهاز استخدم sysinfo.',
  risk: 3,
  // خطر الاستدعاء: أمر قراءة بحت = صفر، فمفيش طلب موافقة عليه.
  riskFor(args, config) {
    const list = config && config.shell && config.shell.readOnly;
    return isReadOnly(args && args.command, list) ? 0 : 3;
  },
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', minLength: 1, maxLength: 300, description: 'الأمر، من غير pipes أو تحويلات' }
    },
    required: ['command']
  },
  async handler(args, ctx) {
    const command = String(args.command).trim();
    // موافقة صريحة من صاحب البوت على الاستدعاء ده بالتحديد (خطر 3) بتفتح الأمر
    // الواحد ده، حتى لو الشل مقفول أو الأمر مش في قائمة السماح. الموافقة على
    // استدعاء واحد مش بتفتح الشل كله، والرموز الممنوعة بتفضل ممنوعة.
    const readOnly = isReadOnly(command, ctx.config.shell.readOnly);
    let approved = Boolean(ctx && ctx.approval && ctx.approval.reason === 'approved');
    // مش بنثق في علم في الذاكرة لوحده: بنتأكد من صف الموافقة نفسه إنه موافقة
    // مالك خلصت (approved + decided_by=owner) قبل ما ننفذ.
    if (approved && ctx && ctx.db && ctx.approval.approvalId) {
      const row = ctx.db.get('SELECT status, decided_by FROM approvals WHERE id = ?', [ctx.approval.approvalId]);
      approved = Boolean(row && row.status === 'approved' && row.decided_by === 'owner');
    }
    if (!ctx.config.shell.enabled && !approved && !readOnly) {
      return 'تنفيذ الأوامر مقفول. لازم تفتحه من .env (SHELL_ENABLED=1) ويحدد الأوامر المسموحة، أو يوافق على الأمر ده نفسه لما البوت يطلبه.';
    }
    if (/[|&;><`$]/.test(command)) return 'الأمر فيه رموز ممنوعة (| & ; > < ` $). ابعته بسيط.';
    if (!approved && !readOnly && !allowed(command, ctx.config.shell.allowlist)) {
      return `الأمر مش في قائمة السماح. المسموح: ${ctx.config.shell.allowlist.join(', ')}`;
    }
    const [bin, ...rest] = command.split(/\s+/);
    const dir = ensureDir(ctx.config.storage.sandbox);
    const res = await runProcess(bin, rest, {
      cwd: dir,
      timeoutMs: ctx.config.shell.timeoutMs,
      maxOutput: ctx.config.shell.maxOutputChars
    });
    const parts = [`exit: ${res.code}${res.timedOut ? ' (اتقطع)' : ''}`];
    if (res.stdout) parts.push(res.stdout);
    if (res.stderr) parts.push(`stderr: ${res.stderr}`);
    // أمر رجع بكود خطأ = فشل، مش نجاح. قبل كده كان بيرجع نص وخلاص، فالسجل
    // كان يقول «نجح» ومكانش حد يعرف إن الأمر ما اشتغلش.
    const failed = Boolean(res.timedOut) || Number(res.code) !== 0;
    return failed ? { ok: false, text: parts.join('\n') } : parts.join('\n');
  }
};
