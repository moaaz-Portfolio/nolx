'use strict';
// سؤال لصاحبك على تليجرام والانتظار لحد ما يرد. لو مردش في الوقت، بيرجع timeout
// والموديل بيعرف إنه مش عارف الإجابة.
module.exports = {
  name: 'ask_user',
  description: 'سؤال صاحبك على تليجرام والانتظار لحد ما يرد. استخدمه لما تحتاج معلومة أو قرار أو تدخل منه (تسجيل دخول، كابتشا، تأكيد).',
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
    const timeoutSec = args.timeout_sec || ctx.config.permissions.askTimeoutSec;
    const res = await ctx.ask(ctx.chatId, args.question, timeoutSec * 1000);
    if (!res.ok) return `صاحبك مردش خلال ${timeoutSec} ثانية. متخمّنش الإجابة: قول إنك محتاج منه رد واقف.`;
    return `رد صاحبك: ${res.value}`;
  }
};
