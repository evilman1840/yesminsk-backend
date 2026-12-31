const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupAccountRoutes } = require('../dist/account');
const moderation = require('../dist/moderation');
const { User } = require('../dist/models/User');
const { DeletedAccountBan } = require('../dist/models/DeletedAccountBan');
const { Event } = require('../dist/models/Event');
const { MeetupMessage } = require('../dist/models/MeetupMessage');
const { DirectMessage } = require('../dist/models/DirectMessage');
const { Reaction } = require('../dist/models/Reaction');
const { Wish, WishGroup } = require('../dist/models/Wish');
const { PlaceTip } = require('../dist/models/Place');
const { PeopleSeen } = require('../dist/models/PeopleSeen');
const { Donation } = require('../dist/models/Donation');
const { InvitationMetric } = require('../dist/invitationMetrics');
const { MeetupFormEvent } = require('../dist/meetupMetrics');
const { NudgeLog } = require('../dist/nudges');
const { HostFollow, HostFollowPing } = require('../dist/hostFollow');
const { SmartMatch, SmartUserPref, SmartFeedbackLog, SmartHostPushLog } = require('../dist/smartGather');
const { RecruitPing } = require('../dist/recruitHelp');
const { NearbyPing } = require('../dist/nearbyInvite');
const { BuddyInvite } = require('../dist/buddyInvites');
const { EventExit } = require('../dist/eventLeave');
const { PlaceSuggestion } = require('../dist/placeSuggestions');
const deletedAccounts = require('../dist/deletedAccounts');
const analytics = require('../dist/analytics');
const avatars = require('../dist/avatars');
const telegramFile = require('../dist/utils/telegramFile');
const invites = require('../dist/invites');
const photoModeration = require('../dist/photoModeration');
const gameScores = require('../dist/gameScores');
const games = require('../dist/games');
const sea = require('../dist/sea');
const draw = require('../dist/draw');
const polls = require('../dist/polls');
const serial = require('../dist/serial');
const coffee = require('../dist/coffee');
const returnTest = require('../dist/returnTest');
const telegramAuth = require('../dist/middleware/telegramAuth');
const telegram = require('../dist/utils/telegramNotify');
const news = require('../dist/news');

const telegramId = 123;

function response() {
  return {
    code: 200,
    status(code) { this.code = code; return this; },
    sendStatus(code) { return this.status(code); },
    json(body) { this.body = body; return this; }
  };
}

test('deletion erases the profile without lifting an active ban', async (t) => {
  const id = 'test-profile';
  const session = {};
  const eraseLetter = t.mock.method(User.db.collection('newYear2027Letters'), 'deleteOne', async () => ({}));
  const receipts = t.mock.method(require('../dist/announcements').AnnouncementReceipt, 'deleteMany', async () => ({}));
  const visits = t.mock.method(require('../dist/wishPilot'), 'forgetBoardgameVisits', async () => {});
  const support = t.mock.method(require('../dist/supportStore'), 'forgetSupport', async () => {});
  const profile = { _id: id, telegramId, isBanned: true, banHistory: [{ban: true, reason: 'internal'}], photos: ['photo-profile-1'] };
  const readProfile = t.mock.method(User, 'findOne', async () => profile);
  t.mock.method(User, 'findById', () => ({
    session(activeSession) {
      assert.equal(activeSession, session);
      return { lean: async () => ({ isBanned: true }) };
    }
  }));
  t.mock.method(Event, 'find', async () => [{ _id: 'ev-1', isActive: false, dateTime: new Date(0), participants: [], photos: ['photo-event-1'] }]);
  const updateEvents = t.mock.method(Event, 'updateMany', async () => ({}));
  const updateWishGroups = t.mock.method(WishGroup, 'updateMany', async () => ({}));
  t.mock.method(moderation.Report, 'find', () => ({ lean: async () => [] }));
  const invitationDelete = t.mock.method(InvitationMetric, 'deleteMany', async () => ({}));
  const donationDelete = t.mock.method(Donation, 'deleteMany', async () => ({}));
  const suggestionDelete = t.mock.method(PlaceSuggestion, 'deleteMany', async () => ({}));
  for (const model of [
    Event, MeetupMessage, DirectMessage, Reaction, Wish, PlaceTip, PeopleSeen,
    moderation.Report, MeetupFormEvent, NudgeLog, HostFollow, HostFollowPing,
    SmartMatch, SmartUserPref, SmartFeedbackLog, SmartHostPushLog,
    RecruitPing, NearbyPing, BuddyInvite, EventExit
  ]) {
    t.mock.method(model, 'deleteMany', async () => ({}));
  }
  t.mock.method(deletedAccounts, 'rememberDeletedAccount', async () => {});
  const deleteAvatar = t.mock.method(avatars, 'deleteAvatar', async () => {});
  const purgePhoto = t.mock.method(telegramFile, 'purgePhoto', async () => {});
  const helperMocks = [
    t.mock.method(invites, 'purgeUserInvites', async () => {}),
    t.mock.method(photoModeration, 'purgeUserPhotoUploads', async () => {}),
    t.mock.method(gameScores, 'purgeUserGameScores', async () => {}),
    t.mock.method(games, 'purgeUserGameMatches', async () => {}),
    t.mock.method(sea, 'purgeUserSeaMatches', async () => {}),
    t.mock.method(draw, 'purgeUserDrawData', async () => {}),
    t.mock.method(polls, 'purgeUserPolls', async () => {}),
    t.mock.method(serial, 'purgeUserSerialViews', async () => {}),
    t.mock.method(coffee, 'purgeUserCoffeeWins', async () => {}),
    t.mock.method(returnTest, 'purgeUserReturnTest', async () => {})
  ];
  const forgetAnalytics = t.mock.method(analytics, 'forgetAnalyticsUser', async () => {});
  const saveBan = t.mock.method(DeletedAccountBan, 'updateOne', async () => ({}));
  const transaction = t.mock.method(User.db, 'transaction', async (work) => work(session));
  const erase = t.mock.method(User, 'deleteOne', async (_filter, options) => ({ deletedCount: options?.session ? 1 : 0 }));

  let handler;
  setupAccountRoutes({ delete(path, _authenticate, route) {
    assert.equal(path, '/api/users/me');
    handler = route;
  } });
  const req = { telegramUser: { id: telegramId } };
  const res = response();
  await handler(req, res);
  assert.equal(res.code, 204);
  assert.deepEqual(eraseLetter.mock.calls[0].arguments[0], { _id: id });
  assert.deepEqual(deleteAvatar.mock.calls[0].arguments, [telegramId]);
  assert.deepEqual(purgePhoto.mock.calls.map(call => call.arguments[0]), ['photo-profile-1', 'photo-event-1']);
  assert.deepEqual(invitationDelete.mock.calls[0].arguments, [{ telegramId }]);
  assert.deepEqual(donationDelete.mock.calls[0].arguments, [{ telegramId }]);
  assert.deepEqual(suggestionDelete.mock.calls[0].arguments, [{ telegramId }]);
  assert.equal(updateEvents.mock.callCount(), 4);
  assert.equal(updateWishGroups.mock.callCount(), 1);
  for (const helper of helperMocks) {
    assert.deepEqual(helper.mock.calls[0].arguments, [telegramId]);
  }
  assert.deepEqual(forgetAnalytics.mock.calls[0].arguments, [telegramId]);
  assert.deepEqual(receipts.mock.calls[0].arguments, [{account: id}]);
  assert.deepEqual(support.mock.calls[0].arguments, [id]);
  assert.deepEqual(visits.mock.calls[0].arguments, [id]);
  assert.equal(transaction.mock.callCount(), 1);
  assert.deepEqual(saveBan.mock.calls[0].arguments, [
    { _id: telegramId }, { $setOnInsert: { _id: telegramId } }, { upsert: true, session }
  ]);
  assert.deepEqual(erase.mock.calls.map(call => call.arguments), [
    [{ _id: id, isBanned: { $ne: true } }],
    [{ _id: id }, { session }]
  ]);
  readProfile.mock.mockImplementation(async () => null);
  const retry = response();
  await handler(req, retry);
  assert.equal(retry.code, 204);
  assert.equal(erase.mock.callCount(), 2);
});

test('a saved ban permits only self-deletion and can be lifted by a moderator', async (t) => {
  t.mock.method(telegramAuth, 'telegramAuthMiddleware', (req, _res, next) => {
    req.telegramUser = { id: telegramId };
    return next();
  });
  t.mock.method(User, 'findOne', () => ({ lean: async () => null }));
  const exists = t.mock.method(DeletedAccountBan, 'exists', async () => ({ _id: telegramId }));
  let allowed = 0;
  const next = () => { allowed++; };
  await moderation.banGuard({ method: 'DELETE', path: '/users/me' }, response(), next);
  assert.equal(allowed, 1);
  assert.equal(exists.mock.callCount(), 0);

  for (const [method, path] of [['POST', '/users/agree-rules'], ['DELETE', '/events/example']]) {
    const res = response();
    await moderation.banGuard({ method, path }, res, next);
    assert.equal(res.code, 403);
  }
  assert.equal(allowed, 1);
  t.mock.method(news, 'isAdmin', () => true);
  t.mock.method(User, 'updateOne', async () => ({ matchedCount: 0 }));
  t.mock.method(telegram, 'sendTelegramMessage', async () => true);
  const removeBan = t.mock.method(DeletedAccountBan, 'deleteOne', async () => ({}));
  assert.equal(await moderation.handleModerationCommand({ text: `/unban ${telegramId}`, from: { id: 1 }, chat: { id: 1 } }), true);
  assert.deepEqual(removeBan.mock.calls[0].arguments, [{ _id: telegramId }]);
});
