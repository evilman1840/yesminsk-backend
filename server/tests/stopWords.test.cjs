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
  for (const text of ['революция', 'революционный призыв',
    'Революционная улица, 9А. Революция', 'революция на Революционной улице']) {
    assert.deepEqual(checkStopWords(text), { level: 'review', matches: ['революц'] }, text);
  }
  assert.deepEqual(checkStopWords('митинг на ул. Революционной'), { level: 'ban', matches: ['митинг'] });
  assert.equal(checkStopWords('Революционная', '9 человек')?.level, 'review');
});

test('адреса и названия районов не вызывают даже предупреждения', () => {
  for (const text of ['В Красномысленском переулке', 'в Беломорской', 'В Красном Бору',
    'в Красном Боре', 'ул. Марш. Лосика, 5', 'Марш.Лосика', 'Встречаемся на Революционной',
    'площадь Свободы', 'улица Маршала Лосика', 'маршрут по городу']) {
    assert.equal(checkStopWords(text), null, text);
  }
});

test('спорные фразы отправляются на проверку, явное нарушение имеет приоритет', () => {
  for (const text of ['Выходим на улицу Немига', 'Выйдем на улицу после кино', 'Все на улицу!',
    'В белом', 'дресс-код в красном', 'флешмоб', 'в знак поддержки', 'революционная идея']) {
    assert.equal(checkStopWords(text)?.level, 'review', text);
    assert.equal(checkStopWords(text, 'митинг')?.level, 'ban', text);
  }
  for (const text of ['марш протеста', 'митинг в Красном Бору', 'пикет на Революционной',
    'ул. Марш. Лосика, 5. Митинг', 'выходим на улицу на м.и.т.и.н.г']) {
    assert.equal(checkStopWords(text)?.level, 'ban', text);
  }
});

test('бот отправляет спорный текст администратору, одобрение не меняет базу', async t => {
  t.mock.method(global, 'fetch', async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return { json: async () => ({ ok: true }) };
  });
  const sent = [];
  const previous = process.env.ADMIN_TELEGRAM_IDS;
  process.env.ADMIN_TELEGRAM_IDS = '123';
  t.after(() => {
    if (previous === undefined) delete process.env.ADMIN_TELEGRAM_IDS;
    else process.env.ADMIN_TELEGRAM_IDS = previous;
  });
  const { User } = require('../dist/models/User');
  const { Event } = require('../dist/models/Event');
  const { reportStopWords, handleModerationCallback, Report } = require('../dist/moderation');
  t.mock.method(User, 'findOne', () => ({ lean: async () => ({ firstName: 'Тест' }) }));
  for (const model of [User, Event, Report]) {
    for (const method of ['updateOne', 'updateMany']) {
      t.mock.method(model, method, () => assert.fail('Неожиданная запись в базу'));
    }
  }
  const text = 'Выйдем на улицу после кино';
  await reportStopWords(checkStopWords(text), 'eventEdit', 456, [text], 'abcdef123456789012345678');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, 123);
  assert.match(sent[0].text, /Выйдем на улицу после кино/);
  const buttons = sent[0].reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(b => b.callback_data.split(':')[0]), ['delev', 'ban', 'swreviewok', 'phrase']);
  await handleModerationCallback({ from: { id: 123 }, data: buttons[2].callback_data, id: 'test' });
  assert.match(sent[1].text, /Проверено/);
});

test('санкции требуют проверки, предупреждение бота не вызывает повторный бан', () => {
  const { AUTO_BAN_NOTICE, stopDetails } = require('../dist/stopWords');
  const { catalog } = require('../dist/i18n/catalog');
  for (const word of ['санкции', 'санкционка', 'санкциями']) {
    assert.deepEqual(checkStopWords(word), { level: 'review', matches: [word] });
  }
  for (const notice of [AUTO_BAN_NOTICE, catalog[AUTO_BAN_NOTICE]]) {
    assert.ok(notice);
    assert.equal(checkStopWords('Мне пришло «' + notice.replace(/ /g, '\n') + '»'), null);
    assert.equal(checkStopWords(notice.slice(3)), null);
    assert.deepEqual(checkStopWords(notice + ' Митинг'), { level: 'ban', matches: ['митинг'] });
  }
  const text = 'О митингах, протестах и политике';
  assert.deepEqual(stopDetails(require('../dist/stopWords').checkDirectStopWords(text), ['другое поле', text]), {
    words: ['митингах', 'протестах', 'политике'], text
  });
});

test('жёлтые правила и пересечения с красными', () => {
  for (const text of ['задержан', 'политика', 'политический', 'куропатки',
    'революция', 'шествие', 'выборы', 'на выборах', 'сбор подписей',
    'акция памяти', 'прайс на услуги', 'прайс услуг', 'протест', 'в знак протеста', 'выразить протест',
    'Лукашенко', 'Тихановская', 'Бабарико', 'Цепкало', 'Латушко', 'Статкевич', 'Навальный', 'Путин', 'Зеленский']) {
    assert.equal(checkStopWords(text)?.level, 'review', text);
  }
  for (const text of ['маршрут за город', 'маршрут против ветра', 'протестировать игру']) {
    assert.equal(checkStopWords(text), null, text);
  }
  for (const text of ['марш за мир', 'акция протеста', 'митинг и политика', 'прайс на интим', 'прайс встреч']) {
    assert.equal(checkStopWords(text)?.level, 'ban', text);
  }
});

test('личка отделяет политику от бытовых совпадений и коммерческих нарушений', () => {
  const { checkDirectStopWords: direct, AUTO_BAN_NOTICE } = require('../dist/stopWords');
  for (const text of ['м.и.т.и.н.г', 'митинг', 'пикет', 'политика', 'акция протеста', 'выборы', 'БЧБ', 'Путин', 'протест', 'санкции']) {
    assert.equal(direct(text)?.level, 'review', text);
    assert.equal(direct(text)?.withheld, true, text);
  }
  for (const text of ['эскорт', 'митинг и ищу спонсора', 'протест, секс за деньги']) {
    assert.equal(direct(text)?.level, 'ban', text);
  }
  assert.equal(direct('Поезд задержан')?.withheld, undefined);
  assert.equal(direct(AUTO_BAN_NOTICE), null);
  assert.equal(direct('Встречаемся на Революционной'), null);
});

test('бытовой контекст пропускается без проверки и в личке, и в общих полях', () => {
  const { checkDirectStopWords } = require('../dist/stopWords');
  for (const text of [
    'Какая политика возврата билетов?', 'Уточни политику возврата билета', 'О ПОЛИТИКЕ   КОНФИДЕНЦИАЛЬНОСТИ',
    'Ценовая политика', 'Техническая революция', 'Революция в кино', 'Внутренний протест', 'Протест организма',
    'Выборы старосты', 'На выборах капитана команды', 'штрафные санкции', 'Санкции за отмену бронирования',
    'Мой поезд задержан', 'Рейс задержан', 'Задержан самолёт', 'Праздничное шествие', 'карнавальное шествие',
    'Свадебный марш', 'марш Мендельсона', 'демонстрация экрана', 'демонстрацию фильма', 'рисовать плакаты',
    'плакат любимой группы', 'Акция в магазине', 'скидочная акция', 'Сбор подписчиков в Threads'
  ]) {
    assert.equal(checkStopWords(text), null, text);
    assert.equal(checkDirectStopWords(text), null, text);
  }
});

test('исключение локально, опасные сочетания не исчезают и поля не склеиваются', () => {
  const { checkDirectStopWords, stopDetails } = require('../dist/stopWords');
  const text = 'Политика возврата билетов, потом митинг и протест';
  assert.equal(checkStopWords(text).level, 'ban');
  const hit = checkDirectStopWords(text);
  assert.equal(hit.withheld, true);
  assert.deepEqual(stopDetails(hit,[text]), {words:['митинг','протест'],text});
  assert.equal(checkDirectStopWords('политика возврата билетов и политика').withheld, true);
  assert.equal(checkDirectStopWords('политика возвратанесуществующего').withheld, true);
  assert.equal(checkStopWords('политика', 'возврата билетов').level, 'review');
  assert.equal(checkStopWords('честные выборы старосты').level,'ban');
  assert.equal(checkStopWords('марш Мендельсона и эскорт').level,'ban');
});

test('предложения не включают широкие или уже разрешённые совпадения', () => {
  const { phraseSuggestions, learnablePhrase } = require('../dist/stopWords');
  for (const phrase of ['протест','политика','какая политика','политика и протест','митинг клуба','шествие 2026','протест .*','политика обмена книг в']) {
    assert.equal(learnablePhrase(phrase), false, phrase);
  }
  assert.deepEqual(phraseSuggestions('Политика возврата билетов и митинг'), []);
  assert.ok(phraseSuggestions('Какова политика обмена книг?').includes('политика обмена книг'));
});
