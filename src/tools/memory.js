'use strict';
// الذاكرة كأدوات: حفظ، واسترجاع، ومسح.
//
// الفرق عن الأول: الحفظ بقى بنوع (قرار/تفضيل/مرفوض/فشل/معلّق)، والاسترجاع
// بقى بيرجّع القليل اللي ليه علاقة أو يقول "مفيش" صريح — مش بيرمي آخر ٢٥
// حقيقة في البرومبت ويسيب الموديل يفهم.
module.exports = [
  {
    name: 'remember',
    description: 'حفظ حاجة عن صاحبك أو عن شغله تفضل معاك بعدين: قرار، تفضيل، حاجة رفضها، حاجة فشلت وليه، أو حاجة لسه معلّقة.',
    // خطر 2: الذاكرة بتتحقن في البرومبت بعد كده، فأي حاجة بتتكتب هنا لازم
    // تمر على موافقته — الحفظ بيغيّر سلوك البوت في المهام الجاية.
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', minLength: 2, maxLength: 80, description: 'اسم قصير للموضوع، مثل preferred_airline أو قرار_الاستضافة' },
        value: { type: 'string', minLength: 1, maxLength: 2000, description: 'القيمة أو اللي المفروض يتفتكر، جملة أو جملتين' },
        kind: {
          type: 'string',
          enum: ['fact', 'preference', 'decision', 'rejection', 'failure', 'pending', 'event'],
          description: 'نوع الذاكرة: fact معلومة، preference تفضيل، decision قرار، rejection حاجة رفضها، failure حاجة فشلت، pending لسه معلّق، event حصل'
        },
        tags: { type: 'string', maxLength: 200, description: 'كلمات زيادة تساعد إنها تتلاقى بعدين (اختياري)' },
        pinned: { type: 'boolean', description: 'تتحط في البرومبت دايمًا (للحاجات الأساسية زي الاسم والمدينة)' }
      },
      required: ['key', 'value']
    },
    async handler(args, ctx) {
      const store = ctx.memory;
      const kind = args.kind || 'fact';
      if (store) {
        const out = store.remember({
          subject: String(args.key).trim(),
          body: String(args.value),
          kind,
          tags: args.tags ? String(args.tags) : '',
          source: 'agent',
          sourceRef: ctx.task ? ctx.task.id : null,
          channel: ctx.channel || null,
          pinned: Boolean(args.pinned)
        });
        if (!out || !out.row) return 'مش قادر أحفظ ده — الاسم أو القيمة فاضية.';
        const label = out.superseded
          ? `حدّثت «${out.row.subject}» (القديم اتحفظ في التاريخ)`
          : out.created ? `حفظت «${out.row.subject}»` : `«${out.row.subject}» محفوظة بالفعل`;
        return `${label} [${out.row.kind}]: ${String(out.row.body).slice(0, 200)}`;
      }
      // مسار قديم (لو الذاكرة الجديدة مش موصولة): نفس الجدول القديم
      const row = ctx.facts.remember({
        key: String(args.key).trim(),
        value: String(args.value),
        kind,
        source: 'agent',
        taskId: ctx.task.id
      });
      return `حفظت: ${row.key} = ${String(row.value).slice(0, 200)}`;
    }
  },
  {
    name: 'recall',
    description: 'تدوير في الذاكرة والكلام القديم اللي خرج من السياق. لو مفيش حاجة، بيرجع "مفيش" صريح — متخمّنش بعدها.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'اللي بتدور عليه، بكلامك' },
        kind: {
          type: 'string',
          enum: ['fact', 'preference', 'decision', 'rejection', 'failure', 'pending', 'event'],
          description: 'تحصر البحث في نوع واحد (اختياري)'
        }
      },
      required: ['query']
    },
    async handler(args, ctx) {
      const query = String(args.query || '');
      // مسار الذاكرة الجديدة: استرجاع + كلام قديم، وحكم واحد على "فيه ولا مفيش"
      if (ctx.recall && ctx.memory) {
        const result = ctx.recall.gather(query, { chatId: ctx.chatId });
        const items = args.kind
          ? result.memories.filter((m) => m.kind === args.kind)
          : result.memories;
        const shaped = { ...result, memories: items, found: Boolean(items.length || result.history.length) };
        ctx.memory.touch(items.map((m) => m.id));
        // نص للموديل، وبيانات للتحقق: الأرقام اللي اتقرت فعلًا في النداء ده،
        // وحالة الإحلال بتاعتها. الحكم على أي ادعاء بيتاخد من دول، مش من نص.
        const ids = ctx.recall.citedIds(shaped);
        // الشكل اللي بيتحقق منه: أرقام مفصولة بفواصل، بحد أقصى ٢٠.
        // الإحلال كأرقام بس — الحالة نفسها للموديل واللوج، مش للحقل.
        const superseded = ctx.memory.supersession(ids).map((r) => r.id);
        return {
          text: ctx.recall.describe(shaped),
          memory_ids: ids.slice(0, 20).join(','),
          memory_ids_count: ids.length,
          memory_superseded_ids: superseded.slice(0, 20).join(',')
        };
      }
      // مسار قديم
      const rows = ctx.facts.search(query, 10);
      if (!rows.length) return `مفيش حاجة محفوظة عن "${query}". مش هخمّن.`;
      return rows.map((r) => `- ${r.key}: ${r.value}`).join('\n');
    }
  },
  {
    name: 'forget',
    description: 'مسح حاجة من الذاكرة (لو صاحبك قال إنها غلط أو بقت مش صحيحة).',
    // خطر 2: بيمسح حاجة بتتحقن في البرومبت
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', minLength: 2, maxLength: 80, description: 'اسم الموضوع اللي اتسجل بيه' }
      },
      required: ['key']
    },
    async handler(args, ctx) {
      const key = String(args.key || '').trim();
      if (ctx.memory) {
        const n = ctx.memory.forget(key);
        if (!n) return `مفيش حاجة محفوظة بالاسم ده (${key}) — مفيش حاجة اتمسحت.`;
        return `مسحت «${key}» من الذاكرة (${n} سطر).`;
      }
      const n = ctx.facts.forget(key);
      return n ? `مسحت «${key}».` : `مفيش حاجة محفوظة بالاسم ده (${key}).`;
    }
  }
];
