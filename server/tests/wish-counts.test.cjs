const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wishWindowCounts } = require('../dist/wishCounts');
const coffee = { kind: 'coffee', sport: null, timeWindow: 'today' };
const visible = new Set([12, 13]);
test('counts people once across places, excludes self and hidden users, returns only totals', () => {
  assert.deepEqual(wishWindowCounts([
    { ...coffee, placeId: 'a', userIds: [11, 12, 14] },
    { ...coffee, placeId: 'b', userIds: [12, 13] },
    { ...coffee, timeWindow: 'week', userIds: [12] },
    { ...coffee, timeWindow: 'weekend', userIds: [11] }
  ], visible), [{ ...coffee, count: 2 }, { ...coffee, timeWindow: 'week', count: 1 }]);
});
test('keeps sports separate and omits sensitive and free-text wishes', () => {
  const rows = ['tennis', 'football'].map(sport => ({ ...coffee, kind: 'sport', sport }));
  assert.deepEqual(wishWindowCounts([...rows, { ...coffee, kind: 'support' }, { ...coffee, kind: 'custom' }]
    .map(row => ({ ...row, userIds: [12] })), visible), rows.map(row => ({ ...row, count: 1 })));
});
