'use strict';
// ١٢) المتصفح: الحجب، الدليل اللي بترجعه الصفحة، الشروط، الكتابة، الصور،
// وخطر كل فعل في المتصفح. كل الصفحات هنا كائنات وهمية — مفيش كروم حقيقي.
const { test, buildBot, toolCtx, assert } = require('./harness');
const nav = require('../../src/browser/navigation');
const dom = require('../../src/browser/dom');
const typing = require('../../src/browser/typing');
const image = require('../../src/browser/image');
const manager = require('../../src/browser/manager');

const AREA = 'browser';

// صفحة وهمية: نفس الشكل اللي الأدوات بتستخدمه.
function page({ url = 'https://example.com/', title = 'عنوان', text = 'نص الصفحة', frames = null, locators = {}, evaluate = null } = {}) {
  const body = text;
  const mkFrame = (t) => ({
    url: () => url,
    innerText: async () => t,
    locator: (sel) => {
      const spec = locators[sel];
      const count = spec ? (spec.count === undefined ? 1 : spec.count) : 0;
      return {
        count: async () => count,
        first: () => mkLocator(spec),
        fill: async () => {},
        click: async () => {}
      };
    }
  });
  const mkLocator = (spec = {}) => ({
    count: async () => (spec.count === undefined ? 1 : spec.count),
    fill: async (v) => { spec.value = v; },
    click: async () => { spec.clicked = true; },
    pressSequentially: async (v) => { spec.value = (spec.value || '') + v; },
    inputValue: async () => spec.value || '',
    press: async () => {},
    focus: async () => {},
    scrollIntoViewIfNeeded: async () => {},
    isVisible: async () => true,
    boundingBox: async () => ({ x: 1, y: 1, width: 100, height: 20 }),
    getAttribute: async () => spec.attr || '',
    textContent: async () => spec.text || '',
    innerText: async () => spec.text || '',
    evaluate: async () => spec.attr || '',
    elementHandle: async () => null
  });
  return {
    url: () => url,
    title: async () => title,
    innerText: async () => body,
    frames: () => (frames || [mkFrame(body)]),
    locator: (sel) => mkLocator(locators[sel]),
    evaluate: evaluate || (async () => null),
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    goto: async () => ({ status: () => 200 }),
    keyboard: { press: async () => {} },
    mouse: { wheel: async () => {} }
  };
}

// ---------------------------------------------------------------- ١. الحجب
for (const text of [
  'Just a moment...', 'Attention Required!', 'Verify you are human', 'Are you a robot?',
  'Checking your browser before accessing', 'DDoS protection by Cloudflare', 'cf-challenge',
  'Unusual traffic from your computer', 'Select all squares with traffic lights',
  'لحظة… بنتحقق', 'تحقق من إنك بشر', 'الرجاء الانتظار'
]) {
  test(`الحجب: صفحة فيها "${text}" بتتحسب محجوبة`, async () => {
    const out = await nav.detectBlock(page({ text }));
    assert.strictEqual(out.blocked, true, `مش متعرف عليها كحجب: ${text}`);
  }, { area: AREA });
}

test('الحجب: صفحة عادية مش محجوبة', async () => {
  const out = await nav.detectBlock(page({ text: 'أهلاً بيك في المتجر. عندنا لابتوبات وأسعار.' }));
  assert.strictEqual(out.blocked, false);
}, { area: AREA });

test('الحجب: صفحة فاضية مش حجب', async () => {
  const out = await nav.detectBlock(page({ text: '' }));
  assert.strictEqual(out.blocked, false);
}, { area: AREA });

// ---------------------------------------------------------------- ٢. الدليل
test('الدليل: بيرجع الرابط والعنوان والنص', async () => {
  const out = await dom.evidence(page({ url: 'https://a.example/x', title: 'العنوان', text: 'محتوى' }));
  assert.strictEqual(out.url, 'https://a.example/x');
  assert.strictEqual(out.title, 'العنوان');
  assert.strictEqual(out.text, 'محتوى');
}, { area: AREA });

test('الدليل: النص بيتقصّر وبينضف من المسافات الزيادة', async () => {
  const out = await dom.evidence(page({ text: 'كلمة    كلمة\n\nكلمة' }), 12);
  assert.ok(out.text.length <= 12);
  assert.strictEqual(out.text.includes('\n'), false);
}, { area: AREA });

test('الدليل: الصفحة اللي بتوقع في العنوان بترجع رابط فاضي مش استثناء', async () => {
  const p = page();
  p.url = () => { throw new Error('الصفحة اتقفلت'); };
  p.title = async () => { throw new Error('مفيش عنوان'); };
  const out = await dom.evidence(p);
  assert.strictEqual(out.url, '');
  assert.strictEqual(out.title, '');
}, { area: AREA });

test('exists: بيلاقي العنصر في أي إطار', async () => {
  const p = page({ frames: [{ innerText: async () => '', locator: () => ({ count: async () => 0 }) }, { innerText: async () => '', locator: () => ({ count: async () => 1 }) }] });
  assert.strictEqual(await dom.exists(p, '#x'), true);
}, { area: AREA });

test('exists: عنصر مش موجود بيرجع false', async () => {
  assert.strictEqual(await dom.exists(page(), '#x'), false);
}, { area: AREA });

// ---------------------------------------------------------------- ٣. الشروط
test('الشروط: النص الموجود بيترجع بدليله', async () => {
  const out = await dom.checkCondition(page({ text: 'تم إرسال الطلب بنجاح' }), { text: 'تم إرسال الطلب' });
  assert.strictEqual(out.checks[0].ok, true);
  assert.ok(out.checks[0].name.includes('موجود'));
}, { area: AREA });

test('الشروط: النص الغايب بيترجع فشل لو موجود', async () => {
  const out = await dom.checkCondition(page({ text: 'فيه رسالة خطأ' }), { text_absent: 'رسالة خطأ' });
  assert.strictEqual(out.checks[0].ok, false);
}, { area: AREA });

test('الشروط: الرابط اللي فيه جزء معيّن', async () => {
  const out = await dom.checkCondition(page({ url: 'https://x.example/orders/12' }), { url_contains: '/orders/' });
  assert.strictEqual(out.checks[0].ok, true);
}, { area: AREA });

test('الشروط: الرابط بنمط مش صالح بيتحسب فشل مش استثناء', async () => {
  const out = await dom.checkCondition(page(), { url_matches: '([' });
  assert.strictEqual(out.checks[0].ok, false);
}, { area: AREA });

test('الشروط: العنصر الموجود والغايب', async () => {
  const p = page({ locators: { '#go': { count: 1 }, '#no': { count: 0 } } });
  const out = await dom.checkCondition(p, { selector: '#go', selector_absent: '#no' });
  assert.deepStrictEqual(out.checks.map((c) => c.ok), [true, true]);
}, { area: AREA });

test('الشروط: من غير أي شرط بيرجع empty عشان اللي بينادي يعرف إنه محددش حاجة', async () => {
  const out = await dom.checkCondition(page(), {});
  assert.strictEqual(out.empty, true);
  assert.strictEqual(out.pass, false);
}, { area: AREA });

// ---------------------------------------------------------------- ٤. الكتابة
test('الكتابة: fillVerified بيرجع النجاح لما القيمة تستقر', async () => {
  const spec = {};
  const p = page({ locators: { '#f': spec } });
  const loc = p.locator('#f');
  const out = await typing.fillVerified(p, loc, 'نص');
  assert.strictEqual(out.ok, true);
  assert.ok(out.via);
}, { area: AREA });

test('الكتابة: norm بينضف المسافات', async () => {
  assert.strictEqual(typing.norm('  أ   ب  '), 'أ ب');
}, { area: AREA });

test('الكتابة: readValue بيرجع القيمة الحالية', async () => {
  const p = page({ locators: { '#f': { value: 'قيمة' } } });
  assert.strictEqual(await typing.readValue(p.locator('#f')), 'قيمة');
}, { area: AREA });

test('الكتابة: askMessage بيقول لصاحبك إيه اللي محتاج يتعمل', async () => {
  const msg = typing.askMessage({ field: { label: 'رقم الموبايل', type: 'tel' }, value: '0100', tries: 2, reason: 'الموقع بيرفض الكتابة' });
  assert.ok(msg.includes('رقم الموبايل') || msg.includes('الموقع'));
}, { area: AREA });

test('الكتابة: valueForAsk بيخفي القيمة لو الخانة باسورد', async () => {
  const out = typing.valueForAsk('كلمة-سر-خطيرة', 'password');
  assert.strictEqual(String(out).includes('كلمة-سر'), false, `الباسورد ظهر في الطلب: ${out}`);
  assert.ok(String(out).length > 3);
}, { area: AREA });

test('الكتابة: valueForAsk بيقصّر النص الطويل', async () => {
  const out = typing.valueForAsk('x'.repeat(200), 'text');
  assert.ok(String(out).length <= 61);
}, { area: AREA });

// ---------------------------------------------------------------- ٥. الصور
test('الصور: decodeDataUri بيرجع النوع والبايتات', async () => {
  const out = image.decodeDataUri('data:image/png;base64,AAAA');
  assert.strictEqual(out.mediaType, 'image/png');
  assert.strictEqual(out.bytes.length, 3);
}, { area: AREA });

test('الصور: decodeDataUri بيرفض اللي مش data uri', async () => {
  assert.strictEqual(image.decodeDataUri('http://x/y.png'), null);
  assert.strictEqual(image.decodeDataUri(null), null);
}, { area: AREA });

test('الصور: toModelDataUri بيرجع الصورة الأصلية لو التصغير فشل', async () => {
  const context = { newPage: async () => { throw new Error('مفيش صفحة'); } };
  const out = await image.toModelDataUri(context, Buffer.from('PNG'), {});
  assert.ok(out.uri.startsWith('data:image/png;base64,'));
  assert.strictEqual(out.downscaled, false);
}, { area: AREA });

test('الصور: الصورة الضخمة اللي مش بتتصغر بتترفض بدل ما تتشحن', async () => {
  const context = { newPage: async () => { throw new Error('مفيش صفحة'); } };
  const big = Buffer.alloc(image.MAX_FALLBACK_BYTES + 10, 1);
  const out = await image.toModelDataUri(context, big, {});
  assert.strictEqual(out, null);
}, { area: AREA });

test('الصور: التصغير بيرجع jpeg مصغر', async () => {
  const scratch = { goto: async () => {}, evaluate: async () => ({ uri: 'data:image/jpeg;base64,AAAA', width: 100, height: 50 }), close: async () => {} };
  const out = await image.toModelDataUri({ newPage: async () => scratch }, Buffer.from('PNG'), {});
  assert.strictEqual(out.downscaled, true);
  assert.strictEqual(out.width, 100);
}, { area: AREA });

// ---------------------------------------------------------------- ٦. إدارة الجلسات
test('الجلسات: listSessions بترجع قايمة (فاضية قبل أي فتح)', async () => {
  const list = manager.listSessions();
  assert.ok(Array.isArray(list));
}, { area: AREA });

test('الجلسات: قفل جلسة مش مفتوحة مش بيوقع', async () => {
  await manager.closeSession('لا-يوجد');
  assert.ok(true);
}, { area: AREA });

test('الجلسات: closeAll مش بيوقع من غير جلسات', async () => {
  await manager.closeAll();
  assert.ok(true);
}, { area: AREA });

// ---------------------------------------------------------------- ٧. خطر الأفعال
test('الخطر: الضغط على زرار دفع أو تأكيد أو حذف = 3', async () => {
  const t = require('../../src/tools/browser').find ? null : null;
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  const click = tools.get('browser_click');
  assert.ok(typeof click.riskFor === 'function');
  for (const args of [{ text: 'ادفع الآن' }, { text: 'تأكيد الطلب' }, { text: 'اشتري' }, { text: 'Delete account' }, { text: 'x', intent: 'confirm' }]) {
    assert.strictEqual(click.riskFor(args, {}), 3, `الفعل ${JSON.stringify(args)} لازم يبقى خطر 3`);
  }
}, { area: AREA });

test('الخطر: زرار "حذف الحساب" بالعربي لازم يبقى خطر 3', async () => {
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  const click = tools.get('browser_click');
  for (const text of ['حذف الحساب', 'احذف الحساب', 'مسح البيانات']) {
    assert.strictEqual(click.riskFor({ text }, {}), 3, `"${text}" لازم يبقى لا رجعة فيه`);
  }
}, { area: AREA, defect: 'PAY_INTENT فيها "احذف" بصيغة الأمر بس، فزرار مكتوب عليه "حذف الحساب" بياخد خطر 1 ويتنفذ من غير موافقة' });

test('الخطر: ضغطة عادية على زرار = 1', async () => {
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  assert.strictEqual(tools.get('browser_click').riskFor({ text: 'التالي' }, {}), 1);
}, { area: AREA });

test('الخطر: الكتابة في خانة باسورد لازم تبقى حساسة (2) مش تعديل محلي', async () => {
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  const type = tools.get('browser_type');
  assert.ok(type.riskFor({ text: 'x', label: 'كلمة المرور' }, {}) >= 2,
    'إدخال بيانات دخول مكتوب في سياسة الخطر إنه حساس (2)، لكن typeRisk بترجع 1');
}, { area: AREA, defect: 'typeRisk بترجع 1 لأي كتابة مش submit، حتى لو الخانة باسورد — وده إدخال بيانات دخول المفروض خطر 2' });

test('الخطر: الكتابة مع submit أو نية دفع = 3', async () => {
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  const type = tools.get('browser_type');
  assert.strictEqual(type.riskFor({ text: 'x', submit: true }, {}), 3);
  assert.strictEqual(type.riskFor({ text: 'x', intent: 'pay' }, {}), 3);
}, { area: AREA });

test('الخطر: قراءة الصفحة واللقطات = صفر', async () => {
  const lib = require('../../src/tools');
  const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
  for (const name of ['browser_read', 'browser_snapshot']) {
    assert.strictEqual(tools.get(name).risk, 0, name);
  }
  assert.ok(tools.get('browser_screenshot').risk <= 1, 'اللقطة مش فعل لا رجعة فيه');
}, { area: AREA });

test('المتصفح: أداة مش متاحة من غير متصفح بترجع سبب مش نجاح', async () => {
  const bot = buildBot();
  try {
    const lib = require('../../src/tools');
    const { tools } = lib.load(require('path').join(__dirname, '..', '..', 'src', 'tools'), null);
    const out = await tools.get('browser_read').handler({}, toolCtx(bot));
    const text = typeof out === 'string' ? out : out.text;
    assert.ok(/مش متاح|متصفح|مفيش|فشل القراءة|Executable/i.test(text), text.slice(0, 200));
  } finally { bot.close(); }
}, { area: AREA });
