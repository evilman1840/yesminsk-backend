const test = require('node:test');
const assert = require('node:assert/strict');
const { plusSearchInput, selectIntroductions, searchConditions } = require('../dist/plusSearch');

const now = Date.parse('2026-12-30T12:00Z');
const me = { telegramId: 1, cityId: 'brest', goals: ['boardgames'] };
const user = (telegramId, bio = '', q = {}) => ({ telegramId, bio, questionnaire: { version: 1, ...q } });
const search = (pool, filters = {}, viewer = me, wishes = [], seen = []) =>
  selectIntroductions(viewer, pool, wishes, new Set(seen), plusSearchInput.parse(filters), now);
const ids = result => result.cards.map(c => c.telegramId);

test('only allowlisted search keys and explicit viewer preferences', () => {
  for (const input of [{ activity: 'serious' }, { group: { $ne: null } }, { seen: '1' }, { telegramId: 9 }, { cityId: 'minsk' }]) {
    assert.equal(plusSearchInput.safeParse(input).success, false);
  }
  const filters = searchConditions({ ...me, preferredGender: 'male', preferredAgeRange: { min: 30, max: 45 } }, now);
  assert.deepEqual(filters.slice(0, 4), [{ gender: 'male' }, { age: { $gte: 30, $lte: 45 } }, { cityId: 'brest' },
    { lastActiveAt: { $gte: new Date(now - 7 * 86400000) } }]);
  assert.equal(filters[4].skipped.$not.$elemMatch.telegramId, me.telegramId);
});

test('exact activities, Russian inflections and synonyms, no assumption from broad goals', () => {
  const pool = [
    { ...user(2), goals: ['sport','cafe_bar'] }, user(3, 'Играю в пинг-понг'),
    user(4, 'Не люблю сквош'), user(5, 'Играем в настольный теннис!'),
    user(6, 'Бариста, большой теннис'), user(7, 'С друзьями в бар'), user(8, 'Увлекаюсь сквошем'),
    user(9, '', { activities: ['Настольные игры'] })
  ];
  assert.deepEqual(ids(search(pool, { activity: 'tabletennis' })).sort(), [3, 5]);
  assert.deepEqual(ids(search(pool, { activity: 'squash' })), [8]);
  assert.deepEqual(ids(search(pool, { activity: 'bar' })), [7]);
  assert.deepEqual(ids(search(pool, { activity: 'boardgames' })), [9]);
  assert.deepEqual(ids(search(pool)), [9]);
  assert.deepEqual(ids(search(pool, {}, me, [{ kind: 'sport', sport: 'squash' }])).slice(0, 1), [8]);
});

test('company flexibility and returns each require explicit opt-in, exact time mandatory', () => {
  const evening = { activities: ['Настольные игры'], availability: ['В будни вечером'] };
  const pool = [user(2, '', evening), user(3, '', { ...evening, companySizes: ['Размер компании не важен'] }),
    user(4, '', { ...evening, companySizes: ['Вдвоём'] }),
    user(5, '', { ...evening, availability: ['У меня плавающий график'], companySizes: ['Вдвоём'] })];
  const apply = filters => search(pool, { group: 'duo', time: 'evenings', ...filters }, me, [], [4]);
  assert.deepEqual(apply({}), { cards: [], count: 0, flexCount: 1, seenCount: 1 });
  assert.deepEqual(ids(apply({ seen: true })), [4]);
  assert.deepEqual(ids(apply({ flexible: true })), [3]);
  assert.equal(apply({ seen: true }).cards[0].previous, true);
});

test('reasons use public facts only, no raw text, hidden preferences or caller in results', () => {
  const p = {
    ...user(2, 'приватный текст', { activities: ['Настольные игры'], offers: ['Объяснить правила настольной игры'],
      personal: { alcohol: { visible: false, values: ['Хочу встречи без алкоголя'] } } }),
    openToSerious: true, openToCasual: true
  };
  const result = search([me, p]);
  assert.deepEqual(ids(result), [2]);
  assert.match(result.cards[0].why, /объяснить правила/);
  assert.doesNotMatch(JSON.stringify(result), /приватный|алкоголя|Casual|Serious/);
  assert.deepEqual(result, search([{...p, openToSerious: false, openToCasual: false}]));
  assert.equal(search([user(2, '', { personal: { humour: { visible: false, values: ['сквош'] } } })], { activity: 'squash' }).count, 0);
});

test('numbers before applying filters include all matches, cards capped at three and stable', () => {
  const pool = Array.from({length: 8}, (_, i) => user(i+2, 'настолки'));
  const all = search(pool);
  assert.equal(all.count, 8);
  assert.equal(all.cards.length, 3);
  assert.deepEqual(search(pool, { countOnly: true }), { ...all, cards: [] });
  assert.deepEqual(search(pool.reverse()), all);
});
