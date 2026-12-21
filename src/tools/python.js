'use strict';
// تنفيذ Python. مقفول افتراضياً (PYTHON_ENABLED=1 عشان يفتح)، وخطر 2 يعني بيطلب
// موافقة صاحبك كل مرة. الكود بيتكتب في ملف في مجلد الـsandbox وبيتشغل كعملية منفصلة
// بمهلة، والمخرجات محدودة. مش sandbox على مستوى نظام التشغيل.
const fs = require('fs');
const path = require('path');
const { runProcess, ensureDir } = require('../security/sandbox');

module.exports = {
  name: 'run_python',
  description: 'تنفيذ كود Python وحفظ مخرجاته. مقفول افتراضياً وبيطلب موافقة صاحبك قبل التنفيذ. استخدمها للحسابات ومعالجة الملفات اللي مالهاش أداة جاهزة.',
  risk: 2,
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string', minLength: 1, maxLength: 20000, description: 'كود Python' },
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000, description: 'أقصى وقت تنفيذ بالمللي' }
    },
    required: ['code']
  },
  // القدرة بتتقرا من نفس الإعداد اللي المنفّذ بيقرا منه: أداة مقفولة بتترفض
  // قبل أي طلب موافقة، مش بعده.
  available: (ctx) => !!(ctx && ctx.config && ctx.config.python && ctx.config.python.enabled),
  unavailable: () => 'تنفيذ Python مقفول في النسخة دي. مش هطلب موافقة على حاجة مش هقدر أنفذها، ومقدرش أشغّل كود على جهازك دلوقتي.',
  async handler(args, ctx) {
    if (!ctx.config.python.enabled) {
      return 'تنفيذ Python مقفول. لازم تفتحه من .env (PYTHON_ENABLED=1) قبل الاستخدام.';
    }
    const dir = ensureDir(ctx.config.storage.sandbox);
    const file = path.join(dir, `script-${Date.now()}.py`);
    fs.writeFileSync(file, args.code, 'utf8');
    const res = await runProcess(ctx.config.python.bin, [file], {
      cwd: dir,
      timeoutMs: args.timeout_ms || ctx.config.python.timeoutMs,
      maxOutput: ctx.config.python.maxOutputChars
    });
    const parts = [`exit: ${res.code}${res.timedOut ? ' (اتقطع: تعدى الوقت)' : ''}`];
    if (res.stdout) parts.push(`stdout:\n${res.stdout}`);
    if (res.stderr) parts.push(`stderr:\n${res.stderr}`);
    if (!res.stdout && !res.stderr) parts.push('(مفيش مخرجات)');
    return parts.join('\n\n');
  }
};
