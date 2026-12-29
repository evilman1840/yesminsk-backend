const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const port = Number(process.env.CHAT_TEST_PORT);

test('только владелец подтверждает точную фразу, словарь переживает перезагрузку и отмену', {skip: !port}, async t => {
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
  Object.assign(process.env, { ADMIN_TELEGRAM_IDS:'101,102', SUPPORT_OWNER_ID:'101', TELEGRAM_BOT_TOKEN:'test' });
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/phrases_' + process.pid);
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const calls = [];
  t.mock.method(global,'fetch',async (url, opts) => {
    calls.push({ method:url.split('/').pop(), ...JSON.parse(opts.body) });
    return {json:async()=>({ok:true})};
  });
  const {User} = require('../dist/models/User');
  const {reportStopWords, handleModerationCallback} = require('../dist/moderation');
  const {checkDirectStopWords: direct, checkStopWords: check} = require('../dist/stopWords');
  const {refreshPhrases} = require('../dist/phraseDictionary');
  const {replaceLearnedContexts} = require('../dist/safeContexts');
  const phrases = mongoose.model('SafePhrase');
  await phrases.init();
  await User.collection.insertOne({telegramId:123, firstName:'Тест'});
  const press = async (card, data, who=101) => {
    calls.length = 0;
    await handleModerationCallback({
      id:'test', data, from:{id:who},
      message:{ ...card, text:card.text.replace(/<\/?b>/g,''), message_id:7, chat:{type:'private',id:101} }
    });
    return calls.find(c=>c.method!=='answerCallbackQuery');
  };
  const phrase = 'политика обмена книг';
  const text = 'Какая политика обмена книг?';
  await reportStopWords(direct(text),'directChat',123,[text]);
  const notice = calls.find(c=>c.method==='sendMessage');
  assert.equal(notice.chat_id,101);
  assert.equal(calls.length,1);
  assert.equal(await press(notice,'phrase:pick',102),undefined);
  const options = await press(notice,'phrase:pick');
  const choice = options.reply_markup.inline_keyboard.flat().find(b=>b.text===phrase);
  assert.ok(choice);
  const preview = await press(options,choice.callback_data);
  assert.ok(preview.text.includes(phrase));
  assert.equal(await press(preview,'phrase:save',102),undefined);
  assert.equal(await press(notice,'phrase:save'),undefined);
  await press(preview,'phrase:cancel');
  assert.equal(await phrases.countDocuments(),0);
  assert.equal(direct(text).withheld,true);
  const confirmed = await press(await press(options,choice.callback_data),'phrase:save');
  assert.equal(await phrases.countDocuments(),1);
  assert.deepEqual(await phrases.findOne({},{_id:0}).lean(),{phrase});
  assert.equal(direct(text),null);
  assert.equal(check('ПОЛИТИКА   обмена книг!'),null);
  assert.equal(check('политика обмена книгами').level,'review');
  assert.equal(check('политика обмена книг, митинг').level,'ban');
  assert.equal(direct('политика обмена книг и митинг').withheld,true);
  assert.equal(direct('политика обмена книг и политика').withheld,true);
  replaceLearnedContexts([]);
  assert.equal(direct(text).withheld,true);
  await refreshPhrases();
  assert.equal(direct(text),null);
  const remove = confirmed.reply_markup.inline_keyboard[0][0].callback_data;
  await press(confirmed,remove,102);
  assert.equal(direct(text),null);
  await press(confirmed,remove);
  assert.equal(direct(text).withheld,true);
  assert.equal(await phrases.countDocuments(),0);
});
