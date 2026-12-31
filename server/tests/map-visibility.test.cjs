const test = require('node:test');
const assert = require('node:assert/strict');
const { shownPoint, metersBetween, publicMarkerFields, hasPublicMarker } = require('../dist/utils/userLocation');

const person = { telegramId: 321, cityId: 'minsk', isProfileActive: true,
  locationExact: { coordinates: [27.64, 53.94] }, locationFuzzy: { coordinates: [27.65, 53.95] } };
const viewer = { cityId: 'minsk', locationExact: { coordinates: [27.62, 53.91] } };

test('скрытая метка, прежняя невидимка и инкогнито исключают координаты и расстояние', () => {
  for (const fields of [
    { mapHidden: true }, { isProfileActive: false }, { isProfileActive: false, mapHidden: false },
    { plusPreview: { hidden: true }, mapHidden: false }, { plusPreview: { hidden: true }, mapHidden: true }
  ]) {
    const p = { ...person, ...fields };
    assert.equal(hasPublicMarker(p), false);
    assert.deepEqual(publicMarkerFields(viewer, p), {});
    assert.equal(metersBetween(viewer, p), null);
    assert.equal(shownPoint(p), null);
    assert.deepEqual(shownPoint(p, true), person.locationFuzzy.coordinates);
  }
});

test('без настройки видимая анкета сохраняет только смещённую точку, скрытие собственной метки не скрывает чужие', () => {
  const fields = publicMarkerFields({ ...viewer, mapHidden: true }, person);
  assert.deepEqual(fields.coordinates, [53.95, 27.65]);
  assert.ok(fields.distanceMeters > 0);
});

test('выход из инкогнито не отменяет скрытие метки и прежнюю невидимку', () => {
  const profile = { ...person, plusPreview: { hidden: false } };
  assert.deepEqual(publicMarkerFields(viewer, { ...profile, mapHidden: true }), {});
  assert.deepEqual(publicMarkerFields(viewer, { ...profile, isProfileActive: false }), {});
});
