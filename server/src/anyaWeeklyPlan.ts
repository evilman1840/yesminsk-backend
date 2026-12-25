import type { Express, Response } from 'express';
import { z } from 'zod';
import { telegramAuthMiddleware, type AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { User, type IAnyaWeeklyPlan, type IUser } from './models/User';
import { Event, type IEvent, participantPending } from './models/Event';
import { Wish, type WishWindow } from './models/Wish';
import { createWish, sendWithButtons, wishWindow } from './wishes';
import { freeSeats, joinBlockReason } from './eventJoin';
import { eventAppPath, formatWhen } from './eventNotify';
import { isEventInUserReach } from './utils/cityScope';
import { escapeHtml } from './utils/telegramNotify';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MINSK_OFFSET_MS = 3 * HOUR_MS;
const WEEKLY_INTERVAL_MS = 7 * DAY_MS;
const NOTIFY_MIN_LEAD_MS = 3 * HOUR_MS;
const NOTIFY_LOOP_MS = 15 * 60 * 1000;

export const WEEKLY_WHEN_VALUES = ['today', 'tomorrow', 'weekend', 'unsure'] as const;
export const WEEKLY_MOOD_VALUES = ['coffee', 'walk', 'games', 'people', 'anything'] as const;
export const WEEKLY_COMFORT_VALUES = ['duo', 'small', 'big', 'meet_at_door'] as const;

export type WeeklyWhen = (typeof WEEKLY_WHEN_VALUES)[number];
export type WeeklyMood = (typeof WEEKLY_MOOD_VALUES)[number];
export type WeeklyComfort = (typeof WEEKLY_COMFORT_VALUES)[number];

const SavePlanSchema = z.object({
  when: z.enum(WEEKLY_WHEN_VALUES),
  mood: z.enum(WEEKLY_MOOD_VALUES).optional(),
  comfort: z.enum(WEEKLY_COMFORT_VALUES).optional()
});

// Какой шаблон «Хочу» соответствует выбранному настроению
const MOOD_TO_WISH_KIND: Partial<Record<WeeklyMood, string>> = {
  coffee: 'coffee',
  walk: 'walk',
  games: 'boardgames'
};

// Какие категории сходок подходят под настроение
const MOOD_CATEGORIES: Record<WeeklyMood, string[]> = {
  coffee: ['cafe', 'cafe_bar', 'restaurant'],
  walk: ['walk', 'trip_outdoors'],
  games: ['boardgames', 'sport'],
  people: ['cafe', 'cafe_bar', 'walk', 'boardgames', 'support', 'other'],
  anything: ['cafe', 'cafe_bar', 'restaurant', 'walk', 'boardgames', 'cinema', 'exhibition', 'museum', 'expo_cinema', 'sport', 'trip_outdoors', 'relax', 'learn', 'other']
};

const MOOD_REASON_LABEL: Record<WeeklyMood, string> = {
  coffee: 'Подходит под «посидеть за кофе»',
  walk: 'Подходит под «прогуляться»',
  games: 'Подходит под «во что-нибудь поиграть»',
  people: 'Живая компания для знакомства',
  anything: 'Подходит под твоё время'
};

export interface WeeklyPlanMatchDto {
  id: string;
  title: string;
  dateTime: string;
  locationName: string;
  price?: number;
  priceNote?: string;
  category?: string;
  participantsCount: number;
  maxParticipants?: number;
  welcomeNote?: string;
  reason: string;
}

function formatPlanDto(plan?: IAnyaWeeklyPlan | null) {
  if (!plan) return null;
  return {
    when: plan.when,
    mood: plan.mood || null,
    comfort: plan.comfort || null,
    wishId: plan.wishId || null,
    notifyWhenFound: Boolean(plan.notifyWhenFound),
    notifiedAt: plan.notifiedAt ? new Date(plan.notifiedAt).toISOString() : null,
    updatedAt: plan.updatedAt ? new Date(plan.updatedAt).toISOString() : null,
    nextAskAt: plan.nextAskAt ? new Date(plan.nextAskAt).toISOString() : null
  };
}

function shouldShowWeeklyCard(plan?: IAnyaWeeklyPlan | null, now = new Date()): boolean {
  if (!plan || !plan.nextAskAt) return true;
  return new Date(plan.nextAskAt).getTime() <= now.getTime();
}

async function findMatchingEventsForPlan(
  user: IUser,
  when: Exclude<WeeklyWhen, 'unsure'>,
  mood?: WeeklyMood | null,
  comfort?: WeeklyComfort | null
): Promise<WeeklyPlanMatchDto[]> {
  const now = new Date();
  const [windowStart, windowEnd] = wishWindow(when as WishWindow, now);
  const effectiveStart = new Date(Math.max(windowStart.getTime(), now.getTime() + 30 * 60 * 1000));
  if (effectiveStart >= windowEnd) return [];

  const hiddenSet = new Set((user.hiddenEvents || []).map(String));
  const blockedSet = new Set((user.blockedUsers || []).map(Number));

  const candidates = await Event.find({
    isActive: true,
    moderationStatus: { $ne: 'rejected' },
    dateTime: { $gte: effectiveStart, $lte: windowEnd }
  })
    .sort({ dateTime: 1 })
    .limit(60)
    .lean<IEvent[]>();

  if (!candidates.length) return [];

  const hostIds = [...new Set(candidates.map((ev) => ev.creator?.telegramId).filter((id): id is number => typeof id === 'number'))];
  const blockedHosts = hostIds.length
    ? new Set(
        (
          await User.find(
            { telegramId: { $in: hostIds }, $or: [{ blockedUsers: user.telegramId }, { isBanned: true }] },
            { telegramId: 1 }
          ).lean()
        ).map((u) => u.telegramId)
      )
    : new Set<number>();

  const targetCategories = mood ? MOOD_CATEGORIES[mood] : MOOD_CATEGORIES.anything;
  const scored: Array<{ ev: IEvent; score: number; reason: string; participantsCount: number }> = [];

  for (const ev of candidates) {
    const idStr = String(ev._id);
    if (hiddenSet.has(idStr)) continue;
    const hostId = ev.creator?.telegramId;
    if (hostId === user.telegramId) continue;
    if (typeof hostId === 'number' && (blockedSet.has(hostId) || blockedHosts.has(hostId))) continue;
    if ((ev.participants || []).some((p) => p.telegramId === user.telegramId)) continue;
    if (freeSeats(ev) <= 0) continue;
    if (joinBlockReason(ev, user, user.telegramId)) continue;

    const coords = ev.location?.coordinates;
    if (!isEventInUserReach(user, coords, ev.category)) continue;

    const cat = String(ev.category || 'other');
    const exactCat = targetCategories.includes(cat);
    // Для конкретного занятия (кофе/прогулка/игры) не подсовываем совсем чужую категорию
    if (mood && mood !== 'people' && mood !== 'anything' && !exactCat) continue;

    const confirmedCount = (ev.participants || []).filter((p) => !participantPending(ev, p)).length;
    const maxP = Number(ev.maxParticipants || 0);
    const welcomeText = String((ev as any).welcomeNote || '');

    let score = exactCat ? 10 : 4;
    let reason = mood ? MOOD_REASON_LABEL[mood] : 'Подходит под твоё время';

    if (comfort === 'meet_at_door' && welcomeText) {
      score += 5;
      reason = welcomeText;
    } else if (comfort === 'small' && maxP > 0 && maxP <= 8) {
      score += 4;
      reason = `Небольшая компания (до ${maxP} чел.)`;
    } else if (comfort === 'big' && (maxP === 0 || maxP >= 8)) {
      score += 3;
    } else if (comfort === 'duo' && (maxP === 0 || maxP <= 6)) {
      score += 3;
    }

    // Небольшой плюс тем встречам, где уже есть люди, но места свободны
    if (confirmedCount >= 1) score += 2;

    scored.push({ ev, score, reason, participantsCount: confirmedCount });
  }

  scored.sort((a, b) => b.score - a.score || new Date(a.ev.dateTime).getTime() - new Date(b.ev.dateTime).getTime());

  return scored.slice(0, 3).map(({ ev, reason, participantsCount }) => ({
    id: String(ev._id),
    title: ev.title,
    dateTime: new Date(ev.dateTime).toISOString(),
    locationName: ev.locationName || '',
    price: typeof ev.price === 'number' ? ev.price : undefined,
    priceNote: (ev as any).payment?.priceNote || undefined,
    category: ev.category || undefined,
    participantsCount,
    maxParticipants: ev.maxParticipants || undefined,
    welcomeNote: (ev as any).welcomeNote || undefined,
    reason
  }));
}

export function setupAnyaWeeklyPlanRoutes(app: Express) {
  app.get('/api/anya/weekly-plan', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const telegramId = req.telegramUser!.id;
      const user = await User.findOne({ telegramId }).lean<IUser>();
      if (!user) return res.status(404).json({ error: 'Анкета не найдена' });

      const plan = user.anyaWeeklyPlan || null;
      const show = shouldShowWeeklyCard(plan);
      const matchingEvents =
        plan && plan.when !== 'unsure' && !show
          ? await findMatchingEventsForPlan(user, plan.when, plan.mood, plan.comfort)
          : [];

      res.json({
        plan: formatPlanDto(plan),
        shouldShowCard: show,
        matchingEvents
      });
    } catch (err) {
      console.warn('⚠️ GET /api/anya/weekly-plan:', (err as Error)?.message || err);
      res.status(500).json({ error: 'Не удалось загрузить планы на неделю' });
    }
  });

  app.post(
    '/api/anya/weekly-plan',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'план Ани на неделю', windowMs: 60_000, max: 20 }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const parsed = SavePlanSchema.safeParse(req.body || {});
        if (!parsed.success) {
          return res.status(400).json({ error: 'Выбери, когда тебе удобно погулять' });
        }

        const telegramId = req.telegramUser!.id;
        const user = await User.findOne({ telegramId });
        if (!user) return res.status(404).json({ error: 'Анкета не найдена' });

        const { when, mood, comfort } = parsed.data;
        const now = new Date();
        const nextAskAt = new Date(now.getTime() + WEEKLY_INTERVAL_MS);

        let wishId: string | undefined;
        let wishCreated = false;

        // Объединяем с существующим «Хочу», если выбран конкретный шаблон (кофе / прогулка / игры)
        if (when !== 'unsure' && mood) {
          const wishKind = MOOD_TO_WISH_KIND[mood];
          if (wishKind) {
            const existing = await Wish.findOne({
              telegramId,
              kind: wishKind,
              timeWindow: when,
              status: { $in: ['active', 'matched'] },
              windowEnd: { $gt: now }
            });
            if (existing) {
              wishId = String(existing._id);
              if (comfort && existing.comfort !== comfort) {
                existing.comfort = comfort;
                await existing.save();
              }
            } else {
              const created = await createWish(
                telegramId,
                { kind: wishKind, timeWindow: when, comfort },
                'app'
              );
              if (created.wish) {
                wishId = String(created.wish._id);
                wishCreated = true;
              }
            }
          }
        }

        const nextPlan: IAnyaWeeklyPlan = {
          when,
          ...(when !== 'unsure' && mood ? { mood } : {}),
          ...(when !== 'unsure' && comfort ? { comfort } : {}),
          ...(wishId ? { wishId } : {}),
          notifyWhenFound: false,
          updatedAt: now,
          nextAskAt
        };

        user.anyaWeeklyPlan = nextPlan;
        await user.save();

        const matchingEvents =
          when !== 'unsure'
            ? await findMatchingEventsForPlan(user.toObject() as IUser, when, mood, comfort)
            : [];

        res.json({
          plan: formatPlanDto(nextPlan),
          shouldShowCard: false,
          matchingEvents,
          wishCreated
        });
      } catch (err) {
        console.warn('⚠️ POST /api/anya/weekly-plan:', (err as Error)?.message || err);
        res.status(500).json({ error: 'Не получилось сохранить ответ. Попробуй ещё раз' });
      }
    }
  );

  // Явная просьба человека: «Напиши мне в Telegram, когда появится подходящая сходка»
  app.post(
    '/api/anya/weekly-plan/notify',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'уведомление плана Ани', windowMs: 60_000, max: 15 }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const enabled = req.body?.enabled !== false;
        const telegramId = req.telegramUser!.id;
        const user = await User.findOne({ telegramId });
        if (!user || !user.anyaWeeklyPlan || user.anyaWeeklyPlan.when === 'unsure') {
          return res.status(400).json({ error: 'Сначала выбери, когда тебе удобно погулять' });
        }

        user.anyaWeeklyPlan.notifyWhenFound = enabled;
        if (enabled) {
          user.anyaWeeklyPlan.notifiedAt = undefined;
          user.anyaWeeklyPlan.notifiedEventId = undefined;
        }
        await user.save();

        res.json({ plan: formatPlanDto(user.anyaWeeklyPlan) });
      } catch (err) {
        console.warn('⚠️ POST /api/anya/weekly-plan/notify:', (err as Error)?.message || err);
        res.status(500).json({ error: 'Не получилось включить уведомление. Попробуй ещё раз' });
      }
    }
  );
}

/* ---------- Бережное разовое уведомление от Ани в Telegram ---------- */

const WHEN_LABEL: Record<Exclude<WeeklyWhen, 'unsure'>, string> = {
  today: 'на сегодня вечером',
  tomorrow: 'на завтра',
  weekend: 'на выходные'
};

function isMinskDaytime(now = new Date()): boolean {
  const hour = new Date(now.getTime() + MINSK_OFFSET_MS).getUTCHours();
  return hour >= 9 && hour < 22;
}

let notifyRunning = false;

export async function runAnyaWeeklyNotifyTick() {
  if (notifyRunning) return;
  const now = new Date();
  if (!isMinskDaytime(now)) return;
  notifyRunning = true;

  try {
    const waitingUsers = await User.find({
      'anyaWeeklyPlan.notifyWhenFound': true,
      'anyaWeeklyPlan.notifiedAt': { $exists: false },
      'anyaWeeklyPlan.when': { $in: ['today', 'tomorrow', 'weekend'] },
      'anyaWeeklyPlan.nextAskAt': { $gt: now },
      canMessage: { $ne: false },
      isBanned: { $ne: true }
    })
      .limit(40)
      .lean<IUser[]>();

    for (const user of waitingUsers) {
      const plan = user.anyaWeeklyPlan;
      if (!plan || plan.when === 'unsure') continue;

      const matches = await findMatchingEventsForPlan(user, plan.when, plan.mood, plan.comfort);
      const best = matches.find((ev) => new Date(ev.dateTime).getTime() - now.getTime() >= NOTIFY_MIN_LEAD_MS);
      if (!best) continue;

      // Атомарно фиксируем отправку до вызова Telegram, чтобы не было дублей
      const claimed = await User.updateOne(
        {
          telegramId: user.telegramId,
          'anyaWeeklyPlan.notifyWhenFound': true,
          'anyaWeeklyPlan.notifiedAt': { $exists: false }
        },
        {
          $set: {
            'anyaWeeklyPlan.notifiedAt': now,
            'anyaWeeklyPlan.notifiedEventId': best.id
          }
        }
      );
      if (!claimed.modifiedCount) continue;

      const evDoc = await Event.findById(best.id).lean<IEvent>();
      if (!evDoc || !evDoc.isActive) continue;

      const name = escapeHtml(user.firstName || 'Привет');
      const title = escapeHtml(evDoc.title);
      const whenText = formatWhen(evDoc.dateTime);
      const place = evDoc.locationName ? `\n📍 ${escapeHtml(evDoc.locationName)}` : '';
      const text = [
        `🤗 <b>${name}, появилась сходка под твои планы ${WHEN_LABEL[plan.when]}!</b>`,
        '',
        `<b>${title}</b>`,
        `🗓 ${whenText}${place}`,
        '',
        'Помнишь, мы договорились, что я напишу, когда появится что-то подходящее? Заглянешь?'
      ].join('\n');

      await sendWithButtons(user.telegramId, text, [[{ text: 'Посмотреть сходку', path: eventAppPath(evDoc) }]]).catch(
        () => {}
      );
    }
  } catch (err) {
    console.warn('⚠️ Anya weekly notify loop:', (err as Error)?.message || err);
  } finally {
    notifyRunning = false;
  }
}

export function startAnyaWeeklyNotifyLoop() {
  setTimeout(() => void runAnyaWeeklyNotifyTick(), 3 * 60 * 1000);
  setInterval(() => void runAnyaWeeklyNotifyTick(), NOTIFY_LOOP_MS);
}
