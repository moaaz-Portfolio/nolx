'use strict';
// السماح بالوجهات. الصفحة اللي البوت بيفتحها محتوى خارجي، ومش كل رابط فيها
// المفروض يتفتح. لو صاحبك حدد قايمة نطاقات في .env، أي رابط برّاها بيترفض.
//
// من غير قايمة (ALLOWED_HOSTS فاضي) كل النطاقات مسموحة زي الأول — الإعداد
// اختياري، بس أول ما يتحدد بيبقى إلزامي.

function parseAllowed(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function hostMatches(host, pattern) {
  const h = String(host || '').toLowerCase();
  const p = String(pattern || '').toLowerCase();
  if (!h || !p) return false;
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return h === base || h.endsWith('.' + base);
  }
  return h === p || h.endsWith('.' + p);
}

// بترجع { ok, reason, host }
function checkUrl(url, { allowedHosts = [] } = {}) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch (_) {
    return { ok: false, reason: 'الرابط مش صالح' };
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { ok: false, reason: `البروتوكول ${parsed.protocol} مش مسموح. http و https بس — الروابط المحلية (file:) ممنوعة` };
  }
  const host = parsed.hostname;
  const list = parseAllowed(allowedHosts.join ? allowedHosts.join(',') : allowedHosts);
  if (!list.length) return { ok: true, host };
  if (!list.some((p) => hostMatches(host, p))) {
    return {
      ok: false,
      host,
      reason: `النطاق ${host} مش في القايمة المسموحة (${list.join(', ')}). لو لازم تفتحه، صاحبك يضيفه في ALLOWED_HOSTS.`
    };
  }
  return { ok: true, host };
}

// عناوين داخلية أو محلية: localhost، الشبكة الخاصة، link-local (فيها خدمة
// metadata بتاعة السحابة 169.254.169.254)، وأي اسم بيلفّ على البيت.
const PRIVATE_RE = /^(localhost|.*\.localhost|.*\.internal|.*\.local)$/i;

// عناوين IPv6 اللي بتلف عنوان IPv4: ::ffff:127.0.0.1 و ::127.0.0.1 لازم
// يتحولوا لشكلهم IPv4 قبل الفحص، وإلا بوابة العناوين الداخلية بتتلف.
function unmapV4(h) {
  const s = String(h || '').toLowerCase();
  const m = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (m) return m[1];
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return s;
}

function isPrivateHost(host) {
  const h = unmapV4(String(host || '').toLowerCase().replace(/^\[|\]$/g, ''));
  if (!h) return true;
  if (PRIVATE_RE.test(h)) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '::') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!v4) return false;
  const a = Number(v4[1]);
  const b = Number(v4[2]);
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

// استثناء loopback محدود: منافذ بعينها فتحتها العملية دي (سيرفر الفيكستشر
// في التيستات، ومعاينة الموقع). مش افتراضي، ومش نطاق خاص، ومش 169.254/16.
let loopbackPorts = new Set();
function allowLoopbackPort(port) {
  const n = Number(port);
  if (Number.isInteger(n) && n > 0 && n < 65536) loopbackPorts.add(n);
}
function resetLoopbackPorts() { loopbackPorts = new Set(); }

function isAllowedLoopback(host, url) {
  const h = String(host || '').toLowerCase();
  if (!['127.0.0.1', 'localhost', '::1'].includes(h)) return false;
  try {
    const u = new URL(url);
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    return loopbackPorts.has(port);
  } catch (_) { return false; }
}

// بوابة كاملة لوجهة: البروتوكول + القايمة المسموحة + منع الداخلي.
function checkDestination(url, opts = {}) {
  const base = checkUrl(url, opts);
  if (!base.ok) return base;
  if (isPrivateHost(base.host) && !isAllowedLoopback(base.host, url)) {
    return { ok: false, host: base.host, private: true, reason: `العنوان ${base.host} داخلي/محلي — مش هفتحه من هنا.` };
  }
  return base;
}

module.exports = { checkUrl, parseAllowed, hostMatches, isPrivateHost, checkDestination, allowLoopbackPort, resetLoopbackPorts, isAllowedLoopback };
