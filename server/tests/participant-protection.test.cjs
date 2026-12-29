const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchedUsername, meetupHostUsername } = require('../dist/contactPrivacy');
const { joinEvent } = require('../dist/eventJoin');
const { seatsTaken } = require('../dist/eventNotify');
const { Event, participantPending } = require('../dist/models/Event');
const { User } = require('../dist/models/User');
const { Report } = require('../dist/moderation');
const analytics = require('../dist/analytics');

const host = { telegramId: 1, hasAgreedToRules: true, username: 'host_test' };
const person = { telegramId: 2, hasAgreedToRules: true, username: 'person_test' };

test('mutual waves never reveal a personal Telegram username', () => {
  assert.equal(matchedUsername(host, person, false), undefined);
  assert.equal(matchedUsername(null, person, true), undefined);
  assert.equal(matchedUsername({ ...host, isBanned: true }, person, true), undefined);
  assert.equal(matchedUsername(host, { ...person, hiddenByReports: true }, true), undefined);
  assert.equal(matchedUsername(host, { ...person, blockedUsers: [host.telegramId] }, true), undefined);
  assert.equal(matchedUsername({ ...host, blockedUsers: [person.telegramId] }, person, true), undefined);
  assert.equal(matchedUsername(host, person, true), undefined);
});

test('meetup participants see the host contact only after organizer approval', () => {
  const event = { creator: host };
  const booking = { telegramId: person.telegramId };
  assert.equal(meetupHostUsername(event, host.telegramId), host.username);
  assert.equal(meetupHostUsername(event, person.telegramId), undefined);
  assert.equal(meetupHostUsername(event, person.telegramId, booking), undefined);
  assert.equal(meetupHostUsername(event, person.telegramId, { ...booking, approvedAt: new Date() }), host.username);
  assert.equal(meetupHostUsername(event, 99, { ...booking, approvedAt: new Date() }), undefined);
});

test('repeated cancellations make an open-meetup signup pending without reserving a seat', async (t) => {
  t.mock.method(User, 'exists', async () => null);
  const count = t.mock.method(Event, 'countDocuments', () => ({ limit: async () => 3 }));
  const limit = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 1 }));
  const previousUrl = process.env.MINI_APP_URL;
  process.env.MINI_APP_URL = 'https://test.invalid';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.MINI_APP_URL;
    else process.env.MINI_APP_URL = previousUrl;
  });
  const notify = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
  t.mock.method(analytics, 'captureAnalytics', () => {});
  const event = new Event({
    title: 'Тестовая сходка',
    creator: host,
    participants: [host],
    dateTime: new Date(Date.now() + 3600000),
    maxParticipants: 2
  });
  t.mock.method(event, 'save', async () => event);
  const join = () => joinEvent(event, person, { id: person.telegramId }, { guests: 0, withKids: false });

  assert.deepEqual(await join(), { ok: true, changed: true });
  const booking = event.participants[1];
  assert.equal(participantPending(event, booking), true);
  assert.equal(seatsTaken(event), 1);
  assert.equal(meetupHostUsername(event, person.telegramId, booking), undefined);
  assert.equal(count.mock.callCount(), 1);
  assert.equal(limit.mock.callCount(), 1);
  assert.equal(notify.mock.callCount(), 1);
  const { body } = notify.mock.calls[0].arguments[1];
  const message = JSON.parse(body);
  assert.equal(message.chat_id, host.telegramId);
  assert.match(message.text, /Подтверди запись/);
  assert.equal(message.reply_markup.inline_keyboard[0][0].web_app.url, `https://test.invalid/?event=${event._id}`);
  assert.doesNotMatch(body, /person_test/);
  assert.deepEqual(await join(), { ok: true, changed: false });
  assert.equal(limit.mock.callCount(), 1);
  assert.equal(notify.mock.callCount(), 1);
  booking.approvedAt = new Date();
  assert.equal(seatsTaken(event), 2);
  assert.equal(meetupHostUsername(event, person.telegramId, booking), host.username);
});

test('account rate limit rejects a new signup before writing or notifying', async (t) => {
  t.mock.method(User, 'exists', async () => null);
  t.mock.method(Event, 'countDocuments', () => ({ limit: async () => 0 }));
  const limit = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 0 }));
  const event = new Event({ creator: host, participants: [host] });
  const notify = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
  const save = t.mock.method(event, 'save', async () => event);
  const result = await joinEvent(event, person, { id: person.telegramId }, { guests: 0, withKids: false });

  assert.equal(result.status, 429);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 0);
  assert.equal(event.participants.length, 1);
  const [filter, update] = limit.mock.calls[0].arguments;
  assert.equal(filter.telegramId, person.telegramId);
  assert.equal(filter.$expr.$and[0].$lt[1], 8);
  assert.ok(update[0].$set.recentJoinAttempts);
});

test('mass and fast waves stop before creating a new reaction', async (t) => {
  t.mock.method(Report, 'countDocuments', async () => 0);
  t.mock.method(Report, 'exists', async () => null);
  const { sendLike, WaveBurstError } = require('../dist/social');
  const { Reaction } = require('../dist/models/Reaction');
  t.mock.method(Reaction, 'findOne', async () => null);
  const reaction = t.mock.method(Reaction, 'findOneAndUpdate', async () => null);
  const limit = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 0 }));

  await assert.rejects(sendLike(host, person, '', { free: true }), WaveBurstError);
  assert.equal(await sendLike(host, person, '', { free: true, bulk: true }), null);
  assert.equal(await sendLike({ ...host, isBanned: true }, person), null);
  assert.equal(reaction.mock.callCount(), 0);
  const [single, bulk] = limit.mock.calls;
  assert.ok(single.arguments[1][0].$set.recentWaveAttempts);
  assert.ok(bulk.arguments[1][0].$set.dailyBulkWaveAttempts);
});

test('two open reports or one danger report pause first waves before quota and reaction writes', async (t) => {
  const { sendLike, WaveReportPauseError, WaveBurstError } = require('../dist/social');
  const { Reaction } = require('../dist/models/Reaction');
  t.mock.method(Reaction, 'findOne', async () => null);
  const reaction = t.mock.method(Reaction, 'findOneAndUpdate', async () => null);
  const limit = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 0 }));
  const target = { targetType: 'user', targetId: String(host.telegramId), status: 'open' };
  let count = 2;
  let danger = false;
  t.mock.method(Report, 'countDocuments', async filter => {
    assert.deepEqual(filter, target);
    return count;
  });
  t.mock.method(Report, 'exists', async filter => {
    assert.deepEqual(filter, { ...target, reason: 'danger' });
    return danger ? { _id: 'danger' } : null;
  });
  const wave = (bulk = false) => sendLike(host, person, '', { free: true, bulk });
  await assert.rejects(wave(), WaveReportPauseError);
  assert.equal(await wave(true), null);
  count = 1;
  danger = true;
  await assert.rejects(wave(), WaveReportPauseError);
  assert.equal(await wave(true), null);
  assert.equal(limit.mock.callCount(), 0);

  // One ordinary report still allows the normal rate limiter to decide.
  danger = false;
  await assert.rejects(wave(), WaveBurstError);
  assert.equal(limit.mock.callCount(), 1);
  assert.equal(reaction.mock.callCount(), 0);
});

test('new accounts can send 25 first waves and the standard limit is 20', async (t) => {
  const { waveQuota } = require('../dist/waveLimit');
  const { Reaction } = require('../dist/models/Reaction');
  const { DeletedAccount } = require('../dist/deletedAccounts');
  t.mock.method(Reaction, 'countDocuments', async () => 10);
  t.mock.method(Reaction, 'find', () => ({ lean: async () => [] }));
  const previousAccount = t.mock.method(DeletedAccount, 'exists', async () => null);
  const newAccount = { ...person, createdAt: new Date() };

  const { limit, left } = await waveQuota(newAccount);
  assert.equal(limit, 25);
  assert.equal(left, 15);
  assert.equal((await waveQuota({ ...person, createdAt: new Date('2025-01-01') })).limit, 20);
  previousAccount.mock.mockImplementation(async () => ({ telegramId: person.telegramId }));
  assert.equal((await waveQuota(newAccount)).limit, 20);
});
