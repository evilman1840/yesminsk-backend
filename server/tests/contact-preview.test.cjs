// Run only against an isolated, local mongod: CONTACT_TEST_PORT=... node --test tests/contact.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const port = Number(process.env.CONTACT_TEST_PORT);
test('owner preview: both roles, no outside access, no outside notifications', { skip: !port }, async (t) => {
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
  setupSupport(app, 'preview');
  setupModerationRoutes(app);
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

  const { canPreview } = require('../dist/supportStore');
  assert.equal(canPreview(101), true);
  assert.equal(canPreview(102), false);
  delete process.env.SUPPORT_OWNER_ID;
  process.env.ADMIN_TELEGRAM_IDS = '101,102';
  assert.equal(canPreview(101), false);
  process.env.ADMIN_TELEGRAM_IDS = '101';
  const own = await req(101, { action: 'summary' });
  assert(own.root && own.preview);
  const { id } = await req(101, message({ topic: 'idea' }));
  for (const i of [102, 103, 105]) {
    for (const body of [
      { action: 'summary' },
      message(),
      { action: 'list', desk: true },
      { action: 'open', id },
      { action: 'read', id, size: 1 },
      message({ desk: true, id })
    ])
      await req(i, body, 404);
  }
  const foreign = await Case.create({
    account: users[1]._id,
    preview: true,
    topic: 'idea',
    firstKey: 'foreign',
    state: 'pending'
  });
  const real = await Case.create({ account: users[0]._id, topic: 'idea', firstKey: 'real', state: 'pending' });
  for (const item of [foreign, real]) {
    await req(101, { action: 'open', desk: true, id: item.id }, 404);
    await req(101, message({ desk: true, id: item.id }), 404);
  }
  await req(101, message({ desk: true, to: String(users[1]._id) }), 403);
  await req(101, { action: 'lookup', telegram: 102 }, 403);
  await req(101, { action: 'grant', account: String(users[1]._id), topics: ['idea'], reply: true }, 403);
  await req(101, { action: 'moderate', id, decision: 'ban' }, 403);
  const queue = await req(101, { action: 'list', desk: true });
  assert.deepEqual(
    queue.items.map((i) => i.id),
    [id]
  );
  await req(101, { action: 'read', desk: true, id, size: 1 });
  await req(101, message({ desk: true, id }));
  const { storeAvatar } = require('../dist/avatars');
  const bytes = await require('sharp')({ create: { width: 256, height: 256, channels: 3, background: '#cc9955' } })
    .png()
    .toBuffer();
  await storeAvatar(101, 'data:image/png;base64,' + bytes.toString('base64'));
  const view = await req(101, { action: 'open', id });
  assert.match(view.ownerPortrait, /^data:image\/webp;base64,/);
  assert(!JSON.stringify(view).includes('/api/users/'));
  assert(!JSON.stringify(view).includes(String(users[0]._id)));
  await User.updateOne({ telegramId: 101 }, { $set: { photosHidden: true } });
  assert(!(await req(101, { action: 'open', id })).ownerPortrait);
  assert.equal(view.read, 1);
  assert.equal(view.entries[1].by, 'owner');
  assert.equal((await req(101, { action: 'summary' })).fresh.id, id);
  await req(101, { action: 'read', id, size: 2 });
  assert.equal((await req(101, { action: 'open', desk: true, id })).read, 2);
  await req(101, { action: 'status', id, state: 'closed', size: 2 });
  await req(101, { action: 'prefs', news: true, notify: true, pushNews: true });
  const before = notices.length;
  const started = Date.now();
  const pending = req(101, message({ desk: true, topic: 'question' }));
  await new Promise((resolve) => setTimeout(resolve, 9000));
  assert.equal(notices.length, before);
  assert.ok(!(await req(101, { action: 'summary' })).fresh);
  const self = await pending;
  assert.ok(Date.now() - started >= 9900);
  assert.equal((await req(101, { action: 'summary' })).fresh.id, self.id);
  assert.equal(notices.length, before + 1);
  await req(101, message({ desk: true, topic: 'news' }));
  const a = await req(101, message({ topic: 'appeal' }));
  await req(101, message({ id: a.id }), 429);
  assert(notices.length >= 2);
  assert(notices.every((n) => n.chat_id === 101 && !n.text.includes('private body')));
  await forgetSupport(users[0]._id);
  await req(101, { action: 'open', id }, 404);
});
