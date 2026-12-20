'use strict';
// جلسة واتساب محفوظة على القرص، وصورة الـQR اللي بتتبعت على تليجرام.
//
// ليه SQLite مش ملفات: Baileys نفسه بيقول إن useMultiFileAuthState مش
// مضمونة في التشغيل الحقيقي (ملف لكل مفتاح، وكتابة غير ذرية). هنا البوت
// بيتقفل بالسيف كل ٦ ساعات (timeout 21300 في الوركفلو) وبيرجع تاني، فمفتاح
// اتحرق في نص كتابة = جلسة بايظة و QR جديد. SQLite بيكتب في معاملة واحدة.
// لو node:sqlite مش موجود (Node أقدم من 22.13)، بنرجع للملفات في نفس المجلد
// بدل ما القناة تقف.
const fs = require('fs');
const path = require('path');

const BAILEYS = '@whiskeysockets/baileys';

function loadBaileys() {
  // تحميل متأخر: تشغيل تليجرام بس مش محتاج المكتبة دي أصلاً.
  // eslint-disable-next-line global-require
  return require(BAILEYS);
}

async function openAuthState(authDir, logger) {
  fs.mkdirSync(authDir, { recursive: true });
  const baileys = loadBaileys();
  const dbFile = path.join(authDir, 'wa-auth.db');

  if (typeof baileys.useSqliteAuthState === 'function') {
    try {
      const opened = await baileys.useSqliteAuthState({ dbPath: dbFile, driver: 'node:sqlite' });
      return {
        state: opened.state,
        saveCreds: opened.saveCreds,
        close: () => { try { opened.close(); } catch (_) {} },
        kind: 'sqlite',
        where: dbFile
      };
    } catch (err) {
      logger.warn(`جلسة واتساب: SQLite مش متاح (${err.message}) — هستخدم ملفات في نفس المجلد`);
    }
  }

  const keysDir = path.join(authDir, 'keys');
  const { state, saveCreds } = await baileys.useMultiFileAuthState(keysDir);
  return { state, saveCreds, close: () => {}, kind: 'files', where: keysDir };
}

// الـQR بيتبعت صورة على تليجرام، مش نص في اللوج. صاحب البوت مش بيقرا اللوج.
async function qrToPng(qr, filePath) {
  // eslint-disable-next-line global-require
  const QRCode = require('qrcode');
  const buf = await QRCode.toBuffer(String(qr), {
    type: 'png',
    width: 720,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000ff', light: '#ffffffff' }
  });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return filePath;
}

module.exports = { openAuthState, qrToPng, loadBaileys };
