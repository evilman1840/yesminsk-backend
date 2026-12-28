// Run only against an isolated, local mongod: CONTACT_TEST_PORT=... node --test tests/announcements.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const port = Number(process.env.CONTACT_TEST_PORT);
test(
  'announcements: one display per account, isolation, expiry, bot authorization and release retries',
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
    const {
      publishChatLaunch,
      chatLaunchId: id,
      setupAnnouncements,
      AnnouncementReceipt
    } = require('../dist/announcements');
    const { News } = require('../dist/models/News');
    const { handleNewsMessage, setupNewsRoutes, parseAnnouncement } = require('../dist/news');
    const { Case } = require('../dist/supportStore');
    const { User } = require('../dist/models/User');
    const { LEGAL_VERSION } = require('../dist/legalVersion');
    const db = 'announcement_test_' + crypto.randomBytes(8).toString('hex');
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + db, { serverSelectionTimeoutMS: 2500 });
    await Promise.all([News.init(), AnnouncementReceipt.init()]);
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
    setupAnnouncements(app);
    setupNewsRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/api/';
    const send = global.fetch;
    const notices = [];
    global.fetch = async (u, o) => {
      if (String(u).startsWith(url)) return send(u, o);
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
    async function req(id, body, code = 200, path = 'announcements') {
      const r = await fetch(url + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-init-data': id ? signature(id) : 'invalid' },
        body: JSON.stringify(body)
      });
      const data = code === 200 ? await r.json() : {};
      assert.equal(r.status, code, JSON.stringify({ body, data, code: r.status }));
      return data;
    }
    const now = new Date();
    await publishChatLaunch(now);
    await publishChatLaunch(new Date(+now + 86400000));
    const news = await (await fetch(url + 'news')).json();
    assert.equal(news.length, 1);
    assert.equal(news[0].id, id);
    assert.equal(news[0].announcement.target, 'contact');
    assert.equal(Date.parse(news[0].announcement.until), +now + 14 * 86400000);
    assert.equal(notices.length, 0);
    const claim = { id, action: 'claim' },
      state = { id, action: 'state' },
      open = { id, action: 'open' };
    await req(0, state, 401);
    await req(105, state, 403);
    await req(101, { id: 'bad', action: 'claim' }, 400);
    assert((await req(102, state)).show);
    const both = await Promise.all([req(102, claim), req(102, claim)]);
    assert.equal(both.filter((r) => r.show).length, 1);
    assert.deepEqual(await req(102, state), { show: false, opened: false });
    await req(102, open);
    assert((await req(102, state)).opened);
    assert((await req(103, state)).show);
    await req(103, open);
    assert(!(await req(103, claim)).show);
    await Case.create({ account: users[3]._id, topic: 'idea', state: 'pending', firstKey: 'first' });
    assert((await req(104, state)).opened);
    await News.updateOne({ _id: id }, { $set: { 'announcement.until': new Date(+now - 1) } });
    assert(!(await req(101, claim)).show);
    const command = '/announce events 7\nСходки\nПосмотри, что нового\nПора гулять!';
    assert(!parseAnnouncement(command.replace('events', 'https://invalid.example')));
    assert(!parseAnnouncement(command.replace('7', '31')));
    const bot = (from, text) =>
      handleNewsMessage({ message_id: 7, chat: { type: 'private', id: from }, from: { id: from }, text });
    await bot(102, command);
    assert.equal(await News.countDocuments(), 1);
    await bot(101, command);
    await bot(101, command);
    assert.equal(await News.countDocuments(), 2);
    assert.equal((await News.findOne({ 'announcement.target': 'events' })).text, 'Пора гулять!');
    await bot(101, '/delnews');
    await bot(101, '/delnews');
    await publishChatLaunch();
    assert.equal(await News.countDocuments({ isPublished: true }), 0);
    assert(notices.every((n) => n.chat_id === 101 || n.chat_id === 102));
  }
);
