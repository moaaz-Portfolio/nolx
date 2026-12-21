'use strict';
// مهمة مؤقتة: مرة واحدة أو متكررة.
module.exports = {
  name: 'schedule_task',
  description: 'جدولة طلب يتنفذ بعدين، مرة واحدة أو متكرر، زي «لخّصلي أخبار التقنية كل يوم ٩ الصبح». الجدولة للطلب كله مش للتذكير بس. الجدولة شغالة طول ما البوت شغال: البوت بيتشغّل يدوي، فلو قفل قبل الميعاد الطلب مابيوصلكش — قول ده لصاحبك لما يجدول حاجة بعيدة.',
  risk: 1,
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', minLength: 3, maxLength: 1000, description: 'الطلب اللي هيتنفذ' },
      in_minutes: { type: 'integer', minimum: 1, maximum: 43200, description: 'بعد كام دقيقة من دلوقتي' },
      at: { type: 'string', maxLength: 40, description: 'وقت محدد بصيغة ISO مثل 2026-12-20T09:00:00' },
      repeat_minutes: { type: 'integer', minimum: 5, maximum: 43200, description: 'يتكرر كل كام دقيقة (اختياري)' }
    },
    required: ['prompt']
  },
  async handler(args, ctx) {
    if (!args.in_minutes && !args.at) return 'لازم تحدد الوقت: in_minutes أو at.';
    let runAt;
    if (args.at) {
      const d = new Date(args.at);
      if (Number.isNaN(d.getTime())) return 'صيغة الوقت مش مفهومة. استخدم ISO مثل 2026-12-20T09:00:00';
      runAt = d.toISOString();
    } else {
      runAt = new Date(Date.now() + Number(args.in_minutes) * 60000).toISOString();
    }
    const r = ctx.db.run(
      `INSERT INTO scheduled_tasks (chat_id, prompt, run_at, repeat_seconds, status, created_at) VALUES (?,?,?,?,?,?)`,
      [String(ctx.chatId), args.prompt, runAt, args.repeat_minutes ? Number(args.repeat_minutes) * 60 : null, 'pending', new Date().toISOString()]
    );
    const repeatText = args.repeat_minutes ? `، ويتكرر كل ${args.repeat_minutes} دقيقة` : '';
    return `جدولت مهمة #${r.lastInsertRowid}: "${args.prompt}" هتتنفذ ${runAt}${repeatText}.`;
  }
};
