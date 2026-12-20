'use strict';
// تسجيل دخول مرة واحدة: بيفتح المتصفح على البروفايل الدائم، بتسجّل دخولك بإيدك،
// بتدوس Enter هنا، والبصمة والكوكيز بتتحفظ في البروفايل. الأيجنت بعدها بيكمّل
// على نفس الجلسة من غير ما يشوف أي باسورد.
//
// الاستخدام:  node scripts/login-once.js [اسم-الجلسة] [الرابط]
const readline = require('readline');
const config = require('../src/config').load();
const manager = require('../src/browser/manager');

(async () => {
  const session = process.argv[2] || config.browser.defaultSession;
  const url = process.argv[3] || 'https://accounts.google.com/';
  const logger = { info: console.log, warn: console.warn, error: console.error, debug() {} };

  console.log(`هفتح المتصفح على الجلسة "${session}".`);
  console.log(`البروفايل: ${config.browser.sessionsDir}\\${session}`);
  let s;
  try {
    s = await manager.getSession(config, logger, session);
  } catch (err) {
    console.error('مقدرتش أفتح المتصفح:', err.message);
    console.error('شغّل: npm i patchright && npx patchright install chrome');
    process.exit(1);
  }

  await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  console.log('\nسجّل دخولك بإيدك في الشباك اللي فتح.');
  console.log('لما تخلص ويبان إنك داخل، ارجع هنا ودوس Enter.');
  console.log('(ممنوع تكتب أي باسورد هنا — الباسورد بيتكتب في المتصفح بس)');

  await new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('', () => { rl.close(); resolve(); });
  });

  await manager.closeAll();
  console.log('اتقفل. الجلسة محفوظة في البروفايل، والأيجنت هيستخدمها.');
  process.exit(0);
})();
