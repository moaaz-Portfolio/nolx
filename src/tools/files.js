'use strict';
// ملفات: كتابة وقراءة وعرض. كلها محصورة في مجلد output/ ومجلد الـsandbox،
// ومفيش وصول لأي حاجة براه.
const fs = require('fs');
const path = require('path');
const { resolveSafe, ensureDir } = require('../security/sandbox');
const { truncate } = require('../utils/text');

const MAX_WRITE = 300000;

module.exports = [
  {
    name: 'write_file',
    description: 'كتابة ملف نصي (md, txt, csv, json, html) في مجلد المخرجات، وإرساله لصاحبك لو عايز. للتقارير والجداول البسيطة، ولصفحة HTML. المسارات المتداخلة زي assets/css/site.css بتتحفظ زي ما هي؛ لمشروع موقع كامل فيه أدوات project_*.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        filename: { type: 'string', minLength: 1, maxLength: 120, description: 'اسم الملف مع الامتداد، مثل report.md' },
        content: { type: 'string', minLength: 1, maxLength: MAX_WRITE, description: 'محتوى الملف' },
        send_to_telegram: { type: 'boolean', description: 'يبعت الملف لصاحبك على تليجرام' }
      },
      required: ['filename', 'content']
    },
    async handler(args, ctx) {
      // مسار فيه مجلد: الأداة دي بتسطّح الفواصل، فصفحة بتشاور على
      // assets/css/site.css بتلاقي assets_css_site.css على القرص وملف الـCSS
      // مبيتحمّلش خالص. لمشروع موقع، الكتابة بـproject_write اللي بيحفظ
      // المجلدات زي ما هي.
      // المسارات المتداخلة بتفضل متداخلة: assets/css/site.css ملف جوه فولدر،
      // مش assets_css_site.css. ومش بنرفض المسار كمان: الرفض بيخلي الموديل
      // يكتب اسم مسطّح بدل ما يبني الموقع، والنتيجة نفس الغلطة بشكل تاني.
      // لمشروع كامل فيه أدوات project_* وهي المفضّلة، ودي بتفضل للحالة البسيطة.
      const raw = String(args.filename == null ? '' : args.filename).replace(/\\/g, '/').trim();
      const parts = raw.split('/')
        .filter((p) => p && p !== '.' && p !== '..')
        .map((p) => p.replace(/[:*?"<>|]/g, '_'));
      if (!parts.length) return 'مرفوض: اسم الملف فاضي.';
      const safeName = parts.join('/');
      const target = resolveSafe(ctx.config.storage.output, safeName);
      ensureDir(path.dirname(target));
      fs.writeFileSync(target, args.content, 'utf8');
      const size = Buffer.byteLength(args.content, 'utf8');
      const changed = safeName !== raw;
      const out = { text: `كتبت الملف: ${safeName} (${size} بايت) في ${ctx.config.storage.output}${changed ? ` — الاسم اتظبط من «${raw}» عشان الحروف الممنوعة` : ''}` };
      if (args.send_to_telegram) out.documents = [target];
      return out;
    }
  },
  {
    name: 'read_file',
    description: 'قراءة ملف نصي من مجلد المخرجات (اللي كتبته انت أو صاحبك بعته). للPDF وWord استخدم read_document، وللصور view_image.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        filename: { type: 'string', minLength: 1, maxLength: 200, description: 'اسم الملف في مجلد المخرجات' },
        max_chars: { type: 'integer', minimum: 200, maximum: 20000, description: 'أقصى حروف ترجع من الملف (افتراضي 6000)' }
      },
      required: ['filename']
    },
    async handler(args, ctx) {
      const target = resolveSafe(ctx.config.storage.output, args.filename);
      if (!fs.existsSync(target)) return `الملف مش موجود: ${args.filename}`;
      const text = fs.readFileSync(target, 'utf8');
      return truncate(text, args.max_chars || 6000);
    }
  },
  {
    name: 'view_image',
    description: 'تشوف صورة محفوظة عندك: صورة بعتها صاحبك أو لقطة من المتصفح. الصورة نفسها بترجع لك، فتقدر توصفها أو تقرا اللي فيها.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: { filename: { type: 'string', minLength: 1, maxLength: 200, description: 'اسم الصورة في مجلد المخرجات (jpg, png, webp, gif)' } },
      required: ['filename']
    },
    async handler(args, ctx) {
      const target = resolveSafe(ctx.config.storage.output, args.filename);
      if (!fs.existsSync(target)) return `الصورة مش موجودة: ${args.filename}`;
      const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
      const mediaType = types[path.extname(target).toLowerCase()];
      if (!mediaType) return `مش صورة أعرف أعرضها (${path.extname(target) || 'من غير امتداد'}). المسموح: jpg, png, webp, gif.`;
      const size = fs.statSync(target).size;
      if (size > 1500000) return `الصورة كبيرة (${Math.round(size / 1024)} كيلو) — أقصى حاجة أقدر أشوفها 1500 كيلو. لو ينفع صغّرها أو ابعت نسخة أصغر.`;
      const dataUri = `data:${mediaType};base64,${fs.readFileSync(target).toString('base64')}`;
      return { text: `دي الصورة: ${args.filename} (${Math.round(size / 1024)} كيلو).`, images: [{ dataUri, mediaType }] };
    }
  },
  {
    name: 'list_files',
    description: 'عرض الملفات اللي في مجلد المخرجات أو مجلد جواه، بأسمائها وأحجامها. استخدمها لما تكون مش متأكد من اسم ملف أو محتاج تعرف الموجود.',
    risk: 0,
    parameters: { type: 'object', properties: { subdir: { type: 'string', maxLength: 100, description: 'مجلد جوه مجلد المخرجات (سيبه فاضي للمجلد نفسه)' } }, required: [] },
    async handler(args, ctx) {
      const dir = resolveSafe(ctx.config.storage.output, args.subdir || '');
      if (!fs.existsSync(dir)) return 'المجلد فاضي.';
      const items = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => !d.name.startsWith('.'))
        .map((d) => `${d.isDirectory() ? '📁' : '📄'} ${d.name}${d.isDirectory() ? '' : ` (${fs.statSync(path.join(dir, d.name)).size} بايت)`}`);
      return items.length ? items.join('\n') : 'المجلد فاضي.';
    }
  }
];
