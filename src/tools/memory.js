'use strict';
// الذاكرة: حقائق بتتخزن في SQLite وبتتضاف لبرومبت النظام في كل مهمة جديدة.
module.exports = [
  {
    name: 'remember',
    description: 'حفظ حقيقة عن صاحبك أو عن شغله في الذاكرة، عشان تفتكرها بعدين من غير ما تسأله تاني. للبحث في المحفوظ استخدم recall.',
    // خطر 2: الذاكرة بتتحقن في البرومبت بعد كده، فأي حاجة بتتكتب هنا لازم
    // تمر على موافقته — الحفظ بيغيّر سلوك البوت في المهام الجاية.
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', minLength: 2, maxLength: 80, description: 'اسم قصير للحقيقة، مثل preferred_airline' },
        value: { type: 'string', minLength: 1, maxLength: 2000, description: 'القيمة' },
        kind: { type: 'string', maxLength: 30, description: 'fact | preference | task_note' }
      },
      required: ['key', 'value']
    },
    async handler(args, ctx) {
      const row = ctx.facts.remember({
        key: String(args.key).trim(),
        value: String(args.value),
        kind: args.kind || 'fact',
        source: 'agent',
        taskId: ctx.task.id
      });
      return `حفظت: ${row.key} = ${String(row.value).slice(0, 200)}`;
    }
  },
  {
    name: 'recall',
    description: 'بحث في الذاكرة المحفوظة عن حقيقة أو معلومة قديمة (اسم، سعر، قرار، تفاصيل من كلام سابق). استخدمها قبل ما تسأله عن حاجة يمكن تكون محفوظة.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1, maxLength: 200, description: 'الكلمة أو السؤال اللي بتدور عليه في المحفوظ' } },
      required: ['query']
    },
    async handler(args, ctx) {
      const rows = ctx.facts.search(args.query, 10);
      if (!rows.length) return `مفيش حاجة محفوظة عن "${args.query}".`;
      return rows.map((r) => `- ${r.key}: ${r.value}`).join('\n');
    }
  }
];
