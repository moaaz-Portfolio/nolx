'use strict';
// شغل طويل بيعدّي حدود التشغيل. الموديل بيسجل الخطة، والبوت بينفذها خطوة
// خطوة في عملية لوحدها. الخطوة اللي خلصت بتتسجل في الجدول، فلو حصل قطع
// الشغل بيكمل من اللي بعدها.
const { isWhatsAppKey } = require('../bot/whatsapp');

const startJob = {
  name: 'start_job',
  description: 'تسجيل شغل طويل أو متعدد الخطوات (تقرير، بحث كبير، متابعة كذا حاجة) كـjob في الخلفية: الخطوات مرتبة وكل واحدة بتتعمل لوحدها، والبوت بيبعت رسالة واحدة لما يخلص أو يقف. الحاجة القصيرة اتعملها هنا على طول من غير job.',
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
    const limit = Math.max(1, Number(cfg.maxConcurrent) || 3);
    // مفيش رفض: اللي بيزيد عن الأماكن بيستنى دوره. بنحسب اللي شغال واللي
    // مستني قبله عشان نعرف ده هيبدأ على طول ولا هيستنى.
    const ahead = jobs.runningCount() + jobs.queuedCount();
    const willStart = ahead < limit;

    // القناة اللي الشغل جاي منها بتتسجل مع الشغل، والنتيجة بترجع عليها.
    const channel = isWhatsAppKey(ctx.chatId) ? 'whatsapp' : 'telegram';
    const job = jobs.create({ chatId: ctx.chatId, channel, goal, steps, taskId: ctx.task ? ctx.task.id : null });
    if (ctx.jobsRunner) { try { ctx.jobsRunner.tick(); } catch (_) {} }
    const lines = [
      `اتسجل شغل #${job.id} في الخلفية: ${goal}`,
      `الخطوات: ${steps.length}.`
    ];
    if (willStart) {
      lines.push('هيبدأ على طول، وهتوصل رسالة واحدة بس لما يخلص أو لو وقف محتاج حاجة.');
      lines.push('قولّي سطر واحد إنك بدأت ومش هتشتغل عليه هنا. متكررش الخطة في ردك.');
    } else {
      lines.push(`فيه ${ahead} شغل قبله (الأماكن ${limit})، فهو مستني دوره. هيبدأ لوحده أول ما تفضى مكانة، ومش محتاج أي حاجة منك.`);
      lines.push('قولّي سطر واحد إنه مستني دوره وهيبدأ لوحده. متكررش الخطة في ردك.');
    }
    return lines.join('\n');
  }
};

// حالة الشغل: بيانات بس، من غير جمل جاهزة. الموديل هو اللي بيكتب الرد
// على حسب اللي صاحبك سأله بالظبط.
function minutesSince(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

// "التقرير" و"تقرير" كلمة واحدة. بنشيل "ال" من الأول عشان المطابقة تشتغل
// بكلامه العادي مش بجذر الكلمة اللي في الهدف.
function bare(word) {
  return String(word || '').replace(/^(وال|بال|كال|فال|ال)/, '');
}

function wordsOf(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3)
    .map(bare)
    .filter((w) => w.length >= 3);
}

// مطابقة بالكلام: كام كلمة من سؤاله موجودة في هدف الشغل أو خطواته
function score(job, words) {
  const hay = wordsOf(job.goal + ' ' + (job.plan_json || ''));
  let hits = 0;
  for (const w of words) if (hay.includes(w)) hits++;
  return hits;
}

const jobStatus = {
  name: 'job_status',
  description: 'حالة الشغل اللي في الخلفية: الأهداف، الخطوات اللي خلصت، الخطوة الحالية، واللي مستني من صاحبك. للقراءة بس. استخدمها لما يسأل بتعمل إيه أو وصلت فين.',
  risk: 0,
  retryable: true,
  parameters: {
    type: 'object',
    properties: {
      about: { type: 'string', maxLength: 200, description: 'كلامه عن شغل معيّن لو حدد واحد (اختياري). سيبه فاضي لو بيسأل عن الكل.' }
    },
    required: []
  },
  async handler(args, ctx) {
    const jobs = ctx.jobs;
    if (!jobs) return 'مفيش مدير شغل في التشغيل ده.';
    // الشغل بتاع الشات ده بس. قبل كده كانت الحالة بترجع كل الشغل في الجهاز،
    // فشات يسأل «بتعمل إيه» يشوف هدف شغل شات تاني وخطواته.
    const active = typeof jobs.activeFor === 'function'
      ? jobs.activeFor(ctx.chatId)
      : jobs.active().filter((j) => String(j.chat_id) === String(ctx.chatId));
    const about = String(args.about || '').trim();

    if (!active.length) {
      const last = jobs.recent(ctx.chatId, 1)[0];
      if (!last) return 'مفيش أي شغل في الخلفية، لا شغال ولا مسجل.';
      return `مفيش شغل شغال دلوقتي. آخر شغل: "${last.goal}" — انتهى ${last.ended_at || last.updated_at}.`;
    }

    let picked = active;
    let matchedBy = null;
    if (about) {
      const words = wordsOf(about);
      const scored = active.map((j) => ({ j, s: score(j, words) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
      if (scored.length) {
        picked = [scored[0].j];
        matchedBy = about;
      }
    }

    const lines = [];
    lines.push(picked.length === 1 ? 'شغل واحد مطابق:' : `الشغل الشغال (${picked.length}):`);
    for (const job of picked) {
      const steps = jobs.planOf(job);
      const idx = Number(job.step_index) || 0;
      const waiting = job.status === 'waiting_on_user' || job.status === 'blocked';
      const onStepSince = minutesSince(job.last_heartbeat || job.started_at || job.created_at);
      lines.push('');
      lines.push(`الهدف: ${job.goal}`);
      if (waiting && job.result) lines.push(`مستني من صاحبك: ${String(job.result).slice(0, 300)}`);
      if (job.user_reply) lines.push(`صاحبك رد بـ: ${String(job.user_reply).slice(0, 120)}`);
      lines.push(`الخطوات (${steps.length}) — هو في الخطوة ${Math.min(idx + 1, steps.length)} من ${steps.length}${onStepSince !== null ? `، بقاله ${onStepSince} دقيقة عليها` : ''}:`);
      steps.forEach((step, i) => {
        const mark = i < idx ? 'خلصت' : i === idx ? (waiting ? 'واقفة' : 'شغالة') : 'لسه';
        lines.push(`  [${i + 1}] (${mark}) ${step}`);
      });
      const next = steps[idx + 1];
      if (next && !waiting) lines.push(`بعدها: ${next}`);
    }
    if (matchedBy) lines.push('', `(المطابقة كانت على كلامه: "${matchedBy}")`);
    lines.push('', 'دي بيانات من جدول الشغل. اكتب الرد إنت بكلام صاحبك: قد إيه وصل، وإيه اللي بعده، وإيه اللي مستني منه — على قد اللي سأله. مفيش أرقام شغل ولا كلمات حالة داخلية.');
    return lines.join('\n');
  }
};

module.exports = [startJob, jobStatus];
module.exports.jobStatus = jobStatus;
module.exports.startJob = startJob;
