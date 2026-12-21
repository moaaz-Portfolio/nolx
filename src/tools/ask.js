'use strict';
// سؤال لصاحبك والانتظار لحد ما يرد. لو مردش، مبنقفلش الموضوع: بنسأله مرة
// تانية بصيغة أقصر، وبعد كده بنسجله حلقة مفتوحة وبنبطل نسأل.
module.exports = {
  name: 'ask_user',
  description: 'سؤال صاحبك والانتظار لحد ما يرد. استخدمه بس لما تكون جربت تجيب الحاجة بنفسك ومفيش طريقة، أو لما القرار قراره (فلوس، إرسال باسمه، حذف، اختيار بين بدائل). مش بديل عن البحث أو التجربة.',
  risk: 0,
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string', minLength: 3, maxLength: 1500, description: 'السؤال، واضح ومحدد' },
      timeout_sec: { type: 'integer', minimum: 30, maximum: 1800, description: 'مدة الانتظار بالثواني' }
    },
    required: ['question']
  },
  async handler(args, ctx) {
    const question = String(args.question);
    const timeoutSec = args.timeout_sec || ctx.config.permissions.askTimeoutSec;
    const asks = ctx.asks || null;

    if (asks && asks.declined(ctx.chatId, question)) {
      return 'السؤال ده اترفض قبل كده، ومينفعش يتكرر. متسألوش تاني: اعرض بديل، أو كمّل من غير الحاجة دي وقول إيه اللي هيتأجل.';
    }
    if (asks && asks.attempts(ctx.chatId) >= asks.MAX_ASKS) {
      return 'سألته مرتين ومردش. متسألوش تالت: السؤال متسجل في الحلقات المفتوحة، وكمّل بأي بديل متاح أو قول إنك مستني.';
    }

    const res = await ctx.ask(ctx.chatId, question, timeoutSec * 1000, ctx.task && ctx.task.id);

    if (!res.ok) {
      // سؤال اتسأل مرتين = الحلقة المفتوحة هي نفس الصف، مفيش صف تاني بيتعمل.
      const n = asks ? asks.bump(ctx.chatId, question) : 2;
      if (n >= (asks ? asks.MAX_ASKS : 2)) {
        if (!asks && ctx.loops) {
          try {
            ctx.loops.create({
              chatId: ctx.chatId, kind: 'question', summary: question.slice(0, 300),
              ask: 'لو عايز نكمل، رد عليّ.', dueInMinutes: 60, taskId: ctx.task && ctx.task.id
            });
          } catch (_) {}
        }
        return 'مردش على السؤال مرتين. متسألوش تاني: السؤال متسجل في الحلقات المفتوحة، وكمّل بأي بديل أو قول إنك مستني.';
      }
      return 'مردش على السؤال. اسأله مرة واحدة بس بصيغة أقصر ومختلفة: قول بالظبط إيه اللي متعطل، وإيه اللي هيحصل لو مردش، واعرض بديل لو فيه طريقة تانية.';
    }

    if (asks && /^(لا|لأ|بلاش|مش عايز|مش عاوز|مش محتاج|سيبك|مش مهم|مش دلوقتي|خلاص)(\s|$|[.!،,؟?])/i.test(String(res.value).trim())) {
      asks.decline(ctx.chatId, question);
      return `رد الرفض: "${String(res.value).slice(0, 120)}". متسألوش عن ده تاني في المهمة دي — اعرض بديل أو كمّل من غيره.`;
    }

    if (asks) asks.clear(ctx.chatId);
    return `ردّه: ${res.value}`;
  }
};
