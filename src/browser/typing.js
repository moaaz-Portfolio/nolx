'use strict';
// الكتابة في الخانات زي الإنسان، والتأكد إن اللي اتكتب موجود فعلاً.
//
// السبب: مواقع كتير (تيك توك وأمثاله) بتبني الخانة بمكوّن بيرفض أي قيمة
// بتتحط جوه الخانة على طول، وبيمشي ورا أحداث الكيبورد الحقيقية بس. الكود
// القديم كان بيعمل fill() — بتحط القيمة في الخانة وتطلق حدث input صناعي.
// الموقع بيشوف الحدث مش من المستخدم، بيرجّع القيمة زي ما كانت، والكود كان
// بيكمّل ويقول "كتبت" من غير ما يتأكد إن فيه حاجة اتكتبت.

const rnd = (min, max) => Math.floor(min + Math.random() * (max - min));

function norm(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

async function readValue(locator) {
  try { return await locator.inputValue({ timeout: 3000 }); } catch (_) {}
  // contenteditable (محررات التعليقات والرسائل) ملهاش value
  try {
    const ce = await locator.evaluate((el) => (el && el.isContentEditable ? (el.innerText || el.textContent || '') : null));
    if (ce !== null) return ce;
  } catch (_) {}
  try {
    return await locator.evaluate((el) => (el && el.value != null ? String(el.value) : ''));
  } catch (_) {
    return null;
  }
}

async function focusField(page, locator) {
  try { await locator.scrollIntoViewIfNeeded({ timeout: 5000 }); } catch (_) {}
  try {
    await locator.click({ timeout: 8000 });
    return 'click';
  } catch (_) {
    try { await locator.focus({ timeout: 3000 }); return 'focus'; } catch (_) { return 'none'; }
  }
}

async function clearField(page, locator) {
  // مسح بأحداث كيبورد حقيقية الأول (زي ما المستخدم بيعمل)، والـfill آخر حل
  try {
    await locator.press('Control+A');
    await locator.press('Backspace');
  } catch (_) {}
  const v = await readValue(locator);
  if (v) { try { await locator.fill(''); } catch (_) {} }
}

// إطلاق input و change بعد الكتابة. بعض المكوّنات بتقرا القيمة في الحدث ده.
async function fireInputEvents(locator) {
  try {
    await locator.evaluate((el) => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  } catch (_) {}
}

// كتابة حرف حرف بأحداث كيبورد حقيقية وبفرق وقت عشوائي
async function typeSlow(page, text, { minDelay = 45, maxDelay = 130 } = {}) {
  for (const ch of String(text)) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(rnd(minDelay, maxDelay));
  }
}

// بيملا الخانة ويشوف بعينه إن القيمة استقرت. بيرجع { ok, value, attempts, via }
async function fillVerified(page, locator, value, opts = {}) {
  const want = String(value == null ? '' : value);
  const attempts = [];
  // خانة عليها maxlength بتقص القيمة — ده نجاح مش رفض
  const accepts = (got) => {
    const g = norm(got);
    const w = norm(want);
    return g === w || (g.length > 0 && w.startsWith(g));
  };

  // ١) كليك على الخانة، مسح، وبعدها كتابة سريعة نسبيًا
  await focusField(page, locator);
  await clearField(page, locator);
  let method = 'type';
  try {
    await locator.pressSequentially(want, { delay: opts.delay || 40, timeout: opts.timeoutMs || 20000 });
  } catch (_) {
    try { await typeSlow(page, want); } catch (_) { method = 'none'; }
  }
  await fireInputEvents(locator);
  let got = await readValue(locator);
  attempts.push({ via: 'click+type', got });
  if (accepts(got)) return { ok: true, value: got, attempts, via: 'click+type' };

  // ٢) أبطأ: كليك تاني، حرف حرف بمهل، وبعدها blur عشان change يطلع
  await focusField(page, locator);
  await clearField(page, locator);
  try { await typeSlow(page, want); } catch (_) {}
  await fireInputEvents(locator);
  try { await locator.evaluate((el) => el.blur()); } catch (_) {}
  got = await readValue(locator);
  attempts.push({ via: 'slow_keys', got });
  if (accepts(got)) return { ok: true, value: got, attempts, via: 'slow_keys' };

  // ٣) آخر حل: fill مباشر — للفورمات البسيطة اللي مش بتقرا أحداث الكيبورد
  try {
    await locator.fill(want, { timeout: 5000 });
    await fireInputEvents(locator);
  } catch (_) {}
  got = await readValue(locator);
  attempts.push({ via: 'fill', got });
  if (accepts(got)) return { ok: true, value: got, attempts, via: 'fill' };

  return { ok: false, value: got, attempts, via: null };
}

// وصف الخانة بكلام يتبعت لصاحبك: إيه هي وفين
async function describeField(locator, fallbackIndex = null) {
  const info = await locator.evaluate((el) => {
    const labelOf = () => {
      if (el.getAttribute && el.getAttribute('aria-label')) return el.getAttribute('aria-label');
      if (el.id) {
        const l = document.querySelector(`label[for="${el.id}"]`);
        if (l && l.textContent) return l.textContent.trim();
      }
      const wrap = el.closest && el.closest('label');
      if (wrap && wrap.textContent) return wrap.textContent.trim();
      return '';
    };
    return {
      label: labelOf(),
      placeholder: el.getAttribute ? (el.getAttribute('placeholder') || '') : '',
      name: el.getAttribute ? (el.getAttribute('name') || '') : '',
      type: (el.getAttribute && el.getAttribute('type')) || 'text',
      id: el.id || ''
    };
  }).catch(() => ({}));
  const label = info.label || info.placeholder || info.name || info.id || (fallbackIndex !== null ? `خانة ${fallbackIndex}` : 'الخانة');
  return { ...info, label };
}

// القيمة اللي تتقال لصاحبك: الباسورد مبيتطبعش أبدًا.
// خانة سرية: باسورد، PIN، كود تحقق، توكن. القيمة دي متطبعش في أي نتيجة
// أداة — النتيجة بتروح للموديل ولسجل المهمة ولرسالة الحالة في الشات.
async function isSensitiveField(locator) {
  try {
    return await locator.evaluate((el) => {
      const type = String((el && el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
      if (type === 'password') return true;
      const label = [el && el.getAttribute && el.getAttribute('name'), el && el.getAttribute && el.getAttribute('id'),
        el && el.getAttribute && el.getAttribute('placeholder'), el && el.getAttribute && el.getAttribute('autocomplete')]
        .filter(Boolean).join(' ').toLowerCase();
      return /pass|pwd|otp|pin|code|secret|token|one-?time/.test(label);
    });
  } catch (_) {
    return false;
  }
}

function valueForAsk(value, fieldType) {
  if (String(fieldType || '').toLowerCase() === 'password') return 'الباسورد بتاعك';
  const v = String(value == null ? '' : value);
  return v.length > 60 ? v.slice(0, 60) + '…' : v;
}

// رسالة الطلب لما الخانة ترفض. بتقول بالظبط إيه يتكتب فين، وبتعرض إننا نكمل
// من هناك أول ما يبعته.
function askMessage({ field, value, tries = [], reason = '' }) {
  const type = String((field && field.type) || 'text').toLowerCase();
  const label = (field && field.label) || 'الخانة';
  const what = valueForAsk(value, type);
  const lines = [
    `⚠️ مش قادر أكتب في ${type === 'password' ? 'خانة الباسورد' : `خانة "${label}"`} — الموقع بيرفض الكتابة الآلية ومسح اللي بيتكتب.`,
    `${reason ? reason + ' ' : ''}جربت ${tries.length || 2} طرق مختلفة (كتابة حرف حرف بأحداث كيبورد، وبعدها كتابة أبطأ).`,
    '',
    `اللي محتاجه منك: ${type === 'password' ? 'اكتب الباسورد' : `اكتب ${what ? `"${what}"` : 'القيمة'}`} في ${type === 'password' ? 'خانة الباسورد' : `خانة "${label}"`} بنفسك.`,
    'ابعتلي هنا أول ما تخلص (أو ابعت القيمة لو عايزني أحاول تاني) وأنا هكمّل من عندها على طول.'
  ];
  return lines.join('\n');
}

// خانات الكود (OTP): صفحة فيها خانة لكل رقم. بنكتشفها ونكتب رقم في كل خانة.
// بنحطلها سمة مؤقتة عشان نلاقيها من غير ما نعتمد على ترتيب أو ids غريبة.
async function codeBoxes(page, locator) {
  let info = null;
  try {
    info = await locator.evaluate((el) => {
      const max = Number(el.getAttribute('maxlength') || 0);
      const inputMode = String(el.getAttribute('inputmode') || '');
      const scope = el.closest('form') || el.parentElement || document.body;
      const boxes = [...scope.querySelectorAll('input')].filter((i) => Number(i.getAttribute('maxlength') || 0) === 1);
      if (boxes.length < 2) return null;
      // الخانة نفسها لازم تكون من ضمنهم، وإلا يبقى ده مش كود
      if (!boxes.includes(el) && max !== 1 && inputMode !== 'numeric') return null;
      const tag = 'nolx-code-' + Math.random().toString(36).slice(2, 8);
      boxes.forEach((b, i) => b.setAttribute('data-nolx-code', tag + '-' + i));
      return { tag, count: boxes.length };
    });
  } catch (_) {
    return null;
  }
  if (!info || info.count < 2) return null;
  const boxes = [];
  for (let i = 0; i < info.count; i++) boxes.push(page.locator(`[data-nolx-code="${info.tag}-${i}"]`).first());
  return boxes;
}

// بيكتب كود في خانات OTP: رقم في كل خانة، وبيتأكد إن الخانات فيها الكود.
async function fillCode(page, locator, code) {
  const digits = String(code == null ? '' : code).replace(/\s+/g, '');
  const boxes = await codeBoxes(page, locator);
  if (boxes && boxes.length >= 2) {
    for (let i = 0; i < Math.min(digits.length, boxes.length); i++) {
      await focusField(page, boxes[i]);
      try { await boxes[i].pressSequentially(digits[i], { delay: rnd(40, 110) }); } catch (_) {
        try { await page.keyboard.type(digits[i]); } catch (_) {}
      }
      await page.waitForTimeout(rnd(50, 140));
    }
    const values = [];
    for (const box of boxes) values.push(String((await readValue(box)) || ''));
    if (norm(values.join('')) === norm(digits)) return { ok: true, values, boxes: boxes.length, via: 'one_per_box' };

    // محاولة تانية: الكود كله في أول خانة (بعض الصفحات بتوزعه لوحدها)
    await focusField(page, boxes[0]);
    await clearField(page, boxes[0]);
    try { await boxes[0].pressSequentially(digits, { delay: 60 }); } catch (_) {}
    const again = [];
    for (const box of boxes) again.push(String((await readValue(box)) || ''));
    if (norm(again.join('')) === norm(digits)) return { ok: true, values: again, boxes: boxes.length, via: 'whole_in_first' };
    return { ok: false, values: again, boxes: boxes.length, via: null, attempts: [{ via: 'one_per_box', got: values.join('') }, { via: 'whole_in_first', got: again.join('') }] };
  }
  // خانة واحدة فيها الكود كله
  const res = await fillVerified(page, locator, digits);
  return { ...res, boxes: 0 };
}

module.exports = { isSensitiveField,
  fillVerified, fillCode, codeBoxes, readValue, focusField, clearField, fireInputEvents,
  typeSlow, describeField, valueForAsk, askMessage, norm
};
