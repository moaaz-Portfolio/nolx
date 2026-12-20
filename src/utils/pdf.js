'use strict';
// نص من ملف PDF من غير أي مكتبة خارجية.
// الفكرة: الـPDF ملف نصي في الأساس؛ المحتوى جوه streams، أغلبها مضغوط بـFlateDecode
// (zlib). بنفك الضغط، وبنقرا أوامر النص (Tj / TJ / ' / ") ونطلع الكلام.
// لو الملف صور ممسوحة (سكانر) مفيش نص نستخرجه، وبنقولها صريحة بدل ما نرجع بايتات.
const zlib = require('zlib');

function isPdfBuffer(buf, contentType = '') {
  if (/application\/pdf/i.test(String(contentType))) return true;
  if (!buf || buf.length < 5) return false;
  return buf.slice(0, 5).toString('latin1') === '%PDF-';
}

// كل الـstreams في الملف، ومعاها قاموسها (اللي بيقول إيه نوع الضغط)
function streams(latin) {
  const out = [];
  let i = 0;
  while (i < latin.length) {
    const at = latin.indexOf('stream', i);
    if (at === -1) break;
    // "endstream" نفسها فيها "stream" — لازم نتأكد إنها مش هي
    if (latin.slice(at - 3, at) === 'end') { i = at + 6; continue; }
    let start = at + 6;
    if (latin[start] === '\r') start++;
    if (latin[start] === '\n') start++;
    const end = latin.indexOf('endstream', start);
    if (end === -1) break;
    const dict = latin.slice(Math.max(0, at - 500), at);
    out.push({ dict, raw: Buffer.from(latin.slice(start, end), 'latin1') });
    i = end + 9;
  }
  return out;
}

function inflate(buf) {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync, zlib.gunzipSync]) {
    try { return fn(buf); } catch (_) {}
  }
  return null;
}

// فك هروب النص جوه أقواس الـPDF: \( \) \\ \n \ddd
function unescapePdfString(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { out += c; continue; }
    const n = body[++i];
    if (n === undefined) break;
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === '(' || n === ')' || n === '\\') out += n;
    else if (n >= '0' && n <= '7') {
      let oct = n;
      while (oct.length < 3 && body[i + 1] >= '0' && body[i + 1] <= '7') oct += body[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === '\n') { /* سطر مكسور */ }
    else out += n;
  }
  return out;
}

// الكلام من محتوى صفحة: بنمشي على الأوامر ونلم النص
function textFromContent(content) {
  let out = '';
  let i = 0;
  let pending = [];
  let nums = [];
  // كل Tj/TJ عملية نص مستقلة. لو اللي قبلها خلص بحرف/رقم والجديد بيبدأ بحرف/رقم،
  // يبقى بينهم مسافة في الأصل (الـPDF بيحدد مكان كل جزء بنفسه).
  const flush = () => {
    if (!pending.length) return;
    const piece = pending.join('');
    pending = [];
    if (!piece) return;
    const prev = out.slice(-1);
    if (/[\p{L}\p{N}]/u.test(prev) && /^[\p{L}\p{N}]/u.test(piece)) out += ' ';
    out += piece;
  };
  while (i < content.length) {
    const c = content[i];
    if (c === '(') {
      // نص: لحد القوس المقفول مع احترام الهروب
      let j = i + 1;
      let depth = 1;
      let body = '';
      while (j < content.length && depth > 0) {
        const ch = content[j];
        if (ch === '\\') { body += ch + (content[j + 1] || ''); j += 2; continue; }
        if (ch === '(') depth++;
        if (ch === ')') { depth--; if (!depth) break; }
        body += ch;
        j++;
      }
      pending.push(unescapePdfString(body));
      i = j + 1;
      continue;
    }
    if (c === '[') {
      // مصفوفة TJ: نصوص وأرقام (الأرقام كيرنينج). الرقم السالب الكبير = مسافة
      const close = content.indexOf(']', i);
      const inner = content.slice(i + 1, close === -1 ? content.length : close);
      let last = 0;
      let k = 0;
      while (k < inner.length) {
        const ch = inner[k];
        if (ch === '(') {
          let j = k + 1; let depth = 1; let body = '';
          while (j < inner.length && depth > 0) {
            const cc = inner[j];
            if (cc === '\\') { body += cc + (inner[j + 1] || ''); j += 2; continue; }
            if (cc === '(') depth++;
            if (cc === ')') { depth--; if (!depth) break; }
            body += cc; j++;
          }
          const txt = unescapePdfString(body);
          if (last < -80 && txt && !/\s$/.test(out) && !/^\s/.test(txt)) pending.push(' ');
          pending.push(txt);
          k = j + 1; last = 0; continue;
        }
        const num = /^-?\d+(\.\d+)?/.exec(inner.slice(k));
        if (num) { last = Number(num[0]); k += num[0].length; continue; }
        k++;
      }
      i = close === -1 ? content.length : close + 1;
      continue;
    }
    if (content.startsWith('TJ', i) || content.startsWith('Tj', i)) { flush(); i += 2; continue; }
    if (content.startsWith('Td', i) || content.startsWith('TD', i)) {
      // "x y Td": لو نزل سطر (y كبير) يبقى سطر جديد، ولو حركة صغيرة جوه نفس
      // السطر يبقى مسافة. من غير التفرقة دي الكلام بيتقطع في نص الجملة.
      flush();
      const dy = Math.abs(Number(nums[nums.length - 1]) || 0);
      out += dy > 1.5 ? '\n' : ' ';
      nums = [];
      i += 2;
      continue;
    }
    if (content.startsWith('T*', i)) { flush(); out += '\n'; nums = []; i += 2; continue; }
    if (c === '-' || (c >= '0' && c <= '9')) {
      const m = /^-?\d+(\.\d+)?/.exec(content.slice(i, i + 12));
      if (m) { nums.push(m[0]); if (nums.length > 2) nums.shift(); i += m[0].length; continue; }
    }
    if (content.startsWith("'", i)) { flush(); out += '\n'; i += 1; continue; }
    i++;
  }
  flush();
  return out;
}

// النص النهائي: بنلم نص كل الصفحات، وبنضغط المسافات والسطور الزايدة
function pdfToText(buf) {
  if (!isPdfBuffer(buf)) return '';
  const latin = buf.toString('latin1');
  const parts = [];
  for (const st of streams(latin)) {
    // الصور مش نص
    if (/\/Subtype\s*\/Image|\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(st.dict)) continue;
    let data = st.raw;
    if (/\/FlateDecode/.test(st.dict)) {
      const inf = inflate(data);
      if (!inf) continue;
      data = inf;
    } else if (/\/Filter/.test(st.dict)) {
      // فلاتر تانية (LZW/ASCII85…) مش مدعومة هنا
      continue;
    }
    const content = data.toString('latin1');
    if (!/\bTj\b|\bTJ\b/.test(content)) continue;
    const text = textFromContent(content);
    if (text.trim()) parts.push(text);
  }
  return parts.join('\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { isPdfBuffer, pdfToText, textFromContent, streams };
