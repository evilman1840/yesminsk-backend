const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Event}=require('../dist/models/Event');
const {User}=require('../dist/models/User');
const {heartTaste}=require('../dist/heartTaste');
const {setupMeetupHelp,hostStats,welcome,reminderTime,processMeetupWatches}=require('../dist/meetupHelp');
const wishes=require('../dist/wishes');

const h=3600000, now=Date.parse('2026-12-24T10:00:00Z');
const host={telegramId:1,name:'Алина'};
const makeEvent=()=>new Event({
  creator:host,category:'cafe',participants:[host],maxParticipants:2,
  likedBy:[2],locationName:'Кафе',location:{type:'Point',coordinates:[27.56,53.9]},
  title:'Кофе',dateTime:new Date(now+5*h)
});
test('hearts distinguish exact sport, broader category, author and removed saves',()=>{
  const tennis={category:'sport',extras:{sport:'tennis'},creator:host,templateId:'sport'};
  const ski={...tennis,extras:{sport:'ski'},creator:{telegramId:7}};
  assert.deepEqual(heartTaste([tennis],tennis),{likedCatCount:1,likedHostCount:1,sameType:true});
  assert.deepEqual(heartTaste([ski],tennis),{likedCatCount:1,likedHostCount:0,sameType:false});
  assert.deepEqual(heartTaste([],tennis),{likedCatCount:0,likedHostCount:0,sameType:false});
  assert.equal(heartTaste([{...ski,category:'other',customCategory:'Квиз'}],{...ski,category:'other',customCategory:'Йога'}).likedCatCount,0);
});
test('reminders use day before, three hours or quiet hours and never after start',()=>{
  assert.equal(reminderTime(now+48*h,now),now+24*h);
  assert.equal(reminderTime(now+6*h,now),now+3*h);
  assert.equal(reminderTime(now+2*h,now),0);
  assert.equal(reminderTime(Date.parse('2026-12-25T07:00Z'),now),Date.parse('2026-12-25T06:00Z'));
});
test('host totals exclude organiser, pending and unreported attendance',()=>{
  const ev=makeEvent(); ev.participants.push({telegramId:2,confirmedAt:new Date()},{telegramId:3,approvalRequired:true},{telegramId:4,noShowAt:new Date()});
  assert.deepEqual(hostStats(ev),{seen:0,opened:0,joined:2,confirmed:1,attended:null});
  ev.attendanceAnsweredAt=new Date(); assert.equal(hostStats(ev).attended,1);
  assert.equal(welcome('<a>'), ''); assert.equal(welcome('Встречу у входа'),'Встречу у входа');
});
function mockAccount(t) {
  t.mock.method(User,'findOne',({telegramId})=>({lean:async()=>({telegramId,hasAgreedToRules:true,firstName:'Миша'})}));
  return t.mock.method(User,'exists',async()=>null);
}
test('only explicit opt-in, a full meetup for queue, and a real heart for reminders',async t=>{
  let route;
  setupMeetupHelp({get(){},post:(path,...handlers)=>{if(path==="/api/events/:id/interest") route=handlers.at(-1)}});
  const ev=makeEvent();ev.dateTime=new Date(Date.now()+43*h);
  const blocked=mockAccount(t);
  t.mock.method(Event,'findOne',async()=>ev);
  const write=t.mock.method(Event,'updateOne',async()=>({modifiedCount:1}));
  const request=async action=>{
    let result;
    await route({telegramUser:{id:2},params:{id:String(ev._id)},body:{action}},
      {sendStatus:n=>result=n,json:o=>result=o.watch});
    return result;
  };
  assert.equal(await request('seat'),409);
  assert.equal(await request('remind'),'remind');
  ev.likedBy=[];assert.equal(await request('remind'),409);
  ev.participants.push({telegramId:3});assert.equal(await request('seat'),'seat');
  blocked.mock.mockImplementation(async()=>true);
  assert.equal(await request('seat'),403);
  assert.equal(await request('off'),null);
  assert.equal(write.mock.callCount(),3);
});
test('queue claims only first free place, respects pause and never joins automatically',async t=>{
  const ev=makeEvent();
  ev.watchers=[2,3].map(id=>({id,kind:'seat',at:new Date(now-h)}));
  mockAccount(t);
  t.mock.method(Event,'find',()=>({cursor:()=>[ev]}));
  const claim=t.mock.method(Event,'updateOne',async()=>({modifiedCount:1}));
  const send=t.mock.method(wishes,'sendWithButtons',async()=>true);
  const saved=process.env;
  process.env={...saved,TELEGRAM_BOT_TOKEN:'test',MINI_APP_URL:'https://example.invalid'};
  t.after(()=>{process.env=saved});
  await processMeetupWatches(new Date(now));
  assert.equal(send.mock.calls[0].arguments[0],2);
  assert.equal(send.mock.callCount(),1);
  assert.equal(ev.participants.length,1);
  ev.seatPingAt=new Date(now);
  await processMeetupWatches(new Date(now+60000));
  assert.equal(claim.mock.callCount(),1);
  claim.mock.mockImplementation(async()=>({modifiedCount:0}));
  await processMeetupWatches(new Date(now+h));
  assert.equal(send.mock.callCount(),1);
});
