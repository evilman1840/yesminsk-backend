// Run only against an isolated, local mongod: CONTACT_TEST_PORT=... node --test tests/contact.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const port = Number(process.env.CONTACT_TEST_PORT);
test(
  'contact: signed identities, scope, deduplication, read cursors, appeals and cleanup',
  { skip: !port },
  async (t) => {
    assert(Number.isInteger(port) && port > 1024 && port < 65536);
    const token = crypto.randomUUID();
    Object.assign(process.env, {
      TELEGRAM_BOT_TOKEN: token,
      ADMIN_TELEGRAM_IDS: '101',
      SUPPORT_OWNER_ID: '101',
      SUPPORT_CHAT: '1',
      NODE_ENV: 'test'
    });
    const { setupDirectChatRoutes } = require('../dist/directChat');
    const { DirectMessage } = require('../dist/models/DirectMessage');
    const { setupSupport } = require('../dist/support');
    const { Case, forgetSupport } = require('../dist/supportStore');
    const { User } = require('../dist/models/User');
    const { setupModerationRoutes, Report } = require('../dist/moderation');
    const { LEGAL_VERSION } = require('../dist/legalVersion');
    const db = 'contact_test_' + crypto.randomBytes(8).toString('hex');
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + db, { serverSelectionTimeoutMS: 2500 });
    await Promise.all([Case.init(), Report.init()]);
    const users = [101, 102, 103, 104, 105].map((telegramId) => ({
      _id: new mongoose.Types.ObjectId(),
      telegramId,
      firstName: 'Test' + telegramId,
      legalVersion: LEGAL_VERSION,
      hasAgreedToRules: true,
      isBanned: telegramId === 105,
      canMessage: true
    }));
    await User.collection.insertMany(users);
    const app = express();
    app.use(express.json());
    setupSupport(app);
    setupModerationRoutes(app);
    setupDirectChatRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/api/';
    const send = global.fetch;
    const notices = [];
    const telegramPhoto = 'https://t.me/i/userpic/320/test.svg';
    const png = await require('sharp')({ create: { width: 64, height: 64, channels: 3, background: 'orange' } }).png().toBuffer();
    global.fetch = async (u, o) => {
      if (String(u).startsWith(url)) return send(u, o);
      if (String(u) === telegramPhoto) return new Response(png, { headers: { 'content-type': 'image/png' } });
      notices.push(JSON.parse(o.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };
    t.after(async () => {
      server.close();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
      global.fetch = send;
    });
    function signature(id) {
      const params = new URLSearchParams({
        auth_date: String(Math.floor(Date.now() / 1000)),
        user: JSON.stringify({ id })
      });
      const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
      params.set(
        'hash',
        crypto
          .createHmac('sha256', key)
          .update([...params].map(([k, v]) => k + '=' + v).join('\n'))
          .digest('hex')
      );
      return params.toString();
    }
    async function req(id, body, code = 200, path = 'contact') {
      const r = await fetch(url + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-init-data': id ? signature(id) : 'invalid' },
        body: JSON.stringify(body)
      });
      const data = await r.json();
      assert.equal(r.status, code, JSON.stringify({ body, data, code: r.status }));
      return data;
    }
    const message = (extra = {}) => ({ action: 'send', text: 'private body', key: crypto.randomUUID(), ...extra });
    await req(0, { action: 'summary' }, 401);
    await req(102, message({ senderRole: 'owner' }), 400);
    await req(102, message({ desk: true }), 403);
    delete process.env.SUPPORT_CHAT;
    const summary = { action: 'summary' };
    const normal = await req(102, summary);
    assert.equal(normal.preview, false);
    assert.equal(normal.root, false);
    assert.equal((await req(101, summary)).root, true);
    process.env.SUPPORT_CHAT = '0';
    await req(102, summary, 404);
    delete process.env.SUPPORT_CHAT;
    delete process.env.SUPPORT_OWNER_ID;
    process.env.ADMIN_TELEGRAM_IDS = '101,104';
    await req(101, summary, 404);
    process.env.ADMIN_TELEGRAM_IDS = '101';
    const pilot = await Case.create({
      account: users[0]._id,
      topic: 'idea',
      state: 'pending',
      firstKey: 'preview',
      preview: true
    });
    await req(101, { action: 'open', id: pilot.id }, 404);
    await req(101, { action: 'open', desk: true, id: pilot.id }, 404);
    assert.equal((await req(101, { action: 'list', desk: true })).items.length, 0);
    await req(101, message({ desk: true, topic: 'question' }), 403);
    await User.updateOne({ telegramId: 102 }, { $set: { legalVersion: 'old' } });
    await req(102, summary, 403);
    await User.updateOne({ telegramId: 102 }, { $set: { legalVersion: LEGAL_VERSION } });
    const payload = message({ topic: 'idea' });
    const { id } = await req(102, payload);
    assert.equal((await req(102, payload)).id, id);
    const open = { action: 'open', id };
    await req(103, open, 404);
    await req(103, { action: 'read', id, size: 1 }, 404);
    await req(103, message({ id }), 404);
    await req(103, { ...open, desk: true }, 403);
    assert.equal((await req(102, open)).entries.length, 1);
    const account = String(users[3]._id);
    const grant = { action: 'grant', account, topics: ['idea'], reply: false };
    await req(102, grant, 403);
    await req(101, { ...grant, topics: ['complaint'] }, 400);
    await req(101, grant);
    await req(104, { ...open, desk: true });
    const member = { action: 'member', id };
    assert.equal((await req(101, member)).telegramId, 102);
    await req(101, { ...member, id: pilot.id }, 404);
    await req(101, { ...member, telegramId: 105 }, 400);
    for (const actor of [102, 103, 104, 105]) {
      await req(actor, member, 403);
      await req(actor, { action: 'reports', id }, 403);
      await req(actor, { action: 'evidence', id, report: id }, 403);
    }
    await req(104, message({ desk: true, id }), 403);
    await req(101, { ...grant, reply: true });
    await req(104, message({ desk: true, id }));
    assert.equal((await req(102, open)).entries[1].by, 'helper');
    await req(101, { ...grant, topics: [] });
    await req(104, { ...open, desk: true }, 403);
    await req(101, { action: 'read', desk: true, id, size: 2 });
    assert.equal((await req(102, open)).read, 2);
    await req(101, message({ desk: true, id }));
    const thread = await req(102, open);
    assert.equal(thread.entries[2].name, 'Миша Спасатель');
    assert(!JSON.stringify(thread).includes(String(users[0]._id)));
    await req(102, { action: 'read', id, size: 4 }, 400);
    await req(102, { action: 'read', id, size: 3 });
    await req(102, { action: 'read', id, size: 1 });
    assert.equal((await req(101, { ...open, desk: true })).read, 3);
    const status = { action: 'status', id, state: 'closed', size: 3 };
    await req(101, status);
    assert((await Case.findById(id)).expires);
    await req(102, message({ id }));
    await req(101, status, 409);
    assert(!(await Case.findById(id)).expires);
    const report = { targetType: 'user', targetId: '103', reason: 'boundary', comment: 'private body' };
    const first = await req(102, report, 200, 'reports');
    assert(first.caseId);
    assert.equal((await req(102, report, 200, 'reports')).caseId, first.caseId);
    await req(103, { action: 'open', id: first.caseId }, 404);
    const ctx = { action: 'context', id: first.caseId };
    await req(103, ctx, 403);
    await req(102, ctx, 403);
    await User.updateOne({ telegramId: 103 }, { $set: { bio: 'Target bio', cityName: 'Минск', avatarUrl: '', photos: [] } });
    const threadRequest = { action: 'open', id: first.caseId };
    assert.deepEqual((await req(101, { ...threadRequest, desk: true })).complaint,
      { event: false, name: 'Test103', comment: report.comment });
    assert.equal((await req(102, threadRequest)).complaint, undefined);
    const details = await req(101, ctx);
    assert.equal(details.reporter.name, 'Test102');
    assert.equal(details.target.name, 'Test103');
    assert.equal(details.targetType, 'user');
    assert.equal(details.comment, report.comment);
    assert.equal(details.reason, require('../dist/moderation').REASONS.boundary);
    assert.equal(details.bio, 'Target bio');
    assert.equal(details.profile.city, 'Минск');
    assert.equal(details.profile.photoCount, 0);
    assert.equal(details.profile.portrait, '');
    const photo = { action: 'profilePhoto', id: first.caseId, side: 'target', index: 0 };
    for (const actor of [102,103,104]) await req(actor, photo, 403);
    await req(101, { ...photo, telegramId: 102 }, 400);
    await req(101, { ...photo, index: 6 }, 400);
    await req(101, { ...photo, id }, 403);
    assert.deepEqual(await req(101, photo), { count: 0 });
    assert(png.length > 100);
    await mongoose.model('SmallPhoto').collection.insertOne({fileId: 'private_file', data: png});
    const changePhotos = fields => User.updateOne({ telegramId: 103 }, { $set: fields });
    await changePhotos({ avatarUrl: telegramPhoto, photos: ['private_file'] });
    const main = await req(101, photo);
    assert.equal(main.count, 2);
    assert.equal(main.source, 'telegram');
    assert.match(main.image, /^data:image\/webp;base64,/);
    assert(!JSON.stringify(main).includes(telegramPhoto));
    const other = await req(101, { ...photo, index: 1 });
    assert.equal(other.source, 'extra');
    assert.match(other.image, /^data:image\/webp;base64,/);
    assert(!JSON.stringify(other).includes('private_file'));
    await req(101, { ...photo, index: 2 }, 404);
    await changePhotos({ photosHidden: true });
    await req(101, photo, 404);
    await changePhotos({ photosHidden: false, avatarUrl: '' });
    assert.equal((await req(101, photo)).source, 'extra');
    await changePhotos({ photos: [], avatarUrl: 'avatar:test' });
    assert.deepEqual(await req(101, photo), { source: 'main', count: 1 });
    await mongoose.model('Avatar').collection.insertOne({
      telegramId: 103, v: 'test', data: 'data:image/png;base64,' + png.toString('base64')
    });
    const upload = await req(101, photo);
    assert.equal(upload.source, 'main');
    assert.match(upload.image, /^data:image\/webp;base64,/);
    await changePhotos({ avatarUrl: '' });
    const separate = await req(101, message({ desk: true, to: String(users[2]._id), text: 'Привет' }));
    assert(!JSON.stringify(await req(103, { action: 'open', id: separate.id })).includes('private body'));
    await changePhotos({ avatarUrl: telegramPhoto });
    assert.equal((await req(101, { ...photo, side: 'member', id: separate.id })).source, 'telegram');
    await changePhotos({ avatarUrl: '' });
    await req(101, { ...grant, topics: ['question'], reply: true });
    await req(104, { action: 'open', desk: true, id: separate.id }, 404);
    await req(104, { action: 'open', desk: true, id: first.caseId }, 404);
    await req(104, message({ desk: true, id: separate.id }), 404);
    await req(105, message(), 403);
    const a = await req(105, message({ topic: 'appeal' }));
    await mongoose.model('Avatar').collection.insertOne({ telegramId: 105, img200: Buffer.from('thumb') });
    const appellant = await req(101, { ...member, id: a.id });
    assert.equal(appellant.telegramId, 105);
    assert.equal(appellant.banned, true);
    assert.equal(appellant.count, 0);
    assert.match(appellant.portrait, /^data:image\/webp/);
    assert.equal(await require('../dist/avatars').supportPortrait(users[4]._id), '');
    await User.updateOne({ telegramId: 105 }, { $set: { photosHidden: true } });
    assert.equal((await req(101, { ...member, id: a.id })).portrait, '');
    await req(105, { ...member, id: a.id }, 403);
    await req(105, message({ id: a.id }), 429);
    await req(105, message({ topic: 'appeal' }), 409);
    await req(101, message({ id: a.id, desk: true }));
    await req(105, message({ id: a.id }));
    const news = message({ desk: true, topic: 'news', to: String(users[1]._id) });
    await req(101, news, 409);
    await req(102, { action: 'prefs', news: true, notify: true, pushNews: false });
    await req(101, news);
    assert(notices.some((n) => n.text.includes('Миша Спасатель')));
    assert(!JSON.stringify(notices).includes('private body'));
    assert(
      notices.some(
        (n) =>
          n.chat_id === 103 && n.reply_markup.inline_keyboard[0][0].url.endsWith('startapp=contact_' + separate.id)
      )
    );
    assert(
      notices.some(
        (n) =>
          n.chat_id === 101 && n.reply_markup.inline_keyboard[0][0].url.endsWith('startapp=desk_' + first.caseId)
      )
    );
    const selected = await DirectMessage.create({
      pairKey: '103:104',
      senderId: 103,
      recipientId: 104,
      clientId: crypto.randomUUID(),
      text: 'Selected',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60000)
    });
    await DirectMessage.create({
      pairKey: '103:104',
      senderId: 103,
      recipientId: 104,
      clientId: crypto.randomUUID(),
      text: 'Unrelated',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60000)
    });
    const signal = { messageId: String(selected._id), reason: 'rude', comment: 'Комментарий к сообщению' };
    await req(102, signal, 404, 'chats/103/report');
    const chatReport = await req(104, signal, 200, 'chats/103/report');
    const context = await req(101, { action: 'context', id: chatReport.caseId });
    assert.deepEqual(
      context.lines.map((l) => l.text),
      ['Selected']
    );
    assert.equal(context.comment, signal.comment);
    const history = { action: 'reports', id: separate.id };
    const reports = await req(101, history);
    assert.equal((await req(101, { ...member, id: separate.id })).count, 2);
    assert.deepEqual(reports.items.map(r => r.authorId), [104, 102]);
    assert.equal(reports.items[0].comment, signal.comment);
    assert.equal(reports.items[1].comment, 'private body');
    assert.equal((await req(101, { ...history, id: first.caseId })).items.length, 0);
    assert.equal((await req(101, { ...history, before: reports.items[0].id })).items.length, 1);
    const evidence = { action: 'evidence', id: separate.id, report: reports.items[0].id };
    await req(101, { ...evidence, id: a.id }, 404);
    await req(103, history, 403);
    await req(104, evidence, 403);
    assert.deepEqual((await req(101, evidence)).lines.map(m => m.text), ['Selected']);
    await DirectMessage.updateOne({ _id: selected._id }, { expiresAt: new Date(0) });
    assert.deepEqual((await req(101, evidence)).lines, []);
    await req(104, { action: 'moderate', id: chatReport.caseId, decision: 'ban' }, 403);
    await req(101, { action: 'moderate', id: chatReport.caseId, decision: 'dismiss' });
    assert.equal((await req(101, { action: 'context', id: chatReport.caseId })).status, 'dismissed');
    await req(101, { action: 'moderate', id: a.id, decision: 'unban' });
    assert.equal((await User.findOne({ telegramId: 105 })).isBanned, false);
    assert.equal((await req(101, { ...member, id: a.id })).banned, false);
    assert.equal((await req(101, { ...history, id: a.id })).actions[0].ban, false);
    assert.equal((await req(101, history)).items[0].status, 'dismissed');
    const { handleModerationCallback, handleModerationCommand, reportStopWords, unbanUser } = require('../dist/moderation');
    const card = () => req(101, { ...member, id: a.id });
    assert.deepEqual(appellant.bans, []);
    assert.deepEqual((await card()).bans.map(r => r.ban), [false]);
    const press = (actor, data) => handleModerationCallback({ from: { id: actor }, id: 'test', data });
    await press(104, 'ban:105:user:spam');
    assert.equal((await card()).bans.length, 1);
    await Promise.all([press(101, 'ban:105:user:spam'), press(101, 'ban:105:user:spam')]);
    const blocked = await card();
    assert.equal(blocked.banned, true);
    assert.deepEqual(blocked.bans.map(r => r.ban), [true, false]);
    assert.match(blocked.bans[0].reason, /Спам/);
    assert(Number.isFinite(Date.parse(blocked.bans[0].at)));
    assert.equal((await User.findOne({ telegramId: 105 }).lean()).banHistory, undefined);
    assert(!JSON.stringify(await req(105, { action:'open', id:a.id })).includes('Спам'));
    const unban = {action:'moderate', id:a.id, decision:'unban', reason:'$firstName'};
    await req(101, {...unban, reason:'x'.repeat(241)},400);
    await req(101, unban);
    assert.equal((await card()).bans[0].reason, '$firstName');
    const { BanEvidence } = require('../dist/models/BanEvidence');
    const { checkStopWords } = require('../dist/stopWords');
    const text = 'Сообщение о митингах ' + 'я'.repeat(1250);
    await reportStopWords(checkStopWords(text), 'directChat', 105, [text]);
    assert.deepEqual((await card()).bans[0].evidence, {words:['митингах'], text});
    assert(!JSON.stringify(await req(105, {action:'open', id:a.id})).includes('митингах'));
    assert.equal((await User.findOne({telegramId:105}).lean()).banHistory, undefined);
    assert.equal((await card()).bans[0].source, 'Автоматический фильтр');
    await press(101, 'swok:105');
    await press(101, 'ban:105');
    await handleModerationCommand({from:{id:101},chat:{id:101},text:'/unban 105'});
    await unbanUser(105);
    const timeline=(await card()).bans;
    assert.deepEqual(timeline.map(r=>r.ban),[false,true,false,true,false,true,false]);
    assert.equal(timeline.filter(r=>r.evidence).length,1);
    assert.equal(timeline[3].evidence.text,text);
    await BanEvidence.updateMany({},{$set:{expiresAt:new Date(0)}});
    assert.equal((await card()).bans[3].evidence,undefined);
    assert.equal(timeline[0].source,'Бот');
    assert.match(timeline[1].reason,/не указана/);
    assert(timeline.every((r,i)=>!i||r.at<=timeline[i-1].at));
    await Report.updateOne({fromTelegramId:104,targetId:'103'},{$set:{status:'open'}});
    await req(101,{action:'moderate',id:chatReport.caseId,decision:'ban',reason:'Повторная грубость'});
    assert.equal((await req(101,{...member,id:separate.id})).bans[0].reason,'Повторная грубость');
    assert.equal((await req(101,{...member,id:chatReport.caseId})).bans.length,0);
    await forgetSupport(users[1]._id);
    await req(101, member, 404);
    await req(102, open, 404);
  }
);
