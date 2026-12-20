'use strict';
// مجموعة الاختبار: تشغيل الاختبارات، اختبار واحد، فحص صياغة، فرق بين نسختين،
// وهل تغيير مقترح بيكسر حاجة — كله قبل ما يتلمس الريبو.
const fs = require('fs');
const path = require('path');
const os = require('os');
const exec = require('../lib/exec');
const paths = require('../lib/paths');
const diffLib = require('../lib/diff');
const protectedPaths = require('../../../security/protected');

const RESULT_RE = /^(PASS|FAIL|SKIP)\s+(.+?)(?:\s+\((\d+)ms\)| — (.*))?$/;

function parseResults(stdout) {
  const rows = [];
  for (const line of String(stdout || '').split('\n')) {
    const m = RESULT_RE.exec(line.trim());
    if (!m) continue;
    rows.push({ status: m[1], name: m[2].trim(), ms: m[3] ? Number(m[3]) : null, note: m[4] || null });
  }
  const summaryLine = /=== النتيجة: (\d+) نجح، (\d+) فشل، (\d+) اتخطى ===/.exec(String(stdout || ''));
  return {
    rows,
    summary: summaryLine
      ? { pass: Number(summaryLine[1]), fail: Number(summaryLine[2]), skip: Number(summaryLine[3]) }
      : { pass: rows.filter((r) => r.status === 'PASS').length, fail: rows.filter((r) => r.status === 'FAIL').length, skip: rows.filter((r) => r.status === 'SKIP').length }
  };
}

function report(res, parsed) {
  const failed = parsed.rows.filter((r) => r.status === 'FAIL');
  const lines = [
    `${parsed.summary.pass} نجح، ${parsed.summary.fail} فشل، ${parsed.summary.skip} اتخطى (${res.ms}ms، exit ${res.code}${res.timedOut ? '، اتقطع بالمهلة' : ''})`
  ];
  if (failed.length) lines.push('', 'الفاشل:', ...failed.map((r) => `  ❌ ${r.name} — ${r.note || ''}`));
  if (!parsed.rows.length) lines.push('', 'مفيش سطور نتائج في المخرَج:', res.stdout.slice(0, 800) || res.stderr.slice(0, 800));
  return lines.join('\n');
}

module.exports = [
  {
    name: 'dev_run_tests',
    group: 'verify',
    risk: 1,
    writesRepo: false,
    description: 'تشغيل مجموعة اختبارات البوت (tests/run.js). بيرجع النتيجة الإجمالية وأسماء اللي فشل. ممكن تحصره بـfilter على اسم الاختبار.',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', maxLength: 120, description: 'تشغيل الاختبارات اللي اسمها فيه النص ده بس' },
        timeout_sec: { type: 'integer', minimum: 30, maximum: 600 }
      },
      required: []
    },
    async handler(args) {
      const res = await exec.run('node', ['tests/run.js'], {
        timeoutMs: (Number(args.timeout_sec) || 300) * 1000,
        maxOutput: 60000,
        env: args.filter ? { TEST_FILTER: String(args.filter) } : {}
      });
      return report(res, parseResults(res.stdout));
    }
  },
  {
    name: 'dev_run_test',
    group: 'verify',
    risk: 1,
    description: 'تشغيل اختبار واحد بالاسم (أو جزء من الاسم) بدل المجموعة كلها. أسرع بكتير لما تعدّل حاجة صغيرة.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 3, maxLength: 120, description: 'جزء من اسم الاختبار' },
        timeout_sec: { type: 'integer', minimum: 20, maximum: 300 }
      },
      required: ['name']
    },
    async handler(args) {
      const res = await exec.run('node', ['tests/run.js'], {
        timeoutMs: (Number(args.timeout_sec) || 180) * 1000,
        maxOutput: 30000,
        env: { TEST_FILTER: String(args.name) }
      });
      const parsed = parseResults(res.stdout);
      if (!parsed.rows.length) return `مفيش اختبار اسمه فيه "${args.name}".\n${res.stdout.slice(-600)}${res.stderr.slice(-400)}`;
      const head = parsed.rows.map((r) => `${r.status} ${r.name}${r.note ? ` — ${r.note}` : ''}`).join('\n');
      return `${head}\n\n${report(res, parsed)}`;
    }
  },
  {
    name: 'dev_lint',
    group: 'verify',
    risk: 0,
    description: 'فحص صياغة ملف: node --check للجافاسكريبت، JSON.parse للـJSON، وتحقّق بسيط لليمل. بيرجع الخطأ ورقم السطر لو فيه.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', minLength: 1, maxLength: 200 } },
      required: ['path']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      if (!fs.existsSync(file.abs)) return `مفيش ملف: ${file.rel}`;
      const ext = path.extname(file.rel).toLowerCase();
      if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
        const res = await exec.run('node', ['--check', file.rel], { timeoutMs: 30000 });
        if (res.code === 0) return `✅ ${file.rel} صياغته سليمة (node --check).`;
        return `❌ ${file.rel} فيه خطأ صياغة:\n${(res.stderr || res.stdout).slice(0, 1200)}`;
      }
      if (ext === '.json') {
        try {
          JSON.parse(fs.readFileSync(file.abs, 'utf8'));
          return `✅ ${file.rel} JSON صالح.`;
        } catch (err) {
          return `❌ ${file.rel} JSON غلط: ${err.message}`;
        }
      }
      if (ext === '.yml' || ext === '.yaml') {
        const text = fs.readFileSync(file.abs, 'utf8');
        const tabs = text.split('\n').findIndex((l) => /^\t/.test(l));
        if (tabs >= 0) return `❌ ${file.rel}: سطر ${tabs + 1} فيه tab — YAML مبيسمحش بـtabs.`;
        return `✅ ${file.rel}: مفيش tabs (فحص YAML الكامل محتاج مكتبة مش موجودة — ده فحص شكلي بس).`;
      }
      return `${file.rel}: نوع الملف ${ext || '(بدون)'} مش من الأنواع اللي بفحصها (js/json/yml).`;
    }
  },
  {
    name: 'dev_diff',
    group: 'verify',
    risk: 0,
    readState: true,
    description: 'فرق بين نسختين: بين ملف في الشغل ونسخته في git HEAD، أو بين ملفين، أو بين الملف ومحتوى مقترح. ده اللي بيتعرض في طلب الموافقة.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200, description: 'الملف الأول' },
        against: { type: 'string', maxLength: 200, description: 'ملف تاني للمقارنة (فاضي = نسخة HEAD)' },
        content: { type: 'string', maxLength: 300000, description: 'محتوى مقترح للمقارنة بدل ملف' },
        max_lines: { type: 'integer', minimum: 20, maximum: 800 }
      },
      required: ['path']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      const current = fs.existsSync(file.abs) ? fs.readFileSync(file.abs, 'utf8') : '';
      let before = '';
      let label = file.rel;
      if (typeof args.content === 'string') {
        before = current;
        label = `${file.rel} (المقترح)`;
        const d = diffLib.unified(before, args.content, { label, maxLines: args.max_lines || 200 });
        const st = diffLib.stats(before, args.content);
        return d ? `${st.added} سطر مضاف، ${st.removed} متشال\n\n${d}` : 'مفيش فرق: المحتوى المقترح زي الملف الحالي بالحرف.';
      }
      if (args.against) {
        const other = paths.resolve(args.against);
        if (!fs.existsSync(other.abs)) return `مفيش ملف: ${other.rel}`;
        const otherText = fs.readFileSync(other.abs, 'utf8');
        const d = diffLib.unified(otherText, current, { label: `${other.rel} → ${file.rel}`, maxLines: args.max_lines || 200 });
        const st = diffLib.stats(otherText, current);
        return d ? `${st.added} مضاف، ${st.removed} متشال\n\n${d}` : 'الملفين زي بعض بالحرف.';
      }
      const head = await require('../lib/git').showHead(file.rel);
      if (head === null) return `مفيش نسخة من ${file.rel} في git HEAD (ملف جديد أو الريبو مش git).`;
      const d = diffLib.unified(head, current, { label: file.rel, maxLines: args.max_lines || 200 });
      const st = diffLib.stats(head, current);
      return d ? `${st.added} مضاف، ${st.removed} متشال (HEAD → الشغل)\n\n${d}` : 'الملف زي نسخته في HEAD بالحرف.';
    }
  },
  {
    name: 'dev_would_break',
    group: 'verify',
    risk: 1,
    description: 'هل التغيير المقترح بيكسر حاجة؟ بياخد نسخة من المشروع في مجلد مؤقت جوه output، بيحط المحتوى المقترح فيها، وبيشغّل الاختبارات هناك. الريبو نفسه مش بيتلمس.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        content: { type: 'string', minLength: 1, maxLength: 300000 },
        filter: { type: 'string', maxLength: 120, description: 'تشغيل اختبارات اسمها فيه النص ده بس' },
        timeout_sec: { type: 'integer', minimum: 30, maximum: 600 }
      },
      required: ['path', 'content']
    },
    async handler(args) {
      const target = paths.resolve(args.path);
      const base = path.join(paths.ROOT, 'output', 'dev-verify');
      fs.mkdirSync(base, { recursive: true });
      const dir = fs.mkdtempSync(path.join(base, 'run-'));
      const skip = new Set(['node_modules', '.git', 'output', 'logs', 'profiles', 'wa-auth', 'data']);
      const copyDir = (from, to) => {
        fs.mkdirSync(to, { recursive: true });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
          if (skip.has(entry.name)) continue;
          const src = path.join(from, entry.name);
          const dst = path.join(to, entry.name);
          if (entry.isDirectory()) copyDir(src, dst);
          else fs.copyFileSync(src, dst);
        }
      };
      copyDir(paths.ROOT, dir);
      // node_modules بالحزمة الأصلية: من غير نسخ (ثقيل) ومن غير تنزيل
      const modules = path.join(paths.ROOT, 'node_modules');
      if (fs.existsSync(modules)) {
        try { fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction'); } catch (_) { /* لو مش ممكن، الاختبار هيقول */ }
      }
      const dest = path.join(dir, target.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, args.content, 'utf8');
      try {
        const res = await exec.run('node', ['tests/run.js'], {
          cwd: path.relative(paths.ROOT, dir),
          timeoutMs: (Number(args.timeout_sec) || 300) * 1000,
          maxOutput: 60000,
          env: args.filter ? { TEST_FILTER: String(args.filter) } : {}
        });
        const parsed = parseResults(res.stdout);
        const verdict = parsed.summary.fail === 0 && res.code === 0 ? '✅ مفيش كسر' : '❌ فيه فشل';
        return `${verdict} — ${target.rel} بالمحتوى المقترح\n${report(res, parsed)}\n(النسخة المؤقتة: ${path.relative(paths.ROOT, dir)})`;
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* نسيبها */ }
      }
    }
  },
  {
    name: 'dev_module_smoke',
    group: 'verify',
    risk: 0,
    description: 'تحميل كل ملفات src/ ويتأكد إنها بتتحمل من غير أخطاء (import دائري، ملف ناقص، صياغة). بيشتغل في عملية منفصلة، عشان ملف زي عامل الشغل بيقفل العملية لما بيتحمّل.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      // ملفات بتشتغل بمجرد تحميلها (عامل الشغل) — بتتخطى وبتتقال، مش بتتحمّل.
      const ENTRYPOINTS = new Set(['src/jobs/worker.js']);
      const files = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) { walk(full); continue; }
          if (!entry.name.endsWith('.js')) continue;
          files.push(path.relative(paths.ROOT, full).split(path.sep).join('/'));
        }
      };
      walk(path.join(paths.ROOT, 'src'));
      const checkable = files.filter((f) => !ENTRYPOINTS.has(f)).sort();
      const dir = path.join(paths.ROOT, 'output', 'dev-smoke');
      fs.mkdirSync(dir, { recursive: true });
      const script = path.join(dir, `runner-${Date.now()}.js`);
      fs.writeFileSync(script, [
        "'use strict';",
        `const list = ${JSON.stringify(checkable)};`,
        "const path = require('path');",
        "for (const rel of list) {",
        "  try { require(path.join(process.cwd(), rel)); console.log('OK ' + rel); }",
        "  catch (err) { console.log('FAIL ' + rel + ' :: ' + String(err && err.message || err).replace(/\\s+/g, ' ').slice(0, 300)); }",
        "}"
      ].join('\n'), 'utf8');
      try {
        const res = await exec.run('node', [path.relative(paths.ROOT, script)], { timeoutMs: 90000, maxOutput: 40000 });
        const lines = res.stdout.split('\n').filter((l) => /^(OK|FAIL) /.test(l));
        const ok = lines.filter((l) => l.startsWith('OK ')).map((l) => l.slice(3));
        const bad = lines.filter((l) => l.startsWith('FAIL ')).map((l) => l.slice(5));
        const unseen = checkable.filter((f) => !ok.includes(f) && !bad.some((b) => b.startsWith(f + ' ')));
        const parts = [`${ok.length} ملف اتقرا، ${bad.length} فشل، ${unseen.length} مقفل العملية${ENTRYPOINTS.size ? `، ${ENTRYPOINTS.size} نقطة دخول اتخطت` : ''}`];
        if (bad.length) parts.push(...bad.map((b) => `  ❌ ${b}`));
        if (unseen.length) parts.push(...unseen.map((u) => `  ⚠️ ${u}: قفل العملية أو ماطبعش نتيجة`));
        if (!bad.length && !unseen.length) parts.unshift('✅ كل الملفات بتتحمل من غير مشاكل');
        return parts.join('\n');
      } finally {
        try { fs.unlinkSync(script); } catch (_) { /* خلاص */ }
      }
    }
  }
];
