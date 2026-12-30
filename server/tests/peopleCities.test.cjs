const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cityIds, peopleCityFilter, visitsCity } = require('../dist/peopleCities');

test('Можно убрать все поездки, повтор города не создаёт вторую отметку', () => {
  assert.deepEqual(cityIds([], 5), []);
  assert.deepEqual(cityIds(['minsk', 'baranovichi', 'minsk'], 5), ['minsk', 'baranovichi']);
});

test('Частые поездки и поиск принимают только города справочника', () => {
  for (const bad of [null, {}, 123, 'geo:53_27', 'город', '']) {
    assert.equal(cityIds([bad], 5), null);
  }
  assert.equal(cityIds(Array(6).fill('minsk'), 5), null);
  assert.equal(peopleCityFilter(Array(11).fill('minsk').join(',')), null);
  assert.equal(peopleCityFilter('nesvizh,unknown'), null);
});

test('Поиск включает жителей и приезжающих, старые анкеты без города относятся к Минску', () => {
  assert.deepEqual(peopleCityFilter('nesvizh,baranovichi'), { $or: [
    {cityId: {$in: ['nesvizh','baranovichi']}},
    {frequentCityIds: {$in: ['nesvizh','baranovichi']}}
  ]});
  assert.deepEqual(peopleCityFilter('minsk').$or[0].cityId.$in, ['minsk', '', null]);
  assert.equal(visitsCity({frequentCityIds: ['minsk']}, 'minsk'), true);
  assert.equal(visitsCity({frequentCityIds: ['minsk']}, 'brest'), false);
  assert.equal(visitsCity({}, 'minsk'), false);
});

const {waveMessage, notifyWave} = require('../dist/cityWave');
const from = { firstName: 'Аня', age: 27, cityId: 'nesvizh', cityName: 'Несвиж', frequentCityIds: ['minsk'] };

test('Новый привет, повтор, местный житель и поездки', () => {
  const first = waveMessage(from, 'minsk', '', true);
  assert.match(first, /из другого города/);
  assert.match(first, /Аня, 27/);
  assert.match(first, /Несвиж/);
  assert.match(first, /Часто бывает/);
  assert.match(first, /Теперь в ГУЛЯЙ/);
  assert.doesNotMatch(waveMessage(from, 'brest', '', false), /Часто бывает|Теперь в ГУЛЯЙ/);
  assert.doesNotMatch(waveMessage(from, 'nesvizh', '', true), /другого города|Часто бывает|Теперь в ГУЛЯЙ/);
  assert.doesNotMatch(waveMessage({firstName:'Аня'}, 'minsk', '', true), /другого города/);
  assert.match(waveMessage(from, 'brest', 'после <игры>', false), /после &lt;игры&gt;/);
});

test('Одно пояснение на двоих отправителей и повтор после сбоя доставки', async t => {
  const {User} = require('../dist/models/User');
  const notify = require('../dist/utils/telegramNotify');
  let intro = false;
  t.mock.method(User, 'updateOne', async (_, patch) => {
    const next = !!patch.$set;
    const modifiedCount = Number(intro !== next);
    intro = next;
    return {modifiedCount};
  });
  const messages = [];
  t.mock.method(notify,'sendTelegramMessage', async (_, html) => {
    messages.push(html);
    return messages.length > 1;
  });
  const send = () => notifyWave(from, {telegramId: 123,cityId:'minsk'}, '');
  await send();
  await Promise.all([send(), send()]);
  assert.deepEqual(messages.map(x=>x.includes('Теперь в ГУЛЯЙ')), [true,true,false]);
});

test('Поиск по городам учитывает только явный выбор за пределами своего города', () => {
  const {citySearchScope} = require('../dist/peopleCities');
  const q = {surface:'people', applyCities:'1', scope:'all'};
  assert.equal(citySearchScope(q,'minsk'), 'all');
  assert.equal(citySearchScope({...q,peopleCities:'minsk,nesvizh'},'minsk'), 'selected');
  for (const patch of [{surface:'map'}, {applyCities:undefined}, {offset:'30'}, {scope:'city'}, {peopleCities:'minsk'}, {peopleCities:'invalid'}]) {
    assert.equal(citySearchScope({...q,...patch},'minsk'), undefined);
  }
});

test('Добавление города в анкету не повторяется при сохранении других настроек', () => {
  const {addedVisit} = require('../dist/peopleCities');
  assert.equal(addedVisit(undefined,['minsk'],'nesvizh'),true);
  assert.equal(addedVisit(['minsk'],['minsk'],'nesvizh'),false);
  assert.equal(addedVisit(['minsk'],[],'nesvizh'),false);
  assert.equal(addedVisit(undefined,['nesvizh'],'nesvizh'),false);
});
