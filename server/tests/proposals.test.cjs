// Run after build with PROPOSAL_TEST_PORT pointing to an isolated local mongod.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const port = Number(process.env.PROPOSAL_TEST_PORT);

test('«Хочу сходить»: вчерашняя кнопка не создаёт сходку и не занимает место сегодняшней', { skip: !port }, async t => {
  assert(Number.isInteger(port) && port > 1024 && port < 65536);
  const sent = [];
  t.mock.method(global, 'fetch', async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response('{"ok":true}');
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', TELEGRAM_BOT_TOKEN: 'test', ADMIN_TELEGRAM_IDS: '900', CONFIRM_MIN: '2'
  });
  const { handleProposalCallback, runProposals } = require('../dist/proposals');
  const { sendPending } = require('../dist/wishes');
  const { Event } = require('../dist/models/Event');
  const { WishGroup, Wish } = require('../dist/models/Wish');
  const { User } = require('../dist/models/User');
  const db = 'proposal_test_' + new mongoose.Types.ObjectId();
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + db, { serverSelectionTimeoutMS: 3000 });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const now = Date.parse('2026-12-30T15:10:13+03:00');
  t.mock.timers.enable({ apis: ['Date'], now });
  const past = new Date('2026-12-29T19:00:00+03:00');
  const future = new Date('2026-12-30T19:00:00+03:00');
  const common = { kind: 'walk', windowStart: past, windowEnd: new Date('2026-12-30T22:26:31+03:00') };
  const group = await WishGroup.create({ ...common, proposal: {
    createdAt: new Date(now), placeName: 'Парк', coords: [53.9,27.56], no: [],
    options: [{ at: past, yes: [101] }, { at: future, yes: [] }]
  }});
  for (const telegramId of [101,102,103]) {
    await User.collection.insertOne({ telegramId, firstName: 'Test', avatarUrl: '/no-photo.svg', hasAgreedToRules: true });
    await Wish.create({ ...common, groupId: group._id, telegramId, timeWindow: 'week', status: 'matched',
      pending: telegramId === 102 ? 'proposal' : null });
  }
  const press = (data, id = 102) => handleProposalCallback({ data, from: { id }, id: 'test' });
  const yes = 'prp:yes:' + group.id + ':';
  await press(yes + '0');
  assert.match(sent.at(-1).text, /неактуально/);
  assert.deepEqual((await WishGroup.findById(group.id)).proposal.options[0].yes, [101]);
  assert.equal(await Event.countDocuments(), 0);
  assert(!sent.some(m => m.chat_id));
  await runProposals();
  const offer = sent.find(m => m.chat_id === 102);
  assert(!offer.text.includes('29 декабря'));
  const buttons = offer.reply_markup.inline_keyboard.flat().filter(b => b.callback_data?.startsWith(yes));
  assert.deepEqual(buttons.map(b => b.callback_data), [yes + '1:' + (+future)]);
  assert(Buffer.byteLength(buttons[0].callback_data) <= 64);
  await press(yes + '1:' + (+past));
  assert.match(sent.at(-1).text, /неактуально/);
  await press(yes + '1', 101); // старая кнопка первого раунда на действующее время
  await WishGroup.updateOne({ _id: group._id }, { $set: { proposalRounds: 1 } });
  await press(yes + '1');
  assert.match(sent.at(-1).text, /неактуально/);
  assert.equal(await Event.countDocuments(), 0);
  await press(buttons[0].callback_data);
  const events = await Event.find();
  assert.equal(events.length, 1);
  assert.equal(+events[0].dateTime, +future);
  assert.equal(events[0].participants.length, 2);
  assert.equal((await WishGroup.findById(group.id)).meetupId, events[0].id);
  assert.equal((await Wish.findOne({ telegramId: 103 })).pending, 'built');
  sent.length = 0;
  t.mock.timers.setTime(+future);
  await press(buttons[0].callback_data, 103);
  assert.match(sent.at(-1).text, /неактуально/);
  await sendPending();
  assert.equal((await Wish.findOne({ telegramId: 103 })).pending, null);
  assert(!sent.some(m => m.chat_id));

  // Время наступило после последнего голоса, пока сервер читал участников.
  const start = new Date(+future + 60000);
  const race = await WishGroup.create({ ...common, proposal: {
    createdAt: future, placeName: 'Парк', coords: [53.9,27.56], no: [],
    options: [{ at: start, yes: [101] }]
  }});
  await Wish.create({ ...common, groupId: race._id, telegramId: 102, timeWindow: 'week', status: 'matched' });
  const count = Wish.countDocuments.bind(Wish);
  t.mock.method(Wish, 'countDocuments', (...args) => {
    t.mock.timers.setTime(+start);
    return count(...args);
  });
  await press('prp:yes:' + race.id + ':0:' + (+start));
  assert.equal((await WishGroup.findById(race.id)).status, 'open');
  assert.equal(await Event.countDocuments(), 1);
  assert.match(sent.at(-1).text, /неактуально/);
  assert(!sent.some(m => m.chat_id));
});
