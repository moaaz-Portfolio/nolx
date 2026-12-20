'use strict';
// فرق بين نسختين من ملف: سطور مشتركة، والباقي - / +. ده اللي بيتعرض لصاحب
// البوت في طلب الموافقة، وده اللي بيتحفظ في مسودة الباتش.

function splitLines(text) {
  return String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
}

// أطول سلسلة سطور مشتركة (LCS) — ملفات المشروع صغيرة، فالجداول دي كفاية.
function lcs(a, b) {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

// بيرجع قايمة عمليات: {type:'same'|'add'|'del', line}
function ops(before, after) {
  const a = splitLines(before);
  const b = splitLines(after);
  const table = lcs(a, b);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ type: 'same', line: a[i] }); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) { out.push({ type: 'del', line: a[i] }); i++; }
    else { out.push({ type: 'add', line: b[j] }); j++; }
  }
  while (i < a.length) { out.push({ type: 'del', line: a[i] }); i++; }
  while (j < b.length) { out.push({ type: 'add', line: b[j] }); j++; }
  return out;
}

function stats(before, after) {
  const list = ops(before, after);
  return {
    added: list.filter((o) => o.type === 'add').length,
    removed: list.filter((o) => o.type === 'del').length,
    unchanged: list.filter((o) => o.type === 'same').length,
    identical: list.every((o) => o.type === 'same')
  };
}

// unified diff مبسّط: كل سطر مع + أو - أو مسافة، ومعاه رقم السطر في القديم
// والجديد. مش محتاج patch(1) — الإطباق عندنا بيتعمل بكتابة المحتوى الجديد.
function unified(before, after, { label = 'file', context = 3, maxLines = 400 } = {}) {
  const list = ops(before, after);
  if (list.every((o) => o.type === 'same')) return '';
  const keep = new Set();
  list.forEach((op, idx) => {
    if (op.type === 'same') return;
    for (let k = Math.max(0, idx - context); k <= Math.min(list.length - 1, idx + context); k++) keep.add(k);
  });
  const lines = [`--- a/${label}`, `+++ b/${label}`];
  let oldNo = 1;
  let newNo = 1;
  let prevKept = false;
  for (let idx = 0; idx < list.length; idx++) {
    const op = list[idx];
    if (keep.has(idx)) {
      if (!prevKept && lines.length > 2) lines.push('@@');
      lines.push(`${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '}${op.line}`);
      prevKept = true;
    } else {
      prevKept = false;
    }
    if (op.type !== 'add') oldNo++;
    if (op.type !== 'del') newNo++;
    if (lines.length > maxLines) { lines.push(`… الفرق أطول من ${maxLines} سطر، اتقص`); break; }
  }
  return lines.join('\n');
}

module.exports = { ops, stats, unified, splitLines };
