'use strict';
// المقارنة: نفس المقياس، على كل فرع، في شجرة منفصلة، والفرق بينه وبين main.
//
//   node tests/bench/compare.js
//   node tests/bench/compare.js --refs main,origin/feat/outcomes
//   node tests/bench/compare.js --repeat 2        # يتأكد إن الرقم ثابت لكل فرع
//
// المبدأ: المقياس (tests/bench + tests/fixtures/bench) بيتنسخ في شجرة كل
// فرع، والكود اللي بيتقاس هو كود الفرع نفسه. يعني الحالات واحدة والكود هو
// اللي بيتغير — وده اللي بيخلي الفرق رقم مش إحساس.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BENCH_FILES = ['tests/bench', 'tests/fixtures/bench'];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = val;
  }
  return out;
}

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString().trim();
}

// كل فرع على الريموت ليه commit مش في main
function openBranches() {
  let refs = [];
  try {
    refs = git(['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']).split('\n').filter(Boolean);
  } catch (_) { return []; }
  const out = [];
  for (const ref of refs) {
    if (ref.endsWith('/HEAD')) continue;
    try {
      const n = Number(git(['rev-list', '--count', `main..${ref}`]));
      if (n > 0) out.push(ref);
    } catch (_) { /* فرع مش موجود */ }
  }
  return out.sort();
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function runBench(worktree, repeat) {
  const args = [path.join(worktree, 'tests', 'bench', 'run.js'), '--json'];
  if (repeat > 1) args.push('--repeat', String(repeat));
  const out = execFileSync(process.execPath, args, {
    cwd: worktree,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 1000 * 60 * 30
  }).toString();
  return JSON.parse(out.slice(out.indexOf('{')));
}

function safeName(ref) {
  return ref.replace(/^origin\//, '').replace(/[^a-zA-Z0-9._-]/g, '-');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const repeat = Math.max(1, Number(args.repeat || 1));
  const refs = args.refs ? String(args.refs).split(',').map((s) => s.trim()).filter(Boolean) : ['main', ...openBranches()];
  if (!refs.includes('main')) refs.unshift('main');

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nolx-bench-'));
  const results = [];

  for (const ref of refs) {
    const name = safeName(ref);
    const wt = path.join(base, name);
    const row = { ref, commit: '', overall: null, categories: {}, error: null, stable: null };
    try {
      row.commit = git(['rev-parse', '--short', ref]);
      git(['worktree', 'add', '--detach', '--force', wt, ref]);
      // المكتبات: لينك لمكتبات الشجرة الأم، عشان الفرع ميلزمهوش npm install
      try { fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(wt, 'node_modules'), 'dir'); } catch (_) {}
      for (const rel of BENCH_FILES) {
        copyDir(path.join(ROOT, rel), path.join(wt, rel));
      }
      const payload = runBench(wt, repeat);
      row.overall = payload.overall;
      row.passed = payload.passed;
      row.total = payload.total;
      row.stable = payload.stable;
      row.overalls = payload.overalls;
      for (const [id, s] of Object.entries(payload.categories || {})) row.categories[id] = s.score;
      row.failed = (payload.cases || []).filter((c) => !c.pass).map((c) => c.id);
      row.cases = (payload.cases || []).map((c) => ({ id: c.id, category: c.category, pass: c.pass, why: c.why }));
    } catch (err) {
      row.error = String((err && err.stderr && err.stderr.toString().trim().split('\n').slice(-3).join(' ')) || (err && err.message) || err);
    } finally {
      try { git(['worktree', 'remove', '--force', wt]); } catch (_) {
        try { fs.rmSync(wt, { recursive: true, force: true }); } catch (_) {}
      }
    }
    results.push(row);
    process.stderr.write(`${ref} → ${row.overall === null ? 'وقع: ' + row.error : row.overall + '/100'}\n`);
  }

  try { git(['worktree', 'prune']); } catch (_) {}

  const baseRow = results.find((r) => r.ref === 'main') || results[0];
  const catIds = Object.keys((results.find((r) => r.overall !== null) || {}).categories || {});
  const pad = (s, n) => String(s).padEnd(n);
  const num = (v) => (v === null || v === undefined ? '—' : String(v));

  const lines = [];
  lines.push('');
  lines.push(`مقياس nolx — أساس المقارنة ${baseRow.ref} (${baseRow.commit || '?'})`);
  lines.push('');
  lines.push(pad('الفرع', 34) + pad('commit', 10) + pad('الرقم', 8) + pad('الفرق', 8) + catIds.map((c) => pad(c, 18)).join(''));
  lines.push('-'.repeat(34 + 10 + 8 + 8 + catIds.length * 18));
  for (const r of results) {
    const delta = r.overall === null || baseRow.overall === null ? '—' : (r.overall - baseRow.overall >= 0 ? '+' : '') + (r.overall - baseRow.overall);
    const cats = catIds.map((c) => {
      const v = r.categories[c];
      const b = baseRow.categories[c];
      const d = v === undefined || b === undefined ? '' : v === b ? ' ' : `(${v - b >= 0 ? '+' : ''}${v - b})`;
      return pad(`${num(v)}${d}`, 18);
    }).join('');
    lines.push(pad(r.ref, 34) + pad(r.commit || '?', 10) + pad(num(r.overall), 8) + pad(delta, 8) + cats);
  }
  lines.push('');
  if (repeat > 1) {
    lines.push('ثبات الرقم:');
    for (const r of results) lines.push(`  ${pad(r.ref, 34)} ${(r.overalls || []).join(' / ')} ${r.stable ? '✓ ثابت' : '✗ اتغير'}`);
    lines.push('');
  }
  lines.push('الحالات اللي وقعت في كل فرع:');
  for (const r of results) {
    lines.push(`  ${pad(r.ref, 34)} ${r.overall === null ? 'وقع: ' + r.error : (r.failed && r.failed.length ? r.failed.join(', ') : 'مفيش')}`);
  }
  lines.push('');
  console.log(lines.join('\n'));

  if (args.out) fs.writeFileSync(args.out, JSON.stringify(results, null, 1));
  try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}
}

main();
