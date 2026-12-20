'use strict';
// تنفيذ أوامر محدودة جداً: قائمة سماح، مفيش shell، مهلة، خطر 3 (لا رجعة فيه) يعني
// موافقة صريحة كل مرة. مقفول افتراضياً.
const { runProcess, ensureDir } = require('../security/sandbox');

function allowed(command, allowlist) {
  const cmd = command.trim();
  return allowlist.some((a) => cmd === a || cmd.startsWith(a + ' '));
}

module.exports = {
  name: 'run_command',
  description: 'تنفيذ أمر من قائمة مسموح بها بس. مقفول افتراضياً وبيطلب موافقة صريحة كل مرة.',
  risk: 3,
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', minLength: 1, maxLength: 300, description: 'الأمر، من غير pipes أو تحويلات' }
    },
    required: ['command']
  },
  async handler(args, ctx) {
    if (!ctx.config.shell.enabled) {
      return 'تنفيذ الأوامر مقفول. صاحبك لازم يفتحه من .env (SHELL_ENABLED=1) ويحدد الأوامر المسموحة.';
    }
    const command = String(args.command).trim();
    if (/[|&;><`$]/.test(command)) return 'الأمر فيه رموز ممنوعة (| & ; > < ` $). ابعته بسيط.';
    if (!allowed(command, ctx.config.shell.allowlist)) {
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
    return parts.join('\n');
  }
};
