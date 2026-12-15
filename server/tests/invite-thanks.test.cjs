const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inviteThanks, markInviteJoined, Invite } = require('../dist/invites');
const { User } = require('../dist/models/User');
const notify = require('../dist/utils/telegramNotify');

test('Private thanks preserve badges and limit notifications', () => {
  assert.match(inviteThanks(1), /Сябр/);
  assert.match(inviteThanks(3), /Зорка/);
  assert.doesNotMatch(inviteThanks(3), /Амбассадор дружбы/);
  assert.match(inviteThanks(10), /🏅 .*Амбассадор дружбы/);
  assert.match(inviteThanks(10), /именную открытку.*Мой профиль/);
  for (const n of [1,3,10,25,50,100,200]) {
    assert.match(inviteThanks(n), /🤗 Миша Спасатель$/);
    assert.doesNotMatch(inviteThanks(n), /город|деревн|—/i);
  }
  for (const n of [0,2,4,9,11,35,99,101]) assert.equal(inviteThanks(n), null);
});

test('One message for concurrent registrations, no repeats or blocked recipients', async t => {
  const seen = new Set();
  let claimed = 0;
  let blocked = false;
  const send = t.mock.method(notify, 'sendTelegramMessage', async () => true);
  t.mock.method(Invite, 'findOneAndUpdate', async ({ inviteeId, joined }) => {
    assert.equal(joined, false);
    if (seen.has(inviteeId)) return null;
    seen.add(inviteeId);
    return { inviterId: 123 };
  });
  t.mock.method(Invite, 'countDocuments', async () => blocked ? 10 : 3);
  t.mock.method(User, 'updateOne', async (filter, patch) => {
    if (filter.telegramId !== 123) return { modifiedCount: 1 };
    assert.equal(filter.canMessage.$ne, false);
    assert.equal(filter.isBanned.$ne, true);
    if (blocked || claimed >= filter.$or[1].inviteThanksAtCount.$lt) return { modifiedCount: 0 };
    claimed = patch.$set.inviteThanksAtCount;
    return { modifiedCount: 1 };
  });
  await Promise.all([1,2,2].map(markInviteJoined));
  blocked = true;
  await markInviteJoined(4);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls[0].arguments, [123,inviteThanks(3)]);
});
