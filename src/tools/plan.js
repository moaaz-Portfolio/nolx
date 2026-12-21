'use strict';
// خطة المهمة كأداة. الموديل بيكتب الخطوات، بيرجّعها، وبيحدّث حالة كل خطوة.
// القيمة الحقيقية: قبل أي فعل لا رجعة فيه، الخطة بتقول إن الفعل ده كان مخطّط له.
const { readPlan, writePlan, formatPlan, STATUSES, LABELS } = require('../memory/plans');

module.exports = {
  name: 'plan',
  description: 'خطة المهمة: اكتب خطوات المهمة الطويلة واحفظها، وارجع اقراها كل ما تحس إنك تهت، وحدّث حالة كل خطوة. استخدمها قبل أي مهمة أكتر من ٣ خطوات وقبل أي فعل لا رجعة فيه.',
  risk: 1,
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['set', 'read', 'update'],
        description: 'set = تكتب خطة جديدة | read = تقرا الخطة الحالية | update = تغيّر حالة خطوة'
      },
      steps: {
        type: 'array',
        maxItems: 40,
        description: 'الخطوات (مع action=set). نص، أو كائن فيه step و status'
      },
      index: { type: 'integer', minimum: 1, maximum: 40, description: 'رقم الخطوة (مع action=update)، يبدأ من ١ زي ما ظاهرة في القايمة' },
      status: { type: 'string', enum: STATUSES, description: 'الحالة الجديدة: todo | doing | done | blocked' },
      note: { type: 'string', maxLength: 300, description: 'ملاحظة قصيرة على الخطوة (اختياري)' }
    },
    required: ['action']
  },
  async handler(args, ctx) {
    const taskId = ctx.task && ctx.task.id;
    if (!taskId) return 'مفيش مهمة مفتوحة أكتب فيها خطة.';

    if (args.action === 'set') {
      if (!Array.isArray(args.steps) || !args.steps.length) {
        return 'محتاج خطوات: ابعت steps بقايمة الخطوات اللي هتعملها بالترتيب.';
      }
      const plan = writePlan(ctx.db, taskId, args.steps);
      if (!plan.length) return 'الخطوات مش مفهومة. ابعت كل خطوة نص واضح.';
      return 'حفظت الخطة.\n' + formatPlan(plan);
    }

    if (args.action === 'update') {
      const plan = readPlan(ctx.db, taskId);
      if (!plan.length) return 'مفيش خطة محفوظة. اكتبها الأول بـaction=set.';
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 1 || idx > plan.length) {
        return `رقم الخطوة غلط. الخطة فيها ${plan.length} خطوة، والرقم من ١ لـ${plan.length}.`;
      }
      if (!STATUSES.includes(args.status)) {
        return `الحالة لازم تكون واحدة من: ${STATUSES.join(', ')}.`;
      }
      plan[idx - 1].status = args.status;
      if (args.note) plan[idx - 1].note = String(args.note).slice(0, 300);
      const saved = writePlan(ctx.db, taskId, plan);
      return `حدّثت الخطوة ${idx} لـ"${LABELS[args.status]}".\n` + formatPlan(saved);
    }

    // read
    const plan = readPlan(ctx.db, taskId);
    if (!plan.length) return 'مفيش خطة محفوظة للمهمة دي. لو المهمة طويلة، اكتبها بـaction=set.';
    return formatPlan(plan);
  }
};
