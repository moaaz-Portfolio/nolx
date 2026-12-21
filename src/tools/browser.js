'use strict';
// أدوات المتصفح. كلها بتستخدم نفس المدير (browser/manager.js) وبتشتغل بجلسات
// مستقلة بالاسم. مفيش أي طريقة ترجّع كوكيز أو توكنات للموديل أو لتليجرام.
const fs = require('fs');
const path = require('path');
const manager = require('../browser/manager');
const nav = require('../browser/navigation');
const typing = require('../browser/typing');
const imageLib = require('../browser/image');
const dom = require('../browser/dom');
const hosts = require('../security/hosts');
const preview = require('../sites/preview');
const { resolveSafe, ensureDir } = require('../security/sandbox');
const { truncate } = require('../utils/text');
const { scopeOf, assertScope } = require('../state/chat-state');

// جلسة الشات. الاسم اللي الموديل بيبعته (session) مينفعش يختار شات تاني:
// المفتاح بيتحسب من الشات اللي الرسالة جاية منه، مش من كلام الموديل.
// 'default' و'current' أسماء قديمة معناها «الشات اللي إنت فيه» — بتتقبل وتحوّل
// للشات الحالي، عشان سلوك قديم مايتكسرش. أي اسم تاني بترميه assertScope.
const SELF_SESSION_NAMES = new Set(['', 'default', 'current', 'self']);

function chatScope(ctx) {
  return scopeOf({ chatId: ctx && ctx.chatId, channel: ctx && ctx.channel });
}

function assertSessionArg(args, ctx) {
  const scope = chatScope(ctx);
  const asked = String((args && args.session) == null ? '' : args.session).trim();
  if (!asked || SELF_SESSION_NAMES.has(asked.toLowerCase()) || asked === scope) return scope;
  return assertScope(scope, asked);
}

async function sessionFor(args, ctx) {
  const scope = assertSessionArg(args, ctx);
  return manager.getSession(ctx.config, ctx.logger, scope);
}

function browserMissingMessage(err) {
  if (err && err.code === 'CROSS_CHAT_ACCESS') {
    return `مرفوض: ${err.message} الشات ده ليه متصفحه وحالته لوحده، ومفيش قراءة ولا كتابة على شات تاني.`;
  }
  if (err && err.code === 'BROWSER_MISSING') {
    return 'المتصفح مش مثبت. على جهازك شغّل: npm i patchright && npx patchright install chrome';
  }
  const raw = String((err && err.message) || err).replace(/\u001b\[[0-9;]*m/g, '').split('Call log:')[0].trim();
  if (/Timeout \d+ms exceeded/.test(raw)) return 'الصفحة ماردّتش في الوقت المحدد (الموقع تقيل أو الشبكة بطيئة). جرّب تاني أو استخدم رابط أخف.';
  if (/ERR_HTTP_RESPONSE_CODE_FAILURE|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_ABORTED/.test(raw)) return 'المتصفح مقدرش يوصل للصفحة (الموقع رفض الطلب أو الشبكة قطعت). متعتمدش على أي محتوى قديم.';
  if (/intercepts pointer events/.test(raw)) return 'فيه طبقة فوق العنصر (كوكيز/مودال) بتمنع الضغط. اقفلها الأول.';
  return raw;
}


// تنزيل من المتصفح: الملف اللي الصفحة بتنزّله بيتحفظ ببايتاته وبيتبعت.
// الحالة اللي محتاجة ده: لينكات تنزيل مابتنفعش مع fetch (بتقفل على كوكيز أو
// على جلسة تسجيل دخول)، أو الملف بيتبعت بعد ضغطة زرار.
const MAX_BROWSER_DOWNLOAD = 20 * 1024 * 1024;

function safeDownloadName(name) {
  const base = String(name == null ? '' : name).trim() || 'download.bin';
  return base.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'download.bin';
}

async function browserDownload(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const timeout = Number(ctx.config.browser && ctx.config.browser.timeoutMs) || 30000;
    // الضغطة أو التنقل لازم يحصلوا مع انتظار حدث التنزيل في نفس اللحظة، وإلا
    // الحدث بييجي قبل ما نسمعه ويضيع.
    const trigger = async () => {
      if (args.url) {
        if (!preview.isPreviewUrl(args.url)) {
          if (preview.isLoopbackUrl(args.url)) throw new Error('مش هفتح الرابط: العنوان ده على الجهاز نفسه، والمحلي لمعاينات المشاريع بس.');
          const verdict = hosts.checkUrl(args.url, { allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || [] });
          if (!verdict.ok) throw new Error(`مش هفتح الرابط: ${verdict.reason}`);
        }
        await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout });
        return;
      }
      const found = await nav.findLocator(page, args, timeout);
      if (!found.locator) throw new Error('مش لاقي العنصر اللي بيتنزّل منه — استخدم browser_snapshot وشوف الأرقام');
      await found.locator.click({ timeout });
    };
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout }),
      trigger()
    ]);
    const target = resolveSafe(ctx.config.storage.output, safeDownloadName(args.filename || download.suggestedFilename()));
    ensureDir(path.dirname(target));
    const cap = Number((ctx.config.limits && ctx.config.limits.maxDownloadBytes) || MAX_BROWSER_DOWNLOAD);
    // السقف بيتقاس والبايتات بتعدي في نفس اللحظة: بنقرا التنزيل كـstream،
    // بنعدّ، وبنسحب (cancel) عند السقف — فمفيش ملف كبير بيوصل القرص أصلًا.
    // الترتيب القديم (saveAs ثم stat ثم unlink) كان بيسيب الملف كامل في
    // التخزين الأول وبيمسحه بعدين.
    const chunks = [];
    let total = 0;
    let oversize = 0;
    if (typeof download.createReadStream === 'function') {
      const stream = await download.createReadStream();
      for await (const chunk of stream) {
        total += chunk.length;
        if (total > cap) {
          oversize = total;
          try { await download.cancel(); } catch (_) {}
          try { if (typeof stream.destroy === 'function') stream.destroy(); } catch (_) {}
          break;
        }
        chunks.push(chunk);
      }
    } else {
      // مسار قديم مابيدعمش الستريم: بننزّل ثم بنقيس ثم بنمسح، وبنقولها.
      await download.saveAs(target);
      const size = fs.existsSync(target) ? fs.statSync(target).size : 0;
      if (size > cap) {
        try { fs.unlinkSync(target); } catch (_) {}
        return `الملف أكبر من السقف: ${size} بايت — اتمسح ومش هيتبعت.`;
      }
      if (!size) return 'التنزيل بدأ بس الملف طلع فاضي — مفيش ملف اتبعت.';
      return { text: `نزّلت الملف من المتصفح: ${path.basename(target)} — ${size} بايت. بعته لصاحبك.`, documents: [target] };
    }
    if (oversize) return `الملف أكبر من السقف (${oversize}+ بايت، الحد ${cap}) — وقفت التنزيل قبل ما يتخزن، ومفيش ملف اتبعت.`;
    if (!total) return 'التنزيل بدأ بس الملف طلع فاضي — مفيش ملف اتبعت.';
    fs.writeFileSync(target, Buffer.concat(chunks, total));
    return {
      text: `نزّلت الملف من المتصفح: ${path.basename(target)} — ${total} بايت. بعته لصاحبك.`,
      documents: [target]
    };
  } catch (err) {
    return browserMissingMessage(err);
  }
}

async function openUrl(args, ctx) {
  // الرابط جاي من الموديل، والموديل بيقرا من صفحات. فبنتحقق منه قبل أي تنقل:
  // http/https بس، والنطاق لازم يكون مسموح لو صاحبك حدد قايمة.
  // معاينة مشروع فتحناها إحنا: الصفحة اللي الموديل بناها. البورت لازم يكون
  // بورت معاينة شغال، مش أي عنوان محلي.
  // القرار النهائي عند hosts: هو اللي عنده استثناء المنفذ اللي العملية دي
  // فتحته (معاينة مشروع أو سيرفر فيكستشر). preview.isPreviewUrl بتسأله بدل
  // ما تكون هي الحكم، عشان مايبقاش فيه شكلين للاستثناء.
  const verdict = hosts.checkDestination(args.url, { allowedHosts: (ctx.config.security && ctx.config.security.allowedHosts) || [] });
  if (!verdict.ok) {
    if (preview.isLoopbackUrl(args.url)) {
      return 'مش هفتح الرابط: العنوان ده على الجهاز نفسه. المحلي مفتوح لمنفذ فتحته العملية دي بنفسها (معاينة مشروع أو فيكستشر)، ومش لأي خدمة تانية.';
    }
    return `مش هفتح الرابط: ${verdict.reason}`;
  }
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const status = await nav.goto(page, args.url, ctx.config.browser.timeoutMs);
    if (args.wait_ms) await page.waitForTimeout(Math.min(15000, args.wait_ms));

    // لو الصفحة فورم باسورد وبيانات صاحبك محفوظة، بندخل لوحدنا بدل ما نستنى
    // الموديل يفتكر يستخدم site_login (وغالبا بينسى).
    let loginNote = '';
    try {
      const { autoLogin } = require('./login');
      if (typeof autoLogin === 'function') {
        const r = await autoLogin(page, ctx);
        if (r.attempted) {
          loginNote = r.ok
            ? `\nسجلت دخول تلقائي بحساب صاحبك. انت دلوقتي جوه: ${r.after}`
            : '\nحاولت أسجل دخول تلقائي بس الصفحة رجعت زي ما هي. البيانات ممكن تكون غلط.';
        }
      }
    } catch (_) {}

    const block = await nav.detectBlock(page);
    if (!block.blocked && status && status >= 400) {
      return `المتصفح: ${session.engine}\nالرابط: ${page.url()}\nالحالة: ${status}\n\n⚠️ الموقع رجّع ${status} — دي صفحة رفض/حماية مش محتوى. متبنيش عليها حاجة، قولّي إن الموقع رفض، أو جرّب رابط تاني.`;
    }
    const summary = await nav.pageSummary(page);
    const head = [
      `المتصفح: ${session.engine} (${ctx.config.browser.headless ? 'مخفي' : 'ظاهر'})`,
      `الرابط: ${summary.url}`,
      `العنوان: ${summary.title}`,
      `الحالة: ${status}`
    ].join('\n') + loginNote;

    if (block.blocked) {
      // التحذير الأول: الصفحة دي مش محتوى، ومينفعش الموديل يقرا العناوين
      // اللي فوق ويحسبها محتوى الموقع.
      return `⛔ ${block.reason} — الصفحة دي صفحة حماية، مش محتوى الموقع. ممنوع تبني عليها أي معلومة وممنوع تحاول تكسر الحماية أو الكابتشا.\n\n${head}\n\nاطلب من صاحبك يتدخل (يسجّل دخول أو يعدّي التحقق بإيده) بـask_user، وبعدها كمّل.`;
    }
    let tree = [];
    try { tree = await nav.snapshot(page, ctx.config.browser.tree); } catch (_) {}
    // الترتيب مقصود: نص الصفحة الأول، وبعده الخانات والعناصر، والقوايم في الآخر.
    // قبل كده كانت قائمة الموقع (١٥ لينك) بتيجي قبل المحتوى، فالموديل كان بيقرا
    // قائمة التنقل ويحسبها الصفحة، والمعلومة الحقيقية تتدفن في آخر النتيجة.
    return [
      head,
      truncate(summary.text.trim(), args.max_chars || 4000),
      nav.fieldsBlock(summary.fields),
      nav.treeBlock(tree, 30),
      nav.navBlock(summary.nav),
      nav.linksBlock(summary.links)
    ].filter((part) => part && String(part).trim()).join('\n\n');
  } catch (err) {
    return `فشل فتح الصفحة: ${browserMissingMessage(err)}`;
  }
}

// خطر الفعل بيتحدد من اللي بيعمله، مش من اسم الأداة. ضغطة على "اشتري" أو
// "ادفع" مش زي ضغطة على "التالي" — والتانية محتاجة موافقته.
// كلمات الفعل والاسم الاتنين: "احذف" و"حذف" و"حذف الحساب" كلهم نفس الفعل.
// القايمة دي مش الحكم الوحيد — العنصر نفسه بيتقرا وقت الضغط (اسمه ودوره)،
// عشان أي صياغة مش في القايمة تفضل خطر 3 برضه.
// الضغط الخطر مش كلمة واحدة: أي حاجة بتبعت باسمه، بتنشر، بتحجز، بتصرف، أو
// بتمسح. القايمة دي بروكسي — الحكم الحقيقي هو «الضغط ده بيعمل إيه» — بس
// البروكسي لازم يغطي الأفعال نفسها، مش كلمة «دفع» بس. قبل كده Send واحجز
// ونشر ومتابعة كانوا بيعدّوا من غير موافقة: البوت بيبعت باسمه ويحجز من غير
// ما حد يوافق، والبوابة كانت شغالة ومغطية نص الأفعال.
const PAY_INTENT = /(pay|order|buy|checkout|purchase|confirm|delete|remove|transfer|subscribe|payment|send|submit|post|publish|share|follow|reserve|book|request|invite|apply|accept|ادفع|دفع|اشتري|اشترى|شراء|أكد|تأكيد|احذف|حذف|امسح|مسح|إلغاء|الغاء|تحويل|اشترك|اشتراك|حظر|ابعت|إرسال|ارسال|أرسل|ارسل|انشر|نشر|شارك|مشاركة|احجز|حجز|اطلب|طلب|سجل|تسجيل|قبول|اقبل|وافق)/i;
const RISKY_INTENTS = ['pay', 'order', 'buy', 'checkout', 'purchase', 'confirm', 'delete', 'remove', 'transfer', 'subscribe', 'send', 'submit', 'publish', 'post', 'share', 'follow', 'book', 'reserve'];

function clickRisk(args = {}) {
  const intent = String(args.intent || '').toLowerCase();
  if (RISKY_INTENTS.includes(intent)) return 3;
  const target = [args.text, args.name, args.selector].filter(Boolean).join(' ');
  if (PAY_INTENT.test(target)) return 3;
  return 1;
}

const SECRET_FIELD = /(pass|pwd|otp|pin|code|secret|token|one-?time|باسورد|باسوورد|كلمة\s*السر|كلمة\s*المرور|الرمز|رمز|كود)/i;

function typeRisk(args = {}) {
  if (args.submit === true) return 3;
  const intent = String(args.intent || '').toLowerCase();
  if (RISKY_INTENTS.includes(intent)) return 3;
  // كتابة في خانة سرية = إدخال بيانات دخول، ودي خطر 2 مش 1
  const hint = [args.placeholder, args.name, args.selector, args.role].filter(Boolean).join(' ');
  if (SECRET_FIELD.test(hint)) return 2;
  return 1;
}

// فورم بيدوس زرار «ادفع» أو «احجز» مش «تعبئة فورم»: الفعل اللي بيحصل في الآخر
// هو اللي بيحدد الخطر. قبل كده الأداة كانت خطر ٢ دايمًا، فالموافقة كانت بتتطلب
// على «هكتب في الخانات» بينما اللي بيتنفذ دفع — أو بتعدي من غير سؤال لو
// التصريح ٢. الضغط نفسه في click بيتحقق من اسم العنصر، والفورم لازم يعمل زيه.
function fillFormRisk(args = {}) {
  const intent = String(args.intent || '').toLowerCase();
  if (RISKY_INTENTS.includes(intent)) return 3;
  const target = [args.submit_text, args.submit_role, args.submit_selector].filter(Boolean).join(' ');
  if (target && PAY_INTENT.test(target)) return 3;
  if (args.submit === true) return 3;
  return 2;
}

function openRisk(args = {}) {
  const url = String(args.url || '');
  if (/(checkout|payment|\/pay\b|purchase|cart\/checkout)/i.test(url)) return 3;
  return 1;
}

async function click(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const found = await nav.findLocator(page, args, ctx.config.browser.timeoutMs);
    if (!found.locator) {
      let tree = [];
      try { tree = await nav.snapshot(page, ctx.config.browser.tree); } catch (_) {}
      return `مقدرتش ألاقي العنصر. المحاولات: ${(found.errors || []).join(' | ')}\n\n${nav.treeBlock(tree, 30)}\n\nجرّب واحد من الأرقام دي مع ref، أو خد screenshot.`;
    }
    const covered = await nav.coveredBy(page, found.locator);
    if (covered) {
      return `العنصر مغطى بـ«${covered}» (طبقة كوكيز/مودال). دوّر على زرار «أوافق/قبول/إغلاق» واضغطه الأول، وبعدها جرّب تاني.`;
    }
    // الخطر من العنصر نفسه، مش من كلام الموديل: اسمه ودوره، وفورم لو فيه.
    const target = await nav.describeTarget(found.locator);
    const elementRisk = (PAY_INTENT.test(target.name) || /(pay|order|delete|remove|checkout)/i.test(target.formAction || '')) ? 3 : 0;
    if (elementRisk >= 3 && Number(ctx.approvedRisk || 0) < 3) {
      return `العنصر اللي هضغطه اسمه «${target.name}» (${target.role}) — ده فعل حساس (دفع/حذف/تأكيد) ومحتاج موافقة. مش هضغطه من غير موافقة.`;
    }
    await found.locator.click({ timeout: Math.min(8000, ctx.config.browser.timeoutMs) });
    if (args.wait_ms) await page.waitForTimeout(Math.min(15000, args.wait_ms));
    const summary = await nav.pageSummary(page);
    const block = await nav.detectBlock(page);
    if (block.blocked) return `ضغطت (${found.via}) لكن الصفحة طلعت حماية: ${block.reason}. استخدم ask_user.`;
    return `ضغطت على العنصر (عن طريق ${found.via}).\nالرابط الحالي: ${summary.url}\nالعنوان: ${summary.title}\n\n${nav.fieldsBlock(summary.fields)}\n\n${truncate(summary.text.trim(), 1500)}`;
  } catch (err) {
    return `فشل الضغط: ${browserMissingMessage(err)}`;
  }
}

async function type(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const found = await nav.findLocator(page, args, ctx.config.browser.timeoutMs);
    if (!found.locator) {
      return `مقدرتش ألاقي خانة الكتابة. المحاولات: ${(found.errors || []).join(' | ')}`;
    }
    const value = String(args.value == null ? '' : args.value);
    // خانات الكود (رقم في كل خانة) ليها مسار لوحدها
    const looksCode = /^\s*\d{4,8}\s*$/.test(value);
    let res;
    if (looksCode && (await typing.codeBoxes(page, found.locator))) {
      res = await typing.fillCode(page, found.locator, value);
    } else {
      res = await typing.fillVerified(page, found.locator, value);
    }

    if (!res.ok) {
      const field = await typing.describeField(found.locator, args.field_index);
      const secret = await typing.isSensitiveField(found.locator);
      return typing.askMessage({
        field, value: secret ? '' : value, tries: res.attempts || [],
        reason: secret ? 'الخانة سرية فمش هطلب منك تكتب القيمة في الشات.' : ''
      });
    }

    if (args.submit) {
      await found.locator.press('Enter');
      await nav.settle(page);
      const blocked = await nav.detectBlock(page);
      if (blocked.blocked) return `كتبت ودست Enter، بس الصفحة اللي طلعت فيها تحقق بشري (${blocked.reason}). ممنوع أحاول أعديه — استخدم ask_user.`;
    }
    const summary = await nav.pageSummary(page);
    const code = res.boxes ? String((res.values || []).join('')) : null;
    const how = res.boxes ? ` — ${res.boxes} خانات كود، اتكتب رقم في كل خانة (${res.via})` : '';
    // خانة سرية (باسورد/PIN/كود): بنأكد إن الكتابة حصلت من غير ما نطبع القيمة
    const sensitive = await typing.isSensitiveField(found.locator);
    const checked = sensitive
      ? 'واتأكدت إن القيمة اتكتبت (مخفية — خانة سرية، مش هطبعها)'
      : code !== null
        ? `واتأكدت إن الخانات فيها الكود: "${code}"`
        : `واتأكدت إن القيمة موجودة: "${typing.valueForAsk(res.value, 'text')}"`;
    return `كتبت في الخانة (${found.via}${how}) ${checked}${args.submit ? ' ودست Enter' : ''}.\nالرابط الحالي: ${summary.url}\n\n${nav.fieldsBlock(summary.fields)}\n\n${truncate(summary.text.trim(), 1200)}`;
  } catch (err) {
    return `فشل الكتابة: ${browserMissingMessage(err)}`;
  }
}

// لقطة الشاشة الحالية للموديل: من غير full_page (الصفحة كلها بتاكل توكنات)،
// ومصغّرة. بترجع null بهدوء لو حصلت مشكلة — الصورة للموديل رفاهية، مش شرط.
async function captureForModel(session, ctx) {
  const vision = ctx.config.vision || {};
  if (vision.enabled === false) return null;
  try {
    const buffer = await session.page.screenshot({ fullPage: false });
    const shot = await imageLib.toModelDataUri(session.context, buffer, vision);
    if (!shot) return null;
    return { dataUri: shot.uri, mediaType: 'image/jpeg', width: shot.width, height: shot.height };
  } catch (err) {
    if (ctx.logger) ctx.logger.debug('browser: صورة الموديل فشلت — ' + ((err && err.message) || err));
    return null;
  }
}

async function screenshot(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const file = path.join(ctx.config.storage.output, `screenshot-${Date.now()}.png`);
    await session.page.screenshot({ path: file, fullPage: !!args.full_page });
    const summary = await nav.pageSummary(session.page);
    const out = { text: `أخدت صورة للصفحة: ${summary.title} (${summary.url})`, photos: [file] };
    // نفس الصفحة، لقطة تانية مصغّرة، بتروح للموديل مع النص
    if (args.send_to_model !== false) {
      const img = await captureForModel(session, ctx);
      if (img) {
        out.images = [img];
        out.text += '\nصورة الصفحة الحالية مرفقة ليك، شوفها مع شجرة العناصر قبل ما تقرر.';
      }
    }
    return out;
  } catch (err) {
    return `فشل التصوير: ${browserMissingMessage(err)}`;
  }
}

async function readPage(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    // الشات اللي مفتحش حاجة لسه: بنقولها صريح بدل ما نقرا صفحة فاضية
    // وندي الموديل انطباع إن الصفحة بيضاء. والمهم: مش بنقرا صفحة شات تاني.
    const where = (() => { try { return session.page.url(); } catch (_) { return ''; } })();
    if (!where || where === 'about:blank') {
      return 'مفيش صفحة مفتوحة في الشات ده. لو عايز تقرا موقع، افتحه الأول بـbrowser_open.';
    }
    const summary = await nav.pageSummary(session.page);
    const block = await nav.detectBlock(session.page);
    const head = `الرابط: ${summary.url}\nالعنوان: ${summary.title}`;
    if (block.blocked) return `${head}\n\n⛔ ${block.reason}. استخدم ask_user.`;
    let tree = [];
    try { tree = await nav.snapshot(session.page); } catch (_) {}
    const body = `${head}\n\n${nav.treeBlock(tree, 60)}\n\n${nav.fieldsBlock(summary.fields)}\n\n${truncate(summary.text.trim(), args.max_chars || 5000)}`;
    if (!args.image) return body;
    const img = await captureForModel(session, ctx);
    if (!img) return body + '\n\n(الصورة مش مرفقة، اشتغل على النص والشجرة)';
    return { text: body + '\n\nصورة الصفحة الحالية مرفقة ليك.', images: [img] };
  } catch (err) {
    return `فشل القراءة: ${browserMissingMessage(err)}`;
  }
}

// بتملا فورم كامل (زي تسجيل الدخول) في خطوة واحدة، وبتدوس الزرار اللي انت تحدده.
// أحسن من سلسلة browser_type واحدة ورا التانية لأن كل خطوة بتعيد قراءة الصفحة
// والترقيم بيتغير لو الصفحة اتحدثت في النص.
async function fillForm(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    await nav.listFields(page); // بيرقّم الخانات من جديد قبل ما نكتب

    const notes = [];
    const failed = [];
    let lastLocator = null;
    for (const f of args.fields || []) {
      const found = await nav.findLocator(page, {
        fieldIndex: f.index,
        placeholder: f.placeholder,
        selector: f.selector
      }, ctx.config.browser.timeoutMs);
      if (!found.locator) {
        notes.push('خانة ' + (f.index !== undefined ? f.index : '?') + ': مش لاقيتها (' + ((found.errors || []).join(' | ')) + ')');
        continue;
      }
      const value = String(f.value == null ? '' : f.value);
      const res = await typing.fillVerified(page, found.locator, value);
      if (!res.ok) {
        const field = await typing.describeField(found.locator, f.index);
        failed.push({ field, value, attempts: res.attempts || [] });
        notes.push('خانة ' + (f.index !== undefined ? f.index : '?') + ': الموقع رفض الكتابة فيها (' + field.label + ')');
        continue;
      }
      notes.push('خانة ' + (f.index !== undefined ? f.index : '?') + ': اتكتبت واتأكدت (' + res.via + ')');
      lastLocator = found.locator;
    }

    // لو خانة رفضت، مبنبعتش الفورم. بنسأله هو، وبنقول له بالظبط إيه يتكتب فين.
    if (failed.length) {
      return notes.join('\n') + '\n\n' + failed.map((f) => typing.askMessage({ field: f.field, value: f.value, tries: f.attempts })).join('\n\n');
    }

    let submitted = false;
    if (args.submit_text || args.submit_role || args.submit_selector) {
      // نفس حكم البوابة عند التنفيذ: دوس زرار دفع من غير موافقة خطر ٣ ميحصلش،
      // حتى لو الأداة اتنادت من مسار تاني.
      if (fillFormRisk(args) >= 3 && Number(ctx.approvedRisk || 0) < 3) {
        return notes.join('\n') + '\n\nالعنصر اللي هدوسه «' + String(args.submit_text || args.submit_role || args.submit_selector).slice(0, 80)
          + '» — ده فعل لا رجعة فيه (دفع/حجز/تأكيد) ومحتاج موافقة. مش هدوسه من غير موافقة.';
      }
      const btn = await nav.findLocator(page, {
        text: args.submit_text,
        role: args.submit_role,
        selector: args.submit_selector
      }, ctx.config.browser.timeoutMs);
      if (btn.locator) {
        await btn.locator.click({ timeout: ctx.config.browser.timeoutMs });
        submitted = true;
        notes.push('دست على ' + (args.submit_text || args.submit_role || args.submit_selector));
      } else {
        notes.push('مقدرتش ألاقي زرار الإرسال: ' + ((btn.errors || []).join(' | ')));
      }
    }
    if (!submitted && args.submit && lastLocator) {
      await lastLocator.press('Enter');
      submitted = true;
      notes.push('دست Enter في آخر خانة');
    }
    if (submitted) await nav.settle(page, 1500);

    const summary = await nav.pageSummary(page);
    const block = await nav.detectBlock(page);
    if (block.blocked) return notes.join('\n') + '\n\n⛔ ' + block.reason + '. استخدم ask_user.';
    return notes.join('\n') + '\n\nالرابط الحالي: ' + summary.url + '\nالعنوان: ' + summary.title +
      '\n\n' + nav.fieldsBlock(summary.fields) + '\n\n' + truncate(summary.text.trim(), 1500);
  } catch (err) {
    return 'فشل تعبئة الفورم: ' + browserMissingMessage(err);
  }
}

// قفل متصفح الشات ده بس. تابات الشاتات التانية بتفضل زي ما هي — البروفايل
// واحد، بس اللي بيتقفل هو صفحات الشات اللي طلب.
async function closeBrowser(args, ctx) {
  try {
    const scope = assertSessionArg(args, ctx);
    const done = await manager.closeSession(scope);
    return done ? 'قفلت متصفح الشات ده. الشاتات التانية زي ما هي.' : 'مفيش صفحة مفتوحة في الشات ده.';
  } catch (err) {
    return `فشل القفل: ${browserMissingMessage(err)}`;
  }
}

// استنى لحد ما حاجة تحصل في الصفحة. بيمنع فشل "قريت الصفحة قبل ما تترسم".
async function waitFor(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const timeoutMs = Math.min(60000, Math.max(500, Number(args.timeout_ms) || 15000));
    const cond = {
      text: args.text,
      text_absent: args.text_absent,
      selector: args.selector,
      url_contains: args.url_contains,
      load: args.load
    };
    if (!cond.text && !cond.text_absent && !cond.selector && !cond.url_contains && !cond.load) {
      return 'لازم تحدد تستنى إيه: text أو text_absent أو selector أو url_contains أو load.';
    }
    const res = await dom.waitFor(page, cond, timeoutMs);
    const ev = await dom.evidence(page, 400);
    if (res.ok) {
      return `وصل بعد ${res.elapsedMs} مللي. الشرط اتحقق:\n` +
        res.checks.map((c) => `- ✅ ${c.name}`).join('\n') +
        `\nالرابط: ${ev.url}\nالعنوان: ${ev.title}`;
    }
    return `استنيت ${res.elapsedMs} مللي ومحصلش:\n` +
      (res.checks.length ? res.checks.map((c) => `- ❌ ${c.name}`).join('\n') : `- ${res.reason || 'مفيش شرط'}`) +
      `\nاللي في الصفحة دلوقتي: ${ev.title} (${ev.url})\n${ev.text}\n` +
      'متقولش إن العملية نجحت. جرّب browser_read أو browser_snapshot، أو اسأل صاحبك.';
  } catch (err) {
    return `فشل الانتظار: ${browserMissingMessage(err)}`;
  }
}

// تحقق من حالة الصفحة. ده اللي بيتبني عليه "نجح" — مش إحساس الموديل.
async function expect(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const timeoutMs = Math.min(15000, Math.max(0, Number(args.timeout_ms) || 0));
    const cond = {
      text: args.text,
      text_absent: args.text_absent,
      selector: args.selector,
      selector_absent: args.selector_absent,
      url_contains: args.url_contains,
      url_matches: args.url_matches,
      input_value: args.input_value
    };
    if (!Object.values(cond).some((v) => v !== undefined && v !== null)) {
      return 'لازم تحدد تتحقق من إيه: text أو text_absent أو selector أو selector_absent أو url_contains أو url_matches أو input_value.';
    }
    if (timeoutMs > 0) await dom.waitFor(page, cond, timeoutMs);
    const res = await dom.checkCondition(page, cond);
    const ev = await dom.evidence(page, 400);
    const head = res.pass ? '✅ اتحقق' : '❌ مش متحقق';
    const lines = res.checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}${c.actual !== undefined ? ` (القيمة الفعلية: "${c.actual}")` : ''}`);
    const tail = res.pass
      ? 'الدليل ده هو اللي تبنى عليه كلامك. اقتبس منه في ردك.'
      : 'متقولش إن العملية نجحت. اقرا الصفحة تاني، استنى شوية، أو اسأل صاحبك.';
    return `${head}:\n${lines.join('\n')}\n\nالدليل: الرابط ${ev.url} — العنوان "${ev.title}"\n${ev.text}\n\n${tail}`;
  } catch (err) {
    return `فشل التحقق: ${browserMissingMessage(err)}`;
  }
}

// استخراج منظم: صفوف من حاوية متكررة، أو قيم محددة من الصفحة
async function extractRows(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    if (!Array.isArray(args.fields) || !args.fields.length) {
      return 'لازم تحدد fields: قايمة فيها name و selector لكل حاجة عايزها.';
    }
    if (args.wait_ms) await page.waitForTimeout(Math.min(15000, args.wait_ms));
    const rows = await dom.extract(page, {
      container: args.container || null,
      fields: args.fields.map((f) => ({ name: String(f.name), selector: f.selector, attribute: f.attribute || 'text' })),
      limit: Math.min(50, Math.max(1, Number(args.limit) || 20))
    });
    if (!rows.length) {
      const ev = await dom.evidence(page, 300);
      return `مفيش صفوف. الحاوية "${args.container || '(الصفحة كلها)'}" مش موجودة أو فاضية.\nالرابط: ${ev.url}\n${ev.text}`;
    }
    const lines = rows.map((row, i) => {
      const bits = Object.entries(row).map(([k, v]) => `${k}=${v == null ? '' : v}`);
      return `${i + 1}. ${bits.join(' | ')}`;
    });
    return `استخرجت ${rows.length} صف من ${args.container || 'الصفحة'}:\n${lines.join('\n')}`;
  } catch (err) {
    return `فشل الاستخراج: ${browserMissingMessage(err)}`;
  }
}

// اختيار قيمة من قائمة منسدلة (select حقيقي أو قائمة مخصصة)
async function selectOption(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const found = await nav.findLocator(page, {
      selector: args.selector,
      fieldIndex: args.field_index,
      placeholder: args.placeholder,
      ref: args.ref,
      role: args.role,
      name: args.name,
      text: args.text
    }, ctx.config.browser.timeoutMs);
    if (!found.locator) {
      let tree = [];
      try { tree = await nav.snapshot(page, ctx.config.browser.tree); } catch (_) {}
      return `مقدرتش ألاقي القائمة. المحاولات: ${(found.errors || []).join(' | ')}\n\n${nav.treeBlock(tree, 30)}`;
    }
    if (!args.value && !args.option_text) return 'لازم تحدد value أو option_text.';
    const res = await dom.choose(page, found, { value: args.value, optionText: args.option_text }, ctx.config.browser.timeoutMs);
    if (!res.ok) return `فشل الاختيار: ${res.error}`;
    await nav.settle(page, 800);
    const ev = await dom.evidence(page, 300);
    return `اخترت "${args.option_text || args.value}" (عن طريق ${res.via}).\n` +
      `القيمة اللي في القائمة دلوقتي: ${res.readback == null ? '(مش مقروءة)' : res.readback}\n` +
      `الرابط: ${ev.url}\n\n${ev.text}`;
  } catch (err) {
    return `فشل الاختيار: ${browserMissingMessage(err)}`;
  }
}

// رفع ملف على خانة ملفات. الملفات من مجلد المخرجات بس.
async function uploadFile(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const paths = Array.isArray(args.paths) ? args.paths : [];
    if (!paths.length) return 'لازم تحدد paths: مسار ملف واحد على الأقل من مجلد المخرجات.';
    const fs = require('fs');
    const path = require('path');
    const safe = [];
    for (const p of paths) {
      let full;
      try {
        // resolveSafe بيمنع أي مسار برّه مجلد المخرجات
        const rel = path.isAbsolute(String(p)) ? path.relative(ctx.config.storage.output, String(p)) : String(p);
        full = resolveSafe(ctx.config.storage.output, rel);
      } catch (err) {
        return `مرفوض: ${p} — ${err.message}. الرفع مسموح بملفات مجلد المخرجات بس.`;
      }
      if (!fs.existsSync(full)) return `الملف مش موجود في مجلد المخرجات: ${p}`;
      safe.push(full);
    }
    const found = await nav.findLocator(page, {
      selector: args.selector,
      fieldIndex: args.field_index,
      placeholder: args.placeholder,
      ref: args.ref
    }, ctx.config.browser.timeoutMs);
    if (!found.locator) return `مقدرتش ألاقي خانة الملفات. المحاولات: ${(found.errors || []).join(' | ')}`;
    await dom.upload(found.locator, safe, ctx.config.browser.timeoutMs);
    const ev = await dom.evidence(page, 200);
    return `رفعت ${safe.length} ملف: ${safe.map((p) => path.basename(p)).join(', ')}.\nالرابط: ${ev.url}\n${ev.text}`;
  } catch (err) {
    return `فشل الرفع: ${browserMissingMessage(err)}`;
  }
}

// سكرول: لتحت/لفوق، أو لحد عنصر. الصفحات اللي بتحمّل وهي بتنزل محتاجة ده.
async function scrollPage(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    const page = session.page;
    const res = await dom.scroll(page, {
      direction: args.direction || 'down',
      amount: Number(args.amount) || 0,
      toSelector: args.selector || null,
      times: Number(args.times) || 1
    });
    if (!res.ok) return `فشل السكرول: ${res.error}`;
    const ev = await dom.evidence(page, 400);
    const grew = res.after.height > res.before.height;
    return `سكرول ${args.direction || 'down'}${args.selector ? ` لحد ${args.selector}` : ''}.\n` +
      `الموضع: ${res.after.y} من ${res.after.height} (شاشة ${res.after.viewport})${res.atBottom ? ' — وصلت آخر الصفحة' : ''}` +
      `${grew ? `\nالصفحة طالت (${res.before.height} → ${res.after.height}) يعني حمّلت محتوى جديد` : ''}\n` +
      `الرابط: ${ev.url}\n\n${ev.text}`;
  } catch (err) {
    return `فشل السكرول: ${browserMissingMessage(err)}`;
  }
}

// التابات: تسجيل الدخول والدفع بيفتحوا تاب جديد
async function tabs(args, ctx) {
  try {
    const session = await sessionFor(args, ctx);
    // تابات الشات ده بس. تابات الشاتات التانية مش بتظهر هنا، ومش بتتقفل من هنا.
    const list = manager.pagesOf(session.scope);
    const action = args.action || 'list';
    const activeIndex = Math.max(0, list.indexOf(session.page));

    if (action === 'list') {
      const lines = [];
      for (let i = 0; i < list.length; i++) {
        let title = '';
        try { title = await list[i].title(); } catch (_) {}
        lines.push(`${i === activeIndex ? '▶' : ' '} [${i}] ${list[i].url()} — ${title}`);
      }
      return `التابات (${list.length}):\n${lines.join('\n')}\n\nالتاب النشط هو اللي عليه ▶. استخدم browser_tabs مع action=switch و index.`;
    }

    if (action === 'switch') {
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
        return `رقم التاب غلط. المتاح من 0 لـ${list.length - 1}.`;
      }
      manager.setActive(session.scope, list[idx]);
      session.page = list[idx];
      try { await session.page.bringToFront(); } catch (_) {}
      const ev = await dom.evidence(session.page, 300);
      return `بقيت على التاب [${idx}]: ${ev.title} (${ev.url})\n\n${ev.text}`;
    }

    if (action === 'close') {
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
        return `رقم التاب غلط. المتاح من 0 لـ${list.length - 1}.`;
      }
      if (list.length === 1) return 'مينفعش أقفل آخر تاب. لو عايز تقفل المتصفح استخدم browser_close.';
      try { await list[idx].close(); } catch (err) { return `مقدرتش أقفل التاب: ${err.message}`; }
      const left = manager.pagesOf(session.scope);
      if (!left.includes(session.page)) session.page = left[left.length - 1] || session.page;
      const ev = await dom.evidence(session.page, 200);
      return `قفلت التاب [${idx}]. فاضل ${left.length} تاب. النشط دلوقتي: ${ev.url}`;
    }

    return 'action لازم تكون list أو switch أو close.';
  } catch (err) {
    return `فشل التعامل مع التابات: ${browserMissingMessage(err)}`;
  }
}

const baseProps = {
  session: { type: 'string', description: 'سيبه فاضي. المتصفح تابع للشات اللي إنت فيه، واسم جلسة تانية بيترفض.', maxLength: 60 }
};

const lock = require('../browser/lock');

module.exports = [
  {
    riskFor: openRisk,
    name: 'browser_open',
    description: 'فتح رابط في متصفح حقيقي وقراءة الصفحة: نصها، والعناصر اللي بتتداس، وخانات الإدخال. ابدأ بيها أي شغل على موقع، وخصوصًا لو read_url رجّع فاضي أو الصفحة محتاجة جافاسكريبت. بتحتفظ بالجلسة وبتسجيل الدخول بين النداءات.\nبيرجّع: نص الصفحة + العناصر بأرقام ref + خانات الإدخال بأرقام.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 2000, description: 'الرابط' },
        session: baseProps.session,
        wait_ms: { type: 'integer', minimum: 0, maximum: 15000, description: 'انتظار إضافي بعد التحميل' },
        max_chars: { type: 'integer', minimum: 500, maximum: 12000, description: 'أقصى حروف من نص الصفحة' }
      },
      required: ['url']
    },
    handler: openUrl
  },
  {
    riskFor: clickRisk,
    name: 'browser_click',
    description: 'ضغط على زرار أو لينك أو أيقونة في الصفحة المفتوحة، بالرقم اللي شفته في browser_read أو browser_snapshot أو بنصه الظاهر. للكتابة في خانة استخدم browser_type، ولفورم كامل browser_fill_form.\nبعد الضغط استخدم browser_wait_for أو browser_expect قبل ما تقول إن حاجة حصلت.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', maxLength: 8, acceptsNumber: true, description: 'رقم العنصر من browser_snapshot أو من قائمة العناصر في browser_open' },
        selector: { type: 'string', maxLength: 300, description: 'CSS selector (اختياري)' },
        role: { type: 'string', maxLength: 40, description: 'دور العنصر: button, link, textbox…' },
        name: { type: 'string', maxLength: 200, description: 'الاسم المرئي للعنصر مع role' },
        intent: { type: 'string', maxLength: 40, description: 'اللي الضغطة بتعمله: pay/order/buy/confirm/delete/transfer أو read/navigate. لو الفعل بيدفع أو بيأكد أو بيحذف، لازم تقولها.' },
        text: { type: 'string', maxLength: 200, description: 'النص الظاهر على العنصر' },
        session: baseProps.session,
        wait_ms: { type: 'integer', minimum: 0, maximum: 15000, description: 'انتظار إضافي بعد الضغط بالمللي' }
      },
      required: []
    },
    handler: click
  },
  {
    riskFor: typeRisk,
    name: 'browser_type',
    description: 'كتابة نص في خانة واحدة في الصفحة المفتوحة، مع Enter لو عايز. لخانة واحدة بس: لو الفورم فيه كذا خانة استخدم browser_fill_form، ولو قايمة منسدلة browser_select.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        value: { type: 'string', maxLength: 2000, description: 'النص اللي هيتكتب' },
        ref: { type: 'string', maxLength: 8, acceptsNumber: true, description: 'رقم العنصر من الشجرة' },
        field_index: { type: 'integer', minimum: 0, maximum: 200, description: 'رقم خانة الإدخال من قائمة الخانات' },
        placeholder: { type: 'string', maxLength: 200, description: 'النص اللي جوه الخانة (بديل لرقم الخانة)' },
        selector: { type: 'string', maxLength: 300, description: 'CSS selector للخانة (بديل لرقم الخانة)' },
        role: { type: 'string', maxLength: 40, description: 'دور العنصر: textbox أو searchbox…' },
        name: { type: 'string', maxLength: 200, description: 'الاسم المرئي للعنصر مع role' },
        text: { type: 'string', maxLength: 200, description: 'النص الظاهر على الخانة' },
        submit: { type: 'boolean', description: 'يدوس Enter بعد الكتابة' },
        session: baseProps.session
      },
      required: ['value']
    },
    handler: type
  },
  {
    riskFor: fillFormRisk,
    name: 'browser_fill_form',
    description: 'تعبئة فورم كامل مرة واحدة (دخول، بحث، أي فورم) بأرقام الخانات اللي شفتها في browser_read، وضغط زرار الإرسال. استخدمها بدل سلسلة browser_type متكررة.',
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          description: 'الخانات والقيم',
          items: {
            type: 'object',
            properties: {
              index: { type: 'integer', minimum: 0, maximum: 200, description: 'رقم الخانة من browser_read' },
              value: { type: 'string', maxLength: 2000 },
              placeholder: { type: 'string', maxLength: 200 },
              selector: { type: 'string', maxLength: 300 }
            },
            required: ['value']
          }
        },
        submit_text: { type: 'string', maxLength: 200, description: 'نص زرار الإرسال زي "سجل دخول"' },
        submit_role: { type: 'string', maxLength: 40, description: 'أو دوره زي button' },
        submit_selector: { type: 'string', maxLength: 300, description: 'CSS selector لزرار الإرسال (بديل عن النص والدور)' },
        submit: { type: 'boolean', description: 'يدوس Enter في آخر خانة لو مفيش زرار' },
        session: baseProps.session
      },
      required: ['fields']
    },
    handler: fillForm
  },
  {
    name: 'browser_screenshot',
    description: 'تصوير الصفحة الحالية كصورة: بتوصل لصاحبك على تليجرام وبتوصلك انت كمان تشوفها. استخدمها لما الشكل هو المهم (تصميم، كابتشا، ترتيب عناصر) أو لما النص والشجرة مش كفاية.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        full_page: { type: 'boolean', description: 'الصفحة كلها مش الشاشة بس' },
        send_to_model: { type: 'boolean', description: 'تبعت الصورة للموديل كمان (افتراضي آه). false = لصاحبك بس' },
        session: baseProps.session
      },
      required: []
    },
    handler: screenshot
  },
  {
    name: 'browser_read',
    description: 'قراءة الصفحة المفتوحة دلوقتي من غير تنقل: نصها، شجرة العناصر، وخانات الإدخال بأرقام. ده اللي بتاخد منه أرقام ref للضغط والكتابة. لو الشكل نفسه مهم ابعت image=true.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        session: baseProps.session,
        image: { type: 'boolean', description: 'تبعت صورة الصفحة للموديل مع النص (مفيدة لما الشكل هو المهم)' },
        max_chars: { type: 'integer', minimum: 500, maximum: 20000, description: 'أقصى حروف من نص الصفحة (افتراضي كله)' }
      },
      required: []
    },
    handler: readPage
  },
  {
    name: 'browser_snapshot',
    description: 'شجرة كل حاجة بتتداس في الصفحة (زرار، لينك، أيقونة) بأرقام ref وأسماء. استخدمها لما browser_read ما لاقاش اللي بتدور عليه بالكلام، زي أيقونة دخول من غير نص.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 10, maximum: 200, description: 'أقصى عدد عناصر' },
        session: baseProps.session
      },
      required: []
    },
    handler: async (args, ctx) => {
      try {
        const session = await sessionFor(args, ctx);
        const items = await nav.snapshot(session.page, ctx.config.browser.tree);
        const summary = await nav.pageSummary(session.page);
        return 'الرابط: ' + summary.url + '\n\n' + nav.treeBlock(items, args.limit || 80) +
          '\n\n' + nav.fieldsBlock(summary.fields);
      } catch (err) {
        return 'فشل قراءة الشجرة: ' + browserMissingMessage(err);
      }
    }
  },
  {
    name: 'browser_wait_for',
    description: 'استنى لحد ما حاجة تحصل في الصفحة: نص يظهر أو يختفي، عنصر يبقى موجود، الرابط يتغير، أو التحميل يخلص. استخدمه بعد أي ضغطة أو تنقل بدل ما تقرا الصفحة بسرعة وتفتكر إنها فاضية. للتحقق اللي بيرجع دليل استخدم browser_expect.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 300, description: 'النص اللي مستني يظهر' },
        text_absent: { type: 'string', maxLength: 300, description: 'النص اللي مستني يختفي' },
        selector: { type: 'string', maxLength: 300, description: 'CSS selector للعنصر اللي مستني يظهر' },
        url_contains: { type: 'string', maxLength: 300, description: 'جزء من الرابط مستني يظهر' },
        load: { type: 'string', maxLength: 20, description: 'load أو networkidle أو domcontentloaded' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 60000, description: 'أقصى وقت انتظار بالمللي (افتراضي 15000)' },
        session: baseProps.session
      },
      required: []
    },
    handler: waitFor
  },
  {
    name: 'browser_expect',
    description: 'يتأكد إن حاجة في الصفحة بقت كده فعلًا ويرجّع الدليل اللي شافه. لازم تستخدمه قبل ما تقول إن خطوة نجحت أو حاجة اتسجلت: الكلام اللي بتقوله لازم ييجي من هنا، مش من الضغطة.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 300, description: 'نص لازم يكون موجود' },
        text_absent: { type: 'string', maxLength: 300, description: 'نص لازم يكون مش موجود' },
        selector: { type: 'string', maxLength: 300, description: 'عنصر لازم يكون موجود' },
        selector_absent: { type: 'string', maxLength: 300, description: 'عنصر لازم يكون مش موجود' },
        url_contains: { type: 'string', maxLength: 300, description: 'جزء من الرابط' },
        url_matches: { type: 'string', maxLength: 300, description: 'نمط regex للرابط' },
        input_value: {
          type: 'object',
          description: 'قيمة خانة إدخال',
          properties: {
            selector: { type: 'string', maxLength: 300 },
            field_index: { type: 'integer', minimum: 0, maximum: 200 },
            placeholder: { type: 'string', maxLength: 200 },
            equals: { type: 'string', maxLength: 500 },
            contains: { type: 'string', maxLength: 500 }
          },
          required: []
        },
        timeout_ms: { type: 'integer', minimum: 0, maximum: 15000, description: 'استنى لحد الوقت ده قبل الفحص (افتراضي 0)' },
        session: baseProps.session
      },
      required: []
    },
    handler: expect
  },
  {
    name: 'browser_extract',
    description: 'استخراج صفوف من صفحة فيها عناصر متكررة (كروت إعلانات، نتايج بحث، جداول): حدد الحاوية والحقول وارجعلك قايمة. استخدمها بدل browser_read لما عايز قايمة أو أسعار، مش نص الصفحة كله.',
    risk: 0,
    parameters: {
      type: 'object',
      properties: {
        container: { type: 'string', maxLength: 300, description: 'CSS selector للحاوية المتكررة (سيبه فاضي لو بتاخد قيم من صفحة واحدة)' },
        fields: {
          type: 'array',
          maxItems: 20,
          description: 'الحقول: name و selector، و attribute لو عايز href أو src بدل النص'
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'أقصى عدد صفوف (افتراضي 20)' },
        wait_ms: { type: 'integer', minimum: 0, maximum: 15000, description: 'استنى قبل الاستخراج (للمواقع اللي بتحمّل ببطء)' },
        session: baseProps.session
      },
      required: ['fields']
    },
    handler: extractRows
  },
  {
    name: 'browser_select',
    description: 'اختيار قيمة من قائمة منسدلة (select أو قايمة مخصصة) بالنص الظاهر أو القيمة، وبيرجّع اللي اتثبت فعلًا. للكتابة في خانة نص استخدم browser_type.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', maxLength: 300, description: 'CSS selector للقائمة' },
        field_index: { type: 'integer', minimum: 0, maximum: 200, description: 'رقم الخانة من browser_read' },
        placeholder: { type: 'string', maxLength: 200, description: 'النص اللي جوه القايمة (بديل عن رقم الخانة)' },
        ref: { type: 'string', maxLength: 8, acceptsNumber: true, description: 'رقم القايمة من browser_read' },
        role: { type: 'string', maxLength: 40, description: 'دور العنصر: combobox أو listbox' },
        name: { type: 'string', maxLength: 200, description: 'الاسم المرئي للقايمة مع role' },
        text: { type: 'string', maxLength: 200, description: 'النص الظاهر على القايمة' },
        value: { type: 'string', maxLength: 200, description: 'قيمة الخيار (value)' },
        option_text: { type: 'string', maxLength: 200, description: 'النص الظاهر للخيار' },
        session: baseProps.session
      },
      required: []
    },
    handler: selectOption
  },
  {
    name: 'browser_upload',
    description: 'رفع ملف على خانة ملفات في الصفحة. الملف لازم يكون في مجلد المخرجات (اللي بتكتب فيه بـwrite_file أو اللي صاحبك بعته).',
    risk: 2,
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', maxItems: 5, description: 'مسارات الملفات (اسم الملف في مجلد المخرجات أو مساره الكامل)' },
        selector: { type: 'string', maxLength: 300, description: 'CSS selector لخانة الملفات' },
        field_index: { type: 'integer', minimum: 0, maximum: 200, description: 'رقم خانة الملفات من browser_read' },
        placeholder: { type: 'string', maxLength: 200, description: 'النص اللي جوه خانة الملفات' },
        ref: { type: 'string', maxLength: 8, acceptsNumber: true, description: 'رقم خانة الملفات من browser_read أو browser_snapshot' },
        session: baseProps.session
      },
      required: ['paths']
    },
    handler: uploadFile
  },
  {
    name: 'browser_scroll',
    description: 'سكرول لتحت أو لفوق أو لحد عنصر. المواقع اللي بتحمّل محتوى وهي بتنزل (نتايج، تعليقات) مش هتشوف الباقي غير بالسكرول.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', maxLength: 10, description: 'down أو up (افتراضي down)' },
        amount: { type: 'integer', minimum: 0, maximum: 10000, description: 'عدد البكسلات (افتراضي قد الشاشة تقريبًا)' },
        times: { type: 'integer', minimum: 1, maximum: 10, description: 'عدد مرات السكرول' },
        selector: { type: 'string', maxLength: 300, description: 'سكرول لحد العنصر ده بدل المسافة' },
        session: baseProps.session
      },
      required: []
    },
    handler: scrollPage
  },
  {
    name: 'browser_tabs',
    description: 'التابات المفتوحة: اعرضها، بدّل بينها، أو اقفل واحدة. تسجيل الدخول والدفع بيفتحوا تاب جديد، فلو الصفحة اتغيرت فجأة اعرض التابات الأول.',
    risk: 1,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'switch', 'close'], description: 'list أو switch أو close' },
        index: { type: 'integer', minimum: 0, maximum: 20, description: 'رقم التاب (مع switch أو close)' },
        session: baseProps.session
      },
      required: ['action']
    },
    handler: tabs
  },
  {
    name: 'browser_close',
    description: 'قفل جلسة المتصفح وتحرير البروفايل. استخدمها في آخر الشغل على موقع، أو لو المتصفح اتهنج وقررت تبدأ من جديد.',
    risk: 0,
    parameters: { type: 'object', properties: { session: baseProps.session }, required: [] },
    handler: closeBrowser
  }
];
// كل أداة متصفح بتعدي من صف الشات: مهمتين في شات واحد مايقدروش يدوسوا
// ويقروا نفس الصفحة في نفس اللحظة. اللف بيحصل مرة واحدة عند التحميل،
// والهاندلر نفسه ما اتغيرش.

// أداة التنزيل: بعد اللف بتاع الصف، فبتاخد نفس الصف بتاع الشات زي أي أداة متصفح.
module.exports.push({
  name: 'browser_download',
  description: 'تنزيل ملف من المتصفح (PDF، صورة، zip، صوت) وحفظه وإرساله لصاحبك. استخدمها لما لينك التنزيل محتاج جلسة أو كوكيز، أو لما التنزيل بيبدأ بعد ضغطة زرار. لصفحة عادية استخدم read_url مع save.',
  risk: 1,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', minLength: 8, maxLength: 2000, description: 'رابط التنزيل المباشر (اختياري لو هتضغط على عنصر)' },
      ref: { type: 'string', maxLength: 8, acceptsNumber: true, description: 'رقم العنصر اللي بيبدأ التنزيل' },
      selector: { type: 'string', maxLength: 300, description: 'CSS selector للعنصر' },
      text: { type: 'string', maxLength: 200, description: 'النص الظاهر على العنصر' },
      filename: { type: 'string', maxLength: 120, description: 'اسم الملف بعد الحفظ' },
      session: baseProps.session
    },
    required: []
  },
  handler: browserDownload
});
module.exports = module.exports.map((tool) => (
  tool && typeof tool.handler === 'function' ? { ...tool, handler: lock.wrap(tool.handler) } : tool
));


