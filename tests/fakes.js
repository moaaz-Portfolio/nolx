'use strict';
// سيرفرات وهمية للاختبار: تليجرام، الموديل، وصفحة ويب محلية.
// مفيش أي اتصال خارجي هنا، ومفيش حسابات حقيقية.
const http = require('http');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
  });
}

async function startFakeTelegram() {
  const token = 'TEST:TOKEN';
  const state = { updates: [], sent: [], edits: [], deleted: [], callbacks: [], reactions: [], reactionFailure: null, files: {}, nextUpdateId: 1, getUpdatesCalls: 0 };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const method = url.pathname.split('/').pop();
    const body = await readBody(req);
    let json = {};
    try { json = body ? JSON.parse(body) : {}; } catch (_) {}

    const ok = (result) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result }));
    };

    if (url.pathname.startsWith('/file/')) {
      const id = url.pathname.split('/').pop();
      const buf = state.files[id];
      if (!buf) { res.writeHead(404); return res.end('no file'); }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(buf);
    }
    if (method === 'getFile') {
      const id = String(json.file_id);
      const buf = state.files[id];
      if (!buf) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, description: 'file not found' })); }
      return ok({ file_id: id, file_path: `docs/${id}`, file_size: buf.length });
    }
    if (method === 'getMe') return ok({ id: 999, is_bot: true, username: 'test_bot' });
    if (method === 'getUpdates') {
      state.getUpdatesCalls++;
      const offset = Number(json.offset || 0);
      state.updates = state.updates.filter((u) => u.update_id >= offset);
      let pending = state.updates;
      state.updates = [];
      if (!pending.length) {
        await new Promise((r) => setTimeout(r, 120));
        state.updates = state.updates.filter((u) => u.update_id >= offset);
        pending = state.updates;
        state.updates = [];
      }
      return ok(pending);
    }
    if (method === 'sendMessage') {
      state.sent.push({ chatId: json.chat_id, text: json.text, reply_markup: json.reply_markup, message_id: state.sent.length + 1 });
      return ok({ message_id: state.sent.length, chat: { id: json.chat_id }, text: json.text });
    }
    if (method === 'editMessageText') {
      state.edits.push({ chatId: json.chat_id, messageId: json.message_id, text: json.text });
      return ok({ message_id: json.message_id, text: json.text });
    }
    if (method === 'setMessageReaction') {
      // نفس عقد تليجرام: ok:false مع وصف عند الرفض (رسالة قديمة، نوع شات مش
      // مسموح، إيموجي برّه الليستة). الاختبار بيقلب reactionFailure عشان
      // يتأكد إن القرار بيعرف ينزل لكلام أو سكوت من غير كراش.
      if (state.reactionFailure) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, description: state.reactionFailure }));
      }
      const first = Array.isArray(json.reaction) ? json.reaction[0] : null;
      state.reactions.push({ chatId: json.chat_id, messageId: json.message_id, emoji: first ? first.emoji : null });
      return ok(true);
    }
    if (method === 'deleteMessage') {
      state.deleted.push({ chatId: json.chat_id, messageId: json.message_id });
      return ok(true);
    }
    if (method === 'answerCallbackQuery') {
      state.callbacks.push({ id: json.callback_query_id, text: json.text });
      return ok(true);
    }
    if (method === 'sendPhoto' || method === 'sendDocument') {
      if (state.documentFailure) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, description: state.documentFailure }));
      }
      const mid = state.sent.length + 1;
      state.sent.push({ chatId: 'photo', text: `[${method}]`, message_id: mid });
      return ok({ message_id: mid });
    }
    return ok(true);
  });

  const port = await listen(server);
  const apiBase = `http://127.0.0.1:${port}`;

  return {
    apiBase,
    token,
    state,
    pushMessage(text, { chatId = '111', fromId = '111', updateId = null, chatType = 'private', chatTitle = null, firstName = 'Owner' } = {}) {
      const id = updateId || state.nextUpdateId++;
      // نوع الشات واسم الجروب زي ما تليجرام بيبعتهما بالظبط: الحقول دي هي
      // اللي البوت بيقرا منها هو بيرد فين.
      const chat = { id: Number(chatId), type: chatType };
      if (chatTitle != null) chat.title = chatTitle;
      state.updates.push({
        update_id: id,
        message: {
          message_id: id,
          date: Math.floor(Date.now() / 1000),
          chat,
          from: { id: Number(fromId), is_bot: false, first_name: firstName, username: 'owner' },
          text
        }
      });
      return id;
    },
    pushDocument(text, { fileName = 'notes.txt', content = 'ملاحظات', chatId = '111', fromId = '111' } = {}) {
      const id = state.nextUpdateId++;
      const fileId = `doc${id}`;
      const bytes = Buffer.from(content, 'utf8');
      state.files[fileId] = bytes;
      state.updates.push({
        update_id: id,
        message: {
          message_id: id,
          date: Math.floor(Date.now() / 1000),
          chat: { id: Number(chatId), type: 'private' },
          from: { id: Number(fromId), is_bot: false, first_name: 'Owner', username: 'owner' },
          caption: text,
          document: { file_id: fileId, file_name: fileName, file_size: bytes.length, mime_type: 'text/plain' }
        }
      });
      return { updateId: id, fileId };
    },
    pushPhoto(text, { chatId = '111', fromId = '111' } = {}) {
      const id = state.nextUpdateId++;
      const fileId = `photo${id}`;
      // أصغر PNG صالح (1×1)
      state.files[fileId] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+A2gsAAAAAElFTkSuQmCC', 'base64');
      state.updates.push({
        update_id: id,
        message: {
          message_id: id,
          date: Math.floor(Date.now() / 1000),
          chat: { id: Number(chatId), type: 'private' },
          from: { id: Number(fromId), is_bot: false, first_name: 'Owner', username: 'owner' },
          caption: text,
          photo: [{ file_id: fileId, width: 1, height: 1, file_size: state.files[fileId].length }]
        }
      });
      return { updateId: id, fileId };
    },
    pushCallback(data, { chatId = '111', fromId = '111', messageText = 'طلب موافقة' } = {}) {
      const id = state.nextUpdateId++;
      state.updates.push({
        update_id: id,
        callback_query: {
          id: `cb${id}`,
          from: { id: Number(fromId), first_name: 'Owner' },
          data,
          message: { message_id: 1, chat: { id: Number(chatId) }, text: messageText }
        }
      });
      return id;
    },
    waitForSend(predicate, timeoutMs = 8000) {
      return waitUntil(() => state.sent.find(predicate), timeoutMs);
    },
    close: () => new Promise((r) => server.close(r))
  };
}

function waitUntil(fn, timeoutMs = 8000, interval = 50) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let v;
      try { v = fn(); } catch (_) { v = null; }
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error(`timeout بعد ${timeoutMs}ms`));
      setTimeout(tick, interval);
    };
    tick();
  });
}

// سيرفر موديل متوافق مع OpenAI. السكربت مصفوفة: كل عنصر رد، أو دالة بترجع رد.
async function startFakeModel(script = []) {
  const state = { requests: [], served: 0, script: [...script] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await readBody(req);
    if (url.pathname.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
    }
    let json = {};
    try { json = body ? JSON.parse(body) : {}; } catch (_) {}
    // نداء المدقق (verify.js) بيتعرف عليه من علامته في رسالة النظام، مش من
    // كلام صاحبك. بيتسجل لوحده (verifyRequests) عشان الاختبارات اللي بتعد
    // طلبات المحادثة متعدّهوش، وبيرد فورًا من غير ما يستهلك سكربت الاختبار.
    const sys = (json.messages || []).find((m) => m && m.role === 'system');
    if (sys && String(sys.content || '').startsWith('SEARCH_RELEVANCE_V1')) {
      state.relevanceRequests = state.relevanceRequests || [];
      state.relevanceRequests.push({ messages: json.messages, body: json });
      // الافتراضي: كل النتايج ليها علاقة (الاختبار بيغيرها لو عايز حالة تانية)
      const body = state.relevanceReply || { relevant: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'chatcmpl-rel', object: 'chat.completion', model: json.model || 'fake-model',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(body) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      }));
    }

    // قرار الرد طلب تاني خالص: بياخد رد افتراضي (text) ومبيستهلكش سكربت
    // المهمة، عشان سكربتات الاختبارات القديمة تفضل زي ما هي.
    const firstMsg = String(((json.messages || [])[0] || {}).content || '');
    // نداء القرار (شكل الرد) ونداء السحب (موافقة مستنية) مش من سكربت المهمة.
    const isWithdrawCall = firstMsg.includes('فيه طلب موافقة مستني');
    if (firstMsg.includes('بتقرر شكل الرد') || isWithdrawCall) {
      state.decisions = state.decisions || [];
      state.decisions.push(json.messages);
      // الرد الافتراضي ده مش قرار: مفيش موديل قرر حاجة. بيعدّ نفسه عشان أي
      // هارنس بيطبع نتيجة يعرف يقول كام قرار منها وهمي، بدل ما يطبع رقم
      // شكله قياس وهو مبني على سطر ثابت.
      let decided;
      if (state.decisionReply) decided = await state.decisionReply(json.messages);
      else {
        state.fakeDecisions = (state.fakeDecisions || 0) + 1;
        decided = { role: 'assistant', content: isWithdrawCall ? '{"withdraw":false}' : '{"mode":"text","why":"fake"}' };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      state.decisionRequests = (state.decisionRequests || 0) + 1;
      return res.end(JSON.stringify({
        id: 'chatcmpl-fake-decision',
        object: 'chat.completion',
        model: json.model || 'fake-model',
        choices: [{ index: 0, message: decided, finish_reason: 'stop' }],
        usage: { prompt_tokens: 140, completion_tokens: 8, total_tokens: 148 }
      }));
    }

    state.requests.push({ messages: json.messages, tools: json.tools, body: json });


    const item = state.script[Math.min(state.served, state.script.length - 1)];
    state.served++;
    let reply;
    if (typeof item === 'function') reply = await item({ messages: json.messages, tools: json.tools, index: state.served - 1, state });
    else reply = item;

    if (reply && reply.__hang) {
      // مش بيرد: بيحاكي موديل معلق (للاختبار القطع)
      return;
    }
    if (reply && reply.__status) {
      res.writeHead(reply.__status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: reply.__error || 'fake error' } }));
    }

    const message = reply || { role: 'assistant', content: 'تمام.' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-fake',
      object: 'chat.completion',
      model: json.model || 'fake-model',
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_cache_hit_tokens: 10, prompt_cache_miss_tokens: 90 }
    }));
  });
  // إبقاء الاتصال مفتوح: الخادم الوهمي كان بيقفل السوكيت بعد ٥ ثواني (افتراضي
  // Node)، وundici عند العميل بيعيد استخدام سوكيت مقفول فيطلع "fetch failed"
  // ويعيد المحاولة — ومع ٥ عمال في نفس الوقت الخطوة كانت بتاخد ٥٠ ثانية.
  server.keepAliveTimeout = 120000;
  server.headersTimeout = 125000;
  const port = await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    close: () => new Promise((r) => server.close(r))
  };
}

function toolCall(id, name, args) {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
  };
}

// صفحة اختبار محلية: زرار، خانة إدخال، ونتيجة
async function startTestSite() {
  // صفحة اختبار فيها كل حاجة الأدوات الجديدة محتاجاها: نص بيوصل متأخر، قايمة،
  // خانة ملفات، صفوف متكررة، تاب جديد، ومحتوى طويل للسكرول.
  const html = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>صفحة اختبار</title></head>
<body>
  <h1>صفحة اختبار محلية</h1>
  <p id="intro">هذه صفحة للاختبار فقط.</p>
  <label for="name">الاسم</label>
  <input id="name" name="name" type="text" aria-label="الاسم" />
  <button id="go" type="button" onclick="document.getElementById('result').textContent='اتضغط يا '+ (document.getElementById('name').value || 'مجهول')">اضغط</button>
  <div id="result">لسه</div>

  <select id="city">
    <option value="c">القاهرة</option>
    <option value="a">الإسكندرية</option>
    <option value="g">الجيزة</option>
  </select>
  <input type="file" id="file" aria-label="ارفع ملف" />

  <div class="row"><span class="t">شقة ١</span><span class="p">3.2</span><a class="l" href="/one">لينك ١</a></div>
  <div class="row"><span class="t">شقة ٢</span><span class="p">3.5</span><a class="l" href="/two">لينك ٢</a></div>
  <div class="row"><span class="t">شقة ٣</span><span class="p">4.0</span><a class="l" href="/three">لينك ٣</a></div>

  <a id="newtab" href="/other" target="_blank">افتح تاب جديد</a>
  <div style="height:2600px"></div>
  <div id="bottom">آخر الصفحة</div>
  <script>
    setTimeout(function () {
      var d = document.createElement('div');
      d.id = 'late';
      d.textContent = 'وصل بعد شوية';
      document.body.appendChild(d);
    }, 900);
  </script>
</body></html>`;
  const other = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>الصفحة التانية</title></head>
<body><h1>الصفحة التانية</h1><p>اتفتحت في تاب جديد.</p></body></html>`;
  const server = http.createServer((req, res) => {
    const isOther = String(req.url || '/').startsWith('/other');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(isOther ? other : html);
  });
  const port = await listen(server);
  // السيرفر ده فتحته العملية دي بنفسها، فالمنفذ ده هو الاستثناء الوحيد
  // المسموح على loopback — مش 127.0.0.1 كله، ومش أي نطاق خاص.
  try { require('../src/security/hosts').allowLoopbackPort(port); } catch (_) {}
  return { url: `http://127.0.0.1:${port}/`, otherUrl: `http://127.0.0.1:${port}/other`, close: () => new Promise((r) => server.close(r)) };
}


// صفحة بتتجاهل القيمة اللي بتتحط في الخانة على طول، وبتمشي ورا أحداث
// الكيبورد الحقيقية بس — زي مكوّنات المواقع اللي بتتعامل مع input من المستخدم.
async function startStrictFormSite() {
  const html = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>صفحة كتابة صارمة</title></head>
<body>
  <h1>تسجيل دخول</h1>
  <label for="phone">رقم الموبايل</label>
  <input id="phone" name="phone" type="tel" placeholder="رقم الموبايل" />
  <label for="locked">خانة مقفولة</label>
  <input id="locked" name="locked" type="text" placeholder="خانة مقفولة" />
  <label>كود التحقق</label>
  <div id="otp">
    <input id="otp1" maxlength="1" inputmode="numeric" aria-label="كود 1" />
    <input id="otp2" maxlength="1" inputmode="numeric" aria-label="كود 2" />
    <input id="otp3" maxlength="1" inputmode="numeric" aria-label="كود 3" />
    <input id="otp4" maxlength="1" inputmode="numeric" aria-label="كود 4" />
    <input id="otp5" maxlength="1" inputmode="numeric" aria-label="كود 5" />
    <input id="otp6" maxlength="1" inputmode="numeric" aria-label="كود 6" />
  </div>
  <div id="state">phone=</div>
  <script>
    var state = { phone: '', code: '' };
    function show() {
      document.getElementById('state').textContent = 'phone=' + state.phone + ' code=' + state.code;
    }
    var phone = document.getElementById('phone');
    phone.addEventListener('input', function (e) {
      if (!e.isTrusted) { phone.value = state.phone; return; }
      state.phone = phone.value;
      show();
    });
    var locked = document.getElementById('locked');
    locked.addEventListener('input', function () { locked.value = ''; });
    var boxes = [1,2,3,4,5,6].map(function (i) { return document.getElementById('otp' + i); });
    boxes.forEach(function (b) {
      b.addEventListener('input', function (e) {
        if (!e.isTrusted) { b.value = ''; return; }
        state.code = boxes.map(function (x) { return x.value; }).join('');
        show();
      });
    });
  </script>
</body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  const port = await listen(server);
  try { require('../src/security/hosts').allowLoopbackPort(port); } catch (_) {}
  return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { startFakeTelegram, startFakeModel, startTestSite, startStrictFormSite, toolCall, waitUntil };

// سوكت واتساب وهمي. بيقلد الجزء اللي القناة بتستخدمه بس: الأحداث، الإرسال،
// الحضور، وقراءة الرسايل. مفيش أي اتصال حقيقي بواتساب هنا.
function createFakeWhatsAppSocket({ lidFor = {}, groups = {}, me = '994400000000' } = {}) {
  const listeners = new Map();
  const sent = [];
  const presence = [];
  const state = { closed: false, connects: 0, read: [], groupOps: [], blockOps: [], inviteRevokes: 0 };
  // نسخة من الجروبات عشان الاختبار يعدّل الأعضاء براحته من غير ما يلمس الأصل.
  const groupState = JSON.parse(JSON.stringify(groups || {}));

  const emit = (name, payload) => {
    for (const fn of listeners.get(name) || []) fn(payload);
  };

  const sock = {
    // هوية الحساب اللي البوت شغال عليه. ده رقم مختلف عن رقم صاحب البوت.
    user: { id: `${me}:1@s.whatsapp.net`, name: 'NOLX' },
    ev: {
      on(name, fn) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(fn);
      }
    },
    async connect() {
      state.connects += 1;
      emit('connection.update', { connection: 'open' });
    },
    async sendMessage(jid, content) {
      const key = { id: `WA-${sent.length + 1}`, remoteJid: jid, fromMe: true };
      sent.push({ jid, content, key });
      return { key };
    },
    async requestPairingCode(number) {
      state.pairNumber = number;
      state.codeRequests = (state.codeRequests || 0) + 1;
      return 'ABCD-EFGH';
    },
    async sendPresenceUpdate(p, jid) {
      presence.push({ p, jid });
      return true;
    },
    async readMessages(keys) {
      state.read = state.read.concat(keys || []);
    },
    signalRepository: {
      lidMapping: {
        async getLIDForPN(pn) { return lidFor[pn] || null; },
        async getPNForLID(lid) { return lidFor[lid] || null; }
      }
    },
    // ------- عمليات الجروب (نفس أسماء Baileys 7.2.4) -------
    async groupMetadata(jid) {
      const g = groupState[jid];
      if (!g) {
        const err = new Error('item-not-found');
        err.code = 'item-not-found';
        throw err;
      }
      return { id: jid, subject: g.subject || '', participants: (g.participants || []).map((p) => ({ ...p })) };
    },
    async groupParticipantsUpdate(jid, ids, action) {
      state.groupOps.push({ jid, ids: [...ids], action });
      const status = String(state.participantStatus || '200');
      return ids.map((id) => ({ status, jid: id }));
    },
    async groupSettingUpdate(jid, setting) {
      state.groupOps.push({ jid, setting });
    },
    async groupRevokeInvite(jid) {
      state.groupOps.push({ jid, action: 'revoke_invite' });
      state.inviteRevokes += 1;
      return 'NEW-INVITE-CODE';
    },
    async groupInviteCode(jid) {
      state.groupOps.push({ jid, action: 'invite_code' });
      return 'INVITE-CODE';
    },
    async groupUpdateSubject(jid, subject) {
      state.groupOps.push({ jid, action: 'subject', subject });
      if (groupState[jid]) groupState[jid].subject = subject;
    },
    async groupUpdateDescription(jid, description) {
      state.groupOps.push({ jid, action: 'description', description });
    },
    async updateProfilePicture(jid, content) {
      state.groupOps.push({ jid, action: 'photo', kind: typeof content });
    },
    async groupRequestParticipantsList(jid) {
      state.groupOps.push({ jid, action: 'join_list' });
      return [{ jid: '201000000007@s.whatsapp.net' }];
    },
    async groupRequestParticipantsUpdate(jid, ids, action) {
      state.groupOps.push({ jid, action: `join_${action}`, ids: [...ids] });
      return ids.map((id) => ({ status: '200', jid: id }));
    },
    async groupFetchAllParticipating() {
      const out = {};
      for (const [jid, g] of Object.entries(groupState)) {
        out[jid] = { id: jid, subject: g.subject || '', participants: (g.participants || []).map((p) => ({ ...p })) };
      }
      return out;
    },
    async updateBlockStatus(jid, action) {
      state.blockOps.push({ jid, action });
    },
    end() { state.closed = true; }
  };

  return { sock, sent, presence, state, emit };
}

// رسالة داخلة بالشكل اللي Baileys بيبعته في messages.upsert
function waInbound({ from, alt = null, text = '', id = null, fromMe = false, pushName = 'owner', participant = null, quotedId = null, quotedParticipant = null, mentions = null, image = false, sticker = false, viewOnce = false }) {
  const key = {
    remoteJid: from,
    remoteJidAlt: alt || undefined,
    participant: participant || undefined,
    fromMe,
    id: id || `MSG-${Math.random().toString(36).slice(2)}`
  };
  let message;
  if (sticker) {
    // ستيكر: webp، وممكن يكون متحرك (isAnimated).
    message = { stickerMessage: { mimetype: 'image/webp', isAnimated: true } };
  } else if (image) {
    // صورة زي ما واتساب بيبعتها: imageMessage، والكابشن جواها لو فيه.
    message = { imageMessage: { mimetype: 'image/jpeg', caption: text || undefined } };
    // "تشاهد مرة واحدة": الرسالة ملفوفة، والمحتوى جواها زي أي صورة.
    if (viewOnce) message = { viewOnceMessageV2: { message } };
  } else if (quotedId || (Array.isArray(mentions) && mentions.length)) {
    message = { extendedTextMessage: { text, contextInfo: {} } };
    const ci = message.extendedTextMessage.contextInfo;
    if (quotedId) {
      ci.stanzaId = quotedId;
      if (quotedParticipant) ci.participant = quotedParticipant;
    }
    if (Array.isArray(mentions) && mentions.length) ci.mentionedJid = mentions;
  } else {
    message = { conversation: text };
  }
  return { key, message, pushName };
}

module.exports.createFakeWhatsAppSocket = createFakeWhatsAppSocket;
module.exports.waInbound = waInbound;

// سيرفر محلي بيرجّع ملف PDF زي أي موقع حقيقي (Content-Type: application/pdf)
async function startFakePdfSite({ pdf }) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length });
    res.end(pdf);
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/doc.pdf`, close: () => new Promise((r) => server.close(r)) };
}
module.exports.startFakePdfSite = startFakePdfSite;
