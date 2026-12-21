'use strict';
// ============================================================================
// site-check — الفحوصات اللي بعملها بعيني، مكتوبة بشكل يقدر أي حد يشغّله.
//
// الاستخدام:
//   node site-check.js --profile onepager  --target file:///path/index.html
//   node site-check.js --profile multipage --target file:///path/index.html --pages index.html,services.html
//   node site-check.js --profile dashboard --target file:///path/index.html
//   خيارات: --json out.json  --shots /dir  --quiet
//
// كل فحص بيرجّع PASS / FAIL / SKIP ومعاه الدليل (رقم أو نص). الكود بيرجع 1 لو
// فيه FAIL، عشان يبقى صالح كـ test في أي CI أو كحكم للبوت على شغله.
// ============================================================================
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

function loadPlaywright() {
  const tries = [];
  for (const name of ['playwright', 'patchright']) {
    tries.push(name);
    // المكان اللي البوت نفسه بيحمّل منه (node_modules بتاع المشروع)
    tries.push(path.join(process.cwd(), 'node_modules', name));
    tries.push(path.join(__dirname, 'node_modules', name));
  }
  const raw = process.argv.slice(2);
  const at = raw.indexOf('--playwright');
  const extra = at >= 0 && raw[at + 1] ? [raw[at + 1]] : [];
  for (const name of [...extra, ...tries]) {
    try { return require(name); } catch (_) {}
  }
  console.error('site-check: مفيش playwright/patchright مثبتين — الفحص محتاج متصفح.');
  process.exit(2);
}
const { chromium } = loadPlaywright();

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes('--' + k);

const PROFILE = opt('profile', 'onepager');
const TARGET = opt('target');
const JSON_OUT = opt('json');
const SHOTS = opt('shots');
const PAGES = String(opt('pages', '')).split(',').map((s) => s.trim()).filter(Boolean);
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

if (!TARGET) { console.error('site-check: لازم --target (file:///… أو http://…)'); process.exit(2); }

const results = [];
function record(id, title, status, detail) {
  results.push({ id, title, status, detail });
  if (!flag('quiet')) {
    const tag = status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : 'SKIP';
    console.log(`${tag}  ${id}  ${title}${detail ? '  — ' + detail : ''}`);
  }
}

// ----------------------------------------------------------------- أدوات صغيرة
function toUrl(target, page) {
  if (/^https?:/.test(target)) return page ? new URL(page, target).toString() : target;
  const abs = path.resolve(target);
  if (page) return pathToFileURL(path.join(path.dirname(abs), page)).toString();
  return pathToFileURL(abs).toString();
}

async function openPage(browser, url, viewport) {
  const ctx = await browser.newContext({ viewport, locale: 'ar-EG', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = { console: [], page: [], requests: [], bad: [] };
  page.on('console', (m) => { if (m.type() === 'error') errors.console.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.page.push(String(e.message).slice(0, 200)));
  page.on('requestfailed', (r) => errors.requests.push(`${r.url().split('/').pop()} (${r.failure() && r.failure().errorText})`));
  page.on('response', (r) => { if (r.status() >= 400) errors.bad.push(`${r.url().split('/').pop()} → ${r.status()}`); });
  const res = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(500);
  return { ctx, page, errors, status: res ? res.status() : null };
}

const colorToRgb = (s) => {
  const m = String(s).match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(',').map((x) => parseFloat(x));
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
};
const lum = ({ r, g, b }) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

// ----------------------------------------------------------------- الفحوصات
const CHECKS = [];
const check = (id, title, profiles, fn) => CHECKS.push({ id, title, profiles, fn });

// ١. أساسيات المستند: اللغة والاتجاه
check('doc.rtl', 'الصفحة معرّفة عربي واتجاه RTL', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
  return d.lang === 'ar' && d.dir === 'rtl' ? { ok: true, detail: `lang=${d.lang} dir=${d.dir}` } : { ok: false, detail: `lang=${d.lang || '∅'} dir=${d.dir || '∅'}` };
});

check('doc.title', 'عنوان الصفحة ووصفها موجودين', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => ({
    title: document.title.trim(),
    desc: (document.querySelector('meta[name=description]') || {}).content || ''
  }));
  return d.title.length > 8 && d.desc.length > 30 ? { ok: true, detail: `${d.title.length} حرف عنوان، ${d.desc.length} وصف` } : { ok: false, detail: `title=${d.title.length} desc=${d.desc.length}` };
});

check('doc.h1', 'عنوان h1 واحد بس ومفيش مستويات ناقصة', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const els = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    const hs = els.map((h) => Number(h.tagName[1]));
    const h1 = hs.filter((n) => n === 1).length;
    const jumps = [];
    for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 1) jumps.push(`h${hs[i - 1]}→h${hs[i]} عند "${String(els[i].textContent).trim().slice(0, 18)}"`);
    return { h1, jumps, total: hs.length };
  });
  return d.h1 === 1 && d.jumps.length === 0 ? { ok: true, detail: `h1=${d.h1}، ${d.total} عنوان` } : { ok: false, detail: `h1=${d.h1}${d.jumps.length ? '، ' + d.jumps.join(' | ') : ''}` };
});

// ٢. الأصول: كل ملف بيتبني عليه الصفحة موجود فعلًا
check('assets.load', 'كل الأصول اتحمّلت (مفيش 404 ولا طلب فاشل)', ['onepager', 'multipage', 'dashboard'], async (p, ctx) => {
  const bad = [...ctx.errors.requests, ...ctx.errors.bad];
  return bad.length === 0 ? { ok: true, detail: 'مفيش طلب فاشل' } : { ok: false, detail: bad.slice(0, 4).join(' | ') };
});

check('assets.css', 'فيه ستايل متحمّل فعلًا (مش HTML عريان)', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const sheets = [...document.styleSheets].filter((s) => { try { return s.cssRules.length > 0; } catch (_) { return true; } });
    const styled = getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)' || getComputedStyle(document.body).fontFamily.indexOf('Times') === -1;
    return { sheets: sheets.length, styled };
  });
  return d.sheets > 0 && d.styled ? { ok: true, detail: `${d.sheets} ورقة ستايل` } : { ok: false, detail: `sheets=${d.sheets} styled=${d.styled}` };
});

// ٣. الخط العربي
check('font.arabic', 'الخط العربي المعلن اتحمّل واتطبق', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const fam = getComputedStyle(document.body).fontFamily;
    const first = fam.split(',')[0].replace(/["']/g, '').trim();
    const check = document.fonts && document.fonts.check ? document.fonts.check(`16px "${first}"`) : null;
    const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
    return { fam, first, check, loaded: loaded.slice(0, 3), body: getComputedStyle(document.body).fontFamily };
  });
  const ok = d.check !== false && !/Times New Roman/.test(d.body);
  return ok ? { ok: true, detail: `${d.first} محمّل` } : { ok: false, detail: `الخط ${d.first} مش محمّل (loaded: ${d.loaded.join(', ') || '∅'})` };
});

// ٤. مفيش تمرير أفقي على أي عرض
check('layout.no-overflow', 'مفيش تمرير أفقي على ٣٩٠ و١٤٤٠', ['onepager', 'multipage', 'dashboard'], async (p, ctx, vp) => {
  const d = await p.evaluate(() => {
    const de = document.documentElement;
    const over = [];
    if (de.scrollWidth > de.clientWidth + 1) {
      document.querySelectorAll('*').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > de.clientWidth + 1 || r.left < -1)) {
          over.push(`${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''} (${Math.round(r.width)}px)`);
        }
      });
    }
    return { scroll: de.scrollWidth, client: de.clientWidth, over: over.slice(0, 4) };
  });
  return d.scroll <= d.client + 1 ? { ok: true, detail: `${vp.width}px` } : { ok: false, detail: `${vp.width}px: ${d.scroll}>${d.client} — ${d.over.join(', ')}` };
});

// ٥. النص مش مقصوص جوه صندوقه
check('layout.no-clip', 'مفيش نص متقص في صندوقه', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const bad = [];
    document.querySelectorAll('h1,h2,h3,p,td,th,button,a,label,li').forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.overflow === 'hidden' && cs.whiteSpace !== 'nowrap' && el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0) {
        bad.push(`${el.tagName.toLowerCase()} "${String(el.textContent).trim().slice(0, 22)}"`);
      }
    });
    return bad;
  });
  return d.length === 0 ? { ok: true, detail: 'مفيش قص' } : { ok: false, detail: d.slice(0, 3).join(' | ') };
});

// ٦. التباين (WCAG AA)
check('a11y.contrast', 'تباين النص ٤٫٥:١ على الأقل (٣:١ للكبير)', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const bgOf = (el) => {
      let n = el;
      while (n && n !== document.documentElement) {
        const c = getComputedStyle(n).backgroundColor;
        if (c && c !== 'rgba(0, 0, 0, 0)' && !/rgba\(0, 0, 0, 0\)/.test(c)) return c;
        n = n.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const out = [];
    const nodes = [...document.querySelectorAll('p,li,td,th,span,a,label,h1,h2,h3,h4,button,small,dt,dd')];
    for (const el of nodes) {
      const t = String(el.textContent || '').trim();
      if (!t || el.children.length > 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.5) continue;
      const size = parseFloat(cs.fontSize);
      if (size < 11) continue;
      out.push({ fg: cs.color, bg: bgOf(el), size, bold: Number(cs.fontWeight) >= 600, text: t.slice(0, 18) });
      if (out.length > 60) break;
    }
    return out;
  });
  const fails = [];
  for (const row of d) {
    const fg = colorToRgb(row.fg), bg = colorToRgb(row.bg);
    if (!fg || !bg) continue;
    const r = ratio(fg, bg);
    const large = row.size >= 24 || (row.size >= 18.66 && row.bold);
    const need = large ? 3 : 4.5;
    if (r < need - 0.01) fails.push(`"${row.text}" ${r.toFixed(2)}:1 (محتاج ${need})`);
  }
  return fails.length === 0 ? { ok: true, detail: `${d.length} نص متقاس` } : { ok: false, detail: fails.slice(0, 4).join(' | ') };
});

// ٧. الأرقام: نظام واحد للأرقام في نفس الصفحة
check('rtl.digits', 'نظام أرقام واحد (عربي أو لاتيني) مش خلط', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const skip = 'input,textarea,script,style,[dir=ltr],a[href^="tel"],a[href^="mailto"]';
    let arabic = 0, latin = 0;
    const latinSamples = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = n.nodeValue || '';
      if (!t.trim()) continue;
      const parent = n.parentElement;
      if (!parent || parent.closest(skip)) continue;
      if (/[\u0660-\u0669]/.test(t)) arabic++;
      const bare = t.replace(/[A-Za-z]+[-–]?\d+[A-Za-z0-9.\-]*/g, ' ').replace(/\b\d+[A-Za-z]+\b/g, ' ');
      if (/[0-9]/.test(bare)) { latin++; if (latinSamples.length < 3) latinSamples.push(t.trim().slice(0, 20)); }
    }
    return { arabic, latin, latinSamples };
  });
  const mixed = d.arabic > 0 && d.latin > 0;
  return !mixed ? { ok: true, detail: `عربي=${d.arabic} لاتيني=${d.latin}` } : { ok: false, detail: `خلط: ${d.latin} نص لاتيني وسط ${d.arabic} عربي — ${d.latinSamples.join(' / ')}` };
});

// ٨. أهداف اللمس على الموبايل
check('mobile.tap-targets', 'أزرار ولينكات الموبايل ٤٠ بكسل أو أكتر', ['onepager', 'multipage', 'dashboard'], async (p, ctx, vp) => {
  if (vp.width !== MOBILE.width) return { skip: 'بيتقاس على ٣٩٠ بس' };
  const d = await p.evaluate(() => {
    const bad = [];
    document.querySelectorAll('a,button,input[type=submit],[role=button]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden') return;
      const looksText = cs.display === 'inline' || (cs.display === 'inline-flex' && parseFloat(cs.borderTopWidth) === 0 && (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent'));
      if (looksText && el.tagName === 'A') return; // لينك نص جوه سطر/جملة
      if (el.classList.contains('skip') || el.getAttribute('href') === '#main') return; // لينك التخطي مخفي
      if (r.height < 40) bad.push(`${el.tagName.toLowerCase()} "${String(el.textContent).trim().slice(0, 14)}" ${Math.round(r.height)}px`);
    });
    return bad;
  });
  return d.length === 0 ? { ok: true, detail: 'كل الأهداف ≥ ٤٠' } : { ok: false, detail: d.slice(0, 4).join(' | ') };
});

// ٩. الصور والأشكال ليها بديل نصي
check('a11y.images', 'كل SVG/IMG ليه اسم أو متعَلّم hidden', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const bad = [];
    document.querySelectorAll('img').forEach((el) => { if (!el.getAttribute('alt')) bad.push('img بدون alt'); });
    document.querySelectorAll('svg').forEach((el) => {
      const ok = el.getAttribute('role') === 'img' ? !!el.getAttribute('aria-label') || !!el.querySelector('title') : el.getAttribute('aria-hidden') === 'true' || !!el.closest('[aria-hidden="true"]');
      if (!ok) bad.push(`svg بدون aria-hidden/role (${(el.getAttribute('class') || '').slice(0, 20) || 'بلا كلاس'})`);
    });
    return bad;
  });
  return d.length === 0 ? { ok: true, detail: 'كل شكل معرّف' } : { ok: false, detail: `${d.length}: ${d.slice(0, 3).join(' | ')}` };
});

// ١٠. التركيز بالكيبورد
check('a11y.focus', 'التركيز بالكيبورد بيبان', ['onepager', 'multipage', 'dashboard'], async (p) => {
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.keyboard.press('Tab');
  const d = await p.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { ok: false, why: 'التركيز مش راح لأي عنصر' };
    const cs = getComputedStyle(el);
    const has = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
    return { ok: has, why: `${el.tagName.toLowerCase()} outline=${cs.outlineStyle}/${cs.outlineWidth} shadow=${cs.boxShadow.slice(0, 20)}` };
  });
  return d.ok ? { ok: true, detail: d.why } : { ok: false, detail: d.why };
});

// ١١. اللينكات الداخلية بتوصل لحاجة موجودة
check('links.resolve', 'كل لينك داخلي بيوصل لملف أو مرساة موجودة', ['onepager', 'multipage', 'dashboard'], async (p) => {
  const d = await p.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
  const bad = [];
  for (const href of d) {
    if (!href || href.startsWith('http') || href.startsWith('mailto:') || href.startsWith('tel:') || href === '#') continue;
    if (href.startsWith('#')) {
      const exists = await p.evaluate((id) => !!document.querySelector(id), href);
      if (!exists) bad.push(`${href} (مرساة مش موجودة)`);
      continue;
    }
    const target = path.resolve(path.dirname(fileURLToPath(p.url())), href.split('#')[0]);
    if (!fs.existsSync(target)) bad.push(`${href} (ملف مش موجود)`);
  }
  return bad.length === 0 ? { ok: true, detail: `${d.length} لينك` } : { ok: false, detail: bad.slice(0, 4).join(' | ') };
});

// ١٢. الفورم: مطلوب، ورسالة خطأ، ونجاح
check('form.validate', 'الفورم بيرفض الفاضي وبينجح لما يتملا', ['onepager', 'multipage', 'dashboard'], async (p, ctx, vp, opts) => {
  let form = await p.$('form');
  if (!form) {
    const withForm = opts.profile === 'multipage' ? (opts.pages || []).find((n) => /contact|تواصل|order|طلب/i.test(n)) : null;
    if (!withForm) return { skip: 'مفيش فورم في الصفحة دي' };
    try {
      const o = await openPage(opts.browser, toUrl(opts.target, withForm), vp);
      p = o.page;
      form = await p.$('form');
    } catch (err) {
      return { skip: 'مقدرتش أفتح ' + withForm };
    }
    if (!form) return { skip: 'مفيش فورم في ' + withForm };
  }
  const before = await p.evaluate(() => {
    const f = document.querySelector('form');
    const ok = document.querySelector('.ok, [role=status]');
    return { okVisible: ok ? getComputedStyle(ok).display !== 'none' : false };
  });
  await p.evaluate(() => {
    const f = document.querySelector('form');
    const btn = f.querySelector('button[type=submit], input[type=submit], button');
    if (btn) btn.click(); else f.requestSubmit();
  });
  await p.waitForTimeout(250);
  const afterEmpty = await p.evaluate(() => {
    const errs = [...document.querySelectorAll('.err, .error, [role=alert]')].map((e) => e.textContent.trim()).filter(Boolean);
    const invalid = document.querySelectorAll('.invalid, :invalid').length;
    return { errs, invalid };
  });
  const emptyRejected = afterEmpty.errs.length > 0 || afterEmpty.invalid > 0;
  // ملا الفورم بقيم صحيحة
  const filled = await p.evaluate(() => {
    const f = document.querySelector('form');
    let n = 0;
    f.querySelectorAll('input').forEach((i) => {
      if (i.type === 'checkbox') { i.checked = true; return; }
      if (i.type === 'tel') { i.value = '01012345678'; n++; return; }
      if (i.type === 'email') { i.value = 'test@example.com'; n++; return; }
      if (i.type === 'text' || !i.type) { i.value = 'اختبار الموقع'; n++; }
    });
    f.querySelectorAll('textarea').forEach((t) => { t.value = 'وصف تجريبي للمشكلة في الجهاز.'; n++; });
    return n;
  });
  await p.evaluate(() => {
    const f = document.querySelector('form');
    const btn = f.querySelector('button[type=submit], input[type=submit], button');
    if (btn) btn.click(); else f.requestSubmit();
  });
  await p.waitForTimeout(400);
  const afterGood = await p.evaluate(() => {
    const ok = document.querySelector('.ok, [role=status]');
    return ok ? { visible: getComputedStyle(ok).display !== 'none' && ok.offsetHeight > 0, text: ok.textContent.trim().slice(0, 40) } : { visible: false };
  });
  const ok = emptyRejected && afterGood.visible;
  return ok
    ? { ok: true, detail: `رفض الفاضي (${afterEmpty.errs.length} رسالة)، ونجح بعد ${filled} خانة` }
    : { ok: false, detail: `رفض الفاضي=${emptyRejected} (${afterEmpty.errs.length} رسالة/${afterEmpty.invalid} invalid)، نجاح=${afterGood.visible}` };
});

// ١٣. القائمة على الموبايل مخفية على الديسكتوب
check('nav.toggle', 'زر القائمة بيظهر على الموبايل ويختفي على الديسكتوب', ['multipage', 'dashboard'], async (p, ctx, vp) => {
  const d = await p.evaluate(() => {
    const t = document.querySelector('.nav-toggle, [aria-controls="main-nav"]');
    if (!t) return { none: true };
    const r = t.getBoundingClientRect();
    const cs = getComputedStyle(t);
    return { visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 };
  });
  if (d.none) return { skip: 'مفيش زر قائمة في الصفحة' };
  if (vp.width === DESKTOP.width) return d.visible ? { ok: false, detail: 'ظاهر على ١٤٤٠' } : { ok: true, detail: 'مخفي على ١٤٤٠' };
  return d.visible ? { ok: true, detail: 'ظاهر على ٣٩٠' } : { ok: false, detail: 'مش ظاهر على ٣٩٠' };
});

// ١٤. شريط علوي بيسع في سطر واحد على ١٤٤٠
check('layout.topbar-fits', 'الشريط العلوي بيسع على ١٤٤٠ من غير كسر', ['multipage'], async (p, ctx, vp) => {
  if (vp.width !== DESKTOP.width) return { skip: 'بيتقاس على ١٤٤٠ بس' };
  const d = await p.evaluate(() => {
    const bar = document.querySelector('.topbar .wrap, .topbar');
    if (!bar) return { none: true };
    const kids = [...bar.children].map((c) => c.getBoundingClientRect());
    const lines = new Set(kids.map((r) => Math.round(r.top))).size;
    return { lines: kids.length ? lines : 0, kids: kids.length, h: Math.round(bar.getBoundingClientRect().height) };
  });
  if (d.none) return { skip: 'مفيش شريط علوي' };
  return d.lines <= 1 ? { ok: true, detail: `${d.kids} عنصر في ${d.lines} سطر (${d.h}px)` } : { ok: false, detail: `${d.kids} عنصر اتكسروا على ${d.lines} سطور (${d.h}px)` };
});

// ١٥. شريط السعر اللاصق على الموبايل بس (صفحة الهبوط)
check('mobile.sticky-bar', 'شريط الطلب اللاصق ظاهر على الموبايل ومخفي على الديسكتوب', ['onepager'], async (p, ctx, vp) => {
  const d = await p.evaluate(() => {
    const bar = document.querySelector('.mobile-bar');
    if (!bar) return { none: true };
    const cs = getComputedStyle(bar);
    return { visible: cs.display !== 'none' && bar.getBoundingClientRect().height > 0, pos: cs.position };
  });
  if (d.none) return { skip: 'مفيش شريط لاصق' };
  if (vp.width === DESKTOP.width) return !d.visible ? { ok: true, detail: 'مخفي على ١٤٤٠' } : { ok: false, detail: 'ظاهر على ١٤٤٠' };
  return d.visible && d.pos === 'fixed' ? { ok: true, detail: 'ظاهر ولاصق على ٣٩٠' } : { ok: false, detail: `visible=${d.visible} position=${d.pos}` };
});

// ١٦. الوعد الأساسي فوق الطية على الموبايل (صفحة الهبوط)
check('mobile.above-fold', 'عنوان الصفحة وزر الطلب فوق الطية على ٣٩٠×٨٤٤', ['onepager'], async (p, ctx, vp) => {
  if (vp.width !== MOBILE.width) return { skip: 'بيتقاس على ٣٩٠×٨٤٤ بس' };
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForTimeout(120);
  const d = await p.evaluate(() => {
    const h1 = document.querySelector('h1');
    const cta = document.querySelector('.hero .btn, .cta-row .btn, main .btn');
    return {
      h1: h1 ? Math.round(h1.getBoundingClientRect().bottom) : null,
      cta: cta ? Math.round(cta.getBoundingClientRect().bottom) : null,
      vh: window.innerHeight
    };
  });
  if (d.h1 == null) return { ok: false, detail: 'مفيش h1' };
  const ok = d.h1 <= d.vh && d.cta != null && d.cta <= d.vh;
  return ok ? { ok: true, detail: `h1 عند ${d.h1}px، الزر عند ${d.cta}px من ${d.vh}` } : { ok: false, detail: `h1=${d.h1}px زر=${d.cta}px من ${d.vh}` };
});

// ١٧. اللوحة: الدرج مقفول عند التحميل
check('dash.drawer-hidden', 'درج التفاصيل مقفول عند التحميل', ['dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const dr = document.getElementById('drawer') || document.querySelector('.drawer');
    if (!dr) return { none: true };
    const cs = getComputedStyle(dr);
    const r = dr.getBoundingClientRect();
    return { display: cs.display, visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0, hiddenAttr: dr.hidden };
  });
  if (d.none) return { skip: 'مفيش درج' };
  return !d.visible ? { ok: true, detail: `display=${d.display}` } : { ok: false, detail: `ظاهر عند التحميل (display=${d.display}, hidden=${d.hiddenAttr})` };
});

// ١٨. اللوحة: الفلاتر بتغيّر الجدول والفراغ بيبان
check('dash.filters', 'الفلاتر بتغيّر عدد الصفوف وحالة الفراغ بتظهر', ['dashboard'], async (p) => {
  const rows = () => p.evaluate(() => document.querySelectorAll('tbody tr').length);
  const chips = await p.$$('.chip, [data-filter]');
  if (!chips.length) return { skip: 'مفيش فلاتر' };
  const counts = [];
  for (const c of chips) { await c.click(); await p.waitForTimeout(120); counts.push(await rows()); }
  await p.click('.chip[data-filter="all"], [data-filter="all"]').catch(() => {});
  const q = await p.$('input[type=search], #q');
  let emptyOk = null;
  if (q) {
    await q.fill('zzz-no-match');
    await p.waitForTimeout(200);
    emptyOk = await p.evaluate(() => {
      const e = document.querySelector('#empty, .empty');
      return e ? getComputedStyle(e).display !== 'none' && !e.hidden : null;
    });
    await q.fill('');
    await p.waitForTimeout(150);
  }
  const distinct = new Set(counts).size;
  const ok = distinct >= 2 && emptyOk !== false;
  return ok ? { ok: true, detail: `أعداد الصفوف: ${counts.join(' / ')}، فراغ=${emptyOk}` } : { ok: false, detail: `أعداد: ${counts.join(' / ')}، فراغ=${emptyOk}` };
});

// ١٩. اللوحة: الرسم البياني بيرسم
check('dash.chart', 'الرسم البياني بيرسم عناصر مش فاضي', ['dashboard'], async (p) => {
  const d = await p.evaluate(() => {
    const cands = [...document.querySelectorAll('svg')];
    const svg = document.querySelector('#chart, .chart svg, svg[role=img]') || cands.sort((a, b) => b.querySelectorAll('rect').length - a.querySelectorAll('rect').length)[0];
    if (!svg) return { none: true };
    const bars = svg.querySelectorAll('rect.bar, rect[class*=bar], path[class*=bar]').length;
    return { bars, rects: svg.querySelectorAll('rect').length };
  });
  if (d.none) return { skip: 'مفيش رسم' };
  return d.bars > 0 ? { ok: true, detail: `${d.bars} عمود` } : { ok: false, detail: `مفيش أعمدة (rect=${d.rects})` };
});

// ٢٠. اللوحة: التفاصيل بتفتح وتقفل
check('dash.drawer-interaction', 'الضغط على صف بيفتح التفاصيل وEscape بيقفلها', ['dashboard'], async (p) => {
  const row = await p.$('tbody tr');
  if (!row) return { skip: 'مفيش صفوف' };
  await row.click();
  await p.waitForTimeout(350);
  const opened = await p.evaluate(() => {
    const dr = document.getElementById('drawer') || document.querySelector('.drawer');
    const r = dr.getBoundingClientRect();
    return getComputedStyle(dr).display !== 'none' && r.width > 0 && r.x >= -1;
  });
  await p.keyboard.press('Escape');
  await p.waitForTimeout(350);
  const closed = await p.evaluate(() => {
    const dr = document.getElementById('drawer') || document.querySelector('.drawer');
    const cs = getComputedStyle(dr);
    return cs.display === 'none' || dr.hidden || cs.transform !== 'none';
  });
  return opened && closed ? { ok: true, detail: 'فتح وقفل' } : { ok: false, detail: `فتح=${opened} قفل=${closed}` };
});

// ٢١. تعدد الصفحات: التنقل متسق وكل صفحة فيها نفس الهوية
check('multi.nav-consistent', 'كل الصفحات فيها نفس القائمة والهوية', ['multipage'], async (p, ctx, vp, opts) => {
  const pages = opts.pages.length ? opts.pages : [];
  if (!pages.length) return { skip: 'مفيش --pages' };
  const sig = [];
  for (const name of pages) {
    const u = toUrl(opts.target, name);
    const o = await openPage(opts.browser, u, DESKTOP);
    const s = await o.page.evaluate(() => ({
      nav: [...document.querySelectorAll('.head-nav a')].map((a) => a.textContent.trim()).join('|'),
      current: document.querySelectorAll('[aria-current="page"]').length,
      font: getComputedStyle(document.body).fontSize,
      brand: (document.querySelector('.brand') || {}).textContent ? document.querySelector('.brand').textContent.trim().slice(0, 20) : '',
      h1: (document.querySelector('h1') || {}).textContent ? document.querySelector('h1').textContent.trim().slice(0, 30) : '',
      headerH: Math.round((document.querySelector('.site-head') || document.body).getBoundingClientRect().height)
    }));
    await o.ctx.close();
    sig.push({ name, ...s });
  }
  const navs = new Set(sig.map((s) => s.nav));
  const fonts = new Set(sig.map((s) => s.font));
  const brands = new Set(sig.map((s) => s.brand));
  const missingCurrent = sig.filter((s) => s.current !== 1).map((s) => s.name);
  const ok = navs.size === 1 && fonts.size === 1 && brands.size === 1 && missingCurrent.length === 0;
  return ok
    ? { ok: true, detail: `${sig.length} صفحة، قائمة واحدة، ${sig[0].nav.split('|').length} رابط` }
    : { ok: false, detail: `قوائم=${navs.size} خطوط=${fonts.size} هوية=${brands.size} بدون aria-current=${missingCurrent.join(',') || '∅'}` };
});

// ٢٢. تعدد الصفحات: كل صفحة بتوصل للتانية
check('multi.reachable', 'كل صفحة فيها لينك لكل صفحة تانية', ['multipage'], async (p, ctx, vp, opts) => {
  const pages = opts.pages;
  if (!pages.length) return { skip: 'مفيش --pages' };
  const bad = [];
  for (const name of pages) {
    const u = toUrl(opts.target, name);
    const o = await openPage(opts.browser, u, DESKTOP);
    const hrefs = await o.page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href').split('#')[0]));
    await o.ctx.close();
    for (const other of pages) if (other !== name && !hrefs.includes(other)) bad.push(`${name} → ${other}`);
  }
  return bad.length === 0 ? { ok: true, detail: `${pages.length} صفحات متوصلة` } : { ok: false, detail: bad.slice(0, 4).join(' | ') };
});

// ----------------------------------------------------------------- التشغيل
(async () => {
  const browser = await chromium.launch({ headless: true });
  const opts = { target: TARGET, pages: PAGES, browser, profile: PROFILE };
  const active = CHECKS.filter((c) => c.profiles.includes(PROFILE));
  console.log(`\n=== site-check — ${PROFILE} — ${TARGET} ===\n`);

  for (const vp of [DESKTOP, MOBILE]) {
    const url = toUrl(TARGET);
    const { ctx, page, errors } = await openPage(browser, url, vp);
    console.log(`--- عرض ${vp.width}px ---`);
    // أخطاء الجافاسكربت: فحص لوحده
    const jsErrs = [...errors.page, ...errors.console];
    record(`js.errors@${vp.width}`, 'مفيش أخطاء جافاسكربت', jsErrs.length ? 'FAIL' : 'PASS', jsErrs.slice(0, 3).join(' | '));
    for (const c of active) {
      try {
        const r = await c.fn(page, { errors }, vp, opts);
        if (r.skip) record(`${c.id}@${vp.width}`, c.title, 'SKIP', r.skip);
        else record(`${c.id}@${vp.width}`, c.title, r.ok ? 'PASS' : 'FAIL', r.detail || '');
      } catch (err) {
        record(`${c.id}@${vp.width}`, c.title, 'FAIL', 'الفحص نفسه وقع: ' + String(err.message).slice(0, 120));
      }
    }
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `check-${vp.width}.png`), fullPage: false });
    }
    await ctx.close();
  }

  await browser.close();
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\n=== ${pass} نجح، ${fail} فشل، ${skip} اتخطى ===`);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ profile: PROFILE, target: TARGET, pass, fail, skip, results }, null, 2));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('site-check وقع:', e); process.exit(2); });
