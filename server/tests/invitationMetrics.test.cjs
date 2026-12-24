const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync, symlinkSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const out = mkdtempSync(join(tmpdir(), 'gulyai-invitations-'));
process.on('exit', () => rmSync(out, {recursive:true,force:true}));
execFileSync(process.execPath,['node_modules/typescript/bin/tsc','src/invitationMetrics.ts','--outDir',out,'--module','commonjs','--target','es2022','--skipLibCheck','--esModuleInterop']);
symlinkSync(join(process.cwd(),'node_modules'),join(out,'node_modules'),'dir');
const {InvitationMetric, invitationLines, readOrigin, setupInvitationMetrics, recordInvitationCreated} = require(join(out,'invitationMetrics.js'));
const analytics = require(join(out,'analytics/index.js'));
const {cleanProperties} = require(join(out,'analytics/validation.js'));
const origin = {screen:'people',card:'note',flow:'00000000-0000-4000-8000-000000000001'};

test('No text, intent, flow, Telegram ID or note number sent to PostHog', () => {
  const raw={...origin,invitation_card:'note',text:'private',openToSerious:true,telegramId:42,idea:31};
  assert.deepEqual(readOrigin(raw),origin);
  assert.equal(readOrigin({...raw,card:'private'}),null);
  assert.equal(readOrigin({...raw,flow:'bad'}),null);
  assert.deepEqual(cleanProperties(raw,'gulyai_invitation_created'),{screen:'people',invitation_card:'note'});
  assert.deepEqual(cleanProperties(raw,'gulyai_screen_viewed'),{screen:'people'});
});

test('Unique people across feeds, independent actions, two publications by one author',()=>{
  const row=(telegramId,step,screen='people',n=1,card='note')=>({_id:{telegramId,step,screen,card},n});
  const result=invitationLines([row(1,'seen'),row(1,'seen','meetups'),row(2,'seen'),row(1,'clicked','people',4),
    row(1,'clicked','meetups'),row(2,'clicked'),row(1,'form_opened'),row(1,'created','people',2),row(2,'created','people',1,'own')]);
  assert.match(result[2],/2 → 2 → 1 → 1 \(50%\) · сходок 2/);
  assert.match(result[3],/1 → 1 → 0 → 0/);
  assert.match(result[5],/сходок 1/);
  assert.doesNotMatch(invitationLines([]).join(' '),/NaN|Infinity/);
});

test('Client cannot report publication, duplicate delivery is ignored, ordinary creations excluded', async t=>{
  let route;
  setupInvitationMetrics({post:(...args)=>{route=args.at(-1)}});
  const keys=new Set(), sent=[];
  t.mock.method(InvitationMetric,'updateOne',async key=>{
    const before=keys.size;keys.add(JSON.stringify(key));return {upsertedCount:keys.size-before};
  });
  t.mock.method(analytics,'captureAnalytics',(...args)=>sent.push(args));
  const post=step=>route({body:{...origin,step,telegramId:90},telegramUser:{id:42}},{sendStatus:s=>s});
  assert.equal(await post('created'),400);
  for(const step of ['seen','clicked','clicked','form_opened'])assert.equal(await post(step),204);
  recordInvitationCreated(42,undefined,'ordinary');
  recordInvitationCreated(42,origin,'first');
  recordInvitationCreated(42,origin,'first');
  recordInvitationCreated(42,origin,'second');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent.map(e=>e[1]),['seen','clicked','form_opened','created','created'].map(s=>'gulyai_invitation_'+s));
  assert.ok(sent.every(e=>e[0]===42));
});
