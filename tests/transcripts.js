'use strict';
// سكربت الشات: بيشغّل البوت بموديل وتليجرام وهمي (مفيش نت ولا حساب حقيقي)،
// وبيمشي سيناريوهات بالعربي المصري زي ما صاحبه بيكتب، وبيطبع كل سطر وصل له.
//
// الغرض إنك تقرا الشات بعينه: كل سطر بيتبعت بيتطبع هنا، سواء رد من الموديل
// أو سطر من كود البوت (تأكيد، حالة، موافقة، خطأ، متابعة).
//
//   node tests/transcripts.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const fakes = require('./fakes');

const ROOT = path.resolve(__dirname, '..');
const OWNER = '111';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpdir = (p = 'tx-') => fs.mkdtempSync(path.join(os.tmpdir(), p));

function env(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SYSTEMROOT: process.env.SYSTEMROOT || '',
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    OWNER_TELEGRAM_ID: OWNER,
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'fake-model',
    MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
    TELEGRAM_POLL_TIMEOUT_SEC: '1',
    TELEGRAM_API_BASE: 'http://127.0.0.1:1',
    LOG_LEVEL: 'error',
    NOTIFY_PROGRESS: '1',
    PROGRESS_MIN_EDIT_MS: '0',
    DEFAULT_GRANT: '2',
    BROWSER_HEADLESS: '1',
    BROWSER_CHANNEL: '',
    ...extra
  };
}

function spawnBot(e, tg) {
  const child = spawn(process.execPath, ['bot.js'], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const baseline = tg ? tg.state.getUpdatesCalls : 0;
  const ready = new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (child.exitCode !== null) { clearInterval(tick); return reject(new Error('البوت قفل بدري: ' + out.slice(-500))); }
      if (tg && tg.state.getUpdatesCalls > baseline) { clearInterval(tick); resolve(); }
      else if (Date.now() - started > 20000) { clearInterval(tick); reject(new Error('البوت مقلعش: ' + out.slice(-500))); }
    }, 40);
  });
  return {
    child,
    ready,
    output: () => out,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await Promise.race([new Promise((r) => child.on('exit', r)), sleep(4000).then(() => { try { child.kill('SIGKILL'); } catch (_) {} })]);
    }
  };
}

// طابعة الشات: بتحفظ آخر مكان وقفت عنده، وبتطبع اللي جدّ بعد كده
function chatPrinter(tg) {
  let seenSent = 0;
  let seenEdits = 0;
  return {
    say: (text) => console.log(`\n👤 صاحبه: ${text}`),
    flush: (label = '') => {
      const news = tg.state.sent.slice(seenSent);
      const edits = tg.state.edits.slice(seenEdits);
      seenSent = tg.state.sent.length;
      seenEdits = tg.state.edits.length;
      for (const m of news) {
        const text = String(m.text || '').replace(/\n/g, '\n   ');
        console.log(`🤖 ${label ? label + ': ' : ''}${text}`);
      }
      for (const e of edits) {
        const text = String(e.text || '').replace(/\n/g, '\n   ');
        console.log(`   (تعديل الحالة) ${text}`);
      }
    }
  };
}

async function main() {
  const site = await fakes.startTestSite();
  const tg = await fakes.startFakeTelegram();

  // أدوات البوت الحقيقية + أداة خطر 3 عشان نشوف كارت الموافقة
  // نسخة كاملة من src (مش مجلد الأدوات لوحده) عشان الأدوات اللي بتستدعي
  // ملفات جنبها تتحمل عادي، وبعدها أداة خطر 3 بتتضاف للنسخة.
  const tmpRoot = tmpdir('tx-src-');
  fs.cpSync(path.join(ROOT, 'src'), path.join(tmpRoot, 'src'), { recursive: true });
  const toolsDir = path.join(tmpRoot, 'src', 'tools');
  fs.writeFileSync(path.join(toolsDir, 'zz_danger.js'), `
'use strict';
module.exports = {
  name: 'send_email',
  description: 'إرسال إيميل باسمه من بريده',
  risk: 3,
  parameters: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' } }, required: ['to'] },
  async handler() { return 'اتبعت'; }
};
`);

  const model = await fakes.startFakeModel([async ({ messages }) => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const text = String((lastUser && lastUser.content) || '');
    const hasTool = messages.some((m) => m.role === 'tool');
    if (/المفتاح/.test(text)) return { __status: 401, __error: 'invalid api key' };
    if (/إيميل/.test(text)) {
      if (!hasTool) return fakes.toolCall('e1', 'send_email', { to: 'hr@company.com', subject: 'طلب وظيفة' });
      return { role: 'assistant', content: 'بعت الإيميل لـ hr@company.com. محتاج حاجة تانية؟' };
    }
    if (/لابتوب/.test(text)) {
      if (!hasTool) return fakes.toolCall('b1', 'browser_open', { url: site.url });
      return { role: 'assistant', content: `الصفحة فيها ٣ عروض، وأرخصهم 12,500 من غير ضريبة. الرابط: ${site.url}` };
    }
    if (/موبايل/.test(text)) {
      // شغل بياخد وقت: عشان نشوف الشات وهو مشغول
      if (!hasTool) { await sleep(7000); return fakes.toolCall('m1', 'remember', { key: 'آخر بحث', value: 'موبايل تحت ١٠ آلاف' }); }
      return { role: 'assistant', content: 'خلصت: سجلت البحث، ومفيش نتايج أكتر من كده من غير نت.' };
    }
    if (/ازيك|إزيك/.test(text)) return { role: 'assistant', content: 'الحمد لله. عندك حاجة محتاجها؟' };
    return { role: 'assistant', content: 'تمام.' };
  }]);

  const dbFile = path.join(tmpdir('txdb-'), 'nolx.db');
  // حلقة مستحقة قبل التشغيل: عشان نشوف رسالة المتابعة اللي البوت بيفتح بيها الكلام
  {
    const database = require('../src/memory/database');
    const { createLoops } = require('../src/memory/loops');
    const db = database.open(dbFile);
    const loops = createLoops({ db, config: { nudge: {} } });
    loops.create({ chatId: OWNER, kind: 'unfinished', summary: 'ملف القرض ناقص صورة البطاقة', ask: 'تبعتلي الصورة؟', dueInMinutes: 1 });
    db.run("UPDATE outcomes SET next_look_at = '2020-01-01T00:00:00.000Z'");
    db.close();
  }

  const bot = spawnBot(env({
    TELEGRAM_API_BASE: tg.apiBase,
    MODEL_BASE_URL: model.baseUrl,
    DB_PATH: dbFile,
    TOOLS_DIR: toolsDir,
    OUTPUT_DIR: path.join(path.dirname(toolsDir), 'output'),
    NUDGE_ENABLED: '1',
    APPROVAL_TIMEOUT_SEC: '60'
  }), tg);
  await bot.ready;
  const chat = chatPrinter(tg);

  try {
    console.log('\n########## أول التشغيل (متابعة مستحقة) ##########');
    await sleep(6500);
    chat.flush('أول التشغيل');

    chat.say('/start');
    tg.pushMessage('/start');
    await sleep(1200); chat.flush();

    console.log('\n########## طلب عادي بيستخدم أداة ##########');
    chat.say('شوفلي عروض لابتوب مستعمل');
    tg.pushMessage('شوفلي عروض لابتوب مستعمل');
    await sleep(30000); chat.flush();

    console.log('\n########## طلب تاني وهو شغال: سؤال حالة + طلب جديد + سلام ##########');
    chat.say('اعمل بحث عن موبايل تحت ١٠ آلاف');
    tg.pushMessage('اعمل بحث عن موبايل تحت ١٠ آلاف');
    await sleep(2000); chat.flush();
    chat.say('وصلت لفين؟');
    tg.pushMessage('وصلت لفين؟');
    await sleep(1200); chat.flush();
    chat.say('وبعدين هاتلي ملخص');
    tg.pushMessage('وبعدين هاتلي ملخص');
    await sleep(1200); chat.flush();
    chat.say('ازيك');
    tg.pushMessage('ازيك');
    await sleep(1200); chat.flush();
    await sleep(16000); chat.flush('بعد ما الشغل خلص');

    console.log('\n########## موافقة على فعل مش هينفع أرجعه ##########');
    chat.say('ابعت الإيميل ده');
    tg.pushMessage('ابعت الإيميل ده');
    await sleep(3000); chat.flush('كارت الموافقة');
    chat.say('موافق 1');
    tg.pushMessage('موافق 1');
    await sleep(3000); chat.flush();
    chat.say('موافق 1');
    tg.pushMessage('موافق 1');
    await sleep(1500); chat.flush();

    console.log('\n########## رسالة بالغلط ##########');
    chat.say('كتبتها بالغلط');
    tg.pushMessage('كتبتها بالغلط');
    await sleep(1200); chat.flush();

    console.log('\n########## كلام عادي والشات فاضي ##########');
    chat.say('ازيك');
    tg.pushMessage('ازيك');
    await sleep(2500); chat.flush();

    console.log('\n########## الأوامر ##########');
    for (const cmd of ['/status', '/history', '/memory', '/tools', '/cost', '/resume', '/new']) {
      chat.say(cmd);
      tg.pushMessage(cmd);
      await sleep(1200); chat.flush();
    }

    console.log('\n########## الموديل رافض المفتاح ##########');
    chat.say('جرب المفتاح تاني');
    tg.pushMessage('جرب المفتاح تاني');
    await sleep(3000); chat.flush();
  } finally {
    await bot.stop();
    await tg.close();
    await model.close();
    await site.close();
    try { await require('../src/browser/manager').closeAll(); } catch (_) {}
  }
}

main().catch((err) => { console.error('السكربت وقع:', err.stack || err); process.exit(1); });
