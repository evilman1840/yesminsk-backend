// Requires a dedicated loopback mongod, never reads the application's connection string.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const port = Number(process.env.PROPOSAL_TEST_PORT);

test('закрытый тест настолок, реальные ограничения и подтверждение после встречи', { skip: !port }, async t => {
  assert(Number.isInteger(port) && port > 1024 && port < 65536);
  Object.assign(process.env, { NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: 'test', ADMIN_TELEGRAM_IDS: '900' });
  const calls = [];
  t.mock.method(global, 'fetch', async () => { calls.push(1); throw new Error('Внешний запрос в тесте'); });
  const { setupWishPilot, forgetBoardgameVisits } = require('../dist/wishPilot');
  const { LEGAL_VERSION } = require('../dist/legalVersion');
  const { User } = require('../dist/models/User');
  const { Wish } = require('../dist/models/Wish');
  const { Event } = require('../dist/models/Event');
  const db = 'boardgame_test_' + new mongoose.Types.ObjectId();
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + db, { serverSelectionTimeoutMS: 3000 });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  let handle;
  setupWishPilot({ post: (_, auth, callback) => { assert.equal(typeof auth, 'function'); handle = callback; } });
  const call = async (id, body = { action: 'load' }) => {
    let code = 200;
    const res = {
      status(n) { code = n; return res; }, sendStatus(n) { code = n; },
      json(result) { res.result = result; }
    };
    await handle({ telegramUser: { id }, body }, res);
    return { code, ...res.result };
  };
  const now = new Date();
  const after = h => new Date(+now + h * 3600000);
  const base = { hasAgreedToRules: true, profileCompleted: true, ageConfirmed: true, age: 30, legalVersion: LEGAL_VERSION,
    isProfileActive: true, cityId: 'minsk', firstName: 'Test', avatarUrl: '/no-photo.svg', blockedUsers: [] };
  const plus = { level: 'plus', until: after(168) };
  await User.collection.insertMany([
    { ...base, telegramId: 101, plusPreview: plus, liveStatus: { want: 'в настолки', expiresAt: after(5) },
      questionnaire: { activities: ['Настольные игры'], offers: ['Организовать сходку','Объяснить правила настольной игры'] } },
    { ...base, telegramId: 102 }, { ...base, telegramId: 103, plusPreview: { ...plus, hidden: true } }
  ]);
  assert.equal((await call(102)).code,403);
  const ev = { title: 'Игра', templateId: 'boardgames', category:'boardgames', isActive:true, dateTime: after(1),
    durationMinutes: 45, location: { type:'Point', coordinates:[27.56,53.9] }, participants: [], maxParticipants: 4 };
  const { insertedId } = await Event.collection.insertOne({ ...ev, creator: { telegramId: 102 } });
  const eventId = String(insertedId);
  await Event.collection.insertOne({ ...ev, creator: { telegramId: 103 } });
  await Event.collection.insertOne({ ...ev, dateTime: after(7), creator: { telegramId: 102 } });
  await Event.collection.insertOne({ ...ev, maxParticipants: 1, participants: [{telegramId:102}], creator: { telegramId: 102 } });
  const wish = { kind: 'boardgames', windowStart: now, windowEnd: after(168), status: 'active', timeWindow: 'week', source: 'app' };
  await Wish.create({ ...wish, telegramId: 103 });
  const plan = await call(101);
  assert.equal(plan.code,200);
  assert.deepEqual(plan.eventIds,[eventId]);
  assert.equal(plan.draft,undefined);
  await Wish.create({ ...wish, telegramId: 102 });
  assert((await call(101)).draft);
  await User.updateOne({ telegramId: 102 }, { $set: { blockedUsers: [101] } });
  assert.deepEqual((await call(101)).eventIds, []);
  assert.equal((await call(101, { action: 'open',eventId })).code,409);
  await User.updateOne({ telegramId: 102 }, { $set: { blockedUsers: [] } });
  assert.equal((await call(101, { action: 'open',eventId })).first,true);
  assert.equal((await call(101, { action: 'open',eventId })).first,false);
  const yes = { action: 'answer', attended: true, eventId };
  assert.equal((await call(101,yes)).saved,false);
  const participant = { telegramId:101, joinedAt: new Date(), approvalRequired: true };
  await Event.collection.updateOne({ _id:insertedId }, { $set:{ participants:[participant] } });
  assert.deepEqual((await call(101)).outcomes, []);
  await Event.collection.updateOne({ _id:insertedId }, { $set:{ 'participants.0.approvedAt': new Date() } });
  assert.deepEqual((await call(101)).outcomes, ['wish_joined']);
  assert.deepEqual((await call(101)).outcomes, []);
  assert.equal((await call(101,yes)).saved,false);
  await Event.collection.updateOne({ _id:insertedId }, { $set:{ dateTime:after(-2) } });
  const question = await call(101);
  assert.equal(question.checkIn.id,eventId);
  assert.deepEqual(question.outcomes, []);
  assert.deepEqual((await call(101,yes)).outcomes,['wish_attended']);
  assert.deepEqual((await call(101,yes)).outcomes,[]);
  assert.equal((await call(101)).checkIn, undefined);
  await Event.collection.updateOne({ _id:insertedId }, { $set:{
    participants: [], cancellations: [{ telegramId:101, cancelledAt:new Date(), via:'app' }]
  } });
  assert.deepEqual((await call(101, { action:'sync' })).outcomes,['wish_cancelled']);
  assert.deepEqual((await call(101, { action:'sync' })).outcomes,[]);
  const me = await User.findOne({ telegramId: 101 });
  assert.equal((await forgetBoardgameVisits(me._id)).deletedCount,1);
  assert.deepEqual(calls, []);
});
