import { telegramFetch } from './i18n/telegram';
import type { Express, Response } from 'express';
import mongoose, { Schema, model, type Types } from 'mongoose';
import { z } from 'zod';
import { telegramAuthMiddleware, type AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { User, type IAnyaWeeklyPlan, type IUser } from './models/User';
import { Event, type IEvent, participantPending } from './models/Event';
import { Wish, type WishWindow } from './models/Wish';
import { HostFollow } from './hostFollow';
import { createWish, sendWithButtons, wishWindow } from './wishes';
import { freeSeats, joinBlockReason } from './eventJoin';
import { eventAppPath, eventSummaryHtml } from './eventNotify';
import { isEventInUserReach } from './utils/cityScope';
import { dedupeRecommendedEvents } from './utils/dedupeEvents';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { isAdmin } from './news';

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const MINSK_OFFSET_MS = 3 * HOUR_MS;
const WEEKLY_INTERVAL_MS = 7 * DAY_MS;

const BOT_MATURE_EVENT_MS = 15 * MIN_MS; // ждём 15 минут после публикации, чтобы ведущий успел поправить опечатки
const NOTIFY_MIN_LEAD_MS = 3 * HOUR_MS;  // не зовём в боте, если до начала осталось меньше 3 часов
const BOT_USER_COOLDOWN_MS = 24 * HOUR_MS; // не чаще 1 сообщения от Ани в сутки одному человеку
const NOTIFY_LOOP_MS = 10 * MIN_MS;
const MAX_CUSTOM_DAYS_AHEAD = 14;

export const WEEKLY_WHEN_VALUES = ['today', 'tomorrow', 'weekend', 'dates', 'unsure'] as const;
export const WEEKLY_TIME_SLOTS = ['morning', 'day', 'evening', 'night'] as const;
export const WEEKLY_MOOD_VALUES = ['coffee', 'walk', 'games', 'people', 'anything'] as const;
export const WEEKLY_COMFORT_VALUES = ['duo', 'small', 'big', 'meet_at_door'] as const;

export type WeeklyWhen = (typeof WEEKLY_WHEN_VALUES)[number];
export type WeeklyTimeSlot = (typeof WEEKLY_TIME_SLOTS)[number];
export type WeeklyMood = (typeof WEEKLY_MOOD_VALUES)[number];
export type WeeklyComfort = (typeof WEEKLY_COMFORT_VALUES)[number];

/* ---------- Журнал совпадений человека и сходки по плану Ани ---------- */

export interface IAnyaPlanMatch {
  _id: Types.ObjectId;
  telegramId: number;
  eventId: Types.ObjectId;
  reason: string;
  score: number;
  seenInAppAt?: Date;
  botSentAt?: Date;
  botClickedAt?: Date;
  dismissedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AnyaPlanMatchSchema = new Schema<IAnyaPlanMatch>(
  {
    telegramId: { type: Number, required: true, index: true },
    eventId: { type: Schema.Types.ObjectId, required: true, index: true },
    reason: { type: String, default: '' },
    score: { type: Number, default: 0 },
    seenInAppAt: { type: Date },
    botSentAt: { type: Date, index: { sparse: true } },
    botClickedAt: { type: Date },
    dismissedAt: { type: Date }
  },
  { timestamps: true }
);
AnyaPlanMatchSchema.index({ telegramId: 1, eventId: 1 }, { unique: true });

export const AnyaPlanMatch = model<IAnyaPlanMatch>('AnyaPlanMatch', AnyaPlanMatchSchema);

/* ---------- Схемы входных данных ---------- */

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const SavePlanSchema = z.object({
  when: z.enum(WEEKLY_WHEN_VALUES),
  customDates: z.array(z.string().regex(DATE_KEY_RE)).max(14).optional(),
  timeSlots: z.array(z.enum(WEEKLY_TIME_SLOTS)).max(4).optional(),
  mood: z.enum(WEEKLY_MOOD_VALUES).optional(),
  comfort: z.enum(WEEKLY_COMFORT_VALUES).optional()
});

const MarkSeenSchema = z.object({
  eventIds: z.array(z.string()).min(1).max(30)
});

const BotOpenSchema = z.object({
  eventId: z.string().min(1)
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
  people: ['cafe', 'cafe_bar', 'walk', 'boardgames', 'other'],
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
  coffee: 'Под твоё время · посидеть за кофе',
  walk: 'Под твоё время · прогуляться',
  games: 'Под твоё время · поиграть вместе',
  people: 'Под твоё время · живая компания для знакомства',
  anything: 'Подходит под выбранное тобой время'
};

// Сопоставление категорий сходок с интересами из анкеты для умной сортировки
const CATEGORY_INTEREST_MAP: Record<string, { options: string[]; label: string }> = {
  walk: { options: ['Прогулки по городу', 'Прогулки с собаками'], label: 'прогулки' },
  cafe: { options: ['Кофе и разговоры', 'Кафе и рестораны'], label: 'кофе и разговоры' },
  restaurant: { options: ['Кафе и рестораны', 'Кофе и разговоры'], label: 'кафе и ужины' },
  bar: { options: ['Бары', 'Вечеринки и танцы'], label: 'вечера в баре' },
  cafe_bar: { options: ['Кофе и разговоры', 'Кафе и рестораны', 'Бары'], label: 'кофе и разговоры' },
  boardgames: { options: ['Настольные игры'], label: 'настольные игры' },
  cinema: { options: ['Кино', 'Театр и выступления'], label: 'кино' },
  exhibition: { options: ['Выставки и музеи', 'Театр и выступления', 'Концерты'], label: 'выставки и культуру' },
  museum: { options: ['Выставки и музеи'], label: 'музеи' },
  expo_cinema: { options: ['Кино', 'Выставки и музеи', 'Театр и выступления'], label: 'кино и выставки' },
  sport: { options: ['Спорт и тренировки', 'Горнолыжка', 'Велосипед'], label: 'спорт и движение' },
  trip_outdoors: { options: ['Походы и прогулки на природе', 'Поездки за город'], label: 'вылазки на природу' },
  relax: { options: ['Творческие занятия и мастер-классы', 'Новые и необычные занятия'], label: 'творчество и отдых' },
  learn: { options: ['Творческие занятия и мастер-классы', 'Новые и необычные занятия'], label: 'мастер-классы' }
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
  isNew: boolean;
  score: number;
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

function fitsUserBudget(user: any, ev: IEvent): boolean {
  if (!ev.isPaid || ev.donation) return true;
  const budgetPref: string | undefined = user?.questionnaire?.budget?.[0];
  if (!budgetPref) return true;
  if (budgetPref === 'Предпочитаю бесплатные встречи') return false;
  const price = typeof ev.price === 'number' ? ev.price : 0;
  if (price <= 0) return true;
  if (budgetPref === 'До 15 BYN' && price > 15) return false;
  if (budgetPref === 'Больше 15, но не больше 35 BYN' && price > 35) return false;
  return true;
}

function formatPlanDto(plan?: IAnyaWeeklyPlan | null, now = new Date()) {
  if (!plan) return null;
  if (plan.when === 'unsure') {
    if (shouldShowWeeklyCard(plan, now)) return null;
    return {
      when: 'unsure' as const,
      customDates: [] as string[],
      timeSlots: [] as WeeklyTimeSlot[],
      mood: null,
      comfort: null,
      wishId: null,
      notifyWhenFound: false,
      notifiedAt: plan.notifiedAt ? new Date(plan.notifiedAt).toISOString() : null,
      updatedAt: plan.updatedAt ? new Date(plan.updatedAt).toISOString() : null,
      nextAskAt: plan.nextAskAt ? new Date(plan.nextAskAt).toISOString() : null
    };
  }

  const activeRange = computeSearchRange(plan, now);
  if (!activeRange) return null;

  const customDates = plan.when === 'dates' ? sanitizeCustomDates(plan.customDates, now) : [];
  let effectiveWhen: WeeklyWhen = plan.when;
  if (plan.when === 'tomorrow' && plan.updatedAt) {
    const savedDay = minskDateKey(new Date(plan.updatedAt));
    if (minskDateKey(now) > savedDay) {
      effectiveWhen = 'today';
    }
  }

  return {
    when: effectiveWhen,
    customDates,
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
  plan: Pick<IAnyaWeeklyPlan, 'when' | 'customDates' | 'timeSlots' | 'updatedAt'>,
  now: Date
): { start: Date; end: Date; dateSet: Set<string> | null; allowLateNightSpill: boolean } | null {
  if (!plan || plan.when === 'unsure') return null;
  const allowLateNightSpill = !plan.timeSlots?.length || plan.timeSlots.includes('night');
  const spillMs = allowLateNightSpill ? 5 * HOUR_MS : 0;

  if (plan.when === 'dates') {
    const valid = sanitizeCustomDates(plan.customDates, now);
    if (!valid.length) return null;
    const firstStart = parseMinskDateStart(valid[0]);
    const lastStart = parseMinskDateStart(valid[valid.length - 1]);
    if (!firstStart || !lastStart) return null;
    const end = new Date(lastStart.getTime() + DAY_MS - 1 + spillMs);
    if (end.getTime() <= now.getTime()) return null;
    return {
      start: firstStart,
      end,
      dateSet: new Set(valid),
      allowLateNightSpill
    };
  }

  const rawAnchor = plan.updatedAt ? new Date(plan.updatedAt) : now;
  const anchor = Number.isNaN(rawAnchor.getTime()) ? now : rawAnchor;
  const [windowStart, windowEnd] = wishWindow(plan.when as WishWindow, anchor);
  const end = new Date(windowEnd.getTime() + spillMs);
  if (end.getTime() <= now.getTime()) return null;
  return {
    start: windowStart,
    end,
    dateSet: null,
    allowLateNightSpill
  };
}

interface RawScoredMatch {
  ev: IEvent;
  score: number;
  reason: string;
  participantsCount: number;
}

async function computeScoredMatches(
  user: any,
  plan: Pick<IAnyaWeeklyPlan, 'when' | 'customDates' | 'timeSlots' | 'mood' | 'comfort' | 'updatedAt'>,
  opts: { forBot?: boolean; maxResults?: number; now?: Date } = {}
): Promise<RawScoredMatch[]> {
  if (!plan || plan.when === 'unsure') return [];
  const now = opts.now || new Date();
  const range = computeSearchRange(plan, now);
  if (!range) return [];

  const minLead = opts.forBot ? NOTIFY_MIN_LEAD_MS : 30 * MIN_MS;
  const effectiveStart = new Date(Math.max(range.start.getTime(), now.getTime() + minLead));
  if (effectiveStart >= range.end) return [];

  const hiddenSet = new Set((user.hiddenEvents || []).map(String));
  const blockedSet = new Set((user.blockedUsers || []).map(Number));

  const query: Record<string, any> = {
    isActive: true,
    stopWordsHold: { $ne: true },
    moderationStatus: { $ne: 'rejected' },
    dateTime: { $gte: effectiveStart, $lte: range.end }
  };
  if (opts.forBot) {
    query.createdAt = { $lte: new Date(now.getTime() - BOT_MATURE_EVENT_MS) };
  }

  const [candidates, followedHostIds, dismissedDocs] = await Promise.all([
    Event.find(query).sort({ dateTime: 1 }).limit(80).lean<IEvent[]>(),
    HostFollow.distinct('hostId', { followerId: user.telegramId }).catch(() => [] as number[]),
    AnyaPlanMatch.find(
      { telegramId: user.telegramId, dismissedAt: { $exists: true } },
      { eventId: 1 }
    ).lean()
  ]);

  if (!candidates.length) return [];

  const followedSet = new Set(followedHostIds.map(Number));
  const dismissedSet = new Set(dismissedDocs.map((d) => String(d.eventId)));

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
  const userActivities: string[] = user?.questionnaire?.activities || [];
  const favActivity: string | undefined = user?.questionnaire?.favouriteActivity;

  const scored: RawScoredMatch[] = [];

  for (const ev of candidates) {
    const idStr = String(ev._id);
    if (hiddenSet.has(idStr) || dismissedSet.has(idStr)) continue;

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
    if (ev.category === 'support' || ev.tags?.includes('empaths')) continue;
    if (freeSeats(ev) <= 0) continue;
    if (joinBlockReason(ev, user, user.telegramId)) continue;
    if (!fitsUserBudget(user, ev)) continue;

    const coords = ev.location?.coordinates;
    if (!isEventInUserReach(user, coords, ev.category)) continue;

    const cat = String(ev.category || 'other');
    const exactCat = targetCategories.includes(cat);
    if (mood && mood !== 'people' && mood !== 'anything' && !exactCat) continue;

    const confirmedCount = (ev.participants || []).filter((p) => !participantPending(ev, p)).length;
    const maxP = Number(ev.maxParticipants || 0);
    const welcomeText = String(ev.welcome || '').trim();
    const welcomesSolo = Boolean(ev.welcomesSolo);

    let score = exactCat ? 12 : 5;
    let reason = mood ? MOOD_REASON_LABEL[mood] : 'Подходит под выбранное тобой время';

    // Совпадение с интересами из анкеты человека
    const catInterest = CATEGORY_INTEREST_MAP[cat];
    if (catInterest) {
      if (favActivity && catInterest.options.includes(favActivity)) {
        score += 10;
        if (!mood || mood === 'people' || mood === 'anything') {
          reason = `Твоё время · любимое занятие (${catInterest.label})`;
        }
      } else if (userActivities.some((a) => catInterest.options.includes(a))) {
        score += 6;
        if (!mood || mood === 'people' || mood === 'anything') {
          reason = `Твоё время · тебе близки ${catInterest.label}`;
        }
      }
    }

    // Автор, на которого подписан человек
    if (typeof hostId === 'number' && followedSet.has(hostId)) {
      score += 8;
      reason = 'Твоё время · новая встреча у знакомого автора';
    }

    // Учёт выбранного комфорта
    if (comfort === 'meet_at_door' && (welcomeText || welcomesSolo)) {
      score += 6;
      reason = welcomeText ? `Твоё время · «${welcomeText}»` : 'Твоё время · ведущий встретит новичков';
    } else if (comfort === 'small' && maxP > 0 && maxP <= 8) {
      score += 5;
      reason = `Твоё время · небольшая компания (до ${maxP} чел.)`;
    } else if (comfort === 'duo' && (maxP === 0 || maxP <= 6)) {
      score += 4;
      if (welcomeText || welcomesSolo) {
        score += 2;
        reason = 'Твоё время · комфортно прийти без компании';
      }
    } else if (comfort === 'big' && (maxP === 0 || maxP >= 8)) {
      score += 4;
    }

    if (confirmedCount >= 1) score += 2;

    scored.push({ ev, score, reason, participantsCount: confirmedCount });
  }

  scored.sort((a, b) => b.score - a.score || new Date(a.ev.dateTime).getTime() - new Date(b.ev.dateTime).getTime());
  const uniqueScored = dedupeRecommendedEvents(scored, (s) => s.ev);
  return uniqueScored.slice(0, opts.maxResults ?? 5);
}

async function syncAndFormatMatches(
  user: IUser,
  scored: RawScoredMatch[],
  markAllSeenNow = false
): Promise<{ items: WeeklyPlanMatchDto[]; unseenCount: number }> {
  if (!scored.length) return { items: [], unseenCount: 0 };

  const now = new Date();
  const eventObjectIds = scored.map((s) => s.ev._id);

  // Записываем или обновляем записи в журнале совпадений AnyaPlanMatch
  await Promise.all(
    scored.map((s) =>
      AnyaPlanMatch.updateOne(
        { telegramId: user.telegramId, eventId: s.ev._id },
        {
          $set: {
            reason: s.reason,
            score: s.score,
            ...(markAllSeenNow ? { seenInAppAt: now } : {})
          }
        },
        { upsert: true }
      ).catch(() => {})
    )
  );

  const docs = await AnyaPlanMatch.find({
    telegramId: user.telegramId,
    eventId: { $in: eventObjectIds }
  }).lean<IAnyaPlanMatch[]>();
  const docMap = new Map(docs.map((d) => [String(d.eventId), d]));
  const legacySeen = new Set((user.anyaWeeklyPlan?.seenEventIds || []).map(String));

  let unseenCount = 0;
  const items: WeeklyPlanMatchDto[] = scored.map(({ ev, reason, score, participantsCount }) => {
    const id = String(ev._id);
    const matchDoc = docMap.get(id);
    const seen = markAllSeenNow || Boolean(matchDoc?.seenInAppAt) || legacySeen.has(id);
    if (!seen) unseenCount += 1;
    return {
      id,
      title: ev.title,
      dateTime: new Date(ev.dateTime).toISOString(),
      locationName: ev.locationName || '',
      price: typeof ev.price === 'number' ? ev.price : undefined,
      priceNote: (ev as any).payment?.priceNote || undefined,
      category: ev.category || undefined,
      participantsCount,
      maxParticipants: ev.maxParticipants || undefined,
      welcomeNote: ev.welcome || (ev.welcomesSolo ? 'Встречу новичков на месте' : undefined),
      reason,
      isNew: !seen,
      score
    };
  });

  return { items, unseenCount };
}

/* ---------- Интеграция с разделом «Подобрано» (/api/smart-gather/for-you) ---------- */

export async function getAnyaPlanForYouItems(
  me: any,
  formatEventFn: (ev: IEvent, viewerId: number) => any,
  nowMs = Date.now()
): Promise<Array<{ event: any; reason: string; seen: boolean; personal: boolean }>> {
  const plan = me?.anyaWeeklyPlan as IAnyaWeeklyPlan | undefined;
  if (!plan || plan.when === 'unsure') return [];
  if (plan.nextAskAt && new Date(plan.nextAskAt).getTime() <= nowMs) return [];

  const scored = await computeScoredMatches(me, plan, { maxResults: 5, now: new Date(nowMs) });
  if (!scored.length) return [];

  const docs = await AnyaPlanMatch.find({
    telegramId: me.telegramId,
    eventId: { $in: scored.map((s) => s.ev._id) }
  }).lean<IAnyaPlanMatch[]>();
  const docMap = new Map(docs.map((d) => [String(d.eventId), d]));
  const legacySeen = new Set((plan.seenEventIds || []).map(String));

  return scored.map(({ ev, reason }) => {
    const id = String(ev._id);
    const seen = Boolean(docMap.get(id)?.seenInAppAt) || legacySeen.has(id);
    return {
      event: formatEventFn(ev, me.telegramId),
      reason: `✨ Аня: ${reason}`,
      seen,
      personal: true
    };
  });
}

/* ---------- Маршруты API ---------- */

export function setupAnyaWeeklyPlanRoutes(app: Express) {
  app.get('/api/anya/weekly-plan', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const telegramId = req.telegramUser!.id;
      const user = await User.findOne({ telegramId }).lean<IUser>();
      if (!user) return res.status(404).json({ error: 'Анкета не найдена' });

      const now = new Date();
      const plan = user.anyaWeeklyPlan || null;
      const show = shouldShowWeeklyCard(plan, now);
      const activePlanDto = formatPlanDto(plan, now);
      let matchingEvents: WeeklyPlanMatchDto[] = [];
      let unseenCount = 0;

      if (plan && activePlanDto && activePlanDto.when !== 'unsure' && !show) {
        const scored = await computeScoredMatches(user, plan, { maxResults: 5, now });
        const synced = await syncAndFormatMatches(user, scored, false);
        matchingEvents = synced.items;
        unseenCount = synced.unseenCount;
      }

      res.json({
        plan: activePlanDto,
        shouldShowCard: show,
        matchingEvents,
        unseenCount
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

        const prevLastBotNotify = user.anyaWeeklyPlan?.lastBotNotifyAt;
        const draftPlan: IAnyaWeeklyPlan = {
          when,
          ...(customDates.length ? { customDates } : {}),
          ...(timeSlots.length ? { timeSlots } : {}),
          ...(when !== 'unsure' && mood ? { mood } : {}),
          ...(when !== 'unsure' && comfort ? { comfort } : {}),
          ...(wishId ? { wishId } : {}),
          notifyWhenFound: when !== 'unsure',
          ...(prevLastBotNotify ? { lastBotNotifyAt: prevLastBotNotify } : {}),
          updatedAt: now,
          nextAskAt
        };

        let matchingEvents: WeeklyPlanMatchDto[] = [];
        if (when !== 'unsure') {
          const scored = await computeScoredMatches(user.toObject() as IUser, draftPlan, { maxResults: 5, now });
          // Сходки, которые человек видит сразу на финальном экране сохранения, помечаем просмотренными
          const synced = await syncAndFormatMatches(user.toObject() as IUser, scored, true);
          matchingEvents = synced.items;
          if (matchingEvents.length > 0) {
            draftPlan.seenEventIds = matchingEvents.map((e) => e.id);
          }
        }

        user.anyaWeeklyPlan = draftPlan;
        await user.save();

        res.json({
          plan: formatPlanDto(draftPlan, now),
          shouldShowCard: false,
          matchingEvents,
          unseenCount: 0,
          wishCreated
        });
      } catch (err) {
        console.warn('⚠️ POST /api/anya/weekly-plan:', (err as Error)?.message || err);
        res.status(500).json({ error: 'Не получилось сохранить ответ. Попробуй ещё раз' });
      }
    }
  );

  // Отметить совпавшие сходки просмотренными в приложении (анти-дубль для бота + сброс бейджа)
  app.post(
    '/api/anya/weekly-plan/seen',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'просмотр подбора Ани', windowMs: 60_000, max: 60 }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const parsed = MarkSeenSchema.safeParse(req.body || {});
        if (!parsed.success) return res.sendStatus(400);

        const telegramId = req.telegramUser!.id;
        const validIds = parsed.data.eventIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
        if (!validIds.length) return res.json({ ok: true });

        const now = new Date();
        await Promise.all([
          AnyaPlanMatch.updateMany(
            {
              telegramId,
              eventId: { $in: validIds.map((id) => new mongoose.Types.ObjectId(id)) },
              seenInAppAt: { $exists: false }
            },
            { $set: { seenInAppAt: now } }
          ),
          User.updateOne(
            { telegramId, 'anyaWeeklyPlan.when': { $exists: true } },
            { $addToSet: { 'anyaWeeklyPlan.seenEventIds': { $each: validIds } } }
          )
        ]);

        res.json({ ok: true });
      } catch {
        res.status(500).json({ error: 'Не удалось отметить просмотр' });
      }
    }
  );

  // Фиксация перехода по кнопке «Посмотреть сходку» из уведомления Ани в боте
  app.post(
    '/api/anya/weekly-plan/bot-open',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'открытие подбора Ани из бота', windowMs: 60_000, max: 30 }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const parsed = BotOpenSchema.safeParse(req.body || {});
        if (!parsed.success || !mongoose.Types.ObjectId.isValid(parsed.data.eventId)) {
          return res.sendStatus(400);
        }
        const telegramId = req.telegramUser!.id;
        const eventObjId = new mongoose.Types.ObjectId(parsed.data.eventId);
        const now = new Date();

        await Promise.all([
          AnyaPlanMatch.updateOne(
            { telegramId, eventId: eventObjId },
            {
              $set: { seenInAppAt: now },
              $setOnInsert: { reason: 'Из уведомления Ани', score: 10 }
            },
            { upsert: true }
          ),
          AnyaPlanMatch.updateOne(
            { telegramId, eventId: eventObjId, botClickedAt: { $exists: false } },
            { $set: { botClickedAt: now } }
          ),
          User.updateOne(
            { telegramId, 'anyaWeeklyPlan.when': { $exists: true } },
            { $addToSet: { 'anyaWeeklyPlan.seenEventIds': parsed.data.eventId } }
          )
        ]);

        res.json({ ok: true });
      } catch {
        res.sendStatus(500);
      }
    }
  );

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
        await user.save();

        res.json({ plan: formatPlanDto(user.anyaWeeklyPlan) });
      } catch (err) {
        console.warn('⚠️ POST /api/anya/weekly-plan/notify:', (err as Error)?.message || err);
        res.status(500).json({ error: 'Не получилось обновить настройку уведомлений' });
      }
    }
  );
}

/* ---------- Уведомления от Ани в Telegram + обработка кнопок ---------- */

const SHORT_MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const SLOT_LABELS_RU: Record<WeeklyTimeSlot, string> = {
  morning: 'утром',
  day: 'днём',
  evening: 'вечером',
  night: 'ночью'
};

function formatCompactDateKeysRu(keys: string[]): string {
  if (!keys.length) return '';
  const sorted = [...new Set(keys)].sort();
  const uniqueMonths = new Set(sorted.map((k) => k.slice(0, 7))).size;
  const maxFull = uniqueMonths > 1 ? 4 : 5;
  const shown = sorted.length > maxFull ? sorted.slice(0, 4) : sorted;
  const rest = sorted.length - shown.length;

  const groups: Array<{ ym: string; monthLabel: string; days: number[] }> = [];
  for (const k of shown) {
    const [y, m, d] = k.split('-').map(Number);
    if (!y || !m || !d) continue;
    const ym = `${y}-${m}`;
    const monthLabel = SHORT_MONTHS_RU[(m || 1) - 1] || '';
    const last = groups[groups.length - 1];
    if (last && last.ym === ym) {
      last.days.push(d);
    } else {
      groups.push({ ym, monthLabel, days: [d] });
    }
  }

  const text = groups.map((g) => `${g.days.join(', ')} ${g.monthLabel}`.trim()).join(', ');
  return rest > 0 ? `${text} (+${rest})` : text;
}

function describeWhenForTelegram(plan: IAnyaWeeklyPlan, now = new Date()): string {
  let dayPart = 'на эту неделю';
  if (plan.when === 'today') {
    dayPart = 'на сегодня';
  } else if (plan.when === 'tomorrow') {
    const savedDay = plan.updatedAt ? minskDateKey(new Date(plan.updatedAt)) : minskDateKey(now);
    dayPart = minskDateKey(now) > savedDay ? 'на сегодня' : 'на завтра';
  } else if (plan.when === 'weekend') {
    dayPart = 'на выходные';
  } else if (plan.when === 'dates' && plan.customDates?.length) {
    const validDates = sanitizeCustomDates(plan.customDates, now);
    const sourceDates = validDates.length ? validDates : plan.customDates;
    const formatted = formatCompactDateKeysRu(sourceDates);
    if (formatted) dayPart = `на ${formatted}`;
  }
  const slotPart =
    plan.timeSlots?.length && plan.timeSlots.length < 4
      ? plan.timeSlots.map((s) => SLOT_LABELS_RU[s]).join(', ')
      : '';
  return slotPart ? `${dayPart} (${slotPart})` : dayPart;
}

function isMinskBotWindow(now = new Date()): boolean {
  const m = toMinskDate(now);
  const minutes = m.getUTCHours() * 60 + m.getUTCMinutes();
  // Пишем только в комфортное дневное время: с 10:00 до 21:30 по Минску
  return minutes >= 10 * 60 && minutes <= 21 * 60 + 30;
}

function answerTgCallback(callbackQueryId: string, text = '') {
  if (!process.env.TELEGRAM_BOT_TOKEN) return Promise.resolve();
  return telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, ...(text ? { text } : {}) })
  }).catch(() => {});
}

export async function handleAnyaPlanCallback(query: any): Promise<boolean> {
  const data = String(query?.data || '');
  if (!data.startsWith('ap:')) return false;

  const fromId = Number(query?.from?.id);
  if (!fromId) {
    await answerTgCallback(query.id);
    return true;
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'mute') {
    await User.updateOne(
      { telegramId: fromId, 'anyaWeeklyPlan.when': { $exists: true } },
      { $set: { 'anyaWeeklyPlan.notifyWhenFound': false } }
    ).catch(() => {});
    await answerTgCallback(query.id, 'Хорошо, до следующей недели писать в боте не буду 🤗');
    return true;
  }

  if (action === 'skip') {
    const eventId = parts[2] || '';
    if (mongoose.Types.ObjectId.isValid(eventId)) {
      const now = new Date();
      await Promise.all([
        AnyaPlanMatch.updateOne(
          { telegramId: fromId, eventId: new mongoose.Types.ObjectId(eventId) },
          { $set: { dismissedAt: now, seenInAppAt: now } },
          { upsert: true }
        ),
        User.updateOne({ telegramId: fromId }, { $addToSet: { hiddenEvents: eventId } })
      ]).catch(() => {});
    }
    await answerTgCallback(query.id, 'Поняла, эту сходку больше не предлагаю 🤗');
    return true;
  }

  await answerTgCallback(query.id);
  return true;
}

let notifyRunning = false;

export async function runAnyaWeeklyNotifyTick() {
  if (notifyRunning || !process.env.TELEGRAM_BOT_TOKEN) return;
  const now = new Date();
  if (!isMinskBotWindow(now)) return;
  notifyRunning = true;

  try {
    const cooldownThreshold = new Date(now.getTime() - BOT_USER_COOLDOWN_MS);
    const waitingUsers = await User.find({
      'anyaWeeklyPlan.notifyWhenFound': true,
      'anyaWeeklyPlan.when': { $in: ['today', 'tomorrow', 'weekend', 'dates'] },
      'anyaWeeklyPlan.nextAskAt': { $gt: now },
      $and: [
        {
          $or: [
            { 'anyaWeeklyPlan.lastBotNotifyAt': { $exists: false } },
            { 'anyaWeeklyPlan.lastBotNotifyAt': { $lte: cooldownThreshold } }
          ]
        },
        {
          $or: [
            { 'anyaWeeklyPlan.notifiedAt': { $exists: false } },
            { 'anyaWeeklyPlan.notifiedAt': { $lte: cooldownThreshold } }
          ]
        }
      ],
      canMessage: { $ne: false },
      isBanned: { $ne: true }
    })
      .limit(45)
      .lean<IUser[]>();

    for (const user of waitingUsers) {
      const plan = user.anyaWeeklyPlan;
      if (!plan || plan.when === 'unsure') continue;

      const scored = await computeScoredMatches(user, plan, { forBot: true, maxResults: 6, now });
      if (!scored.length) continue;

      const existingMatches = await AnyaPlanMatch.find({
        telegramId: user.telegramId,
        eventId: { $in: scored.map((s) => s.ev._id) }
      }).lean<IAnyaPlanMatch[]>();
      const matchMap = new Map(existingMatches.map((m) => [String(m.eventId), m]));
      const legacySeen = new Set((plan.seenEventIds || []).map(String));

      // Ищем лучшую сходку, которую человек ещё не видел ни в приложении, ни в боте
      const candidate = scored.find((s) => {
        const id = String(s.ev._id);
        if (legacySeen.has(id) || plan.notifiedEventId === id) return false;
        const m = matchMap.get(id);
        if (m?.seenInAppAt || m?.botSentAt || m?.dismissedAt) return false;
        return true;
      });

      if (!candidate) continue;
      const evDoc = candidate.ev;
      const evIdStr = String(evDoc._id);

      // Атомарно бронируем право отправить уведомление этому человеку (не чаще раза в 24 часа)
      const claimed = await User.updateOne(
        {
          telegramId: user.telegramId,
          'anyaWeeklyPlan.notifyWhenFound': true,
          $or: [
            { 'anyaWeeklyPlan.lastBotNotifyAt': { $exists: false } },
            { 'anyaWeeklyPlan.lastBotNotifyAt': { $lte: cooldownThreshold } }
          ]
        },
        {
          $set: {
            'anyaWeeklyPlan.lastBotNotifyAt': now,
            'anyaWeeklyPlan.notifiedAt': now,
            'anyaWeeklyPlan.notifiedEventId': evIdStr
          },
          $addToSet: {
            'anyaWeeklyPlan.seenEventIds': evIdStr
          }
        }
      );
      if (!claimed.modifiedCount) continue;

      await AnyaPlanMatch.updateOne(
        { telegramId: user.telegramId, eventId: evDoc._id },
        {
          $set: {
            reason: candidate.reason,
            score: candidate.score,
            botSentAt: now
          }
        },
        { upsert: true }
      ).catch(() => {});

      const name = escapeHtml(user.firstName || 'Привет');
      const whenPhrase = escapeHtml(describeWhenForTelegram(plan, now));
      const text = [
        `🤗 <b>${name}, нашла сходку как раз под твоё время ${whenPhrase}!</b>`,
        '',
        eventSummaryHtml(evDoc),
        `✨ <i>${escapeHtml(candidate.reason)}</i>`,
        '',
        'Обещала позвать, если появится что-то интересное для тебя. Заглянешь?',
        '',
        'твоя помощница,',
        'Аня (НЕ)Сводник 🤗'
      ].join('\n');

      await sendWithButtons(user.telegramId, text, [
        [{ text: 'Посмотреть сходку', path: `${eventAppPath(evDoc)}&ap=1` }],
        [{ text: '🗓 Изменить своё время', path: '?tab=events&want=1&anyaEdit=1' }],
        [
          { text: '🙈 Не моё', data: `ap:skip:${evIdStr}` },
          { text: '🔕 Пауза на неделю', data: 'ap:mute' }
        ]
      ]).catch(() => {});
    }
  } catch (err) {
    console.warn('⚠️ Anya weekly notify loop:', (err as Error)?.message || err);
  } finally {
    notifyRunning = false;
  }
}

export function startAnyaWeeklyNotifyLoop() {
  setTimeout(() => void runAnyaWeeklyNotifyTick(), 2 * MIN_MS);
  setInterval(() => void runAnyaWeeklyNotifyTick(), NOTIFY_LOOP_MS);
}

/* ---------- Админ-команда /anyatest для живой проверки уведомлений ---------- */

export async function handleAnyaPlanCommand(message: any): Promise<boolean> {
  const text = String(message?.text || '').trim();
  if (!/^\/anyatest(?:@\w+)?$/i.test(text)) return false;

  const fromId = Number(message?.from?.id);
  const chatId = Number(message?.chat?.id);
  if (message?.chat?.type !== 'private' || !isAdmin(fromId)) return true;

  try {
    const user = await User.findOne({ telegramId: fromId });
    if (!user) {
      await sendTelegramMessage(chatId, 'Анкета не найдена.');
      return true;
    }

    const now = new Date();
    let plan = user.anyaWeeklyPlan;
    let scored =
      plan && plan.when !== 'unsure'
        ? await computeScoredMatches(user.toObject() as IUser, plan, { maxResults: 3, now })
        : [];

    // Если под текущий узкий план сходок нет — берём ближайшую активную сходку, чтобы показать образец
    let fallbackEvent: IEvent | null = null;
    if (!scored.length) {
      fallbackEvent = await Event.findOne({
        isActive: true,
        stopWordsHold: { $ne: true },
        moderationStatus: { $ne: 'rejected' },
        dateTime: { $gt: new Date(now.getTime() + 30 * MIN_MS) },
        'creator.telegramId': { $ne: fromId }
      })
        .sort({ dateTime: 1 })
        .lean<IEvent>();

      if (!fallbackEvent) {
        await sendTelegramMessage(chatId, 'Сейчас в базе нет подходящей будущей сходки от другого автора для теста.');
        return true;
      }

      // Если план не активен, временно выставляем активный план на дату тестовой сходки, чтобы в приложении загорелось «Новое»
      const evDateKey = minskDateKey(new Date(fallbackEvent.dateTime));
      user.anyaWeeklyPlan = {
        when: 'dates',
        customDates: [evDateKey],
        mood: 'anything',
        notifyWhenFound: true,
        seenEventIds: [],
        updatedAt: now,
        nextAskAt: new Date(now.getTime() + WEEKLY_INTERVAL_MS)
      };
      await user.save();
      plan = user.anyaWeeklyPlan;
      scored = [
        {
          ev: fallbackEvent,
          score: 20,
          reason: 'Тестовое совпадение под твоё время',
          participantsCount: (fallbackEvent.participants || []).length
        }
      ];
    }

    const target = scored[0];
    const targetId = String(target.ev._id);

    // Сбрасываем «просмотрено» для тестовой сходки, чтобы в приложении загорелись точка у Ани, плашка и «Новое»
    await Promise.all([
      AnyaPlanMatch.updateOne(
        { telegramId: fromId, eventId: target.ev._id },
        {
          $set: { reason: target.reason, score: target.score },
          $unset: { seenInAppAt: 1, dismissedAt: 1 }
        },
        { upsert: true }
      ),
      User.updateOne(
        { telegramId: fromId },
        { $pull: { 'anyaWeeklyPlan.seenEventIds': targetId } }
      )
    ]);

    const name = escapeHtml(user.firstName || 'Миша');
    const whenPhrase = escapeHtml(plan ? describeWhenForTelegram(plan, now) : 'на эту неделю');
    const html = [
      `🧪 <i>Тест /anyatest · в приложении сейчас тоже загорелось «Новое (+1)»</i>`,
      '',
      `🤗 <b>${name}, нашла сходку как раз под твоё время ${whenPhrase}!</b>`,
      '',
      eventSummaryHtml(target.ev),
      `✨ <i>${escapeHtml(target.reason)}</i>`,
      '',
      'Обещала позвать, если появится что-то интересное для тебя. Заглянешь?',
      '',
      'твоя помощница,',
      'Аня (НЕ)Сводник 🤗'
    ].join('\n');

    await sendWithButtons(chatId, html, [
      [{ text: 'Посмотреть сходку', path: `${eventAppPath(target.ev)}&ap=1` }],
      [{ text: '🗓 Изменить своё время', path: '?tab=events&want=1&anyaEdit=1' }],
      [
        { text: '🙈 Не моё', data: `ap:skip:${targetId}` },
        { text: '🔕 Пауза на неделю', data: 'ap:mute' }
      ]
    ]);
  } catch (err) {
    console.warn('⚠️ /anyatest:', (err as Error)?.message || err);
    await sendTelegramMessage(chatId, 'Не получилось собрать тест. Попробуй ещё раз.');
  }
  return true;
}

/* ---------- Статистика для /stats ---------- */

export async function anyaPlanStatsLines(since: Date): Promise<string[]> {
  const now = new Date();
  const [activePlans, unsurePlans, mutedPlans, appSeenCount, botSentDocs, botClickedCount, dismissedCount] =
    await Promise.all([
      User.countDocuments({
        'anyaWeeklyPlan.when': { $in: ['today', 'tomorrow', 'weekend', 'dates'] },
        'anyaWeeklyPlan.nextAskAt': { $gt: now }
      }),
      User.countDocuments({
        'anyaWeeklyPlan.when': 'unsure',
        'anyaWeeklyPlan.nextAskAt': { $gt: now }
      }),
      User.countDocuments({
        'anyaWeeklyPlan.when': { $in: ['today', 'tomorrow', 'weekend', 'dates'] },
        'anyaWeeklyPlan.nextAskAt': { $gt: now },
        'anyaWeeklyPlan.notifyWhenFound': false
      }),
      AnyaPlanMatch.countDocuments({ seenInAppAt: { $gte: since } }),
      AnyaPlanMatch.find({ botSentAt: { $gte: since } }, { telegramId: 1, eventId: 1 }).lean(),
      AnyaPlanMatch.countDocuments({ botClickedAt: { $gte: since } }),
      AnyaPlanMatch.countDocuments({ dismissedAt: { $gte: since } })
    ]);

  if (!activePlans && !unsurePlans && !appSeenCount && !botSentDocs.length) return [];

  // Сколько получателей реально записались на присланную или показанную Аней сходку
  let joinedAfterBot = 0;
  if (botSentDocs.length > 0) {
    const evIds = [...new Set(botSentDocs.map((d) => String(d.eventId)))].map((id) => new mongoose.Types.ObjectId(id));
    const evs = await Event.find({ _id: { $in: evIds } }, { participants: 1 }).lean<IEvent[]>();
    const pMap = new Map(evs.map((e) => [String(e._id), new Set((e.participants || []).map((p) => p.telegramId))]));
    for (const d of botSentDocs) {
      if (pMap.get(String(d.eventId))?.has(d.telegramId)) joinedAfterBot += 1;
    }
  }

  return [
    `🤗 <b>Подбор от Ани (свободное время)</b>: активных планов ${activePlans} (пауза в боте ${mutedPlans}) · «пока не знаю» ${unsurePlans}`,
    `Совпадения за 30 дн.: увидели в приложении ${appSeenCount} · бот прислал ${botSentDocs.length} -> открыли ${botClickedCount} -> записались ${joinedAfterBot}${dismissedCount ? ` · скрыли ${dismissedCount}` : ''}`
  ];
}
