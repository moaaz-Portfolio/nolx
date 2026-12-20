'use strict';
// الذاكرة الدائمة: اللي صاحبك يتوقع إن حد كان في الكلام يفتكره بعد أسبوع،
// وبعد ما الجهاز يقفل ويرجع.
//
// القاعدة اللي الملف ده مبني عليها: الذاكرة مش سجل محادثة تاني. السجل بيقول
// "قال إيه"، والذاكرة بتقول "اللي المفروض يتفتكر": قرار، تفضيل، حاجة فشلت
// وليه، حاجة لسه معلّقة. وكل واحدة ليها مصدر (مين قالها، وانتى)، وحالة
// (شغالة ولا اتلغت بغيرها) — عشان لما يغيّر رأيه، القديم يفضل موجود
// كتاريخ بدل ما يتمسح أو يتخانق مع الجديد في البرومبت.
const { tokens, unique, idfOf, overlap } = require('./text');

const KINDS = ['fact', 'preference', 'decision', 'rejection', 'failure', 'pending', 'event'];
// الأنواع اللي بتتحقن في البرومبت من غير ما حد يسأل: دي اللي بتعرّف مين هو.
const STANDING_KINDS = ['preference', 'decision', 'rejection'];
const MAX_SUBJECT = 80;
const MAX_BODY = 1200;

const nowIso = () => new Date().toISOString();
const daysBetween = (a, b) => Math.abs(Date.parse(b) - Date.parse(a)) / 86400000;

function clean(text, max) {
  // سطر واحد بس: أي سطر جديد جوه الذاكرة ممكن يتقري كتعليمة في البرومبت
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, max);
}

function createMemory({ db, config = {}, logger = null }) {
  const cfg = config.memory || {};
  const maxActive = Math.max(20, Number(cfg.maxActive) || 400);
  const maxAgeDays = Math.max(1, Number(cfg.maxAgeDays) || 180);
  const confidentAt = Number.isFinite(Number(cfg.confidentScore)) ? Number(cfg.confidentScore) : 0.2;

  // ---------------------------------------------------------------- الكتابة
  function remember({
    subject, body, kind = 'fact', tags = '', scope = 'owner',
    source = 'agent', sourceRef = null, channel = null, pinned = false
  }) {
    const subj = clean(subject, MAX_SUBJECT);
    const text = clean(body, MAX_BODY);
    if (!subj || !text) return null;
    const k = KINDS.includes(String(kind)) ? String(kind) : 'fact';
    const sc = clean(scope, 40) || 'owner';

    // نفس الموضوع بنفس النوع: القيمة الجديدة بتحل محل القديمة. القديمة
    // بتفضل في الجدول كـsuperseded (تاريخ: "كان بيقول إيه قبل كده")، لكنها
    // مش بتتحقن في البرومبت ولا بتظهر في الاسترجاع.
    const existing = db.get(
      `SELECT * FROM memories WHERE scope = ? AND subject = ? AND kind = ? AND status = 'active'
       ORDER BY id DESC LIMIT 1`,
      [sc, subj, k]
    );
    if (existing) {
      if (clean(existing.body, MAX_BODY) === text) {
        // نفس المعلومة تاني: بنحدّث وقتها بدل ما نكررها
        db.run('UPDATE memories SET updated_at = ? WHERE id = ?', [nowIso(), existing.id]);
        return { row: db.get('SELECT * FROM memories WHERE id = ?', [existing.id]), created: false };
      }
      const ts = nowIso();
      const r = db.run(
        `INSERT INTO memories (scope, kind, subject, body, tags, source, source_ref, channel, pinned, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,'active',?,?)`,
        [sc, k, subj, text, clean(tags, 200), source, sourceRef == null ? null : String(sourceRef), channel, pinned ? 1 : 0, ts, ts]
      );
      db.run('UPDATE memories SET status = ?, superseded_by = ?, updated_at = ? WHERE id = ?',
        ['superseded', r.lastInsertRowid, ts, existing.id]);
      return { row: db.get('SELECT * FROM memories WHERE id = ?', [r.lastInsertRowid]), created: true, superseded: existing.id };
    }

    const ts = nowIso();
    const r = db.run(
      `INSERT INTO memories (scope, kind, subject, body, tags, source, source_ref, channel, pinned, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'active',?,?)`,
      [sc, k, subj, text, clean(tags, 200), source, sourceRef == null ? null : String(sourceRef), channel, pinned ? 1 : 0, ts, ts]
    );
    return { row: db.get('SELECT * FROM memories WHERE id = ?', [r.lastInsertRowid]), created: true };
  }

  // ---------------------------------------------------------------- القراءة
  function scopesFor(scope) {
    if (!scope) return ['owner'];
    const list = ['owner'];
    const s = String(scope);
    if (s !== 'owner') list.push(s.startsWith('chat:') ? s : `chat:${s}`);
    return unique(list);
  }

  function candidates({ scope, kinds }) {
    const scopes = scopesFor(scope);
    const params = [];
    let sql = `SELECT * FROM memories WHERE status = 'active' AND scope IN (${scopes.map(() => '?').join(',')})`;
    params.push(...scopes);
    if (kinds && kinds.length) {
      sql += ` AND kind IN (${kinds.map(() => '?').join(',')})`;
      params.push(...kinds);
    }
    // سقف صريح: الاسترجاع بيشتغل على نافذة محدودة، مش على الجدول كله
    sql += ' ORDER BY pinned DESC, updated_at DESC LIMIT 600';
    return db.all(sql, params);
  }

  // الاسترجاع: بنجيب القليل اللي ليه علاقة، مش كل حاجة.
  // بيرجع { found, items, confident, scanned } — وfound=false معناها "مفيش،
  // ومتقولش إنك فاكر" مش "اتصرف".
  function recall(query, { limit = 5, scope = null, kinds = null, now = null } = {}) {
    const qTokens = tokens(query);
    const rows = candidates({ scope, kinds });
    const nowTs = now || nowIso();
    if (!qTokens.length || !rows.length) {
      return { found: false, confident: false, items: [], scanned: rows.length, queryTokens: qTokens };
    }
    const docs = rows.map((r) => tokens(`${r.subject} ${r.body} ${r.tags || ''}`));
    const { idf } = idfOf(docs);
    const scored = [];
    rows.forEach((row, i) => {
      let score = overlap(qTokens, docs[i], { idf, fallback: 0 });
      if (!score) return;
      const subjectTokens = new Set(tokens(row.subject));
      const inSubject = qTokens.some((t) => subjectTokens.has(t));
      if (inSubject) score += 0.15;
      if (STANDING_KINDS.includes(row.kind)) score += 0.05;
      if (row.kind === 'pending') score += 0.04;
      if (row.pinned) score += 0.1;
      const age = daysBetween(row.updated_at, nowTs);
      score += 0.1 * Math.exp(-(Number.isFinite(age) ? age : 0) / 14);
      score += 0.03 * Math.min(3, Number(row.uses) || 0);
      scored.push({ ...row, score: Number(score.toFixed(4)), why: inSubject ? 'subject' : 'body' });
    });
    scored.sort((a, b) => b.score - a.score);
    const items = scored.slice(0, Math.max(1, limit));
    const confident = Boolean(items.length && items[0].score >= confidentAt);
    return { found: items.length > 0, confident, items, scanned: rows.length, queryTokens: qTokens };
  }

  // اللي بيتحط في البرومبت دايمًا: مثبّت + تفضيلات + قرارات + مرفوض.
  // محدود بعدد صغير، وده اللي بيمنع الذاكرة إنها تكبر لحد ما تاكل السياق.
  function standing(limit = 8) {
    return db.all(
      `SELECT * FROM memories
       WHERE status = 'active' AND (pinned = 1 OR kind IN (${STANDING_KINDS.map(() => '?').join(',')}))
       ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
      [...STANDING_KINDS, limit]
    );
  }

  function openItems(scope = null, limit = 6) {
    const scopes = scopesFor(scope);
    return db.all(
      `SELECT * FROM memories WHERE status = 'active' AND kind = 'pending'
         AND scope IN (${scopes.map(() => '?').join(',')})
       ORDER BY updated_at DESC LIMIT ?`,
      [...scopes, limit]
    );
  }

  // آخر حاجة اشتغلنا عليها فعلاً: مهام بأهدافها، وأحداث محفوظة.
  // ليه؟ "اللي عملته امبارح" مفيهاش كلمة واحدة تطابق "سكريبت المزامنة".
  // الإنسان بيرجّع السياق من "كنا بنعمل إيه" مش من تطابق كلمات — ودي نفس
  // الحركة: آخر شغل، بترتيب وقته، قليل ومحدود.
  function recentWork(chatId = null, { limit = 4, days = 30, excludeTaskId = null } = {}) {
    const out = [];
    const cut = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000).toISOString();
    if (chatId) {
      const rows = db.all(
        `SELECT id, objective, status, updated_at FROM tasks
         WHERE chat_id = ? AND updated_at >= ? ORDER BY id DESC LIMIT ?`,
        [String(chatId), cut, limit + 1]
      );
      for (const r of rows) {
        // المهمة اللي شغالة دلوقتي هي السؤال نفسه — مش دليل على إننا فاكرين
        if (excludeTaskId != null && Number(r.id) === Number(excludeTaskId)) continue;
        const goal = clean(r.objective, 160);
        if (!goal) continue;
        out.push({ kind: 'task', subject: 'شغل', body: goal, at: r.updated_at, status: r.status });
      }
    }
    const scopes = scopesFor(chatId ? `chat:${chatId}` : null);
    const events = db.all(
      `SELECT * FROM memories WHERE kind = 'event' AND status = 'active'
         AND scope IN (${scopes.map(() => '?').join(',')}) AND updated_at >= ?
       ORDER BY updated_at DESC LIMIT ?`,
      [...scopes, cut, limit]
    );
    for (const e of events) {
      out.push({ kind: 'event', subject: e.subject, body: e.body, at: e.updated_at, id: e.id });
    }
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return out.slice(0, Math.max(1, limit));
  }

  function touch(ids) {
    const list = (ids || []).filter((x) => Number.isFinite(Number(x)));
    if (!list.length) return 0;
    const ts = nowIso();
    for (const id of list) db.run('UPDATE memories SET uses = uses + 1, last_used_at = ? WHERE id = ?', [ts, id]);
    return list.length;
  }

  function retire(id, reason = 'retired') {
    const r = db.run(`UPDATE memories SET status = 'retired', body = body, updated_at = ? WHERE id = ? AND status = 'active'`,
      [nowIso(), Number(id)]);
    if (r.changes && logger) logger.info(`memory: #${id} اتقفلت (${reason})`);
    return r.changes;
  }

  function forget(subject) {
    const subj = clean(subject, MAX_SUBJECT);
    if (!subj) return 0;
    const r = db.run(`UPDATE memories SET status = 'retired', updated_at = ? WHERE subject = ? AND status = 'active'`,
      [nowIso(), subj]);
    return r.changes;
  }

  // حالة الإحلال لأرقام اتقرت: رقم اتقري قبل كده وبقى له بديل. دي بيانات،
  // مش حكم — اللي بيحكم على الادعاء هو دفتر الأدلة.
  function supersession(ids = []) {
    const list = (ids || []).map(Number).filter(Number.isFinite);
    if (!list.length) return [];
    const rows = db.all(
      `SELECT id, status, superseded_by FROM memories WHERE id IN (${list.map(() => '?').join(',')})`,
      list
    );
    return rows
      .filter((r) => r.status !== 'active')
      .map((r) => ({ id: Number(r.id), status: r.status, superseded_by: r.superseded_by == null ? null : Number(r.superseded_by) }));
  }

  function bySubject(subject) {
    return db.all('SELECT * FROM memories WHERE subject = ? ORDER BY id DESC LIMIT 20', [clean(subject, MAX_SUBJECT)]);
  }

  // ------------------------------------------------------- الالتقاط التلقائي
  // آخر المهمة: الحاجة اللي اتعملت، والحاجة اللي فشلت. من غير موديل ومن غير
  // تكلفة، وبس لو فيه حاجة فعلية تستاهل.
  function captureTask({ chatId = null, channel = null, objective = '', reply = '', status = 'done', taskId = null, errors = [], casual = false } = {}) {
    const wrote = [];
    const goal = clean(objective, 200);
    if (!goal) return wrote;
    // كلام عادي ("تمام"، "صباح الخير") مش حدث يستاهل يتفتكر. لو خزّناه،
    // الذاكرة بتتكدس بكلام فارغ وبتزقّ القرارات بره السقف.
    if (status === 'done' && !casual) {
      const outcome = clean(reply, 300);
      if (outcome) {
        const r = remember({
          subject: `مهمة: ${goal.slice(0, 60)}`,
          body: outcome,
          kind: 'event',
          scope: chatId ? `chat:${chatId}` : 'owner',
          source: 'task',
          sourceRef: taskId,
          channel
        });
        if (r && r.created) wrote.push(r.row);
      }
    }
    // الفشل: "جرّبنا ده وفشل، والسبب كذا". ده اللي بيتنسي وبيتعاد تاني.
    for (const err of (errors || []).slice(0, 3)) {
      const tool = clean(err.tool_name || err.tool || 'أداة', 40);
      const msg = clean(err.error, 200);
      if (!tool || !msg) continue;
      const r = remember({
        subject: `فشل: ${tool}`,
        body: msg,
        kind: 'failure',
        scope: chatId ? `chat:${chatId}` : 'owner',
        source: 'task',
        sourceRef: taskId,
        channel
      });
      if (r && r.created) wrote.push(r.row);
    }
    return wrote;
  }

  // ------------------------------------------------------------- الحجم
  // الذاكرة اللي بتكبر بلا حد بتبقى أسوأ من مفيش ذاكرة: كل حاجة بتتحقن،
  // ومفيش حاجة بتفرّق. التقليم بيشيل الأقل استخدامًا والأقدم، ومبيمسحش
  // المثبّت ولا اللي اتنقل ليه حاجة.
  function prune({ max = maxActive, ageDays = maxAgeDays } = {}) {
    const ts = nowIso();
    const cut = new Date(Date.now() - ageDays * 86400000).toISOString();
    // القرارات والتفضيلات والمرفوض والمعلّق مابيتقلموش — دي بالظبط الحاجة
    // اللي لازم تعيش. اللي بيتقلم هو الأحداث والمعلومات والفشل، وهي اللي
    // بتتكدس (كل مهمة بتكتب حدث).
    const keepKinds = STANDING_KINDS.concat(['pending']);
    const keepSql = keepKinds.map(() => '?').join(',');
    const old = db.run(
      `UPDATE memories SET status = 'archived', updated_at = ?
       WHERE status = 'active' AND pinned = 0 AND kind NOT IN (${keepSql}) AND updated_at < ?`,
      [ts, ...keepKinds, cut]
    );
    const active = db.get(
      `SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND pinned = 0 AND kind NOT IN (${keepSql})`,
      keepKinds
    );
    let trimmed = 0;
    const over = Number(active.n) - max;
    if (over > 0) {
      const rows = db.all(
        `SELECT id FROM memories WHERE status = 'active' AND pinned = 0 AND kind NOT IN (${keepSql})
         ORDER BY COALESCE(last_used_at, updated_at) ASC, uses ASC LIMIT ?`, [...keepKinds, over]
      );
      for (const r of rows) {
        db.run(`UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?`, [ts, r.id]);
        trimmed++;
      }
    }
    return { archived: Number(old.changes || 0), trimmed };
  }

  function stats() {
    const rows = db.all('SELECT kind, status, COUNT(*) AS n FROM memories GROUP BY kind, status');
    const byKind = {};
    const byStatus = {};
    for (const r of rows) {
      byKind[r.kind] = (byKind[r.kind] || 0) + Number(r.n);
      byStatus[r.status] = (byStatus[r.status] || 0) + Number(r.n);
    }
    const msgs = db.get('SELECT COUNT(*) AS n FROM messages');
    return { byKind, byStatus, messages: Number(msgs.n) };
  }

  // علامة إقلاع: بتفرّق بين "التشغيل ده لقي ذاكرة" و"التشغيل ده بدأ من الأول".
  // الفرق مهم: في الحالة التانية البوت لازم يقول إنه مش فاكر، مش يتصرف كأنه فاكر.
  function markBoot(at = null) {
    const ts = at || nowIso();
    const row = db.get("SELECT v FROM sessions WHERE k = 'memory:boots'");
    const boots = Number(row ? row.v : 0) + 1;
    db.run("INSERT INTO sessions (k, v) VALUES ('memory:boots', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [String(boots)]);
    const first = db.get("SELECT v FROM sessions WHERE k = 'memory:first_boot'");
    if (!first) db.run("INSERT INTO sessions (k, v) VALUES ('memory:first_boot', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [ts]);
    const last = db.get("SELECT v FROM sessions WHERE k = 'memory:last_boot'");
    db.run("INSERT INTO sessions (k, v) VALUES ('memory:last_boot', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [ts]);
    return {
      boots,
      firstBoot: (first && first.v) || ts,
      lastBoot: (last && last.v) || null,
      // تشغيل أول مرة = قاعدة فاضية فعلاً. أي تشغيل بعده ليه ذاكرة.
      fresh: boots === 1 && Number((db.get('SELECT COUNT(*) AS n FROM memories')).n) === 0
    };
  }

  return {
    remember, recall, standing, openItems, touch, retire, forget, bySubject, recentWork, supersession,
    captureTask, prune, stats, markBoot, KINDS, STANDING_KINDS, confidentAt
  };
}

module.exports = { createMemory, KINDS, STANDING_KINDS };
