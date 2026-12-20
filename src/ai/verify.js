'use strict';
// مدقق الادعاءات: الموديل هو اللي يحكم إذا كان الرد بيدّعي حاجة مش موجودة في
// نتيجة الأدوات. مفيش قايمة كلمات هنا — الحكم على المعنى، والقايمة القديمة
// (guards.CLAIM_RULES) بقت احتياطي لما النداء نفسه يفشل.
const MARKER = 'VERIFY_CLAIMS_V1';

function parseVerdict(text) {
  const raw = String(text || '');
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    if (typeof obj.unsupported !== 'boolean') return null;
    return { supported: !obj.unsupported, claims: Array.isArray(obj.claims) ? obj.claims.slice(0, 4).map(String) : [] };
  } catch (_) {
    return null;
  }
}

function createClaimVerifier({ provider, logger }) {
  async function verify({ draft, toolText }) {
    if (!provider || !String(draft || '').trim()) return null;
    const messages = [
      {
        role: 'system',
        content: `${MARKER}\nإنت مدقق. عندك نتيجة الأدوات اللي البوت استخدمها، وعندك رد البوت لصاحبه. الحكم المطلوب: هل الرد بيدّعي حاجة (حدث زي إرسال أو حجز أو تسجيل، أو رقم، أو نتيجة) مش موجودة في نتيجة الأدوات؟\n- اللي قاله صاحبه بنفسه مش ادعاء.\n- الكلام العام أو النصيحة مش ادعاء.\n- لو الادعاء موجود في نتيجة الأدوات، ده مش ادعاء غير مدعوم.\nرد بـJSON بس: {"unsupported": true|false, "claims": ["الادعاء غير المدعوم بكلامه"]}`
      },
      { role: 'user', content: `نتيجة الأدوات:\n${String(toolText || '').slice(0, 6000)}\n\nرد البوت:\n${String(draft).slice(0, 2000)}` }
    ];
    try {
      const res = await provider.chat({ messages, tools: [] });
      const verdict = parseVerdict(res && res.message && res.message.content);
      if (!verdict && logger) logger.debug('verify: رد المدقق مش JSON — هنرجع للاحتياطي');
      return verdict;
    } catch (err) {
      if (logger) logger.warn('verify: نداء المدقق فشل — ' + String(err.message).slice(0, 120));
      return null;
    }
  }
  return { verify, MARKER };
}

module.exports = { createClaimVerifier, parseVerdict, MARKER };
