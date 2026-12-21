'use strict';
// معاينة محلية للمشروع: سيرفر ملفات صغير على 127.0.0.1 بس.
//
// ليه سيرفر ومش ملف HTML مفتوح: صفحات كتير محتاجة نفس الأصل (fetch، موديولات،
// مسارات نسبية)، وفتح ملف من القرص بيكسرها. المعاينة بتشتغل على الجهاز اللي
// البوت شغال عليه، فالرابط بيوصل لصاحبه هناك — مش موقع منشور على النت.
//
// مقفول على loopback: مفيش استماع على 0.0.0.0، فمفيش حد على الشبكة بيوصله.
// وكل مسار بيتحل جوه مجلد المشروع بس.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { resolveSafe } = require('../security/sandbox');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg'
};

const MAX_SERVE_BYTES = 12 * 1024 * 1024;

// سيرفر لكل مشروع، بنفس المفتاح (المجلد). مش بنفتح سيرفر جديد كل نداء.
const servers = new Map();

function send(res, status, text, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(text);
}

function handlerFor(root) {
  return (req, res) => {
    let rel;
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      rel = decodeURIComponent(url.pathname);
    } catch (_) {
      return send(res, 400, 'طلب مش مفهوم.');
    }
    if (rel.includes('\u0000')) return send(res, 400, 'طلب مرفوض.');
    if (rel === '/' || rel === '') rel = '/index.html';
    let target;
    try {
      target = resolveSafe(root, '.' + rel);
    } catch (err) {
      return send(res, 403, 'المسار ده بره المشروع.');
    }
    let stat;
    try {
      stat = fs.statSync(target);
    } catch (_) {
      return send(res, 404, `مفيش ملف بالمسار ده في المشروع: ${rel}`);
    }
    if (stat.isDirectory()) {
      target = path.join(target, 'index.html');
      try { stat = fs.statSync(target); } catch (_) { return send(res, 404, 'المجلد ده مفيهوش index.html.'); }
    }
    if (!stat.isFile()) return send(res, 404, 'مفيش ملف بالمسار ده.');
    if (stat.size > MAX_SERVE_BYTES) return send(res, 413, `الملف أكبر من ${MAX_SERVE_BYTES} بايت — المعاينة مش هتبعته.`);
    const type = TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(target).on('error', () => res.end()).pipe(res);
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      // نفس آلية الاستثناء الوحيدة: منفذ فتحته العملية دي بنفسها، على
      // loopback بس. hosts.js هو اللي بيقرر، مش check تاني هنا.
      try { require('../security/hosts').allowLoopbackPort(addr.port); } catch (_) {}
      resolve(`http://127.0.0.1:${addr.port}/`);
    });
  });
}

// تشغيل المعاينة لمشروع. بيرجع نفس الرابط لو المعاينة شغالة أصلًا.
async function start(root) {
  const key = path.resolve(root);
  const existing = servers.get(key);
  if (existing && existing.server.listening) return { url: existing.url, reused: true, port: existing.port };
  const server = http.createServer(handlerFor(key));
  // مش بنخلي السيرفر يمسك العملية مفتوحة لو حصل خطأ في مكان تاني.
  server.unref();
  const url = await listen(server);
  const port = Number(new URL(url).port);
  servers.set(key, { server, url, port });
  return { url, reused: false, port };
}

function stop(root) {
  const key = path.resolve(root);
  const entry = servers.get(key);
  if (!entry) return false;
  servers.delete(key);
  try { entry.server.close(); } catch (_) {}
  return true;
}

function stopAll() {
  for (const key of [...servers.keys()]) stop(key);
}

function running() {
  return [...servers.entries()].map(([root, entry]) => ({ root, url: entry.url }));
}

// هل العنوان محلي (الجهاز نفسه)؟ المتصفح كان بيفتحه، وده اللي خلّى الموديل
// يقدر يفتح أي خدمة محلية. المحلي بقى مفتوح لمعاينات المشاريع بس.
function isLoopbackUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch (_) { return false; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return ['127.0.0.1', '::1', 'localhost', '0:0:0:0:0:0:0:1'].includes(host);
}

// هل الرابط ده معاينة فتحناها إحنا في العملية دي؟ المسموح هو البورت اللي
// سيرفر معاينة شغال عليه، مش «أي حاجة على 127.0.0.1»: البوت مش عايز يقرا
// أي خدمة محلية تانية على الجهاز.
function isPreviewUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch (_) {
    return false;
  }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) return false;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if ([...servers.values()].some((entry) => entry.port === port)) return true;
  // المنفذ اللي العملية دي سجّلته في hosts (فيكستشر أو معاينة): نفس الاستثناء
  // الوحيد، والحكم فيه لـhosts مش لنسخة تانية هنا.
  try { return require('../security/hosts').isAllowedLoopback(host, String(value)); } catch (_) { return false; }
}

module.exports = { start, stop, stopAll, running, isPreviewUrl, isLoopbackUrl, MAX_SERVE_BYTES, TYPES };
