const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const port = Number(process.env.CHAT_TEST_PORT);

test(
  'admin /stats counts only new two-way conversations after both first-round answers',
  { skip: !port },
  async (t) => {
    assert(Number.isInteger(port) && port > 1024 && port < 65536);
    process.env.ADMIN_TELEGRAM_IDS = '101';
    process.env.NODE_ENV = 'test';
    process.env.TELEGRAM_BOT_TOKEN = crypto.randomUUID();
    global.fetch = async () => {
      throw Error('External requests disabled');
    };
    const sent = [];
    require('../dist/utils/telegramNotify').sendTelegramMessage = async (_, text) => sent.push(text);
    const { handleStatsCommand } = require('../dist/stats');
    const { anyaChatNoteStatsLines } = require('../dist/directChatAnya');
    const { DirectChatNote } = require('../dist/models/DirectChatNote');
    const { DirectMessage } = require('../dist/models/DirectMessage');
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/anya_stats_' + crypto.randomBytes(8).toString('hex'));
    t.after(async () => {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    });
    const now = new Date();
    const at = (seconds) => new Date(+now + seconds * 1000);
    assert.deepEqual(await anyaChatNoteStatsLines(now), []);
    const expiresAt = at(3600);
    async function pair(pairKey, times, ids = [1, 2], overrides = {}) {
      const answers = ids.map((userId, i) => ({ userId, answeredAt: at(i ? -60 : -70) }));
      await DirectChatNote.collection.insertOne({
        pairKey,
        createdAt: at(-120),
        expiresAt,
        rounds: [{ answers }],
        ...overrides
      });
      if (times.length)
        await DirectMessage.collection.insertMany(
          times.map((s, i) => ({
            pairKey,
            senderId: (i % 2) + 1,
            clientId: String(i),
            createdAt: at(s),
            expiresAt
          }))
        );
    }
    await pair('none', [], []);
    await pair('single', [-50, -40, -30, -20], [1]);
    await pair('earlier', [-65, -50, -40, -30, -20, -10]);
    await pair('same-instant', [-60, -50, -40, -30]);
    await pair('one-speaker', [-50]);
    await pair('short', [-50, -40, -30]);
    await pair('long', [-50, -40, -30, -20]);
    await DirectChatNote.collection.updateOne(
      { pairKey: 'long' },
      {
        $push: {
          rounds: {
            answers: [
              { userId: 1, answeredAt: at(-10) },
              { userId: 2, answeredAt: at(-5) }
            ]
          }
        }
      }
    );
    await DirectMessage.collection.insertOne({
      pairKey: 'long',
      senderId: 1,
      createdAt: at(-90),
      expiresAt: at(-1)
    });
    await pair('old', [-50, -40, -30, -20], [1, 2], { createdAt: at(-8 * 86400) });
    await pair('duplicate', [-50, -40, -30, -20], [1, 1]);
    const cmd = (id) => handleStatsCommand({ from: { id }, chat: { id }, text: '/stats' });
    assert.equal(await cmd(102), false);
    assert.equal(sent.length, 0);
    assert.equal(await cmd(101), true);
    const report = sent.join('\n');
    assert.match(report, /пар с новыми вопросами: 8/);
    assert.match(report, /хотя бы один: 7 · оба: 5/);
    assert.match(report, /писали оба\): 2 · из них по 2\+ сообщения от каждого: 1/);
    assert(sent.every((part) => part.length <= 4096));
  }
);
