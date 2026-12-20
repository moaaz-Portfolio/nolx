'use strict';
// صورة الصفحة اللي بتتبعت للموديل.
//
// الموديل بياخد توكنات على كل بكسل، فبناخد لقطة الشاشة الحالية (مش الصفحة كلها)
// وبنصغّرها قبل ما تتحول لـdata URI. التصغير بيحصل جوه نفس المتصفح: صفحة
// about:blank فيها canvas — مفيش مكتبات زيادة، ومفيش CSP بيمنع الرسم.
const MAX_FALLBACK_BYTES = 1500000;

function decodeDataUri(uri) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(String(uri || ''));
  if (!m) return null;
  return { mediaType: m[1], bytes: Buffer.from(m[2], 'base64') };
}

async function toModelDataUri(context, pngBuffer, opts = {}) {
  const maxWidth = Math.max(320, Math.min(2000, Number(opts.maxWidth) || 1100));
  const quality = Math.max(30, Math.min(90, Number(opts.quality) || 60));
  const source = `data:image/png;base64,${Buffer.from(pngBuffer).toString('base64')}`;
  let scratch = null;
  try {
    scratch = await context.newPage();
    await scratch.goto('about:blank');
    const out = await scratch.evaluate(async ({ source, maxWidth, quality }) => {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('الصورة مش عايزة تتحمل'));
        img.src = source;
      });
      if (!img.width || !img.height) throw new Error('الصورة من غير مقاس');
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('مفيش canvas context');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return { uri: canvas.toDataURL('image/jpeg', quality), width: canvas.width, height: canvas.height };
    }, { source, maxWidth, quality });
    if (!out || !/^data:image\/jpeg;base64,/.test(String(out.uri || ''))) throw new Error('التصغير رجع فاضي');
    return { uri: out.uri, width: out.width, height: out.height, downscaled: true };
  } catch (_) {
    // التصغير فشل؟ بنبعت الصورة الأصلية لو مش ضخمة، أحسن من مفيش صورة.
    if (Buffer.byteLength(source, 'utf8') > MAX_FALLBACK_BYTES) return null;
    return { uri: source, width: null, height: null, downscaled: false };
  } finally {
    if (scratch) { try { await scratch.close(); } catch (_) {} }
  }
}

module.exports = { toModelDataUri, decodeDataUri, MAX_FALLBACK_BYTES };
