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

module.exports = { checkUrl, parseAllowed, hostMatches };
