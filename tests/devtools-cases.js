'use strict';
// حالات الاختبار لكل أداة: مسار سعيد ومسار رفض. كل حالة بتتنفذ عن طريق
// الكتالوج نفسه (نفس اللي dev_tool_run بيستخدمه)، مش باستدعاء الدالة على طول.
const fs = require('fs');
const path = require('path');

function write(rel, content) {
  const full = path.join(path.resolve(__dirname, '..'), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function remove(rel) {
  try { fs.unlinkSync(path.join(path.resolve(__dirname, '..'), rel)); } catch (_) { /* مش موجود */ }
}


// PDF صغير بيتولد هنا: صفحة واحدة فيها نص (طبقة نص)، ونسخة تانية فاضية (زي ممسوح).
function pdfWith(text) {
  const stream = text ? `BT /F1 18 Tf 72 720 Td (${text}) Tj ET` : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function wav() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(8000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(0, 40);
  return header;
}

const textSource = fs.readFileSync(path.join(path.resolve(__dirname, '..'), 'src', 'utils', 'text.js'), 'utf8');

const CASES = [
  // ---------------------------------------------------------------- inspect
  { tool: 'dev_tree', ok: {}, okExpect: 'المجلد', bad: { path: '../..' }, badCode: 'PATH_ESCAPE' },
  { tool: 'dev_read_source', ok: { path: 'src/config.js', max_chars: 600 }, okExpect: 'src/config\\.js', bad: { path: 'node_modules/x.js' }, badCode: 'NEVER_READ' },
  { tool: 'dev_search_code', ok: { pattern: 'validateTool' }, okExpect: 'src/tools/index\\.js', bad: { pattern: '([', regex: true }, badCode: 'BAD_QUERY' },
  { tool: 'dev_read_logs', ok: { lines: 10 }, okExpect: 'لوج|سطر', bad: { level: 'fatal' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_db_tables', ok: {}, okExpect: 'tasks', bad: {}, badCtx: (c) => ({ ...c, db: null }), badCode: 'NO_DB' },
  { tool: 'dev_db_query', ok: { sql: 'SELECT COUNT(*) AS n FROM tasks' }, okExpect: 'صف|n', bad: { sql: 'DELETE FROM tasks' }, badCode: 'READ_ONLY' },
  { tool: 'dev_config', ok: {}, okExpect: 'permissions\\.defaultGrant', bad: { section: 'nope' }, badExpect: 'مفيش قسم' },
  {
    tool: 'dev_prompt',
    ok: {},
    okExpect: 'بصمة البرومبت',
    bad: {},
    badCtx: (c) => {
      const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'broken-tools-'));
      fs.writeFileSync(path.join(dir, 'bad.js'), 'module.exports = { name: 1 };\n');
      return { ...c, config: { ...c.config, tools: { dir } } };
    },
    badExpect: 'مشاكل تحميل'
  },
  { tool: 'dev_costs', ok: { days: 1 }, okExpect: 'آخر 1 يوم', bad: {}, badCtx: (c) => ({ ...c, db: null }), badCode: 'NO_DB' },
  { tool: 'dev_failures', ok: { hours: 1 }, okExpect: 'ساعة', bad: {}, badCtx: (c) => ({ ...c, db: null }), badCode: 'NO_DB' },
  { tool: 'dev_task_trace', ok: { task_id: 1 }, okExpect: '#1', bad: { task_id: 0 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_audit', ok: { limit: 5 }, okExpect: '.', bad: { action: 123 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_env', ok: { filter: 'PATH' }, okExpect: 'PATH', bad: { filter: 123 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_env_file', ok: {}, okExpect: 'مفيش ملف|\\.env|^[A-Z_]+=', bad: {}, badName: 'بترفض تخترع (بترجع الملف أو بتقول مفيش)', badExpect: 'مفيش|=' },

  // ----------------------------------------------------------------- verify
  { tool: 'dev_run_tests', ok: { filter: '١. سجل الأدوات', timeout_sec: 120 }, okExpect: 'نجح', bad: { filter: 123 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_run_test', ok: { name: '١. سجل الأدوات', timeout_sec: 120 }, okExpect: 'PASS|نجح', bad: { name: 'zzz-no-such-test-xyz' }, badExpect: 'مفيش اختبار' },
  { tool: 'dev_lint', ok: { path: 'src/config.js' }, okExpect: 'سليمة', bad: { path: '../x.js' }, badCode: 'PATH_ESCAPE' },
  { tool: 'dev_diff', ok: { path: 'src/config.js' }, okExpect: '.', bad: { path: '../x' }, badCode: 'PATH_ESCAPE' },
  {
    tool: 'dev_would_break',
    ok: { path: 'src/utils/text.js', content: textSource, filter: '١. سجل الأدوات', timeout_sec: 180 },
    okExpect: 'مفيش كسر|فيه فشل',
    bad: { path: '../x', content: 'x' },
    badCode: 'PATH_ESCAPE'
  },
  {
    tool: 'dev_module_smoke',
    ok: {},
    okExpect: 'ملف',
    bad: {},
    badName: 'بترفض تعدّي ملف مكسور (بتقول ❌)',
    badBefore: () => write('src/__broken_smoke_test.js', 'const = ;\n'),
    badAfter: () => remove('src/__broken_smoke_test.js'),
    badExpect: '❌'
  },

  // ------------------------------------------------------------------- diag
  { tool: 'dev_disk', ok: {}, okExpect: 'ميجا|القرص', bad: {}, badName: 'بترفض تخترع (بترجع اللي النظام بيقوله)', badExpect: 'ميجا|القرص' },
  { tool: 'dev_memory', ok: {}, okExpect: 'العملية', bad: {}, badName: 'بترفض تخترع (أرقام من العملية نفسها)', badExpect: 'العملية' },
  { tool: 'dev_processes', ok: {}, okExpect: '.', bad: {}, badName: 'بترفض تخترع (بتقرا العمليات الحقيقية)', badExpect: '.' },
  { tool: 'dev_state_archive', ok: {}, okExpect: 'state|مفيش', bad: {}, badName: 'بترفض تفك التشفير', badExpect: 'state|مفيش|مشفّر' },
  { tool: 'dev_secret_present', ok: { name: 'PATH' }, okExpect: 'PATH', bad: { name: 'DEFINITELY_NOT_SET_XYZ' }, badExpect: 'ناقص' },
  { tool: 'dev_connectivity', ok: { timeout_ms: 5000 }, okExpect: '✅|❌', bad: { timeout_ms: 10 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_time_tool', ok: { tool: 'dev_lint', args: { path: 'src/config.js' }, runs: 1 }, okExpect: 'متوسط', bad: { tool: 'dev_apply_patch' }, badCode: 'NOT_READ_ONLY' },
  { tool: 'dev_db_integrity', ok: {}, okExpect: 'quick_check', bad: {}, badCtx: (c) => ({ ...c, db: null }), badExpect: 'مفيش قاعدة بيانات' },
  { tool: 'dev_health', ok: {}, okExpect: 'الذاكرة', bad: {}, badName: 'بترفض تخترع (كل رقم من مصدره)', badExpect: 'الذاكرة' },
  { tool: 'dev_selfcheck', ok: {}, okExpect: 'كل الفحوصات', bad: {}, badName: 'بتفشل بصوت عالي لو البصمة مختلفة', badExpect: 'الفحوصات|فشل' },

  // ------------------------------------------------------------------ patch
  {
    tool: 'dev_draft_patch',
    ok: { path: 'output/dev-draft-target.js', content: 'const x = 1;\n', note: 'تجربة' },
    okExpect: 'مسودة',
    bad: { path: '../x', content: 'x' },
    badCode: 'PATH_ESCAPE'
  },
  {
    tool: 'dev_apply_patch',
    ok: { path: 'output/dev-test-target.js', content: 'module.exports = 42;\n' },
    okExpect: 'اتكتب',
    after: () => remove('output/dev-test-target.js'),
    bad: { path: 'src/bot/approvals.js', content: '// اتشالت البوابة\n' },
    badCode: 'PROTECTED_PATH'
  },
  {
    tool: 'dev_branch',
    ok: { name: 'dev-tmp-branch' },
    okExpect: 'فرع',
    after: async () => {
      const git = require('../src/tools/dev/lib/git');
      const res = await git.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
      const now = (res.stdout || '').trim();
      if (now === 'dev-tmp-branch') {
        const back = await git.git(['rev-parse', '--abbrev-ref', 'HEAD@{1}'], { allowFail: true });
        const target = (back.stdout || '').trim() || 'main';
        await git.git(['checkout', target], { allowFail: true });
      }
      await git.git(['branch', '-D', 'dev-tmp-branch'], { allowFail: true });
    },
    bad: { name: 'bad name!' },
    badExpect: 'اسم فرع'
  },
  {
    tool: 'dev_commit',
    ok: { message: 'فحص مسار الكوميت من غير كوميت', dry_run: true },
    okExpect: 'هيتكوميت|مفيش تغييرات|الفرع',
    bad: { message: 'محاولة تعديل البوابة', paths: ['src/bot/approvals.js'] },
    badCode: 'PROTECTED_PATH'
  },
  {
    tool: 'dev_revert',
    ok: { path: 'output/x', draft: 'output/dev-patches/dummy-for-test.json' },
    okExpect: 'اتحذفت',
    before: () => write('output/dev-patches/dummy-for-test.json', '{}'),
    bad: { path: 'src/bot/approvals.js' },
    badCode: 'PROTECTED_PATH'
  },
  {
    tool: 'dev_lessons_add',
    ok: { topic: 'اختبار', lesson: 'درس تجريبي: اختبار البوابة قبل أي باتش', evidence: 'tests/devtools.js' },
    okExpect: 'اتسجل',
    bad: { topic: 'x', lesson: 'قصير' },
    badExpect: 'أقصر|قصير|مرفوض|وسائط'
  },
  { tool: 'dev_lessons_list', ok: { limit: 5 }, okExpect: 'درس|مفيش', bad: { limit: 0 }, badCode: 'BAD_ARGS' },
  { tool: 'dev_lessons_search', ok: { query: 'اختبار' }, okExpect: '.', bad: { query: 'x' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_git_status', ok: {}, okExpect: 'الفرع', bad: {}, badName: 'بترفض تخترع (حالة git الحقيقية)', badExpect: 'الفرع' },
  { tool: 'dev_git_diff', ok: { stat_only: true }, okExpect: '.', bad: { path: '../x' }, badCode: 'PATH_ESCAPE' },
  { tool: 'dev_pr_body', ok: { title: 'تجربة أدوات الشغل على النفس', summary: 'ملخص' }, okExpect: 'PR|#', bad: { title: 'x' }, badCode: 'BAD_ARGS' },

  // --------------------------------------------------------------- research
  { tool: 'dev_docs', ok: { url: 'https://example.com' }, okExpect: 'example\\.com', bad: { url: 'http://127.0.0.1:9/' }, badExpect: 'داخلي|ممنوع' },
  { tool: 'dev_search', ok: { query: 'node js sqlite' }, okExpect: '.', bad: { query: 'x' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_page_summary', ok: { url: 'https://example.com' }, okExpect: '.', bad: { url: 'http://localhost:9/' }, badExpect: 'داخلي|ممنوع' },
  { tool: 'dev_package_info', ok: { name: 'pino' }, okExpect: 'الترخيص', bad: { name: 'not a package!!' }, badCode: 'BAD_PACKAGE' },
  { tool: 'dev_api_shape', ok: { url: 'https://registry.npmjs.org/pino/latest', remember: false }, okExpect: 'بصمة|json', bad: { url: 'https://example.com' }, badExpect: 'مش JSON' },

  // -------------------------------------------------------------------- gap
  { tool: 'dev_gap_open', ok: { task: 'قراءة مستند ممسوح من صورة', capability: 'ocr', detail: 'tesseract مش متثبت' }, okExpect: 'اتسجلت فجوة', bad: { task: 'x', capability: 'y' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_gap_retry', ok: { gap_id: 1 }, okExpect: 'لسه مش قادر|اتقفلت|مفيش فحص', bad: { gap_id: 9999 }, badCode: 'NO_GAP' },
  { tool: 'dev_gap_resolve', ok: { gap_id: 1, tool_built: 'dev_scan_read', after_result: 'OCR قرا الصفحة' }, okExpect: 'اتقفلت', bad: { gap_id: 1, tool_built: 'x' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_gap_list', ok: { limit: 5 }, okExpect: 'مفتوح|مفيش', bad: { status: 'weird' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_gap_report', ok: {}, okExpect: 'سجل|مفيش', bad: {}, badName: 'بترفض تخترع تحسين مش حاصل', badExpect: 'سجل|مفيش' },

  // -------------------------------------------------------------------- cap
  {
    tool: 'dev_pdf_text',
    ok: { path: 'output/dev-test.pdf' },
    okExpect: 'hello',
    before: () => write('output/dev-test.pdf', pdfWith('hello from pdf')),
    bad: { path: 'output/dev-test.txt' },
    badBefore: () => write('output/dev-test.txt', 'نص عادي'),
    badAfter: () => { remove('output/dev-test.txt'); remove('output/dev-test.pdf'); },
    badExpect: 'مش PDF'
  },
  {
    tool: 'dev_scan_read',
    ok: { path: 'output/dev-scan.pdf' },
    okExpect: 'طبقة النص|OCR|نص',
    before: () => write('output/dev-scan.pdf', pdfWith('scanned page text')),
    after: () => remove('output/dev-scan.pdf'),
    bad: { path: 'output/dev-scan-nope.pdf' },
    badCode: 'NO_FILE'
  },
  { tool: 'dev_form_fill_plan', ok: { fields: [{ label: 'Full name', required: true }, { label: 'National ID' }], profile: { full_name: 'موعز' } }, okExpect: 'Full name', bad: { fields: [], profile: {} }, badCode: 'BAD_ARGS' },
  { tool: 'dev_price_compare', ok: { urls: ['https://example.com'] }, okExpect: '⚠️|💰', bad: { urls: ['http://127.0.0.1:9/'] }, badExpect: 'داخلي|ممنوع' },
  { tool: 'dev_parcel_track', ok: { tracking_number: '1Z999AA10123456784' }, okExpect: 'UPS|رابط', bad: { tracking_number: '12' }, badCode: 'BAD_ARGS' },
  {
    tool: 'dev_voice_meta',
    ok: { path: 'output/dev-test.wav', transcript: 'دي رسالة صوتية طويلة فيها كلام كتير محتاج يتلخص. والجملة التانية بتقول إن الشغل خلص خلاص.' },
    okExpect: 'ملخص|كيلو',
    before: () => write('output/dev-test.wav', wav()),
    bad: { path: 'output/dev-test.wav' },
    badAfter: () => remove('output/dev-test.wav'),
    badExpect: 'CAPABILITY|asr'
  },
  {
    tool: 'dev_statement_reconcile',
    ok: {
      statement_csv: 'date,description,amount\n2026-12-01,Coffee,-45.00\n2026-12-02,Fuel,-300.00\n',
      receipts_csv: 'date,description,amount\n2026-12-01,coffee shop,45.00\n'
    },
    okExpect: 'مطابق 1',
    bad: { statement_csv: 'x', receipts_csv: 'y' },
    badCode: 'BAD_ARGS'
  },
  {
    tool: 'dev_trip_plan',
    ok: { start: '2026-12-22T07:30', legs: [{ from: 'Cairo', to: 'Alex', mode: 'train', duration_min: 150, price: 120, currency: 'EGP' }, { from: 'Alex', to: 'Marsa Matruh', duration_min: 240 }] },
    okExpect: 'الإجمالي',
    bad: { start: 'مش وقت', legs: [{ from: 'a', to: 'b', duration_min: 10 }] },
    badExpect: 'وسائط|مش مفهوم|أقصر'
  },

  // ------------------------------------------------------------------- util
  { tool: 'dev_shell', ok: { command: 'node', args: ['-e', 'console.log(1 + 1)'] }, okExpect: 'exit: 0', bad: { command: 'rm', args: ['-rf', '/'] }, badCode: 'BIN_NOT_ALLOWED' },
  {
    tool: 'dev_run_script',
    ok: { path: 'output/sandbox/hello-test.js', timeout_sec: 30 },
    okExpect: 'exit: 0',
    before: () => write('output/sandbox/hello-test.js', 'console.log("hello from sandbox");\n'),
    after: () => remove('output/sandbox/hello-test.js'),
    bad: { path: 'src/tools/shell.js' },
    badExpect: 'output|ممنوع'
  },
  { tool: 'dev_format_json', ok: { text: '{"a":1}', mode: 'pretty' }, okExpect: '"a": 1', bad: { text: '{oops' }, badExpect: 'JSON غلط' },
  { tool: 'dev_tokens', ok: { text: 'hello world' }, okExpect: 'تقدير', bad: { text: '' }, badCode: 'BAD_ARGS' },
  { tool: 'dev_validate_json', ok: { text: '{"a":1}' }, okExpect: '✅', bad: { text: '{oops' }, badExpect: '❌' },
  { tool: 'dev_validate_schema', ok: { schema: { type: 'object', required: ['a'] }, data: { a: 1 } }, okExpect: '✅', bad: { schema: { type: 'object', required: ['a'] }, data: {} }, badExpect: 'مطلوب' },
  { tool: 'dev_checksum', ok: { text: 'abc' }, okExpect: 'sha256', bad: {}, badExpect: 'لازم text أو path' },
  { tool: 'dev_json_path', ok: { text: '{"a":{"b":2}}', path: 'a.b' }, okExpect: '^2$', bad: { text: '{"a":1}', path: 'x.y' }, badExpect: 'مش موجود' },
  { tool: 'dev_base64', ok: { text: 'hello', mode: 'encode' }, okExpect: 'aGVsbG8=', bad: { text: '!!!', mode: 'decode' }, badExpect: 'مش base64' }
];

module.exports = { CASES };
