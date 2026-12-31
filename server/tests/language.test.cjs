const test = require('node:test');
const assert = require('node:assert/strict');
const { telegramText, translatedPayload, telegramFetch, sender } = require('../dist/i18n/telegram');
const { User } = require('../dist/models/User');
const { parseAnnouncement, newsEditions } = require('../dist/news');
const { catalog } = require('../dist/i18n/catalog');

test('messages preserve names, meeting titles, bodies and callback data', () => {
  const b = {text:'💬 <b>Алёна &amp; Лев</b> пишет в чате сходки «Кофе»:\n«Открыть чат»',
    reply_markup:{inline_keyboard:[[{text:'Открыть чат',callback_data:'чат:9'}]]}};
  const out = translatedPayload(b);
  assert.equal(out.text, '💬 <b>Алёна &amp; Лев</b> піша ў чаце сустрэчы «Кофе»:\n«Открыть чат»');
  assert.deepEqual(out.reply_markup.inline_keyboard[0][0], {text:'Адкрыць чат', callback_data:'чат:9'});
  assert.equal(b.reply_markup.inline_keyboard[0][0].text,'Открыть чат');
  assert.equal(telegramText('💬 <b>Иван</b> пишет тебе в ГУЛЯЙ!'),'💬 <b>Иван</b> піша табе ў ГУЛЯЙ!');
  assert.equal(telegramText('⏰ <b>Напоминаем о сходке</b>\n🕒 среда, 30 декабря, 18:30\n👥 Идут: 2'),
    '⏰ <b>Нагадваем пра сустрэчу</b>\n🕒 серада, 30 снежня, 18:30\n👥 Ідуць: 2');
  assert.match(telegramText('👋 <b>Сегодня с тобой хотят пообщаться ещё 22 человека</b>'), /22 чалавекі/);
});

function admins(t, ids, owner) {
  const prior = process.env;
  process.env = {...prior, ADMIN_TELEGRAM_IDS:ids, SUPPORT_OWNER_ID:owner};
  t.after(()=>{process.env=prior});
}
test('only the authorized owner sees the switch, ambiguous configuration fails closed',t=>{
  const {languageSettings} = require('../dist/i18n/access');
  admins(t,'1,2','1');
  assert.deepEqual(languageSettings(1),{languageAvailable:true,language:'ru'});
  assert.equal(languageSettings(1,'be').language,'be');
  for(const id of [0,2,3])assert.deepEqual(languageSettings(id,'be'),{languageAvailable:false,language:'ru'});
  process.env.SUPPORT_OWNER_ID='3';
  assert.equal(languageSettings(3,'be').languageAvailable,false);
  delete process.env.SUPPORT_OWNER_ID;
  assert.equal(languageSettings(1,'be').languageAvailable,false);
  process.env.ADMIN_TELEGRAM_IDS='2';
  assert.equal(languageSettings(2,'be').languageAvailable,true);
});
test('Telegram locale and stored preferences cannot enable a second admin or a member',async t=>{
  admins(t,'1,2','1');
  const accounts = {1:{language:'be'},2:{language:'be'},3:{language:'be'}};
  t.mock.method(User,'findOne',({telegramId})=>({select:()=>({lean:async()=>accounts[telegramId]})}));
  t.mock.method(global,'fetch',async (_,init)=>JSON.parse(init.body).text);
  const send = id=>telegramFetch('https://example.invalid/sendMessage',{body:JSON.stringify({chat_id:id,text:'Открыть чат'})});
  const result = await Promise.all([1,2,3,4].map(id=>sender.run({id,language_code:'be'},()=>send(id))));
  assert.deepEqual(result,['Адкрыць чат','Открыть чат','Открыть чат','Открыть чат']);
  accounts[1].language='ru';
  assert.equal(await send(1),'Открыть чат');
});

test('news and announcements have a single item with optional second edition',()=>{
  assert.deepEqual(newsEditions('Привет'),{text:'Привет'});
  assert.equal(newsEditions('Привет\n/be\nВітаю').be.text,'Вітаю');
  assert.equal(newsEditions('Привет\n/be'),null);
  const news = parseAnnouncement('/announce feed 2\nЛюди\nПривет\nТекст\n/be\nЛюдзі\nВітаю\nТэкст');
  assert.equal(news.text,'Текст');
  assert.equal(news.be.title,'Людзі');
  assert.equal(news.be.text,'Тэкст');
});
test('translations preserve numbered slots',()=>{
  const slots=s=>(s.match(/\{\d+\}/g)||[]).sort();
  for(const [ru,be] of Object.entries(catalog)) assert.deepEqual(slots(ru),slots(be),ru);
});
test('nearby and interest invitations translate the nested city, count and reason',()=>{
  assert.equal(telegramText('📍 Может, тебя заинтересует: в Бресте собирают новую сходку'),
    '📍 Цябе можа зацікавіць: у Брэсце арганізуюць новую сустрэчу');
  assert.equal(telegramText('👥 Идут: 2 · осталось 3 места'),'👥 Ідуць: 2 · вольных месцаў: 3');
  assert.equal(telegramText('<i>🙋 Совпало с твоим «Хочу»</i>'),'<i>🙋 Супала з тваім «Хачу»</i>');
});

test('Belarusian time suggestions use the same Minsk date as the Russian examples',()=>{
  const {parseRuTime} = require('../dist/utils/parseRuTime');
  const now = new Date('2026-12-29T08:00:00Z');
  for (const [be,ru] of [['пятніца 19:00','пятница 19:00'], ['заўтра ў 18:30','завтра в 18:30'],
    ['у суботу а 7 вечара','в субботу в 7 вечера'], ['12 лютага ў 19','12 февраля в 19']]) {
    assert.ok(parseRuTime(be,now).at);
    assert.deepEqual(parseRuTime(be,now),parseRuTime(ru,now));
  }
});

test('multi-line notices preserve names and leave the original title intact',()=>{
  assert.equal(telegramText('🤝 <b>Вы на связи!</b>\n\nВы и <b>Анна</b> оба хотите пообщаться. Можно написать прямо сейчас!'),
    '🤝 <b>Вы на сувязі!</b>\n\nВы і <b>Анна</b> хочаце камунікаваць. Можна напісаць ужо зараз!');
  assert.equal(telegramText('🕒 <b>Время сходки изменилось!</b>\n\n«Открыть чат» теперь пройдёт <b>19:00</b>.'),
    '🕒 <b>Час сустрэчы змяніўся!</b>\n\n«Открыть чат» адбудзецца <b>19:00</b>.');
  assert.match(telegramText('🕒 Когда тебе удобно погулять? Напиши день и время, например:\n• пятница 19:00'),/Калі табе зручна .*пятніца 19:00/s);
});
test('photo uploads localize only the caption for the recipient',async t=>{
  admins(t,'42','42');
  t.mock.method(User,'findOne',()=>({select:()=>({lean:async()=>({language:'be'})})}));
  t.mock.method(global,'fetch',async (_,init)=>init.body);
  const form=new FormData();
  form.set('chat_id','42');
  form.set('photo',new Blob(['abc']),'test.png');
  form.set('caption','🗺 <b>Открытка «Минск» готова!</b>');
  const out=await telegramFetch('https://example.invalid/sendPhoto',{body:form});
  assert.equal(out.get('caption'),'🗺 <b>Паштоўка «Мінск» гатовая!</b>');
  assert.equal(out.get('photo').name,'test.png');
  assert.equal(await out.get('photo').text(),'abc');
  assert.match(form.get('caption'),/Минск/);
});
test('a standard wish and time window are localized without touching custom wishes',()=>{
  const {WISH_TEXTS} = require('../dist/texts');
  assert.match(telegramText(WISH_TEXTS.matchOne(5,'на кофе','на выходных')), /на каву на выхадных!/);
  assert.match(telegramText(WISH_TEXTS.kindMeetup('погулять','В кино','19:00','Лес')), /Табе хацелася шпацыр, і якраз арганізавалі сустрэчу!.*<b>В кино<\/b>/s);
  assert.match(telegramText(WISH_TEXTS.kindMeetup('собрать пазл','Название','19:00','Лес')), /собрать пазл/);
});
test('quoted duel titles are translated in real invitation templates',()=>{
  const {DUEL_TEXTS} = require('../dist/texts');
  assert.match(telegramText(DUEL_TEXTS.invite('Ян','«Морской бой»')), /«Марскі бой»/);
  assert.match(telegramText(DUEL_TEXTS.invite('Ян','«Крестики-Нолики»')), /«Крыжыкі-Нулікі»/);
});

test('one language reviewer has no admin or support privileges and may switch back to Russian',async t=>{
  const {refreshLanguagePreview,languageSettings,canUseBelarusian}=require('../dist/i18n/access');
  const {owner,isAdmin}=require('../dist/adminAccess');
  const {canPreview}=require('../dist/supportStore');
  const {prefersBelarusian}=require('../dist/i18n/telegram');
  admins(t,'1,2','1');
  let slot={telegramId:42};
  const db={collection:name=>{
    assert.equal(name,'belarusian_preview');
    return {findOne:async filter=>{assert.deepEqual(filter,{_id:'reviewer'});return slot},updateOne:async()=>({})};
  }};
  t.after(async()=>{slot=null;await refreshLanguagePreview(db)});
  await refreshLanguagePreview(db);
  assert.equal(owner(),1);
  assert.equal(isAdmin(42),false);
  assert.equal(canPreview(42),false);
  assert.equal(canPreview(1),true);
  assert.deepEqual([1,2,3,42,43].map(canUseBelarusian),[true,false,false,true,false]);
  assert.deepEqual(languageSettings(42),{languageAvailable:true,language:'be'});
  assert.equal(languageSettings(1).language,'ru');
  const account={};
  t.mock.method(User,'findOne',({telegramId})=>({select:()=>({lean:async()=>telegramId===42?account:null})}));
  for(const lang of [undefined,'ru','be','ru']){
    account.language=lang;
    await refreshLanguagePreview(db);
    assert.equal(languageSettings(42,lang).language,lang??'be');
    assert.equal(await prefersBelarusian(42),lang!=='ru');
    assert.equal(await prefersBelarusian(43),false);
  }
  for(const telegramId of [2,'42',0,-1,1.5,undefined]){
    slot={telegramId};
    await refreshLanguagePreview(db);
    assert.equal(canUseBelarusian(42),false);
    assert.equal(canUseBelarusian(2),false);
  }
  assert.equal(telegramText('Показать на карте'),'Паказаць на карце');
  assert.equal(telegramText('Открыть карту'),'Адкрыць карту');
  assert.equal(catalog['онлайн на карту'],'анлайн на карту');
});

test('reviewed notification lines keep Telegram markup and recent map and donation terms',()=>{
  assert.equal(telegramText('👋 <b>Сегодня с тобой хотят пообщаться ещё 22 человека</b>\n\nЗагляни, вдруг там кто-то с общими интересами.'),
    '👋 <b>Сёння хочуць камунікаваць з табой яшчэ 22 чалавекі</b>\n\nЗазірні, раптам там ёсць нехта з падобнымі інтарэсамі.');
  assert.equal(telegramText('👋 <b>Анна</b> передаёт тебе привет и хочет пообщаться!'),
    '👋 <b>Анна</b> вітае цябе і хоча пагутарыць!');
  assert.equal(telegramText('Если передумается, напиши «отмена».'),'Калі перадумаеш, напішы «скасаваць».');
  assert.equal(telegramText('Донат'),'Данат');
  assert.equal(telegramText('Твой пластырь от Ани'),'Твой пластыр ад Ганны');
  assert.equal(telegramText('Пройди 2-мин интервью с Аней'),'Прайдзі двуххвіліннае сумоўе з Ганнай');
  assert.equal(telegramText('На карте'),'На карце');
  assert.equal(telegramText('＋ Предложить своё'),'＋ Прапанаваць сваё');
});
test('the cancellation word in the reviewed time prompt works without losing earlier commands',async t=>{
  const {WishGroup}=require('../dist/models/Wish');
  const wishes=require('../dist/wishes');
  const {handleOwnTimeReply}=require('../dist/proposals');
  const {PROPOSAL_TEXTS}=require('../dist/texts');
  const prompt=telegramText(PROPOSAL_TEXTS.ownAsk('на кофе'));
  assert.equal(prompt.split('пятніца 19:00').length,2);
  assert.match(prompt,/«скасаваць»/);
  t.mock.method(WishGroup,'findOne',()=>({sort:async()=>({_id:'group',proposal:{}})}));
  const update=t.mock.method(WishGroup,'updateOne',async()=>({}));
  const send=t.mock.method(wishes,'sendWithButtons',async()=>{});
  for(const text of ['Скасаваць','адмена','отмена']){
    assert.equal(await handleOwnTimeReply({text,from:{id:42},chat:{id:42}}),true);
  }
  assert.equal(update.mock.callCount(),3);
  assert.equal(send.mock.callCount(),3);
  for(const call of send.mock.calls)assert.equal(call.arguments[1],PROPOSAL_TEXTS.ownCancelled);
});

test('messages distinguish a single recipient from everyone in the group',()=>{
  const {WISH_TEXTS}=require('../dist/texts');
  assert.equal(telegramText('в твоём районе собирают сходку'),'у тваім раёне арганізуюць сустрэчу');
  const message=telegramText(WISH_TEXTS.matchOne(5,'на кофе','на выходных'));
  assert.match(message,/Вас ужо 5, хто хоча на каву на выхадных!/);
  assert.match(message,/Можа, арганізуеш сустрэчу\?/);
  const wave=telegramText('Загляни в «Хотят пообщаться». Если тоже захочешь, нажми 👋, и сможете написать друг другу.');
  assert.match(wave,/Калі таксама хочаш, націсні 👋, і вы зможаце напісаць адно аднаму/);
});
