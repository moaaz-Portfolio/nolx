'use strict';
// تشيك-إن بعد كل نشر: البوت بيقول لصاحبك إيه اللي اتغير بكلامه، وحاجة واحدة
// يجربها، ويسأله اشتغلت ولا لأ. رسالة واحدة، ومش بتتراكم.
const now = () => new Date().toISOString();
const fs = require('fs');

// بنحوّل عناوين الكوميتات لكلام عادي. مفيش أرقام نسخ ولا هاشات في الرسالة.
const PHRASES = [
  [/encrypt|state cache/i, 'بيحفظ حالته مشفّرة'],
  [/wa: whatsapp|whatsapp channel|قناة واتساب/i, 'قناة واتساب جانب تليجرام'],
  [/model ladder|fall back to the next model|model:/i, 'بيجرب موديل تاني لو الأول خلصت حصته'],
  [/aria/i, 'بيشوف الصفحات وأسماؤها أوضح'],
  [/read-only diagnostic|read-only/i, 'أوامر التشخيص بقت تشتغل من غير موافقة كل مرة'],
  [/owner approval unlocks|shell:/i, 'لو وافقت على أمر، بينفذ على طول'],
  [/nudge/i, 'بيرجع يفتح الكلام لو فيه حاجة مستنية منك'],
  [/resume/i, 'بيرجع للكلام من النقطة اللي وقفتوا عندها'],
  [/ask:/i, 'لو مردتش على سؤال، بيسأل تاني بصيغة أقصر'],
  [/persist state reliably/i, 'حالته بقت تتحفظ صح بين التشغيلات']
];
const SKIP = [/^merge /i, /^revert /i, /^initial commit/i];

const TRY_HINTS = [
  [/nudge|resume|ask:/i, 'اسيبه شوية وشوف بيرجع للكلام لوحده'],
  [/whatsapp/i, 'ابعتله رسالة على واتساب وشوف بيرد'],
  [/shell|read-only|approval/i, 'اسأله عن مساحة السيرفر وشوف بيرد بالرقم الصح'],
  [/model ladder|fall back|next model/i, 'اطلب منه حاجة ولو الموديل خلص حصته هيكمّل'],
  [/aria/i, 'خليه يفتح موقع فيه فورم وشوف بيوصف الخانات صح']
];

function createDeploy({ db, config, channels, nudger, loops, logger }) {
  const commit = String((config.deploy && config.deploy.commit) || '').trim();
  const logPath = (config.deploy && config.deploy.logPath) || 'deploy-log.txt';

  function lastSha() {
    const row = db.get("SELECT v FROM sessions WHERE k = 'deploy:last_sha'", []);
    return row ? row.v : '';
  }
  function setLastSha(sha) {
    db.run("INSERT INTO sessions (k, v) VALUES ('deploy:last_sha', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [sha]);
  }

  function pending() {
    return db.get("SELECT * FROM deploy_checkins WHERE status = 'pending' ORDER BY id DESC LIMIT 1", []) || null;
  }

  // عناوين الكوميتات بين آخر هاش شافه والباقي دلوقتي
  function subjectsSince(sha) {
    let lines = [];
    try {
      lines = String(fs.readFileSync(logPath, 'utf8')).split('\n').map((l) => l.trim()).filter(Boolean);
    } catch (_) { return []; }
    const parsed = lines.map((l) => {
      const i = l.indexOf('|');
      return i === -1 ? { sha: '', subject: l } : { sha: l.slice(0, i).trim(), subject: l.slice(i + 1).trim() };
    });
    const out = [];
    for (const c of parsed) {
      if (sha && c.sha === sha) break;
      if (c.subject) out.push(c.subject);
    }
    return out;
  }

  // بنختار أوضح تغييرين، وبنجيب اللي يجربه من نفس التغييرات دي مش من أي حاجة
  // في اللوج، عشان الاقتراح يكون ليه علاقة باللي قلناه.
  function pick(subjects) {
    const picked = [];
    for (const s of subjects) {
      if (SKIP.some((re) => re.test(s))) continue;
      for (const [re, phrase] of PHRASES) {
        if (re.test(s)) { if (!picked.some((p) => p.phrase === phrase)) picked.push({ phrase, subject: s }); break; }
      }
      if (picked.length >= 2) break;
    }
    return picked;
  }

  function summarise(subjects) {
    const picked = pick(subjects);
    if (!picked.length) return 'فيه تحديث جديد في البوت';
    if (picked.length === 1) return picked[0].phrase;
    return picked[0].phrase + '، و' + picked[1].phrase;
  }

  function tryHint(subjects) {
    const picked = pick(subjects).map((p) => p.subject).join(' ');
    for (const pool of [picked, subjects.join(' ')]) {
      for (const [re, hint] of TRY_HINTS) if (re.test(pool)) return hint;
    }
    return 'ابعتله أي طلب وشوف بيرد عادي';
  }

  function compose(subjects) {
    const what = summarise(subjects);
    const hint = tryHint(subjects);
    return `بقى فيه: ${what}.\nجرّب: ${hint}.\nاشتغل ولا لأ؟`;
  }

  async function runStart() {
    if (!commit) return null;
    if (commit === lastSha()) return null;
    const subjects = subjectsSince(lastSha());
    const existing = pending();
    // فيه تشيك-إن مستني رد؟ منكدّسش: بنضم التغيير الجديد ليه ونسكت.
    if (existing) {
      const folded = [existing.summary, summarise(subjects)].filter(Boolean).join('، و');
      db.run('UPDATE deploy_checkins SET summary = ?, commit_sha = ? WHERE id = ?', [folded.slice(0, 500), commit, existing.id]);
      setLastSha(commit);
      logger.info('deploy: فيه تشيك-إن مستني رد — ضميت التغيير الجديد ومسكتش رسالة');
      return null;
    }
    if (nudger && typeof nudger.cooling === 'function' && nudger.cooling()) {
      logger.info('deploy: جوّه فترة التهدئة — مفيش رسالة');
      return null;
    }
    const text = compose(subjects);
    try {
      await channels.sendMessage((config.telegram && config.telegram.ownerId) || '', text);
    } catch (err) {
      logger.warn('deploy: الإرسال فشل — ' + err.message);
      return null;
    }
    db.run('INSERT INTO deploy_checkins (commit_sha, summary, created_at, status) VALUES (?,?,?,?)',
      [commit, summarise(subjects), now(), 'pending']);
    setLastSha(commit);
    if (nudger && typeof nudger.markSent === 'function') nudger.markSent(now());
    logger.info('deploy: بعت تشيك-إن');
    return { text, commit };
  }

  // رد صاحبك: بيقفل التشيك-إن. لو قال مش شغال، بتتحول حلقة فوراً.
  function answered(chatId, reply) {
    const row = pending();
    if (!row) return null;
    db.run("UPDATE deploy_checkins SET status = 'answered', answered_at = ? WHERE id = ?", [now(), row.id]);
    const negative = /(مش شغال|ما اشتغلش|مشتغلش|لسه|فيه مشكلة|مش مظبوط|غلط|مش تمام|failed|not working)/i.test(String(reply || ''));
    if (negative && loops) {
      loops.create({
        chatId, kind: 'unfinished', summary: `التحديث الأخير مش شغال: ${String(reply).slice(0, 160)}`,
        ask: 'تحب أصلحه؟', dueInMinutes: 30, taskId: null
      });
    }
    return { negative, checkinId: row.id };
  }

  return { runStart, answered, compose, summarise, tryHint, pending };
}

module.exports = { createDeploy };
