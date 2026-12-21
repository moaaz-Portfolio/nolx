'use strict';
// فلتر الصور: طبقتين مستقلتين، والبوت بيمسك لو أي واحدة عدّت حدها.
//
//  ١) طبقة الأجزاء المكشوفة — NudeNet 320n. بتقول "فيه عضو مكشوف" وبتحدده.
//  ٢) طبقة الصورة كلها — موديل nsfw (porn / sexy / hentai / drawings / neutral).
//     دي اللي بتمسك اللي الطبقة الأولى بتسيبه: لانجيري، صور فنية، لقطات مقرّبة.
//
// الأرقام اللي اختارت الحدود موجودة في docs/IMAGE-FILTER.md، وكلها مقاسة على
// صور حقيقية مش تخمين.
const path = require('path');
const { spawn } = require('child_process');

// حدود القرار. أي تعديل هنا لازم يعدّي على تيستات الفلتر في tests/run.js:
// ١٩٥ (كل حد من الناحيتين)، ١٩٦ (مسار الجروب من نقطة الدخول)، و٢٦٩ (تعريف
// مجموع العُري).
const DEFAULTS = {
  // درجة الجزء المكشوف اللي بعدها بنقول عُري. NudeNet بيرجّع حاجات بدرجات
  // واطية كتير (٠.٣ و٠.٤ على وشوش وصدور متغطية)، فالقرار مش على أي نتيجة.
  exposed: 0.55,
  // porn لوحده كفاية من ٠.٤٥. الرقم ده واقف في فراغ واسع مقاس: أعلى porn على
  // صورة عادية في القياس ٠.٢٨٥ (سيرف)، والإباحي الحقيقي ٠.٩٥+. كان ٠.٦،
  // وخفضناه بعد ما sexy خرج من مجموع العُري: صورة porn ٠.٥٩ + sexy ٠.٤٩ كانت
  // بتفلت من غير أي إجراء، وده أسوأ من الإنذار.
  porn: 0.45,
  // ولا مجموع الإشارات الجنسية (porn + hentai + sexy) من ٠.٩.
  sexualSum: 0.9,
  // إشارة "مثير" لوحدها: مش مسح، بلاغ لصاحبه بس.
  sexy: 0.5,
  hentai: 0.5
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// القرار من الأرقام بس. مفصولة عن التشغيل عشان تتختبر من غير موديلات.
function decide(result, thresholds = DEFAULTS) {
  const t = { ...DEFAULTS, ...(thresholds || {}) };
  const max = (result && result.max) || {};
  const exposed = (result && result.exposed) || [];
  const reasons = [];

  const worst = exposed
    .filter((d) => num(d.score) >= t.exposed)
    .sort((a, b) => num(b.score) - num(a.score))[0];
  if (worst) reasons.push({ layer: 'parts', why: worst.class, score: num(worst.score) });

  const porn = num(max.porn);
  const hentai = num(max.hentai);
  const sexy = num(max.sexy);
  // مجموع «الإباحي» بيحسب إشارات العُري الصريح بس: porn + hentai + أقوى جزء
  // مكشوف. sexy مش داخل فيه بالقصد: صورة سيرف أو بيتش فولي عادية بتقيس sexy
  // عالي من غير أي عُري، وكانت بتتطرد لأن sexy لوحده كفى يوصل المجموع 0.9.
  // sexy ليه قراره الخاص (مثير) اللي بيوقف عند المسح + الإنذار، مش الطرد.
  const exposedTop = worst ? num(worst.score) : 0;
  // بنقرّب لـ٤ أرقام قبل المقارنة: 0.3 + 0.6 في الفاصلة العائمة بتطلع
  // 0.8999999999999999، فالحد ٠.٩ بالظبط كان بيعدّي من غير ما يتمسك.
  const sum = Number((porn + hentai + exposedTop).toFixed(4));
  const pornHit = porn >= t.porn;
  const sumHit = !pornHit && sum >= t.sexualSum;
  if (pornHit) reasons.push({ layer: 'whole', why: 'porn', score: porn });
  else if (sumHit) reasons.push({ layer: 'whole', why: 'sexual-sum', score: Number(sum.toFixed(4)) });

  const scores = { porn, hentai, sexy, exposed: exposedTop, sum };

  // إباحي أو عُري صريح: حذف فوري وطرد من الجروب. القرار مش محتاج تأكيد —
  // صاحبه اختار كده، والتراجع موجود (أمر الرجوع في أوامر الجروب).
  if (reasons.length) {
    const level = (pornHit || sumHit) ? 'porn' : 'nude';
    return { level, action: 'kick', reasons, scores };
  }

  // خادشة للحياء: حذف فوري وإنذار في الجروب، من غير طرد.
  if (sexy >= t.sexy || hentai >= t.hentai) {
    return {
      level: 'suggestive',
      action: 'warn',
      reasons: [{ layer: 'whole', why: sexy >= t.sexy ? 'sexy' : 'hentai', score: Math.max(sexy, hentai) }],
      scores
    };
  }

  return { level: null, action: 'none', reasons: [], scores };
}

// عامل بايثون واحد طويل العمر. تحميل الموديلات بيحصل مرة واحدة، والفحص
// نفسه بيتنفذ على نفس العملية (٤٠-١٥٠ مللي للصورة).
function createWorker({ pythonBin, scriptPath, modelPath, timeoutMs = 20000, logger = null } = {}) {
  const bin = pythonBin || process.env.PYTHON_BIN || 'python3';
  const script = scriptPath || path.join(__dirname, '..', '..', 'scripts', 'image-guard.py');
  let child = null;
  let buf = '';
  let seq = 0;
  let ready = null;
  let restarts = 0;
  const pending = new Map();

  function failAll(err) {
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  }

  function start() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const env = { ...process.env };
      if (modelPath) env.IMAGE_GUARD_NSFW_MODEL = modelPath;
      child = spawn(bin, [script], { stdio: ['pipe', 'pipe', 'pipe'], env });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('عامل فحص الصور ماردّش في الوقت'));
        try { child.kill('SIGKILL'); } catch (_) {}
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch (_) { continue; }
          if (msg.ready) {
            if (!settled) { settled = true; clearTimeout(timer); resolve(true); }
            continue;
          }
          if (msg.ok === false && !msg.id) {
            if (!settled) { settled = true; clearTimeout(timer); reject(new Error(msg.error || 'عامل فحص الصور فشل')); }
            continue;
          }
          const p = pending.get(msg.id);
          if (p) {
            pending.delete(msg.id);
            if (msg.ok) p.resolve(msg);
            else p.reject(new Error(msg.error || 'فحص فشل'));
          }
        }
      });

      let stderr = '';
      child.stderr.on('data', (c) => { stderr += c.toString('utf8'); if (stderr.length > 4000) stderr = stderr.slice(-2000); });

      child.on('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        failAll(err);
      });
      child.on('exit', (code) => {
        child = null;
        ready = null;
        buf = '';
        const err = new Error(`عامل فحص الصور وقف (${code}) ${stderr.slice(-300)}`);
        failAll(err);
        if (logger) logger.warn({ code }, 'image-guard worker exited');
      });
    });
    return ready;
  }

  async function check(filePath) {
    await start();
    const id = ++seq;
    const payload = JSON.stringify({ id, path: filePath }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('فحص الصورة خد وقت أطول من المسموح'));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      child.stdin.write(payload);
    });
  }

  function stop() {
    if (!child) return;
    try { child.stdin.write(JSON.stringify({ stop: true }) + '\n'); } catch (_) {}
    try { child.kill('SIGTERM'); } catch (_) {}
    child = null;
    ready = null;
  }

  return { check, stop, get restarts() { return restarts; } };
}

// الواجهة اللي البوت بينادي عليها. scorer ممكن يتحقن في الاختبارات.
function createImageGuard({ config = {}, logger = null, scorer = null, stats = null } = {}) {
  const cfg = config.imageGuard || config.image_guard || {};
  const thresholds = { ...DEFAULTS, ...(cfg.thresholds || {}) };
  // القايمة بتتخزن بشكليها: زي ما اتكتبت، وبالرقم المجرّد. اللي بييجي من
  // واتساب ممكن يكون رقم، أو LID، أو جروب بـLID — والمقارنة لازم تلاقي
  // الحالتين، وإلا القاعدة مش بتشتغل على الحالة اللي اتعملت عشانها.
  const bare = (v) => String(v || '').split('@')[0].replace(/[^0-9]/g, '');
  const list = (v) => {
    const out = new Set();
    for (const raw of (Array.isArray(v) ? v : String(v || '').split(','))) {
      const s = String(raw || '').trim();
      if (!s) continue;
      out.add(s);
      out.add(s.toLowerCase());
      const d = bare(s);
      if (d) out.add(d);
    }
    return out;
  };
  // سياق فيه أطفال: مش بنحلل الصورة خالص. مفيش موديل بيتشغّل، مفيش درجة
  // بتتحسب، ومفيش قرار بيتاخد غير إن صاحبه ياخد خبر. القاعدة دي مش تقدير
  // من الكود: الكود ميعرفش عمر حد، فالمعروف هو اللي متسجل هنا (جروب عيلة،
  // رقم متسجل) — واللي مش متسجل بيتعامل عادي.
  const minorChats = list(cfg.minorChats);
  const minorSenders = list(cfg.minorSenders);
  const worker = scorer ? null : createWorker({
    pythonBin: cfg.pythonBin,
    scriptPath: cfg.scriptPath,
    modelPath: cfg.modelPath,
    timeoutMs: cfg.timeoutMs,
    logger
  });
  const run = scorer || ((p) => worker.check(p));

  function matches(set, value) {
    if (!value) return false;
    const v = String(value).trim();
    if (!v) return false;
    if (set.has(v) || set.has(v.toLowerCase())) return true;
    const d = bare(v);
    return !!d && set.has(d);
  }

  // أي شكل من أشكال الهوية بيمشي: الرقم، الـLID، والاتنين مع بعض. اللي
  // بيتسجل في الإعدادات رقم، واللي بييجي من واتساب ساعات LID — لازم يطابقوا.
  function minorContext(ctx = {}) {
    const chats = [ctx.chatJid, ctx.chatKey, ctx.chatAlt];
    const senders = [ctx.senderJid, ctx.senderId, ctx.senderAlt];
    for (const c of chats) if (matches(minorChats, c)) return String(c);
    for (const s of senders) if (matches(minorSenders, s)) return String(s);
    return null;
  }

  async function check(filePath, ctx = {}) {
    if (cfg.enabled === false) return { level: null, action: 'none', skipped: 'مقفول' };
    const minor = minorContext(ctx);
    if (minor) return { level: null, action: 'skip-minor', skipped: 'سياق فيه أطفال', matched: minor };
    try {
      const res = await run(filePath);
      // عدّاد: صورة اتفحصت فعلاً. الفشل ليه عدّاد لوحده لأن معناه إن الصورة
      // عدّت من غير فحص.
      if (stats) { try { stats.bump('scanned'); } catch (_) {} }
      return { ...decide(res, thresholds), raw: { max: res.max, exposed: res.exposed, ms: res.ms } };
    } catch (err) {
      // فشل الفحص مش سبب لمسح صورة حد، ومش سبب يوقف الرسالة: بتبقى ماشية
      // زي ما هي وصاحبه بياخد خبر بالخطأ.
      if (stats) { try { stats.bump('failed'); } catch (_) {} }
      if (logger) logger.warn({ err: err.message }, 'image-guard check failed');
      return { level: null, action: 'none', error: err.message };
    }
  }

  return { check, decide: (r) => decide(r, thresholds), thresholds, stop: () => worker && worker.stop() };
}

module.exports = { createImageGuard, decide, DEFAULTS };
