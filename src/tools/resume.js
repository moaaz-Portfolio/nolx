'use strict';
// تسجيل آخر نقطة في الكلام: إحنا كنا فين، وإيه اللي بعده. سطر واحد لكل شات.
module.exports = [
  {
    name: 'note_resume',
    description: 'تسجيل آخر نقطة في الكلام مع صاحبك: إحنا كنا فين وإيه اللي بعده، في سطر واحد. البوت بيرجع يفتح الكلام منها لو الشات سكت مدة طويلة. لو الموضوع خلص أو شكرك، قول worth=false عشان ميفتحهوش تاني.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        line: { type: 'string', minLength: 3, maxLength: 300, description: 'سطر واحد: كنا واقفين عند إيه، وإيه اللي بعده' },
        worth: { type: 'boolean', description: 'صح لو يستاهل نرجع نفتح الكلام، غلط لو الموضوع اتقفل أو انتهى بشكر' },
        bucket: { type: 'string', maxLength: 10, description: 'urgent: حاجة مستنية منه أو قرار أو خطوة بتوقف الباقي أو وقتها محدد. normal: كلام عادي لسه مخلصش. لو مش متأكد خليها normal.' }
      },
      required: ['line']
    },
    async handler(args, ctx) {
      if (!ctx.resume) return 'تسجيل نقطة الكلام مش متاح في التشغيل ده.';
      const row = ctx.resume.save({
        chatId: ctx.chatId,
        line: args.line,
        worth: args.worth !== false,
        bucket: args.bucket
      });
      if (!row) return 'مقدرتش أسجل النقطة: السطر فاضي.';
      if (!row.worth) return 'تمام، قفلت الموضوع ومش هفتحه تاني.';
      return `سجلت إننا وقفنا عند: ${row.line.slice(0, 120)} (${row.bucket === 'urgent' ? 'مستعجل' : 'عادي'})`;
    }
  }
];
