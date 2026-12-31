const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  acceptsNy,
  parseProgress,
  saveProgress,
  nyReport,
  formatNy,
} = require('../dist/newYearStats');
const { LEGAL_VERSION } = require('../dist/legalVersion');
const entry = 'start_param=ny2027';
const end = { step: 5, changed: true, threads: true };
test('ny command is limited to the admin in private', () => {
  process.env.ADMIN_TELEGRAM_IDS = '12';
  const msg = {
    text: '/ny',
    chat: { id: 12, type: 'private' },
    from: { id: 12 },
  };
  assert(acceptsNy(msg));
  assert(!acceptsNy({ ...msg, chat: { id: 12, type: 'group' } }));
  assert(!acceptsNy({ ...msg, from: { id: 99 } }));
  assert(!acceptsNy({ ...msg, text: '/ny_extra' }));
});
test('only allow the five screens and final actions', () => {
  assert.deepEqual(parseProgress(end), end);
  for (const body of [
    null,
    {},
    [],
    { ...end, step: 4 },
    { ...end, step: 6 },
    { ...end, step: 0 },
    { ...end, changed: 1 },
    { ...end, id: 42 },
    { ...end, text: 'x' },
  ])
    assert.equal(parseProgress(body), null);
});
test('only authenticated launch with an eligible account updates the existing letter monotonically', async () => {
  process.env.ADMIN_TELEGRAM_IDS = '12';
  let writes = 0,
    reads = 0;
  const row = {};
  const db = {
    collection: (name) =>
      name === 'users'
        ? {
            findOne: async (q) => {
              reads++;
              assert.equal(q.legalVersion, LEGAL_VERSION);
              assert(q.hasAgreedToRules);
              assert(q.isBanned.$ne);
              return q.telegramId === 22 ? { _id: 'user' } : null;
            },
          }
        : {
            updateOne: async (q, u, opts) => {
              assert.equal(q._id, 'user');
              assert(q.expiresAt.$gt instanceof Date);
              assert(!opts?.upsert);
              writes++;
              row.nyStep = Math.max(row.nyStep || 0, u.$max.nyStep);
              Object.assign(row, u.$set);
            },
          },
  };
  for (const args of [
    [12, entry, true],
    [22, entry, false],
    [22, 'start_param=ny2027_preview', true],
  ])
    await saveProgress(db, ...args, end);
  assert.equal(reads, 0);
  await saveProgress(db, 99, entry, true, end);
  assert.equal(writes, 0);
  await saveProgress(db, 22, entry, true, end);
  await saveProgress(db, 22, entry, true, {
    step: 1,
    changed: false,
    threads: false,
  });
  assert.deepEqual(row, { nyStep: 5, nyChanged: true, nyThreads: true });
});
test('concurrent requests use one aggregate; zero counts and percentages are readable', async () => {
  let runs = 0;
  const counts = {
    cover: 10,
    first: 8,
    second: 7,
    wish: 6,
    last: 4,
    threads: 1,
    changed: 2,
    sent: 11,
  };
  const db = {
    collection: () => ({
      aggregate: () => ({
        next: async () => {
          runs++;
          return counts;
        },
      }),
    }),
  };
  const [a, b] = await Promise.all([nyReport(db), nyReport(db)]);
  assert.equal(a, b);
  assert.equal(runs, 1);
  assert.match(a, /50,0%/);
  assert.match(a, /25,0%/);
  assert(!/NaN|Infinity/.test(formatNy({ ...counts, last: 0, first: 0 })));
});
