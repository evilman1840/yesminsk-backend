import { Reaction } from '../models/Reaction';
import { DirectMessage } from '../models/DirectMessage';
import { captureAnalytics } from './index';
import { recordPlusMilestone } from './plusTrial';

// Both directions use the same unique Reaction row as the serialization point.
function canonical(a: number, b: number) {
  return { fromTelegramId: Math.min(a, b), toTelegramId: Math.max(a, b) };
}

// Derived flags can safely be written again. Never replay a pair event on a retry.
async function persistFlag(write: () => PromiseLike<unknown>) {
  try { await write(); }
  catch { await write(); }
}

// Re-read after the write, even if the reverse like wasn't there before the request.
// This also catches simultaneous waves. Run before the coin toss changes firstMoveAt.
export async function recordFirstMatch(a: number, b: number): Promise<void> {
  const pair = canonical(a, b);
  const rows = await Reaction.find({ type: 'like', $or: [
    pair, { fromTelegramId: pair.toTelegramId, toTelegramId: pair.fromTelegramId }
  ] }, { firstMatchedAt: 1, firstMoveAt: 1, likedAt: 1, directChatDialogDone: 1 }).lean();
  if (rows.length !== 2 || rows.some(r => r.firstMatchedAt || r.firstMoveAt || r.directChatDialogDone || !r.likedAt)) return;
  const matchedAt = new Date(Math.max(...rows.map(r => r.likedAt!.getTime())));
  const saved = await Reaction.updateOne({ ...pair, type: 'like', firstMatchedAt: { $exists: false } },
    { $set: { firstMatchedAt: matchedAt } }, { timestamps: false });
  if (saved.modifiedCount === 1) {
    await Promise.all([a, b].map(id => persistFlag(() => recordPlusMilestone(id, matchedAt))));
  }
}

// Only the send-message route accepts these IDs. Game imports use five-q-/five-a-.
// Read timestamps only, never message text, attachments or user-entered values.
const manualMessage = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
async function secondMessage(pairKey: string, senderId: number, now: Date) {
  const messages = await DirectMessage.find({
    pairKey, senderId, expiresAt: { $gt: now }, clientId: manualMessage
  }, { createdAt: 1, _id: 0 }).sort({ createdAt: 1 }).limit(2).lean();
  return messages[1]?.createdAt;
}

export async function recordDialog(sender: number, peer: number, pairKey: string, now: Date): Promise<void> {
  const [mine, theirs] = await Promise.all([
    secondMessage(pairKey, sender, now), secondMessage(pairKey, peer, now)
  ]);
  if (!mine || !theirs) return;
  const at = new Date(Math.max(mine.getTime(), theirs.getTime()));
  const pair = canonical(sender, peer);
  const update = { $set: { directChatDialogDone: true, directChatDialogAt: at } };
  const claimed = await Reaction.findOneAndUpdate(
    { ...pair, type: 'like', directChatDialogDone: { $ne: true } }, update,
    { projection: { firstMatchedAt: 1 }, timestamps: false }
  ).lean();
  if (!claimed) return;

  // Preserve the existing one-event-per-pair series. Count people on a separate series.
  captureAnalytics(sender, 'gulyai_direct_chat_dialog_started', {}, at.getTime());
  for (const id of [sender, peer]) {
    captureAnalytics(id, 'gulyai_direct_chat_dialog_participant', {}, at.getTime());
  }
  const matchedAt = claimed.firstMatchedAt;
  await Promise.all([
    // Both rows are used for in-app statistics and the supporter flow.
    persistFlag(() => Reaction.updateOne({ fromTelegramId: pair.toTelegramId, toTelegramId: pair.fromTelegramId },
      update, { timestamps: false })),
    ...(matchedAt ? [sender, peer].map(id => persistFlag(() => recordPlusMilestone(id, matchedAt, at))) : [])
  ]);
}
