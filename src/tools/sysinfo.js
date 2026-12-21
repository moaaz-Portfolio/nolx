'use strict';
// أرقام الجهاز الحقيقية. القاعدة القديمة كانت "متألفش أرقام" — الأسهل والأصح
// إن الأرقام تبقى أداة: الموديل بيسألها بدل ما يخمّن، واللي بيرجع هو اللي
// الجهاز بيقوله دلوقتي.
const os = require('os');
const fs = require('fs');

function mb(bytes) { return Math.round(Number(bytes) / (1024 * 1024)); }

function disk() {
  try {
    const st = fs.statfsSync(process.cwd());
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    return { totalMb: mb(total), freeMb: mb(free), usedMb: mb(total - free) };
  } catch (_) {
    return null;
  }
}

module.exports = {
  name: 'sysinfo',
  description: 'أرقام الجهاز اللي البوت شغال عليه: الرام، المساحة، عدد الأنوية، النظام، نسخة نود. أي رقم عن الجهاز لازم ييجي من هنا، مش من دماغك.',
  risk: 0,
  retryable: true,
  parameters: { type: 'object', properties: {}, required: [] },
  async handler() {
    const total = mb(os.totalmem());
    const free = mb(os.freemem());
    const d = disk();
    const lines = [
      `الرام: ${total} ميجا الكل، ${free} ميجا فاضية، ${total - free} ميجا مستخدمة`,
      `الأنوية: ${os.cpus().length}`,
      `النظام: ${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
      `نود: ${process.version}`,
      `البوت شغال بقاله: ${Math.round(process.uptime() / 60)} دقيقة`
    ];
    if (d) lines.push(`المساحة: ${d.totalMb} ميجا الكل، ${d.freeMb} ميجا فاضية، ${d.usedMb} مستخدمة`);
    else lines.push('المساحة: مش مقروءة على النظام ده');
    lines.push('', 'دي أرقام من الجهاز نفسه دلوقتي. استخدمها زي ما هي، ومتزوّدش ولا تنقص.');
    return lines.join('\n');
  }
};
