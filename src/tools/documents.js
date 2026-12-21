'use strict';
// قراءة مستندات: PDF وWord وملفات نصية. read_file بيقرا كل حاجة utf8، فالـPDF
// كان بيرجع رموز بايظة. هنا بنفك الملف بنوعه.
const fs = require('fs');
const path = require('path');
const { resolveSafe } = require('../security/sandbox');
const { truncate } = require('../utils/text');

const MAX_BYTES = 25 * 1024 * 1024;
const TEXT_EXT = ['.txt', '.md', '.csv', '.json', '.log', '.html', '.htm', '.xml', '.yml', '.yaml'];

async function pdfText(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true }).promise;
  const total = doc.numPages;
  const pages = Math.min(total, 60);
  const chunks = [];
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    chunks.push(content.items.map((it) => it.str || '').join(' ').replace(/\s+/g, ' ').trim());
  }
  try {
    if (typeof doc.destroy === 'function') await doc.destroy();
    else if (typeof doc.cleanup === 'function') await doc.cleanup();
  } catch (_) {}
  return { text: chunks.filter(Boolean).join('\n\n'), pages: total, readPages: pages };
}

async function docxText(file) {
  const mammoth = require('mammoth');
  const out = await mammoth.extractRawText({ path: file });
  return { text: String(out.value || '') };
}

module.exports = [
  {
    name: 'read_document',
    description: 'قراءة ملف PDF أو Word أو نص من مجلد المخرجات وإرجاع نصه. استخدمها لأي مستند صاحبك بعته. للصور استخدم view_image، وللينك read_url.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        filename: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار الملف نسبةً لمجلد المخرجات، مثال: sandbox/123-تقرير.pdf' },
        max_chars: { type: 'integer', minimum: 500, maximum: 20000, description: 'أقصى حروف ترجع من الملف (افتراضي 6000)' }
      },
      required: ['filename']
    },
    async handler(args, ctx) {
      let target;
      try {
        target = resolveSafe(ctx.config.storage.output, args.filename);
      } catch (err) {
        return err.message;
      }
      if (!fs.existsSync(target)) return `الملف مش موجود: ${args.filename}`;
      const size = fs.statSync(target).size;
      if (size > MAX_BYTES) return `الملف كبير (${Math.round(size / 1048576)} ميجا) — أقصى حاجة ${MAX_BYTES / 1048576} ميجا.`;
      const ext = path.extname(target).toLowerCase();
      const maxChars = args.max_chars || 8000;
      try {
        if (ext === '.pdf') {
          const r = await pdfText(target);
          const clean = String(r.text || '').trim();
          // صفحة فيها نص حقيقي = عشرات الحروف. صفر أو حرفين لكل صفحة = صور.
          if (clean.length < Math.max(10, r.pages * 5)) {
            return `الملف PDF فيه ${r.pages} صفحة، والنص اللي طلع ${clean.length} حرف بس — يعني غالباً صفحاته مصوّرة (سكان) ومحتاجة OCR. قولّي لو تحب أفتحه في المتصفح أو تجيب نسخة فيها نص.`;
          }
          const more = r.pages > r.readPages ? `\n(قريت أول ${r.readPages} صفحة من ${r.pages})` : '';
          return `نص الملف (${r.pages} صفحة):${more}\n\n${truncate(clean, maxChars)}`;
        }
        if (ext === '.docx') {
          const r = await docxText(target);
          const clean = String(r.text || '').trim();
          if (!clean) return 'الملف Word فتح بس مفيش نص جواه (يمكن كله صور).';
          return `نص الملف:\n\n${truncate(clean, maxChars)}`;
        }
        if (TEXT_EXT.includes(ext)) return truncate(fs.readFileSync(target, 'utf8'), maxChars);
        return `مش عارف أقرا الامتداد ${ext || '(من غير امتداد)'}. المدعوم: pdf, docx, ${TEXT_EXT.join(', ')}.`;
      } catch (err) {
        return `فشلت قراءة الملف (${ext}): ${err.message}`;
      }
    }
  }
];
