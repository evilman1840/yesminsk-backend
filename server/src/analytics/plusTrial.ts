import { randomInt } from 'node:crypto';
import type { Types } from 'mongoose';
import { User, type IUser } from '../models/User';
import { LEGAL_VERSION } from '../legalVersion';
import { analyticsAvailableFor, captureAnalytics } from './index';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const experiment = 'plus_aa_v1';
type Assignment = NonNullable<IUser['plusRehearsal']>;
type Group = Assignment['variant'];
type Stratum = Assignment['stratum'];

// A/A only. No UI, entitlements, automatic start on deploy or restart of an existing window.
function startTime(): number {
  const value = process.env.PLUS_AA_START_AT || '';
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value.replace('Z', '.000Z') ? time : NaN;
}

const allowed = {
  hasAgreedToRules: true, legalVersion: LEGAL_VERSION, isBanned: { $ne: true }
};

// Four counters with no account identifiers. Randomly order each pair of slots AB or BA.
// A competing login can leave a slot unused, but can never create a second assignment.
async function nextGroup(stratum: Stratum): Promise<Group> {
  const counters = User.db.collection<{ _id: string; first: boolean; variant: Group }>('plusAaCounters');
  const random: Group = randomInt(2) ? 'a' : 'b';
  const slot = await counters.findOneAndUpdate({ _id: experiment + ':' + stratum }, [
    { $set: {
      first: { $ne: ['$first', true] },
      variant: { $cond: [
        { $eq: ['$first', true] },
        { $cond: [{ $eq: ['$variant', 'a'] }, 'b', 'a'] },
        random
      ] }
    } }
  ], { upsert: true, returnDocument: 'after', includeResultMetadata: false });
  if (!slot) throw new Error('No rehearsal slot');
  return slot.variant;
}

export async function enrollPlusRehearsal(id: number, now = new Date()): Promise<void> {
  const elapsed = now.getTime() - startTime();
  if (!(elapsed >= 0 && elapsed < WEEK) || id === 999001 || !analyticsAvailableFor(id)) return;
  const eligible = {
    ...allowed, telegramId: id, profileCompleted: true, age: { $gte: 18, $lte: 99 },
    isProfileActive: { $ne: false }, hiddenByReports: { $ne: true }, plusRehearsal: { $exists: false }
  };
  const person = await User.findOne(eligible, { cityId: 1, createdAt: 1 })
    .lean<{ _id: Types.ObjectId; cityId?: string; createdAt?: Date }>();
  if (!person) return;
  const city = (person.cityId || 'minsk') === 'minsk' ? 'minsk' : 'other';
  const age = now.getTime() - (person.createdAt || person._id.getTimestamp()).getTime();
  const stratum: Stratum = `${city}_${age < WEEK ? 'new' : 'returning'}`;
  const variant = await nextGroup(stratum);
  const assignment: Assignment = { assignedAt: now, variant, stratum };
  const result = await User.updateOne({ ...eligible, _id: person._id },
    { $set: { plusRehearsal: assignment } }, { timestamps: false });
  if (result.modifiedCount === 1) {
    captureAnalytics(id, 'gulyai_plus_assigned', { experiment, variant }, now.getTime());
  }
}

// Match AND dialog must be inside this person's own [start, start + 168 h).
// The first successful write wins even when two different pairs qualify at once.
export async function recordPlusMilestone(
  id: number, matchedAt: Date, dialogAt?: Date
): Promise<void> {
  const at = dialogAt || matchedAt;
  const start = startTime();
  if (!Number.isFinite(start) || matchedAt.getTime() < start || at < matchedAt ||
      at.getTime() >= start + 2 * WEEK || !analyticsAvailableFor(id)) return;
  const field = dialogAt ? 'plusRehearsal.newDialogAt' : 'plusRehearsal.newConnectionAt';
  const updated = await User.findOneAndUpdate({
    ...allowed, telegramId: id, [field]: { $exists: false },
    'plusRehearsal.assignedAt': { $gte: new Date(start), $lt: new Date(start + WEEK),
      $gt: new Date(at.getTime() - WEEK), $lte: matchedAt }
  }, { $set: { [field]: at } }, {
    new: true, projection: { plusRehearsal: 1 }, timestamps: false
  }).lean();
  const variant = updated?.plusRehearsal?.variant;
  if (variant) captureAnalytics(id, dialogAt ? 'gulyai_plus_new_dialog' : 'gulyai_plus_new_connection',
    { experiment, variant }, at.getTime());
}
