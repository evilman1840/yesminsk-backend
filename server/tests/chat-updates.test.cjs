// Run only against an isolated, local mongod: CHAT_TEST_PORT=... node --test tests/chat-updates.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const port = Number(process.env.CHAT_TEST_PORT);
test(
  'chat updates are private, expire correctly and cover direct, group and host questions',
  { skip: !port },
  async (t) => {
    assert(Number.isInteger(port) && port > 1024 && port < 65536);
    const token = crypto.randomUUID();
    Object.assign(process.env, {
      TELEGRAM_BOT_TOKEN: token,
      ADMIN_TELEGRAM_IDS: '555',
      SUPPORT_OWNER_ID: '555',
      NODE_ENV: 'test'
    });
    const { setupDirectChatRoutes } = require('../dist/directChat');
    const { DirectMessage } = require('../dist/models/DirectMessage');
    const { setupMeetupChatRoutes } = require('../dist/meetupChat');
    const { Event } = require('../dist/models/Event');
    const { Reaction } = require('../dist/models/Reaction');
    const { MeetupMessage } = require('../dist/models/MeetupMessage');
    const { User } = require('../dist/models/User');
    const { LEGAL_VERSION } = require('../dist/legalVersion');
    const db = 'updates_test_' + crypto.randomBytes(8).toString('hex');
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + db, { serverSelectionTimeoutMS: 2500 });
    await Promise.all([DirectMessage.init(), MeetupMessage.init()]);
    const users = [101, 102, 103, 104, 105].map((telegramId) => ({
      _id: new mongoose.Types.ObjectId(),
      telegramId,
      firstName: 'Test' + telegramId,
      legalVersion: LEGAL_VERSION,
      hasAgreedToRules: true,
      isBanned: telegramId === 105,
      canMessage: false
    }));
    await User.collection.insertMany(users);
    const app = express();
    app.use(express.json());
    setupMeetupChatRoutes(app);
    setupDirectChatRoutes(app);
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
      server.closeAllConnections();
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
    async function req(id, body, code = 200, path = 'chat-updates') {
      const r = await fetch(url + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'x-telegram-init-data': id ? signature(id) : 'invalid' },
        body: JSON.stringify(body)
      });
      const data = r.status === 204 ? null : await r.json();
      assert.equal(r.status, code, JSON.stringify({ body, data, code: r.status }));
      return data;
    }
    await Reaction.collection.insertMany(
      [101, 102].map((fromTelegramId) => ({
        fromTelegramId,
        toTelegramId: 203 - fromTelegramId,
        type: 'like',
        createdAt: new Date()
      }))
    );
    const get = (id, path, code = 200) => req(id, undefined, code, path);
    const post = (id, path, body, code = 200) => req(id, body, code, path);
    const msg = (text, kind) => ({ text, kind, clientId: crypto.randomUUID() });
    const cursor = (id) => req(id, {});
    await req(0, {}, 401);
    const outside = await cursor(103);
    const start = await cursor(102);
    const held = msg('Про митинги, протесты и политику <тест>');
    for (let attempt = 0; attempt < 2; attempt++) {
      const denied = await post(101, 'chats/102/messages', held, 400);
      assert.match(denied.error, /Сообщение не отправлено/);
    }
    assert.equal(await DirectMessage.countDocuments({senderId:101}), 0);
    assert.deepEqual(await cursor(102), start);
    const sender = await User.findOne({telegramId:101}).select('+banHistory').lean();
    assert.ok(!sender.isBanned && !sender.banHistory?.length);
    const next = req(102, start);
    const body = msg('Выйдем на улицу после кино');
    const first = await post(101, 'chats/102/messages', body);
    const changed = await next;
    assert.notEqual(changed.direct, start.direct);
    assert.equal(changed.meetup, start.meetup);
    assert.deepEqual(Object.keys(changed).sort(), ['direct', 'meetup']);
    await post(101, 'chats/102/messages', body);
    assert.deepEqual(await cursor(102), changed);
    assert.equal((await get(102, 'chats/summary')).totalUnread, 1);
    const owner = await cursor(101);
    await get(102, 'chats/101?quiet=1&peek=1');
    assert.equal((await get(102, 'chats/summary')).totalUnread, 1);
    assert.deepEqual(await cursor(101), owner);
    assert.equal((await get(102, 'chats/101')).messages.length, 1);
    assert.notEqual((await cursor(101)).direct, owner.direct);
    assert.equal((await get(101, 'chats/summary')).threads['102'].lastMessageRead, true);
    await get(103, 'chats/101', 403);
    const read = await cursor(101);
    await post(102, 'chats/101/messages/' + first.message.id + '/reactions', { emoji: '👍' });
    assert.notEqual((await cursor(101)).direct, read.direct);
    await DirectMessage.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.deepEqual((await get(102, 'chats/summary')).threads, {});
    const ordinary = 'Какая у них политика возврата билетов?';
    await post(102, 'chats/101/messages', msg(ordinary));
    assert.deepEqual(
      (await get(101, 'chats/102')).messages.map((m) => m.text),
      [ordinary]
    );
    const { insertedId } = await Event.collection.insertOne({
      title: 'Test',
      dateTime: new Date(Date.now() + 3600000),
      isActive: true,
      creator: { telegramId: 101 },
      participants: [{ telegramId: 102 }, { telegramId: 104 }]
    });
    const path = 'events/' + insertedId + '/chat';
    await get(103, path + '?kind=group', 403);
    const group = msg('Выходим на улицу Немига', 'group');
    const listener = req(102, await cursor(102));
    const saved = await post(101, path, group);
    assert.equal(saved.message.text, group.text);
    assert.equal(saved.message.mine, true);
    await post(101, path, group, 204);
    const update = await listener;
    assert.notEqual(update.meetup, start.meetup);
    await get(102, path + '?kind=group&peek=1');
    assert.equal((await get(102, 'meetup-chats/summary')).totalUnread, 1);
    assert.equal((await get(102, path + '?kind=group')).messages.length, 1);
    const beforeReaction = await cursor(101);
    await post(102, path + '/messages/' + saved.message.id + '/react', { kind: 'group', emoji: '👍' });
    assert.notEqual((await req(101, beforeReaction)).meetup, beforeReaction.meetup);
    const another = await cursor(104);
    const host = await cursor(101);
    await post(102, path, msg('question', 'question'));
    assert.notEqual((await cursor(101)).meetup, host.meetup);
    assert.deepEqual(await cursor(104), another);
    assert.deepEqual(await cursor(103), outside);
    await User.updateOne({ telegramId: 102 }, { $set: { blockedUsers: [101] } });
    await get(102, 'chats/101', 403);
    await get(102, path + '?kind=group', 403);
    const muted = await cursor(102);
    await post(101, path, msg('After block', 'group'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(await cursor(102), muted);
    // Повторная доставка одного запроса не дублирует проверку и не ставит чат на паузу.
    assert.equal(notices.length, 3);
    const checks = notices.filter(n => n.chat_id === 555 && n.text.includes('не доставлено'));
    assert.equal(checks.length, 1);
    assert.match(checks[0].text, /митинги, протесты, политику/);
    assert.match(checks[0].text, /Про митинги, протесты и политику &lt;тест&gt;/);
    assert.ok(checks[0].reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'swreviewok'));
    for (const message of [body, group]) {
      assert.equal(notices.filter(n => n.chat_id === 555 && n.text.includes(message.text)).length, 1);
    }
    assert.ok(!(await Event.findById(insertedId)).chatPaused);
    assert.ok(!(await User.findOne({ telegramId: 101 })).isBanned);
  }
);
