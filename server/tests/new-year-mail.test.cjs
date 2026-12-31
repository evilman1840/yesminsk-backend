const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planLetters, readLetter, invitation } = require('../dist/newYearMail');
const options = Array.from({ length: 6 }, (_, i) => ({
  key: 'o' + i,
  label: 'ready' + i,
}));
const review = ['A', 'B', 'C', 'D'].map((original) => ({
  original,
  edited: original + '!',
}));
review.push({ original: 'rejected', edited: null });
const votes = review.map(({ original }, i) => ({
  telegramId: i + 1,
  custom: original,
  options: i === 0 ? options.map((o) => o.key) : ['o0', 'o1'],
}));
votes.push(
  { telegramId: 6, custom: 'pending' },
  { telegramId: 7, option: 'o3' },
);
test('no repeat, own option, unreviewed, rejected or self-authored text', () => {
  const users = Array.from({ length: 300 }, (_, i) => ({
    telegramId: i + 1,
    canMessage: i > 1,
    botBlockedAt: i === 2 ? new Date() : undefined,
  }));
  const { letters, pending } = planLetters(users, votes, options, review);
  assert.equal(pending, 1);
  assert.equal(letters.length, 300);
  assert.equal(letters.filter((x) => x.bot).length, 297);
  assert.deepEqual(
    letters,
    planLetters(users.reverse(), votes, options, review).letters,
  );
  for (const l of letters) {
    const vote = votes.find((v) => v.telegramId === l.telegramId);
    assert.notEqual(l.first, l.second);
    assert.equal(l.doubleCustom, l.telegramId === 1);
    for (const text of [l.first, l.second]) {
      assert.notEqual(text, vote?.custom + '!');
      assert(!['pending', 'rejected'].includes(text));
      const key = options.find((o) => o.label === text)?.key;
      if (key) assert(!(vote?.options ?? [vote?.option]).includes(key));
      else assert(['A!', 'B!', 'C!', 'D!'].includes(text));
    }
  }
  assert.throws(() =>
    planLetters([users[0], users[0]], votes, options, review),
  );
});
test('generic link only retrieves own existing letter via authenticated account', async () => {
  const data = new URL(invitation.reply_markup.inline_keyboard[0][0].url)
    .searchParams;
  const launch = 'start_param=' + data.get('startapp');
  const db = {
    collection: (name) => ({
      findOne: async (filter) => {
        assert.equal(name, 'newYear2027Letters');
        assert(filter.expiresAt.$gt instanceof Date);
        return filter._id === 'a'
          ? { first: '1', second: '2', internal: true }
          : null;
      },
    }),
  };
  const photo = async () => 'portrait';
  assert.equal(
    await readLetter(db, 'b', launch + '&account=a', photo),
    undefined,
  );
  assert.equal(
    await readLetter(db, 'a', 'start_param=other', photo),
    undefined,
  );
  const result = await readLetter(db, 'a', launch, photo);
  assert.deepEqual(result, {
    first: '1',
    second: '2',
    avatar: 'portrait',
    wish: 'Честно. Дурачься. Больше!',
  });
});
