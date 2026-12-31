const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { User } = require('../dist/models/User');
const { LEGAL_VERSION } = require('../dist/legalVersion');
const { hasPlusAccess, addPlusLooks, placeBoosts, recordBoostViews, canSeeHidden, setupPlusRoutes } = require('../dist/plusAccess');

// Local opt-in. The app, cron jobs, bot and analytics are never started.
test('closed trial, expiry, styling and private visibility', { skip: !/^\d{4,5}$/.test(process.env.PLUS_TEST_PORT || '') }, async t => {
  const port = Number(process.env.PLUS_TEST_PORT);
  if (port < 1024 || port > 65535) throw new Error('Use a local test port');
  process.env.POSTHOG_ENABLED = '0';
  process.env.NODE_ENV = 'development';
  delete process.env.RENDER;
  delete process.env.TELEGRAM_BOT_TOKEN;
  const admin = 999001, other = 999002, outside = 999003;
  process.env.ADMIN_TELEGRAM_IDS = [admin, outside].join(',');
  delete process.env.SUPPORT_OWNER_ID;
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/test_plus_' + randomUUID().replaceAll('-', ''), { serverSelectionTimeoutMS: 3000 });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  await User.collection.insertMany([admin,other,outside].map(telegramId => ({
    telegramId, firstName:'Test', username: 'test_' + telegramId, age: 30, ageConfirmed: true, isProfileActive: true,
    hasAgreedToRules: true, profileCompleted: true, legalVersion: LEGAL_VERSION
  })));
  const app = express();
  app.use(express.json());
  setupPlusRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  async function send(op, data = {}, status = 200) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/plus', {
      method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ op, ...data })
    });
    const text = await res.text();
    assert.equal(res.status, status, op + ' ' + text);
    if (res.ok && text) return JSON.parse(text);
  }
  assert.equal((await send('state')).enabled, false);
  await send('list', {}, 403);
  await send('grant', { id: admin, tier:'club' }, 403);
  await send('boost', {}, 403);
  process.env.SUPPORT_OWNER_ID = String(admin);
  assert.equal((await send('state')).owner, true);
  assert.equal((await send('resolve',{query:'@TEST_999002'})).id, other);
  const [entry] = await send('grant', {id:other,tier:'plus'});
  assert.equal(entry.level,'plus');
  assert.equal(await hasPlusAccess(other),true);
  assert.equal(await hasPlusAccess(outside),false);
  assert.equal((await User.findOne({telegramId:other}).lean()).plusPreview, undefined);
  await send('look', {material:'kraft',badge:true});
  const cards = [{telegramId:admin}];
  await addPlusLooks(outside,cards);
  assert.equal(cards[0].plusLook,undefined);
  await addPlusLooks(other,cards);
  assert.deepEqual(cards[0].plusLook,{material:'kraft',badge:true});
  await send('track',{action:'unrecognized'},400);
  const placements = () => [{ telegramId:outside },{ telegramId:admin }];
  await send('boost');
  await send('boost',{},409);
  const a = placements(), b = placements();
  await placeBoosts(outside, a, () => false, 0, 10);
  await placeBoosts(other, b, () => false, 0, 10);
  assert.equal(a[0].telegramId,outside);
  assert.equal(b[0].telegramId,admin);
  await recordBoostViews(other,[admin,admin]);
  assert.equal((await send('state')).boostViews,1);
  await send('hide',{value:true});
  assert.equal(await canSeeHidden(other,admin),false);
  await mongoose.connection.collection('reactions').insertOne({fromTelegramId:admin,toTelegramId:other,type:'like'});
  assert.equal(await canSeeHidden(other,admin),true);
  await send('boost',{},409);
  await send('revoke',{id:other});
  assert.equal(await hasPlusAccess(other),false);
  await User.collection.updateOne({telegramId:admin},{$set:{'plusPreview.until':new Date(Date.now()+3600000),'plusPreview.level':'plus'}});
  process.env.SUPPORT_OWNER_ID = String(outside);
  assert.equal((await send('state')).level,'plus');
  await send('look',{ material:'kraft',badge:true },403);
  await send('list', {},403);
  await User.collection.updateOne({telegramId:admin},{$set:{'plusPreview.until':new Date(0)}});
  const expired=await send('state');
  assert.equal(expired.enabled,false);
  assert.equal(expired.hidden,true);
  await send('look',{material:'linen',badge:false},403);
  assert.equal((await send('hide',{value:false})).hidden,false);
});
