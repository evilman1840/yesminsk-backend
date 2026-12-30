const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { availablePhoto, discoveryPreferences, photoAccessAllowed } = require('../dist/photoAccess');
const Avatar = require('mongoose').model('Avatar');
const telegram = 'https://t.me/i/userpic/320/sample.jpg';
const profile = (telegramId, avatarUrl, photoOnly = false) => ({ telegramId, avatarUrl, photoOnly });
const photo = size => sharp({create:{width:size,height:size,channels:3,background:'white'}}).png().toBuffer();
const inline = async size => 'data:image/png;base64,' + (await photo(size)).toString('base64');
const excludesProtected = rules => rules.some(rule => rule.photoOnly?.$ne === true);

test('public profile: either side can require a photo, with no exception for a missing viewer', async () => {
  const good = await inline(30);
  const a = profile(1, good, true);
  const b = profile(2, good, true);
  assert.equal(await photoAccessAllowed(a,b),true);
  assert.equal(await photoAccessAllowed(null,b),false);
  for (const bad of [profile(1,''), profile(1,'/no-photo.svg'), profile(1,await inline(1)), {...a,photosHidden:true}]) {
    assert.equal(await photoAccessAllowed(bad,b),false);
    assert.equal(await photoAccessAllowed(b,bad),false);
    assert.ok(excludesProtected(await discoveryPreferences(bad)));
  }
  assert.ok(await photoAccessAllowed(profile(1,''),profile(2,'')));
  assert.ok(await photoAccessAllowed(profile(1,'',true),profile(2,good)));
  assert.ok(await photoAccessAllowed(a,a));
});

test('feed, map and links: failed Telegram image blocks access, recovery is immediate', async t => {
  const me = profile(1,telegram);
  const target = profile(2,await inline(18),true);
  const ok = await photo(40);
  const tiny = await photo(1);
  let reply;
  const fetch = t.mock.method(globalThis,'fetch',async () => reply());
  for (reply of [()=>new Response('',{status:404}),()=>new Response(tiny),()=>new Response('html'),
    ()=>new Response(ok.subarray(0,40)),()=>new Response(Buffer.alloc(2100000)),()=>{throw Error('offline')}]) {
    assert.ok(excludesProtected(await discoveryPreferences(me)));
    assert.equal(await photoAccessAllowed(me,target),false);
    assert.equal(await photoAccessAllowed(target,me),false);
  }
  reply=()=>new Response(ok);
  const before = fetch.mock.callCount();
  const [rules,allowed] = await Promise.all([discoveryPreferences({...me,gender:'female',age:33,photoOnly:true}),photoAccessAllowed(me,target)]);
  assert.equal(fetch.mock.callCount(),before+1);
  assert.equal(excludesProtected(rules),false);
  assert.ok(allowed);
  assert.ok(rules.some(x=>x.avatarUrl));
  assert.ok(rules[0].preferredGender.$in.includes('female'));
  assert.equal(rules[1].$or[2]['preferredAgeRange.min'].$lte,33);
});

test('local upload must exist for that owner and version and decode', async t => {
  let data=await inline(32);
  t.mock.method(Avatar,'findOne',query=>({lean:async()=>query.telegramId===1 && query.v==='current'?{data}:null}));
  assert.ok(await availablePhoto(profile(1,'avatar:current')));
  assert.equal(await availablePhoto(profile(2,'avatar:current')),false);
  assert.equal(await availablePhoto(profile(1,'avatar:old')),false);
  data='data:image/jpeg;base64,AAAA';
  assert.equal(await availablePhoto(profile(1,'avatar:current')),false);
});

test('only Telegram avatar endpoints can be fetched, including redirects', async t => {
  const ok=await photo(16);
  const cdn='https://cdn4.telegram-cdn.org/file/sample.jpg';
  let location='https://example.org/file/sample.jpg';
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push(url.href);
    assert.equal(opts.redirect,'manual');
    return url.href===telegram?new Response(null,{status:302,headers:{location}}):new Response(ok);
  });
  for (const url of [location,'https://t.me/not-an-avatar','http://t.me/i/userpic/a','https://t.me.example.org/i/userpic/a',telegram])
    assert.equal(await availablePhoto(profile(1,url)),false);
  assert.deepEqual(calls,[telegram]);
  location=cdn;
  assert.ok(await availablePhoto(profile(1,telegram)));
  assert.deepEqual(calls,[telegram,telegram,cdn]);
});
