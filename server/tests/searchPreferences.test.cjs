const test = require('node:test');
const assert = require('node:assert/strict');
const { searchPreferenceRules, theirPreferencesAllow } = require('../dist/preferences');
const me = { preferredGender: 'female', preferredAgeRange: { min: 24, max: 37 } };
const gender = { gender: 'female' };
const age = { age: { $gte: 24, $lte: 37 } };
const find = overrides => searchPreferenceRules({ myPrefs: '1', ...overrides }, me);

test('manual gender overrides just the profile gender, including explicit all', () => {
  assert.deepEqual(find({}), [gender, age]);
  assert.deepEqual(find({ gender: 'male' }), [{gender:'male'}, age]);
  assert.deepEqual(find({ gender: 'all' }), [age]);
});
test('manual age buckets replace exact profile range and can be cleared independently', () => {
  assert.deepEqual(find({ ages: 'all' }), [gender]);
  assert.deepEqual(find({ ages: '36-50,50+' }), [gender, {$or:[
    {age:{$gte:36,$lte:50}}, {age:{$gte:51,$lte:200}}
  ]}]);
  assert.deepEqual(find({ gender:'all', ages:'all' }), []);
  assert.deepEqual(find({ ages: 'invalid' }), [gender, age]);
});
test('old clients can opt out, default ranges stay unlimited, other people keep their boundaries', () => {
  assert.deepEqual(searchPreferenceRules({}, me), []);
  for (const max of [45,99]) assert.deepEqual(searchPreferenceRules({myPrefs:'1'}, {preferredAgeRange:{min:18,max}}), []);
  const [genderRule, ageRule] = theirPreferencesAllow({ gender:'male', age:33 });
  assert.deepEqual(genderRule.preferredGender.$in, ['all','male',null]);
  assert.equal(ageRule.$or.at(-1)['preferredAgeRange.max'].$gte, 33);
});
