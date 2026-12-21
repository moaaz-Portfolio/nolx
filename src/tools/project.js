'use strict';
// بناء المواقع: مشروع بمجلد، ملفات بتتكتب في نداء واحد، شجرة بتتقري، كود
// بيتشغل بمهلة، معاينة محلية، وzip بينزل لصاحبه.
//
// الحصر: صاحب الحساب بس. مفيش `audience: 'guest'` في أي أداة هنا، والقاعدة
// في security/audience إن الأداة اللي مش معلنة للعضو مقفولة عليه — والأدوات
// دي كلها خطر ١ و٢، والعضو مسموح له خطر ٠ بس، فالقفل مزدوج.
//
// مفيش مسار بييجي من الموديل: اسم المشروع بيتحول لـslug بالكود (sites/store)،
// وكل مسار ملف بيتحل بـresolveSafe جوه مجلد المشروع. والمجلد كله جوه
// output/sites، اللي هو أصلًا مجلد المخرجات.
//
// مفيش حاجة بتشتغل بصلاحيات صاحب الحساب: الكود بيتشغل بعملية منفصلة بالبيئة
// المنقّاة (security/sandbox.runProcess)، والمعاينة سيرفر ملفات على 127.0.0.1
// بس من غير أي كوكيز ولا حساب.
const fs = require('fs');
const path = require('path');
const { runProcess } = require('../security/sandbox');
const { truncate, summarize } = require('../utils/text');
const store = require('../sites/store');
const preview = require('../sites/preview');
const state = require('../sites/state');
const manager = require('../browser/manager');
const imageLib = require('../browser/image');
const { scopeOf } = require('../state/chat-state');

const RUNTIMES = ['node', 'python'];
const MAX_RUN_MS = 60000;
const DEFAULT_RUN_MS = 30000;

function refusal(err) {
  // رفض واضح بيوصل للموديل كنص، مش استثناء: الأداة ما اشتغلتش، والسبب مكتوب.
  const known = ['BAD_PROJECT', 'NO_PROJECT', 'BAD_PATH', 'ABSOLUTE_PATH', 'PATH_ESCAPE', 'BAD_FILES',
    'FILE_TOO_BIG', 'TOTAL_TOO_BIG', 'TOO_MANY_FILES', 'ZIP_TOO_BIG', 'EMPTY_PROJECT', 'BAD_RUNTIME'];
  if (err && known.includes(err.code)) return err.message;
  return null;
}

function bytesLabel(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  if (v < 1024) return `${v} بايت`;
  return `${Math.round(v / 102.4) / 10} كيلو`;
}

// صورة الصفحة للموديل: اللقطة بترجع له كصورة هو بيشوفها، مش وصف ليها.
// من غير كده الموديل بيحكم على شغله من النص اللي كتبه هو — وده اللي بيخلي
// التصميم يطلع ضعيف ومحدش شايفه.
async function shotForModel(session, buffer, ctx) {
  const vision = (ctx.config && ctx.config.vision) || {};
  if (vision.enabled === false) return null;
  try {
    if (session && session.context) {
      const shot = await imageLib.toModelDataUri(session.context, buffer, vision);
      if (shot) return { dataUri: shot.uri, mediaType: 'image/jpeg', width: shot.width, height: shot.height };
    }
  } catch (_) { /* بنكمل بالصورة الخام */ }
  if (buffer.length > 1.5 * 1024 * 1024) return null;
  return { dataUri: `data:image/png;base64,${buffer.toString('base64')}`, mediaType: 'image/png' };
}

module.exports = [
  {
    name: 'project_create',
    description: 'يفتح مشروع موقع جديد بمجلد خاص بيه. استخدمه قبل أي كتابة، وبعده project_write. الاسم بيتحول لمجلد بالكود، ومفيش مسار بيتاخد منه.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80, description: 'اسم المشروع (عربي أو إنجليزي)' }
      },
      required: ['name']
    },
    async handler(args, ctx) {
      const { slug, dir, existed } = store.createProject(ctx.config, args.name);
      if (!existed) state.note(ctx.db, { project: slug, chatId: ctx.chatId, step: 'created', detail: dir });
      return `${existed ? 'المشروع موجود بالفعل' : 'عملت مشروع جديد'}: ${slug}\nالمجلد: ${dir}\nاكتب ملفاته بـproject_write باسم المشروع "${slug}".`;
    }
  },
  {
    name: 'project_write',
    description: 'يكتب ملفات الموقع في نداء واحد (HTML/CSS/JS وصور نصية). استخدمه بدل write_file لملفات المشروع. المسار نسبي جوه المشروع، والحجم بيتقاس قبل الكتابة.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع اللي رجع من project_create' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: store.LIMITS.filesPerCall,
          description: 'كل ملف {path, content} — مسار نسبي',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار نسبي' },
              content: { type: 'string', maxLength: store.LIMITS.fileBytes, description: 'المحتوى' }
            },
            required: ['path', 'content']
          }
        }
      },
      required: ['project', 'files']
    },
    async handler(args, ctx) {
      try {
        const out = store.writeFiles(ctx.config, args.project, args.files);
        state.note(ctx.db, { project: args.project, chatId: ctx.chatId, step: 'write', detail: `${out.files.length} ملف، ${bytesLabel(out.total)}` });
        const lines = out.files.map((f) => `- ${f.path} (${bytesLabel(f.bytes)})`);
        return `كتبت ${out.files.length} ملف في المشروع ${path.basename(out.dir)} — ${bytesLabel(out.total)}:\n${lines.join('\n')}\n\nاقرا الشجرة بـproject_read_tree، وشوف الصفحة بـproject_serve.`;
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
    }
  },
  {
    name: 'project_read_tree',
    description: 'يعرض شجرة ملفات المشروع بمساراتها وأحجامها. استخدمه لما تكون مش متأكد من اسم ملف أو محتاج تشوف الشكل الحالي قبل التعديل.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' }
      },
      required: ['project']
    },
    async handler(args, ctx) {
      try {
        const out = store.tree(ctx.config, args.project);
        // حالة المشروع فوق الشجرة: آخر خطوة نجحت وآخر بناء وآخر لقطة — ده
        // اللي «كمّل الموقع» بيقراه بعد أي قطع.
        const row = state.get(ctx.db, args.project);
        const header = row ? `حالة المشروع: ${state.describe(row)}\n` : '';
        if (!out.entries.length) return `${header}المشروع ${args.project} فاضي — اكتب ملفاته بـproject_write.`;
        const lines = out.entries.map((e) => `${e.path}${e.bytes == null ? '' : ` — ${bytesLabel(e.bytes)}`}`);
        return `${header}شجرة المشروع ${args.project} (${out.entries.filter((e) => e.bytes != null).length} ملف):\n${lines.join('\n')}${out.truncated ? '\n…(في ملفات أكتر من كده)' : ''}`;
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
    }
  },
  {
    name: 'project_run',
    description: 'يشغّل سكربت من ملفات المشروع (node أو python) ويجيب مخرجاته، بمهلة. استخدمه للبناء أو الاختبار أو سكربت بيولّد ملفات — مش لتشغيل سيرفر دائم.',
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' },
        runtime: { type: 'string', enum: RUNTIMES, description: 'node أو python' },
        script: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار السكربت، زي build.js' },
        args: { type: 'array', maxItems: 20, description: 'وسائط نصية', items: { type: 'string', maxLength: 200 } },
        timeout_ms: { type: 'integer', minimum: 1000, maximum: MAX_RUN_MS, description: 'أقصى وقت بالمللي (افتراضي ٣٠٠٠٠)' }
      },
      required: ['project', 'runtime', 'script']
    },
    async handler(args, ctx) {
      const runtime = String(args.runtime || '').toLowerCase();
      if (!RUNTIMES.includes(runtime)) return `مرفوض: runtime لازم يكون واحد من: ${RUNTIMES.join(' / ')}`;
      let dir;
      let scriptPath;
      try {
        dir = store.requireProject(ctx.config, args.project);
        scriptPath = store.safeRelPath(dir, args.script);
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
      const bin = runtime === 'node'
        ? process.execPath
        : String((ctx.config.python && ctx.config.python.bin) || 'python3');
      const extra = Array.isArray(args.args) ? args.args.map((a) => String(a).slice(0, 200)) : [];
      const timeoutMs = Math.min(MAX_RUN_MS, Math.max(1000, Number(args.timeout_ms) || DEFAULT_RUN_MS));
      const res = await runProcess(bin, [scriptPath, ...extra], {
        cwd: dir,
        timeoutMs,
        maxOutput: Math.max(2000, Number(ctx.config.limits && ctx.config.limits.toolResultChars) || 8000)
      });
      const parts = [`${runtime} ${args.script} — exit ${res.code}${res.timedOut ? ` (اتقطع بعد ${timeoutMs} مللي)` : ''}`];
      if (res.stdout) parts.push(`stdout:\n${truncate(res.stdout, 4000)}`);
      if (res.stderr) parts.push(`stderr:\n${truncate(res.stderr, 4000)}`);
      if (!res.stdout && !res.stderr) parts.push('(مفيش مخرجات)');
      const ok = !res.timedOut && Number(res.code) === 0;
      state.note(ctx.db, {
        project: args.project, chatId: ctx.chatId,
        step: ok ? 'run' : 'run_failed',
        status: ok ? 'built' : 'build_failed',
        exitCode: res.timedOut ? -1 : Number(res.code),
        detail: `${args.script}${res.timedOut ? ' (اتقطع)' : ''}`
      });
      return { ok, text: parts.join('\n\n') };
    }
  },
  {
    name: 'project_serve',
    description: 'يفتح معاينة للمشروع في المتصفح على جهاز صاحبه (127.0.0.1) ويرجع الرابط، أو يقفلها. استخدمها بعد ما تكتب index.html.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' },
        action: { type: 'string', enum: ['start', 'stop'], description: 'start أو stop' }
      },
      required: ['project']
    },
    async handler(args, ctx) {
      const action = String(args.action || 'start').toLowerCase();
      let dir;
      try {
        dir = store.requireProject(ctx.config, args.project);
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
      if (action === 'stop') {
        return preview.stop(dir) ? `قفلت معاينة ${args.project}.` : `معاينة ${args.project} كانت مقفولة أصلًا.`;
      }
      const out = await preview.start(dir);
      const hasIndex = fs.existsSync(path.join(dir, 'index.html'));
      const note = hasIndex ? '' : '\n(مفيش index.html لسه — المعاينة هتقول كده لحد ما تكتبه.)';
      return `المعاينة شغالة على جهازك: ${out.url}\nالمجلد: ${dir}${out.reused ? '\n(كانت شغالة، نفس الرابط)' : ''}${note}`;
    }
  },
  {
    name: 'project_zip',
    description: 'يزمّط المشروع كله في ملف zip ويبعته لصاحبه ينزّله ويشغّله. استخدمه لما المشروع يبقى جاهز.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' }
      },
      required: ['project']
    },
    async handler(args, ctx) {
      try {
        const out = store.zipProject(ctx.config, args.project);
        state.note(ctx.db, { project: args.project, chatId: ctx.chatId, step: 'zip', status: 'packaged', detail: `${out.files} ملف، ${bytesLabel(out.bytes)}` });
        return {
          text: `زمّطت المشروع ${args.project}: ${out.files} ملف، ${bytesLabel(out.bytes)} — ${path.basename(out.path)}. بعته لصاحبك.`,
          documents: [out.path]
        };
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
    }
  },
  {
    name: 'project_screenshot',
    description: 'ياخد صورة للصفحة اللي بناها في المشروع ويرجّعها لك كصورة تشوفها بعينك. استخدمها بعد كل تعديل وقبل ما تقول إن الصفحة خلصت — وبالعرض التلاتة (٣٧٥ و٧٦٨ و١٤٤٠) عشان تشوف الموبايل مع الديسك.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' },
        path: { type: 'string', maxLength: 200, description: 'مسار الصفحة جوه المشروع (افتراضي index.html)' },
        width: { type: 'integer', minimum: 320, maximum: 1920, description: 'عرض الشاشة بالبكسل (٣٧٥ موبايل، ٧٦٨ تابلت، ١٤٤٠ ديسك)' },
        height: { type: 'integer', minimum: 400, maximum: 4000, description: 'ارتفاع الشاشة بالبكسل (افتراضي ٩٠٠)' },
        full_page: { type: 'boolean', description: 'الصفحة كلها في لقطة واحدة بدل الشاشة الأولى' },
        brief: { type: 'string', maxLength: 400, description: 'الصفحة المفروض تعمل إيه (اختياري) — الفحص البصري بيحكم على المطلوب' }
      },
      required: ['project']
    },
    async handler(args, ctx) {
      let dir;
      try {
        dir = store.requireProject(ctx.config, args.project);
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
      const { url } = await preview.start(dir);
      const target = url.replace(/\/$/, '') + '/' + String(args.path || 'index.html').replace(/^\/+/, '');
      const session = await manager.getSession(ctx.config, ctx.logger, scopeOf({ chatId: ctx.chatId, channel: ctx.channel }));
      const page = session.page;
      if (args.width || args.height) {
        await page.setViewportSize({ width: Number(args.width) || 1440, height: Number(args.height) || 900 });
      }
      await page.goto(target, { waitUntil: 'load', timeout: Number((ctx.config.browser && ctx.config.browser.timeoutMs) || 30000) });
      const buffer = await page.screenshot({ fullPage: args.full_page !== false });
      const file = path.join(ctx.config.storage.output, `project-${path.basename(dir)}-${Date.now()}.png`);
      fs.writeFileSync(file, buffer);
      const img = await shotForModel(session, buffer, ctx);
      state.note(ctx.db, { project: args.project, chatId: ctx.chatId, step: 'screenshot', screenshot: file });
      const out = {
        text: `صورة ${args.project}${args.width ? ` بعرض ${args.width}` : ''}: ${target}\nالصورة جاية لك تحت — بص عليها: المقاسات، المسافات، والمحتوى باين ولا لأ.`
      };
      out.photos = [file];
      if (img) out.images = [img];
      else out.text += '\n(الصورة اتحفظت بس مش هتوصل لك كصورة — قول لصاحبه يفتحها.)';
      // عين تانية بتبص على الصورة: الموديل الأساسي مش لازم يكون بيشوف.
      // لو الفحص مش متاح، بنقول إن الصفحة اتصورت وماتراجعتش — مش بنسكت
      // ونسيب حد يفهم إنها اتفحصت.
      let look = { ok: false, reason: 'الفحص البصري مش متاح.' };
      try {
        look = await require('../ai/vision').review({
          file,
          brief: args.brief || (ctx.task && ctx.task.objective) || '',
          config: ctx.config,
          logger: ctx.logger
        });
      } catch (err) {
        look = { ok: false, reason: 'الفحص البصري وقع: ' + (err.message || err) };
      }
      out.text += look.ok
        ? `\n\nفحص بصري (${look.model}):\n${look.text}`
        : `\n\nفحص بصري: مفيش — ${look.reason}`;
      return out;
    }
  },
  {
    name: 'project_read',
    description: 'يقرا ملف من المشروع من مكان محدد (offset) بطول محدد (limit)، فتقدر تقرا ملف طويل على دفعات بدل ما تقف عند أول ٤٠٠٠ حرف من نتيجة الأداة.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' },
        path: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار الملف جوه المشروع' },
        offset: { type: 'integer', minimum: 0, maximum: 2000000, description: 'من أنهي حرف يبدأ (افتراضي ٠)' },
        limit: { type: 'integer', minimum: 200, maximum: 8000, description: 'كام حرف يرجّع (افتراضي ٤٠٠٠)' }
      },
      required: ['project', 'path']
    },
    async handler(args, ctx) {
      let dir;
      let file;
      try {
        dir = store.requireProject(ctx.config, args.project);
        file = store.safeRelPath(dir, args.path);
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return `مفيش ملف بالمسار ده: ${args.path}`;
      const size = fs.statSync(file).size;
      if (size > 1024 * 1024) return `الملف ${args.path} حجمه ${size} بايت — أكبر من اللي أقراه كله. استخدم project_run لو محتاج تحلله، أو افتحه بـread_file.`;
      const text = fs.readFileSync(file, 'utf8');
      const offset = Math.max(0, Math.min(Number(args.offset) || 0, text.length));
      const cap = Math.max(200, Math.min(Number(ctx.config.limits && ctx.config.limits.toolResultChars) || 4000, Number(args.limit) || 4000));
      const slice = text.slice(offset, offset + cap);
      const end = offset + slice.length;
      const more = end < text.length ? `\n\n[… الباقي ${text.length - end} حرف — كمّل بـoffset=${end}]` : '';
      return `ملف ${args.path} — ${text.length} حرف، من ${offset} لـ${end}:\n${slice}${more}`;
    }
  },
  {
    name: 'project_check',
    description: 'يشغّل فحوصات القبول (site-check) على الصفحة اللي بناها ويرجّع اللي فشل بأرقامه. استخدمه بعد project_screenshot وقبل ما تقول إن الصفحة خلصت — اللي الفحص بيقيسه هو الحكم، مش إحساسك.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', minLength: 1, maxLength: 40, description: 'اسم المشروع' },
        profile: { type: 'string', enum: ['onepager', 'multipage', 'dashboard'], description: 'نوع البناء: صفحة هبوط، موقع متعدد، لوحة' },
        pages: { type: 'array', maxItems: 20, description: 'صفحات الموقع المتعدد (أسماء ملفات)', items: { type: 'string', maxLength: 120 } }
      },
      required: ['project']
    },
    async handler(args, ctx) {
      let dir;
      try {
        dir = store.requireProject(ctx.config, args.project);
      } catch (err) {
        const text = refusal(err);
        if (text) return `مرفوض: ${text}`;
        throw err;
      }
      const { url } = await preview.start(dir);
      const checker = String((ctx.config.sites && ctx.config.sites.checker) || path.join(__dirname, '..', '..', 'scripts', 'site-check.js'));
      if (!fs.existsSync(checker)) return `فحص القبول مش موجود على الجهاز (${checker}) — قول لصاحبه.`;
      const profile = ['onepager', 'multipage', 'dashboard'].includes(args.profile) ? args.profile : 'onepager';
      const pages = Array.isArray(args.pages) ? args.pages.map((p) => String(p).slice(0, 120)) : [];
      const cmd = [checker, '--profile', profile, '--target', url];
      if (pages.length) cmd.push('--pages', pages.join(','));
      const timeoutMs = Math.min(300000, Math.max(30000, Number(ctx.config.sites && ctx.config.sites.checkTimeoutMs) || 180000));
      const res = await runProcess(process.execPath, cmd, { cwd: dir, timeoutMs, maxOutput: 12000 });
      const out = `${res.stdout || ''}${res.stderr ? '\n' + res.stderr : ''}`.trim();
      const lines = out.split('\n');
      const fails = lines.filter((l) => l.startsWith('FAIL'));
      const skips = lines.filter((l) => l.startsWith('SKIP'));
      const passes = lines.filter((l) => l.startsWith('PASS'));
      // المتصفح مش موجود: الفحص ماقاسش حاجة — مش نجاح.
      if (res.timedOut || Number(res.code) === 2) {
        state.note(ctx.db, { project: args.project, chatId: ctx.chatId, step: 'check', status: res.timedOut ? 'check_timeout' : 'check_no_browser' });
        return `الفحص ماقاسش حاجة (${res.timedOut ? 'تعدى الوقت' : 'مفيش متصفح'}). مينفعش أقول إن الصفحة سليمة من غيره:\n${summarize(out, 600)}`;
      }
      state.note(ctx.db, {
        project: args.project, chatId: ctx.chatId, step: 'check',
        status: fails.length ? 'check_failed' : 'checked',
        detail: `${passes.length} نجح، ${fails.length} فشل، ${skips.length} اتخطى`
      });
      if (!fails.length) {
        return `فحص القبول: ${passes.length} نجح، 0 فشل، ${skips.length} اتخطى — الصفحة عدّت الفحص.`;
      }
      return `فحص القبول: ${passes.length} نجح، ${fails.length} فشل، ${skips.length} اتخطى. اللي فشل:\n${fails.slice(0, 20).join('\n')}\n\nصلّح دول وارجع شغّل الفحص تاني قبل ما تقول خلصت.`;
    }
  }
];
