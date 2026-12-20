'use strict';
// شغل طويل بيعدّي حدود التشغيل. الموديل بيسجل الخطة، والبوت بينفذها خطوة
// خطوة في عملية لوحدها. الخطوة اللي خلصت بتتسجل في الجدول، فلو حصل قطع
// الشغل بيكمل من اللي بعدها.
const { isWhatsAppKey } = require('../bot/whatsapp');

module.exports = {
  name: 'start_job',
  description: 'سجّل شغل طويل أو متعدد الخطوات (تقرير، بحث، متابعة كذا حاجة، شغل هياخد وقت) كـjob في الخلفية. الخطوات مرتبة وكل واحدة تتعمل لوحدها. البوت بيبعت رسالة واحدة لما الشغل يخلص أو يقف.',
  risk: 1,
  retryable: false,
  parameters: {
    type: 'object',
    properties: {
      goal: { type: 'string', description: 'الهدف بكلام صاحبك، سطر واحد' },
      steps: {
        type: 'array',
        items: { type: 'string' },
        description: 'الخطوات بالترتيب. كل خطوة جملة واحدة واضحة تتعمل لوحدها.'
      }
    },
    required: ['goal', 'steps']
  },
  async handler(args, ctx) {
    const cfg = (ctx.config && ctx.config.jobs) || {};
    if (process.env.JOB_CHILD === '1') {
      return 'إنت جوه شغل في الخلفية، ومينفعش تفتح شغل تاني من جواه. كمّل خطوتك.';
    }
    if (cfg.enabled === false) return 'الشغل في الخلفية متقفول في الإعدادات.';
    const goal = String(args.goal || '').trim();
    const steps = Array.isArray(args.steps) ? args.steps.map((s) => String(s || '').trim()).filter(Boolean) : [];
    if (!goal) return 'محتاج هدف الشغل (goal) بكلام صاحبك.';
    if (steps.length < 2) return 'الشغل الطويل محتاج خطتين على الأقل. لو الخطوة واحدة، نفّذها هنا على طول من غير job.';
    const maxSteps = Math.max(1, Number(cfg.maxSteps) || 12);
    if (steps.length > maxSteps) return `الخطوات كتير (${steps.length}). الحد ${maxSteps} — اقسم الشغل أو ادمج خطوات.`;

    const jobs = ctx.jobs;
    if (!jobs) return 'مفيش مدير شغل في التشغيل ده.';
    const limit = Math.max(1, Number(cfg.maxConcurrent) || 2);
    if (jobs.activeCount() >= limit) {
      return `فيه ${jobs.activeCount()} شغل شغالين بالفعل (الحد ${limit}). متسجلش شغل جديد دلوقتي — قول لصاحبك إن فيه شغل شغال وهنبدأ ده بعده.`;
    }

    // القناة اللي الشغل جاي منها بتتسجل مع الشغل، والنتيجة بترجع عليها.
    const channel = isWhatsAppKey(ctx.chatId) ? 'whatsapp' : 'telegram';
    const job = jobs.create({ chatId: ctx.chatId, channel, goal, steps, taskId: ctx.task ? ctx.task.id : null });
    if (ctx.jobsRunner) { try { ctx.jobsRunner.tick(); } catch (_) {} }
    return [
      `اتسجل شغل #${job.id} في الخلفية: ${goal}`,
      `الخطوات: ${steps.length}.`,
      'هيمشي لوحده، وهتوصل رسالة واحدة بس لما يخلص أو لو وقف محتاج حاجة.',
      'قول لصاحبك سطر واحد إنك بدأت ومش هتشتغل عليه هنا، ومتكررش الخطة في ردك.'
    ].join('\n');
  }
};
