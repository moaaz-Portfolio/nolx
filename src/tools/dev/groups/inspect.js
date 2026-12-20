'use strict';
// مجموعة الفحص: البوت بيبص على نفسه — كوده، لوجه، قاعدته، إعداده، برومبته،
// تكلفته، وفشله. كلها قراءة بس، وكل ناتج بيمر على حجب الأسرار في الكتالوج.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('../lib/paths');
const registryLib = require('../../../tools/index');
const { buildSystemPrompt } = require('../../../ai/prompts');
const { redact, redactEnvText, describeSecret } = require('../../../security/redact');

function needDb(ctx) {
  if (!ctx.db) throw Object.assign(new Error('مفيش قاعدة بيانات في السياق ده'), { code: 'NO_DB' });
  return ctx.db;
}

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = Array.isArray(v) ? v.join(',') : v;
  }
  return out;
}

module.exports = [
  {
    name: 'dev_tree',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'شجرة ملفات كود البوت نفسه (من غير node_modules و.git وبروفايلات المتصفح)، مع حجم كل ملف. ابدأ بيها لما تحتاج تعرف إيه فين.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 200, description: 'مجلد فرعي (فاضي = جذر المشروع)' },
        max: { type: 'integer', minimum: 10, maximum: 800, description: 'أقصى عدد عناصر' }
      },
      required: []
    },
    async handler(args) {
      const { rel, entries, truncated } = paths.tree(args.path || '', { max: args.max || 300 });
      const lines = entries.map((e) => `${e.dir ? '📁' : '📄'} ${e.path}${e.dir ? '' : ` (${e.size})`}`);
      return `المجلد: ${rel}\n${lines.join('\n')}${truncated ? '\n… اتقص، ضيّق البحث بـpath' : ''}`;
    }
  },
  {
    name: 'dev_read_source',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'قراءة ملف من كود البوت نفسه بأرقام سطور. القيم السرية بتتحجب قبل ما ترجع. استخدمها قبل أي باتش عشان تشوف الكود الحالي.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار الملف بالنسبة لجذر المشروع، مثل src/tools/shell.js' },
        from_line: { type: 'integer', minimum: 1, description: 'ابدأ من السطر ده' },
        to_line: { type: 'integer', minimum: 1, description: 'لحد السطر ده' },
        max_chars: { type: 'integer', minimum: 200, maximum: 20000 }
      },
      required: ['path']
    },
    async handler(args) {
      const file = paths.readText(args.path, { maxChars: args.max_chars || 12000 });
      const lines = file.text.split('\n');
      const from = Math.max(1, Number(args.from_line) || 1);
      const to = Math.min(lines.length, Number(args.to_line) || lines.length);
      const body = lines.slice(from - 1, to).map((line, i) => `${String(from + i).padStart(4)}| ${line}`).join('\n');
      const guard = require('../../../security/protected').isProtected(file.rel);
      const note = guard.protected ? `\n\n(ملاحظة: ${file.rel} ملف محمي — ${guard.reason}. ينفع تقراه، ومينفعش تعدّله بأي أداة.)` : '';
      return `${file.rel} — سطور ${from}-${to} من ${lines.length} (${file.size} بايت)\n${body}${note}`;
    }
  },
  {
    name: 'dev_search_code',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'بحث في كود البوت: نص عادي أو regex، وبيرجع ملف:سطر:النص. ده اللي بيوصلك لأي مكان بسرعة قبل ما تقرا الملف كله.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', minLength: 2, maxLength: 300 },
        regex: { type: 'boolean', description: 'اعتبرها regex' },
        glob: { type: 'string', maxLength: 80, description: 'حصّر البحث في مسارات فيها النص ده' },
        max: { type: 'integer', minimum: 1, maximum: 200 }
      },
      required: ['pattern']
    },
    async handler(args) {
      const hits = paths.searchCode(args.pattern, { regex: Boolean(args.regex), max: args.max || 60, glob: args.glob || null });
      if (!hits.length) return `مفيش نتائج لـ"${args.pattern}" في كود المشروع.`;
      return `${hits.length} نتيجة:\n` + hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n');
    }
  },
  {
    name: 'dev_read_logs',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'قراءة لوج البوت: آخر سطور، مفلترة بمستوى (error/warn/info/debug). ده مكان أول حاجة تتشوف لما حاجة تفشل.',
    parameters: {
      type: 'object',
      properties: {
        lines: { type: 'integer', minimum: 5, maximum: 500 },
        level: { type: 'string', enum: ['error', 'warn', 'info', 'debug'], description: 'يعرض السطور اللي فيها المستوى ده بس' },
        file: { type: 'string', maxLength: 120, description: 'اسم ملف اللوج (فاضي = الأحدث)' }
      },
      required: []
    },
    async handler(args, ctx) {
      const dir = ctx.config && ctx.config.storage && ctx.config.storage.logs;
      if (!dir || !fs.existsSync(dir)) return 'مفيش مجلد لوج على الجهاز ده.';
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
      if (!files.length) return 'مفيش ملفات لوج.';
      const name = args.file && files.includes(args.file) ? args.file : files[files.length - 1];
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      const wanted = Math.max(5, Math.min(500, Number(args.lines) || 80));
      const text = fs.readFileSync(full, 'utf8');
      let rows = text.split('\n').filter(Boolean);
      if (args.level) rows = rows.filter((line) => new RegExp(`\\b${args.level.toUpperCase()}\\b`).test(line));
      const tail = rows.slice(-wanted).map((l) => redact(l).slice(0, 400));
      return `${name} (${Math.round(stat.size / 1024)} كيلو، ${rows.length} سطر${args.level ? ` مستوى ${args.level}` : ''})\n${tail.join('\n') || '(فاضي)'}`;
    }
  },
  {
    name: 'dev_db_tables',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'جداول قاعدة بيانات البوت نفسها: كل جدول وأعمدته وعدد صفوفه. الأساس قبل أي استعلام.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
      const out = [];
      for (const { name } of tables) {
        let cols = [];
        try { cols = db.all(`PRAGMA table_info(${name})`).map((c) => `${c.name}:${c.type}`); } catch (_) { cols = ['?']; }
        let n = 0;
        try { n = Number(db.get(`SELECT COUNT(*) AS n FROM ${name}`).n) || 0; } catch (_) { n = -1; }
        out.push(`${name} (${n} صف)\n  ${cols.join(', ')}`);
      }
      return out.join('\n\n') || 'مفيش جداول.';
    }
  },
  {
    name: 'dev_db_query',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'استعلام قراءة بس (SELECT أو WITH) على قاعدة بيانات البوت. أي حاجة بتكتب أو تحذف أو تعدّل بتترفض — سجل التدقيق والحالة مش بيتلمسوا من هنا.',
    parameters: {
      type: 'object',
      properties: {
        sql: { type: 'string', minLength: 6, maxLength: 2000, description: 'استعلام SELECT/WITH واحد' },
        limit: { type: 'integer', minimum: 1, maximum: 200 }
      },
      required: ['sql']
    },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const sql = String(args.sql).trim().replace(/;\s*$/, '');
      if (!/^(select|with)\b/i.test(sql)) {
        throw Object.assign(new Error('قراءة بس: الاستعلام لازم يبدأ بـSELECT أو WITH. الكتابة والتعديل والحذف ممنوعين من هنا.'), { code: 'READ_ONLY' });
      }
      if (/;/.test(sql)) throw Object.assign(new Error('استعلام واحد بس — مفيش ; في النص'), { code: 'READ_ONLY' });
      if (/\b(insert|update|delete|drop|alter|attach|detach|pragma|vacuum|create|replace|trigger)\b/i.test(sql)) {
        throw Object.assign(new Error('فيه كلمة بتغيّر حاجة في الاستعلام. القراءة بس.'), { code: 'READ_ONLY' });
      }
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
      const rows = db.all(`SELECT * FROM (${sql}) LIMIT ${limit}`);
      if (!rows.length) return 'مفيش صفوف.';
      const cols = Object.keys(rows[0]);
      const lines = rows.map((r) => cols.map((c) => {
        const v = r[c];
        if (v === null || v === undefined) return '';
        const s = String(v).replace(/\s+/g, ' ');
        return s.length > 160 ? s.slice(0, 160) + '…' : s;
      }).join(' | '));
      return `${rows.length} صف (أقصى ${limit})\n${cols.join(' | ')}\n${lines.join('\n')}`;
    }
  },
  {
    name: 'dev_config',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'الإعداد الفعّال للبوت زي ما هو شغال دلوقتي، والمفاتيح محجوبة. بيوريك الفرق بين اللي في .env واللي الكود شايفه.',
    parameters: {
      type: 'object',
      properties: { section: { type: 'string', maxLength: 40, description: 'قسم واحد بس، مثل shell أو limits أو permissions' } },
      required: []
    },
    async handler(args, ctx) {
      const config = ctx.config || {};
      const flat = flatten(config);
      const rows = Object.entries(flat)
        .filter(([k]) => !args.section || k.startsWith(`${args.section}.`))
        .filter(([k]) => !/^(pricing|isPeak)$/.test(k));
      if (!rows.length) return `مفيش قسم اسمه ${args.section}.`;
      return rows.map(([k, v]) => `${k} = ${v === '' ? '(فاضي)' : String(v).slice(0, 200)}`).join('\n');
    }
  },
  {
    name: 'dev_prompt',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'البرومبت اللي الموديل بيشوفه بالحرف في مهمة جديدة، مع بصمة (hash) وطوله. لو عدّلت البرومبت، قارن البصمة قبل وبعد.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      const config = ctx.config || {};
      const { tools, problems } = registryLib.load(config.tools && config.tools.dir ? config.tools.dir : path.join(paths.ROOT, 'src/tools'), null);
      const facts = ctx.facts && typeof ctx.facts.forPrompt === 'function' ? ctx.facts.forPrompt() : [];
      const prompt = buildSystemPrompt({ config, facts, tools: registryLib.schemas(tools), resume: null, plan: null });
      const hash = crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16);
      const note = problems.length ? `\n\n(مشاكل تحميل أدوات: ${problems.join('; ')})` : '';
      return `بصمة البرومبت: ${hash} — ${prompt.length} حرف — ${tools.size} أداة مسجلة\n\n${prompt}${note}`;
    }
  },
  {
    name: 'dev_costs',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'الاستهلاك والتكلفة من جدول api_usage: إجمالي، ولكل مهمة، ولكل موديل. أرقام من قاعدة البيانات، مش تقديرات.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 90 },
        task_id: { type: 'integer', minimum: 1, description: 'مهمة واحدة بس' }
      },
      required: []
    },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const days = Math.max(1, Math.min(90, Number(args.days) || 7));
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const where = args.task_id ? 'WHERE task_id = ? AND created_at >= ?' : 'WHERE created_at >= ?';
      const params = args.task_id ? [args.task_id, since] : [since];
      const total = db.get(`SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage ${where}`, params);
      const perTask = db.all(`SELECT task_id, COUNT(*) AS requests, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage ${where} GROUP BY task_id ORDER BY cost DESC LIMIT 10`, params);
      const perModel = db.all(`SELECT model, COUNT(*) AS requests, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage ${where} GROUP BY model ORDER BY cost DESC LIMIT 10`, params);
      const fmt = (n) => `$${Number(n || 0).toFixed(6)}`;
      return [
        `آخر ${days} يوم${args.task_id ? ` للمهمة #${args.task_id}` : ''}:`,
        `${total.requests} طلب — ${total.input} توكن داخل، ${total.output} توكن خارج — ${fmt(total.cost)}`,
        '',
        'أغلى المهام:',
        perTask.map((r) => `  #${r.task_id || '-'}: ${r.requests} طلب، ${fmt(r.cost)}`).join('\n') || '  (مفيش)',
        '',
        'لكل موديل:',
        perModel.map((r) => `  ${r.model || '-'}: ${r.requests} طلب، ${fmt(r.cost)}`).join('\n') || '  (مفيش)'
      ].join('\n');
    }
  },
  {
    name: 'dev_failures',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'آخر اللي فشل وليه: أخطاء الأدوات والأخطاء المسجلة في error_logs، مع تصنيف الخطأ وعدد المحاولات.',
    parameters: {
      type: 'object',
      properties: {
        hours: { type: 'integer', minimum: 1, maximum: 720 },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      required: []
    },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const hours = Math.max(1, Math.min(720, Number(args.hours) || 24));
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const since = new Date(Date.now() - hours * 3600000).toISOString();
      const errors = db.all(
        'SELECT id, task_id, tool_name, method, error, error_class, attempts, created_at FROM error_logs WHERE created_at >= ? ORDER BY id DESC LIMIT ?',
        [since, limit]
      );
      const calls = db.all(
        'SELECT id, task_id, tool_name, error, error_class, created_at FROM tool_calls WHERE ok = 0 AND created_at >= ? ORDER BY id DESC LIMIT ?',
        [since, limit]
      );
      const byClass = db.all('SELECT error_class, COUNT(*) AS n FROM error_logs WHERE created_at >= ? GROUP BY error_class ORDER BY n DESC', [since]);
      const parts = [`آخر ${hours} ساعة — ${errors.length} خطأ مسجل، ${calls.length} استدعاء أداة فاشل`];
      if (byClass.length) parts.push('بالتصنيف: ' + byClass.map((r) => `${r.error_class || '?'}=${r.n}`).join(', '));
      parts.push('', 'الأخطاء:');
      parts.push(errors.map((e) => `  ${e.created_at} #${e.task_id || '-'} ${e.tool_name || '-'}/${e.method || '-'} [${e.error_class || '?'}] ${String(e.error || '').slice(0, 200)}`).join('\n') || '  (مفيش)');
      parts.push('', 'استدعاءات فاشلة:');
      parts.push(calls.map((c) => `  ${c.created_at} #${c.task_id} ${c.tool_name} [${c.error_class || '?'}] ${String(c.error || '').slice(0, 160)}`).join('\n') || '  (مفيش)');
      return parts.join('\n');
    }
  },
  {
    name: 'dev_task_trace',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'مسار مهمة واحدة: الهدف، الحالة، الخطوات، وكل استدعاء أداة بنتيجته. ده اللي بيوريك إيه اللي حصل بالظبط في مهمة.',
    parameters: {
      type: 'object',
      properties: {
        task_id: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 200 }
      },
      required: ['task_id']
    },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const task = db.get('SELECT id, objective, status, grant_level, last_success, last_error, created_at, updated_at FROM tasks WHERE id = ?', [Number(args.task_id)]);
      if (!task) return `مفيش مهمة #${args.task_id}.`;
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 60));
      const steps = db.all('SELECT idx, kind, summary, created_at FROM task_steps WHERE task_id = ? ORDER BY idx DESC LIMIT ?', [task.id, limit]).reverse();
      const calls = db.all('SELECT id, tool_name, risk, ok, error, error_class, ms, created_at FROM tool_calls WHERE task_id = ? ORDER BY id DESC LIMIT ?', [task.id, limit]).reverse();
      return [
        `#${task.id} [${task.status}] ${task.objective}`,
        `تصريح: ${task.grant_level} — ${task.created_at} → ${task.updated_at}`,
        task.last_success ? `آخر نجاح: ${task.last_success}` : '',
        task.last_error ? `آخر خطأ: ${task.last_error}` : '',
        '',
        'الخطوات:',
        steps.map((s) => `  ${s.idx}. [${s.kind}] ${String(s.summary || '').slice(0, 160)}`).join('\n') || '  (مفيش)',
        '',
        'استدعاءات الأدوات:',
        calls.map((c) => `  #${c.id} ${c.tool_name} خطر${c.risk} ${c.ok ? '✅' : '❌'} ${c.ms || 0}ms${c.error ? ` — ${String(c.error).slice(0, 120)}` : ''}`).join('\n') || '  (مفيش)'
      ].filter((x) => x !== '').join('\n');
    }
  },
  {
    name: 'dev_audit',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'آخر قرارات سجل التدقيق: موافقات، رفض، رفض من مستخدم غريب، أدوات اتنفذت لوحدها. قراءة بس — السجل مش بيتعدّل ولا بيتمسح من أي أداة.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        action: { type: 'string', maxLength: 60, description: 'فلتر على نوع الحركة، مثل approval.approved' }
      },
      required: []
    },
    async handler(args, ctx) {
      const db = needDb(ctx);
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 30));
      const rows = args.action
        ? db.all('SELECT id, task_id, actor, action, detail, ts FROM audit_log WHERE action LIKE ? ORDER BY id DESC LIMIT ?', [`%${args.action}%`, limit])
        : db.all('SELECT id, task_id, actor, action, detail, ts FROM audit_log ORDER BY id DESC LIMIT ?', [limit]);
      if (!rows.length) return 'سجل التدقيق فاضي.';
      return rows.map((r) => `${r.ts} #${r.task_id || '-'} ${r.actor} ${r.action} ${String(r.detail || '').slice(0, 200)}`).join('\n');
    }
  },
  {
    name: 'dev_env',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'أسماء متغيرات البيئة وقيمها غير السرية. أي اسم شكله سر بيتعرض كـ"موجود" وطوله بس — القيمة عمرها ما بترجع.',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', maxLength: 60, description: 'حصّر في أسماء فيها النص ده' },
        include_values: { type: 'boolean', description: 'اعرض القيم غير السرية (الافتراضي true)' }
      },
      required: []
    },
    async handler(args) {
      const filter = String(args.filter || '').toUpperCase();
      const names = Object.keys(process.env).filter((k) => !filter || k.toUpperCase().includes(filter)).sort();
      const rows = names.map((name) => {
        const info = describeSecret(name);
        if (info.present && info.shape) {
          return `${name} = [سري: ${info.shape}، ${info.length} حرف]`;
        }
        if (info.present) return `${name} = [سري: ${info.length} حرف]`;
        const value = String(process.env[name] == null ? '' : process.env[name]);
        return `${name} = ${args.include_values === false ? '(موجود)' : (value === '' ? '(فاضي)' : redact(value).slice(0, 120))}`;
      });
      return rows.join('\n') || 'مفيش متغيرات بالفلتر ده.';
    }
  },
  {
    name: 'dev_env_file',
    group: 'inspect',
    risk: 0,
    readState: true,
    description: 'محتوى .env زي ما هو مع حجب قيم المفاتيح. ده اللي بيوريك أي إعداد متسجل وأي واحد ناقص.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      const file = path.join((ctx.config && ctx.config.root) || paths.ROOT, '.env');
      if (!fs.existsSync(file)) return 'مفيش ملف .env على الجهاز ده (البيئة بتيجي من متغيرات التشغيل).';
      return redactEnvText(fs.readFileSync(file, 'utf8'));
    }
  }
];
