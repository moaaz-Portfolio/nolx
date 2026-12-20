'use strict';
// مجموعة حلقة الفجوات. الفكرة: مهمة مش قادر عليها ← الأداة بترجع فشل بيسمّي
// القدرة الناقصة ← الفجوة بتتسجل ← نبني أو نظبط أداة ← إعادة تشغيل نفس الفحص
// ← النتيجة قبل وبعد بتتحفظ. مفيش ادعاء إن المهمة اتحلت غير لما الفحص ينجح.
const gaps = require('../lib/gaps');
const catalog = require('../catalog');

function db(ctx) {
  if (!ctx.db) throw Object.assign(new Error('مفيش قاعدة بيانات'), { code: 'NO_DB' });
  return ctx.db;
}

async function probe(gap) {
  if (!gap.probe_tool) return { ok: null, text: '(مفيش فحص محفوظ للفجوة دي)' };
  try {
    const out = await catalog.run(gap.probe_tool, gap.probe_args ? JSON.parse(gap.probe_args) : {}, { db: null });
    const text = String(out.text || '');
    // فحص بيرجع رسالة "القدرة ناقصة" = لسه مش قادر
    const missing = /CAPABILITY_MISSING|القدرة الناقصة|مش قادر/.test(text);
    return { ok: !missing, text };
  } catch (err) {
    return { ok: false, text: `فشل: ${err.message}` };
  }
}

module.exports = [
  {
    name: 'dev_gap_open',
    group: 'gaps',
    risk: 3,
    mutates: true,
    description: 'تسجيل فجوة قدرة: مهمة البوت مش قادر عليها + اسم القدرة الناقصة. لو فيه فحص (probe_tool) بيتشغّل ونتيجته بتتحفظ كـ"قبل". ده أول خطوة في حلقة التحسين.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', minLength: 5, maxLength: 500, description: 'المهمة اللي مش قادر عليها بالتفصيل' },
        capability: { type: 'string', minLength: 3, maxLength: 120, description: 'القدرة الناقصة، مثل ocr أو asr أو form_fill أو price_compare' },
        detail: { type: 'string', maxLength: 2000, description: 'رسالة الفشل بالحرف أو اللي وقف' },
        probe_tool: { type: 'string', maxLength: 60, description: 'أداة من الكتالوج تعيد نفس المحاولة بعدين' },
        probe_args: { type: 'object', description: 'وسائط الفحص' },
        task_id: { type: 'integer', minimum: 1 }
      },
      required: ['task', 'capability']
    },
    async approvalPreview(args) {
      return `فجوة جديدة — ${args.capability}\nالمهمة: ${args.task}${args.detail ? `\nالفشل: ${String(args.detail).slice(0, 600)}` : ''}${args.probe_tool ? `\nالفحص: ${args.probe_tool}` : ''}`;
    },
    async handler(args, ctx) {
      const gap = gaps.open(db(ctx), {
        taskText: args.task,
        capability: args.capability,
        detail: args.detail || null,
        probeTool: args.probe_tool || null,
        probeArgs: args.probe_args || null,
        taskId: args.task_id || (ctx.task ? ctx.task.id : null)
      });
      let before = null;
      if (args.probe_tool) {
        const res = await probe({ probe_tool: args.probe_tool, probe_args: args.probe_args ? JSON.stringify(args.probe_args) : null });
        before = res.text;
        gaps.update(db(ctx), gap.id, { after_result: null, detail: `${args.detail || ''}\n\nفحص أولي: ${String(res.text).slice(0, 800)}`.trim() });
      }
      return `اتسجلت فجوة #${gap.id}: ${gap.capability}\nالمهمة: ${gap.task}${before ? `\nنتيجة الفحص قبل: ${String(before).slice(0, 600)}` : ''}\nبعد كده: ابنِ أو ظبّط الأداة، وبعدين dev_gap_retry.`;
    }
  },
  {
    name: 'dev_gap_retry',
    group: 'gaps',
    risk: 3,
    mutates: true,
    description: 'إعادة تشغيل فحص الفجوة بعد ما تبني أو تظبط الأداة. لو الفحص نجح، الفجوة بتتقفل والنتيجة بتتحفظ كـ"بعد". لو لسه فاشلة، الفجوة بتفضل مفتوحة بسبب جديد.',
    parameters: {
      type: 'object',
      properties: {
        gap_id: { type: 'integer', minimum: 1 },
        tool_built: { type: 'string', maxLength: 120, description: 'اسم الأداة اللي اتبنت أو اتظبطت' }
      },
      required: ['gap_id']
    },
    async approvalPreview(args) {
      return `إعادة تشغيل فحص الفجوة #${args.gap_id}${args.tool_built ? ` بعد ${args.tool_built}` : ''} — لو نجح بتتقفل، ولو فشل بتفضل مفتوحة بسبب جديد.`;
    },
    async handler(args, ctx) {
      const store = db(ctx);
      const gap = gaps.get(store, args.gap_id);
      if (!gap) throw Object.assign(new Error(`مفيش فجوة #${args.gap_id}`), { code: 'NO_GAP' });
      const res = await probe(gap);
      const patch = { after_result: String(res.text).slice(0, 2000) };
      if (args.tool_built) patch.tool_built = args.tool_built;
      if (res.ok === true) {
        patch.status = 'resolved';
        patch.resolved = true;
        gaps.update(store, gap.id, patch);
        return `✅ الفجوة #${gap.id} اتقفلت: ${gap.capability}\nالنتيجة بعد: ${String(res.text).slice(0, 600)}`;
      }
      gaps.update(store, gap.id, patch);
      return `لسه مش قادر (فجوة #${gap.id}، ${gap.capability}): ${String(res.text).slice(0, 600)}`;
    }
  },
  {
    name: 'dev_gap_resolve',
    group: 'gaps',
    risk: 3,
    mutates: true,
    description: 'قفل فجوة بدليل: الأداة اللي اتبنت والنتيجة بعد. بيتسجل في السجل اللي بيتقرا قبل الشغل الجاي.',
    parameters: {
      type: 'object',
      properties: {
        gap_id: { type: 'integer', minimum: 1 },
        tool_built: { type: 'string', minLength: 3, maxLength: 120 },
        after_result: { type: 'string', maxLength: 2000 },
        notes: { type: 'string', maxLength: 2000 }
      },
      required: ['gap_id', 'tool_built']
    },
    async approvalPreview(args) {
      return `قفل الفجوة #${args.gap_id} بالأداة ${args.tool_built}${args.after_result ? `\nالنتيجة بعد: ${String(args.after_result).slice(0, 800)}` : ''}`;
    },
    async handler(args, ctx) {
      const row = gaps.resolve(db(ctx), args.gap_id, { toolBuilt: args.tool_built, afterResult: args.after_result || null, notes: args.notes || null });
      return `الفجوة #${row.id} اتقفلت: ${row.capability} ← ${row.tool_built}`;
    }
  },
  {
    name: 'dev_gap_list',
    group: 'gaps',
    risk: 0,
    readState: true,
    description: 'الفجوات المسجلة: المفتوحة والمقفولة، ومعاها القدرة والأداة اللي اتبنت.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'resolved', 'blocked'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      required: []
    },
    async handler(args, ctx) {
      if (!ctx.db) return 'مفيش قاعدة بيانات.';
      const rows = gaps.list(ctx.db, { status: args.status || null, limit: args.limit || 20 });
      const c = gaps.counts(ctx.db);
      if (!rows.length) return `مفيش فجوات مسجلة. (مفتوح ${c.open}، مقفول ${c.resolved})`;
      return `مفتوح ${c.open} / مقفول ${c.resolved}\n\n` + rows.map((r) => `#${r.id} [${r.status}] ${r.capability} — ${r.task_text}${r.tool_built ? `\n   الأداة: ${r.tool_built}` : ''}`).join('\n');
    }
  },
  {
    name: 'dev_gap_report',
    group: 'gaps',
    risk: 0,
    readState: true,
    description: 'تقرير الحلقة: لكل فجوة — المهمة، القدرة الناقصة، الأداة اللي اتبنت، والنتيجة قبل وبعد. ده السجل اللي بيوري إن التحسين حصل فعلاً.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      if (!ctx.db) return 'مفيش قاعدة بيانات.';
      const rows = gaps.list(ctx.db, { limit: 50 });
      if (!rows.length) return 'مفيش فجوات مسجلة لسه — مفيش تحسين بدليل.';
      const lines = ['# سجل الفجوات والقدرات', ''];
      for (const r of rows) {
        lines.push(`## #${r.id} ${r.capability} — ${r.status}`);
        lines.push(`- المهمة: ${r.task_text}`);
        if (r.detail) lines.push(`- اللي وقف: ${String(r.detail).slice(0, 400).replace(/\s+/g, ' ')}`);
        if (r.tool_built) lines.push(`- الأداة: ${r.tool_built}`);
        lines.push(`- قبل: ${String(r.before_result || '(مفيش فحص محفوظ)').slice(0, 300).replace(/\s+/g, ' ')}`);
        lines.push(`- بعد: ${String(r.after_result || '(لسه)').slice(0, 300).replace(/\s+/g, ' ')}`);
        lines.push('');
      }
      return lines.join('\n');
    }
  }
];
