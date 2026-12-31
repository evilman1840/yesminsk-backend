const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const out=mkdtempSync(join(tmpdir(),'gulyai-analytics-test-'));
process.on('exit',()=>rmSync(out,{recursive:true,force:true}));

execFileSync(process.execPath,['node_modules/typescript/bin/tsc','src/analytics/index.ts','src/analytics/validation.ts','src/analytics/transport.ts','--outDir',out,'--module','commonjs','--target','es2022','--skipLibCheck','--esModuleInterop']);
require('node:fs').symlinkSync(join(process.cwd(),'node_modules'),join(out,'node_modules'),'dir');
const {cleanClientBatch,cleanProperties,analyticsAllowed}=require(join(out,'analytics/validation.js'));
const {AnalyticsTransport}=require(join(out,'analytics/transport.js'));
const { LEGAL_VERSION } = require(join(out, 'legalVersion.js'));
const event={id:'00000000-0000-4000-8000-000000000001',session_id:'00000000-0000-4000-8000-000000000002',event:'gulyai_screen_viewed',at:100000,properties:{screen:'map'}};
test('requires current consent, configuration, and non-excluded active account',()=>{const u={hasAgreedToRules:true,legalVersion:LEGAL_VERSION};assert.equal(analyticsAllowed(true,u,false),true);for(const args of [[false,u,false],[true,u,true],[true,{...u,isBanned:true},false],[true,{...u,legalVersion:'2026-11-19'},false],[true,null,false]])assert.equal(analyticsAllowed(...args),false);});
test('strips private text, IDs, URLs and injected identity',()=>{const [clean]=cleanClientBatch([{...event,distinct_id:'telegram-id',properties:{...event.properties,telegramId:123,bio:'secret',url:'secret',answers:['secret'],$ip:'1.2.3.4',active_ms:2000}}],100000);assert.deepEqual(clean.properties,{screen:'map',active_ms:2000});assert.equal('distinct_id' in clean,false);});
test('rejects server-success spoofing, invalid duration, oversized batches and timestamps',()=>{for(const batch of [[{...event,event:'gulyai_meetup_created'}],[{...event,event:'gulyai_screen_active',properties:{screen:'map',active_ms:Infinity}}],Array(41).fill(event),[{...event,at:-4000000}],[{...event,id:'telegram-id'}]])assert.throws(()=>cleanClientBatch(batch,100000));assert.equal(cleanClientBatch([event,event],100000).length,1);assert.deepEqual(cleanProperties({screen:'private text',element:'unknown',answered_count:9}),{});});
const ph={uuid:event.id,event:event.event,distinct_id:event.session_id,timestamp:new Date().toISOString(),properties:{}};

test('incoming wave analytics accepts only the People screen and no sender or card attributes', () => {
  for (const name of ['gulyai_inbox_viewed', 'gulyai_inbox_card_seen', 'gulyai_inbox_profile_opened']) {
    const properties = {
      screen: 'people', navigation_layout: 'drawer_v1', telegramId: 123, userId: 456, name: 'Private',
      element: 'person_wave', answered_count: 7, meetup_id: '0123456789abcdef01234567'
    };
    const [item] = cleanClientBatch([{ ...event, event: name, properties }], event.at);
    assert.deepEqual(item.properties, { screen: 'people', navigation_layout: 'drawer_v1' });
    assert.throws(() => cleanClientBatch([{ ...event, event: name }], event.at));
  }
  assert.throws(() => cleanClientBatch([{ ...event, event: 'gulyai_inbox_unknown', properties: { screen: 'people' } }], event.at));
});

test('accepts map and donation telemetry and discards status text and payment details', () => {
  const accepted = [
    ['gulyai_map_live_status_clicked', {}],
    ['gulyai_element_clicked', { element: 'map_donate' }],
    ['gulyai_donation_methods_opened', {}],
    ['gulyai_donation_checkout', {}],
    ['gulyai_donation_checkout', { donation_method: 'card' }],
    ['gulyai_donation_checkout', { donation_method: 'stars' }],
    ['gulyai_donation_details_clicked', { donation_method: 'erip' }],
    ['gulyai_donation_details_clicked', { donation_method: 'phone' }],
    ['gulyai_donation_self_reported', {}]
  ];
  for (const [name, properties] of accepted) {
    const [clean] = cleanClientBatch([{
      ...event,
      event: name,
      properties: { screen: 'map', ...properties, want: 'private', payment_details: 'private' }
    }], 100000);
    assert.deepEqual(clean.properties, { screen: 'map', ...properties });
  }
  assert.deepEqual(cleanProperties({ donation_method: 'private text' }), {});
});
test('transport retries transient errors with the same UUID and private endpoint',async()=>{const calls=[];let n=0;const t=new AnalyticsTransport('test-token','https://eu.i.posthog.com',async(url,opts)=>{calls.push([url,JSON.parse(opts.body)]);return {ok:++n>1,status:n>1?200:503}});t.enqueue(ph);await t.flush();await t.flush();assert.equal(calls.length,2);assert.equal(calls[0][0],'https://eu.i.posthog.com/batch/');assert.equal(calls[0][1].batch[0].uuid,calls[1][1].batch[0].uuid);});
test('transport drops permanent errors and forgets deleted identities',async()=>{let n=0;const t=new AnalyticsTransport('test','https://eu.i.posthog.com',async()=>{n++;return {ok:false,status:400}});t.enqueue(ph);await t.flush();await t.flush();assert.equal(n,1);t.enqueue(ph);t.forget(ph.distinct_id);await t.flush();assert.equal(n,1);});

test('transport does not retry a forgotten identity from an in-flight batch', async () => {
  let finishFirstRequest;
  const firstRequest = new Promise(resolve => { finishFirstRequest = resolve; });
  const batches = [];
  const transport = new AnalyticsTransport('test', 'https://eu.i.posthog.com', async (_url, options) => {
    batches.push(JSON.parse(options.body).batch);
    return batches.length === 1 ? firstRequest : { ok: true, status: 200 };
  });
  const otherEvent = { ...ph, uuid: 'another-event', distinct_id: 'another-account' };
  transport.enqueue(ph);
  transport.enqueue(otherEvent);
  const flushing = transport.flush();
  transport.enqueue(ph);
  transport.forget(ph.distinct_id);
  finishFirstRequest({ ok: false, status: 503 });
  await flushing;
  await transport.flush();
  assert.deepEqual(batches, [[ph, otherEvent], [otherEvent]]);
});

test('server boundary uses random identity, suppresses excluded/no-consent accounts, and deduplicates retries',async()=>{
 process.env.POSTHOG_ENABLED='1';process.env.POSTHOG_PROJECT_TOKEN='phc_test';process.env.POSTHOG_HOST='https://eu.i.posthog.com';process.env.ADMIN_TELEGRAM_IDS='999';
 // Exercise the capture boundary without loading the database driver.
 const userModule=require.resolve(join(out,'models/User.js'));
 const User={};
 require.cache[userModule]={exports:{User}};
 const originalFetch=global.fetch;
 const user={telegramId:101,firstName:'Private Name',hasAgreedToRules:true,legalVersion:LEGAL_VERSION};
 let reads=0;const batches=[];
 User.findOne=()=>({lean:async()=>{reads++;return {...user}}});
 User.findOneAndUpdate=(_filter,update)=>({lean:async()=>{user.analyticsId=update.$set.analyticsId;return {...user}}});
 global.fetch=async(_url,opts)=>{batches.push(JSON.parse(opts.body));return {ok:true,status:200}};
 const analytics=require(join(out,'analytics/index.js'));
 let route;analytics.setupAnalyticsRoutes({post:(_path,...handlers)=>{route=handlers.at(-1)}});
 const status=[];const res={sendStatus:n=>{status.push(n);return res}};
 const send=(id,e={...event,at:Date.now(),properties:{screen:'people',bio:'secret',telegramId:101}})=>route({telegramUser:{id},body:{events:[e]}},res);
 try {
   process.env.POSTHOG_HOST='https://us.i.posthog.com';assert.equal(analytics.analyticsConfigured(),false);process.env.POSTHOG_HOST='https://eu.i.posthog.com';
   await send(999);assert.equal(reads,0);
   user.legalVersion='2026-10-29';await send(101);await analytics.shutdownAnalytics();assert.equal(batches.length,0);
   user.legalVersion=LEGAL_VERSION;analytics.invalidateAnalyticsUser(101);await send(101);await send(101);
   await analytics.shutdownAnalytics();assert.equal(batches.length,1);assert.equal(batches[0].batch.length,1);
   const captured=batches[0].batch[0];assert.match(captured.distinct_id,/^[0-9a-f-]{36}$/);assert.notEqual(captured.distinct_id,'101');
   assert.equal(captured.properties.screen_label,'Люди');assert.equal(captured.properties.$geoip_disable,true);assert.equal(captured.properties.$process_person_profile,false);assert.equal(captured.properties.$ip,null);
   assert.equal(JSON.stringify(captured).includes('secret'),false);assert.equal(JSON.stringify(captured).includes('Private Name'),false);assert.equal('telegramId' in captured.properties,false);

   const meetupId = '0123456789abcdef01234567';
   const meetupEvents = [
     ['gulyai_meetup_opened', {}],
     ['gulyai_element_clicked', { element: 'meetup_join' }],
     ['gulyai_element_clicked', { element: 'nav_meetups' }],
     ['gulyai_meetup_opened', { meetup_id: 'arbitrary text' }],
   ];
   for (const [index, [name, properties]] of meetupEvents.entries()) {
     await send(101, {
       ...event,
       id: '00000000-0000-4000-8000-00000000000' + (index + 3),
       at: Date.now(),
       event: name,
       properties: { screen: 'meetups', meetup_id: meetupId.toUpperCase(), ...properties },
     });
   }
   analytics.captureAnalytics(101, 'gulyai_meetup_joined', { meetup_id: meetupId });
   await new Promise(resolve => setImmediate(resolve));
   await analytics.shutdownAnalytics();
   assert.deepEqual(batches[1].batch.map(item => [item.event, item.properties.meetup_id]), [
     ['gulyai_meetup_opened', undefined],
     ['gulyai_element_clicked', undefined],
     ['gulyai_element_clicked', undefined],
     ['gulyai_meetup_opened', undefined],
     ['gulyai_meetup_joined', undefined],
   ]);
   assert.ok(!JSON.stringify(batches[1]).includes(meetupId));
   assert.ok(batches[1].batch.every(item => item.distinct_id === captured.distinct_id));
   assert.ok(status.every(n=>n===204));
 } finally {delete require.cache[userModule];global.fetch=originalFetch;await analytics.shutdownAnalytics();}
});

test('accepts marked navigation and legacy batches, discarding arbitrary labels and badge counts', () => {
  const props = { ...event.properties, element: 'menu_for_you', has_badge: true, navigation_layout: 'drawer_v1' };
  const [clean] = cleanClientBatch([{ ...event, event: 'gulyai_element_clicked', properties: props }], 100000);
  assert.deepEqual(clean.properties, props);
  assert.deepEqual(cleanProperties({ has_badge: 7, navigation_layout: 'private text' }), {});
  assert.deepEqual(cleanClientBatch([event], 100000)[0].properties, { screen: 'map' });
});

test('accepts Iskra funnel telemetry, strips tip text, and enforces required Iskra fields', () => {
  const meetupId = '0123456789abcdef01234567';
  const [introShown] = cleanClientBatch([{
    ...event,
    event: 'gulyai_iskra_shown',
    properties: { screen: 'map', iskra_mode: 'intro', iskra_source: 'intro', iskra_step: 2, text: 'secret tip text' }
  }], 100000);
  assert.deepEqual(introShown.properties, { screen: 'map', iskra_mode: 'intro', iskra_source: 'intro', iskra_step: 2 });

  const [eventClick] = cleanClientBatch([{
    ...event,
    event: 'gulyai_iskra_action_clicked',
    properties: { screen: 'map', iskra_mode: 'tip', iskra_action: 'open_events', iskra_source: 'sonnet', meetup_id: meetupId.toUpperCase() }
  }], 100000);
  assert.deepEqual(eventClick.properties, {
    screen: 'map',
    iskra_mode: 'tip',
    iskra_action: 'open_events',
    iskra_source: 'sonnet',
    meetup_id: meetupId
  });

  // meetup_id is stripped when iskra_action is not open_events (e.g. open_chat targetId must never leak)
  const [chatClick] = cleanClientBatch([{
    ...event,
    event: 'gulyai_iskra_action_clicked',
    properties: { screen: 'map', iskra_mode: 'tip', iskra_action: 'open_chat', iskra_source: 'sonnet', meetup_id: meetupId, targetId: '123456789' }
  }], 100000);
  assert.deepEqual(chatClick.properties, {
    screen: 'map',
    iskra_mode: 'tip',
    iskra_action: 'open_chat',
    iskra_source: 'sonnet'
  });

  assert.throws(() => cleanClientBatch([{ ...event, event: 'gulyai_iskra_action_clicked', properties: { screen: 'map', iskra_mode: 'tip' } }], 100000));
  assert.throws(() => cleanClientBatch([{ ...event, event: 'gulyai_iskra_shown', properties: { screen: 'map' } }], 100000));
  assert.deepEqual(cleanProperties({ iskra_step: 9, iskra_mode: 'custom', iskra_action: 'arbitrary' }), {});
});

test('city events are server-only and never contain locations or user input', () => {
  const raw = {screen:'people',cityId:'minsk',coordinates:[1,2],frequentCityIds:['nesvizh'],element:'people_filters',search_scope:'selected'};
  for (const name of ['gulyai_city_search_used','gulyai_frequent_cities_saved','gulyai_cross_city_wave_sent']) {
    assert.throws(()=>cleanClientBatch([{...event,event:name,properties:raw}],100000));
    assert.deepEqual(cleanProperties(raw,name),name==='gulyai_city_search_used'?{search_scope:'selected'}:{});
  }
  assert.deepEqual(cleanProperties({search_scope:'nesvizh'},'gulyai_city_search_used'),{});
});
