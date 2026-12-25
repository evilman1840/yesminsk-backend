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
const MAX_CUSTOM_DAYS_AHEAD = 14;

export const WEEKLY_WHEN_VALUES = ['today', 'tomorrow', 'weekend', 'dates', 'unsure'] as const;
export const WEEKLY_TIME_SLOTS = ['morning', 'day', 'evening', 'night'] as const;
export const WEEKLY_MOOD_VALUES = ['coffee', 'walk', 'games', 'people', 'anything'] as const;
export const WEEKLY_COMFORT_VALUES = ['duo', 'small', 'big', 'meet_at_door'] as const;

export type WeeklyWhen = (typeof WEEKLY_WHEN_VALUES)[number];
export type WeeklyTimeSlot = (typeof WEEKLY_TIME_SLOTS)[number];
export type WeeklyMood = (typeof WEEKLY_MOOD_VALUES)[number];
export type WeeklyComfort = (typeof WEEKLY_COMFORT_VALUES)[number];

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const SavePlanSchema = z.object({
  when: z.enum(WEEKLY_WHEN_VALUES),
  customDates: z.array(z.string().regex(DATE_KEY_RE)).max(14).optional(),
  timeSlots: z.array(z.enum(WEEKLY_TIME_SLOTS)).max(4).optional(),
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
  anything: [
    'cafe',
    'cafe_bar',
    'restaurant',
    'walk',
    'boardgames',
    'cinema',
    'exhibition',
    'museum',
    'expo_cinema',
    'sport',
    'trip_outdoors',
    'relax',
    'learn',
    'other'
  ]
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

/* ---------- Минские даты и слоты суток (UTC+3) ---------- */

function toMinskDate(date: Date): Date {
  return new Date(date.getTime() + MINSK_OFFSET_MS);
}

function minskDateKey(date: Date): string {
  const m = toMinskDate(date);
  const y = m.getUTCFullYear();
  const mo = String(m.getUTCMonth() + 1).padStart(2, '0');
  const d = String(m.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

function minskPrevDateKey(date: Date): string {
  return minskDateKey(new Date(date.getTime() - DAY_MS));
}

function minskHourOf(date: Date): number {
  return toMinskDate(date).getUTCHours();
}

function parseMinskDateStart(dateKey: string): Date | null {
  if (!DATE_KEY_RE.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - MINSK_OFFSET_MS;
  const dt = new Date(utcMs);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function sanitizeCustomDates(raw?: string[], now = new Date()): string[] {
  if (!raw?.length) return [];
  const todayKey = minskDateKey(now);
  const maxKey = minskDateKey(new Date(now.getTime() + MAX_CUSTOM_DAYS_AHEAD * DAY_MS));
  const unique = [...new Set(raw.filter((k) => DATE_KEY_RE.test(k) && k >= todayKey && k <= maxKey))];
  unique.sort();
  return unique;
}

function sanitizeTimeSlots(raw?: WeeklyTimeSlot[]): WeeklyTimeSlot[] {
  if (!raw?.length) return [];
  const unique = WEEKLY_TIME_SLOTS.filter((slot) => raw.includes(slot));
  // Если отмечены все 4 части суток — это то же самое, что «В любое время»
  return unique.length === WEEKLY_TIME_SLOTS.length ? [] : unique;
}

function matchesTimeSlots(date: Date, slots?: WeeklyTimeSlot[] | null): boolean {
  if (!slots || slots.length === 0 || slots.length >= WEEKLY_TIME_SLOTS.length) return true;
  const h = minskHourOf(date);
  for (const slot of slots) {
    if (slot === 'morning' && h >= 8 && h < 12) return true;
    if (slot === 'day' && h >= 12 && h < 17) return true;
    if (slot === 'evening' && h >= 17 && h < 22) return true;
    if (slot === 'night' && (h >= 22 || h < 5)) return true;
  }
  return false;
}

function formatPlanDto(plan?: IAnyaWeeklyPlan | null) {
  if (!plan) return null;
  return {
    when: plan.when,
    customDates: plan.customDates?.length ? plan.customDates : [],
    timeSlots: plan.timeSlots?.length ? plan.timeSlots : [],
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

function computeSearchRange(
  when: Exclude<WeeklyWhen, 'unsure'>,
  customDates: string[] | undefined,
  timeSlots: WeeklyTimeSlot[] | undefined,
  now: Date
): { start: Date; end: Date; dateSet: Set<string> | null; allowLateNightSpill: boolean } | null {
  const allowLateNightSpill = !timeSlots?.length || timeSlots.includes('night');

  if (when === 'dates') {
    const valid = sanitizeCustomDates(customDates, now);
    if (!valid.length) return null;
    const firstStart = parseMinskDateStart(valid[0]);
    const lastStart = parseMinskDateStart(valid[valid.length - 1]);
    if (!firstStart || !lastStart) return null;
    const spillMs = allowLateNightSpill ? 5 * HOUR_MS : 0;
    return {
      start: firstStart,
      end: new Date(lastStart.getTime() + DAY_MS - 1 + spillMs),
      dateSet: new Set(valid),
      allowLateNightSpill
    };
  }

  const [windowStart, windowEnd] = wishWindow(when as WishWindow, now);
  const spillMs = allowLateNightSpill ? 5 * HOUR_MS : 0;
  return {
    start: windowStart,
    end: new Date(windowEnd.getTime() + spillMs),
    dateSet: null,
    allowLateNightSpill
  };
}

async function findMatchingEventsForPlan(
  user: IUser,
  plan: Pick<IAnyaWeeklyPlan, 'when' | 'customDates' | 'timeSlots' | 'mood' | 'comfort'>
): Promise<WeeklyPlanMatchDto[]> {
  if (plan.when === 'unsure') return [];
  const now = new Date();
  const range = computeSearchRange(plan.when, plan.customDates, plan.timeSlots, now);
  if (!range) return [];

  const effectiveStart = new Date(Math.max(range.start.getTime(), now.getTime() + 30 * 60 * 1000));
  if (effectiveStart >= range.end) return [];

  const hiddenSet = new Set((user.hiddenEvents || []).map(String));
  const blockedSet = new Set((user.blockedUsers || []).map(Number));

  const candidates = await Event.find({
    isActive: true,
    moderationStatus: { $ne: 'rejected' },
    dateTime: { $gte: effectiveStart, $lte: range.end }
  })
    .sort({ dateTime: 1 })
    .limit(80)
    .lean<IEvent[]>();

  if (!candidates.length) return [];

  const hostIds = [
    ...new Set(candidates.map((ev) => ev.creator?.telegramId).filter((id): id is number => typeof id === 'number'))
  ];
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

  const mood = plan.mood;
  const comfort = plan.comfort;
  const targetCategories = mood ? MOOD_CATEGORIES[mood] : MOOD_CATEGORIES.anything;
  const scored: Array<{ ev: IEvent; score: number; reason: string; participantsCount: number }> = [];

  for (const ev of candidates) {
    const idStr = String(ev._id);
    if (hiddenSet.has(idStr)) continue;

    const evDate = new Date(ev.dateTime);
    if (range.dateSet) {
      const key = minskDateKey(evDate);
      const h = minskHourOf(evDate);
      const matchesDay =
        range.dateSet.has(key) || (range.allowLateNightSpill && h < 5 && range.dateSet.has(minskPrevDateKey(evDate)));
      if (!matchesDay) continue;
    }

    if (!matchesTimeSlots(evDate, plan.timeSlots)) continue;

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
        plan && plan.when !== 'unsure' && !show ? await findMatchingEventsForPlan(user, plan) : [];

      // Запоминаем сходки, которые человек уже увидел в приложении, чтобы не дублировать их в боте
      if (matchingEvents.length > 0 && plan && !show) {
        const seen = new Set(plan.seenEventIds || []);
        const freshIds = matchingEvents.map((e) => e.id).filter((id) => !seen.has(id));
        if (freshIds.length > 0) {
          await User.updateOne(
            { telegramId },
            { $addToSet: { 'anyaWeeklyPlan.seenEventIds': { $each: freshIds } } }
          ).catch(() => {});
        }
      }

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

        const now = new Date();
        const { when, mood, comfort } = parsed.data;
        const customDates = when === 'dates' ? sanitizeCustomDates(parsed.data.customDates, now) : [];
        if (when === 'dates' && customDates.length === 0) {
          return res.status(400).json({ error: 'Отметь хотя бы один день в календаре' });
        }
        const timeSlots = when !== 'unsure' ? sanitizeTimeSlots(parsed.data.timeSlots) : [];

        const telegramId = req.telegramUser!.id;
        const user = await User.findOne({ telegramId });
        if (!user) return res.status(404).json({ error: 'Анкета не найдена' });

        const nextAskAt = new Date(now.getTime() + WEEKLY_INTERVAL_MS);
        let wishId: string | undefined;
        let wishCreated = false;

        // Объединяем с существующим «Хочу», если выбран конкретный шаблон (кофе / прогулка / игры)
        if (when !== 'unsure' && mood) {
          const wishKind = MOOD_TO_WISH_KIND[mood];
          const wishTimeWindow: WishWindow = when === 'dates' ? 'week' : when;
          if (wishKind) {
            const existing = await Wish.findOne({
              telegramId,
              kind: wishKind,
              timeWindow: wishTimeWindow,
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
                { kind: wishKind, timeWindow: wishTimeWindow, comfort },
                'app'
              );
              if (created.wish) {
                wishId = String(created.wish._id);
                wishCreated = true;
              }
            }
          }
        }

        const draftPlan: IAnyaWeeklyPlan = {
          when,
          ...(customDates.length ? { customDates } : {}),
          ...(timeSlots.length ? { timeSlots } : {}),
          ...(when !== 'unsure' && mood ? { mood } : {}),
          ...(when !== 'unsure' && comfort ? { comfort } : {}),
          ...(wishId ? { wishId } : {}),
          notifyWhenFound: when !== 'unsure',
          updatedAt: now,
          nextAskAt
        };

        const matchingEvents =
          when !== 'unsure' ? await findMatchingEventsForPlan(user.toObject() as IUser, draftPlan) : [];

        if (matchingEvents.length > 0) {
          draftPlan.seenEventIds = matchingEvents.map((e) => e.id);
        }

        user.anyaWeeklyPlan = draftPlan;
        await user.save();

        res.json({
          plan: formatPlanDto(draftPlan),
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

const SHORT_MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function describeWhenForTelegram(plan: IAnyaWeeklyPlan): string {
  if (plan.when === 'today') return 'на сегодня';
  if (plan.when === 'tomorrow') return 'на завтра';
  if (plan.when === 'weekend') return 'на выходные';
  if (plan.when === 'dates' && plan.customDates?.length) {
    const labels = plan.customDates.slice(0, 3).map((k) => {
      const [, m, d] = k.split('-').map(Number);
      return `${d} ${SHORT_MONTHS_RU[(m || 1) - 1]}`;
    });
    return `на ${labels.join(', ')}${plan.customDates.length > 3 ? ` (+${plan.customDates.length - 3})` : ''}`;
  }
  return 'на эту неделю';
}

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
      'anyaWeeklyPlan.when': { $in: ['today', 'tomorrow', 'weekend', 'dates'] },
      'anyaWeeklyPlan.nextAskAt': { $gt: now },
      canMessage: { $ne: false },
      isBanned: { $ne: true }
    })
      .limit(40)
      .lean<IUser[]>();

    for (const user of waitingUsers) {
      const plan = user.anyaWeeklyPlan;
      if (!plan || plan.when === 'unsure') continue;

      const seenIds = new Set(plan.seenEventIds || []);
      const matches = await findMatchingEventsForPlan(user, plan);
      const best = matches.find(
        (ev) => !seenIds.has(ev.id) && new Date(ev.dateTime).getTime() - now.getTime() >= NOTIFY_MIN_LEAD_MS
      );
      if (!best) continue;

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
        `🤗 <b>${name}, появилась сходка под твои планы ${escapeHtml(describeWhenForTelegram(plan))}!</b>`,
        '',
        `<b>${title}</b>`,
        `🗓 ${whenText}${place}`,
        '',
        'Если помнишь, я обещала позвать, когда появится что-то интересное под твоё время. Заглянешь?'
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
