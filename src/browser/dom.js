'use strict';
// عمليات على الصفحة نفسها: استنى، تحقق، استخرج، اختار، ارفع، اسكرول.
//
// القاعدة اللي الملف ده مبني عليها: كل دالة بترجع الدليل اللي شافته (الرابط،
// العنوان، النص اللي في الصفحة)، مش كلام. عشان البوت ميقولش "تم" وهو مش شايف حاجة.
const nav = require('./navigation');

function norm(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

async function frameTexts(page) {
  const parts = [];
  for (const frame of page.frames()) {
    try { parts.push(await frame.innerText('body')); } catch (_) {}
  }
  return parts.join('\n');
}

async function urlOf(page) {
  try { return page.url(); } catch (_) { return ''; }
}

async function titleOf(page) {
  try { return await page.title(); } catch (_) { return ''; }
}

// الدليل: اللي الصفحة بتقوله دلوقتي بالظبط
async function evidence(page, limit = 300) {
  const url = await urlOf(page);
  const title = await titleOf(page);
  const text = norm(await frameTexts(page)).slice(0, limit);
  return { url, title, text };
}

async function exists(page, selector) {
  for (const frame of page.frames()) {
    try {
      if (await frame.locator(selector).count()) return true;
    } catch (_) {}
  }
  return false;
}

function safeRegex(pattern) {
  try { return new RegExp(String(pattern)); } catch (_) { return null; }
}

// بتفحص شرط واحد أو أكتر على الصفحة الحالية، وبترجع كل فحص لوحده مع الدليل
async function checkCondition(page, cond = {}, timeoutMs = 5000) {
  const checks = [];
  if (cond.text) {
    const body = norm(await frameTexts(page));
    checks.push({ name: `النص "${norm(cond.text).slice(0, 60)}" موجود`, ok: body.includes(norm(cond.text)) });
  }
  if (cond.text_absent) {
    const body = norm(await frameTexts(page));
    checks.push({ name: `النص "${norm(cond.text_absent).slice(0, 60)}" مش موجود`, ok: !body.includes(norm(cond.text_absent)) });
  }
  if (cond.url_contains) {
    const url = await urlOf(page);
    checks.push({ name: `الرابط فيه "${cond.url_contains}"`, ok: url.includes(String(cond.url_contains)) });
  }
  if (cond.url_matches) {
    const re = safeRegex(cond.url_matches);
    const url = await urlOf(page);
    checks.push({ name: `الرابط يطابق ${cond.url_matches}`, ok: re ? re.test(url) : false });
  }
  if (cond.selector) {
    checks.push({ name: `العنصر "${cond.selector}" موجود`, ok: await exists(page, cond.selector) });
  }
  if (cond.selector_absent) {
    checks.push({ name: `العنصر "${cond.selector_absent}" مش موجود`, ok: !(await exists(page, cond.selector_absent)) });
  }
  if (cond.input_value) {
    const spec = cond.input_value;
    const found = await nav.findLocator(page, {
      selector: spec.selector,
      fieldIndex: spec.field_index,
      placeholder: spec.placeholder
    }, timeoutMs);
    let actual = null;
    if (found.locator) {
      try { actual = await found.locator.inputValue({ timeout: Math.min(3000, timeoutMs) }); } catch (_) { actual = null; }
    }
    const want = spec.equals !== undefined ? String(spec.equals) : null;
    const wantPart = spec.contains !== undefined ? String(spec.contains) : null;
    const ok = actual !== null && (want === null || actual === want) && (wantPart === null || actual.includes(wantPart));
    checks.push({ name: `قيمة الخانة ${want !== null ? `= "${want}"` : `فيها "${wantPart}"`}`, ok });
    if (actual !== null) checks[checks.length - 1].actual = actual;
  }
  return { pass: checks.length > 0 && checks.every((c) => c.ok), checks, empty: checks.length === 0 };
}

// بتستنى لحد ما الشرط يتحقق، أو الوقت يخلص
async function waitFor(page, cond = {}, timeoutMs = 15000, { intervalMs = 250 } = {}) {
  const started = Date.now();
  let loadFailed = false;
  if (cond.load) {
    try {
      await page.waitForLoadState(cond.load === true ? 'load' : String(cond.load), { timeout: timeoutMs });
      if (!cond.text && !cond.text_absent && !cond.selector && !cond.url_contains) {
        return { ok: true, elapsedMs: Date.now() - started, checks: [{ name: `التحميل (${cond.load}) خلص`, ok: true }] };
      }
    } catch (_) {
      loadFailed = true;
    }
  }
  let last = null;
  while (Date.now() - started <= timeoutMs) {
    last = await checkCondition(page, cond, Math.min(4000, timeoutMs));
    if (last.pass) return { ok: true, elapsedMs: Date.now() - started, checks: last.checks };
    if (last.empty) {
      const checks = loadFailed ? [{ name: `التحميل (${cond.load}) مجاش في الوقت`, ok: false }] : [];
      return { ok: false, elapsedMs: Date.now() - started, checks, reason: loadFailed ? '' : 'مفيش شرط اتحدد' };
    }
    await page.waitForTimeout(intervalMs);
  }
  return { ok: false, elapsedMs: Date.now() - started, checks: last ? last.checks : [] };
}

// استخراج صفوف منظمة بدل نص الصفحة كله
async function extract(page, { container = null, fields = [], limit = 20 } = {}) {
  const rows = await page.evaluate(({ container, fields, limit }) => {
    const readOne = (root, f) => {
      let el = null;
      try { el = f.selector ? root.querySelector(f.selector) : root; } catch (_) { return null; }
      if (!el) return null;
      const attr = f.attribute || 'text';
      if (attr === 'text') return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (attr === 'href') return el.href || el.getAttribute('href') || '';
      if (attr === 'src') return el.src || el.getAttribute('src') || '';
      return el.getAttribute(attr) || '';
    };
    const roots = container
      ? Array.from(document.querySelectorAll(container)).slice(0, limit)
      : [document];
    return roots.map((root) => {
      const row = {};
      for (const f of fields) row[f.name] = readOne(root, f);
      return row;
    });
  }, { container, fields, limit });
  return Array.isArray(rows) ? rows : [];
}

// اختيار من قائمة <select> أو من قائمة مخصصة (div/li)
async function choose(page, found, { value, optionText }, timeoutMs) {
  const target = found.locator;
  try {
    if (value !== undefined && value !== null && value !== '') {
      await target.selectOption({ value: String(value) }, { timeout: Math.min(8000, timeoutMs) });
    } else {
      await target.selectOption({ label: String(optionText) }, { timeout: Math.min(8000, timeoutMs) });
    }
    const readback = await target.inputValue().catch(() => null);
    return { ok: true, via: 'select', readback };
  } catch (_) {
    // قائمة مخصصة: بنفتحها وبنضغط النص الظاهر
    try {
      await target.click({ timeout: Math.min(8000, timeoutMs) });
      await page.waitForTimeout(400);
      const option = page.getByText(String(optionText || value), { exact: false }).first();
      await option.click({ timeout: Math.min(8000, timeoutMs) });
      await nav.settle(page, 800);
      const readback = await page.getByText(String(optionText || value), { exact: false }).count().catch(() => 0);
      return { ok: true, via: 'custom', readback: readback ? String(optionText || value) : null };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  }
}

async function scroll(page, { direction = 'down', amount = 0, toSelector = null, times = 1 } = {}) {
  const before = await page.evaluate(() => ({
    y: window.scrollY,
    height: document.documentElement.scrollHeight,
    viewport: window.innerHeight
  })).catch(() => ({ y: 0, height: 0, viewport: 0 }));
  if (toSelector) {
    try {
      await page.locator(toSelector).first().scrollIntoViewIfNeeded({ timeout: 8000 });
    } catch (err) {
      return { ok: false, before, error: String(err.message || err) };
    }
  } else {
    const step = amount > 0 ? amount : Math.max(300, Math.round((before.viewport || 800) * 0.8));
    for (let i = 0; i < Math.max(1, Math.min(10, times)); i++) {
      await page.evaluate((delta) => window.scrollBy(0, delta), direction === 'up' ? -step : step);
      await page.waitForTimeout(350);
    }
  }
  const after = await page.evaluate(() => ({
    y: window.scrollY,
    height: document.documentElement.scrollHeight,
    viewport: window.innerHeight
  })).catch(() => ({ y: 0, height: 0, viewport: 0 }));
  const atBottom = after.height > 0 && after.y + after.viewport >= after.height - 4;
  return { ok: true, before, after, atBottom };
}

async function upload(locator, paths, timeoutMs) {
  await locator.setInputFiles(paths, { timeout: Math.min(30000, timeoutMs) });
  return true;
}

module.exports = { evidence, exists, checkCondition, waitFor, extract, choose, scroll, upload, norm, frameTexts };
