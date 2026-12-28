const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const mongoose = require('mongoose');
const { costNano, tokens, aiStats } = require('../dist/aiUsage');
const { generateAnyaStructured } = require('../dist/anyaAi');
const Usage = mongoose.model('AiUsageDaily');
const Tips = mongoose.model('TipDaily');

test('Standard prices include thinking and subtract cached input once', () => {
  const t = tokens('gemini', {promptTokenCount: 1000, cachedContentTokenCount: 100,
    candidatesTokenCount: 40, thoughtsTokenCount: 60, totalTokenCount: 1100});
  assert.equal(costNano('gemini-4-carbon', t), 5620000);
  assert.equal(costNano('gemini-4-neon', t), 4215000);
  assert.equal(costNano('gemini-4-hydrogen', t), 2107500);
  assert.equal(costNano('other', t), undefined);
  assert.equal(tokens('gemini', {promptTokenCount:10, cachedContentTokenCount:11}), undefined);
  assert.equal(tokens('gemini', {promptTokenCount:10, totalTokenCount:11}), undefined);
  assert.equal(tokens('gemini'), undefined);
  const c = tokens('claude', {input_tokens:100, cache_creation_input_tokens:10, cache_read_input_tokens:20, output_tokens:10});
  assert.equal(c.input,130);
  assert.equal(costNano('claude-haiku-5-5',c),16450);
  assert.equal(costNano('claude-sonnet-5-5',c),327000);
  assert.equal(costNano('claude-haiku-5-5',{...c,input:100001}),50017750);
});

const params = {feature:'anya_plaster_ask', payload:{question:'synthetic-secret',target:{interests:[]}},
  systemPrompt:'synthetic-secret', schema:z.object({answer:z.string()}), maxOutputTokens:320};
function capture(t) {
  const writes = [];
  t.mock.method(Usage,'updateOne',async (filter, update, options)=>{
    writes.push({filter,update,options});
  });
  return writes;
}

test('invalid billable Gemini response and Claude fallback counted separately without content', async t=>{
  const writes=capture(t);
  process.env.GEMINI_API_KEY='mock';
  process.env.ANTHROPIC_API_KEY='mock';
  t.mock.method(global,'fetch',async url=>String(url).includes('googleapis')
    ? Response.json({usageMetadata:{promptTokenCount:10,candidatesTokenCount:3}, candidates:[{content:{parts:[{text:'{}'}]}}]})
    : Response.json({model:'claude-sonnet-5-5',type:'message',role:'assistant',stop_reason:'end_turn',
      content:[{type:'text',text:'{"answer":"synthetic-secret"}'}],usage:{input_tokens:20,output_tokens:10}}));
  const result=await generateAnyaStructured(params);
  assert.equal(result?.provider,'claude');
  assert.equal(writes.length,2);
  assert.equal(writes[0].update.$inc.invalid,1);
  assert.equal(writes[0].update.$inc.nano,100000);
  assert.equal(writes[1].update.$inc.nano,140000);
  assert.equal(writes[1].update.$inc.fallbacks,1);
  assert.equal(writes[1].update.$inc.retries,0);
  assert.doesNotMatch(JSON.stringify(writes),/synthetic-secret/);
  assert.ok(writes.every(w=>w.options.upsert && w.filter._id.includes(params.feature)));
  await generateAnyaStructured({...params,payload:{...params.payload,telegramId:123}});
  assert.equal(writes.length,2);
});

test('timeout without usage is explicitly unpriced',async t=>{
  delete process.env.ANTHROPIC_API_KEY;
  process.env.GEMINI_API_KEY='mock';
  const writes=capture(t);
  t.mock.method(global,'fetch',async()=>{throw new DOMException('timeout','TimeoutError')});
  assert.equal(await generateAnyaStructured(params),null);
  assert.equal(writes[0].update.$inc.timeouts,1);
  assert.equal(writes[0].update.$inc.unknown,1);
});

test('admin /stats ai month uses UTC month, groups days, separates providers and rejects non-admins', async t=>{
  process.env.ADMIN_TELEGRAM_IDS='999';
  const notify=require('../dist/utils/telegramNotify');
  const sent=[];
  t.mock.method(notify,'sendTelegramMessage',async (_,text)=>sent.push(text));
  const {handleStatsCommand}=require('../dist/stats');
  const day=new Date().toISOString().slice(0,10);
  const entry={day,feature:'map_tip',provider:'gemini',modelName:'gemini-4-carbon',calls:1,nano:5712000};
  t.mock.method(Tips,'find',()=>({lean:async()=>[
    {day,trigger:'open',outcome:'hitAI',count:2},
    {day,trigger:'auto',outcome:'hitLocal',count:3},
    {day,trigger:'legacy',outcome:'hitUnknown',count:2},
    {day,trigger:'more',outcome:'ai',count:1,attempts:1},
    {day,trigger:'reopen',outcome:'local',count:1},
    {day,trigger:'open',outcome:'ai',count:1,attempts:1,stale:'wave'}
  ]}));
  let filter;
  t.mock.method(Usage,'find',q=>{
    filter=q;
    return {lean:async()=>[entry,entry,{...entry,provider:'claude',modelName:'claude-haiku-5-5',nano:50,unknown:1}]};
  });
  const msg={text:'/stats ai month',from:{id:123},chat:{id:999}};
  assert.equal(await handleStatsCommand(msg),false);
  assert.equal(sent.length,0);
  assert.equal(await handleStatsCommand({...msg,from:{id:999}}),true);
  assert.equal(filter.day.$gte,day.slice(0,7)+'-01');
  assert.match(sent[0],/Совет на карте · gemini-4-carbon \$0.011424/);
  assert.match(sent[0],/claude-haiku-5-5/);
  assert.match(sent[0],/без цены 1/);
  assert.match(sent[0],/из кэша 7 .70%/);
  assert.match(sent[0],/экономии кэша ≈ \$0.0114/);
  assert.match(sent[0],/новое приветствие 1/);
  assert.ok(sent[0].includes('Повторное открытие 1 / 0'));
  assert.ok(sent[0].includes('Кнопка «Ещё совет» 1 / 1'));
  assert.ok(sent.every(s=>s.length<4096));
  assert.match((await aiStats()).join(' '),/сегодня/);
});

test('actual map handler distinguishes ordinary requests, manual refreshes and local instant tips', async t=>{
  const writes=capture(t);
  const {registerIskraRoutes}=require('../dist/iskraTip');
  let handler;
  registerIskraRoutes({get(path,...args){if(path==='/api/iskra/tip') handler=args.at(-1)},post(){}},()=>{},()=>{});
  const metrics=[];
  t.mock.method(Tips,'updateOne',async (_,op)=>metrics.push({...op.$setOnInsert,...op.$inc}));
  let cached=null;
  const me={telegramId:123,isProfileActive:true,goals:['walk']};
  t.mock.method(mongoose.Query.prototype,'exec',async function(){
    if(this.op==='findOne' && this.model.modelName==='IskraTip')return cached;
    if(this.op==='findOneAndUpdate' && this.model.modelName==='IskraTip')cached=this.getUpdate().$set;
    if(this.op==='findOne' && this.model.modelName==='User')return me;
    if(this.op==='find')return [];
    if(this.op==='countDocuments')return 0;
    return null;
  });
  t.mock.method(require('../dist/utils/cityScope'),'cityStatusForUser',async()=>({ignited:true}));
  t.mock.method(require('../dist/analytics'),'captureAnalytics',()=>{});
  process.env.GEMINI_API_KEY='mock';
  const actions=['open_filters','open_games','open_places','open_share'];
  t.mock.method(global,'fetch',async()=>Response.json({
    usageMetadata:{promptTokenCount:1083,candidatesTokenCount:69,totalTokenCount:1152},
    candidates:[{content:{parts:[{text:JSON.stringify({pose:'wink',action:actions.shift(),text:'Загляни в фильтры',ctaLabel:'Фильтры'})}]}}]
  }));
  const call=query=>handler({query,telegramUser:{id:123}},{json:data=>data});
  assert.equal((await call({})).action,'open_filters');
  assert.equal((await call({refresh:'1'})).action,'open_games');
  assert.equal((await call({via:'auto'})).action,'open_games');
  await call({refresh:'1',via:'more'});
  await call({refresh:'1',via:'reopen'});
  cached.expiresAt=new Date(0);
  me.isProfileActive=false;
  assert.equal((await call({})).action,'open_profile');
  await call({via:'open'});
  delete cached.generatedByAi;
  await call({via:'untrusted'});
  assert.deepEqual(metrics.map(m=>m.outcome),['ai','ai','hitAI','ai','ai','local','hitLocal','hitUnknown']);
  assert.equal(metrics[5].stale,'expired');
  assert.equal(metrics[7].trigger,'legacy');
  assert.doesNotMatch(JSON.stringify(metrics),/telegramId|untrusted|Загляни/);
  assert.deepEqual(writes.map(w=>w.update.$setOnInsert.feature),['map_tip','map_refresh','map_more','map_reopen']);
  assert.ok(writes.every(w=>w.update.$inc.nano===5712000));
});

test('mongoose casts the daily upsert and keeps all counters and expiry', async t=>{
  const {recordAttempt}=require('../dist/aiUsage');
  let resolve;
  const done=new Promise(r=>{resolve=r});
  t.mock.method(Usage.collection,'updateOne',async (q,op)=>{resolve({q,op});return {acknowledged:true}});
  recordAttempt({provider:'gemini',model:'gemini-4-carbon',feature:'chat_opening',started:Date.now(),
    outcome:'error',fallback:false,retries:1});
  const {q,op}=await done;
  assert.match(q._id,/chat_opening:gemini:gemini-4-carbon:standard/);
  assert.equal(op.$inc.failures,2);
  assert.equal(op.$inc.unknown,2);
  assert.ok(op.$setOnInsert.expiresAt instanceof Date);
});
