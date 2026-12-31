const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
require('ts-node/register/transpile-only');
const mongoose = require('mongoose');
const { User } = require('../src/models/User');
const { Reaction } = require('../src/models/Reaction');
const { DirectMessage } = require('../src/models/DirectMessage');
const { LEGAL_VERSION } = require('../src/legalVersion');
const { cleanClientBatch, cleanProperties } = require('../src/analytics/validation');
const { shutdownAnalytics } = require('../src/analytics');
const { recordDialog, recordFirstMatch } = require('../src/analytics/dialog');
const { enrollPlusRehearsal, recordPlusMilestone } = require('../src/analytics/plusTrial');

test('only the server can claim outcomes, experiment fields do not leak to other events', () => {
  const props = { experiment: 'plus_aa_v1', variant: 'a', telegramId: 123, peerId: 456,
    screen: 'people', day: 1, stratum: 'minsk_new', text: 'private', isSupporter: true };
  for (const suffix of ['plus_assigned', 'plus_new_connection', 'plus_new_dialog', 'direct_chat_dialog_participant']) {
    const event = 'gulyai_' + suffix;
    assert.throws(() => cleanClientBatch([{ id: randomUUID(), session_id: randomUUID(), event, at: Date.now(), properties: props }]));
    assert.deepEqual(cleanProperties(props, event), suffix.startsWith('plus_') ? { experiment: 'plus_aa_v1', variant: 'a' } : {});
    assert.deepEqual(cleanProperties({ ...props, variant: 'private' }, event), {});
  }
  assert.deepEqual(cleanProperties(props, 'gulyai_screen_viewed'), { screen: 'people' });
});

test('missing or invalid start never connects to MongoDB or enrolls anyone', async () => {
  for (const start of ['', 'tomorrow', '2027-02-30T00:00:00Z', '2030-01-01T00:00:00Z']) {
    process.env.PLUS_AA_START_AT = start;
    await enrollPlusRehearsal(1, new Date('2027-01-01T00:00:00Z'));
  }
  delete process.env.PLUS_AA_START_AT;
});

// Opt in with an absolute path to a local mongod. Never use a supplied URI or boot the app.
async function isolatedMongo(t) {
  const temp = mkdtempSync(join(tmpdir(), 'gulyai-plus-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.env.TEST_MONGOD_BIN, ['--dbpath', temp, '--bind_ip', '127.0.0.1',
    '--port', String(port), '--nounixsocket', '--logpath', join(temp, 'db.log')],
    { stdio: 'ignore', env: { PATH: process.env.PATH } });
  const exited = once(child, 'exit');
  t.after(async () => {
    await mongoose.disconnect();
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
  });
  const uri = 'mongodb://127.0.0.1:' + port + '/test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000, directConnection: true });
  assert.equal(child.exitCode, null);
  await Promise.all([Reaction.init(), DirectMessage.init(), User.init()]);
}

test('rehearsal and two-sided dialogs with an isolated local database', {
  skip: !process.env.TEST_MONGOD_BIN && 'Set TEST_MONGOD_BIN to run isolated Mongo integration'
}, async t => {
  const output = [];
  const original = global.fetch;
  global.fetch = async (_url, req) => {
    output.push(...JSON.parse(req.body).batch);
    return { ok: true, status: 200 };
  };
  t.after(async () => { await shutdownAnalytics(); global.fetch = original; });
  await isolatedMongo(t);
  const base = Date.now() - 3_600_000;
  const start = new Date(base - base % 1000);
  const at = ms => new Date(+start + ms);
  const week = 168 * 3_600_000;
  Object.assign(process.env, {
    POSTHOG_ENABLED: '1', POSTHOG_PROJECT_TOKEN: 'phc_test', POSTHOG_HOST: 'https://eu.i.posthog.com',
    ADMIN_TELEGRAM_IDS: '11', POSTHOG_EXCLUDE_TELEGRAM_IDS: '12',
    PLUS_AA_START_AT: start.toISOString().replace('.000Z','Z')
  });
  const rows = Array.from({ length: 28 }, (_, i) => ({
    telegramId: i + 1, analyticsId: randomUUID(), age: 30, cityId: 'minsk', createdAt: at(-500),
    hasAgreedToRules: true, profileCompleted: true, legalVersion: LEGAL_VERSION
  }));
  const key = id => rows[id-1].analyticsId;
  rows[2].cityId = rows[3].cityId = 'grodno';
  rows[2].createdAt = rows[3].createdAt = at(-week);
  rows[14].createdAt = rows[15].createdAt = at(-week);
  rows[16].cityId = rows[17].cityId = 'grodno';
  Object.assign(rows[4], { profileCompleted: false });
  rows[5].legalVersion = 'old';
  rows[6].hasAgreedToRules = false;
  rows[7].isBanned = true;
  rows[8].hiddenByReports = true;
  rows[9].isProfileActive = false;
  await User.collection.insertMany(rows);
  const data = async id => (await User.findOne({ telegramId: id }).select('+plusRehearsal').lean()).plusRehearsal;
  const flush = async () => {
    // Capture resolves anonymous keys asynchronously after the database writes.
    await delay(80);
    await shutdownAnalytics();
  };
  const events = (name, id) => output.filter(r => r.event === 'gulyai_' + name && (!id || r.distinct_id === key(id)));
  const match = async (a, b, ms) => {
    await Reaction.create([
      { fromTelegramId: a, toTelegramId: b, type: 'like', likedAt: at(ms-50) },
      { fromTelegramId: b, toTelegramId: a, type: 'like', likedAt: at(ms) }
    ]);
    await Promise.all([recordFirstMatch(a,b),recordFirstMatch(b,a)]);
  };
  const send = async (a, b, ms, clientId = randomUUID()) => {
    const pairKey = [Math.min(a,b),Math.max(a,b)].join(':');
    await DirectMessage.create({ pairKey, senderId: a, recipientId: b, clientId, text: 'local',
      createdAt: at(ms), expiresAt: at(week+ms) });
  };
  await t.test('eligibility, four strata, fixed groups and simultaneous app opens', async () => {
    for (let id = 1; id <= 12; id++) await enrollPlusRehearsal(id, at(0));
    for (let id = 5; id <= 12; id++) assert.equal(await data(id), undefined);
    assert.equal((await data(1)).stratum, 'minsk_new');
    assert.equal((await data(3)).stratum, 'other_returning');
    for (const id of [1,3]) assert.notEqual((await data(id)).variant, (await data(id+1)).variant);
    const before = await data(1);
    await User.updateOne({ telegramId: 1 }, { $set: { cityId: 'other' } });
    await enrollPlusRehearsal(1, at(100));
    assert.deepEqual(await data(1), before);
    assert.equal((await User.findOne({ telegramId: 1 }).lean()).plusRehearsal, undefined);
    await Promise.all(Array.from({ length: 6 }, () => enrollPlusRehearsal(13, at(200))));
    for (let id = 15; id <= 18; id++) await enrollPlusRehearsal(id, at(0));
    assert.equal((await data(15)).stratum, 'minsk_returning');
    assert.equal((await data(17)).stratum, 'other_new');
    for (const id of [15,17]) assert.notEqual((await data(id)).variant, (await data(id+1)).variant);
    await enrollPlusRehearsal(14, at(-1));
    await enrollPlusRehearsal(14, at(week));
    assert.equal(await data(14), undefined);
    await flush();
    assert.equal(events('plus_assigned').length, 9);
    assert.equal(events('plus_assigned',13).length, 1);
    assert.equal(events('plus_assigned',1)[0].timestamp, start.toISOString());
  });

  await t.test('game messages excluded, both people get credit, one record per pair even under races', async () => {
    await match(2,1,1000);
    await send(2,1,1010,'five-q-test');
    await send(1,2,1020,'five-a-test');
    await send(1,2,1030);
    await send(2,1,1040);
    await send(1,2,1050);
    await recordDialog(1,2,'1:2',at(1050));
    assert.equal(await Reaction.countDocuments({ directChatDialogDone: true }),0);
    await send(2,1,1060);
    await Promise.all([recordDialog(2,1,'1:2',at(1070)),recordDialog(1,2,'1:2',at(1080))]);
    await recordDialog(1,2,'1:2',at(1090));
    await flush();
    assert.equal(await Reaction.countDocuments({ directChatDialogDone: true, directChatDialogAt: at(1060) }),2);
    assert.equal(events('direct_chat_dialog_started').length,1);
    assert.equal(events('direct_chat_dialog_participant').length,2);
    for (const id of [1,2]) {
      assert.equal(events('direct_chat_dialog_participant',id).length,1);
      assert.equal(events('plus_new_connection',id).length,1);
      assert.equal(events('plus_new_dialog',id).length,1);
      const day = new Date(at(1060).getTime() + 3 * 3600000);
      day.setUTCHours(-3,0,0,0);
      assert.equal(events('plus_new_dialog',id)[0].timestamp, day.toISOString());
      assert.equal(events('plus_new_connection',id)[0].timestamp, day.toISOString());
      assert.equal(events('direct_chat_dialog_participant',id)[0].timestamp, day.toISOString());
      assert.equal(events('plus_new_dialog',id)[0].properties.variant,(await data(id)).variant);
    }
    await Reaction.updateMany({}, { $set: { likedAt: at(5000) } });
    await recordFirstMatch(1,2);
    assert.equal((await Reaction.findOne({ fromTelegramId: 1 }).lean()).firstMatchedAt.getTime(), +at(1000));
  });

  await t.test('individual windows, no credit for old mutuals, one success across different pairs', async () => {
    await recordPlusMilestone(3, at(-1),at(100));
    await recordPlusMilestone(3, at(10),at(week));
    await recordPlusMilestone(3, at(10),at(9));
    assert.equal((await data(3)).newDialogAt,undefined);
    await Promise.all([recordPlusMilestone(3,at(0),at(week-1)),recordPlusMilestone(3,at(1),at(week-1))]);
    await recordPlusMilestone(13,at(10),at(300));
    assert.equal((await data(13)).newDialogAt,undefined);
    await recordPlusMilestone(13,at(200),at(week+199));
    assert.equal(+(await data(13)).newDialogAt, +at(week+199));
    await flush();
    assert.equal(events('plus_new_dialog',3).length,1);
    assert.equal(events('plus_new_dialog',13).length,1);
  });

  await t.test('one person with two new pairs and a transient write failure', async () => {
    for (const other of [16,17]) {
      await match(15,other,1100);
      for (const ms of [1110,1130]) { await send(15,other,ms); await send(other,15,ms+5); }
    }
    const update = Reaction.updateOne;
    let failed = false;
    Reaction.updateOne = function (...args) {
      if (!failed) { failed = true; throw new Error('test failure'); }
      return update.apply(this,args);
    };
    try {
      await Promise.all([recordDialog(15,16,'15:16',at(1200)),recordDialog(17,15,'15:17',at(1200))]);
    } finally { Reaction.updateOne = update; }
    await flush();
    assert.equal(failed,true);
    assert.equal(await Reaction.countDocuments({ toTelegramId: 15, directChatDialogDone: true }),2);
    assert.equal(events('direct_chat_dialog_participant',15).length,2);
    assert.equal(events('plus_new_connection',15).length,1);
    assert.equal(events('plus_new_dialog',15).length,1);
  });

  await t.test('legacy chat, permissions rechecked for each participant, no personal attributes sent', async () => {
    await Reaction.create([
      { fromTelegramId: 3, toTelegramId: 4, type: 'like', firstMoveAt: at(-week), likedAt: at(10) },
      { fromTelegramId: 4, toTelegramId: 3, type: 'like', firstMoveAt: at(-week), likedAt: at(20) }
    ]);
    await recordFirstMatch(4,3);
    await User.updateOne({ telegramId: 3 }, { $set: { isBanned: true } });
    for (const n of [50,70]) { await send(3,4,n); await send(4,3,n+10); }
    await recordDialog(4,3,'3:4',at(90));
    await flush();
    assert.equal(events('direct_chat_dialog_participant',4).length,1);
    assert.equal(events('direct_chat_dialog_participant',3).length,0);
    assert.equal(events('plus_new_dialog',4).length,0);
    assert.equal(events('plus_new_connection',4).length,0);
    for (const item of output) {
      const allowed = ['experiment','variant','$process_person_profile','$geoip_disable','$ip','app','analytics_schema','origin'];
      assert.ok(Object.keys(item.properties).every(k => allowed.includes(k)));
      assert.equal(item.properties.origin, 'server');
    }
  });
});
