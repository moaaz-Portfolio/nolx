'use strict';
// حذف ملف بهدوء: لو مش موجود أو مقدرناش نمسحه، مفيش داعي نوقع حاجة.
const fs = require('fs');

function deleteQuietly(file, logger = null) {
  if (!file) return false;
  try {
    fs.unlinkSync(file);
    return true;
  } catch (err) {
    if (err && err.code !== 'ENOENT' && logger) logger.warn(`مقدرتش أمسح ${file} — ${err.message}`);
    return false;
  }
}

module.exports = { deleteQuietly };
