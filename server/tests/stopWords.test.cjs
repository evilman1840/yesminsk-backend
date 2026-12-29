const test = require('node:test');
const assert = require('node:assert/strict');
const { checkStopWords } = require('../dist/stopWords');

test('адрес концерта при создании и повторном редактировании', () => {
  for (const description of ['Вечер альтернативного рока', 'Начало в 19:00']) {
    assert.equal(checkStopWords('Музыкальный концерт', description, 'Революционная улица, 9А', 'other'), null);
  }
});

test('варианты записи адреса в месте встречи и описании', () => {
  for (const text of ['ул. Революционная', 'ул.Революционная, 9', 'УЛИЦА РЕВОЛЮЦИОННАЯ',
    'На Революционной улице', 'по ул. Революционной', 'Революционная, 9А',
    'Встречаемся на Революционной 9', 'Революционная ул., д. 9']) {
    assert.equal(checkStopWords(text), null, text);
  }
});

test('исключение касается только адреса', () => {
  for (const text of ['революция', 'революционный призыв', 'революционная идея',
    'Революционная улица, 9А. Революция', 'революционная идея на Революционной улице']) {
    assert.deepEqual(checkStopWords(text), { level: 'ban', matches: ['революц'] }, text);
  }
  assert.deepEqual(checkStopWords('митинг на ул. Революционной'), { level: 'ban', matches: ['митинг'] });
  assert.equal(checkStopWords('Революционная', '9 человек')?.level, 'ban');
});
