const {test} = require('node:test');
const assert = require('node:assert/strict');
const { rankSettlements } = require('../dist/cityRanking');
const { CORE_QUESTIONS } = require('../dist/profile/questionnaire');
const now = Date.UTC(2026,11,15);
const ago = n => new Date(now - n*86400000);
const people = Array.from({length:15},(_,i)=>({
  cityId:'grodno', telegramId:i+1, createdAt:ago(i),
  questionnaire:Object.fromEntries(CORE_QUESTIONS.map(q=>[q.key,['x']]))
}));
const town = (users, waves=[], events=[])=>rankSettlements(users,waves,events,now).find(t=>t.id==='grodno');
test('Two nonoverlapping weeks, activity threshold and empty towns',()=>{
  const t=town(people);
  assert.deepEqual([t.count,t.joined,t.previous,t.score],[15,7,7,25]);
  assert.equal(town(people.slice(0,14)).score,null);
  assert.equal(rankSettlements([],[],[],now).find(t=>t.id==='brest').count,0);
});
test('Reciprocal waves, one host, one guest, no duplicate points',()=>{
  const waves=[1,2].map(id=>({fromTelegramId:id,toTelegramId:3-id,firstMoveAt:ago(2)}));
  const event={creator:{telegramId:3},participants:[{telegramId:4},{telegramId:5,noShowAt:ago(1)},{telegramId:6,approvalRequired:true}],attendanceAnswer:'marked',dateTime:ago(2)};
  assert.equal(town(people,waves,[event,event]).score,32);
  assert.equal(town(people,waves.slice(1),[{...event,attendanceAnswer:null}]).score,25);
});
test('Nearby rural settlements merge without exposing IDs or coordinates',()=>{
  const rows=rankSettlements([1,2].map(i=>({telegramId:i,cityId:'geo:53_27',cityCenter:[27,53+i/1000],cityName:'Тест'})),[],[],now);
  const rural=rows.filter(r=>r.id.startsWith('area-'));
  assert.equal(rural.length,1);
  assert.equal(rural[0].count,2);
  assert.doesNotMatch(JSON.stringify(rural),/geo:|telegramId|cityCenter|coords|friends/);
});
