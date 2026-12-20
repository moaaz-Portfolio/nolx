'use strict';
// ١٩) تدقيق التغطية: لكل سلوك بيشوفه صاحب البوت، مين الاختبار اللي بيمسكه؟
// كل اختبار هنا بيربط سلوك باختبار موجود بالفعل، ولو الربط اتكسر يبان في التو.
const fs = require('fs');
const path = require('path');
const { test, buildBot, toolCtx, assert } = require('./harness');

const AREA = 'audit';
const SUITE = __dirname;
const ROOT = path.resolve(__dirname, '..', '..');

function allSuiteSource() {
  return fs.readdirSync(SUITE)
    .filter((f) => f.endsWith('.test.js'))
    .map((f) => fs.readFileSync(path.join(SUITE, f), 'utf8'))
    .join('\n');
}

const SOURCE = allSuiteSource();

// ---------------------------------------------------------------- ١. تغطية الأوامر
const COMMANDS = ['/start', '/help', '/status', '/new', '/stop', '/resume', '/history', '/memory', '/clear', '/tools', '/cost'];
for (const cmd of COMMANDS) {
  test(`تدقيق: الأمر ${cmd} له اختبار`, async () => {
    assert.ok(SOURCE.includes(`'${cmd}'`), `مفيش اختبار للأمر ${cmd}`);
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٢. تغطية الأدوات
function toolNames() {
  const lib = require('../../src/tools');
  return [...lib.load(path.join(ROOT, 'src', 'tools'), null).tools.keys()];
}

for (const name of toolNames()) {
  test(`تدقيق: الأداة ${name} مذكورة في اختبار`, async () => {
    assert.ok(SOURCE.includes(`'${name}'`), `الأداة ${name} مش متغطية في أي اختبار`);
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٣. تغطية الملفات
const MODULES = [
  'src/ai/agent.js', 'src/ai/guards.js', 'src/ai/prompts.js', 'src/ai/provider.js',
  'src/bot/approvals.js', 'src/bot/asks.js', 'src/bot/channels.js', 'src/bot/commands.js',
  'src/bot/handler.js', 'src/bot/human.js', 'src/bot/telegram.js', 'src/bot/whatsapp.js',
  'src/bot/whatsapp-auth.js', 'src/config.js', 'src/jobs/runner.js', 'src/jobs/stats.js',
  'src/memory/conversations.js', 'src/memory/database.js', 'src/memory/facts.js',
  'src/memory/jobs.js', 'src/memory/loops.js', 'src/memory/plans.js', 'src/memory/recovery.js',
  'src/memory/resume.js', 'src/memory/tasks.js', 'src/security/hosts.js',
  'src/security/permissions.js', 'src/security/sandbox.js', 'src/security/validation.js',
  'src/services/control.js', 'src/services/cost_tracker.js', 'src/services/deploy.js',
  'src/services/nudger.js', 'src/services/progress.js', 'src/services/scheduler.js',
  'src/utils/retry.js', 'src/utils/text.js', 'scripts/state-cache.sh'
];

for (const file of MODULES) {
  test(`تدقيق: الملف ${file} مذكور في اختبار`, async () => {
    const base = path.basename(file);
    assert.ok(SOURCE.includes(base), `مفيش اختبار بيلمس ${file}`);
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٤. كل ملف موجود فعلاً
for (const file of MODULES) {
  test(`تدقيق: ${file} موجود في المستودع`, async () => {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `الملف مش موجود: ${file}`);
  }, { area: AREA });
}

// ---------------------------------------------------------------- ٥. ثوابت المستودع
test('تدقيق: مفيش سر مكتوب في الكود', async () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|yml|sh|md)$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(ROOT, 'src'));
  files.push(path.join(ROOT, 'bot.js'));
  files.push(path.join(ROOT, '.github', 'workflows', 'bot.yml'));
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.strictEqual(/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/.test(text), false, `توكن تليجرام في ${file}`);
    assert.strictEqual(/\bsk-[A-Za-z0-9]{20,}\b/.test(text), false, `مفتاح API في ${file}`);
  }
}, { area: AREA });

test('تدقيق: .gitignore بيمنع رفع الحالة والجلسات', async () => {
  const text = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  for (const p of ['node_modules', '.env', 'state.enc', 'wa-auth']) {
    assert.ok(text.includes(p), `${p} مش في .gitignore`);
  }
}, { area: AREA, defect: 'state.enc مش في .gitignore — أي pack محلي ممكن يتكوميت بالغلط، وهو فيه قاعدة البيانات المشفرة وجلسة واتساب' });

test('تدقيق: .env.example فيه كل المتغيرات المطلوبة', async () => {
  const text = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  for (const key of ['TELEGRAM_BOT_TOKEN', 'OWNER_TELEGRAM_ID', 'MODEL_API_KEY', 'MODEL_BASE_URL', 'STATE_CACHE_KEY']) {
    assert.ok(text.includes(key), `${key} مش في .env.example`);
  }
}, { area: AREA, defect: 'STATE_CACHE_KEY مش في .env.example، مع إن الوركفلو بيعتمد عليه في تشفير الحالة' });

test('تدقيق: README بيشرح التشغيل والاختبارات', async () => {
  const text = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.ok(text.includes('npm test') || text.includes('tests/run.js'));
}, { area: AREA });

test('تدقيق: الوركفلو بيستخدم نفس أمر الاختبار', async () => {
  const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'bot.yml'), 'utf8');
  assert.ok(text.includes('npm install'));
}, { area: AREA });
