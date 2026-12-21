'use strict';
// تسجيل الدخول ببيانات محفوظة في .env.
// الباسورد مبيتبعتش للموديل ومبيتطبعش في اللوج ولا في الرد.
const manager = require('../browser/manager');
const typing = require('../browser/typing');

const USER_SELECTORS = [
  'input[type=tel]',
  'input[type=email]',
  'input[name*=user i]',
  'input[name*=phone i]',
  'input[id*=user i]',
  'input[type=text]'
];

// بيملا أول خانة بتطابق، وبيتأكد إن القيمة استقرت. المواقع اللي بترفض
// الكتابة الآلية (زي تيك توك) بتحتاج أحداث كيبورد حقيقية.
async function fillFirst(page, selectors, value) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if (await loc.count()) {
        const res = await typing.fillVerified(page, loc, value);
        if (res.ok) return { selector: sel, ok: true, via: res.via };
        return { selector: sel, ok: false, field: await typing.describeField(loc), attempts: res.attempts };
      }
    } catch (_) {}
  }
  return null;
}

// دخول تلقائي: بيتنادى من browser_open لما الصفحة تطلع فورم باسورد.
// مش بيعتمد على الموديل إنه يفتكر يستخدم أداة.
// فحص الأمان: الباسورد ميتكتبش غير في نطاق معروف ومحدد.
// بنشوف حاجتين: نطاق الصفحة اللي فوق، ونطاق الفورم نفسه (action) والنافذة اللي
// فيها الخانة. صفحة مزيّفة أو تحويل لنطاق تاني = مفيش تعبئة.
async function checkOrigin(page, allowedOrigins) {
  if (!allowedOrigins || !allowedOrigins.length) {
    return { ok: false, reason: 'مفيش نطاقات مسموحة في .env (LOGIN_ORIGINS). الدخول التلقائي مقفول.' };
  }
  let topOrigin = '';
  try { topOrigin = new URL(page.url()).origin; } catch (_) {}
  if (!topOrigin) return { ok: false, reason: 'مش قادر أقرا نطاق الصفحة.' };
  if (!allowedOrigins.includes(topOrigin)) {
    return { ok: false, reason: `النطاق ${topOrigin} مش في القايمة المسموحة. مش هكتب الباسورد فيه.` };
  }
  // الفورم نفسه: لو بيعمل submit على نطاق تاني، بنرفض.
  let formAction = '';
  try {
    formAction = await page.evaluate(() => {
      const el = document.querySelector('input[type=password]');
      const form = el && el.closest('form');
      return form ? String(form.action || '') : '';
    });
  } catch (_) {}
  if (formAction) {
    let actionOrigin = '';
    try { actionOrigin = new URL(formAction, page.url()).origin; } catch (_) {}
    if (actionOrigin && !allowedOrigins.includes(actionOrigin)) {
      return { ok: false, reason: `الفورم بيبعت على ${actionOrigin} ومش في القايمة. مش هكتب الباسورد.` };
    }
  }
  // الخانة جوه iframe؟ لازم نافذتها تكون من نفس النطاق المسموح.
  try {
    for (const frame of page.frames()) {
      let n = 0;
      try { n = await frame.locator('input[type=password]').count(); } catch (_) { continue; }
      if (!n) continue;
      let fo = '';
      try { fo = new URL(frame.url()).origin; } catch (_) {}
      if (fo && !allowedOrigins.includes(fo)) {
        return { ok: false, reason: `خانة الباسورد جوه إطار من ${fo} ومش في القايمة. مش هكتب الباسورد.` };
      }
      break;
    }
  } catch (_) {}
  return { ok: true, origin: topOrigin };
}

// قرار "نجح الدخول ولا لأ" من الدليل، مش من تغيّر الرابط:
// خانة باسورد لسه ظاهرة = لسه برّه. رسالة خطأ صريحة = فشل.
async function loginVerdict(page) {
  let passLeft = 0;
  try { passLeft = await page.locator('input[type=password]:visible').count(); } catch (_) {}
  let body = '';
  try { body = (await page.innerText('body')).slice(0, 4000); } catch (_) {}
  const badNews = /incorrect|invalid|wrong|غلط|غير صحيحة|حاول تاني|بيانات خطأ/i.test(body);
  return { ok: passLeft === 0 && !badNews, passLeft, badNews };
}

async function waitLoginVerdict(page, tries = 3) {
  let v = await loginVerdict(page);
  for (let i = 0; i < tries && !v.ok && !v.badNews; i++) {
    await page.waitForTimeout(1200);
    v = await loginVerdict(page);
  }
  return v;
}

async function autoLogin(page, ctx) {
  const creds = ctx.config.credentials || {};
  if (!creds.username || !creds.password) return { attempted: false, reason: 'مفيش بيانات محفوظة' };
  let hasPass = 0;
  try { hasPass = await page.locator('input[type=password]').count(); } catch (_) {}
  if (!hasPass) return { attempted: false };
  const gate = await checkOrigin(page, creds.origins);
  if (!gate.ok) return { attempted: false, refused: true, reason: gate.reason };
  const before = page.url();
  const userSel = await fillFirst(page, USER_SELECTORS, creds.username);
  if (!userSel) return { attempted: false, reason: 'مفيش خانة اسم مستخدم' };
  if (!userSel.ok) return { attempted: false, refusedField: userSel.field, reason: 'الموقع رفض الكتابة في خانة الاسم' };
  const passSel = await fillFirst(page, ['input[type=password]'], creds.password);
  if (!passSel) return { attempted: false, reason: 'مفيش خانة باسورد' };
  if (!passSel.ok) return { attempted: false, refusedField: passSel.field, reason: 'الموقع رفض الكتابة في خانة الباسورد' };
  const submit = page.locator('button[type=submit], input[type=submit], button:has-text("دخول"), button:has-text("Login"), button:has-text("Sign in")').first();
  try {
    if (await submit.count()) await submit.click({ timeout: 8000 });
    else await page.keyboard.press('Enter');
  } catch (_) {
    await page.keyboard.press('Enter').catch(() => {});
  }
  await page.waitForTimeout(1200);
  const verdict = await waitLoginVerdict(page);
  const after = page.url();
  return { attempted: true, ok: verdict.ok, before, after, stillLogin: !verdict.ok };
}

const siteLoginTool = {
  name: 'site_login',
  description: 'تسجيل الدخول في صفحة الدخول المفتوحة دلوقتي ببيانات صاحبك المحفوظة. استخدمها أول ما تشوف صفحة دخول، ومتسألوش عن الباسورد. لو مفيش بيانات محفوظة، الأداة بتقولك.',
  risk: 1,
  parameters: {
    type: 'object',
    properties: {
      session: { type: 'string', description: 'اسم جلسة المتصفح (اختياري)' }
    },
    required: []
  },
  async handler(args, ctx) {
    const creds = ctx.config.credentials || {};
    if (!creds.username || !creds.password) {
      return 'مفيش بيانات دخول محفوظة. صاحبك لازم يحطها في ملف .env: LOGIN_USERNAME و LOGIN_PASSWORD.';
    }
    let session;
    try {
      session = await manager.getSession(ctx.config, ctx.logger, args.session || ctx.config.browser.defaultSession);
    } catch (err) {
      return `المتصفح مش متاح: ${String(err.message || err)}`;
    }
    const page = session.page;
    const before = page.url();

    const gate = await checkOrigin(page, creds.origins);
    if (!gate.ok) return `مش هسجل دخول هنا: ${gate.reason}\nلو الموقع صح، ضيف نطاقه في .env في LOGIN_ORIGINS.`;

    const userSel = await fillFirst(page, USER_SELECTORS, creds.username);
    if (!userSel) return 'مفيش خانة اسم مستخدم في الصفحة دي. لو مش صفحة دخول، اقرا الصفحة بـbrowser_read.';
    if (!userSel.ok) return typing.askMessage({ field: userSel.field, value: creds.username, tries: userSel.attempts, reason: 'الموقع بيرفض الكتابة الآلية.' });
    const passSel = await fillFirst(page, ['input[type=password]'], creds.password);
    if (!passSel) return 'لقيت خانة الاسم بس مفيش خانة باسورد. الصفحة دي مش صفحة دخول عادية.';
    if (!passSel.ok) return typing.askMessage({ field: passSel.field, value: creds.password, tries: passSel.attempts, reason: 'الموقع بيرفض الكتابة الآلية.' });

    const submit = page.locator('button[type=submit], input[type=submit], button:has-text("دخول"), button:has-text("Login"), button:has-text("Sign in")').first();
    try {
      if (await submit.count()) await submit.click({ timeout: 8000 });
      else await page.keyboard.press('Enter');
    } catch (_) {
      await page.keyboard.press('Enter').catch(() => {});
    }
    await page.waitForTimeout(1200);

    const after = page.url();
    let title = '';
    try { title = await page.title(); } catch (_) {}
    let body = '';
    try { body = (await page.innerText('body')).replace(/\s+/g, ' '); } catch (_) {}
    const verdict = await waitLoginVerdict(page);
    if (ctx.cost) ctx.cost.record({ taskId: ctx.task.id, kind: 'login', model: 'site_login', requests: 1 });
    if (!verdict.ok) {
      const why = verdict.passLeft ? 'لسه فيه خانة باسورد ظاهرة' : 'الصفحة فيها رسالة خطأ';
      return `حاولت الدخول بس مش متأكد إنه نجح (${why}). ممكن البيانات غلط أو فيه تحقق زيادة. الرابط: ${after}`;
    }
    return `تم تسجيل الدخول. الرابط الحالي: ${after}\nالعنوان: ${title}\n\n${body.slice(0, 600)}`;
  }
};

module.exports = siteLoginTool;
module.exports.autoLogin = autoLogin;
module.exports.checkOrigin = checkOrigin;
module.exports.siteLoginTool = siteLoginTool;
