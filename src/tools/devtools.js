'use strict';
// بوابة أدوات الشغل على النفس. الأدوات نفسها (٥٤ أداة في ٦ مجموعات) مش مسجلة
// في سجل الأدوات العادي، عشان ستين شيمة مش تتحمّل في كل جولة. الموديل بيدور
// بـdev_tools، بياخد الشيمة اللي محتاجها بـdev_tool_schema، وبينفّذها
// بـdev_tool_run.
//
// الأمان: dev_tool_run خطرها المعلن 3، وخطر الاستدعاء بيتحسب من الأداة الداخلية
// (أداة قراءة = 0، وأداة بتغيّر حاجة = 3). لو الحساب فشل لأي سبب، بيفضل 3 —
// الفشل بيتقفل مش بيتفتح. وطلب الموافقة بيوري التغيير بالحرف.
const catalog = require('./dev/catalog');
const lessons = require('./dev/lib/lessons');

const REFUSAL_CODES = new Set([
  'PROTECTED_PATH', 'PATH_ESCAPE', 'READ_ONLY', 'NO_TOOL', 'BAD_ARGS', 'SECURITY_DRIFT',
  'NEVER_READ', 'BIN_NOT_ALLOWED', 'BIN_MISSING', 'NOT_READ_ONLY', 'BAD_PATH', 'NO_DB', 'BAD_QUERY', 'BAD_BRANCH', 'BAD_PACKAGE', 'BAD_MESSAGE', 'CAPABILITY_MISSING', 'NO_ENGINE'
]);

function asRefusal(err) {
  return REFUSAL_CODES.has(err && err.code) ? `مرفوض: ${err.message}` : null;
}

module.exports = [
  {
    name: 'dev_tools',
    group: 'meta',
    risk: 0,
    readState: true,
    description: 'دليل أدوات الشغل على النفس: بيدور في ٦٨ أداة (فحص، اختبار، تحسين، بحث، تشخيص، أدوات مطوّر، حلقة فجوات، قدرات جديدة) ويرجع الاسم والمجموعة والخطر وسطر وصف. ابدأ من هنا قبل dev_tool_schema وdev_tool_run.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 80, description: 'كلمة في الاسم أو الوصف، مثل logs أو patch' },
        group: { type: 'string', enum: ['inspect', 'verify', 'patch', 'research', 'diag', 'util', 'gaps', 'capability'], description: 'مجموعة واحدة بس' },
        max: { type: 'integer', minimum: 1, maximum: 80 }
      },
      required: []
    },
    async handler(args, ctx) {
      const { tools, problems, groups } = catalog.load(ctx.logger, { fresh: false });
      const rows = catalog.summary(args.query || '', { group: args.group || null, max: args.max || 60 });
      const lines = [`${tools.size} أداة في ${Object.keys(groups).length} مجموعات.`];
      if (!args.group) {
        for (const [key, desc] of Object.entries(groups)) {
          const count = [...tools.values()].filter((t) => t.group === key).length;
          lines.push(`- ${key} (${count}): ${desc}`);
        }
        lines.push('');
      }
      if (!rows.length) {
        lines.push(`مفيش أداة تطابق "${args.query}".`);
      } else {
        const byGroup = {};
        for (const row of rows) (byGroup[row.group] = byGroup[row.group] || []).push(row);
        for (const [group, list] of Object.entries(byGroup)) {
          lines.push(`## ${group}`);
          for (const row of list) lines.push(`${row.risk === 3 ? '⚠️' : '·'} ${row.name} (${row.risk}) — ${row.description}`);
        }
      }
      if (ctx.db) {
        try {
          const recent = lessons.list(ctx.db, { limit: 5 });
          if (recent.length) {
            lines.push('', '## دروس محفوظة من شغل سابق');
            for (const l of recent) lines.push(`- [${l.topic}] ${String(l.lesson).slice(0, 220)}`);
          }
        } catch (_) { /* الجدول مش موجود */ }
      }
      if (problems.length) lines.push('', `⚠️ مشاكل تحميل: ${problems.join('; ')}`);
      return lines.join('\n');
    }
  },
  {
    name: 'dev_tool_schema',
    group: 'meta',
    risk: 0,
    readState: true,
    description: 'شيمة أداة واحدة من أدوات الشغل على النفس كاملة (الوسائط المطلوبة وأنواعها وخطرها). استخدمها قبل ما تنفّذ أداة للمرة الأولى.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 4, maxLength: 60, description: 'اسم الأداة، مثل dev_apply_patch' } },
      required: ['name']
    },
    async handler(args) {
      const schema = catalog.schemaOf(args.name);
      if (!schema) {
        const near = catalog.summary(String(args.name), { max: 5 }).map((t) => t.name);
        return `مفيش أداة اسمها ${args.name}.${near.length ? ` قريب: ${near.join(', ')}` : ' دور بـdev_tools.'}`;
      }
      return JSON.stringify(schema, null, 2);
    }
  },
  {
    name: 'dev_tool_run',
    group: 'meta',
    // الخطر المعلن 3: لو حساب خطر الاستدعاء فشل، بنقفل مش بنفتح.
    risk: 3,
    riskFor(args) {
      return catalog.riskOf(args && args.tool);
    },
    async approvalPreview(args) {
      const name = String((args && args.tool) || '');
      const risk = catalog.riskOf(name);
      const preview = await catalog.previewFor(name, (args && args.args) || {});
      const head = `الأداة: ${name} (خطر ${risk})`;
      if (!preview) return `${head}\n${JSON.stringify((args && args.args) || {}, null, 2).slice(0, 1000)}`;
      return `${head}\n\n${preview}`;
    },
    description: 'تنفيذ أداة من أدوات الشغل على النفس بالاسم. خطر الاستدعاء من الأداة الداخلية: قراءة = صفر (من غير موافقة)، وأي أداة بتغيّر كود أو إعداد أو حالة = 3 (موافقة، والمعاينة بتوري التغيير بالحرف).',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', minLength: 4, maxLength: 60 },
        args: { type: 'object', description: 'وسائط الأداة زي ما هي في شيمتها' }
      },
      required: ['tool']
    },
    async handler(args, ctx) {
      const name = String(args.tool || '');
      // الأداة الداخلية نفسها لازم تكون معروفة، وإلا مفيش حساب خطر ولا تنفيذ.
      const target = catalog.get(name);
      if (!target) {
        const near = catalog.summary(name, { max: 5 }).map((t) => t.name);
        return `مرفوض: مفيش أداة اسمها ${name}.${near.length ? ` قريب: ${near.join(', ')}` : ' دور بـdev_tools.'}`;
      }
      try {
        const out = await catalog.run(name, args.args || {}, ctx);
        return `[${out.tool} · ${out.group} · خطر ${out.risk} · ${out.ms}ms]\n${out.text}`;
      } catch (err) {
        const refusal = asRefusal(err);
        if (refusal) return refusal;
        throw err;
      }
    }
  }
];
