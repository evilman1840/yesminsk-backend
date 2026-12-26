const {test}=require('node:test');
const assert=require('node:assert/strict');
const {approvedPayload,assistantText,tipRequest}=require('../dist/anyaPrivacy');
const {legalAcceptance,LEGAL_VERSION}=require('../dist/legalVersion');
const {hasVisiblePhoto,preferencesAllow,theirPreferencesAllow}=require('../dist/preferences');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const base={stage:'has_matches',goals:['настолки','Мария'],myHighlights:['Мария'],
  cityIgnited:true,hasLocalDiscounts:false,hasOwnPhoto:true,hasBio:true,hasQuestionnaire:true,
  hasActiveWish:false,isProfileActive:true,incomingWaves:0,sentLikesCount:1,matchesCount:2,
  firstName:'Мария',openToCasual:true,bio:'private',cityName:'private',areaName:'private',
  pendingAnyaNote:{peerId:123456,peerName:'Мария',question:'private'},
  silentMatch:{telegramId:654321,firstName:'Мария',sharedGoals:['настолки'],mutualFormat:'casual_match',bioSnippet:'private'},
  warmMatchToMeet:null,upcomingEvents:[{id:'secret123',title:'private',where:'private',friendGoingName:'Мария',matchesMyGoals:true}]};
test('map request contains catalogue values and request-local aliases only',()=>{
  const r=tipRequest(base);
  const input={user:r.user,allowedActions:['open_chat','open_events']};
  const safe=approvedPayload('map_tip',input);
  assert.ok(safe);
  assert.doesNotMatch(JSON.stringify(safe),/Мария|private|secret|123456|654321|casual_match/);
  assert.deepEqual(safe.user.goals,['настолки']);
  assert.equal(r.resolve('open_chat','newChat').id,'654321');
  assert.equal(r.resolve('open_chat','note').id,'123456');
  assert.equal(r.resolve('open_events','event0').id,'secret123');
  assert.equal(r.resolve('open_chat','event0'),null);
  assert.equal(r.resolve('open_chat','654321'),null);
  assert.equal(r.resolve('open_chat'),null);
  assert.equal(tipRequest({...base,silentMatch:null}).resolve('open_chat','newChat'),null);
  assert.equal(approvedPayload('map_tip',{...input,user:{...r.user,bio:'private'}}),null);
});
test('all AI routes reject unexpected identity and hidden questionnaire fields',()=>{
 const chat={mode:'friendship_first',cityContext:{sameCity:true,isBothMinsk:false},personA:['настолки'],personB:[]};
 const requests={
  chat_opening:{...chat,phase:'opening'},chat_followup:{...chat,phase:'followup',sameChoice:false},
  anya_plaster:{interests:[],interview:{friendAnswer:'Кофе',vibeAnswer:''}},
  anya_plaster_ask:{question:'Как начать?',target:{interests:[]}},
  threads_post:{mode:'meetup',cityName:'{city}',inCity:'{inCity}',userGoals:[],variant:2,cityIgnited:true,mood:'humor',meetup:{title:'{title}',when:'',location:'{where}'}}
 };
 for(const [k,v] of Object.entries(requests)){
   assert.ok(approvedPayload(k,v),k);
   for(const key of ['telegramId','firstName','bio','questionnaire','openToSerious','area','avoidTexts'])
    assert.equal(approvedPayload(k,{...v,[key]:'private'}),null);
 }
 assert.equal(approvedPayload('chat_opening',{...requests.chat_opening,personA:['private']}),null);
 assert.equal(approvedPayload('anya_plaster',{interests:[],interview:{friendAnswer:'',vibeAnswer:'',seriousAnswer:'secret'}}),null);
 assert.equal(approvedPayload('other',{}),null);
 assert.doesNotMatch(assistantText('Маша @foo me@ex.com https://ex.com +375 (29) 111-22-33', ['Маша']), /Маша|@|ex.com|375/);
});
test('no face scan; mutual filter relies on actual main photo',()=>{
 const me={photoOnly:true,avatarUrl:'avatar:1',hasFacePhoto:false};
 for (const p of [{hasFacePhoto:true},{avatarUrl:'https://example.org/no-photo.svg'},{avatarUrl:'avatar:1',photosHidden:true}]) {
  assert.equal(hasVisiblePhoto(p),false);assert.equal(preferencesAllow(p,me),false);assert.equal(preferencesAllow(me,p),false);
 }
 assert.ok(preferencesAllow(me,me));
 assert.ok(theirPreferencesAllow(me).some(x=>x.avatarUrl));
 assert.doesNotMatch(readFileSync(join(__dirname,'../src/app.ts'),'utf8'),/refreshFaceCheck|backfillFaceChecks/);
 assert.equal(require('../dist/faceCheck').FACE_CHECK_ENABLED,false);
});
test('both decisions and current version are mandatory',()=>{
 const ok={termsAccepted:true,privacyAccepted:true};
 for (const body of [null,{}, {...ok,privacyAccepted:false},{...ok,termsAccepted:'true'}]) assert.equal(legalAcceptance(body,LEGAL_VERSION),null);
 assert.equal(legalAcceptance(ok,'old'),null);
 assert.equal(legalAcceptance(ok,LEGAL_VERSION).privacyAcceptedVersion,LEGAL_VERSION);
});
