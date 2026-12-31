const test = require('node:test');
const assert = require('node:assert/strict');
const {previewForAuthor,deliverPreview} = require('../dist/newYearPreview.js');

test('only signed author identity plus preview launch selects the personal message',()=>{
  process.env.ADMIN_TELEGRAM_IDS='12,34';
  const launch='start_param=ny2027_preview', user={id:12,username:'evilman1840'};
  assert.equal(previewForAuthor(user,launch,'photo').wish,'Честно. Дурачься. Больше!');
  assert.equal(previewForAuthor(user,'','photo'),undefined);
  assert.equal(previewForAuthor({...user,id:56},launch,'photo'),undefined);
  assert.equal(previewForAuthor({...user,username:'other'},launch,'photo'),undefined);
});

test('one claim, one private message to verified admin, even with concurrent workers',async t=>{
  Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:'mock',ADMIN_TELEGRAM_IDS:'12',TELEGRAM_BOT_TOKEN:'test-only'});
  let state='approved',count=0,username='other';
  const db={collection:name=>name==='users'?{find:()=>({limit:()=>({toArray:async()=>[{telegramId:12}]})})}:{
    updateOne:async(q,u)=>{
      if(q.state && q.state!==state)return {modifiedCount:0};
      state=u.$set.state;return {modifiedCount:1};
    }
  }};
  t.mock.method(global,'fetch',async(url,params)=>{
    let result={username:'yesminsk_app_bot'};
    if(url.endsWith('/getChat')) result={type:'private',id:12,username};
    if(url.endsWith('/sendMessage')){
      count++;
      const body=JSON.parse(params.body);
      assert.equal(body.chat_id,12);
      assert.equal(body.reply_markup.inline_keyboard[0][0].url,'https://t.me/yesminsk_app_bot/start?startapp=ny2027_preview');
      result={message_id:123,chat:{id:12}};
    }
    return {json:async()=>({ok:true,result})};
  });
  await deliverPreview(db);
  assert.equal(state,'wrong-chat');assert.equal(count,0);
  username='evilman1840';state='approved';
  await Promise.all([deliverPreview(db),deliverPreview(db)]);
  await deliverPreview(db);
  assert.equal(count,1);assert.equal(state,'sent');
});
