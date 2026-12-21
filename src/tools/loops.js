'use strict';
// أدوات الحلقات المفتوحة: البوت بيسجل حاجة يتابعها بعدين، أو بيقفلها لما تخلص.
module.exports = [
  {
    name: 'note_loop',
    description: 'تسجيل حاجة مفتوحة مع صاحبك عشان ترجع تفتحها بنفسك بعدين: وعد قلتهوله، أو شغل لسه ما خلصش، أو سؤال سألته ومستني رد. البوت بيرجع للكلام عنها لوحده بعد الوقت اللي تحدده.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'سطر واحد: إيه الحاجة اللي مفتوحة' },
        ask: { type: 'string', maxLength: 300, description: 'إيه اللي محتاجه منه لما تفتح الكلام، لو فيه حاجة' },
        kind: { type: 'string', maxLength: 20, description: 'unfinished | promise | question' },
        due_in_minutes: { type: 'integer', minimum: 5, maximum: 20160, description: 'بعد كام دقيقة تفتح الكلام عنها (افتراضي ١٢٠)' }
      },
      required: ['summary']
    },
    async handler(args, ctx) {
      if (!ctx.loops) return 'الحلقات مش متاحة في التشغيل ده.';
      const row = ctx.loops.create({
        chatId: ctx.chatId,
        kind: args.kind || 'unfinished',
        summary: args.summary,
        ask: args.ask || '',
        dueInMinutes: args.due_in_minutes || 120,
        taskId: ctx.task && ctx.task.id
      });
      if (!row) return 'مقدرتش أسجل المتابعة: النص فاضي.';
      return `سجلت متابعة #${row.id}، هفتكرها بعد كده لوحدي.`;
    }
  },
  {
    name: 'close_loop',
    description: 'قفل متابعة مفتوحة خلصت أو مبقاش ليها لازمة، عشان البوت ميفتحش الكلام عنها تاني.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'رقم المتابعة' },
        reason: { type: 'string', maxLength: 120, description: 'سبب القفل' }
      },
      required: ['id']
    },
    async handler(args, ctx) {
      if (!ctx.loops) return 'الحلقات مش متاحة في التشغيل ده.';
      ctx.loops.close(Number(args.id), args.reason || 'closed_by_agent');
      return `قفلت المتابعة #${args.id}.`;
    }
  }
];
