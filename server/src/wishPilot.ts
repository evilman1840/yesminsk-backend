import { createHash } from 'node:crypto';
import { Express, Response } from 'express';
import { model, Schema, Types } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Event, participantPending } from './models/Event';
import { User, IUser } from './models/User';
import { Wish } from './models/Wish';
import { freeSeats, joinBlockReason } from './eventJoin';
import { hasPlusAccess } from './plusAccess';
import { legalVisibleQuery } from './legal';
import { theirPreferencesAllow } from './preferences';
import { arePointsWithinMeters, cityStatusForUser, isEventInUserReach, userAnchorLngLat } from './utils/cityScope';
import { boardgameDraft, boardgameFits, canOfferBoardgameDraft, checkInAvailable } from './wishPilotRules';

// Связь между открытым приглашением и вопросом после встречи. Внутренний
// одноцелевой ключ, без Telegram ID и анкеты. Не передаётся в аналитику.
const visits = new Schema({
  visitor: { type: String, required: true },
  event: { type: Schema.Types.ObjectId, required: true },
  openedAt: { type: Date, required: true },
  joined: Boolean,
  cancelled: Boolean,
  attended: Boolean,
  expiresAt: { type: Date, required: true }
});
visits.index({ visitor: 1, event: 1 }, { unique: true });
visits.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const Visit = model('BoardgameVisit', visits);
const visitorKey = (accountId: unknown) => createHash('sha256').update('boardgames:' + String(accountId)).digest('hex');
export const forgetBoardgameVisits = (accountId: unknown) => Visit.deleteMany({ visitor: visitorKey(accountId) });
const visible = () => ({
  ...legalVisibleQuery(), hasAgreedToRules: true, isBanned: { $ne: true },
  hiddenByReports: { $ne: true }, 'plusPreview.hidden': { $ne: true }
});

async function candidateDraft(me: IUser, radiusKm: number, now: Date) {
  if (!canOfferBoardgameDraft(me.questionnaire)) return;
  const wishes = await Wish.find({
    kind: 'boardgames', status: { $in: ['active', 'matched'] }, windowEnd: { $gt: now },
    telegramId: { $nin: [me.telegramId, ...me.blockedUsers] }
  }).select('telegramId windowStart windowEnd placeId').lean();
  if (!wishes.length) return;
  const others = await User.find({
    ...visible(), isProfileActive: true, profileCompleted: true, blockedUsers: { $ne: me.telegramId },
    telegramId: { $in: wishes.map(w => w.telegramId) }, $and: theirPreferencesAllow(me)
  }).select('telegramId cityId cityName cityCenter areaName locationExact').lean();
  const here = userAnchorLngLat(me);
  const local = new Set(others.filter(person => arePointsWithinMeters(here, userAnchorLngLat(person), radiusKm * 1000)).map(p => p.telegramId));
  return boardgameDraft(wishes.filter(w => local.has(w.telegramId)), now);
}

async function inviteOptions(me: IUser, radiusKm: number, now: Date, statusOnly: boolean) {
  const wishes = statusOnly ? [] : await Wish.find({
    telegramId: me.telegramId, kind: 'boardgames', status: { $in: ['active', 'matched'] }, windowEnd: { $gt: now }
  }).select('telegramId windowStart windowEnd placeId').lean();
  const until = Math.max(+(me.liveStatus?.expiresAt || 0), ...wishes.map(w => +w.windowEnd));
  if (until <= +now) return [];
  const events = await Event.find({
    templateId: 'boardgames', isActive: true, stopWordsHold: { $ne: true },
    category: 'boardgames', tags: { $ne: 'empaths' }, 'participants.telegramId': { $ne: me.telegramId },
    dateTime: { $gt: now, $lte: new Date(until) },
    'creator.telegramId': { $gt: 0, $nin: [me.telegramId, ...me.blockedUsers] },
    _id: { $nin: (me.hiddenEvents || []).filter(id => Types.ObjectId.isValid(id)) }
  }).sort({ dateTime: 1 }).limit(80);
  const eligible = events.filter(ev => boardgameFits(ev, wishes, me.liveStatus, now)
    && ev.location?.coordinates && isEventInUserReach(me, ev.location.coordinates, ev.category, radiusKm)
    && freeSeats(ev) > 0 && !joinBlockReason(ev, me, me.telegramId));
  if (!eligible.length) return [];
  const hosts = new Set(await User.distinct('telegramId', {
    ...visible(), telegramId: { $in: eligible.map(ev => ev.creator.telegramId) }, blockedUsers: { $ne: me.telegramId }
  }));
  return eligible.filter(ev => hosts.has(ev.creator.telegramId));
}

type Outcome = 'wish_joined' | 'wish_cancelled' | 'wish_attended';
async function reconcile(visitor: string, id: number, now: Date, answer?: { eventId: string; attended: boolean }) {
  const rows = await Visit.find({
    visitor, expiresAt: { $gt: now }, ...(answer && { event: answer.eventId })
  }).sort({ openedAt: -1 }).limit(60).lean();
  const outcomes: Outcome[] = [];
  let checkIn: { id: string; title: string; at: Date } | undefined;
  let saved = false;
  if (rows.length) {
    const events = await Event.find({
      _id: { $in: rows.map(r => r.event) }, templateId: 'boardgames', isActive: true, stopWordsHold: { $ne: true }
    }).select('participants creator byRequest cancellations title dateTime durationMinutes');
    for (const ev of events) {
      const row = rows.find(r => String(r.event) === String(ev._id))!;
      const joined = ev.participants.some(p => p.telegramId === id && p.joinedAt >= row.openedAt && !participantPending(ev, p));
      const cancelled = ev.cancellations?.some(c => c.telegramId === id && c.cancelledAt >= row.openedAt && c.via !== 'host');
      if (joined && !row.joined && (await Visit.updateOne({ _id: row._id, joined: { $ne: true } }, { $set: { joined: true } })).modifiedCount) outcomes.push('wish_joined');
      if (cancelled && !row.cancelled && (await Visit.updateOne({ _id: row._id, cancelled: { $ne: true } }, { $set: { cancelled: true } })).modifiedCount) outcomes.push('wish_cancelled');
      if (!joined || row.attended !== undefined || !checkInAvailable(ev.dateTime, ev.durationMinutes, now)) continue;
      if (answer) {
        saved = Boolean((await Visit.updateOne({ _id: row._id, attended: { $exists: false } }, { $set: { attended: answer.attended } })).modifiedCount);
        if (saved && answer.attended) outcomes.push('wish_attended');
      } else if (!checkIn) checkIn = { id: String(ev._id), title: ev.title, at: ev.dateTime };
    }
  }
  return { outcomes, checkIn, saved };
}

export function setupWishPilot(app: Express) {
  app.post('/api/wishes/boardgames', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = req.telegramUser!.id;
      if (!await hasPlusAccess(id)) return res.sendStatus(403);
      const me = await User.findOne({ ...visible(), telegramId: id });
      if (!me) return res.sendStatus(403);
      const visitor = visitorKey(me._id);
      const now = new Date();
      const { action, eventId, attended } = req.body || {};
      if (!['load', 'open', 'sync', 'answer'].includes(action)) return res.sendStatus(400);
      if ((action === 'open' || action === 'answer') && (typeof eventId !== 'string' || !/^[a-f0-9]{24}$/.test(eventId))) return res.sendStatus(400);
      if (action === 'answer' || action === 'sync') {
        if (action === 'answer' && typeof attended !== 'boolean') return res.sendStatus(400);
        return res.json(await reconcile(visitor, id, now, action === 'answer' ? { eventId, attended } : undefined));
      }
      const { radiusKm } = await cityStatusForUser(me);
      const statusOnly = req.body?.statusOnly === true;
      const options = await inviteOptions(me, radiusKm, now, statusOnly);
      if (action === 'open') {
        const chosen = options.find(ev => String(ev._id) === eventId);
        if (!chosen) return res.sendStatus(409);
        const result = await Visit.updateOne({ visitor, event: chosen._id },
          { $setOnInsert: { openedAt: now, expiresAt: new Date(+chosen.dateTime + 31 * 86400000) } }, { upsert: true });
        return res.json({ first: Boolean(result.upsertedCount) });
      }
      if (statusOnly) return res.json({ eventIds: options.map(ev => String(ev._id)) });
      const [draft, history] = await Promise.all([candidateDraft(me, radiusKm, now), reconcile(visitor, id, now)]);
      res.json({ draft, eventIds: options.map(ev => String(ev._id)), ...history });
    } catch {
      res.status(500).json({ error: 'Не удалось проверить встречи. Попробуй ещё раз.' });
    }
  });
}
