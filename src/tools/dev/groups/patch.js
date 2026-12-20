'use strict';
// مجموعة تحسين النفس: مسودة باتش، تطبيق، فرع، كوميت، رجوع، ودروس محفوظة.
//
// كل أداة هنا بتغيّر حاجة (كود، أو حالة البوت) خطرها 3، وبتعدي على بوابة
// الموافقة، وطلب الموافقة بيوري التغيير بالحرف. والكتابة في الريبو بتمر على
// بوابة الملفات المحمية، فالبوابة ومصنّف الخطر وسجل التدقيق وقايمة النطاقات
// مش ممكن تتلمس من أي أداة.
const fs = require('fs');
const path = require('path');
const paths = require('../lib/paths');
const git = require('../lib/git');
const diffLib = require('../lib/diff');
const lessons = require('../lib/lessons');
const protectedPaths = require('../../../security/protected');

function draftsDir() {
  const dir = path.join(paths.ROOT, 'output', 'dev-patches');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function backupsDir() {
  const dir = path.join(paths.ROOT, 'output', 'dev-backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function readCurrent(abs) {
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
}

module.exports = [
  {
    name: 'dev_draft_patch',
    group: 'patch',
    risk: 1,
    writesRepo: false,
    description: 'تجهيز باتش: بياخد المحتوى الجديد لملف، بيحسب الفرق، وبيحفظ مسودة في output/dev-patches. الريبو مش بيتغيّر خالص — دي خطوة المراجعة قبل dev_apply_patch.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        content: { type: 'string', minLength: 1, maxLength: 300000 },
        note: { type: 'string', maxLength: 500, description: 'ليه التغيير ده' }
      },
      required: ['path', 'content']
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      const before = readCurrent(file.abs);
      const stats = diffLib.stats(before, args.content);
      if (stats.identical) return `مفيش تغيير: ${file.rel} بالمحتوى ده هو هو. مفيش مسودة.`;
      const diff = diffLib.unified(before, args.content, { label: file.rel, maxLines: 400 });
      const id = `${stamp()}-${file.rel.replace(/[^a-z0-9]+/gi, '-').slice(-40)}`;
      const target = path.join(draftsDir(), `${id}.json`);
      fs.writeFileSync(target, JSON.stringify({ path: file.rel, note: args.note || null, createdAt: new Date().toISOString(), content: args.content }, null, 2), 'utf8');
      return `مسودة جاهزة: ${path.relative(paths.ROOT, target)}\n${stats.added} سطر مضاف، ${stats.removed} متشال\n\n${diff}`;
    }
  },
  {
    name: 'dev_apply_patch',
    group: 'patch',
    risk: 3,
    mutates: true,
    writesRepo: true,
    description: 'تطبيق باتش على كود البوت نفسه. خطر 3: لازم موافقة صاحبك، والطلب بيوري الفرق بالحرف. بياخد نسخة احتياطية قبل الكتابة، وملفات البوابة/الخطر/التدقيق/النطاقات بتترفض.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        content: { type: 'string', minLength: 1, maxLength: 300000 },
        note: { type: 'string', maxLength: 500 }
      },
      required: ['path', 'content']
    },
    async approvalPreview(args) {
      const file = paths.resolve(args.path);
      const before = readCurrent(file.abs);
      const diff = diffLib.unified(before, args.content || '', { label: file.rel, maxLines: 120 });
      return `الملف: ${file.rel}\n${args.note ? `السبب: ${args.note}\n` : ''}\n${diff || '(مفيش فرق)'}`;
    },
    async handler(args) {
      const file = paths.resolve(args.path);
      // بوابة الملفات المحمية: بترمي قبل أي كتابة
      protectedPaths.assertWritable(file.abs);
      const before = readCurrent(file.abs);
      const stats = diffLib.stats(before, args.content);
      if (stats.identical) return `مفيش تغيير في ${file.rel} — مش هكتب حاجة.`;
      const backup = path.join(backupsDir(), `${stamp()}-${file.rel.replace(/[^a-z0-9]+/gi, '-')}.bak`);
      if (fs.existsSync(file.abs)) fs.writeFileSync(backup, before, 'utf8');
      fs.mkdirSync(path.dirname(file.abs), { recursive: true });
      fs.writeFileSync(file.abs, args.content, 'utf8');
      const check = await require('../lib/exec').run('node', ['--check', file.rel], { timeoutMs: 30000 });
      const syntax = path.extname(file.rel) === '.js'
        ? (check.code === 0 ? 'الصياغة سليمة.' : `⚠️ الصياغة غلط: ${(check.stderr || check.stdout).slice(0, 300)}`)
        : '';
      return `اتكتب ${file.rel}: ${stats.added} سطر مضاف، ${stats.removed} متشال. ${syntax}\nنسخة احتياطية: ${path.relative(paths.ROOT, backup)}\nبعد كده: dev_run_tests، ولو فشل dev_revert.`;
    }
  },
  {
    name: 'dev_branch',
    group: 'patch',
    risk: 3,
    mutates: true,
    description: 'إنشاء فرع شغل (أو التبديل لفرع موجود) قبل أي تعديل. خطر 3 وموافقة، عشان تبديل الفرع بيغيّر الشغل اللي على الجهاز.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 3, maxLength: 80, description: 'مثل self-tools' } },
      required: ['name']
    },
    async approvalPreview(args) {
      const current = await git.currentBranch();
      return `فرع جديد: ${git.branchName(args.name)} (الحالي: ${current})`;
    },
    async handler(args) {
      const res = await git.createBranch(args.name);
      return `${res.created ? 'اتعمل' : 'كان موجود، اتحوّل ليه'} فرع ${res.branch}.\n${res.output}`;
    }
  },
  {
    name: 'dev_commit',
    group: 'patch',
    risk: 3,
    mutates: true,
    writesRepo: true,
    description: 'كوميت للتغييرات على فرع الشغل. خطر 3 وموافقة، والطلب بيوري الملفات المتغيّرة ورسالة الكوميت بالحرف.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 5, maxLength: 500 },
        paths: { type: 'array', maxItems: 40, items: { type: 'string', maxLength: 200 }, description: 'الملفات اللي تتضاف (فاضي = كل المتغيّر)' },
        dry_run: { type: 'boolean', description: 'اعرض اللي هيتكوميت من غير ما تعمل كوميت' }
      },
      required: ['message']
    },
    async approvalPreview(args) {
      const status = await git.status();
      const list = Array.isArray(args.paths) && args.paths.length ? args.paths.join(', ') : '(كل المتغيّر)';
      return `الكوميت على: ${await git.currentBranch()}\nالملفات: ${list}\n\n${status.slice(0, 900)}\n\nالرسالة:\n${args.message}`;
    },
    async handler(args, ctx) {
      let toStage = Array.isArray(args.paths) ? args.paths.filter(Boolean) : [];
      if (!toStage.length) {
        const res = await git.git(['status', '--porcelain'], { allowFail: true });
        toStage = res.stdout.split('\n')
          .map((l) => l.slice(3).trim())
          .filter(Boolean)
          .filter((p) => !p.startsWith('output/') && !p.startsWith('data/') && !p.startsWith('logs/'));
      }
      if (!toStage.length) return 'مفيش تغييرات تتكوميت.';
      if (args.dry_run) {
        return `هيتكوميت على ${await git.currentBranch()} (تجربة من غير كوميت):\n${toStage.join('\n')}\n\nالرسالة: ${args.message}`;
      }
      const staged = await git.stage(toStage);
      const res = await git.commit(args.message);
      if (ctx && ctx.tasks && ctx.task) {
        try { ctx.tasks.appendStep(ctx.task.id, { kind: 'internal', summary: `كوميت ${res.commit}`, payload: { message: args.message, files: staged.staged } }); } catch (_) { /* اختياري */ }
      }
      return `كوميت ${res.commit} على ${await git.currentBranch()}.\nالملفات: ${staged.staged.join(', ')}\n${res.output.slice(0, 600)}`;
    }
  },
  {
    name: 'dev_revert',
    group: 'patch',
    risk: 3,
    mutates: true,
    writesRepo: true,
    description: 'رجوع ملف لحالته في git HEAD (أو حذف مسودة). خطر 3 وموافقة، والطلب بيوري الفرق اللي هيتشال.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        draft: { type: 'string', maxLength: 200, description: 'مسار مسودة في output/dev-patches تحذفها بدل الرجوع لـHEAD' }
      },
      required: ['path']
    },
    async approvalPreview(args) {
      if (args.draft) return `حذف المسودة: ${args.draft}`;
      const file = paths.resolve(args.path);
      const head = await git.showHead(file.rel);
      const current = readCurrent(file.abs);
      const d = diffLib.unified(head || '', current, { label: file.rel, maxLines: 80 });
      return `رجوع ${file.rel} لنسخة HEAD — الفرق اللي هيتشال:\n\n${d || '(مفيش فرق)'}`;
    },
    async handler(args) {
      if (args.draft) {
        const draft = paths.resolve(args.draft);
        if (!draft.rel.startsWith('output/dev-patches/')) throw Object.assign(new Error('المسودات بس اللي بتتحذف من هنا'), { code: 'BAD_PATH' });
        if (!fs.existsSync(draft.abs)) return `مفيش مسودة: ${draft.rel}`;
        fs.unlinkSync(draft.abs);
        return `اتحذفت المسودة ${draft.rel}.`;
      }
      const res = await git.restoreFile(args.path);
      return res.ok ? `${res.file} رجع لنسخة HEAD.` : `الرجوع فشل: ${res.output}`;
    }
  },
  {
    name: 'dev_lessons_add',
    group: 'patch',
    risk: 3,
    mutates: true,
    description: 'تسجيل درس محفوظ (إيه اللي فشل وإيه اللي نفع) في مخزن الدروس اللي البوت بيقراه قبل شغل جديد. خطر 3 لأن ده تغيير في حالته المحفوظة.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', minLength: 2, maxLength: 120 },
        lesson: { type: 'string', minLength: 10, maxLength: 2000 },
        evidence: { type: 'string', maxLength: 2000, description: 'دليل: اسم اختبار، مسار ملف، أو رسالة خطأ' },
        tags: { type: 'string', maxLength: 300 }
      },
      required: ['topic', 'lesson']
    },
    async approvalPreview(args) {
      return `درس جديد — ${args.topic}\n${args.lesson}${args.evidence ? `\n(الدليل: ${args.evidence})` : ''}`;
    },
    async handler(args, ctx) {
      if (!ctx.db) throw Object.assign(new Error('مفيش قاعدة بيانات'), { code: 'NO_DB' });
      const row = lessons.add(ctx.db, { topic: args.topic, lesson: args.lesson, evidence: args.evidence || null, tags: args.tags || null, taskId: ctx.task ? ctx.task.id : null });
      return `اتسجل الدرس #${row.id}: ${row.topic}`;
    }
  },
  {
    name: 'dev_lessons_list',
    group: 'patch',
    risk: 0,
    readState: true,
    description: 'الدروس المحفوظة (الأحدث الأول). البوت بيقراها قبل أي شغل على نفسه، عشان ميعيدش نفس الغلط.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        topic: { type: 'string', maxLength: 120 }
      },
      required: []
    },
    async handler(args, ctx) {
      if (!ctx.db) return 'مفيش قاعدة بيانات.';
      const rows = lessons.list(ctx.db, { limit: args.limit || 20, topic: args.topic || null });
      if (!rows.length) return 'مفيش دروس محفوظة لسه.';
      return rows.map((r) => `#${r.id} [${r.topic}] ${r.createdAt}\n  ${r.lesson}${r.evidence ? `\n  دليل: ${r.evidence}` : ''}`).join('\n');
    }
  },
  {
    name: 'dev_lessons_search',
    group: 'patch',
    risk: 0,
    readState: true,
    description: 'بحث في الدروس المحفوظة. ده أول حاجة تعملها قبل ما تبدأ إصلاح شبه حاجة عملتها قبل كده.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 50 }
      },
      required: ['query']
    },
    async handler(args, ctx) {
      if (!ctx.db) return 'مفيش قاعدة بيانات.';
      const rows = lessons.search(ctx.db, args.query, { limit: args.limit || 20 });
      if (!rows.length) return `مفيش درس فيه "${args.query}".`;
      return rows.map((r) => `#${r.id} [${r.topic}] ${r.lesson}`).join('\n');
    }
  },
  {
    name: 'dev_git_status',
    group: 'patch',
    risk: 0,
    readState: true,
    description: 'حالة جيت: الفرع الحالي، الملفات المتغيّرة، وآخر الكوميتات. أول خطوة قبل أي تعديل على الكود.',
    parameters: { type: 'object', properties: {}, required: [] },
    async handler() {
      const [branch, status, log] = await Promise.all([git.currentBranch(), git.status(), git.log(8)]);
      return [
        `الفرع: ${branch}`,
        '',
        status || '(نضيف — مفيش تغييرات)',
        '',
        'آخر الكوميتات:',
        log.map((c) => `  ${c.hash} ${c.date} ${c.subject}`).join('\n') || '  (مفيش)'
      ].join('\n');
    }
  },
  {
    name: 'dev_git_diff',
    group: 'patch',
    risk: 0,
    readState: true,
    description: 'فرق جيت للتغييرات اللي على الجهاز (كلها أو ملف واحد).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 200 },
        stat_only: { type: 'boolean' }
      },
      required: []
    },
    async handler(args) {
      if (args.stat_only) {
        const stat = await git.diffStat();
        return stat || '(مفيش تغييرات)';
      }
      if (args.path) {
        const file = paths.resolve(args.path);
        const d = await git.diffFile(file.rel);
        return d || `مفيش تغييرات في ${file.rel}.`;
      }
      const res = await git.git(['diff'], { allowFail: true, maxOutput: 40000 });
      return res.stdout.trim() || '(مفيش تغييرات)';
    }
  },
  {
    name: 'dev_pr_body',
    group: 'patch',
    risk: 1,
    writesRepo: false,
    description: 'تجهيز نص طلب الدمج (PR) من كوميتات الفرع + نتيجة آخر اختبار، وحفظه في ملف في output. مش بيعمل push ولا بيفتح PR بنفسه.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 3, maxLength: 200 },
        base: { type: 'string', maxLength: 80, description: 'الفرع الأساسي (الافتراضي main)' },
        summary: { type: 'string', maxLength: 4000, description: 'ملخص التغيير' },
        test_result: { type: 'string', maxLength: 2000, description: 'نتيجة الاختبارات زي ما رجعت' }
      },
      required: ['title']
    },
    async handler(args) {
      const base = String(args.base || 'main');
      const branch = await git.currentBranch();
      const log = await git.log(40);
      const res = await git.git(['log', `${base}..HEAD`, '--pretty=format:%h%x1f%s'], { allowFail: true });
      const commits = (res.stdout || '').split('\n').filter(Boolean);
      const body = [
        `# ${args.title}`,
        '',
        args.summary ? `${args.summary}\n` : '',
        `الفرع: \`${branch}\` ← \`${base}\``,
        '',
        '## الكوميتات',
        commits.length ? commits.map((c) => `- ${c.replace('\u001f', ' ')}`).join('\n') : `- (مفيش كوميتات فوق ${base} — ${log.length} كوميت في الفرع)`,
        '',
        '## الاختبارات',
        args.test_result || '(لسه ما اتشغلتش)',
        '',
        '## قواعد السلامة',
        '- كل أداة بتغيّر كود أو إعداد أو حالة خطرها 3 وبتعدي على بوابة الموافقة، والمعاينة بتوري الفرق بالحرف.',
        '- البوابة ومصنّف الخطر وسجل التدقيق وقايمة النطاقات المسموحة مش ممكن تتعدّل من أي أداة (بوابة مسارات محمية + بصمة).'
      ].join('\n');
      const dir = path.join(paths.ROOT, 'output', 'dev-pr');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `pr-${stamp()}.md`);
      fs.writeFileSync(file, body, 'utf8');
      return `نص الـPR اتحفظ: ${path.relative(paths.ROOT, file)}\n\n${body}`;
    }
  }
];
