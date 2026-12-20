'use strict';
// مجموعة التشخيص: الجهاز، الذاكرة، العمليات، أرشيف الحالة المشفّر، وجود سر من
// غير طبعه، الاتصال بالخدمات، وقت الأداة، سلامة القاعدة، وفحص أمان ذاتي.
const fs = require('fs');
const os = require('os');
const path = require('path');
const exec = require('../lib/exec');
const paths = require('../lib/paths');
const catalog = require('../catalog');
const protectedPaths = require('../../../security/protected');
const { describeSecret } = require('../../../security/redact');

const MB = 1024 * 1024;

function dirSize(dir, limit = 20000) {
  let total = 0;
  let files = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (files > limit) return;
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(full);
        else { total += fs.statSync(full).size; files++; }
      } catch (_) { /* ملف بيتغيّر */ }
    }
  };
  walk(dir);
  return { bytes: total, files };
}

async function probe(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal, headers: { 'User-Agent': 'nolx-health' } });
    return { ok: res.status < 500, status: res.status, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = [
  {
    name: 'dev_disk',
    group: 'diag',
    risk: 0,
    description: 'المساحة: إجمالي القرص، وحجم المجلدات المهمة (كود، output، logs، data، node_modules، .git). أول حاجة تتشوف لو التشغيل بيقع.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      let stat = null;
      try {
        const st = fs.statfsSync(paths.ROOT);
        stat = { total: Number(st.blocks) * Number(st.bsize), free: Number(st.bavail) * Number(st.bsize) };
      } catch (_) { /* مش مدعوم */ }
      const dirs = ['src', 'tests', 'output', 'logs', 'data', 'node_modules', '.git', 'profiles', 'wa-auth'];
      const rows = dirs.map((d) => {
        const full = path.join(paths.ROOT, d);
        if (!fs.existsSync(full)) return `${d}: مش موجود`;
        const s = dirSize(full);
        return `${d}: ${Math.round(s.bytes / MB)} ميجا (${s.files} ملف)`;
      });
      return [
        stat ? `القرص: ${Math.round(stat.total / MB)} ميجا الكل، ${Math.round(stat.free / MB)} ميجا فاضية` : 'القرص: مش مقروء على النظام ده',
        ...rows
      ].join('\n');
    }
  },
  {
    name: 'dev_memory',
    group: 'diag',
    risk: 0,
    description: 'الذاكرة: اللي العملية بتاخده دلوقتي (heap/RSS)، ذاكرة الجهاز، ومدة التشغيل. أرقام من العملية نفسها.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      const mem = process.memoryUsage();
      const fmt = (b) => `${Math.round(Number(b) / MB)} ميجا`;
      return [
        `العملية: heap ${fmt(mem.heapUsed)} من ${fmt(mem.heapTotal)}، RSS ${fmt(mem.rss)}، خارجي ${fmt(mem.external)}`,
        `الجهاز: ${fmt(os.totalmem())} الكل، ${fmt(os.freemem())} فاضية، ${os.cpus().length} أنوية`,
        `البوت شغال بقاله ${Math.round(process.uptime() / 60)} دقيقة، نود ${process.version}`
      ].join('\n');
    }
  },
  {
    name: 'dev_processes',
    group: 'diag',
    risk: 0,
    description: 'العمليات الشغالة: PID، الأب، الذاكرة، الأمر. بيدور على عمليات نود وعمال الشغل.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      if (process.platform === 'win32') {
        const res = await exec.run('node', ['-e', 'console.log(process.pid)'], { timeoutMs: 10000 });
        return `على ويندوز مفيش ps. العملية الحالية PID ${process.pid}، وأمر الفحص رجع ${res.code}.`;
      }
      const res = await exec.run('ps', ['-eo', 'pid,ppid,rss,etime,comm'], { timeoutMs: 15000, maxOutput: 20000 }).catch(() => null);
      if (!res) {
        const rows = [];
        for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
          try {
            const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
            if (!cmd) continue;
            rows.push(`${pid}: ${cmd.slice(0, 160)}`);
          } catch (_) { /* اختفت */ }
        }
        return rows.slice(0, 60).join('\n') || 'مفيش عمليات مقروءة.';
      }
      const lines = (res.stdout || '').split('\n');
      const interesting = lines.filter((l, i) => i === 0 || /node|python|chrome|chromium/i.test(l));
      return `(${lines.length - 1} عملية — اللي فيها نود/بايثون/كروم)\n${interesting.slice(0, 60).join('\n')}`;
    }
  },
  {
    name: 'dev_state_archive',
    group: 'diag',
    risk: 0,
    description: 'أرشيف الحالة المشفّر: موجود؟ حجمه وتاريخه؟ وإيه اللي جواه من غير فك تشفير (قايمة أسماء بس).',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      const candidates = ['state.enc', 'state.tar.gz', 'state.tar'];
      const found = candidates.filter((f) => fs.existsSync(path.join(paths.ROOT, f)));
      if (!found.length) return 'مفيش أرشيف حالة في المشروع (state.enc / state.tar.gz). الحالة ممكن تكون في كاش Actions بس.';
      const out = [];
      for (const name of found) {
        const full = path.join(paths.ROOT, name);
        const st = fs.statSync(full);
        out.push(`${name}: ${Math.round(st.size / 1024)} كيلو، آخر تعديل ${st.mtime.toISOString()}`);
        if (name.endsWith('.tar.gz') || name.endsWith('.tar')) {
          const res = await exec.run('tar', ['-tzf', name], { timeoutMs: 20000, allowFail: true }).catch(() => null);
          if (res && res.code === 0) {
            const entries = res.stdout.split('\n').filter(Boolean);
            out.push(`  ${entries.length} مدخل، أول 20:\n  ${entries.slice(0, 20).join('\n  ')}`);
          } else {
            out.push('  مقدرتش أقرا القايمة (tar مش موجود أو الملف مش tar).');
          }
        } else {
          out.push('  مشفّر — مش هفكّه من هنا. الفك مسؤولية سكربت النشر بصاحبه.');
        }
      }
      return out.join('\n');
    }
  },
  {
    name: 'dev_secret_present',
    group: 'diag',
    risk: 0,
    description: 'هل السر موجود؟ بيقول موجود/ناقص، وطوله وشكله — القيمة نفسها عمرها ما بترجع.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 2, maxLength: 120, description: 'اسم المتغير، مثل TELEGRAM_BOT_TOKEN' } },
      required: ['name']
    },
    async handler(args) {
      const info = describeSecret(String(args.name).toUpperCase());
      if (!info.present) return `${info.name}: ناقص — مش موجود في البيئة.`;
      if (info.empty) return `${info.name}: موجود بس فاضي.`;
      return `${info.name}: موجود (${info.length} حرف، شكل ${info.shape}). القيمة مش هتتعرض.`;
    }
  },
  {
    name: 'dev_connectivity',
    group: 'diag',
    risk: 0,
    description: 'اختبار الاتصال بالخدمات الخارجية اللي البوت بيعتمد عليها: تليجرام، مزوّد الموديل، بحث، npm. بيرجع الحالة والزمن.',
    parameters: {
      type: 'object',
      properties: { timeout_ms: { type: 'integer', minimum: 1000, maximum: 20000 } },
      required: []
    },
    async handler(args, ctx) {
      const config = ctx.config || {};
      const timeoutMs = Number(args.timeout_ms) || 8000;
      const targets = [
        { name: 'telegram', url: `${(config.telegram && config.telegram.apiBase) || 'https://api.telegram.org'}/bot/getMe` },
        { name: 'model', url: `${String((config.model && config.model.baseUrl) || 'https://api.deepseek.com').replace(/\/+$/, '')}/models` },
        { name: 'npm', url: 'https://registry.npmjs.org/-/ping' },
        { name: 'github', url: 'https://api.github.com/zen' }
      ];
      const rows = await Promise.all(targets.map(async (t) => {
        const r = await probe(t.url, timeoutMs);
        return `${r.ok ? '✅' : '❌'} ${t.name}: ${r.status || r.error} في ${r.ms}ms`;
      }));
      return rows.join('\n');
    }
  },
  {
    name: 'dev_time_tool',
    group: 'diag',
    risk: 0,
    description: 'قياس وقت أداة: بيشغّل أداة قراءة من الكتالوج N مرات ويقول المتوسط وأقصى وأقل وقت. أدوات القراءة بس — أي أداة بتغيّر حاجة بتترفض.',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', minLength: 4, maxLength: 60 },
        args: { type: 'object', description: 'وسائط الأداة' },
        runs: { type: 'integer', minimum: 1, maximum: 10 }
      },
      required: ['tool']
    },
    async handler(args, ctx) {
      const target = catalog.get(args.tool);
      if (!target) throw Object.assign(new Error(`مفيش أداة اسمها ${args.tool}`), { code: 'NO_TOOL' });
      if (Number(target.risk) > 0 || target.mutates) {
        throw Object.assign(new Error(`${args.tool} خطرها ${target.risk} — القياس للأدوات اللي بتقرا بس، عشان مفيش فعل يتكرر.`), { code: 'NOT_READ_ONLY' });
      }
      const runs = Math.max(1, Math.min(10, Number(args.runs) || 3));
      const times = [];
      for (let i = 0; i < runs; i++) {
        const started = Date.now();
        await catalog.run(args.tool, args.args || {}, ctx);
        times.push(Date.now() - started);
      }
      const sum = times.reduce((a, b) => a + b, 0);
      return `${args.tool}: ${runs} تشغيل — متوسط ${Math.round(sum / runs)}ms، أقل ${Math.min(...times)}ms، أقصى ${Math.max(...times)}ms (${times.join(', ')})`;
    }
  },
  {
    name: 'dev_db_integrity',
    group: 'diag',
    risk: 0,
    description: 'سلامة قاعدة البيانات: quick_check، عدد الصفوف في الجداول المهمة، وحجم الملف. بيكشف التلف بدري.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      if (!ctx.db) return 'مفيش قاعدة بيانات في السياق ده.';
      let check = 'unknown';
      try { check = String(Object.values(ctx.db.get('PRAGMA quick_check') || {})[0] || ''); } catch (err) { check = `فشل: ${err.message}`; }
      const tables = ['tasks', 'tool_calls', 'approvals', 'audit_log', 'error_logs', 'api_usage', 'jobs', 'dev_lessons'];
      const counts = tables.map((t) => {
        try { return `${t}=${Number(ctx.db.get(`SELECT COUNT(*) AS n FROM ${t}`).n)}`; } catch (_) { return `${t}=?`; }
      });
      const file = (ctx.config && ctx.config.storage && ctx.config.storage.db) || '(مش معروف)';
      const size = fs.existsSync(file) ? Math.round(fs.statSync(file).size / 1024) : 0;
      return `quick_check: ${check}\nالملف: ${path.basename(file)} (${size} كيلو)\n${counts.join(', ')}`;
    }
  },
  {
    name: 'dev_health',
    group: 'diag',
    risk: 0,
    description: 'صورة واحدة سريعة: مساحة، ذاكرة، سلامة القاعدة، بصمة الأمان، عدد الأخطاء آخر ساعة، وحجم اللوج. لو فيه مشكلة بتبان هنا الأول.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler(args, ctx) {
      const lines = [];
      const mem = process.memoryUsage();
      lines.push(`الذاكرة: RSS ${Math.round(mem.rss / MB)} ميجا، heap ${Math.round(mem.heapUsed / MB)}/${Math.round(mem.heapTotal / MB)} ميجا`);
      try {
        const st = fs.statfsSync(paths.ROOT);
        lines.push(`القرص: ${Math.round((Number(st.bavail) * Number(st.bsize)) / MB)} ميجا فاضية`);
      } catch (_) { lines.push('القرص: مش مقروء'); }
      if (ctx.db) {
        try {
          const ok = String(Object.values(ctx.db.get('PRAGMA quick_check') || {})[0] || '');
          lines.push(`القاعدة: ${ok}`);
          const since = new Date(Date.now() - 3600000).toISOString();
          const errs = ctx.db.get('SELECT COUNT(*) AS n FROM error_logs WHERE created_at >= ?', [since]);
          lines.push(`أخطاء آخر ساعة: ${Number(errs && errs.n) || 0}`);
        } catch (err) { lines.push(`القاعدة: فشل الفحص (${err.message})`); }
      }
      const state = protectedPaths.drift();
      lines.push(`بصمة الأمان: ${state.ok ? 'مطابقة' : `اختلاف (${state.reason}: ${state.changed.map((c) => c.path).join(', ') || '-'})`}`);
      const logs = (ctx.config && ctx.config.storage && ctx.config.storage.logs) || path.join(paths.ROOT, 'logs');
      if (fs.existsSync(logs)) {
        const files = fs.readdirSync(logs).filter((f) => f.endsWith('.log'));
        const size = files.reduce((n, f) => n + fs.statSync(path.join(logs, f)).size, 0);
        lines.push(`اللوج: ${files.length} ملف، ${Math.round(size / 1024)} كيلو`);
      }
      lines.push(`التشغيل: ${Math.round(process.uptime() / 60)} دقيقة`);
      return lines.join('\n');
    }
  },
  {
    name: 'dev_selfcheck',
    group: 'diag',
    risk: 0,
    description: 'فحص أمان ذاتي: بيأكد إن كل أداة بتغيّر حاجة خطرها 3، وإن الملفات المحمية بتترفض فعلاً، وإن بصمة ملفات البوابة مطابقة. ده اللي بيتأكد إن القواعد شغالة مش مكتوبة بس.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      const { tools, problems } = catalog.load();
      const checks = [];
      const mutators = [...tools.values()].filter((t) => t.mutates === true);
      const badRisk = mutators.filter((t) => t.risk !== 3);
      checks.push({ name: 'كل أداة بتغيّر حاجة خطرها 3', ok: badRisk.length === 0, detail: badRisk.map((t) => t.name).join(', ') });
      checks.push({ name: 'الكتالوج بيتحمّل من غير مشاكل', ok: problems.length === 0, detail: problems.join('; ') });

      const mustBlock = ['src/bot/approvals.js', 'src/security/permissions.js', 'src/security/hosts.js', 'src/ai/agent.js', 'src/tools/index.js', '.env', 'tests/run.js'];
      const leaked = mustBlock.filter((p) => {
        try { protectedPaths.assertWritable(p); return true; } catch (_) { return false; }
      });
      checks.push({ name: 'بوابة الملفات المحمية بترفض', ok: leaked.length === 0, detail: leaked.join(', ') });

      const drift = protectedPaths.drift();
      checks.push({ name: 'بصمة ملفات الأمان مطابقة', ok: drift.ok, detail: drift.reason === 'ok' ? '' : `${drift.reason}: ${drift.changed.map((c) => c.path).join(', ')}` });

      const noHandler = [...tools.values()].filter((t) => typeof t.handler !== 'function');
      checks.push({ name: 'كل أداة ليها دالة تنفيذ', ok: noHandler.length === 0, detail: noHandler.map((t) => t.name).join(', ') });

      const lines = checks.map((c) => `${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
      const failed = checks.filter((c) => !c.ok).length;
      return `${failed ? `${failed} فحص فشل` : 'كل الفحوصات نجحت'} (${tools.size} أداة في الكتالوج)\n${lines.join('\n')}`;
    }
  }
];
