'use strict';
// أدوات النتائج المفتوحة: تسجيل طلب/وعد/سؤال/فكرة، والإضافة عليه، وقفله.
//
// القاعدة اللي الأدوات دي بتخدمها: الطلب مش بيخلص لما الرد يتبعت. بيفضل صف
// مفتوح بمالك ووقت نظرة جاية، وبيتقفل لما يحصل أو لما صاحبه يسحبه. اللي
// بيتضاف (قرار، نتيجة، ملاحظة، حاجز) بيتكتب في السجل، مش في دماغ الموديل.
const OWNER_HELP = 'مين دوره دلوقتي: user (مستني من صاحبه)، world (مستني من برّه)، assistant (دورنا)';
const STAKE_HELP = 'عواقب الانتظار: high (حاجة بتضيع)، normal، low';

module.exports = [
  {
    name: 'outcome_open',
    description: 'تسجيل نتيجة مفتوحة تفضل معاك بعد الرد: طلب لسه ما خلصش، وعد قلته، سؤال مستني رد، أو فكرة من عندك. اللي بتسجله هنا بيرجعلك في البرومبت، وبيتابعه البوت بنفسه لو وقته جه.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 3, maxLength: 300, description: 'سطر واحد: إيه الحاجة المفتوحة' },
        owner: { type: 'string', maxLength: 12, enum: ['user', 'world', 'assistant'], description: OWNER_HELP },
        kind: { type: 'string', maxLength: 12, enum: ['request', 'question', 'promise', 'unfinished', 'idea'], description: 'request طلب | question سؤال | promise وعد | unfinished شغل ناقص | idea فكرة من عندك' },
        ask: { type: 'string', maxLength: 300, description: 'أقل حاجة محتاجها منه لما تفتح الكلام، لو فيه حاجة' },
        reason: { type: 'string', maxLength: 300, description: 'ليه دي مفتوحة وإيه اللي بيحصل لو استنت' },
        stakes: { type: 'string', maxLength: 8, enum: ['high', 'normal', 'low'], description: STAKE_HELP },
        due_in_minutes: { type: 'integer', minimum: 5, maximum: 20160, description: 'بعد كام دقيقة تفتح الكلام عنها (افتراضي ١٢٠)' },
        blocked_by: { type: 'integer', minimum: 1, description: 'رقم نتيجة تانية لازم تخلص الأول' }
      },
      required: ['title']
    },
    async handler(args, ctx) {
      const store = ctx.outcomes;
      if (!store) return 'النتائج المفتوحة مش متاحة في التشغيل ده.';
      const row = store.create({
        chatId: ctx.chatId,
        kind: args.kind || 'request',
        owner: args.owner || null,
        title: args.title,
        ask: args.ask || '',
        reason: args.reason || '',
        stakes: args.stakes || 'normal',
        dueInMinutes: args.due_in_minutes || 120,
        taskId: ctx.task && ctx.task.id
      });
      if (!row) return 'مقدرتش أسجلها: العنوان فاضي.';
      let note = '';
      if (args.blocked_by) {
        const dep = store.get(Number(args.blocked_by));
        if (!dep) {
          store.close(row.id, { status: 'cancelled', reason: 'bad_dependency', what: 'النتيجة اللي كانت هتستنيها مش موجودة' });
          return `مفيش نتيجة بالرقم ${args.blocked_by}، فمسحت اللي سجلته.`;
        }
        store.link(row.id, dep.id);
        note = `، ومستنية #${dep.id} يخلص الأول`;
      }
      return `سجلتها #${row.id} (دور ${row.owner}${note}).`;
    }
  },
  {
    name: 'outcome_update',
    description: 'إضافة على نتيجة مفتوحة: اللي عرفته، أو قرار خدته، أو حاجة وقفتك. الإضافة بتتكتب في سجلها، فمش بتضيع لو التشغيل اتقطع.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'رقم النتيجة' },
        text: { type: 'string', minLength: 2, maxLength: 800, description: 'اللي عرفته أو قررته، سطر أو اتنين' },
        kind: { type: 'string', maxLength: 12, enum: ['note', 'finding', 'decision', 'block', 'unblock'], description: 'note ملاحظة | finding اللي لقيته | decision قرار | block وقفت على حاجة | unblock الحاجز اتشال' },
        owner: { type: 'string', maxLength: 12, enum: ['user', 'world', 'assistant'], description: 'غيّر الدور لو الدور اتحرك' },
        due_in_minutes: { type: 'integer', minimum: 5, maximum: 20160, description: 'امتى تشوفها تاني' }
      },
      required: ['id', 'text']
    },
    async handler(args, ctx) {
      const store = ctx.outcomes;
      if (!store) return 'النتائج المفتوحة مش متاحة في التشغيل ده.';
      const row = store.get(Number(args.id));
      if (!row) return `مفيش نتيجة بالرقم ${args.id}.`;
      store.append(row.id, {
        kind: args.kind || 'note',
        text: args.text,
        source: 'assistant',
        taskId: ctx.task && ctx.task.id
      });
      const patch = {};
      if (args.owner) patch.owner = args.owner;
      if (args.due_in_minutes) patch.next_look_at = new Date(Date.now() + Number(args.due_in_minutes) * 60000).toISOString();
      if (Object.keys(patch).length) store.update(row.id, patch);
      return `اتضافت على #${row.id}.`;
    }
  },
  {
    name: 'outcome_close',
    description: 'قفل نتيجة مفتوحة: خلصت فعلاً، أو صاحبه سحبها، أو مبقتش ليها لازمة. القفل بيقول السبب عشان لو رجعت للحاجة تعرف هي وقفت ليه.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'رقم النتيجة' },
        status: { type: 'string', maxLength: 12, enum: ['done', 'dropped', 'cancelled'], description: 'done خلصت | dropped سبتها | cancelled اتلغت' },
        reason: { type: 'string', maxLength: 120, description: 'سبب مختصر' },
        what: { type: 'string', maxLength: 400, description: 'إيه اللي حصل بالظبط' }
      },
      required: ['id']
    },
    async handler(args, ctx) {
      const store = ctx.outcomes;
      if (!store) return 'النتائج المفتوحة مش متاحة في التشغيل ده.';
      const row = store.get(Number(args.id));
      if (!row) return `مفيش نتيجة بالرقم ${args.id}.`;
      if (row.status !== 'open') return `#${row.id} كانت مقفولة خلاص (${row.status}).`;
      store.close(row.id, {
        status: args.status || 'done',
        reason: args.reason || '',
        what: args.what || '',
        source: 'assistant'
      });
      return `قفلت #${row.id}.`;
    }
  },
  {
    name: 'outcome_list',
    description: 'اللي لسه مفتوح معاه: كل حاجة بمالكها ووقت النظر الجاي، والمعلّق منها ومستني إيه. استخدمها لما يسألك إيه اللي فاضل أو إيه اللي مستني منه.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'أقصى عدد (افتراضي ١٠)' }
      }
    },
    async handler(args, ctx) {
      const store = ctx.outcomes;
      if (!store) return 'النتائج المفتوحة مش متاحة في التشغيل ده.';
      const rows = store.openWithState(ctx.chatId).slice(0, Number(args.limit) || 10);
      if (!rows.length) return 'مفيش حاجة مفتوحة دلوقتي.';
      const who = { user: 'مستني منك', world: 'مستني من برّه', assistant: 'شغلانتي' };
      const lines = rows.map((r) => {
        const state = r.blocked ? `معلّق مستني #${(r.blockedBy || []).map((b) => b.id).join('، #')}` : (who[r.owner] || r.owner);
        const last = r.last ? ` — آخر حاجة: ${String(r.last).slice(0, 120)}` : '';
        return `#${r.id} [${state}] ${String(r.title).slice(0, 200)}${last}`;
      });
      return `المفتوح (${rows.length}):\n${lines.join('\n')}`;
    }
  }
];
