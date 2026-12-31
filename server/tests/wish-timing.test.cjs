const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalLead, proposalSlots, usableWindow, wishWindow } = require('../dist/wishTiming');
const minsk = time => new Date('2026-12-31T' + time + ':00+03:00');
const hours = (time, which = 'today') => {
  const now = minsk(time);
  const [windowStart, windowEnd] = wishWindow(which, now);
  const g = { windowStart, windowEnd };
  const slots = proposalSlots(g, proposalLead(g, now), 3, now);
  assert.equal(usableWindow(windowStart, windowEnd, now), slots.length > 0);
  assert(slots.every(at => +at > +now + 2 * 3600000 && at >= windowStart && at <= windowEnd));
  return slots.map(at => new Date(+at + 3*3600000).getUTCHours());
};
test('«Сегодня» сохраняет старые варианты днём и работает после 15:00 по Минску', () => {
  assert.deepEqual(hours('14:59'), [19]);
  assert.deepEqual(hours('15:00'), [19,20,21]);
  assert.deepEqual(hours('17:00'), [20,21,22]);
  assert.deepEqual(hours('18:30'), [21,22]);
  assert.deepEqual(hours('19:59'), [22]);
  assert.deepEqual(hours('20:00'), []);
  assert.deepEqual(hours('23:59'), []);
});
test('после закрытия сегодняшнего окна всегда доступно завтра, в том числе в конце года', () => {
  assert.deepEqual(hours('20:00','tomorrow'), [19]);
  assert.deepEqual(hours('23:59','tomorrow'), [20,21,22]);
  assert.deepEqual(hours('13:00','weekend'), [14,19,14]);
});
