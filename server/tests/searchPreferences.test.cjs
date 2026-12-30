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
  assert.deepEqual(find({ ages: '36-49,50+' }), [gender, {$or:[
    {age:{$gte:36,$lte:49}}, {age:{$gte:50,$lte:99}}
  ]}]);
  assert.deepEqual(find({ gender:'all', ages:'all' }), []);
  assert.deepEqual(find({ ages: 'invalid' }), [gender, age]);
});
test('old clients can opt out, default ranges stay unlimited, other people keep their boundaries', () => {
  assert.deepEqual(searchPreferenceRules({}, me), []);
  assert.deepEqual(searchPreferenceRules({myPrefs:'1'}, {preferredAgeRange:{min:18,max:99}}), []);
  const [genderRule, ageRule] = theirPreferencesAllow({ gender:'male', age:33 });
  assert.deepEqual(genderRule.preferredGender.$in, ['all','male',null]);
  assert.equal(ageRule.$or.at(-1)['preferredAgeRange.max'].$gte, 33);
});

test('saved 18–45 applies in both directions and old clients retain their original bucket',()=>{
  const { preferencesAllow } = require('../dist/preferences');
  const profile={preferredAgeRange:{min:18,max:45}};
  assert.deepEqual(searchPreferenceRules({myPrefs:'1'},profile),[{age:{$gte:18,$lte:45}}]);
  assert.equal(preferencesAllow(profile,{age:45}),true);
  assert.equal(preferencesAllow(profile,{age:46}),false);
  assert.deepEqual(find({ages:'36-50'}),[gender,{$or:[{age:{$gte:36,$lte:50}}]}]);
});
test('personal age must be a whole number between 18 and 99',()=>{
  const { validProfileAge } = require('../dist/preferences');
  for(const age of [18,'50',99]) assert.equal(validProfileAge(age),true);
  for(const age of [17,45.5,100,2020,'',null,[25]]) assert.equal(validProfileAge(age),false);
});
