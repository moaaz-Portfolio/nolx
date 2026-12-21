'use strict';
// قياس الشغل بدل التخمين: كل خطوة بتسجل وقتها، ومنه قد إيه اتصرف في
// المتصفح، وفي آخر الشغل بنسجل أقصى رام وصلت له العملية. الأرقام دي هي
// اللي بتقول كام شغل ينفع يمشي في نفس الوقت، مش رأي حد.

function secs(ms) {
  return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1) + 'ث';
}

// نص الخطوة مبيتسجلش هنا: ممكن يكون فيه كلام صاحبه. اللي بيفرق في القياس هو
// الوقت، والخطوة رقم كام — مش نصها.
function stepLine({ jobId, index, total, step, wallMs, browserMs, corr }) {
  const link = corr ? ` corr=${corr}` : '';
  return `[شغل #${jobId}] خطوة ${Number(index) + 1}/${total}${link} — وقت ${secs(wallMs)}، منها ${secs(browserMs)} في المتصفح`;
}

function peakRssMb() {
  try {
    const usage = typeof process.resourceUsage === 'function' ? process.resourceUsage() : null;
    if (!usage || !usage.maxRSS) return null;
    return Math.round(usage.maxRSS / 1024);
  } catch (_) {
    return null;
  }
}

function peakRssLine(jobId, mb = peakRssMb()) {
  return mb === null
    ? `[شغل #${jobId}] أقصى رام للعملية: مش مقروء`
    : `[شغل #${jobId}] أقصى رام للعملية: ${mb} ميجا`;
}

function totalLine({ jobId, steps, wallMs, browserMs }) {
  return `[شغل #${jobId}] خلص ${steps} خطوات في ${secs(wallMs)}، منها ${secs(browserMs)} في المتصفح`;
}

// أدوات المتصفح هي اللي بتاكل وقت ورام. بنلف حولها عشان نقيسها لوحدها.
const BROWSER_TOOL = /^(browser_|site_login$|read_url$)/;

function wrapRegistry(registry) {
  const stats = { browserMs: 0, browserCalls: 0 };
  const wrapped = new Map();
  for (const [name, tool] of registry.tools) {
    if (!BROWSER_TOOL.test(name)) { wrapped.set(name, tool); continue; }
    wrapped.set(name, {
      ...tool,
      handler: async (args, ctx) => {
        const started = Date.now();
        try {
          return await tool.handler(args, ctx);
        } finally {
          stats.browserMs += Date.now() - started;
          stats.browserCalls += 1;
        }
      }
    });
  }
  return {
    stats,
    registry: {
      ...registry,
      tools: wrapped,
      get: (name) => wrapped.get(name),
      schemas: () => registry.schemas(),
      list: () => registry.list()
    }
  };
}

module.exports = { secs, stepLine, peakRssMb, peakRssLine, totalLine, wrapRegistry, BROWSER_TOOL };
