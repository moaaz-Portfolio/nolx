'use strict';
const { DEFAULTS: imageGuardDefaults } = require('../security/image-guard');
// فحص صورة بالأرقام: نفس طبقتين الفلتر، ونفس القرار اللي الفلتر بياخده عليها.
//
// ليه أداة وليس كلام: صاحب البوت لما يبعت صورة عايز يعرف الأرقام اللي
// الفلتر شافها، مش وصف من الموديل. الأداة بتنادي نفس createImageGuard اللي
// فلتر الصور بينادي عليه، فمفيش نسخة تانية من الكود ولا نسخة تانية من
// الموديلات — نفس العامل، نفس الحدود، نفس القرار.
//
// الأداة دي لصاحب البوت بس. أي حد تاني بيترفض قبل ما يتنفذ أي حاجة.
const fs = require('fs');
const path = require('path');
const { resolveSafe } = require('../security/sandbox');
const { createImageGuard } = require('../security/image-guard');

// حارس واحد للأداة لو البوت ما مرّرش بتاعه. نفس الموديلات، نفس الحدود.
let fallbackGuard = null;
function guardFor(ctx) {
  if (ctx && ctx.imageGuard && typeof ctx.imageGuard.check === 'function') return ctx.imageGuard;
  if (!fallbackGuard) fallbackGuard = createImageGuard({ config: ctx.config, logger: ctx.logger });
  return fallbackGuard;
}

// صاحب البوت بس: الشات لازم يكون شات صاحب الحساب نفسه، على تليجرام أو
// واتساب. عضو جروب عمره ما بيوصل هنا، ولو وصل بيترفض.
function isOwnerCtx(ctx) {
  const chat = String((ctx && ctx.chatId) || '');
  if (!chat) return false;
  const cfg = (ctx && ctx.config) || {};
  const tgOwner = String((cfg.telegram && cfg.telegram.ownerId) || '');
  if (tgOwner && chat === tgOwner) return true;
  if (chat.startsWith('wa:')) {
    const jid = chat.slice(3);
    const num = String(jid).split('@')[0].replace(/[^0-9]/g, '');
    const owners = ((cfg.whatsapp && cfg.whatsapp.ownerNumbers) || []).map((n) => String(n).replace(/[^0-9]/g, ''));
    return !!num && owners.includes(num);
  }
  return false;
}

const pct = (v) => `${(Number(v) || 0).toFixed(3)}`;

module.exports = {
  name: 'check_image',
  description: 'أرقام فلتر الصور على صورة عندك: العُري (الأجزاء المكشوفة)، الإثارة (الصورة كلها)، والقرار. استخدمها لما توصلك صورة عايز رأيها.',
  // قراءة وتحليل، مش فعل على حد. القرار بيتقال، ومحدش بيتمسح من الأداة دي.
  risk: 0,
  ownerOnly: true,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1, maxLength: 300, description: 'مسار الصورة جوه مجلد المخرجات، زي sandbox/1-photo-1.jpg' }
    },
    required: ['path']
  },
  async handler(args, ctx) {
    if (!isOwnerCtx(ctx)) return 'الأداة دي لصاحب الحساب بس. مش هفحص صورة حد تاني.';
    const target = resolveSafe(ctx.config.storage.output, args.path);
    if (!fs.existsSync(target)) return `الصورة مش موجودة: ${args.path}`;
    const ext = path.extname(target).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
      return `مش صورة أعرف أفحصها (${ext || 'من غير امتداد'}). المسموح: jpg, png, webp, gif.`;
    }

    const verdict = await guardFor(ctx).check(target, {
      chatJid: String(ctx.chatId || ''),
      senderJid: String(ctx.chatId || '')
    });

    // فشل الفحص مش نتيجة: بنقول إنه فشل، ومش بنخترع أرقام.
    if (verdict.error) {
      return `الفحص فشل: ${verdict.error}. مفيش أرقام أقولها، والصورة دي الفلتر سابها تعدي.`;
    }
    if (verdict.action === 'skip-minor') {
      return 'الصورة في سياق فيه أطفال، ومش بفحصها خالص. مفيش أرقام.';
    }

    const raw = verdict.raw || {};
    const max = raw.max || {};
    const scores = verdict.scores || {};
    const exposed = Array.isArray(raw.exposed) ? raw.exposed : [];
    const worstPart = exposed.slice().sort((a, b) => Number(b.score) - Number(a.score))[0];

    const decision = {
      kick: 'الفلتر بيمسح الصورة ويطرد صاحبها',
      warn: 'الفلتر بيمسح الصورة وينذر صاحبها',
      none: 'الفلتر سايبها عادية، مفيش حذف ولا إنذار'
    }[verdict.action] || `قرار غير معروف: ${verdict.action}`;

    // الحدود الفعلية: افتراضيات الحارس + إعداد الشات، زي createImageGuard بالظبط.

    const guardCfg = (ctx.config && (ctx.config.imageGuard || ctx.config.image_guard)) || {};

    const t = { ...imageGuardDefaults, ...(guardCfg.thresholds || {}) };

    const lines = [
      `الصورة: ${args.path}`,
      `الطبقة ١ — أجزاء مكشوفة (NudeNet): ${worstPart ? `${pct(worstPart.score)} — ${worstPart.class}` : 'مفيش جزء مكشوف فوق الحد'}`,
      `الطبقة ٢ — الصورة كلها: porn ${pct(max.porn)}، sexy ${pct(max.sexy)}، hentai ${pct(max.hentai)}، drawings ${pct(max.drawings)}، neutral ${pct(max.neutral)}`,
      `مجموع العُري (porn + hentai + أعلى جزء مكشوف): ${pct(scores.sum)}`,
      `درجة مثير (لوحدها، مش داخلة في مجموع العُري): ${pct(scores.sexy)}`,
      `القرار: ${decision}${verdict.level ? ` (المستوى: ${verdict.level})` : ''}`,
      // الحدود من نفس المصدر اللي القرار بيتحسب بيه: افتراضيات image-guard
      // فوقها إعداد الشات. الأرقام المكتوبة هنا كانت ٠.٦ و٠.٥٥ — مش اللي
      // شغال فعلًا (porn ٠.٤٥)، فصاحب الحساب كان بيقرا رقم غلط.
      `الحدود اللي القرار اتحسب بيها: أجزاء ${pct(t.exposed)}، porn ${pct(t.porn)}، مجموع ${pct(t.sexualSum)}، مثير ${pct(t.sexy)}`
    ];
    return lines.join('\n');
  }
};
