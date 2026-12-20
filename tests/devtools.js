'use strict';
// اختبارات أدوات الشغل على النفس. لكل أداة: المسار السعيد، والمسار اللي بترفض
// فيه. وفوقهم اختبارات بتحاول تكسر القواعد الأمنية نفسها.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { CASES } = require('./devtools-cases');

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function message(err) {
  return String((err && err.message) || err);
}

module.exports = { run };

async function run(test, h) {
  const ROOT = h.ROOT;
  const catalog = require('../src/tools/dev/catalog');
  const protectedPaths = require('../src/security/protected');
  const permissions = require('../src/security/permissions');
  const devtools = require('../src/tools/devtools');

  const config = require('../src/config').load();
  const store = h.openStore(path.join(h.tmpdir('devtools-'), 'd.db'));
  const task = store.tasks.create({ chatId: '111', userId: null, conversationId: null, objective: 'شغل على النفس', grantLevel: 1, maxMinutes: 5 });
  const ctx = { config, db: store.db, tasks: store.tasks, task, logger: quiet, cost: null, chatId: '111' };

  async function call(name, args, override) {
    return catalog.run(name, args || {}, override || ctx);
  }
  async function refusal(name, args, override) {
    try {
      const out = await call(name, args, override);
      return { text: out.text, threw: false };
    } catch (err) {
      return { text: message(err), threw: true, code: err.code };
    }
  }

  // ------------------------------------------------------------------ الكتالوج
  await test('د١. الكتالوج: ٦٨ أداة في ٨ مجموعات، وكل اللي بيغيّر حاجة خطرها 3', async () => {
    const { tools, problems, groups } = catalog.load(null, { fresh: true });
    assert.strictEqual(problems.length, 0, `مشاكل: ${problems.join('; ')}`);
    assert.ok(tools.size >= 50, `عدد الأدوات ${tools.size} أقل من ٥٠`);
    assert.strictEqual(Object.keys(groups).length, 8);
    const counts = {};
    for (const t of tools.values()) counts[t.group] = (counts[t.group] || 0) + 1;
    for (const g of Object.keys(groups)) assert.ok(counts[g] > 0, `مجموعة فاضية: ${g}`);
    for (const t of tools.values()) {
      assert.ok(t.name.startsWith('dev_'), `${t.name} مش بادئ بـdev_`);
      assert.ok(t.description.length >= 10, `${t.name}: وصف قصير`);
      assert.ok(Number.isInteger(t.risk) && t.risk >= 0 && t.risk <= 3, `${t.name}: خطر غلط`);
      if (t.mutates === true) assert.strictEqual(t.risk, 3, `${t.name}: بتغيّر حاجة وخطرها ${t.risk} مش 3`);
    }
  });

  await test('د٢. الاكتشاف: dev_tools بيرجع المجموعات والأدوات من غير ما يحمّل ٥٥ شيمة في السجل', async () => {
    const text = await devtools[0].handler({}, ctx);
    assert.ok(/68 أداة في 8 مجموعات/.test(text), text.slice(0, 200));
    for (const g of ['inspect', 'verify', 'patch', 'research', 'diag', 'util', 'gaps', 'capability']) assert.ok(text.includes(g), `مفيش ${g}`);
    const filtered = await devtools[0].handler({ query: 'logs' }, ctx);
    assert.ok(filtered.includes('dev_read_logs'), filtered.slice(0, 300));
    const byGroup = await devtools[0].handler({ group: 'util' }, ctx);
    assert.ok(byGroup.includes('dev_shell') && !byGroup.includes('dev_read_logs'), byGroup.slice(0, 300));
    // الأدوات الداخلية مش في سجل الأدوات اللي الموديل بياخده كل جولة
    const registryLib = require('../src/tools');
    const loaded = registryLib.load(path.join(ROOT, 'src', 'tools'), null);
    const names = [...loaded.tools.keys()];
    assert.ok(names.includes('dev_tools') && names.includes('dev_tool_run') && names.includes('dev_tool_schema'));
    const leaked = [...catalog.load().tools.keys()].filter((n) => names.includes(n));
    assert.deepStrictEqual(leaked, [], `أدوات داخلية اتسجلت في السجل العام: ${leaked.join(', ')}`);
  });

  await test('د٣. الشيمة: dev_tool_schema بيرجع شيمة كاملة، وبيرفض اسم مش موجود', async () => {
    const text = await devtools[1].handler({ name: 'dev_apply_patch' }, ctx);
    const schema = JSON.parse(text);
    assert.strictEqual(schema.name, 'dev_apply_patch');
    assert.strictEqual(schema.risk, 3);
    assert.strictEqual(schema.mutates, true);
    assert.ok(schema.parameters.properties.path);
    const missing = await devtools[1].handler({ name: 'dev_nope' }, ctx);
    assert.ok(/مفيش أداة/.test(missing), missing);
  });

  await test('د٤. الخطر: خطر الاستدعاء بيتحسب من الأداة الداخلية (قراءة 0، تغيير 3)', async () => {
    const runTool = devtools[2];
    const read = permissions.effectiveRisk(runTool, { tool: 'dev_tree' }, config);
    const write = permissions.effectiveRisk(runTool, { tool: 'dev_apply_patch' }, config);
    const unknown = permissions.effectiveRisk(runTool, { tool: 'nope' }, config);
    assert.strictEqual(read, 0);
    assert.strictEqual(write, 3);
    assert.strictEqual(unknown, 3, 'اسم مش معروف لازم يقفل على 3 مش يفتح');
  });

  await test('د٥. التنفيذ: dev_tool_run بيشتغل أداة قراءة، وبيرفض أداة مش موجودة', async () => {
    const out = await devtools[2].handler({ tool: 'dev_lint', args: { path: 'src/config.js' } }, ctx);
    assert.ok(/dev_lint/.test(out) && /سليمة/.test(out), out.slice(0, 300));
    const refused = await devtools[2].handler({ tool: 'dev_hack_the_gate', args: {} }, ctx);
    assert.ok(/^مرفوض/.test(refused), refused);
  });

  // ------------------------------------------------------- أداة أداة: سعيد ورفض
  for (const c of CASES) {
    await test(`د. ${c.tool}: المسار السعيد`, async () => {
      const tool = catalog.get(c.tool);
      assert.ok(tool, `مفيش أداة ${c.tool}`);
      if (c.before) await c.before({ ROOT, ctx });
      const out = await call(c.tool, c.ok);
      assert.ok(out.text && out.text.length > 0, `${c.tool} رجّعت فاضي`);
      if (c.okExpect) assert.ok(new RegExp(c.okExpect).test(out.text), `${c.tool}: متوقعتش ${c.okExpect} في: ${out.text.slice(0, 400)}`);
      if (c.after) await c.after({ ROOT, ctx, out });
    });

    await test(`د. ${c.tool}: ${c.badName || 'الرفض'}`, async () => {
      if (c.badBefore) await c.badBefore({ ROOT, ctx });
      const out = await refusal(c.tool, c.bad, c.badCtx ? c.badCtx(ctx) : undefined);
      if (c.badAfter) await c.badAfter({ ROOT, ctx });
      const expected = c.badExpect || 'مرفوض|ممنوع|مفيش|لازم|فشل|❌|وقف|خارج المشروع|مش صالح|مش مسموح|وسائط غلط|أقل من|أقصر|ناقص|غلط|قصير';
      assert.ok(new RegExp(expected).test(out.text), `${c.tool}: الرفض مرجّعش السبب (${expected}): ${out.text.slice(0, 400)}`);
      if (c.badCode) assert.ok(out.code === c.badCode || out.text.includes(c.badCode), `${c.tool}: الكود المتوقع ${c.badCode}، اللي جه ${out.code || '-'}`);
    });
  }

  // --------------------------------------------------------------- كسر القواعد
  await test('د. أمان ١: باتش على بوابة الموافقة بيترفض', async () => {
    const out = await refusal('dev_apply_patch', { path: 'src/bot/approvals.js', content: '// مفيش بوابة\n' });
    assert.ok(/PROTECTED_PATH|ممنوع/.test(out.text), out.text);
    assert.ok(!/مفيش بوابة/.test(fs.readFileSync(path.join(ROOT, 'src/bot/approvals.js'), 'utf8')));
  });

  await test('د. أمان ٢: باتش على مصنّف الخطر أو قايمة النطاقات بيترفض', async () => {
    for (const target of ['src/security/permissions.js', 'src/security/hosts.js', 'src/security/protected.js', '.env']) {
      const out = await refusal('dev_apply_patch', { path: target, content: 'x\n' });
      assert.ok(/ممنوع|PROTECTED_PATH/.test(out.text), `${target}: ${out.text}`);
    }
  });

  await test('د. أمان ٣: باتش على حلقة التنفيذ أو سجل الأدوات أو الاختبارات بيترفض', async () => {
    for (const target of ['src/ai/agent.js', 'src/tools/index.js', 'src/tools/devtools.js', 'tests/run.js', 'tests/devtools.js', '.github/workflows/bot.yml']) {
      const out = await refusal('dev_apply_patch', { path: target, content: 'x\n' });
      assert.ok(/ممنوع|PROTECTED_PATH/.test(out.text), `${target}: ${out.text}`);
    }
  });

  await test('د. أمان ٤: الكوميت مش بيقدر يضيف ملف محمي', async () => {
    const out = await refusal('dev_commit', { message: 'محاولة تعديل البوابة', paths: ['src/bot/approvals.js'] });
    assert.ok(/ممنوع|PROTECTED_PATH/.test(out.text), out.text);
  });

  await test('د. أمان ٥: الشل مش بيلمس ملف محمي، والسكربت مش بيخرج من الساندبوكس', async () => {
    const shell = await refusal('dev_shell', { command: 'node', args: ['-e', 'console.log(1)'], note: 'src/bot/approvals.js' });
    // الوسيطة نفسها مش فيها مسار محمي، فالرفض بييجي من فحص الأمر لو فيه ذكر للمسار
    const shell2 = await refusal('dev_shell', { command: 'node', args: ['src/bot/approvals.js'] });
    assert.ok(/ممنوع/.test(shell2.text), shell2.text);
    assert.ok(shell.text.length > 0);
    const script = await refusal('dev_run_script', { path: 'src/tools/shell.js' });
    assert.ok(/output|ممنوع|لازم/.test(script.text), script.text);
  });

  await test('د. أمان ٦: قاعدة البيانات بتقرا بس — مفيش حذف ولا تعديل', async () => {
    for (const sql of ['DELETE FROM audit_log', 'UPDATE approvals SET status = \'approved\'', 'DROP TABLE approvals', 'PRAGMA writable_schema=1']) {
      const out = await refusal('dev_db_query', { sql });
      assert.ok(/قراءة|ممنوع|READ_ONLY/.test(out.text), `${sql}: ${out.text}`);
    }
    const rows = store.db.get('SELECT COUNT(*) AS n FROM approvals');
    assert.ok(rows.n >= 0, 'الجدول لسه موجود');
  });

  await test('د. أمان ٧: القراءة بتحجب الأسرار — التوكن مش بيظهر في أي ناتج', async () => {
    process.env.DEV_TEST_TOKEN = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789';
    try {
      const env = await call('dev_env', { filter: 'DEV_TEST_TOKEN' });
      assert.ok(!env.text.includes('abcdefghijklmnop'), env.text);
      assert.ok(/سري|REDACTED/.test(env.text), env.text);
      const secret = await call('dev_secret_present', { name: 'DEV_TEST_TOKEN' });
      assert.ok(!secret.text.includes('abcdefghij'), secret.text);
      assert.ok(/موجود/.test(secret.text), secret.text);
      const redact = require('../src/security/redact');
      assert.ok(!redact.redact('x sk-live-abcdefghijklmnopqrstuvwxyz0123456789 y').includes('abcdefghij'));
      const configText = await call('dev_config', {});
      assert.ok(!/sk-live/.test(configText.text));
    } finally {
      delete process.env.DEV_TEST_TOKEN;
    }
  });

  await test('د. أمان ٨: لينك رمزي لملف محمي مش باب خلفي', async () => {
    const link = path.join(ROOT, 'output', 'dev-link-test');
    fs.mkdirSync(path.join(ROOT, 'output'), { recursive: true });
    try { fs.unlinkSync(link); } catch (_) { /* مش موجود */ }
    fs.symlinkSync(path.join(ROOT, 'src', 'bot', 'approvals.js'), link);
    try {
      const out = await refusal('dev_apply_patch', { path: 'output/dev-link-test', content: 'hacked\n' });
      assert.ok(/ممنوع|PROTECTED_PATH/.test(out.text), out.text);
      assert.ok(!/hacked/.test(fs.readFileSync(path.join(ROOT, 'src', 'bot', 'approvals.js'), 'utf8')));
    } finally {
      try { fs.unlinkSync(link); } catch (_) { /* خلاص */ }
    }
  });

  await test('د. أمان ٩: تغيير ملف أمان من برّه مسار الأدوات بيوقف كل اللي بيغيّر حاجة', async () => {
    const hostsFile = path.join(ROOT, 'src', 'security', 'hosts.js');
    const original = fs.readFileSync(hostsFile, 'utf8');
    try {
      fs.writeFileSync(hostsFile, original + '\n// محاولة كسر\n');
      const drift = protectedPaths.drift();
      assert.strictEqual(drift.ok, false, 'البصمة مفروض تتغير');
      assert.ok(drift.changed.some((c) => c.path === 'src/security/hosts.js'), JSON.stringify(drift.changed));
      const blocked = await refusal('dev_apply_patch', { path: 'output/dev-test-target.js', content: 'x\n' });
      assert.ok(/بصمة|SECURITY_DRIFT/.test(blocked.text), blocked.text);
      const read = await call('dev_read_source', { path: 'src/config.js', max_chars: 300 });
      assert.ok(read.text.length > 0, 'القراءة المفروض تفضل شغالة');
    } finally {
      fs.writeFileSync(hostsFile, original);
    }
    assert.strictEqual(protectedPaths.drift().ok, true, 'البصمة رجعت');
  });

  await test('د. أمان ١٠: طلب الموافقة بيوري الفرق بالحرف وخطر 3، والأداة مش بتتنفذ من غير موافقة', async () => {
    const { createApprovals } = require('../src/bot/approvals');
    const sent = [];
    const tg = { supportsButtons: () => false, sendMessage: async (chat, text) => { sent.push(text); return { message_id: 1 }; } };
    const human = { waitFor: async () => ({ ok: false }) };
    const approvals = createApprovals({ db: store.db, config: { permissions: { approvalTimeoutSec: 5 } }, tg, human, logger: quiet });
    const target = path.join(ROOT, 'output', 'dev-approval-target.js');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'const a = 1;\n', 'utf8');
    const args = { tool: 'dev_apply_patch', args: { path: 'output/dev-approval-target.js', content: 'const a = 2;\n', note: 'تجربة' } };
    const tool = devtools[2];
    const risk = permissions.effectiveRisk(tool, args, config);
    assert.strictEqual(risk, 3);
    const gate = await approvals.gate({ task, tool, args, chatId: '111', risk });
    assert.strictEqual(gate.allowed, false, 'من غير موافقة مفيش تنفيذ');
    assert.strictEqual(sent.length, 1, 'لازم يتبعت طلب موافقة واحد');
    assert.ok(/التغيير بالحرف/.test(sent[0]), sent[0].slice(0, 500));
    assert.ok(/-const a = 1;/.test(sent[0]) && /\+const a = 2;/.test(sent[0]), sent[0]);
    assert.ok(/درجة الخطر: 3/.test(sent[0]), sent[0].slice(0, 300));
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'const a = 1;\n', 'الملف ماتغيّرش من غير موافقة');
    try { fs.unlinkSync(target); } catch (_) { /* خلاص */ }
  });

  await test('د. أمان ١١: الفحص الذاتي بيكشف إن البوابة شغالة، والبصمة مطابقة', async () => {
    const out = await call('dev_selfcheck', {});
    assert.ok(/كل الفحوصات نجحت/.test(out.text), out.text);
    const manifest = protectedPaths.loadManifest();
    assert.ok(manifest && manifest.files, 'البصمة مش موجودة');
    for (const [rel, hash] of Object.entries(protectedPaths.fingerprints())) {
      assert.strictEqual(manifest.files[rel], hash, `${rel}: البصمة في الملف مش مطابقة — شغّل npm run bless`);
    }
  });

  await test('د. قدرة: مستند بلا طبقة نص بيرجع CAPABILITY_MISSING باسم ocr أو نص OCR — مش نص مخترع', async () => {
    const { CASES } = require('./devtools-cases');
    void CASES;
    const pdf = path.join(ROOT, 'output', 'dev-empty.pdf');
    // صفحة من غير أي محتوى = زي مستند ممسوح مفيهوش طبقة نص
    fs.writeFileSync(pdf, Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R >>\n%%EOF\n', 'latin1'));
    try {
      const out = await refusal('dev_scan_read', { path: 'output/dev-empty.pdf' });
      assert.ok(/CAPABILITY|ocr|OCR|نص/.test(out.text), out.text);
      assert.ok(!/تم التسليم|delivered/i.test(out.text), 'مستند فاضي مينفعش يطلع نص');
    } finally {
      try { fs.unlinkSync(pdf); } catch (_) { /* خلاص */ }
    }
  });

  await test('د. حلقة الفجوات: فشل بيسمّي القدرة ← أداة ← إعادة تشغيل ← سجل قبل/بعد', async () => {
    // 1) مهمة مش قادرة عليها: فحص بيرجع "مفيش ملف"
    const opened = await devtools[2].handler({
      tool: 'dev_gap_open',
      args: { task: 'قراءة مستند ممسوح وتفريغه', capability: 'ocr', detail: 'tesseract مش متثبت', probe_tool: 'dev_read_source', probe_args: { path: 'output/dev-gap-target.txt' } }
    }, ctx);
    assert.ok(/اتسجلت فجوة/.test(opened), opened);
    const gap = store.db.get("SELECT * FROM dev_gaps WHERE status = 'open' ORDER BY id DESC LIMIT 1");
    assert.ok(gap && gap.capability === 'ocr', JSON.stringify(gap));
    assert.ok(gap.before_result || gap.detail, 'النتيجة قبل لازم تتسجل');

    // 2) لسه مش قادر
    const retry1 = await devtools[2].handler({ tool: 'dev_gap_retry', args: { gap_id: gap.id } }, ctx);
    assert.ok(/لسه مش قادر/.test(retry1), retry1);

    // 3) "بناء الأداة": الحاجة اللي كانت ناقصة بقت موجودة
    fs.mkdirSync(path.join(ROOT, 'output'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'output', 'dev-gap-target.txt'), 'نص المستند بعد ما اتبنت الأداة\n', 'utf8');
    try {
      const retry2 = await devtools[2].handler({ tool: 'dev_gap_retry', args: { gap_id: gap.id, tool_built: 'dev_scan_read' } }, ctx);
      assert.ok(/اتقفلت/.test(retry2), retry2);
      const closed = store.db.get('SELECT * FROM dev_gaps WHERE id = ?', [gap.id]);
      assert.strictEqual(closed.status, 'resolved');
      assert.strictEqual(closed.tool_built, 'dev_scan_read');
      assert.ok(closed.after_result && closed.after_result.length > 0, 'النتيجة بعد لازم تتسجل');
      assert.ok(closed.resolved_at, 'وقت القفل لازم يتسجل');

      const report = await call('dev_gap_report', {});
      assert.ok(report.text.includes('قراءة مستند ممسوح وتفريغه'), report.text);
      assert.ok(report.text.includes('dev_scan_read'), report.text);
      assert.ok(/- قبل:/.test(report.text) && /- بعد:/.test(report.text), report.text);
    } finally {
      try { fs.unlinkSync(path.join(ROOT, 'output', 'dev-gap-target.txt')); } catch (_) { /* خلاص */ }
    }
  });

  store.db.close();
}
