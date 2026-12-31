const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendLetter } = require('../dist/newYearDelivery');
function fake(eligible = true) {
  const row = { delivery: 'pending', attempts: 0 };
  const users = {
    findOne: async (filter) => {
      assert.equal(filter.canMessage, true);
      assert.equal(filter.isBanned.$ne, true);
      assert.equal(filter.botBlockedAt, null);
      assert.equal(filter.hasAgreedToRules, true);
      return eligible ? { telegramId: 123 } : null;
    },
    updateOne: async () => {},
  };
  const letters = {
    findOneAndUpdate: async (q, u) => {
      if (q.delivery !== row.delivery) return null;
      row.attempts++;
      Object.assign(row, u.$set);
      return { ...row };
    },
    updateOne: async (q, u) => {
      if (q.delivery === row.delivery) Object.assign(row, u.$set);
    },
  };
  return { row, collection: (n) => (n === 'users' ? users : letters) };
}
test('at most one send even on concurrent invocation or timeout', async () => {
  for (const success of [true, false]) {
    const db = fake();
    let count = 0;
    const send = async (method, body) => {
      count++;
      assert.equal(method, 'sendMessage');
      assert.equal(body.chat_id, 123);
      if (!success) throw Error('timeout');
      return { ok: true, result: { message_id: 1, chat: { id: 123 } } };
    };
    await Promise.all([sendLetter(db, 1, send), sendLetter(db, 1, send)]);
    await sendLetter(db, 1, send);
    assert.equal(count, 1);
    assert.equal(db.row.delivery, success ? 'sent' : 'unknown');
  }
});
test('opt-out blocks delivery, explicit 429 can retry, 403 cannot', async () => {
  const denied = fake(false);
  let count = 0;
  await sendLetter(denied, 1, async () => {
    count++;
  });
  assert.equal(count, 0);
  assert.equal(denied.row.delivery, 'skipped');
  const db = fake();
  const delay = await sendLetter(db, 1, async () => ({
    error_code: 429,
    parameters: { retry_after: 10 },
  }));
  assert(delay >= 10000);
  assert.equal(db.row.delivery, 'pending');
  await sendLetter(db, 1, async () => ({ error_code: 403 }));
  assert.equal(db.row.delivery, 'blocked');
});
