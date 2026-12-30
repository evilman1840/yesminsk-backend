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
  assert.equal(rules[1].$or.at(-1)['preferredAgeRange.min'].$lte,33);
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

test('Telegram .svg link: JPEG via telesco.pe is visible, Telegram letter is not', async t => {
  const {publicAvatar, serveTelegramPhoto} = require('../dist/photoAccess');
  const User = require('mongoose').model('User');
  const original = 'https://t.me/i/userpic/320/sample.svg';
  const user = profile(123, original);
  const viewer = profile(321, await inline(32), true);
  const jpeg = await sharp(await photo(320)).jpeg().toBuffer();
  const letter = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><text>A</text></svg>';
  const cdn = 'https://cdn4.telesco.pe/file/sample.jpg';
  let location = cdn;
  let stored = user;
  t.mock.method(User, 'findOne', query => {
    assert.equal(query.telegramId, user.telegramId);
    assert.deepEqual(query.photosHidden, {$ne:true});
    return {lean:async()=>stored};
  });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if(url.href === cdn) return new Response(jpeg);
    if(url.href !== original) throw Error('unexpected destination');
    return location ? new Response(null,{status:302, headers:{location}}) : new Response(letter);
  });
  assert.equal(publicAvatar(user,false), original);
  assert.equal(publicAvatar({...user,photosHidden:true},true),'');
  assert.match(publicAvatar(profile(123,'avatar:v1'),true),/\/avatar\?v=v1$/);
  const url = new URL(publicAvatar(user,true));
  assert.equal(url.href.includes('sample.svg'),false);
  const version = url.pathname.split('/').pop();
  const load = () => serveTelegramPhoto({params:{telegramId:'123',version}},{
    set(){}, type(mime){assert.equal(mime,'image/jpeg')},
    send(data){assert.deepEqual(data,jpeg);return 200}, sendStatus(status){return status}
  });
  assert.equal(await load(),200);
  assert.equal(excludesProtected(await discoveryPreferences(user)),false);
  assert.ok(await photoAccessAllowed(user,viewer));
  assert.ok(await photoAccessAllowed(viewer,user));
  location=null;
  assert.equal(await load(),404);
  assert.ok(excludesProtected(await discoveryPreferences(user)));
  assert.equal(await photoAccessAllowed(user,viewer),false);
  assert.equal(await photoAccessAllowed(viewer,user),false);
  for (location of ['https://cdn4.telesco.pe.evil.invalid/file/x','https://cdn4.telesco.pe/other/x','http://cdn4.telesco.pe/file/x']) {
    const before=fetch.mock.callCount();
    assert.equal(await load(),404);
    assert.equal(fetch.mock.callCount(),before+1);
  }
  stored=profile(123,telegram);
  const before=fetch.mock.callCount();
  assert.equal(await load(),404);
  assert.equal(fetch.mock.callCount(),before);
});
