const test = require('node:test');
const assert = require('node:assert/strict');
const { boardgameDraft, boardgameFits, canOfferBoardgameDraft, checkInAvailable } = require('../dist/wishPilotRules');
const now = new Date('2026-12-31T17:00:00+03:00');
const later = h => new Date(+now + h * 3600000);
const w = (telegramId, placeId, hrs = 5) => ({ telegramId, placeId, windowStart: now, windowEnd: later(hrs) });

test('черновик ведущего требует всех трёх добровольных открытых ответов', () => {
  const activities = ['Настольные игры'];
  const offers = ['Организовать сходку', 'Объяснить правила настольной игры'];
  assert.equal(canOfferBoardgameDraft(), false);
  assert.equal(canOfferBoardgameDraft({ offers }), false);
  assert.equal(canOfferBoardgameDraft({ activities, offers: offers.slice(0,1) }), false);
  assert.equal(canOfferBoardgameDraft({ activities, offers }), true);
});
test('одно время на одну площадку по уникальным людям, без дубликатов, без прошедшего', () => {
  const draft = boardgameDraft([w(1,'x'), w(1,'x'), w(1,'x'), w(2,'y'), w(3,'y'), w(4)], now);
  assert.deepEqual(draft, { at: later(3), placeId: 'y' });
  assert.equal(boardgameDraft([w(1, 'x', 1)], now), undefined);
  assert.equal(boardgameDraft([], now), undefined);
});
test('статус и желание не теряют ограничения по времени, теме и месту', () => {
  const ev = { dateTime: later(1), placeId: 'x' };
  const status = { want: 'в настолки', expiresAt: later(2) };
  assert.equal(boardgameFits(ev, [], status, now), true);
  assert.equal(boardgameFits(ev, [], { ...status, want: 'на квиз' }, now), false);
  assert.equal(boardgameFits(ev, [], { ...status, expiresAt: now }, now), false);
  assert.equal(boardgameFits(ev, [w(1,'y')], undefined, now), false);
  assert.equal(boardgameFits(ev, [w(1,'x')], undefined, now), true);
  assert.equal(boardgameFits(ev, [w(1,'x')], status, later(1)), false);
});
test('спрашиваем об участии только после окончания и не дольше недели', () => {
  assert.equal(checkInAvailable(now, 90, later(1)), false);
  assert.equal(checkInAvailable(now, 90, later(1.5)), true);
  assert.equal(checkInAvailable(now, 90, later(24*8)), false);
});
