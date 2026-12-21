'use strict';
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
  description: 'فحص صورة عندك بالأرقام: نسبة العُري (طبقة الأجزاء المكشوفة) ونسبة الإثارة (طبقة الصورة كلها)، والقرار اللي فلتر الصور بياخده على الصورة دي. استخدمها لما يوصلك صورة عايز رأيها، أو لما تبعت صورة من غير كلام.',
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

    const lines = [
      `الصورة: ${args.path}`,
      `الطبقة ١ — أجزاء مكشوفة (NudeNet): ${worstPart ? `${pct(worstPart.score)} — ${worstPart.class}` : 'مفيش جزء مكشوف فوق الحد'}`,
      `الطبقة ٢ — الصورة كلها: porn ${pct(max.porn)}، sexy ${pct(max.sexy)}، hentai ${pct(max.hentai)}، drawings ${pct(max.drawings)}، neutral ${pct(max.neutral)}`,
      `مجموع الإشارات الجنسية (porn + sexy + hentai): ${pct(scores.sum)}`,
      `القرار: ${decision}${verdict.level ? ` (المستوى: ${verdict.level})` : ''}`,
      `الحدود اللي القرار اتحسب بيها: أجزاء ${pct((ctx.imageGuard && ctx.imageGuard.thresholds && ctx.imageGuard.thresholds.exposed) || 0.55)}، porn ${pct((ctx.imageGuard && ctx.imageGuard.thresholds && ctx.imageGuard.thresholds.porn) || 0.6)}، مجموع ${pct((ctx.imageGuard && ctx.imageGuard.thresholds && ctx.imageGuard.thresholds.sexualSum) || 0.9)}، مثير ${pct((ctx.imageGuard && ctx.imageGuard.thresholds && ctx.imageGuard.thresholds.sexy) || 0.5)}`
    ];
    return lines.join('\n');
  }
};
