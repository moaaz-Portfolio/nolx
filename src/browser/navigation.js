'use strict';
// التنقل والبحث عن عناصر. الترتيب: role → نص ظاهر → CSS محدد. ده نفس ترتيب
// خطة الطوارئ: لو الأول فشل، جرّب اللي بعده، وبعدين اسأل صاحبك.

const BLOCK_PATTERNS = [
  /just a moment/i, /attention required/i, /verify you are human/i,
  /are you a robot/i, /checking your browser/i, /ddos protection/i,
  /cf-challenge/i, /cf_chl/i, /unusual traffic from your/i,
  /select all squares|choose all images|verify you are a human/i,
  /لحظة…|لحظة\.\.\.|تحقق من إنك بشر|تحقق من انك بشر|أكمل التحقق|الرجاء الانتظار/i
];

// بوابة الوجهة بتتأكد تاني بعد التنقل: التحويل (redirect) أو لينك جوّه الصفحة
// ممكن يوصل لعنوان داخلي حتى لو الرابط اللي ادّيناه كان عام. الفحص هنا
// بيغطي كل تنقل بيمشي من نفس الدالة.
function assertPublic(url) {
  const hosts = require('../security/hosts');
  const v = hosts.checkDestination(String(url || ''));
  if (!v.ok) {
    const err = new Error(`وجهة داخلية: ${v.reason}`);
    err.code = 'PRIVATE_DESTINATION';
    throw err;
  }
}

async function goto(page, url, timeoutMs) {
  assertPublic(url);
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  const status = res ? res.status() : null;
  await settle(page);
  // الصفحة اللي وصلنا لها فعلًا، مش اللي طلبناها.
  try { assertPublic(page.url()); } catch (err) {
    try { await page.goto('about:blank'); } catch (_) {}
    throw err;
  }
  return status;
}

// بنستنى الصفحة تهدى: الشبكة تخلص، وبعدها شوية وقت للجافاسكريبت يبني الفورم.
// من غير ده، المواقع اللي بتتبني بالجافاسكريبت بتتقري فاضية.
async function settle(page, ms = 700) {
  try { await page.waitForLoadState('load', { timeout: 3000 }); } catch (_) {}
  try { await page.waitForLoadState('networkidle', { timeout: 2500 }); } catch (_) {}
  try { await page.waitForTimeout(ms); } catch (_) {}
}

// بيدوّر على خانات الإدخال الظاهرة في كل الإطارات، وبيحط لكل واحدة علامة
// data-nolx-idx عشان نقدر نكتب فيها بعد كده بالرقم.
function collectFieldsInPage() {
  const out = [];
  const nodes = document.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  nodes.forEach((el) => {
    const r = el.getBoundingClientRect();
    const st = window.getComputedStyle(el);
    const type = (el.getAttribute('type') || '').toLowerCase();
    const visible = r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none' && type !== 'hidden';
    if (!visible) return;
    let label = '';
    if (el.labels && el.labels.length) label = (el.labels[0].innerText || '').trim();
    if (!label && el.getAttribute('aria-label')) label = el.getAttribute('aria-label').trim();
    if (!label && el.id) {
      try {
        const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (l) label = (l.innerText || '').trim();
      } catch (_) {}
    }
    if (!label && el.getAttribute('placeholder')) label = el.getAttribute('placeholder').trim();
    if (!label && el.getAttribute('name')) label = el.getAttribute('name').trim();
    const idx = out.length;
    try { el.setAttribute('data-nolx-idx', String(idx)); } catch (_) {}
    out.push({
      index: idx,
      tag: el.tagName.toLowerCase(),
      type: type || (el.tagName.toLowerCase() === 'input' ? 'text' : el.tagName.toLowerCase()),
      name: (el.getAttribute('name') || '').slice(0, 40),
      id: (el.id || '').slice(0, 40),
      placeholder: (el.getAttribute('placeholder') || '').slice(0, 50),
      label: label.slice(0, 60)
    });
  });
  return out;
}

async function listFields(page) {
  const all = [];
  const frames = page.frames ? page.frames() : [page.mainFrame()];
  for (const frame of frames) {
    let found = [];
    try { found = await frame.evaluate(collectFieldsInPage); } catch (_) { continue; }
    if (!Array.isArray(found) || !found.length) continue;
    for (const f of found) {
      all.push({ ...f, index: all.length });
    }
  }
  return all;
}

// ============ شجرة العناصر القابلة للاستخدام ============
// المواقع الحديثة بتبني أزرار من div وsvg من غير أي نص. البحث بالكلام مش بيلاقيها.
// الدالة دي بتلم كل حاجة قابلة للضغط، وبتدي كل واحدة رقم ref، وبتحاول تطلع اسمها
// من aria-label أو title أو alt أو النص اللي حواليها.
function collectTreeInPage() {
  const out = [];
  const seen = new Set();
  const nameOf = (el) => {
    const pick = (v) => (v || '').replace(/\s+/g, ' ').trim();
    let n = pick(el.getAttribute('aria-label')) || pick(el.getAttribute('title'));
    if (!n) {
      const img = el.querySelector && el.querySelector('img[alt]');
      if (img) n = pick(img.getAttribute('alt'));
    }
    if (!n) n = pick(el.innerText || el.textContent);
    if (!n) {
      const ph = el.getAttribute('placeholder');
      if (ph) n = pick(ph);
    }
    if (!n) {
      const cls = (el.getAttribute('class') || '');
      if (/user|profile|avatar|account|login|signin/i.test(cls)) n = '(أيقونة ' + cls.split(/\s+/)[0].slice(0, 24) + ')';
    }
    return n.slice(0, 70);
  };
  const push = (el, role) => {
    if (seen.has(el)) return;
    const r = el.getBoundingClientRect();
    const st = window.getComputedStyle(el);
    if (r.width < 6 || r.height < 6) return;
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return;
    seen.add(el);
    const ref = out.length;
    try { el.setAttribute('data-nolx-ref', String(ref)); } catch (_) {}
    const tag = el.tagName.toLowerCase();
    let href = '';
    try {
      if (tag === 'a') href = el.href || '';
      else {
        const inner = el.querySelector && el.querySelector('a[href]');
        if (inner) href = inner.href || '';
      }
    } catch (_) {}
    out.push({
      ref,
      role: role || el.getAttribute('role') || tag,
      name: nameOf(el),
      tag,
      type: (el.getAttribute('type') || '').toLowerCase(),
      placeholder: (el.getAttribute('placeholder') || '').slice(0, 50),
      href: String(href || '').slice(0, 160)
    });
  };

  document.querySelectorAll('a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [tabindex]:not([tabindex="-1"])')
    .forEach((el) => push(el, el.getAttribute('role') || null));

  document.querySelectorAll('svg, img').forEach((ic) => {
    let el = ic.parentElement;
    let hops = 0;
    while (el && hops < 4) {
      const st = window.getComputedStyle(el);
      if (st.cursor === 'pointer') { push(el, 'icon-button'); break; }
      el = el.parentElement; hops += 1;
    }
  });

  return out;
}

async function snapshot(page, mode) {
  if (mode === 'aria') {
    try {
      return await snapshotAria(page);
    } catch (_) {
      // أي مشكلة في الشجرة الجديدة = نرجع للطريقة القديمة بدل ما نقف
    }
  }
  const items = [];
  const frames = page.frames ? page.frames() : [page.mainFrame()];
  for (const frame of frames) {
    let found = [];
    try { found = await frame.evaluate(collectTreeInPage); } catch (_) { continue; }
    if (!Array.isArray(found)) continue;
    for (const it of found) items.push({ ...it, ref: items.length });
  }
  return items;
}

function treeBlock(items, limit) {
  const lim = limit || 60;
  if (!items || !items.length) return 'شجرة العناصر: مفيش حاجة قابلة للضغط ظاهرة.';
  const lines = items.slice(0, lim).map((it) => {
    const bits = [it.role];
    if (it.type && it.type !== 'text') bits.push(it.type);
    const nm = it.name ? ' «' + it.name + '»' : '';
    const url = it.href && !/^javascript:/i.test(it.href) ? ' → ' + it.href : '';
    const st = it.state ? ' (' + it.state + ')' : '';
    return '  [' + it.ref + '] ' + bits.join('/') + nm + st + url;
  });
  const more = items.length > lim ? '\n  ... وفيه ' + (items.length - lim) + ' غيرهم' : '';
  return 'شجرة العناصر (فيه لينك؟ تقدر تفتحه مباشرة بـbrowser_open بدل ما تدوس عليه):\n' + lines.join('\n') + more;
}

function fieldsBlock(fields) {
  if (!fields || !fields.length) {
    return 'خانات الإدخال: مفيش ولا خانة ظاهرة. لو الصفحة المفروض فيها فورم، استنى ثانية واقراها تاني بـbrowser_read قبل ما تسأل صاحبك.';
  }
  const lines = fields.map((f) => {
    const bits = [];
    if (f.label) bits.push('اسمها "' + f.label + '"');
    if (f.placeholder && f.placeholder !== f.label) bits.push('مكتوب جواها "' + f.placeholder + '"');
    if (f.type && f.type !== 'text') bits.push('نوع ' + f.type);
    return '  [' + f.index + '] ' + f.tag + (bits.length ? ' — ' + bits.join('، ') : '');
  });
  return 'خانات الإدخال (اكتب فيها بـbrowser_type مع field_index):\n' + lines.join('\n');
}

async function detectBlock(page) {
  // صفحة خطأ محلية (فشل تنقل) مش حماية من الموقع
  try { if (/^chrome-error:/.test(page.url())) return { blocked: false, errorPage: true }; } catch (_) {}
  // صفحات الحماية (Cloudflare وغيره) بتبني عنوانها ومحتواها بعد التنقل بشوية.
  // لو قريت بدري بتلاقي عنوان فاضي ومحتوى فاضي، فبتعدي كأنها صفحة عادية.
  // بنعيد القراءة شوية قبل ما نحكم إنها مش محجوبة.
  for (let attempt = 0; attempt < 3; attempt++) {
    let title = '';
    let body = '';
    try { title = await page.title(); } catch (_) {}
    try { body = (await page.innerText('body')).slice(0, 600); } catch (_) {}
    // العلامة لازم تكون في العنوان أو أول الصفحة — مش أي كلمة "captcha" في مقال
    const hit = BLOCK_PATTERNS.find((re) => re.test(title) || re.test(body));
    if (hit) return { blocked: true, reason: `الصفحة فيها علامة حماية (${String(hit).slice(1, 40)})` };
    // فيه محتوى حقيقي؟ خلاص، مش محجوبة
    if ((title && title.trim()) || body.trim().length > 40) return { blocked: false };
    try { await page.waitForTimeout(500); } catch (_) { return { blocked: false }; }
  }
  return { blocked: false };
}

// وصف العنصر اللي هيتضغط: اسمه زي ما قارئ الشاشة بيشوفه، ودوره، وفورم لو فيه.
async function describeTarget(locator) {
  try {
    return await locator.evaluate((el) => {
      const name = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '')
        .replace(/\s+/g, ' ').trim().slice(0, 80);
      const role = el.getAttribute('role') || el.tagName.toLowerCase();
      const form = el.closest && el.closest('form');
      return { name, role, formAction: form ? String(form.getAttribute('action') || '') : '' };
    });
  } catch (_) {
    return { name: '', role: '', formAction: '' };
  }
}

// هل فيه طبقة فوق العنصر (كوكيز/مودال) بتمنع الضغط؟ بترجع وصف الطبقة أو ''
async function coveredBy(page, locator) {
  try {
    return await locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || top === el || el.contains(top) || top.contains(el)) return '';
      return (top.innerText || top.tagName || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    });
  } catch (_) {
    return '';
  }
}

// شجرة العناصر الحقيقية من Playwright (aria snapshot mode ai): أسماء وأدوار
// محسوبة زي ما قارئ الشاشة بيشوفها، مش تخمين من كلاس CSS.
const ACTION_ROLES = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio',
  'combobox', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch',
  'slider', 'spinbutton', 'listbox']);
const INFO_ROLES = new Set(['heading', 'img', 'dialog', 'alert', 'alertdialog', 'status',
  'navigation', 'main', 'banner', 'contentinfo', 'form', 'search', 'tablist', 'menu']);

function parseAriaSnapshot(raw) {
  const lines = String(raw || '').split('\n');
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)-\s+([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/);
    if (!m) continue;
    const role = m[2];
    const name = (m[3] || '').replace(/\\"/g, '"').trim();
    const tail = m[4] || '';
    const refM = tail.match(/\[ref=(e\d+)\]/);
    if (!refM) continue;
    if (!ACTION_ROLES.has(role) && !INFO_ROLES.has(role)) continue;
    const states = [];
    for (const st of ['disabled', 'checked', 'expanded', 'selected', 'pressed', 'required']) {
      if (new RegExp('\\[' + st + '(=[^\\]]*)?\\]').test(tail)) states.push(st);
    }
    const lvl = tail.match(/\[level=(\d+)\]/);
    if (lvl) states.push('h' + lvl[1]);
    let href = '';
    const next = lines[i + 1] || '';
    const um = next.match(/\/url:\s*(\S+)/);
    if (um) href = um[1];
    items.push({ ref: refM[1], role, name, href, state: states.join(','), tag: role });
  }
  return items;
}

async function snapshotAria(page) {
  if (typeof page.ariaSnapshot !== 'function') throw new Error('ariaSnapshot مش موجودة في نسخة Playwright دي');
  const raw = await page.ariaSnapshot({ mode: 'ai' });
  const items = parseAriaSnapshot(raw);
  if (!items.length) throw new Error('aria snapshot رجعت فاضية');
  return items;
}

async function findLocator(page, args, timeoutMs) {
  const a = args || {};
  const { selector, role, name, text, placeholder, ref } = a;
  // الأدوات بتبعت field_index، والكود الداخلي بيستخدم fieldIndex — لازم نقبل الاتنين
  const fieldIndex = a.fieldIndex !== undefined ? a.fieldIndex : a.field_index;
  const errors = [];
  if (ref !== undefined && ref !== null && ref !== '') {
    // مراجع الشجرة الجديدة نصية زي e34
    if (/^e\d+$/.test(String(ref))) {
      try {
        const loc = page.locator('aria-ref=' + String(ref));
        if (await loc.count()) return { locator: loc.first(), via: 'ref ' + ref };
      } catch (_) {}
      errors.push('ref ' + ref + ': مش موجود، اعمل browser_snapshot تاني');
    }
    const r = /^\d+$/.test(String(ref)) ? Number(ref) : NaN;
    const grabRef = async () => {
      if (!Number.isFinite(r)) return null;
      for (const frame of page.frames()) {
        try {
          const loc = frame.locator('[data-nolx-ref="' + r + '"]');
          if (await loc.count()) return loc.first();
        } catch (_) {}
      }
      return null;
    };
    let hitRef = await grabRef();
    if (!hitRef) { try { await snapshot(page); } catch (_) {} hitRef = await grabRef(); }
    if (hitRef) return { locator: hitRef, via: 'ref ' + r };
    errors.push('ref ' + r + ': مش موجود، اعمل browser_snapshot تاني');
  }
  if (fieldIndex !== undefined && fieldIndex !== null && fieldIndex !== '') {
    const idx = Number(fieldIndex);
    const grab = async () => {
      for (const frame of page.frames()) {
        try {
          const loc = frame.locator('[data-nolx-idx="' + idx + '"]');
          if (await loc.count()) return loc.first();
        } catch (_) {}
      }
      return null;
    };
    let hit = await grab();
    if (!hit) { try { await listFields(page); } catch (_) {} hit = await grab(); }
    if (hit) return { locator: hit, via: 'خانة رقم ' + idx };
    errors.push('خانة رقم ' + idx + ': مش موجودة، اقرا الصفحة تاني بـbrowser_read');
  }
  // لازم تتعرف قبل أي استخدام. زمان كانت معرّفة بعد فرع placeholder، فأي بحث
  // بـplaceholder كان بيرمي ReferenceError ("Cannot access 'tryIt' before initialization")
  // ويرجع "فشل الكتابة" بدل ما يلاقي الخانة.
  const tryIt = async (label, factory) => {
    try {
      const loc = factory();
      const count = await loc.count();
      if (count === 0) { errors.push(`${label}: مفيش عنصر`); return null; }
      return loc.first();
    } catch (err) {
      errors.push(`${label}: ${err.message}`);
      return null;
    }
  };

  if (placeholder) {
    const loc = await tryIt('placeholder~"' + String(placeholder).slice(0, 30) + '"', () => page.getByPlaceholder(placeholder, { exact: false }));
    if (loc) return { locator: loc, via: 'placeholder' };
  }

  if (role) {
    const loc = await tryIt(`role=${role}${name ? ` name=${name}` : ''}`, () =>
      name ? page.getByRole(role, { name }) : page.getByRole(role));
    if (loc) return { locator: loc, via: 'role' };
  }
  if (text) {
    const loc = await tryIt(`نص="${String(text).slice(0, 40)}"`, () => page.getByText(text, { exact: false }));
    if (loc) return { locator: loc, via: 'text' };
  }
  if (selector) {
    const loc = await tryIt(`selector=${selector}`, () => page.locator(selector));
    if (loc) return { locator: loc, via: 'selector' };
  }
  return { locator: null, errors };
}

// أقسام الموقع: لينكات الهيدر والفوتر. الموديل بيضيع في الصفحة الرئيسية لأنه
// مش شايف إن فيه قسم اسمه "المحاضرات" مثلاً. بنطلّعها له فوق عشان يختار منها.
async function siteNav(page) {
  try {
    return await page.evaluate(() => {
      const seen = new Set();
      const out = [];
      const roots = document.querySelectorAll('header, nav, footer, [role=navigation]');
      const scope = roots.length ? Array.from(roots) : [document.body];
      scope.forEach((root) => {
        root.querySelectorAll('a[href]').forEach((a) => {
          const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text || text.length > 40) return;
          const href = a.href || '';
          if (!/^https?:/i.test(href)) return;
          const key = text + '|' + href;
          if (seen.has(key)) return;
          seen.add(key);
          out.push({ text, href });
        });
      });
      return out.slice(0, 25);
    });
  } catch (_) {
    return [];
  }
}

// لينكات الصفحة كنص + رابط، عشان الموديل يفتح اللي عايزه مباشرة
// بدل ما يدوس ويضيع.
async function pageLinks(page, limit) {
  try {
    return await page.evaluate((lim) => {
      const seen = new Set();
      const out = [];
      document.querySelectorAll('a[href]').forEach((a) => {
        const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
        const href = a.href || '';
        if (!text || text.length > 50 || !/^https?:/i.test(href)) return;
        const key = text + '|' + href;
        if (seen.has(key)) return;
        const r = a.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        seen.add(key);
        out.push({ text, href });
      });
      return out.slice(0, lim);
    }, limit || 30);
  } catch (_) {
    return [];
  }
}

function linksBlock(items) {
  if (!items || !items.length) return '';
  const lines = ['لينكات الصفحة (افتح اللي محتاجه بـbrowser_open بالرابط ده مباشرة):'];
  items.forEach((l) => lines.push(`- ${l.text} => ${l.href}`));
  return lines.join('\n');
}

function navBlock(items) {
  if (!items || !items.length) return '';
  const lines = ['أقسام الموقع (لو محتاج حاجة جواه، ادخل من هنا بدل ما تقف في الصفحة دي):'];
  items.forEach((l) => lines.push(`- ${l.text} => ${l.href}`));
  return lines.join('\n');
}

async function pageSummary(page) {
  let title = '';
  let url = '';
  try { title = await page.title(); } catch (_) {}
  try { url = page.url(); } catch (_) {}
  let text = '';
  try { text = await page.innerText('body'); } catch (_) {}
  let fields = [];
  try { fields = await listFields(page); } catch (_) {}
  const nav = await siteNav(page);
  const links = await pageLinks(page, 30);
  return { title, url, text, fields, nav, links };
}

module.exports = { goto, settle, detectBlock, coveredBy, describeTarget, findLocator, pageSummary, listFields, fieldsBlock, snapshot, treeBlock, siteNav, navBlock, pageLinks, linksBlock };
