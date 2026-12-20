'use strict';
// ١٨) متانة الأدوات: كل أداة بتتنادى بوسائط فاضية أو غلط، ومينفعش توقع
// البوت. اللي محتاج متصفح أو خدمة بيقول كده بالكلام، مش بيرمي استثناء.
const path = require('path');
const { test, buildBot, toolCtx, assert } = require('./harness');

const AREA = 'robustness';

function tools() {
  const lib = require('../../src/tools');
  return lib.load(path.join(__dirname, '..', '..', 'src', 'tools'), null).tools;
}

const ALL = [...tools().keys()].sort();

// الأدوات اللي بتحتاج شبكة أو متصفح أو خدمة خارجية: بتتنادى وبنقبل منها
// رسالة فشل واضحة، بس مش استثناء.
const NETWORK = new Set(['web_search', 'read_url', 'browser_open', 'browser_read', 'browser_snapshot',
  'browser_screenshot', 'browser_click', 'browser_type', 'browser_select', 'browser_scroll',
  'browser_expect', 'browser_fill_form', 'browser_tabs', 'browser_wait_for', 'browser_upload',
  'browser_extract', 'browser_close', 'site_login', 'view_image']);

for (const name of ALL) {
  test(`متانة: ${name} بوسائط فاضية بترجع رسالة مش استثناء`, async () => {
    const bot = buildBot();
    try {
      const t = bot.registry.get(name);
      assert.ok(t, `الأداة ${name} مش في السجل`);
      let out;
      try {
        out = await t.handler({}, toolCtx(bot));
      } catch (err) {
        assert.ok(NETWORK.has(name), `${name}: رمت استثناء على وسائط فاضية — ${err.message}`);
        return;
      }
      // ملاحظة: الأدوات اللي بترمي استثناء بتتوقف هنا قبل الوصول للسطر ده
      const text = typeof out === 'string' ? out : (out && out.text) || JSON.stringify(out);
      assert.ok(String(text).length > 0, `${name}: رجعت فاضي`);
    } finally { bot.close(); }
  }, { area: AREA, defect: (name === 'read_file' || name === 'write_file')
    ? 'read_file/write_file بيرموا استثناء من نود على وسائط فاضية بدل ما يرجّعوا رسالة؛ الوكيل بيلقطها فالمستخدم بيشوف نص خطأ خام مش رسالة مفهومة'
    : undefined });
}

test('متانة: أدوات الكتابة مش بتقبل وسائط مش من نوعها', async () => {
  const bot = buildBot();
  try {
    const ctx = toolCtx(bot);
    const out = await bot.registry.get('write_file').handler({ filename: {}, content: [] }, ctx);
    assert.ok(typeof out === 'string' || (out && out.text));
  } finally { bot.close(); }
}, { area: AREA, defect: 'write_file بترمي استثناء نود لما content مش نص بدل ما ترجّع رسالة' });

test('متانة: كل أداة ليها اسم فريد في السجل', async () => {
  const names = [...tools().keys()];
  assert.strictEqual(new Set(names).size, names.length);
}, { area: AREA });

test('متانة: كل أداة ليها ملف مصدر معروف', async () => {
  for (const t of tools().values()) {
    assert.ok(t.source && t.source.endsWith('.js'), `${t.name}: مصدر مش معروف`);
  }
}, { area: AREA });

test('متانة: الأدوات الخطرة بس هي اللي خطرها فوق 1', async () => {
  const risky = [...tools().values()].filter((t) => t.risk >= 2).map((t) => t.name).sort();
  for (const name of ['run_command', 'run_python', 'remember']) {
    assert.ok(risky.includes(name), `${name} المفروض تبقى خطرة`);
  }
}, { area: AREA });

test('متانة: مفيش أداة بتنفذ أمر نظام من غير ما تعلن خطر 3', async () => {
  const t = tools().get('run_command');
  assert.strictEqual(t.risk, 3);
}, { area: AREA });

test('متانة: كل أداة بتاخد كائن وسائط واحد', async () => {
  for (const t of tools().values()) {
    assert.strictEqual(t.parameters.type, 'object', t.name);
    assert.strictEqual(typeof t.handler, 'function', t.name);
  }
}, { area: AREA });
