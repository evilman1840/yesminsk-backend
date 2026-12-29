import { telegramFetch } from './i18n/telegram';
import { Express, Response } from 'express';
import mongoose, { Schema, model, Types } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Event, IEvent } from './models/Event';
import { User } from './models/User';
import { audienceUsersQuery } from './eventAudience';
import { theirPreferencesAllow } from './preferences';
import { freeSeats, joinBlockReason } from './eventJoin';
import { eventSummaryHtml, eventAppPath } from './eventNotify';
import { escapeHtml, markCannotMessage } from './utils/telegramNotify';
import { invalidateHostStats } from './hostStats';

/**
 * Шаг 1: «🔔 Звать меня на новые встречи этого автора».
 * Хранится отдельной коллекцией HostFollow (не раздувает документ User и мгновенно считает подписчиков).
 * Когда ведущий публикует новую сходку (или забирает свою встречу из Threads),
 * через 15 минут его подписчикам уходит тёплое личное приглашение в бот.
 */

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const MINSK = 3 * HOUR;
const FOLLOW_NOTIFY_DELAY = 15 * MIN;
const FOLLOW_MAX_WAIT = 36 * HOUR;

export interface IHostFollow {
  followerId: number;
  hostId: number;
  createdAt: Date;
}

const HostFollowSchema = new Schema<IHostFollow>(
  {
    followerId: { type: Number, required: true },
    hostId: { type: Number, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
HostFollowSchema.index({ followerId: 1, hostId: 1 }, { unique: true });
HostFollowSchema.index({ hostId: 1 });

export const HostFollow: mongoose.Model<IHostFollow> =
  (mongoose.models.HostFollow as mongoose.Model<IHostFollow>) || model<IHostFollow>('HostFollow', HostFollowSchema);

export interface IHostFollowPing {
  eventId: Types.ObjectId;
  hostId: number;
  toId: number;
  createdAt: Date;
}

const HostFollowPingSchema = new Schema<IHostFollowPing>(
  {
    eventId: { type: Schema.Types.ObjectId, required: true },
    hostId: { type: Number, required: true },
    toId: { type: Number, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
HostFollowPingSchema.index({ eventId: 1, toId: 1 }, { unique: true });
HostFollowPingSchema.index({ toId: 1, createdAt: -1 });

export const HostFollowPing: mongoose.Model<IHostFollowPing> =
  (mongoose.models.HostFollowPing as mongoose.Model<IHostFollowPing>) || model<IHostFollowPing>('HostFollowPing', HostFollowPingSchema);

const tgCall = async (method: string, body: any): Promise<any> => {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  const res = await telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => null);
  return res ? res.json().catch(() => null) : null;
};

const isDaytimeInMinsk = (now = Date.now()) => {
  const h = new Date(now + MINSK).getUTCHours();
  return h >= 10 && h < 21;
};

export async function countFollowersByHost(): Promise<Map<number, number>> {
  const rows = await HostFollow.aggregate<{ _id: number; n: number }>([
    { $group: { _id: '$hostId', n: { $sum: 1 } } }
  ]);
  const map = new Map<number, number>();
  for (const r of rows) map.set(Number(r._id), r.n);
  return map;
}

export async function countFollowersOfHost(hostId: number): Promise<number> {
  if (!hostId || hostId <= 0) return 0;
  return HostFollow.countDocuments({ hostId: Number(hostId) });
}

export async function followedHostIdsOf(followerId: number): Promise<Set<number>> {
  if (!followerId || followerId <= 0) return new Set();
  const list = await HostFollow.distinct('hostId', { followerId: Number(followerId) });
  return new Set(list.map(Number));
}

export async function isFollowingHost(followerId: number, hostId: number): Promise<boolean> {
  if (!followerId || !hostId || followerId === hostId) return false;
  return Boolean(await HostFollow.exists({ followerId: Number(followerId), hostId: Number(hostId) }));
}

export async function setHostFollow(followerId: number, hostId: number, on?: boolean): Promise<{ following: boolean; followers: number }> {
  if (!followerId || !hostId || followerId === hostId || hostId <= 0) {
    return { following: false, followers: 0 };
  }
  const exists = Boolean(await HostFollow.exists({ followerId, hostId }));
  const next = typeof on === 'boolean' ? on : !exists;
  if (next && !exists) {
    await HostFollow.updateOne({ followerId, hostId }, { $setOnInsert: { followerId, hostId } }, { upsert: true });
  } else if (!next && exists) {
    await HostFollow.deleteOne({ followerId, hostId });
  }
  invalidateHostStats();
  const followers = await HostFollow.countDocuments({ hostId });
  return { following: next, followers };
}

// ---------- Кнопки в Telegram: hfw:on:<hostId> и hfw:off:<hostId> ----------

export async function handleHostFollowCallback(query: any): Promise<boolean> {
  const data = String(query?.data || '');
  if (!data.startsWith('hfw:')) return false;
  const fromId = Number(query.from?.id);
  const chatId = Number(query.message?.chat?.id);
  const messageId = query.message?.message_id;
  const [, action, rawHostId] = data.split(':');
  const hostId = Number(rawHostId);

  const answer = (text = '', showAlert = false) =>
    tgCall('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text, show_alert: showAlert } : {}) });

  if (!fromId || !Number.isSafeInteger(hostId) || hostId <= 0 || fromId === hostId) {
    await answer();
    return true;
  }

  const host = await User.findOne({ telegramId: hostId }, { firstName: 1, isBanned: 1 }).lean();
  if (!host || host.isBanned) {
    await answer('Организатор не найден');
    return true;
  }

  const on = action === 'on';
  await setHostFollow(fromId, hostId, on);
  const hostName = host.firstName || 'автора';

  if (on) {
    await answer(`🔔 Будем звать на новые встречи ${hostName}!`);
    // В сообщении после «Как прошло?» меняем только кнопку подписки, сохраняя остальные кнопки (если остались)
    const oldRows: any[][] = query.message?.reply_markup?.inline_keyboard || [];
    const updatedRows = oldRows.map((row) =>
      row.map((btn) =>
        btn?.callback_data === data
          ? { text: `🔔 Зовём к ${hostName} ✓`, callback_data: `hfw:off:${hostId}` }
          : btn
      )
    );
    if (messageId && updatedRows.length) {
      await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: updatedRows } });
    }
  } else {
    await answer(`Больше не зовём на встречи ${hostName}`);
    const oldRows: any[][] = query.message?.reply_markup?.inline_keyboard || [];
    const updatedRows = oldRows.map((row) =>
      row.map((btn) =>
        btn?.callback_data === data
          ? { text: `🔔 Снова звать к ${hostName}`, callback_data: `hfw:on:${hostId}` }
          : btn
      )
    );
    if (messageId && updatedRows.length) {
      await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: updatedRows } });
    }
  }
  return true;
}

// ---------- Рассылка подписчикам автора о новой встрече ----------

async function notifyFollowersForEvent(ev: IEvent, now: number) {
  const hostId = Number(ev.creator?.telegramId);
  if (!hostId || hostId <= 0) return;
  if (freeSeats(ev) <= 0) return;

  const followerIds = (await HostFollow.distinct('followerId', { hostId })).map(Number).filter((id) => id > 0 && id !== hostId);
  if (!followerIds.length) return;

  const alreadyPinged = new Set((await HostFollowPing.distinct('toId', { eventId: ev._id })).map(Number));
  const skip = new Set<number>([
    hostId,
    ...alreadyPinged,
    ...(ev.participants || []).map((p) => Number(p.telegramId)),
    ...((ev.cancellations || []).map((c) => Number(c.telegramId)))
  ]);
  const candidates = followerIds.filter((id) => !skip.has(id));
  if (!candidates.length) return;

  const host = await User.findOne(
    { telegramId: hostId },
    { firstName: 1, gender: 1, age: 1, blockedUsers: 1, avatarUrl: 1, photosHidden: 1, photoOnly: 1, isBanned: 1 }
  ).lean();
  if (!host || host.isBanned) return;

  const blockedByHost = new Set((host.blockedUsers || []).map(Number));
  const targetIds = candidates.filter((id) => !blockedByHost.has(id));
  if (!targetIds.length) return;

  const users = await User.find(
    {
      telegramId: { $in: targetIds },
      hasAgreedToRules: true,
      isBanned: { $ne: true },
      canMessage: { $ne: false },
      blockedUsers: { $ne: hostId },
      hiddenEvents: { $ne: String(ev._id) },
      ...audienceUsersQuery(ev),
      $and: theirPreferencesAllow(host)
    },
    { telegramId: 1, gender: 1, age: 1, isEmpath: 1 }
  ).lean();

  if (!users.length) return;

  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
  const botName = process.env.BOT_USERNAME || 'yesminsk_app_bot';
  const hostName = escapeHtml(host.firstName || ev.creator.name || 'организатора');
  const openUrl = appUrl ? { web_app: { url: `${appUrl}/${eventAppPath(ev)}&fromFollow=1` } } : { url: `https://t.me/${botName}/start?startapp=event_${ev._id}` };

  for (const u of users) {
    if (joinBlockReason(ev, u as any, u.telegramId)) continue;
    try {
      await HostFollowPing.create({ eventId: ev._id, hostId, toId: u.telegramId });
    } catch (err: any) {
      if (err?.code === 11000) continue;
      continue;
    }

    const res = await tgCall('sendMessage', {
      chat_id: u.telegramId,
      text:
        `🔔 <b>${hostName} собирает новую встречу!</b>\n` +
        `<i>Ты просил(а) позвать на новые анонсы автора</i>\n\n` +
        `${eventSummaryHtml(ev)}`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: '👀 Открыть встречу', ...openUrl }],
          [{ text: '🔕 Не звать к этому автору', callback_data: `hfw:off:${hostId}` }]
        ]
      }
    });

    if (res && res.ok === false && (res.error_code === 403 || /blocked|deactivated|chat not found/i.test(res.description || ''))) {
      await markCannotMessage(u.telegramId);
    }
    await new Promise((r) => setTimeout(r, 60));
  }
}

let followLoopBusy = false;

export async function runHostFollowNotify() {
  if (followLoopBusy) return;
  const now = Date.now();
  if (!isDaytimeInMinsk(now)) return;
  followLoopBusy = true;
  try {
    // Берём активные предстоящие встречи, созданные минимум 15 минут назад (или недавно забранные автором из Threads)
    const recentThreshold = new Date(now - FOLLOW_MAX_WAIT);
    const readyBefore = new Date(now - FOLLOW_NOTIFY_DELAY);
    const events = await Event.find({
      isActive: true,
      'creator.telegramId': { $gt: 0 },
      dateTime: { $gt: new Date(now + HOUR) },
      $or: [
        { createdAt: { $gte: recentThreshold, $lte: readyBefore } },
        { 'external.claimedAt': { $gte: recentThreshold, $lte: readyBefore } }
      ]
    }).limit(30);

    for (const ev of events) {
      await notifyFollowersForEvent(ev, now);
    }
  } catch (err: any) {
    console.warn('⚠️ Ошибка уведомлений подписчикам автора:', err?.message || err);
  } finally {
    followLoopBusy = false;
  }
}

export function startHostFollowLoop() {
  setTimeout(() => runHostFollowNotify(), 75 * 1000);
  setInterval(() => runHostFollowNotify(), 5 * MIN);
}

// ---------- API для приложения ----------

export function setupHostFollowRoutes(app: Express) {
  app.post('/api/hosts/:hostId/follow', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const hostId = Number(req.params.hostId);
      if (!Number.isSafeInteger(hostId) || hostId <= 0 || hostId === myId) {
        return res.status(400).json({ error: 'Некорректный организатор' });
      }
      const host = await User.findOne({ telegramId: hostId }, { telegramId: 1, isBanned: 1 }).lean();
      if (!host || host.isBanned) return res.status(404).json({ error: 'Организатор не найден' });

      const desired = typeof req.body?.on === 'boolean' ? req.body.on : undefined;
      const result = await setHostFollow(myId, hostId, desired);
      res.json(result);
    } catch (err: any) {
      console.warn('⚠️ /api/hosts/:hostId/follow:', err?.message || err);
      res.status(500).json({ error: 'Не удалось обновить подписку' });
    }
  });

  app.get('/api/hosts/following', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const ids = [...(await followedHostIdsOf(myId))];
      if (!ids.length) return res.json({ hosts: [] });
      const users = await User.find(
        { telegramId: { $in: ids }, isBanned: { $ne: true } },
        { telegramId: 1, firstName: 1, avatarUrl: 1, photosHidden: 1 }
      ).lean();
      res.json({
        hosts: users.map((u) => ({
          telegramId: u.telegramId,
          name: u.firstName,
          avatarUrl: u.photosHidden ? '' : u.avatarUrl
        }))
      });
    } catch (err: any) {
      console.warn('⚠️ /api/hosts/following:', err?.message || err);
      res.status(500).json({ error: 'Не удалось загрузить подписки' });
    }
  });
}
