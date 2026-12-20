'use strict';
// قراءة مستندات: PDF وWord وملفات نصية. read_file بيقرا كل حاجة utf8، فالـPDF
// كان بيرجع رموز بايظة. هنا بنفك الملف بنوعه.
//
// مسار المستندات مع Helium (من توثيق جوجل):
// - Helium افتراضياً بيرندر صفحات PDF لصور 288 DPI ويقراها بالعين، من غير ما
//   يستخرج النص المدمج. كل صفحة بتتحسب ~560 توكن (media_resolution medium).
//   https://aistudio.google.com/docs/whats-new-gemini-helium
// - التكلفة مش هي الحجة: صفحة مليانة نص بتطلع ~1,200 توكن لو استخرجناها،
//   فالصور أرخص في التوكنز. الحجة هي الدقة: الصور بتتقري بالعين، والأرقام
//   والجداول والهوامش بتضيع. النص المستخرج ثابت، ونقدر نقارنه ونبحث فيه.
//   (قياس حقيقي على 20 صفحة: 24,898 توكن نص مقابل 11,200 توكن صور —
//   scripts/compare-thinking.js --docs.)
// - فالقاعدة هنا: بنستخرج النص محلياً (pdfjs) وبنبعت للموديل النص. مبنبعتش
//   الملف نفسه للموديل أبداً من المسار ده.
// - لو الصفحة مصوّرة (مفيش طبقة نص): بنقول ده صريح، وبنشرح إن القراءة كصور
//   بتكلف ~560 توكن للصفحة، ونسيبه يختار (نطاق صفحات، أو نسخة فيها نص).
const fs = require('fs');
const path = require('path');
const { resolveSafe } = require('../security/sandbox');
const { truncate } = require('../utils/text');
const gemini = require('../ai/gemini');

const MAX_BYTES = 25 * 1024 * 1024;
const TEXT_EXT = ['.txt', '.md', '.csv', '.json', '.log', '.html', '.htm', '.xml', '.yml', '.yaml'];
// أقصى عدد صفحات بنقراها في الطلب الواحد. الباقي بنقوله للموديل يطلبه بنطاق.
const DEFAULT_PAGES = 60;

// تقدير خشن للتوكنز من عدد الحروف. التقدير ده للعرض بس (عربي/إنجليزي مخلوط)،
// مش فاتورة.
function estimateTokens(chars) {
  return Math.ceil(Number(chars || 0) / 4);
}

function priceLine(config, tokens) {
  const entry = config && config.pricing && config.pricing.gemini && config.pricing.gemini['gemini-helium'];
  if (!entry || !tokens) return '';
  const rate = entry.tiers.paid.standard.input;
  const usd = (tokens / 1e6) * rate;
  return ` (~${tokens} توكن، يعني ~$${usd.toFixed(4)} على المدفوع بسعر ${rate}$/مليون دخل)`;
}

async function pdfText(file, { fromPage = 1, toPage = null } = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true }).promise;
  const total = doc.numPages;
  const start = Math.min(Math.max(1, fromPage || 1), total);
  const end = Math.min(toPage ? Math.max(start, toPage) : total, total);
  const limit = Math.min(end, start + DEFAULT_PAGES - 1);
  const chunks = [];
  for (let i = start; i <= limit; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    chunks.push(content.items.map((it) => it.str || '').join(' ').replace(/\s+/g, ' ').trim());
  }
  try {
    if (typeof doc.destroy === 'function') await doc.destroy();
    else if (typeof doc.cleanup === 'function') await doc.cleanup();
  } catch (_) {}
  return {
    text: chunks.filter(Boolean).join('\n\n'),
    pages: total,
    fromPage: start,
    toPage: limit,
    readPages: limit - start + 1
  };
}

async function docxText(file) {
  const mammoth = require('mammoth');
  const out = await mammoth.extractRawText({ path: file });
  return { text: String(out.value || '') };
}

// شرح مسار الصور: بيتقال لما النص مش موجود، عشان القرار يبقى واضح لصاحبه.
function imagePathNote(pages, config) {
  const spec = gemini.specFor('gemini-helium');
  const perPage = spec ? spec.pageImageTokens.medium : 560;
  const tokens = pages * perPage;
  return `القراءة كصور هتكون ${pages} صفحة × ~${perPage} توكن = ~${tokens} توكن${priceLine(config, tokens)}، وبتقرا الشكل مش النص المستخرج.`;
}

const tools = [
  {
    name: 'read_document',
    description: 'قراءة ملف PDF أو Word أو نص من مجلد المخرجات وإرجاع نصه. للصور استخدم view_image.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        filename: { type: 'string', minLength: 1, maxLength: 200, description: 'مسار الملف نسبةً لمجلد المخرجات، مثال: sandbox/123-تقرير.pdf' },
        max_chars: { type: 'integer', minimum: 500, maximum: 20000 },
        from_page: { type: 'integer', minimum: 1, maximum: 1000, description: 'أول صفحة في PDF (افتراضي 1). استخدمه للملفات الكبيرة بدل ما تقرا كله.' },
        to_page: { type: 'integer', minimum: 1, maximum: 1000, description: 'آخر صفحة في PDF. فاضي = لآخر الملف (بحد أقصى 60 صفحة في الطلب الواحد).' }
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
          const spec = gemini.specFor('gemini-helium');
          const r = await pdfText(target, { fromPage: args.from_page, toPage: args.to_page });
          const clean = String(r.text || '').trim();
          const tokens = estimateTokens(clean.length);
          const head = `الملف ${r.pages} صفحة — قريت ${r.fromPage}-${r.toPage}`;
          // صفحة فيها نص حقيقي = عشرات الحروف. صفر أو حرفين لكل صفحة = صور.
          if (clean.length < Math.max(10, r.readPages * 5)) {
            const pagesToRead = Math.min(r.pages, spec ? spec.maxPdfPages : 1000);
            return `${head}، والنص اللي طلع ${clean.length} حرف بس — يعني صفحاته مصوّرة (سكان) ومفيش طبقة نص أستخرجها.\n` +
              `${imagePathNote(pagesToRead, ctx.config)}\n` +
              `الأنسب: ابعت نسخة فيها نص (لو الملف من عندك)، أو قولّي أقرا نطاق صفحات معيّن بـfrom_page/to_page لو النسخة المصوّرة هي اللي عندك.`;
          }
          const more = r.toPage < r.pages ? `\n(الباقي ${r.pages - r.toPage} صفحة — اطلبها بـfrom_page لو محتاجها)` : '';
          return `نص الملف (${head})${more} — ~${tokens} توكن${priceLine(ctx.config, tokens)}:\n\n${truncate(clean, maxChars)}`;
        }
        if (ext === '.docx') {
          const r = await docxText(target);
          const clean = String(r.text || '').trim();
          if (!clean) return 'الملف Word فتح بس مفيش نص جواه (يمكن كله صور).';
          const tokens = estimateTokens(clean.length);
          return `نص الملف — ~${tokens} توكن${priceLine(ctx.config, tokens)}:\n\n${truncate(clean, maxChars)}`;
        }
        if (TEXT_EXT.includes(ext)) {
          const text = fs.readFileSync(target, 'utf8');
          const tokens = estimateTokens(text.length);
          return `~${tokens} توكن${priceLine(ctx.config, tokens)}:\n\n${truncate(text, maxChars)}`;
        }
        return `مش عارف أقرا الامتداد ${ext || '(من غير امتداد)'}. المدعوم: pdf, docx, ${TEXT_EXT.join(', ')}.`;
      } catch (err) {
        return `فشلت قراءة الملف (${ext}): ${err.message}`;
      }
    }
  }
];

// التصدير الأساسي لسه مصفوفة الأدوات (زي ما السجل بيتوقع). pdfText وestimateTokens
// متصدّرين كمان عشان scripts/compare-thinking.js يقيس نفس الكود بالظبط.
module.exports = tools;
module.exports.pdfText = pdfText;
module.exports.estimateTokens = estimateTokens;
