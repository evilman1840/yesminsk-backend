import type { mongo } from 'mongoose';
import { setTimeout as sleep } from 'node:timers/promises';
import { invitation } from './newYearMail';

const campaign = 'ny2027-mail';
type Run = { _id: string; state: string; release: string; until: Date };
type Answer = {
  ok?: boolean;
  result?: { message_id?: number; chat?: { id?: number }; username?: string };
  error_code?: number;
  parameters?: { retry_after?: number };
};
type Letter = {
  _id: mongo.ObjectId;
  delivery: string;
  expiresAt: Date;
  attempts?: number;
  sentAt?: Date;
};
type Call = (method: string, body: object) => Promise<Answer>;

// A lost response can mean a successful send. Only an explicit rate limit is retryable.
export async function sendLetter(
  db: mongo.Db,
  account: mongo.ObjectId,
  call: Call,
) {
  const letters = db.collection<Letter>('newYear2027Letters');
  const user = await db
    .collection('users')
    .findOne(
      {
        _id: account,
        hasAgreedToRules: true,
        isBanned: { $ne: true },
        canMessage: true,
        botBlockedAt: null,
      },
      { projection: { telegramId: 1 } },
    );
  const id = user?.telegramId;
  if (!Number.isSafeInteger(id) || id <= 0) {
    await letters.updateOne(
      { _id: account, delivery: 'pending' },
      { $set: { delivery: 'skipped' } },
    );
    return 0;
  }
  const claim = await letters.findOneAndUpdate(
    { _id: account, delivery: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { delivery: 'sending' }, $inc: { attempts: 1 } },
    { returnDocument: 'after', includeResultMetadata: false },
  );
  if (!claim) return 0;
  const reply: Answer = await call('sendMessage', {
    ...invitation,
    chat_id: id,
  }).catch(() => ({}));
  const ok =
    reply.ok && reply.result?.chat?.id === id && reply.result?.message_id;
  const delay =
    reply.error_code === 429
      ? Math.max(1, Number(reply.parameters?.retry_after) || 5) + 1
      : 0;
  const delivery = ok
    ? 'sent'
    : delay && (claim.attempts || 0) < 6
      ? 'pending'
      : reply.error_code === 403
        ? 'blocked'
        : reply.error_code
          ? 'rejected'
          : 'unknown';
  await letters.updateOne(
    { _id: account, delivery: 'sending' },
    { $set: { delivery, ...(ok ? { sentAt: new Date() } : {}) } },
  );
  if (delivery === 'blocked')
    await db
      .collection('users')
      .updateOne(
        { _id: account, telegramId: id },
        { $set: { canMessage: false, botBlockedAt: new Date() } },
      );
  return delay * 1000;
}

// No automatic audience selection. A local, reviewed snapshot and a separate,
// short-lived approval for this exact Render release are both required.
export async function runNewYearMail(db: mongo.Db) {
  const {
    RENDER,
    RENDER_GIT_COMMIT: release,
    TELEGRAM_BOT_TOKEN: token,
  } = process.env;
  const end = Math.min(
    Date.now() + 45 * 60_000,
    Date.parse('2026-12-31T21:00:00Z'),
  );
  if (!RENDER || !release || !token || Date.now() >= end) return;
  const runs = db.collection<Run>('migrations');
  const letters = db.collection<Letter>('newYear2027Letters');
  const gate = { _id: campaign, release };
  const call: Call = async (method, body) => {
    const response = await fetch(
      'https://api.telegram.org/bot' + token + '/' + method,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      },
    );
    return (await response.json()) as Answer;
  };
  while (Date.now() < end) {
    const job = await runs.findOne({ ...gate, until: { $gt: new Date() } });
    if (job?.state === 'approved') break;
    if (job?.state === 'done' || job?.state === 'running') return;
    await sleep(6000);
  }
  if (Date.now() >= end) return;
  const bot = await call('getMe', {});
  if (!bot.ok || bot.result?.username?.toLowerCase() !== 'yesminsk_app_bot')
    return;
  const claimed = await runs.updateOne(
    { ...gate, state: 'approved', until: { $gt: new Date() } },
    { $set: { state: 'running' } },
  );
  if (!claimed.modifiedCount) return;
  let resumeAt = 0;
  let previous = process.cpuUsage();
  let measured = performance.now();
  while (
    Date.now() < end &&
    (await runs.findOne({
      ...gate,
      state: 'running',
      until: { $gt: new Date() },
    }))
  ) {
    // Leave headroom for interactive requests on the half-core Render instance.
    const cpu = process.cpuUsage(previous);
    const elapsed = performance.now() - measured;
    previous = process.cpuUsage();
    measured = performance.now();
    if (elapsed > 1000 && (cpu.user + cpu.system) / (elapsed * 1000) > 0.32) {
      await sleep(6000);
      continue;
    }
    const batch = await letters
      .find(
        { delivery: 'pending', expiresAt: { $gt: new Date() } },
        { projection: { _id: 1 } },
      )
      .limit(16)
      .toArray();
    if (!batch.length) {
      await runs.updateOne(
        { ...gate, state: 'running' },
        { $set: { state: 'done' } },
      );
      return;
    }
    const inFlight = new Set<Promise<void>>();
    let failed = false;
    for (const row of batch) {
      if (failed || resumeAt > Date.now()) break;
      if (inFlight.size >= 3) await Promise.race(inFlight);
      if (failed || resumeAt > Date.now()) break;
      const task = sendLetter(db, row._id, call)
        .then((wait) => {
          if (wait) resumeAt = Math.max(resumeAt, Date.now() + wait);
        })
        .catch(() => {
          failed = true;
        })
        .finally(() => inFlight.delete(task));
      inFlight.add(task);
      await sleep(260);
    }
    await Promise.all(inFlight);
    if (failed) throw Error('Mail batch interrupted');
    if (resumeAt > Date.now()) await sleep(resumeAt - Date.now());
  }
}
