'use strict';
// بصم ملفات الأمان. بيتشغّل بإيد صاحب البوت بعد أي تعديل مقصود على بوابة
// الموافقة أو مصنّف الخطر أو حلقة التنفيذ. الأدوات نفسها مش بتقدر تشغّله —
// مفيش أداة بتكتب في src/security.
const fs = require('fs');
const protectedPaths = require('../src/security/protected');

const drift = protectedPaths.drift();
const manifest = protectedPaths.buildManifest();
fs.writeFileSync(protectedPaths.MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
console.log(`ات بصمت ${Object.keys(manifest.files).length} ملف أمان.`);
if (!drift.ok) console.log('اللي كان متغيّر قبل البصمة:', JSON.stringify(drift.changed));
