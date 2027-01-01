import { telegramFetch } from './i18n/telegram';
import { heartTaste } from './heartTaste';
import { Express, Response } from 'express';
import mongoose, { Schema, model, Types } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Event, IEvent, IEventSmartGather, participantPending } from './models/Event';
import { EventTemplate } from './models/EventTemplate';
import { User } from './models/User';
import { Wish, IWish } from './models/Wish';
import { HostFollow, HostFollowPing } from './hostFollow';
import { audienceUsersQuery } from './eventAudience';
import { theirPreferencesAllow } from './preferences';
import { freeSeats, joinBlockReason } from './eventJoin';
import { eventSummaryHtml, eventAppPath } from './eventNotify';
import { invitePoint, isKnownArea, nearestArea } from './utils/userLocation';
import { isEventInUserReach } from './utils/cityScope';
import { areDuplicateRecommendedEvents, dedupeRecommendedEvents } from './utils/dedupeEvents';
import { inCityPhrase } from './data/belarusCities';
import { calculateDistanceMeters } from './utils/geoUtils';
import { escapeHtml, markCannotMessage, sendTelegramMessage, userMentionHtml } from './utils/telegramNotify';
import { isAdmin, adminIds } from './news';
import { priceShort } from './texts';
import { sendWithButtons, Btn } from './wishes';
import { meetupCreatePath } from './eventTemplates';
import { captureAnalytics } from './analytics';
import { RecruitPing } from './recruitHelp';
import { getAnyaPlanForYouItems } from './anyaWeeklyPlan';
import { cleanQuestionnaire } from './profile/validation';
import { legacyActivities, QUESTIONNAIRE_VERSION, questionnaireCount } from './profile/questionnaire';

/**
 * Шаг 3: «Умный сбор от бота + Карта спроса + Персональные подборки (2–5 встреч)».
 *
 * 1. Фильтр живой активности:
 *    - Ядро (Волна 1): заходили за последние 7 дней.
 *    - Тёплые (Волна 2): заходили 8–14 дней назад (добираем, только если ядра меньше 120 человек).
 *    - Старше 14 дней: в коммерческий «Умный сбор» не попадают.
 * 2. Бюджет и интерес важнее района:
 *    - Жёстко уважаем бюджет из анкеты (не шлём платные тем, кто выбрал «только бесплатные», и дороже выбранного потолка).
 *    - География по умолчанию — весь Минск по совпадению интересов (удобный район даёт плюс к сортировке, но не отсекает).
 * 3. Бережная доставка без спама:
 *    - Обычная пауза в боте 36 часов. Через 24 часа можно прислать одну ближайшую встречу по точному совпадению с «Хочу», если ждать обычной подборки поздно.
 *    - Анти-дубль: если человек уже посмотрел подборку в приложении («Для тебя»), бот лишний раз не пишет.
 *    - Первые 2 коммерческие встречи каждому ведущему — бесплатный тест-драйв «Умного сбора».
 */

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MINSK = 3 * HOUR;

export const SMART_GATHER_ENABLED = false;
export const SMART_FREE_TRIALS = 2;
const MATCH_DELAY = 15 * MIN;         // даём ведущему 15 минут поправить опечатку после публикации
const MATCH_MAX_AGE = 48 * HOUR;
const TARGET_CORE = 120;              // если ядра 7 дней хватает, вторую волну (8–14 дней) не трогаем
const MAX_MATCHES_PER_EVENT = 140;    // потолок подбора на одну встречу
const BUNDLE_COOLDOWN = 36 * HOUR;
const URGENT_WISH_COOLDOWN = 24 * HOUR;
const URGENT_WISH_WINDOW = 12 * HOUR;
const MIN_BUNDLE_LEAD = HOUR;
const BUNDLE_RECIPIENT_LIMIT = 35;
const unseenSmartMatch = { status: 'queued', seenInAppAt: { $exists: false }, batchAt: { $exists: false } };
const unsentBundleMatch = { ...unseenSmartMatch, botFilteredAt: { $exists: false } };
const SNOOZE_DAYS = 5;                // «🙅 Реже подборки» — тишина на 5 дней
const STRIKE_MUTE_DAYS = 30;          // 3 нажатия «Не моё» на рубрику — приглушаем рубрику на месяц
const AREA_RADIUS_M = 3000;           // если ведущий сам выбрал локальный сбор рядом с местом

// Сопоставление категорий сходок с ответами анкеты questionnaire.ts
const CATEGORY_ACTIVITIES: Record<string, { options: string[]; legacy?: string; label: string; emoji: string }> = {
  walk: { options: ['Прогулки по городу', 'Прогулки с собаками'], legacy: 'walk', label: 'прогулки по городу', emoji: '🚶' },
  cafe: { options: ['Кофе и разговоры', 'Кафе и рестораны'], legacy: 'cafe_bar', label: 'кофе и разговоры', emoji: '☕' },
  restaurant: { options: ['Кафе и рестораны', 'Кофе и разговоры'], legacy: 'cafe_bar', label: 'кафе и ужины', emoji: '🍽' },
  bar: { options: ['Бары', 'Вечеринки и танцы'], legacy: 'cafe_bar', label: 'бары и вечера', emoji: '🍸' },
  cafe_bar: { options: ['Кофе и разговоры', 'Кафе и рестораны', 'Бары'], legacy: 'cafe_bar', label: 'кафе и разговоры', emoji: '☕' },
  boardgames: { options: ['Настольные игры'], legacy: 'boardgames', label: 'настольные игры', emoji: '🎲' },
  cinema: { options: ['Кино', 'Театр и выступления'], legacy: 'expo_cinema', label: 'кино и обсуждения', emoji: '🎬' },
  exhibition: { options: ['Выставки и музеи', 'Театр и выступления', 'Концерты'], legacy: 'expo_cinema', label: 'выставки и культуру', emoji: '🖼' },
  museum: { options: ['Выставки и музеи'], legacy: 'expo_cinema', label: 'музеи и экскурсии', emoji: '🏛' },
  expo_cinema: { options: ['Кино', 'Выставки и музеи', 'Театр и выступления'], legacy: 'expo_cinema', label: 'кино и выставки', emoji: '🎨' },
  sport: { options: ['Спорт и тренировки', 'Горнолыжка', 'Велосипед'], legacy: 'sport', label: 'спорт и движение', emoji: '🚴' },
  trip_outdoors: { options: ['Походы и прогулки на природе', 'Поездки за город'], legacy: 'trip_outdoors', label: 'природу и выезды', emoji: '🌲' },
  relax: { options: ['Творческие занятия и мастер-классы', 'Новые и необычные занятия', 'Кофе и разговоры'], label: 'отдых и перезагрузку', emoji: '🧖' },
  learn: { options: ['Творческие занятия и мастер-классы', 'Новые и необычные занятия'], label: 'мастер-классы и практику', emoji: '🧭' },
  support: { options: ['Кофе и разговоры'], label: 'тёплую поддержку', emoji: '🫂' },
  other: { options: ['Творческие занятия и мастер-классы', 'Новые и необычные занятия', 'Вечеринки и танцы', 'Концерты'], label: 'необычные занятия', emoji: '✨' }
};

export interface ISmartMatch {
  _id: Types.ObjectId;
  eventId: Types.ObjectId;
  hostId: number;
  toId: number;
  tier: 1 | 2;
  score: number;
  reason: string;
  category: string;
  status: 'queued' | 'bundled' | 'seen_app' | 'opened' | 'dismissed';
  batchAt?: Date;
  botDeliveredAt?: Date;
  botDeliveryFailedAt?: Date;
  botFilteredAt?: Date;
  botLinkOpenedAt?: Date;
  botCardOpenedAt?: Date;
  botJoinClickedAt?: Date;
  botSignupAt?: Date;
  botConfirmedAt?: Date;
  wishWatchId?: Types.ObjectId;
  urgentWishDelivery?: boolean;
  seenInAppAt?: Date;
  openedAt?: Date;
  cardOpenedAt?: Date;
  createdAt: Date;
}

const SmartMatchSchema = new Schema<ISmartMatch>(
  {
    eventId: { type: Schema.Types.ObjectId, required: true },
    hostId: { type: Number, required: true },
    toId: { type: Number, required: true },
    tier: { type: Number, enum: [1, 2], default: 1 },
    score: { type: Number, default: 0 },
    reason: { type: String, required: true, maxlength: 100 },
    category: { type: String, required: true },
    status: { type: String, enum: ['queued', 'bundled', 'seen_app', 'opened', 'dismissed'], default: 'queued' },
    batchAt: { type: Date },
    botDeliveredAt: { type: Date },
    botDeliveryFailedAt: { type: Date },
    botFilteredAt: { type: Date },
    botLinkOpenedAt: { type: Date },
    botCardOpenedAt: { type: Date },
    botJoinClickedAt: { type: Date },
    botSignupAt: { type: Date },
    botConfirmedAt: { type: Date },
    wishWatchId: { type: Schema.Types.ObjectId },
    urgentWishDelivery: { type: Boolean },
    seenInAppAt: { type: Date },
    openedAt: { type: Date },
    cardOpenedAt: { type: Date }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
SmartMatchSchema.index({ eventId: 1, toId: 1 }, { unique: true });
SmartMatchSchema.index({ toId: 1, status: 1, score: -1 });
SmartMatchSchema.index({ eventId: 1, status: 1 });

export const SmartMatch: mongoose.Model<ISmartMatch> =
  (mongoose.models.SmartMatch as mongoose.Model<ISmartMatch>) || model<ISmartMatch>('SmartMatch', SmartMatchSchema);

interface ISmartUserPref {
  telegramId: number;
  lastBundleAt?: Date;
  lastBundleAttemptAt?: Date;
  snoozedUntil?: Date;
  categoryStrikes?: Record<string, { count: number; mutedUntil?: Date }>;
  likedCategories?: Record<string, number>;
  likedHosts?: Record<string, number>;
  hiddenCategories?: Record<string, number>;
}

const SmartUserPrefSchema = new Schema<ISmartUserPref>(
  {
    telegramId: { type: Number, required: true, unique: true },
    lastBundleAt: { type: Date },
    lastBundleAttemptAt: { type: Date },
    snoozedUntil: { type: Date },
    categoryStrikes: { type: Schema.Types.Mixed, default: {} },
    likedCategories: { type: Schema.Types.Mixed, default: {} },
    likedHosts: { type: Schema.Types.Mixed, default: {} },
    hiddenCategories: { type: Schema.Types.Mixed, default: {} }
  },
  { timestamps: false }
);

export const SmartUserPref: mongoose.Model<ISmartUserPref> =
  (mongoose.models.SmartUserPref as mongoose.Model<ISmartUserPref>) || model<ISmartUserPref>('SmartUserPref', SmartUserPrefSchema);

interface ISmartFeedbackLog {
  telegramId: number;
  eventId?: Types.ObjectId;
  category?: string;
  action: 'like' | 'hide' | 'undo_hide' | 'more';
  createdAt: Date;
}

const SmartFeedbackLogSchema = new Schema<ISmartFeedbackLog>(
  {
    telegramId: { type: Number, required: true },
    eventId: { type: Schema.Types.ObjectId },
    category: { type: String },
    action: { type: String, enum: ['like', 'hide', 'undo_hide', 'more'], required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
SmartFeedbackLogSchema.index({ action: 1, createdAt: -1 });
SmartFeedbackLogSchema.index({ telegramId: 1, action: 1 });

export const SmartFeedbackLog: mongoose.Model<ISmartFeedbackLog> =
  (mongoose.models.SmartFeedbackLog as mongoose.Model<ISmartFeedbackLog>) ||
  model<ISmartFeedbackLog>('SmartFeedbackLog', SmartFeedbackLogSchema);

interface ISmartHostPushLog {
  campaign: string;
  telegramId: number;
  sentAt: Date;
  delivered: boolean;
}

const SmartHostPushLogSchema = new Schema<ISmartHostPushLog>(
  {
    campaign: { type: String, required: true },
    telegramId: { type: Number, required: true },
    sentAt: { type: Date, default: Date.now },
    delivered: { type: Boolean, default: false }
  },
  { timestamps: false }
);
SmartHostPushLogSchema.index({ campaign: 1, telegramId: 1 }, { unique: true });

export const SmartHostPushLog: mongoose.Model<ISmartHostPushLog> =
  (mongoose.models.SmartHostPushLog as mongoose.Model<ISmartHostPushLog>) ||
  model<ISmartHostPushLog>('SmartHostPushLog', SmartHostPushLogSchema);

const HOST_PUSH_CAMPAIGN = 'smart_gather_launch_v1';
const pendingHostFeedback = new Map<number, number>(); // telegramId -> expiresAt
let hostPushBusy = false;

export const DEFAULT_HOST_PUSH_HTML =
  `👋 <b>Привет! Это Миша, автор ГУЛЯЙ!</b>\n\n` +
  `Спасибо, что собираешь людей в Минске - именно на таких встречах держится живой город 🧡\n\n` +
  `Я только что добавил три новые штуки специально для организаторов, загляни потестировать:\n\n` +
  `🔔 <b>Подписка на тебя как автора.</b> В карточках твоих сходок (и в боте после оценки «😍 Отлично») появилась кнопка «Звать меня на новые встречи автора». Своя тёплая аудитория теперь копится прямо внутри ГУЛЯЙ!, а рядом с именем видны живые оценки 😍 от участников.\n\n` +
  `📊 <b>Живая «Карта спроса» в анкете сходки.</b> Когда выбираешь тему встречи, приложение сразу показывает, сколько активных ребят за последние 7-14 дней интересуются этим направлением и в каких районах Минска им удобнее собраться.\n\n` +
  `🎯 <b>«Умный сбор» + 2 бесплатных тест-драйва каждому.</b> Точечный подбор активных участников по всему Минску с учётом интересов, удобного времени и бюджета - первые 2 встречи включены бесплатно по умолчанию, чтобы каждый мог попробовать в деле.\n\n` +
  `Попробуй открыть создание встречи, пощёлкать рубрики и посмотреть живой спрос. А если появятся идеи или пожелания - жми кнопку ниже, буду очень рад твоей обратной связи!\n\n` +
  `🤗 Миша Спасатель`;

const hostPushButtons = (): Btn[][] => [
  [{ text: '➕ Собрать встречу и проверить', path: meetupCreatePath() }],
  [{ text: '🗓 Открыть ленту сходок', path: '?tab=events' }],
  [{ text: '💬 Написать Мише впечатление', data: 'sghp:fb' }]
];

async function collectOrganizerRecipients() {
  const now = Date.now();
  const [events, sentIds] = await Promise.all([
    Event.find(
      {
        isActive: { $ne: false },
        $or: [
          { externalSource: { $exists: false } },
          { externalSource: { $ne: 'threads' } },
          { externalClaimedBy: { $exists: true, $ne: null } }
        ]
      },
      {
        dateTime: 1,
        isPaid: 1,
        price: 1,
        'creator.telegramId': 1,
        'participants.telegramId': 1,
        'participants.noShowAt': 1
      }
    ).lean(),
    SmartHostPushLog.distinct('telegramId', { campaign: HOST_PUSH_CAMPAIGN, delivered: true })
  ]);

  const allHostSet = new Set<number>();
  const heldHostSet = new Set<number>();
  const paidHostSet = new Set<number>();
  const heldCountMap = new Map<number, number>();

  for (const e of events) {
    const hostId = Number(e.creator?.telegramId);
    if (!hostId || hostId <= 0) continue;
    allHostSet.add(hostId);
    if (e.isPaid || (typeof e.price === 'number' && e.price > 0)) paidHostSet.add(hostId);
    if (new Date(e.dateTime).getTime() < now) {
      const came = new Set((e.participants || []).filter((p) => !p.noShowAt).map((p) => p.telegramId));
      if (came.size >= 2) {
        heldHostSet.add(hostId);
        heldCountMap.set(hostId, (heldCountMap.get(hostId) || 0) + 1);
      }
    }
  }

  const admins = new Set(adminIds());
  const alreadySet = new Set((sentIds as number[]).map(Number));

  const users = await User.find(
    {
      telegramId: { $in: [...allHostSet] },
      isBanned: { $ne: true },
      canMessage: { $ne: false }
    },
    { telegramId: 1, firstName: 1, username: 1 }
  ).lean();

  const reachableAll = users.filter((u) => !admins.has(u.telegramId) && !alreadySet.has(u.telegramId));
  const reachableHeld = reachableAll.filter((u) => heldHostSet.has(u.telegramId));
  const reachablePaid = reachableAll.filter((u) => paidHostSet.has(u.telegramId));

  return {
    reachableAll,
    reachableHeld,
    reachablePaidCount: reachablePaid.length,
    alreadySentCount: alreadySet.size,
    totalHostsInDb: allHostSet.size,
    heldCountMap
  };
}

const tgCall = async (method: string, body: any): Promise<any> => {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  const res = await telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => null);
  return res ? res.json().catch(() => null) : null;
};

const isBundleDaytime = (now = Date.now()) => {
  const h = new Date(now + MINSK).getUTCHours();
  return h >= 11 && h < 21;
};

const formatMinskShort = (d: Date) =>
  new Date(d).toLocaleString('ru-RU', {
    timeZone: 'Europe/Minsk',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });

// ---------- Проверка бюджета, графика и интереса ----------

function fitsBudget(u: any, isPaid?: boolean, price?: number, donation?: boolean): boolean {
  if (!isPaid || donation || typeof price !== 'number' || price <= 0) return true;
  const b = u?.questionnaire?.budget?.[0];
  if (!b) return true;
  if (b === 'Предпочитаю бесплатные встречи') return false;
  if (b === 'До 15 BYN' && price > 15) return false;
  if (b === 'Больше 15, но не больше 35 BYN' && price > 35) return false;
  return true;
}

function scheduleBonus(u: any, dateTime?: Date | null): number {
  if (!dateTime) return 0;
  const avail: string[] | undefined = u?.questionnaire?.availability;
  if (!avail?.length || avail.includes('У меня плавающий график')) return 1;
  const local = new Date(new Date(dateTime).getTime() + MINSK);
  const hour = local.getUTCHours();
  const weekend = [0, 6].includes(local.getUTCDay());
  const slot =
    hour >= 22 || hour < 6
      ? 'Поздним вечером и ночью'
      : weekend
        ? hour < 17
          ? 'В выходные днём'
          : 'В выходные вечером'
        : hour < 12
          ? 'В будни утром'
          : hour < 17
            ? 'В будни днём'
            : 'В будни вечером';
  return avail.includes(slot) ? 3 : -2;
}

function fitsBotInvite(
  user: { questionnaire?: { budget?: string[]; availability?: string[] } },
  event: Pick<IEvent, 'isPaid' | 'price' | 'donation' | 'dateTime'>,
  respectSchedule = true
): boolean {
  const paid = event.isPaid && !event.donation;
  return (!paid || Boolean(user.questionnaire?.budget?.[0] && typeof event.price === 'number' && event.price > 0))
    && fitsBudget(user, event.isPaid, event.price, event.donation)
    && (!respectSchedule || scheduleBonus(user, event.dateTime) >= 0);
}

function matchUserInterest(
  category: string,
  u: any,
  opts: {
    isFollower?: boolean;
    lovedHost?: boolean;
    hasWish?: boolean;
    likedCatCount?: number;
    likedHostCount?: number;
    hiddenCatCount?: number;
  } = {}
): { matched: boolean; score: number; reason: string } {
  const cfg = CATEGORY_ACTIVITIES[category] || CATEGORY_ACTIVITIES.other;
  const likeCatBonus = Math.min(opts.likedCatCount || 0, 3) * 25;
  const hideCatPenalty = !opts.isFollower ? Math.min(opts.hiddenCatCount || 0, 4) * 25 : 0;
  const netPrefDelta = likeCatBonus - hideCatPenalty;

  if (opts.isFollower) {
    return { matched: true, score: 500 + likeCatBonus, reason: '🔔 Новая встреча у твоего автора' };
  }
  if (opts.lovedHost) {
    return { matched: true, score: 450 + netPrefDelta, reason: '😍 Ты уже был(а) у этого ведущего' };
  }
  if ((opts.likedHostCount || 0) > 0) {
    return {
      matched: true,
      score: 430 + Math.min(opts.likedHostCount || 0, 2) * 20 + netPrefDelta,
      reason: '❤️ Тебе нравились встречи этого автора'
    };
  }
  if (opts.hasWish) {
    return { matched: true, score: 420 + netPrefDelta, reason: `🙋 Совпало с твоим «Хочу»` };
  }
  const q = u?.questionnaire;
  if (q?.activities?.length) {
    if (q.favouriteActivity && cfg.options.includes(q.favouriteActivity)) {
      return { matched: true, score: 340 + netPrefDelta, reason: `${cfg.emoji} Твоё любимое: ${cfg.label}` };
    }
    if (q.activities.some((a: string) => cfg.options.includes(a))) {
      return { matched: true, score: 260 + netPrefDelta, reason: `${cfg.emoji} Тебе близки ${cfg.label}` };
    }
    if ((opts.likedCatCount || 0) > 0) {
      return {
        matched: true,
        score: 235 + likeCatBonus - hideCatPenalty,
        reason: `❤️ По твоим лайкам: ${cfg.label}`
      };
    }
    return { matched: false, score: 0, reason: '' };
  }
  const goals: string[] = u?.goals?.length ? u.goals : u?.goal ? [u.goal] : [];
  if (cfg.legacy && goals.includes(cfg.legacy)) {
    return { matched: true, score: 220 + netPrefDelta, reason: `${cfg.emoji} По твоим интересам: ${cfg.label}` };
  }
  if ((opts.likedCatCount || 0) > 0) {
    return {
      matched: true,
      score: 230 + likeCatBonus - hideCatPenalty,
      reason: `❤️ По твоим лайкам: ${cfg.label}`
    };
  }
  // Если в анкете отмечено «Компанию для прогулок и сходок», но детальные виды ещё не выбраны
  if (q?.intentions?.includes('Компанию для прогулок и сходок')) {
    return { matched: true, score: 150 + netPrefDelta, reason: `${cfg.emoji} Ищешь компанию на сходки` };
  }
  return { matched: false, score: 0, reason: '' };
}

export async function countHostSmartTrialsUsed(hostId: number): Promise<number> {
  if (!hostId || hostId <= 0) return 0;
  return Event.countDocuments({ 'creator.telegramId': Number(hostId), 'smartGather.freeTrial': true });
}

// ---------- Подготовка smartGather при создании сходки ----------

export async function prepareEventSmartGather(
  body: any,
  hostId: number,
  isCommercialHostFixed: boolean,
  opts?: { fromWeeklyClone?: boolean }
): Promise<{ smartGather?: IEventSmartGather; suppressNearby: boolean; notifyAdminRequest?: boolean }> {
  const scope: 'city' | 'area' = body?.smartGatherScope === 'area' ? 'area' : 'city';
  if (!SMART_GATHER_ENABLED) {
    return {
      smartGather: { mode: 'basic', scope },
      suppressNearby: isCommercialHostFixed
    };
  }
  const requestedMode = body?.smartGatherMode === 'basic' ? 'basic' : 'smart';

  if (requestedMode === 'basic') {
    return {
      smartGather: { mode: 'basic', scope },
      // Бесплатные и за донат при «обычном размещении» сохраняют стандартные «Сходки рядом»
      suppressNearby: isCommercialHostFixed
    };
  }

  const used = await countHostSmartTrialsUsed(hostId);
  if (used < SMART_FREE_TRIALS || isAdmin(hostId)) {
    return {
      smartGather: {
        mode: 'smart',
        scope,
        freeTrial: !isAdmin(hostId),
        approvedAt: new Date()
      },
      // Умный сбор сам подберёт людей по Минску (включая соседей), поэтому дубль «Сходки рядом» не шлём
      suppressNearby: true
    };
  }

  // При автоповторе бесплатной еженедельной серии после 2 проб просто переходим в обычный бесплатный режим без запроса
  if (opts?.fromWeeklyClone && !isCommercialHostFixed) {
    return {
      smartGather: { mode: 'basic', scope },
      suppressNearby: false
    };
  }

  // Пробные 2 встречи уже использованы, а автор явно выбрал «Запросить Умный сбор»
  return {
    smartGather: {
      mode: 'basic',
      scope,
      requestedAt: new Date()
    },
    suppressNearby: isCommercialHostFixed,
    notifyAdminRequest: true
  };
}

export async function notifySmartGatherAdminRequest(ev: IEvent, requesterId: number) {
  if (!SMART_GATHER_ENABLED) return;
  const user = await User.findOne({ telegramId: requesterId }, { telegramId: 1, firstName: 1, username: 1 }).lean();
  const who = user
    ? userMentionHtml({ telegramId: user.telegramId, firstName: user.firstName, username: user.username })
    : `ID ${requesterId}`;
  const priceText = priceShort(ev) || 'бесплатно';
  const msg =
    `🎯 <b>Запрос на «Умный сбор» (сверх 2 пробных)</b>\n\n` +
    `Ведущий: ${who}\n` +
    `Встреча: <b>${escapeHtml(ev.title)}</b> (${escapeHtml(priceText)})\n` +
    `Когда: ${escapeHtml(formatMinskShort(ev.dateTime))} · ${escapeHtml(ev.locationName)}`;

  for (const adminId of adminIds()) {
    await tgCall('sendMessage', {
      chat_id: adminId,
      text: msg,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Включить Умный сбор', callback_data: `sga:ok:${ev._id}` },
            { text: '❌ Оставить бесплатной', callback_data: `sga:no:${ev._id}` }
          ]
        ]
      }
    });
  }
}

// ---------- Карта спроса (живой расчёт потенциала по Минску) ----------

export async function calculateDemandPreview(params: {
  viewerId: number;
  category: string;
  price?: number;
  isPaid?: boolean;
  donation?: boolean;
  dateTime?: Date | null;
}) {
  const now = Date.now();
  const cut7d = now - 7 * DAY;
  const cut14d = now - 14 * DAY;

  const [users, followers, freeTrialsUsed] = await Promise.all([
    User.find(
      {
        telegramId: { $ne: params.viewerId },
        hasAgreedToRules: true,
        isBanned: { $ne: true },
        lastActiveAt: { $gte: new Date(cut14d) },
        noShowCount: { $lt: 3 }
      },
      {
        telegramId: 1,
        lastActiveAt: 1,
        areaName: 1,
        goal: 1,
        goals: 1,
        'questionnaire.activities': 1,
        'questionnaire.favouriteActivity': 1,
        'questionnaire.intentions': 1,
        'questionnaire.availability': 1,
        'questionnaire.meetingAreas': 1,
        'questionnaire.budget': 1
      }
    ).lean(),
    HostFollow.distinct('followerId', { hostId: params.viewerId }),
    countHostSmartTrialsUsed(params.viewerId)
  ]);

  const followerSet = new Set(followers.map(Number));
  let active7d = 0;
  let active14d = 0;
  const areaCounts = new Map<string, number>();

  for (const u of users) {
    if (!fitsBudget(u, params.isPaid, params.price, params.donation)) continue;
    const m = matchUserInterest(params.category || 'other', u, { isFollower: followerSet.has(u.telegramId) });
    if (!m.matched) continue;
    if (params.dateTime && scheduleBonus(u, params.dateTime) < 0 && !followerSet.has(u.telegramId)) continue;

    const ts = new Date(u.lastActiveAt).getTime();
    if (ts >= cut7d) active7d++;
    else active14d++;

    const areas = new Set<string>();
    for (const a of u.questionnaire?.meetingAreas || []) {
      if (isKnownArea(a)) areas.add(a);
    }
    if (!areas.size && isKnownArea(u.areaName)) areas.add(u.areaName!);
    areas.forEach((a) => areaCounts.set(a, (areaCounts.get(a) || 0) + 1));
  }

  const topAreas = [...areaCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([area, count]) => ({ area, count }));

  return {
    active7d,
    active14d,
    total: active7d + active14d,
    followersCount: followerSet.size,
    topAreas,
    freeTrialsTotal: SMART_FREE_TRIALS,
    freeTrialsUsed,
    freeTrialsLeft: Math.max(0, SMART_FREE_TRIALS - freeTrialsUsed)
  };
}

// ---------- Фаза 1: Подбор кандидатов в персональные корзины SmartMatch ----------

async function exactWishers(ev: Pick<IEvent, 'templateId' | 'dateTime' | 'extras' | 'placeId'>, now: number, recipientIds?: number[]): Promise<number[]> {
  if (!ev.templateId || ev.templateId === 'custom' || ev.dateTime.getTime() <= now) return [];
  const template = await EventTemplate.findOne(
    { key: ev.templateId, active: true, wishPhrase: { $nin: ['', null] } },
    { fields: 1 }
  ).lean();
  if (!template) return [];
  const choice = (template.fields || []).find(field => field.type === 'select' && field.required);
  const sport = choice ? ev.extras?.[choice.key] : null;
  if (choice && (!sport || sport === 'other' || !choice.options?.some(option => option.value === sport))) return [];
  return Wish.distinct('telegramId', {
    kind: ev.templateId,
    sport,
    status: { $in: ['active', 'matched'] },
    windowStart: { $lte: ev.dateTime },
    windowEnd: { $gte: ev.dateTime },
    placeId: { $in: ev.placeId ? [null, ev.placeId] : [null] },
    ...(recipientIds ? { telegramId: { $in: recipientIds } } : {})
  });
}

const matchableWish = { status: { $in: ['active', 'matched'] }, kind: { $nin: ['custom', 'support'] } };
const wishReason = '🙋 Совпало с твоим «Хочу»';
type WishViewer = NonNullable<Parameters<typeof joinBlockReason>[1]> & {
  hiddenEvents?: string[];
  blockedUsers?: number[];
  questionnaire?: { budget?: string[]; availability?: string[] };
};

async function wishMeetups(wish: IWish, viewer: WishViewer, now: number, notify = false) {
  const template = await EventTemplate.findOne({ key: wish.kind, active: true, wishPhrase: { $nin: ['', null] } }, { fields: 1 }).lean();
  if (!template) return [];
  const choice = template.fields?.find(field => field.type === 'select' && field.required);
  const events = await Event.find({
    isActive: true, stopWordsHold: { $ne: true }, tags: { $ne: 'empaths' }, category: { $ne: 'support' },
    templateId: wish.kind,
    'creator.telegramId': { $gt: 0, $nin: [wish.telegramId, ...(viewer.blockedUsers || [])] },
    'participants.telegramId': { $ne: wish.telegramId },
    _id: { $nin: (viewer.hiddenEvents || []).filter(id => Types.ObjectId.isValid(id)) },
    dateTime: { $gte: new Date(Math.max(+wish.windowStart, now + (notify ? 3 * HOUR : MIN))), $lte: wish.windowEnd },
    ...(wish.placeId ? { placeId: wish.placeId } : {}),
    ...(notify ? { createdAt: { $gt: wish.notifyNewSince } } : {})
  }).sort({ dateTime: 1 }).limit(50);
  if (!events.length) return [];
  const blockedHosts = new Set(await User.distinct('telegramId', {
    telegramId: { $in: events.map(event => event.creator.telegramId).filter(id => id > 0) },
    $or: [{ isBanned: true }, { blockedUsers: wish.telegramId }]
  }));
  const filtered = events.filter(event => !blockedHosts.has(event.creator.telegramId)
    && (!choice || Boolean(wish.sport && event.extras?.[choice.key] === wish.sport))
    && freeSeats(event) > 0 && !joinBlockReason(event, viewer, wish.telegramId)
    && (notify ? fitsBotInvite(viewer, event, false) : fitsBudget(viewer, event.isPaid, event.price, event.donation)));
  return dedupeRecommendedEvents(filtered, (ev) => ev);
}

let watchCursor: Types.ObjectId | undefined;
async function deliverWishWatches(now: number) {
  if (!isBundleDaytime(now)) return;
  const wishes = await Wish.find({
    ...matchableWish, notifyNewSince: { $exists: true }, notifyNewAttemptAt: { $exists: false },
    windowEnd: { $gt: new Date(now + 3 * HOUR) }, ...(watchCursor ? { _id: { $gt: watchCursor } } : {})
  }).sort({ _id: 1 }).limit(50);
  watchCursor = wishes.length === 50 ? wishes[49]._id as Types.ObjectId : undefined;
  if (!wishes.length) return;

  const ids = wishes.map(wish => wish.telegramId);
  const [users, prefs] = await Promise.all([
    User.find({ telegramId: { $in: ids }, hasAgreedToRules: true, isBanned: { $ne: true }, canMessage: { $ne: false } },
      { telegramId: 1, gender: 1, age: 1, isEmpath: 1, hiddenEvents: 1, blockedUsers: 1, 'questionnaire.budget': 1, 'questionnaire.availability': 1 }).lean(),
    SmartUserPref.find({ telegramId: { $in: ids } }).lean()
  ]);
  const userById = new Map(users.map(user => [user.telegramId, user]));
  const prefById = new Map(prefs.map(pref => [pref.telegramId, pref]));
  for (const wish of wishes) {
    const user = userById.get(wish.telegramId);
    const pref = prefById.get(wish.telegramId);
    const lastContact = lastBundleContact(pref);
    if (!user || (pref?.snoozedUntil && +pref.snoozedUntil > now) || now - lastContact < URGENT_WISH_COOLDOWN) continue;
    const urgent = now - lastContact < BUNDLE_COOLDOWN;
    const candidates = (await wishMeetups(wish, user, now, true)).filter(event => !urgent
      || (+event.dateTime <= now + URGENT_WISH_WINDOW && +event.dateTime - 3 * HOUR <= lastContact + BUNDLE_COOLDOWN));
    if (!candidates.length) continue;
    const eventIds = candidates.map(event => event._id);
    const [already, followed, recruited] = await Promise.all([
      SmartMatch.distinct('eventId', { toId: wish.telegramId, eventId: { $in: eventIds },
        $or: [{ batchAt: { $exists: true } }, { status: { $in: ['dismissed', 'opened'] } }] }),
      HostFollowPing.distinct('eventId', { toId: wish.telegramId, eventId: { $in: eventIds } }),
      RecruitPing.distinct('eventId', { toId: wish.telegramId, eventId: { $in: eventIds }, status: { $ne: 'undelivered' } })
    ]);
    const skip = new Set([...already, ...followed, ...recruited, ...(wish.openedMeetupIds || [])].map(String));
    const event = candidates.find(item => !skip.has(String(item._id)));
    if (!event) continue;
    const at = new Date();
    if (!await reserveBundle(wish.telegramId, urgent ? URGENT_WISH_COOLDOWN : BUNDLE_COOLDOWN, at)) continue;
    const claim = await Wish.updateOne({
      _id: wish._id, ...matchableWish, notifyNewSince: wish.notifyNewSince, notifyNewAttemptAt: { $exists: false },
      windowEnd: { $gt: at }, openedMeetupIds: { $ne: String(event._id) }
    }, { $set: { notifyNewAttemptAt: at } });
    if (!claim.modifiedCount) continue;

    const match = await SmartMatch.findOneAndUpdate(
      { eventId: event._id, toId: wish.telegramId },
      { $setOnInsert: { hostId: event.creator.telegramId, tier: 1, score: 600, category: event.category, status: 'queued', reason: wishReason } },
      { upsert: true, new: true }
    );
    if (!match) continue;
    const marked = await SmartMatch.updateOne(
      { _id: match._id, batchAt: { $exists: false }, status: { $nin: ['dismissed', 'opened'] } },
      { $set: { batchAt: at, wishWatchId: wish._id, reason: wishReason } }
    );
    if (!marked.modifiedCount) continue;
    const path = `${eventAppPath(event)}&sg=1&sgBatch=${match._id}`;
    const bot = process.env.BOT_USERNAME || 'yesminsk_app_bot';
    const sent = await sendWithButtons(wish.telegramId, `🙋 <b>Появилась сходка по твоему «Хочу»</b>\n\n${eventSummaryHtml(event)}`, [[
      { text: 'Посмотреть сходку', ...(process.env.MINI_APP_URL ? { path } : { url: `https://t.me/${bot}/start?startapp=sg_${match._id}` }) }
    ]]);
    const resultAt = new Date();
    await SmartMatch.updateOne({ _id: match._id, batchAt: at }, { $set: sent
      ? { status: 'bundled', botDeliveredAt: resultAt, urgentWishDelivery: urgent }
      : { status: 'dismissed', botDeliveryFailedAt: resultAt } });
    if (sent) {
      await Wish.updateOne({ _id: wish._id, notifyNewAttemptAt: at }, { $set: { notifyNewSentAt: resultAt } });
      await SmartUserPref.updateOne({ telegramId: wish.telegramId }, { $set: { lastBundleAt: resultAt } });
    }
  }
}

async function buildMatchesForEvent(ev: IEvent, now: number) {
  const claimed = await Event.updateOne(
    { _id: ev._id, 'smartGather.mode': 'smart', 'smartGather.matchedAt': { $exists: false } },
    { $set: { 'smartGather.matchedAt': new Date() } }
  );
  if (!claimed.modifiedCount) return;
  if (freeSeats(ev) <= 0) return;

  const hostId = Number(ev.creator?.telegramId);
  if (!hostId || hostId <= 0) return;

  const host = await User.findOne(
    { telegramId: hostId },
    { firstName: 1, gender: 1, age: 1, blockedUsers: 1, avatarUrl: 1, photosHidden: 1, photoOnly: 1, isBanned: 1 }
  ).lean();
  if (!host || host.isBanned) return;

  const [followers, pastEvents, wishes, mutes] = await Promise.all([
    HostFollow.distinct('followerId', { hostId }),
    Event.find(
      { 'creator.telegramId': hostId, dateTime: { $lt: new Date(now) } },
      { 'feedback.telegramId': 1, 'feedback.score': 1, likedBy: 1 }
    ).lean(),
    exactWishers(ev, now).catch(() => []),
    SmartUserPref.find(
      { [`categoryStrikes.${ev.category}.mutedUntil`]: { $gt: new Date(now) } },
      { telegramId: 1 }
    ).lean()
  ]);

  const followerSet = new Set(followers.map(Number));
  const lovedHostSet = new Set<number>();
  for (const pe of pastEvents) {
    for (const f of pe.feedback || []) {
      if (f.score === 3 && Number(f.telegramId) !== hostId) lovedHostSet.add(Number(f.telegramId));
    }
    for (const lid of pe.likedBy || []) {
      if (Number(lid) !== hostId) lovedHostSet.add(Number(lid));
    }
  }
  const wishSet = new Set(wishes);
  const mutedSet = new Set(mutes.map((m: any) => Number(m.telegramId)));

  const skip = [
    ...new Set<number>([
      hostId,
      ...(ev.participants || []).map((p) => Number(p.telegramId)),
      ...((ev.cancellations || []).map((c) => Number(c.telegramId))),
      ...((host.blockedUsers || []).map(Number)),
      ...mutedSet
    ])
  ];

  const cut7d = now - 7 * DAY;
  const cut14d = now - 14 * DAY;

  const users = await User.find(
    {
      telegramId: { $nin: skip },
      hasAgreedToRules: true,
      isBanned: { $ne: true },
      nearbyNotify: { $ne: false },
      lastActiveAt: { $gte: new Date(cut14d) },
      noShowCount: { $lt: 3 },
      blockedUsers: { $ne: hostId },
      hiddenEvents: { $ne: String(ev._id) },
      ...audienceUsersQuery(ev),
      $and: theirPreferencesAllow(host)
    },
    {
      telegramId: 1,
      lastActiveAt: 1,
      gender: 1,
      age: 1,
      isEmpath: 1,
      areaName: 1,
      cityId: 1,
      cityName: 1,
      cityCenter: 1,
      isTourist: 1,
      locationExact: 1,
      locationManual: 1,
      noShowCount: 1,
      goal: 1,
      goals: 1,
      'questionnaire.activities': 1,
      'questionnaire.favouriteActivity': 1,
      'questionnaire.intentions': 1,
      'questionnaire.availability': 1,
      'questionnaire.meetingAreas': 1,
      'questionnaire.budget': 1
    }
  ).lean();

  const userPrefs = users.length
    ? await SmartUserPref.find(
        { telegramId: { $in: users.map((u) => u.telegramId) } },
        { telegramId: 1, likedCategories: 1, likedHosts: 1, hiddenCategories: 1 }
      ).lean()
    : [];
  const userPrefMap = new Map(userPrefs.map((p) => [Number(p.telegramId), p]));

  const [evLng, evLat] = ev.location.coordinates;
  const evArea = nearestArea(ev.location.coordinates);
  const areaScopeOnly = ev.smartGather?.scope === 'area';

  const tier1: Array<{ toId: number; tier: 1 | 2; score: number; reason: string }> = [];
  const tier2: Array<{ toId: number; tier: 1 | 2; score: number; reason: string }> = [];

  for (const u of users) {
    if (joinBlockReason(ev, u as any, u.telegramId)) continue;
    if (!fitsBudget(u, ev.isPaid, ev.price, ev.donation)) continue;

    const pt = invitePoint(u);
    const meters = pt ? calculateDistanceMeters(pt[1], pt[0], evLat, evLng) : null;
    if (!isEventInUserReach(u, ev.location?.coordinates, ev.category)) continue;
    if (areaScopeOnly) {
      const sameArea = Boolean(evArea && u.areaName === evArea);
      if (!sameArea && (meters === null || meters > AREA_RADIUS_M)) continue;
    }

    const pref = userPrefMap.get(u.telegramId);
    const interest = matchUserInterest(ev.category, u, {
      isFollower: followerSet.has(u.telegramId),
      lovedHost: lovedHostSet.has(u.telegramId),
      hasWish: wishSet.has(u.telegramId),
      likedCatCount: Number(pref?.likedCategories?.[ev.category] || 0),
      likedHostCount: Number(pref?.likedHosts?.[String(hostId)] || 0),
      hiddenCatCount: Number(pref?.hiddenCategories?.[ev.category] || 0)
    });
    if (!interest.matched) continue;

    const sched = scheduleBonus(u, ev.dateTime);
    const areaBonus =
      (evArea && u.questionnaire?.meetingAreas?.includes(evArea) ? 20 : 0) +
      (meters !== null && meters <= 3000 ? 15 : 0);
    const penalty = (u.noShowCount || 0) * 30;
    const totalScore = interest.score + sched * 12 + areaBonus - penalty;
    if (totalScore < 120) continue;

    const isCore = new Date(u.lastActiveAt).getTime() >= cut7d;
    const item = { toId: u.telegramId, tier: (isCore ? 1 : 2) as 1 | 2, score: totalScore, reason: interest.reason };
    if (isCore) tier1.push(item);
    else tier2.push(item);
  }

  tier1.sort((a, b) => b.score - a.score);
  tier2.sort((a, b) => b.score - a.score);

  const chosen =
    tier1.length >= TARGET_CORE
      ? tier1.slice(0, MAX_MATCHES_PER_EVENT)
      : [...tier1, ...tier2.slice(0, MAX_MATCHES_PER_EVENT - tier1.length)];

  if (chosen.length) {
    await SmartMatch.bulkWrite(
      chosen.map((c) => ({
        updateOne: {
          filter: { eventId: ev._id, toId: c.toId },
          update: {
            $setOnInsert: {
              eventId: ev._id,
              hostId,
              toId: c.toId,
              tier: c.tier,
              score: c.score,
              reason: c.reason,
              category: ev.category,
              status: 'queued'
            }
          },
          upsert: true
        }
      })),
      { ordered: false }
    ).catch(() => {});
  }

  await Event.updateOne({ _id: ev._id }, { $set: { 'smartGather.matchedCount': chosen.length } });

  if (chosen.length > 0) {
    const trialNote = ev.smartGather?.freeTrial ? ' <i>(пробный Умный сбор - бесплатно)</i>' : '';
    const hostCity = inCityPhrase((host as any)?.cityId, (host as any)?.cityName);
    sendTelegramMessage(
      hostId,
      `🎯 <b>Умный сбор запущен для «${escapeHtml(ev.title)}»!</b>${trialNote}\n\n` +
        `Подобрали <b>${chosen.length}</b> активных ребят ${escapeHtml(hostCity)} под твою тему и бюджет.\n` +
        `Доставим приглашение бережно: в персональных подборках бота и в разделе «Для тебя» внутри приложения 🤗`,
      'Открыть мою встречу',
      eventAppPath(ev)
    );
  }
}

// ---------- Фаза 2: Бережная отправка персональных подборок (1 или 2..5 сходок) ----------

function lastBundleContact(pref?: ISmartUserPref): number {
  return Math.max(pref?.lastBundleAt?.getTime() || 0, pref?.lastBundleAttemptAt?.getTime() || 0);
}

function urgentWishDue(eventDate: Date, pref: ISmartUserPref | undefined, now: number): boolean {
  const starts = eventDate.getTime();
  return starts > now + MIN_BUNDLE_LEAD && starts <= now + URGENT_WISH_WINDOW
    && starts - MIN_BUNDLE_LEAD <= lastBundleContact(pref) + BUNDLE_COOLDOWN;
}

async function urgentWishMatches(userIds: number[], prefMap: Map<number, ISmartUserPref>, now: number) {
  const eligible = new Map<number, Set<string>>();
  if (!userIds.length) return eligible;
  const events = await Event.find({
    isActive: true,
    stopWordsHold: { $ne: true },
    'smartGather.mode': 'smart',
    dateTime: { $gt: new Date(now + MIN_BUNDLE_LEAD), $lte: new Date(now + URGENT_WISH_WINDOW) }
  }).lean();
  if (!events.length) return eligible;
  const matches = await SmartMatch.find({
    ...unsentBundleMatch, toId: { $in: userIds }, eventId: { $in: events.map(ev => ev._id) }
  }, { toId: 1, eventId: 1 }).lean();
  const recipientsByEvent = new Map<string, number[]>();
  for (const match of matches) {
    const eventId = String(match.eventId);
    const ids = recipientsByEvent.get(eventId) || [];
    ids.push(match.toId);
    recipientsByEvent.set(eventId, ids);
  }
  for (const event of events) {
    const eventId = String(event._id);
    const ids = recipientsByEvent.get(eventId)?.filter(id => urgentWishDue(event.dateTime, prefMap.get(id), now));
    if (!ids?.length) continue;
    for (const userId of await exactWishers(event, now, ids)) {
      const eventIds = eligible.get(userId) || new Set<string>();
      eventIds.add(eventId);
      eligible.set(userId, eventIds);
    }
  }
  return eligible;
}

async function reserveBundle(userId: number, cooldown: number, now: Date): Promise<boolean> {
  const cutoff = new Date(now.getTime() - cooldown);
  try {
    const result = await SmartUserPref.updateOne({
      telegramId: userId,
      $and: [
        { $or: [{ snoozedUntil: { $exists: false } }, { snoozedUntil: null }, { snoozedUntil: { $lte: now } }] },
        { $or: [{ lastBundleAt: { $exists: false } }, { lastBundleAt: null }, { lastBundleAt: { $lte: cutoff } }] },
        { $or: [{ lastBundleAttemptAt: { $exists: false } }, { lastBundleAttemptAt: null }, { lastBundleAttemptAt: { $lte: cutoff } }] }
      ]
    }, { $set: { lastBundleAttemptAt: now } }, { upsert: true });
    return Boolean(result.modifiedCount || result.upsertedCount);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

async function deliverSmartBundles(now: number) {
  if (!isBundleDaytime(now)) return;

  const candidateUserIds = (
    await SmartMatch.distinct('toId', unsentBundleMatch)
  ).map(Number);
  if (!candidateUserIds.length) return;

  const prefs = await SmartUserPref.find({ telegramId: { $in: candidateUserIds } }).lean();
  const prefMap = new Map(prefs.map((p) => [Number(p.telegramId), p]));

  const regularIds: number[] = [];
  const earlyIds: number[] = [];
  for (const id of candidateUserIds) {
    const pref = prefMap.get(id);
    if (pref?.snoozedUntil && pref.snoozedUntil.getTime() > now) continue;
    const sinceContact = now - lastBundleContact(pref);
    if (sinceContact >= BUNDLE_COOLDOWN) regularIds.push(id);
    else if (sinceContact >= URGENT_WISH_COOLDOWN) earlyIds.push(id);
  }
  const urgentByUser = await urgentWishMatches(earlyIds, prefMap, now);
  const findRecipients = (ids: number[], limit: number) => limit && ids.length
    ? User.find({
        telegramId: { $in: ids }, hasAgreedToRules: true, isBanned: { $ne: true },
        canMessage: { $ne: false }, nearbyNotify: { $ne: false }
      }, { telegramId: 1, hiddenEvents: 1, 'questionnaire.budget': 1, 'questionnaire.availability': 1 }).limit(limit).lean()
    : Promise.resolve([]);
  const urgentUsers = await findRecipients([...urgentByUser.keys()], BUNDLE_RECIPIENT_LIMIT);
  const users = [...urgentUsers, ...await findRecipients(regularIds, BUNDLE_RECIPIENT_LIMIT - urgentUsers.length)];

  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
  const botName = process.env.BOT_USERNAME || 'yesminsk_app_bot';

  for (const u of users) {
    const urgentIds = urgentByUser.get(u.telegramId);
    const matches = await SmartMatch.find({
      ...unsentBundleMatch, toId: u.telegramId,
      ...(urgentIds ? { eventId: { $in: [...urgentIds].map(id => new Types.ObjectId(id)) } } : {})
    })
      .sort({ score: -1 })
      .limit(10)
      .lean();
    if (!matches.length) continue;

    const evIds = matches.map((m) => m.eventId);
    const [events, followPinged] = await Promise.all([
      Event.find({ _id: { $in: evIds }, isActive: true, stopWordsHold: { $ne: true }, dateTime: { $gt: new Date(now + MIN_BUNDLE_LEAD) } }),
      HostFollowPing.distinct('eventId', { toId: u.telegramId, eventId: { $in: evIds } })
    ]);

    const evMap = new Map(events.map((e) => [String(e._id), e]));
    const followPingSet = new Set(followPinged.map(String));
    const hiddenSet = new Set(u.hiddenEvents || []);

    let valid: Array<{ match: ISmartMatch; ev: IEvent }> = [];
    const staleIds: Types.ObjectId[] = [];
    const filteredIds: Types.ObjectId[] = [];

    for (const m of matches) {
      const idStr = String(m.eventId);
      const ev = evMap.get(idStr);
      if (
        !ev ||
        hiddenSet.has(idStr) ||
        followPingSet.has(idStr) ||
        (ev.participants || []).some((p: any) => Number(p.telegramId) === u.telegramId) ||
        freeSeats(ev) <= 0
      ) {
        staleIds.push(m._id);
        continue;
      }
      if (urgentIds && !urgentWishDue(ev.dateTime, prefMap.get(u.telegramId), Date.now())) continue;
      if (!fitsBotInvite(u, ev)) {
        filteredIds.push(m._id);
        continue;
      }
      if (urgentIds || valid.length < 5) valid.push({ match: m, ev });
    }

    if (staleIds.length) {
      await SmartMatch.updateMany({ ...unsentBundleMatch, _id: { $in: staleIds } }, { $set: { status: 'dismissed' } });
    }
    if (filteredIds.length) {
      await SmartMatch.updateMany({ ...unsentBundleMatch, _id: { $in: filteredIds } }, { $set: { botFilteredAt: new Date() } });
    }
    if (urgentIds) {
      valid.sort((a, b) => a.ev.dateTime.getTime() - b.ev.dateTime.getTime() || b.match.score - a.match.score);
      valid.splice(1);
    }
    if (!valid.length) continue;
    const batchAt = new Date();
    if (!await reserveBundle(u.telegramId, urgentIds ? URGENT_WISH_COOLDOWN : BUNDLE_COOLDOWN, batchAt)) continue;
    // Сохраняем попытку до запроса: при перезапуске не шлём повторно то, что Telegram мог принять.
    const matchIds = valid.map(v => v.match._id);
    const claimed = await SmartMatch.updateMany({ ...unsentBundleMatch, _id: { $in: matchIds } }, { $set: { batchAt } });
    if (claimed.modifiedCount !== valid.length) {
      const ids = new Set((await SmartMatch.distinct('_id', { _id: { $in: matchIds }, batchAt })).map(String));
      valid = valid.filter(v => ids.has(String(v.match._id)));
    }
    if (!valid.length) continue;

    const inviteId = String(valid[0].match._id);
    const fallbackQuery = valid.length === 1 ? `${eventAppPath(valid[0].ev)}&sg=1` : '?forYou=1';
    const openInviteBtn = appUrl
      ? { web_app: { url: `${appUrl}/${fallbackQuery}&sgBatch=${inviteId}` } }
      : { url: `https://t.me/${botName}/start?startapp=sg_${inviteId}` };
    let sentOk = false;
    if (valid.length === 1) {
      const { match, ev } = valid[0];
      const res = await tgCall('sendMessage', {
        chat_id: u.telegramId,
        text:
          `🎯 <b>Подобрали встречу под твои интересы</b>\n` +
          `<i>${escapeHtml(urgentIds ? '🙋 Совпало с твоим «Хочу»' : match.reason)}</i>\n\n` +
          `${eventSummaryHtml(ev)}`,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: {
          inline_keyboard: [
            [{ text: '👀 Посмотреть встречу', ...openInviteBtn }],
            [{ text: '🙅 Меньше такого', callback_data: `sgm:less:${match.category}` }]
          ]
        }
      });
      if (res?.ok) sentOk = true;
      else if (res && (res.error_code === 403 || /blocked|deactivated|chat not found/i.test(res.description || ''))) {
        await markCannotMessage(u.telegramId);
      }
    } else {
      const userInCity = inCityPhrase((u as any)?.cityId, (u as any)?.cityName);
      const lines = [
        `🎯 <b>Подобрали под твои интересы (${valid.length})</b>`,
        `<i>Только живые встречи ${escapeHtml(userInCity)} под твою анкету и бюджет:</i>`,
        ''
      ];
      for (const { match, ev } of valid) {
        const cfg = CATEGORY_ACTIVITIES[ev.category] || CATEGORY_ACTIVITIES.other;
        lines.push(
          `${cfg.emoji} <b>${escapeHtml(ev.title)}</b>\n` +
            `   ${escapeHtml(formatMinskShort(ev.dateTime))} · ${escapeHtml(ev.locationName)} · ${escapeHtml(priceShort(ev))}\n` +
            `   <i>${escapeHtml(match.reason)}</i>`,
          ''
        );
      }
      const res = await tgCall('sendMessage', {
        chat_id: u.telegramId,
        text: lines.join('\n').trim(),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: {
          inline_keyboard: [
            [{ text: `👀 Выбрать встречу (${valid.length})`, ...openInviteBtn }],
            [{ text: '🙅 Реже присылать подборки', callback_data: 'sgm:snooze' }]
          ]
        }
      });
      if (res?.ok) sentOk = true;
      else if (res && (res.error_code === 403 || /blocked|deactivated|chat not found/i.test(res.description || ''))) {
        await markCannotMessage(u.telegramId);
      }
    }

    const usedMatchIds = valid.map((v) => v.match._id);
    const resultAt = new Date();
    const delivery = sentOk
      ? { botDeliveredAt: resultAt, urgentWishDelivery: Boolean(urgentIds) }
      : { botDeliveryFailedAt: resultAt };
    await SmartMatch.updateMany(
      { _id: { $in: usedMatchIds } },
      { $set: delivery }
    );
    await SmartMatch.updateMany(
      { _id: { $in: usedMatchIds }, status: 'queued' },
      { $set: { status: sentOk ? 'bundled' : 'dismissed' } }
    );

    if (sentOk) {
      await SmartUserPref.updateOne(
        { telegramId: u.telegramId },
        { $set: { lastBundleAt: new Date() } },
        { upsert: true }
      );
      await Event.updateMany(
        { _id: { $in: valid.map((v) => v.ev._id) } },
        { $inc: { 'smartGather.deliveredCount': 1 } }
      );
    }
    await new Promise((r) => setTimeout(r, 65));
  }
}

let smartLoopBusy = false;

export async function runSmartGatherLoop() {
  if (smartLoopBusy) return;
  smartLoopBusy = true;
  try {
    const now = Date.now();
    if (!SMART_GATHER_ENABLED) {
      await deliverWishWatches(now).catch(err => console.warn('⚠️ Уведомления по «Хочу»:', err?.message));
      return;
    }
    const readyEvents = await Event.find({
      isActive: true,
      'smartGather.mode': 'smart',
      'smartGather.approvedAt': { $exists: true },
      'smartGather.matchedAt': { $exists: false },
      createdAt: { $gte: new Date(now - MATCH_MAX_AGE), $lte: new Date(now - MATCH_DELAY) },
      dateTime: { $gt: new Date(now + HOUR) }
    }).limit(15);

    for (const ev of readyEvents) {
      await buildMatchesForEvent(ev, now);
    }

    await deliverWishWatches(now).catch(err => console.warn('⚠️ Уведомления по «Хочу»:', err?.message));
    await deliverSmartBundles(now);
  } catch (err: any) {
    console.warn('⚠️ Ошибка цикла Умного сбора:', err?.message || err);
  } finally {
    smartLoopBusy = false;
  }
}

export function startSmartGatherLoop() {
  setTimeout(() => runSmartGatherLoop(), 85 * 1000);
  setInterval(() => runSmartGatherLoop(), 5 * MIN);
}

export async function forceStartSmartGatherForEvent(
  ev: IEvent
): Promise<{ ok: true; matchedCount: number; event: IEvent } | { ok: false; error: string }> {
  if (!ev.isActive) return { ok: false, error: 'Сходка скрыта или неактивна' };
  if (new Date(ev.dateTime).getTime() <= Date.now()) return { ok: false, error: 'Сходка уже прошла' };
  const hostId = Number(ev.creator?.telegramId);
  if (!hostId || hostId <= 0) {
    return { ok: false, error: 'У сходки ещё нет подтверждённого организатора' };
  }
  if (freeSeats(ev) <= 0) return { ok: false, error: 'Свободных мест уже нет' };

  ev.smartGather = {
    mode: 'smart',
    scope: ev.smartGather?.scope || 'city',
    freeTrial: false,
    approvedAt: ev.smartGather?.approvedAt || new Date(),
    matchedCount: ev.smartGather?.matchedCount || 0,
    deliveredCount: ev.smartGather?.deliveredCount || 0
  };
  ev.nearbyInvitedAt = new Date();
  await ev.save();
  // Сбрасываем matchedAt в базе, чтобы buildMatchesForEvent сработал даже при повторном доборе (SmartMatch не дублируется)
  await Event.updateOne({ _id: ev._id }, { $unset: { 'smartGather.matchedAt': 1 } });
  await buildMatchesForEvent(ev, Date.now());
  const updated = (await Event.findById(ev._id)) || ev;
  return { ok: true, matchedCount: updated.smartGather?.matchedCount || 0, event: updated };
}

// ---------- Кнопки в боте: sgm:less:<cat>, sgm:snooze, sga:ok|no|force:<eventId>, sghp:* ----------

export async function handleSmartGatherCallback(query: any): Promise<boolean> {
  const data = String(query?.data || '');
  if (!data.startsWith('sgm:') && !data.startsWith('sga:') && !data.startsWith('sghp:')) return false;

  const fromId = Number(query.from?.id);
  const chatId = Number(query.message?.chat?.id);
  const messageId = query.message?.message_id;
  const answer = (text = '', showAlert = false) =>
    tgCall('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text, show_alert: showAlert } : {}) });

  if (!SMART_GATHER_ENABLED) {
    await answer('Умный подбор сейчас выключен');
    return true;
  }

  if (data === 'sgm:snooze') {
    await SmartUserPref.updateOne(
      { telegramId: fromId },
      { $set: { snoozedUntil: new Date(Date.now() + SNOOZE_DAYS * DAY) } },
      { upsert: true }
    );
    await answer('Понял, сделаем паузу на несколько дней 👌');
    return true;
  }

  if (data.startsWith('sgm:less:')) {
    const category = data.slice('sgm:less:'.length).trim() || 'other';
    const pref = await SmartUserPref.findOne({ telegramId: fromId }).lean();
    const strikes = ((pref as any)?.categoryStrikes || {}) as Record<string, { count: number; mutedUntil?: Date }>;
    const prev = strikes[category]?.count || 0;
    const nextCount = prev + 1;
    const mutedUntil = nextCount >= 3 ? new Date(Date.now() + STRIKE_MUTE_DAYS * DAY) : undefined;
    await SmartUserPref.updateOne(
      { telegramId: fromId },
      {
        $set: {
          [`categoryStrikes.${category}`]: {
            count: nextCount,
            ...(mutedUntil ? { mutedUntil } : {})
          }
        }
      },
      { upsert: true }
    );
    await answer(mutedUntil ? 'Скрыли эту рубрику из подборок на месяц 👌' : 'Учли! Будем реже предлагать такие встречи 👌');
    return true;
  }

  if (data.startsWith('sga:')) {
    if (!isAdmin(fromId)) {
      await answer('Только для администратора', true);
      return true;
    }
    const [, action, eventId] = data.split(':');
    const ev = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!ev) {
      await answer('Встреча не найдена');
      return true;
    }
    if (action === 'no') {
      if (ev.smartGather) ev.smartGather.requestedAt = undefined;
      await ev.save();
      await answer('Оставили в обычном бесплатном режиме');
      if (messageId) await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
      return true;
    }

    const result = await forceStartSmartGatherForEvent(ev);
    if (!result.ok) {
      await answer(result.error, true);
      return true;
    }
    await answer(action === 'force' ? `Умный сбор запущен (${result.matchedCount} чел.)` : 'Умный сбор включён!');
    if (messageId) await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    sendTelegramMessage(
      chatId,
      `🎯 Умный сбор запущен для «${escapeHtml(ev.title)}»!\n` +
        `Подобрано: <b>${result.matchedCount}</b> чел. — появятся в «Для тебя» сразу и уйдут в подборках бота.`
    );
    return true;
  }

  if (data === 'sghp:fb') {
    pendingHostFeedback.set(fromId, Date.now() + 30 * MIN);
    await answer('Жду твоё сообщение 🙂');
    sendTelegramMessage(
      chatId,
      `💬 Напиши одним сообщением, как тебе новые возможности для организаторов или чего не хватает для твоих встреч - я сразу передам Мише 🙂`
    );
    return true;
  }

  if (data === 'sghp:test' || data === 'sghp:send:held' || data === 'sghp:send:all') {
    if (!isAdmin(fromId)) {
      await answer('Только для автора проекта', true);
      return true;
    }

    if (data === 'sghp:test') {
      await answer('Отправляю тестовое уведомление тебе!');
      const ok = await sendWithButtons(chatId, DEFAULT_HOST_PUSH_HTML, hostPushButtons());
      if (!ok) {
        sendTelegramMessage(chatId, '⚠️ Telegram отклонил отправку тестового сообщения. Скажи об этом помощнику.');
      }
      return true;
    }

    if (hostPushBusy) {
      await answer('Рассылка уже идёт, подожди пару секунд', true);
      return true;
    }

    hostPushBusy = true;
    try {
      const targetMode = data === 'sghp:send:held' ? 'held' : 'all';
      const { reachableAll, reachableHeld } = await collectOrganizerRecipients();
      const recipients = targetMode === 'held' ? reachableHeld : reachableAll;

      await answer(recipients.length ? `Запускаю отправку (${recipients.length} чел.)` : 'Всем из этого списка уже отправлено');
      if (messageId) {
        await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
      }
      if (!recipients.length) {
        sendTelegramMessage(chatId, '👌 Все организаторы из выбранного списка уже получили это уведомление.');
        return true;
      }

      sendTelegramMessage(
        chatId,
        `⏳ Запускаю рассылку организаторам (${targetMode === 'held' ? 'проведшим сходки' : 'всем создававшим встречи'}): <b>${recipients.length}</b> чел.…`
      );

      let deliveredCount = 0;
      let failedCount = 0;
      const buttons = hostPushButtons();

      for (const u of recipients) {
        const ok = await sendWithButtons(u.telegramId, DEFAULT_HOST_PUSH_HTML, buttons).catch(() => false);
        if (ok) deliveredCount++;
        else failedCount++;
        await SmartHostPushLog.updateOne(
          { campaign: HOST_PUSH_CAMPAIGN, telegramId: u.telegramId },
          { $set: { sentAt: new Date(), delivered: Boolean(ok) } },
          { upsert: true }
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, 65));
      }

      sendTelegramMessage(
        chatId,
        `✅ <b>Уведомление организаторам отправлено!</b>\nДоставлено: <b>${deliveredCount}</b> · не дошло: ${failedCount}`
      );
    } finally {
      hostPushBusy = false;
    }
    return true;
  }

  return false;
}

export async function handleSmartGatherHostReply(message: any): Promise<boolean> {
  const fromId = Number(message.from?.id);
  const text: string = typeof message.text === 'string' ? message.text.trim() : '';
  if (!fromId || !text || text.startsWith('/')) return false;

  const expiresAt = pendingHostFeedback.get(fromId);
  if (!expiresAt) return false;
  pendingHostFeedback.delete(fromId);
  if (Date.now() > expiresAt) return false;

  const heldEvents = await Event.countDocuments({
    'creator.telegramId': fromId,
    isActive: { $ne: false },
    dateTime: { $lt: new Date() }
  }).catch(() => 0);

  const authorLink = userMentionHtml({
    telegramId: fromId,
    firstName: message.from?.first_name || 'Организатор',
    username: message.from?.username
  });
  const adminNote =
    `💌 <b>Отзыв от организатора</b>\n` +
    `От: ${authorLink} · встреч в архиве: ${heldEvents}\n\n` +
    `${escapeHtml(text)}`;

  for (const adminId of adminIds()) {
    await sendTelegramMessage(adminId, adminNote);
  }
  await sendTelegramMessage(message.chat.id, 'Спасибо большое! Я передал твоё сообщение Мише 🤗');
  return true;
}

export async function handleSmartGatherCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  const smartMatchCmd = text.match(/^\/smart(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (smartMatchCmd) {
    if (!isAdmin(message.from?.id)) return true;
    if (!SMART_GATHER_ENABLED) {
      await sendTelegramMessage(message.chat.id, 'Умный подбор сейчас выключен.');
      return true;
    }
    const chatId = message.chat.id;
    const query = (smartMatchCmd[1] || '').trim().slice(0, 60);
    if (!query) {
      await sendTelegramMessage(chatId, '🎯 Напиши часть названия или места сходки, например:\n<code>/smart Бизнес игры</code>');
      return true;
    }
    const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const events = await Event.find({
      isActive: true,
      dateTime: { $gt: new Date() },
      $or: [{ title: re }, { locationName: re }]
    })
      .sort({ dateTime: 1 })
      .limit(5);

    if (!events.length) {
      await sendTelegramMessage(chatId, `🔎 По «${escapeHtml(query)}» не нашёл активных будущих сходок.`);
      return true;
    }

    for (const ev of events) {
      const hostId = Number(ev.creator?.telegramId);
      const hasHost = Boolean(hostId && hostId > 0);
      const sg = ev.smartGather;
      const statusLine = !hasHost
        ? '⚠️ Ещё не передана организатору (сначала автор должен подтвердить её)'
        : sg?.matchedAt
          ? `🎯 Уже запускался: подобрано <b>${sg.matchedCount || 0}</b>, доставлено <b>${sg.deliveredCount || 0}</b>`
          : sg?.requestedAt && !sg?.approvedAt
            ? '⏳ Организатор запрашивал Умный сбор'
            : '⚪ Умный сбор ещё не запускался';
      const seatsLeft = freeSeats(ev);
      const msg =
        `${eventSummaryHtml(ev)}\n` +
        `👤 ${escapeHtml(ev.creator?.name || '-')}${ev.creator?.username ? ` · @${escapeHtml(ev.creator.username)}` : ''}\n` +
        `🪑 Свободных мест: ${seatsLeft}\n` +
        `${statusLine}`;

      if (hasHost && seatsLeft > 0) {
        const btnText = sg?.matchedAt ? '🎯 Добрать ещё через Умный сбор' : '🎯 Запустить Умный сбор';
        await sendWithButtons(chatId, msg, [[{ text: btnText, data: `sga:force:${ev._id}` }]]);
      } else {
        await sendTelegramMessage(chatId, msg);
      }
    }
    return true;
  }

  if (!/^\/hostpush(@\w+)?(\s|$)/i.test(text)) return false;
  if (!isAdmin(message.from?.id)) return true;
  if (!SMART_GATHER_ENABLED) {
    await sendTelegramMessage(message.chat.id, 'Умный подбор сейчас выключен.');
    return true;
  }

  const chatId = message.chat.id;
  const { reachableAll, reachableHeld, reachablePaidCount, alreadySentCount, totalHostsInDb } = await collectOrganizerRecipients();
  const sampleNames = reachableAll
    .slice(0, 10)
    .map((u) => escapeHtml(u.firstName || 'Без имени'))
    .join(', ');

  const previewHtml =
    `📣 <b>Предпросмотр /hostpush (уведомление организаторам)</b>\n\n` +
    `Всего авторов встреч в базе: <b>${totalHostsInDb}</b>\n` +
    `Доступны для отправки сейчас:\n` +
    `• уже провели состоявшиеся сходки (от 2 чел.): <b>${reachableHeld.length}</b> чел.\n` +
    `• все, кто собирал встречи в ГУЛЯЙ!: <b>${reachableAll.length}</b> чел. (из них платные форматы пробовали ${reachablePaidCount})\n` +
    `• уже получили это уведомление ранее: ${alreadySentCount}\n` +
    (sampleNames ? `• примеры в списке: ${sampleNames}${reachableAll.length > 10 ? '…' : ''}\n` : '') +
    `\n<b>Текст, который увидят организаторы:</b>\n` +
    `─────────────────\n` +
    `${DEFAULT_HOST_PUSH_HTML}\n` +
    `─────────────────\n` +
    `<i>Сначала нажми «Прислать тест мне», чтобы посмотреть сообщение с кнопками на своём телефоне. Повторно одним и тем же людям бот не отправит.</i>`;

  const rows: Btn[][] = [[{ text: '🧪 Прислать тест мне', data: 'sghp:test' }]];
  if (reachableHeld.length > 0) {
    rows.push([{ text: `📨 Отправить проведшим сходки (${reachableHeld.length})`, data: 'sghp:send:held' }]);
  }
  if (reachableAll.length > 0) {
    rows.push([{ text: `📨 Отправить всем организаторам (${reachableAll.length})`, data: 'sghp:send:all' }]);
  }

  await sendWithButtons(chatId, previewHtml, rows);
  return true;
}

// ---------- Сводка для /stats ----------

export async function smartGatherStatsLines(): Promise<string[]> {
  if (!SMART_GATHER_ENABLED) {
    const [followTotal, uniqueFollowers, followedHosts, watchDelivered, watchConfirmed] = await Promise.all([
      HostFollow.countDocuments({}),
      HostFollow.distinct('followerId'),
      HostFollow.distinct('hostId'),
      SmartMatch.countDocuments({ wishWatchId: { $exists: true }, botDeliveredAt: { $exists: true } }),
      SmartMatch.countDocuments({ wishWatchId: { $exists: true }, botConfirmedAt: { $exists: true } })
    ]);
    return [
      `🔔 <b>Подписки на авторов и «Хочу»</b>`,
      `Подписок на авторов: ${followTotal} (подписчиков ${uniqueFollowers.length} · авторов ${followedHosts.length})`,
      `Разовые оповещения по «Хочу»: отправлено ${watchDelivered} · подтверждено записей ${watchConfirmed}.`
    ];
  }
  const [
    followTotal,
    followedHosts,
    uniqueFollowers,
    smartEvents,
    smartTrials,
    smartPendingReq,
    smartApprovedPaid,
    matchesTotal,
    matchesBotAttempts,
    matchesSeenApp,
    matchesOpened,
    matchesDelivered,
    matchesFailed,
    matchesUrgentDelivered,
    matchesCardOpened,
    hostPushDelivered,
    fyLikeCount,
    fyLikeUsers,
    fyHideCount,
    fyUndoCount,
    fyMoreCount,
    fyMoreUsers,
    inviteOpens,
    inviteCards,
    inviteJoinClicks,
    inviteSignups,
    inviteConfirmations,
    watchDelivered,
    watchConfirmed
  ] = await Promise.all([
    HostFollow.countDocuments({}),
    HostFollow.distinct('hostId', {}),
    HostFollow.distinct('followerId', {}),
    Event.find(
      { 'smartGather.mode': 'smart', 'smartGather.approvedAt': { $exists: true } },
      { _id: 1, dateTime: 1, byRequest: 1, 'creator.telegramId': 1,
        'participants.telegramId': 1, 'participants.joinedAt': 1, 'participants.approvedAt': 1, 'participants.approvalRequired': 1 }
    ).lean(),
    Event.countDocuments({ 'smartGather.mode': 'smart', 'smartGather.freeTrial': true }),
    Event.countDocuments({ 'smartGather.requestedAt': { $exists: true }, 'smartGather.approvedAt': { $exists: false } }),
    Event.countDocuments({ 'smartGather.mode': 'smart', 'smartGather.freeTrial': false, 'smartGather.approvedAt': { $exists: true } }),
    SmartMatch.countDocuments({}),
    SmartMatch.countDocuments({ batchAt: { $exists: true } }),
    SmartMatch.countDocuments({ seenInAppAt: { $exists: true } }),
    SmartMatch.countDocuments({ openedAt: { $exists: true } }),
    SmartMatch.countDocuments({ botDeliveredAt: { $exists: true } }),
    SmartMatch.countDocuments({ botDeliveryFailedAt: { $exists: true } }),
    SmartMatch.countDocuments({ botDeliveredAt: { $exists: true }, urgentWishDelivery: true }),
    SmartMatch.countDocuments({ cardOpenedAt: { $exists: true } }),
    SmartHostPushLog.countDocuments({ campaign: HOST_PUSH_CAMPAIGN, delivered: true }),
    SmartFeedbackLog.countDocuments({ action: 'like' }),
    SmartFeedbackLog.distinct('telegramId', { action: 'like' }),
    SmartFeedbackLog.countDocuments({ action: 'hide' }),
    SmartFeedbackLog.countDocuments({ action: 'undo_hide' }),
    SmartFeedbackLog.countDocuments({ action: 'more' }),
    SmartFeedbackLog.distinct('telegramId', { action: 'more' }),
    SmartMatch.countDocuments({ botLinkOpenedAt: { $exists: true } }),
    SmartMatch.countDocuments({ botCardOpenedAt: { $exists: true } }),
    SmartMatch.countDocuments({ botJoinClickedAt: { $exists: true } }),
    SmartMatch.countDocuments({ botSignupAt: { $exists: true } }),
    SmartMatch.countDocuments({ botConfirmedAt: { $exists: true } }),
    SmartMatch.countDocuments({ wishWatchId: { $exists: true }, botDeliveredAt: { $exists: true } }),
    SmartMatch.countDocuments({ wishWatchId: { $exists: true }, botConfirmedAt: { $exists: true } })
  ]);

  const smartHostCount = new Set(smartEvents.map((e) => Number(e.creator?.telegramId)).filter(Boolean)).size;
  let joinedAfterBot = 0;
  let joinedAfterUrgent = 0;
  let joinedAfterCard = 0;
  if (smartEvents.length > 0 && matchesTotal > 0) {
    const participantPairs = new Map<string, Date>();
    for (const ev of smartEvents) {
      const eid = String(ev._id);
      for (const p of ev.participants || []) {
        if (p.telegramId <= 0 || p.telegramId === ev.creator.telegramId || participantPending(ev, p)) continue;
        if (!p.joinedAt || p.joinedAt >= ev.dateTime || (p.approvedAt && p.approvedAt >= ev.dateTime)) continue;
        participantPairs.set(`${eid}:${p.telegramId}`, p.joinedAt);
      }
    }
    if (participantPairs.size > 0) {
      const matchedPairs = await SmartMatch.find(
        { eventId: { $in: smartEvents.map((e) => e._id) }, $or: [{ botDeliveredAt: { $exists: true } }, { cardOpenedAt: { $exists: true } }] },
        { eventId: 1, toId: 1, botDeliveredAt: 1, urgentWishDelivery: 1, cardOpenedAt: 1 }
      ).lean();
      for (const m of matchedPairs) {
        const joinedAt = participantPairs.get(`${m.eventId}:${m.toId}`);
        if (!joinedAt) continue;
        if (m.botDeliveredAt && m.botDeliveredAt <= joinedAt) {
          joinedAfterBot++;
          if (m.urgentWishDelivery) joinedAfterUrgent++;
        }
        if (m.cardOpenedAt && m.cardOpenedAt <= joinedAt) joinedAfterCard++;
      }
    }
  }

  const lines = [
    `🎯 <b>Умный сбор и подписки на авторов</b>`,
    `🔔 Подписок на авторов: ${followTotal} (подписчиков ${uniqueFollowers.length} · авторов ${followedHosts.length})`,
    `Сходок с Умным сбором: ${smartEvents.length} (ведущих ${smartHostCount} · пробных ${smartTrials} · сверх 2 проб: одобрено ${smartApprovedPaid}, ждут ${smartPendingReq})`,
    `Подбор за всё время (пары «человек × сходка»): подобрано ${matchesTotal} · попыток отправки ${matchesBotAttempts} · отметок в приложении ${matchesSeenApp} · отметок открытия ${matchesOpened}`,
    `По новому учёту: Telegram принял ${matchesDelivered} · ошибки отправки ${matchesFailed} · открыли карточку в подборке ${matchesCardOpened}. Записей после доставки ${joinedAfterBot} · после открытия ${joinedAfterCard}.`,
    `По «Хочу» с короткой паузой: доставлено ${matchesUrgentDelivered} · записей после доставки ${joinedAfterUrgent}.`,
    `Из бота: открыли приглашение ${inviteOpens} · открыли карточку ${inviteCards} · нажали «Пойду» ${inviteJoinClicks} · подали заявку или записались ${inviteSignups} · подтверждено ${inviteConfirmations}.`,
    `Разовые оповещения по «Хочу»: отправлено ${watchDelivered} · подтверждено записей ${watchConfirmed}.`,
    `👆 Свайпы в «Подобрано для тебя»: ❤️ в лайки ${fyLikeCount} (${fyLikeUsers.length} чел.) · 🙈 скрыли ${fyHideCount} (↩ отменили ${fyUndoCount}) · ✨ «Подобрать ещё» ${fyMoreCount} (${fyMoreUsers.length} чел.)`
  ];
  if (hostPushDelivered > 0) {
    lines.push(`📣 Анонс /hostpush доставлен: ${hostPushDelivered} орг.`);
  }
  return lines;
}

// ---------- Причины подбора для ленты пользователя ----------

export async function smartReasonsForViewer(viewerId: number): Promise<Map<string, string>> {
  if (!SMART_GATHER_ENABLED || !viewerId || viewerId <= 0) return new Map();
  const rows = await SmartMatch.find(
    { toId: Number(viewerId), status: { $ne: 'dismissed' } },
    { eventId: 1, reason: 1 }
  )
    .sort({ createdAt: -1 })
    .limit(40)
    .lean();
  const map = new Map<string, string>();
  for (const r of rows) map.set(String(r.eventId), r.reason);
  return map;
}

// ---------- HTTP маршруты для приложения ----------

const eligibleBotInvite = { batchAt: { $exists: true }, botDeliveryFailedAt: { $exists: false } };

export async function recordSmartInviteSignup(eventId: Types.ObjectId, toId: number, joinedAt: Date, confirmed: boolean) {
  const result = await SmartMatch.updateOne(
    { ...eligibleBotInvite, eventId, toId, batchAt: { $lte: joinedAt } },
    { $min: { botSignupAt: joinedAt, ...(confirmed ? { botConfirmedAt: joinedAt } : {}) } }
  );
  if (!result.matchedCount || confirmed) return;
  const event = await Event.findOne({ _id: eventId, 'participants.telegramId': toId }, { 'participants.$': 1 }).lean();
  const approvedAt = event?.participants[0]?.approvedAt;
  if (approvedAt && approvedAt >= joinedAt) await recordSmartInviteApproval(eventId, toId, approvedAt);
}

export async function recordSmartInviteApproval(eventId: Types.ObjectId, toId: number, approvedAt: Date) {
  await SmartMatch.updateOne(
    { eventId, toId, botSignupAt: { $lte: approvedAt } },
    { $min: { botConfirmedAt: approvedAt } }
  );
}

export function setupSmartGatherRoutes(app: Express, formatEvent: (ev: IEvent, viewerId: number) => any) {
  app.get('/api/smart-gather/wish/:id', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const telegramId = req.telegramUser!.id;
      if (!Types.ObjectId.isValid(id)) return res.sendStatus(404);
      const now = Date.now();
      const [wish, viewer] = await Promise.all([
        Wish.findOne({ _id: id, telegramId, ...matchableWish, windowEnd: { $gt: new Date(now) } }),
        User.findOne({ telegramId, hasAgreedToRules: true, isBanned: { $ne: true } },
          { telegramId: 1, gender: 1, age: 1, isEmpath: 1, hiddenEvents: 1, blockedUsers: 1, 'questionnaire.budget': 1 }).lean()
      ]);
      if (!wish || !viewer) return res.sendStatus(404);
      const events = await wishMeetups(wish, viewer, now);
      res.json({ items: events.slice(0, 5).map(event => formatEvent(event, telegramId)),
        watching: Boolean(wish.notifyNewSince && !wish.notifyNewAttemptAt), sent: Boolean(wish.notifyNewSentAt), attempted: Boolean(wish.notifyNewAttemptAt) });
    } catch {
      res.status(500).json({ error: 'Не удалось загрузить сходки' });
    }
  });

  app.post('/api/smart-gather/wish/:id', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const telegramId = req.telegramUser!.id;
      const { enabled, opened } = req.body || {};
      if (!Types.ObjectId.isValid(id)) return res.sendStatus(404);
      const scope = { _id: id, telegramId, ...matchableWish, windowEnd: { $gt: new Date() } };
      if (typeof opened === 'string' && Types.ObjectId.isValid(opened)) {
        const result = await Wish.updateOne({
          ...scope, $expr: { $lt: [{ $size: { $ifNull: ['$openedMeetupIds', []] } }, 100] }
        }, { $addToSet: { openedMeetupIds: opened } });
        if (result.matchedCount) {
          await SmartMatch.updateOne({ ...unseenSmartMatch, eventId: opened, toId: telegramId },
            { $set: { status: 'opened', seenInAppAt: new Date() }, $min: { cardOpenedAt: new Date() } });
        }
        return res.json({ ok: true });
      }
      if (typeof enabled !== 'boolean') return res.sendStatus(400);
      if (enabled) {
        await Wish.updateOne({
          ...scope, notifyNewSince: { $exists: false }, notifyNewAttemptAt: { $exists: false }
        }, { $set: { notifyNewSince: new Date() } });
      } else {
        await Wish.updateOne({ ...scope, notifyNewAttemptAt: { $exists: false } }, { $unset: { notifyNewSince: 1 } });
      }
      const wish = await Wish.findOne(scope, { notifyNewSince: 1, notifyNewAttemptAt: 1, notifyNewSentAt: 1 }).lean();
      if (!wish) return res.sendStatus(404);
      res.json({ watching: Boolean(wish.notifyNewSince && !wish.notifyNewAttemptAt), sent: Boolean(wish.notifyNewSentAt), attempted: Boolean(wish.notifyNewAttemptAt) });
    } catch {
      res.status(500).json({ error: 'Не удалось сохранить настройку' });
    }
  });
  // Ссылка содержит ID первой строки отправки. Восстанавливаем список по получателю и времени отправки.
  app.post('/api/smart-gather/invites/:id', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const toId = req.telegramUser!.id;
      const id = String(req.params.id || '');
      if (!Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Приглашение не найдено' });
      const anchor = await SmartMatch.findOne({ ...eligibleBotInvite, _id: id, toId }).lean();
      if (!anchor?.batchAt) return res.status(404).json({ error: 'Приглашение не найдено' });
      const matches = await SmartMatch.find({ ...eligibleBotInvite, toId, batchAt: anchor.batchAt }).sort({ score: -1, _id: 1 }).lean();
      const [me, events] = await Promise.all([
        User.findOne({ telegramId: toId, hasAgreedToRules: true, isBanned: { $ne: true } },
          { gender: 1, age: 1, isEmpath: 1, hiddenEvents: 1, blockedUsers: 1 }).lean(),
        Event.find({ _id: { $in: matches.map(m => m.eventId) }, isActive: true, stopWordsHold: { $ne: true }, dateTime: { $gt: new Date() } })
      ]);
      if (!me) return res.status(404).json({ error: 'Приглашение не найдено' });
      const hidden = new Set(me?.hiddenEvents || []);
      const blocked = new Set(me?.blockedUsers || []);
      const byId = new Map(events.map(event => [String(event._id), event]));
      const items = matches.flatMap(match => {
        const event = byId.get(String(match.eventId));
        if (!event || hidden.has(String(event._id)) || blocked.has(event.creator.telegramId) || joinBlockReason(event, me, toId)) return [];
        if (freeSeats(event) <= 0 && !event.participants.some(p => p.telegramId === toId)) return [];
        return [{ event: formatEvent(event, toId), reason: match.reason }];
      });
      await SmartMatch.updateOne({ _id: anchor._id, toId }, { $min: { botLinkOpenedAt: new Date() } }).catch(() => {});
      res.json({ single: matches.length === 1, items });
    } catch {
      res.status(500).json({ error: 'Не удалось загрузить приглашение' });
    }
  });

  app.post('/api/smart-gather/:eventId/invite-action', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const eventId = String(req.params.eventId || '');
      const action = req.body?.action;
      const now = new Date();
      const timestamps = action === 'legacy_open' ? { botLinkOpenedAt: now, botCardOpenedAt: now }
        : action === 'open' ? { botCardOpenedAt: now }
        : action === 'join_click' ? { botJoinClickedAt: now }
        : null;
      if (!Types.ObjectId.isValid(eventId) || !timestamps) return res.status(400).json({ error: 'Неизвестное действие' });
      await SmartMatch.updateOne({ ...eligibleBotInvite, eventId, toId: req.telegramUser!.id }, { $min: timestamps });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Не удалось записать действие' });
    }
  });
  // Живая Карта спроса при создании коммерческой сходки (и для подсказки на карточке ведущего)
  app.get('/api/smart-gather/demand', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const category = typeof req.query.category === 'string' ? req.query.category : 'other';
      const priceNum = Number(String(req.query.price || '').replace(',', '.'));
      const price = Number.isFinite(priceNum) && priceNum > 0 ? priceNum : undefined;
      const isPaid = req.query.isPaid !== 'false' && (Boolean(price) || req.query.isPaid === 'true');
      const donation = req.query.donation === 'true';
      const rawDt = typeof req.query.dateTime === 'string' && req.query.dateTime ? new Date(req.query.dateTime) : null;
      const dateTime = rawDt && Number.isFinite(rawDt.getTime()) ? rawDt : null;

      const data = await calculateDemandPreview({ viewerId: myId, category, price, isPaid, donation, dateTime });
      res.json(data);
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/demand:', err?.message || err);
      res.status(500).json({ error: 'Не удалось посчитать спрос' });
    }
  });

  // Персональная полка «🎯 Подобрано под твои интересы» внутри приложения (+ «Подобрать мне ещё»)
  app.get('/api/smart-gather/for-you', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const now = Date.now();
      const isMore = req.query.more === '1' || req.query.more === 'true';
      const rawLimit = Number(req.query.limit);
      const maxItems = Number.isFinite(rawLimit) && rawLimit >= 5 ? Math.min(24, Math.floor(rawLimit)) : 5;
      const rawExclude = typeof req.query.exclude === 'string' ? req.query.exclude : '';
      const excludeSet = new Set(
        rawExclude
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 120)
      );

      if (isMore) {
        SmartFeedbackLog.create({ telegramId: myId, action: 'more' }).catch(() => {});
        captureAnalytics(myId, 'gulyai_for_you_more');
      }

      const [me, myPref, matches, followedHostIds, activeWishes, hearts, unavailable] = await Promise.all([
        User.findOne(
          { telegramId: myId,isBanned:{$ne:true},hasAgreedToRules:true },
          {
            telegramId: 1,
            gender: 1,
            age: 1,
            isEmpath: 1,
            areaName: 1,
            cityId: 1,
            cityName: 1,
            cityCenter: 1,
            isTourist: 1,
            locationExact: 1,
            locationManual: 1,
            noShowCount: 1,
            goal: 1,
            goals: 1,
            questionnaire: 1,
            anyaWeeklyPlan: 1,
            hiddenEvents: 1,
            blockedUsers: 1
          }
        ).lean(),
        SmartUserPref.findOne({ telegramId: myId }).lean(),
        SmartMatch.find({ toId: myId, status: { $ne: 'dismissed' } }).sort({ score: -1, createdAt: -1 }).limit(30).lean(),
        HostFollow.distinct('hostId', { followerId: myId }),
        Wish.find({ telegramId: myId, ...matchableWish, windowEnd: { $gt: new Date(now) } }).limit(5),
        Event.find({likedBy:myId,category:{$ne:'support'},tags:{$ne:'empaths'},stopWordsHold:{$ne:true}})
          .select('category customCategory templateId extras.sport extras.sportCustom creator.telegramId').sort({dateTime:-1}).limit(100).lean(),
        User.distinct('telegramId',{$or:[{blockedUsers:myId},{isBanned:true}]})
      ]);
      if (!me) return res.status(403).json({error:'Подборка недоступна'});
      const excludedHosts = new Set([...unavailable,...(me?.blockedUsers || []),myId]);
      // По чеку без указанной цены тоже не подходит тем, кто ищет бесплатные встречи.
      const budgetMatch = (ev:IEvent) =>
        !(ev.isPaid && !ev.donation && me.questionnaire?.budget?.[0]==='Предпочитаю бесплатные встречи')
        && fitsBudget(me,ev.isPaid,ev.price,ev.donation);
      const eligible = (ev:IEvent) => me && !excludedHosts.has(ev.creator.telegramId)
        && ev.category!=='support' && !ev.tags?.includes('empaths') && !me.hiddenEvents?.includes(String(ev._id)) && !ev.participants.some(p=>p.telegramId===myId)
        && +ev.dateTime>now && freeSeats(ev)>0 && !joinBlockReason(ev,me as any,myId)
        && budgetMatch(ev) && isEventInUserReach(me,ev.location.coordinates,ev.category);

      const hidden = new Set(me?.hiddenEvents || []);
      const includedIds = new Set<string>(excludeSet);
      const items: Array<{ event: any; reason: string; seen: boolean; personal?: boolean; wishId?: string }> = [];
      const hasDupInItems = (candEv: any) => items.some((existing) => areDuplicateRecommendedEvents(existing.event, candEv));
      let unseenCount = 0;

      if (me) {
        const anyaPlanItems = await getAnyaPlanForYouItems(me, formatEvent, now).catch(() => []);
        for (const item of anyaPlanItems) {
          const id = String(item.event?.id || '');
          if (!id || items.length >= maxItems || includedIds.has(id) || hasDupInItems(item.event)) continue;
          includedIds.add(id);
          if (!item.seen) unseenCount += 1;
          items.push(item);
        }

        const wishEvents = await Promise.all(activeWishes.map(async wish => ({ wish, events: await wishMeetups(wish, me, now).catch(() => []) })));
        for (const { wish, events } of wishEvents) {
          for (const event of events) {
            const id = String(event._id);
            const formatted = formatEvent(event, myId);
            if (!eligible(event) || items.length >= maxItems || includedIds.has(id) || event.likedBy?.includes(myId) || hasDupInItems(formatted)) continue;
            includedIds.add(id);
            items.push({ event: formatted, reason: wishReason, seen: true, personal: true, wishId: String(wish._id) });
          }
        }
      }
      if (matches.length > 0) {
        const events = await Event.find({
          _id: { $in: matches.map((m) => m.eventId) },
          isActive: true,
          stopWordsHold: { $ne: true },
          dateTime: { $gt: new Date(now - 30 * MIN) }
        });
        const evMap = new Map(events.map((e) => [String(e._id), e]));

        for (const m of matches) {
          const idStr = String(m.eventId);
          if (hidden.has(idStr)) continue;
          const ev = evMap.get(idStr);
          if (!ev || !eligible(ev)) continue;
          if (ev.likedBy?.includes(myId)) continue;
          if (ev.participants.some((p) => p.telegramId === myId)) continue;
          if (includedIds.has(idStr) || hasDupInItems(ev)) continue;
          const seen = Boolean(m.seenInAppAt || m.status === 'bundled' || m.status === 'opened');
          if (!seen) unseenCount++;
          if (items.length >= maxItems) continue;
          includedIds.add(idStr);
          items.push({
            event: { ...formatEvent(ev, myId), smartReason: m.reason },
            reason: m.reason,
            seen,
            personal: scheduleBonus(me,ev.dateTime)>=0 && !m.reason.includes('Ищешь компанию на сходки')
          });
        }
      }

      // Дополняем живыми подходящими встречами по анкете и истории свайпов/лайков
      if (me && items.length < maxItems) {
        const blockedSet = excludedHosts;
        const followedSet = new Set(followedHostIds.map(Number));
        const pt = invitePoint(me);
        const horizonDays = isMore ? 30 : 21;

        const candidates = await Event.find({
          isActive: true,
          stopWordsHold: { $ne: true },
          dateTime: { $gt: new Date(now), $lte: new Date(now + horizonDays * DAY) },
          category:{$ne:'support'},tags:{$ne:'empaths'},
          'creator.telegramId': { $nin:[...excludedHosts] },
          'participants.telegramId': { $ne: myId },
          likedBy: { $ne: myId }
        })
          .sort({ dateTime: 1 })
          .limit(120);

        const veteranHosts = new Set((await Event.aggregate([
          {$match:{'creator.telegramId':{$in:candidates.map(e=>e.creator.telegramId)}}},
          {$group:{_id:'$creator.telegramId',n:{$sum:1}}},{$match:{n:{$gt:1}}}
        ])).map(h=>h._id));
        const scored: Array<{ ev: IEvent; reason: string; totalScore: number }> = [];
        const exploratory: Array<{ ev: IEvent; reason: string; totalScore: number }> = [];

        for (const ev of candidates) {
          const idStr = String(ev._id);
          if (hidden.has(idStr) || includedIds.has(idStr)) continue;
          const hostId = Number(ev.creator?.telegramId);
          if (hostId && blockedSet.has(hostId)) continue;
          if (freeSeats(ev) <= 0) continue;
          if (joinBlockReason(ev, me as any, myId)) continue;
          if (!budgetMatch(ev)) continue;

          const {likedCatCount,likedHostCount,sameType}=heartTaste(hearts,ev);
          const hiddenCatCount = Number(myPref?.hiddenCategories?.[ev.category] || 0);

          const [evLng, evLat] = ev.location.coordinates;
          if (!isEventInUserReach(me, ev.location?.coordinates, ev.category)) continue;
          const evArea = nearestArea(ev.location.coordinates);
          const meters = pt ? calculateDistanceMeters(pt[1], pt[0], evLat, evLng) : null;
          const sched = scheduleBonus(me, ev.dateTime);
          const inMyAreas = Boolean(evArea && me.questionnaire?.meetingAreas?.includes(evArea));
          const isNear = meters !== null && meters <= 3000;
          const areaBonus = (inMyAreas ? 20 : 0) + (isNear ? 15 : 0);

          const interest = matchUserInterest(ev.category, me, {
            isFollower: Boolean(hostId && followedSet.has(hostId)),
            likedCatCount,
            likedHostCount,
            hiddenCatCount
          });

          if (interest.matched) {
            const few = ev.participants.length<=1;
            const boost = (few?12:0)+(!veteranHosts.has(hostId)?9:0)+(few && +ev.dateTime-now<DAY?10:0)+(freeSeats(ev)===1?6:0);
            const totalScore = interest.score + sched * 12 + areaBonus + boost + (sameType ? 65 : 0);
            if (totalScore >= 110) {
              const reason = [sameType?'❤️ В избранном есть похожая встреча':interest.reason,
                inMyAreas?'📍 Район из твоей анкеты':isNear?'📍 Рядом с тобой':'',
                sched===3?'🕒 В удобное для тебя время':''].filter(Boolean).join(' · ');
              scored.push({ ev, reason, totalScore });
              continue;
            }
          }

          // При нажатии «Подобрать мне ещё» или при сборке газетного выпуска расширяем кругозор живыми встречами Минска
          if ((isMore || maxItems > 5) && hiddenCatCount < 3) {
            const cfg = CATEGORY_ACTIVITIES[ev.category] || CATEGORY_ACTIVITIES.other;
            const soloBonus = ev.welcomesSolo ? 18 : 0;
            const popBonus = Math.min(ev.likedBy?.length || 0, 5) * 4;
            const expScore = 90 + sched * 10 + areaBonus + soloBonus + popBonus - hiddenCatCount * 25;
            const expReason = inMyAreas || isNear
              ? `📍 Удобно по району: ${evArea || 'рядом с тобой'}`
              : ev.welcomesSolo
                ? '🤝 Встретят новичков на месте'
                : `${cfg.emoji} Интересный повод выбраться`;
            exploratory.push({ ev, reason: expReason, totalScore: expScore });
          }
        }

        scored.sort((a, b) => b.totalScore - a.totalScore || a.ev.dateTime.getTime() - b.ev.dateTime.getTime());
        exploratory.sort((a, b) => b.totalScore - a.totalScore || a.ev.dateTime.getTime() - b.ev.dateTime.getTime());

        for (const s of [...scored, ...exploratory]) {
          if (items.length >= maxItems) break;
          if (includedIds.has(String(s.ev._id)) || hasDupInItems(s.ev)) continue;
          includedIds.add(String(s.ev._id));
          items.push({
            event: { ...formatEvent(s.ev, myId), smartReason: s.reason },
            reason: s.reason,
            seen: true,
            personal: scheduleBonus(me,s.ev.dateTime)>=0 && scored.includes(s) && !s.reason.includes('Ищешь компанию на сходки')
          });
        }
      }

      res.json({ items, unseenCount });
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/for-you:', err?.message || err);
      res.status(500).json({ error: 'Не удалось загрузить подборку' });
    }
  });

  // Обратная связь по карточке в «Подобрано для тебя»: свайп вправо (like), влево (hide) и отмена за 3 сек (undo_hide)
  app.post('/api/smart-gather/:eventId/feedback', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const eventId = String(req.params.eventId || '');
      const action = req.body?.action as 'like' | 'hide' | 'undo_hide' | undefined;
      if (!mongoose.Types.ObjectId.isValid(eventId) || !action || !['like', 'hide', 'undo_hide'].includes(action)) {
        return res.status(400).json({ error: 'Некорректное действие' });
      }

      const ev = await Event.findById(eventId);
      if (!ev || !ev.isActive || ev.stopWordsHold) {
        return res.status(404).json({ error: 'Сходка не найдена' });
      }
      const cat = ev.category || 'other';
      const hostId = Number(ev.creator?.telegramId);

      if (action === 'like') {
        const updatedEv = await Event.findOneAndUpdate(
          { _id: ev._id },
          { $addToSet: { likedBy: myId } },
          { new: true }
        );
        await User.updateOne({ telegramId: myId }, { $pull: { hiddenEvents: String(ev._id) } });
        await SmartMatch.updateOne(
          { eventId: ev._id, toId: myId },
          { $set: { seenInAppAt: new Date(), openedAt: new Date(), status: 'opened' } }
        );

        const incFields: Record<string, number> = { [`likedCategories.${cat}`]: 1 };
        if (hostId && hostId > 0) incFields[`likedHosts.${hostId}`] = 1;
        await SmartUserPref.updateOne(
          { telegramId: myId },
          {
            $inc: incFields,
            $unset: { [`categoryStrikes.${cat}.mutedUntil`]: 1 }
          },
          { upsert: true }
        );

        SmartFeedbackLog.create({ telegramId: myId, eventId: ev._id, category: cat, action: 'like' }).catch(() => {});
        captureAnalytics(myId, 'gulyai_for_you_liked');
        return res.json({
          ok: true,
          isLiked: true,
          likesCount: updatedEv?.likedBy?.length || ev.likedBy?.length || 1
        });
      }

      if (action === 'hide') {
        await User.updateOne({ telegramId: myId }, { $addToSet: { hiddenEvents: String(ev._id) } });
        await SmartMatch.updateOne(
          { eventId: ev._id, toId: myId },
          { $set: { seenInAppAt: new Date(), status: 'dismissed' } }
        );

        const pref = await SmartUserPref.findOne({ telegramId: myId }).lean();
        const prevHidden = Number(pref?.hiddenCategories?.[cat] || 0);
        const likedInCat = Number(pref?.likedCategories?.[cat] || 0);
        const nextHidden = prevHidden + 1;
        const setFields: Record<string, any> = { [`hiddenCategories.${cat}`]: nextHidden };
        // Если человек 4+ раза скрыл рубрику и ни разу её не лайкал — на 14 дней приглушаем её в рассылках бота
        if (nextHidden >= 4 && likedInCat === 0) {
          setFields[`categoryStrikes.${cat}`] = {
            count: Math.max(3, Number(pref?.categoryStrikes?.[cat]?.count || 0)),
            mutedUntil: new Date(Date.now() + 14 * DAY)
          };
        }
        await SmartUserPref.updateOne({ telegramId: myId }, { $set: setFields }, { upsert: true });

        SmartFeedbackLog.create({ telegramId: myId, eventId: ev._id, category: cat, action: 'hide' }).catch(() => {});
        captureAnalytics(myId, 'gulyai_for_you_hidden');
        return res.json({ ok: true, hidden: true });
      }

      // undo_hide: отменили случайный свайп влево в течение 3 секунд
      await User.updateOne({ telegramId: myId }, { $pull: { hiddenEvents: String(ev._id) } });
      await SmartMatch.updateOne(
        { eventId: ev._id, toId: myId, status: 'dismissed' },
        { $set: { status: 'seen_app' } }
      );
      const pref = await SmartUserPref.findOne({ telegramId: myId }).lean();
      const prevHidden = Number(pref?.hiddenCategories?.[cat] || 0);
      await SmartUserPref.updateOne(
        { telegramId: myId },
        {
          $set: { [`hiddenCategories.${cat}`]: Math.max(0, prevHidden - 1) },
          $unset: { [`categoryStrikes.${cat}.mutedUntil`]: 1 }
        },
        { upsert: true }
      );

      SmartFeedbackLog.create({ telegramId: myId, eventId: ev._id, category: cat, action: 'undo_hide' }).catch(() => {});
      captureAnalytics(myId, 'gulyai_for_you_undo');
      return res.json({ ok: true, hidden: false });
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/:eventId/feedback:', err?.message || err);
      res.status(500).json({ error: 'Не удалось сохранить действие' });
    }
  });

  // Отметить подборку просмотренной в приложении (анти-дубль: бот не будет слать эти встречи повторно)
  app.post('/api/smart-gather/seen', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const fresh = await SmartMatch.find(
        { ...unseenSmartMatch, toId: myId },
        { _id: 1, eventId: 1 }
      ).lean();

      if (fresh.length) {
        await SmartMatch.updateMany(
          { _id: { $in: fresh.map((f) => f._id) } },
          { $set: { seenInAppAt: new Date(), status: 'seen_app' } }
        );
        await Event.updateMany(
          { _id: { $in: fresh.map((f) => f.eventId) } },
          { $inc: { 'smartGather.deliveredCount': 1 } }
        );
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  // Отметить переход внутрь карточки из подборки
  app.post('/api/smart-gather/:eventId/open', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const eventId = String(req.params.eventId || '');
      if (mongoose.Types.ObjectId.isValid(eventId)) {
        await SmartMatch.updateOne(
          { eventId: new Types.ObjectId(eventId), toId: myId },
          { $set: { openedAt: new Date(), seenInAppAt: new Date(), status: 'opened' }, $min: { cardOpenedAt: new Date() } }
        );
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  // Ведущий просит включить Умный сбор на уже опубликованную бесплатную коммерческую сходку
  app.post('/api/smart-gather/:eventId/request', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    if (!SMART_GATHER_ENABLED) return res.status(410).json({ error: 'Умный подбор сейчас выключен' });
    try {
      const myId = req.telegramUser!.id;
      const eventId = String(req.params.eventId || '');
      if (!mongoose.Types.ObjectId.isValid(eventId)) return res.status(404).json({ error: 'Сходка не найдена' });
      const ev = await Event.findById(eventId);
      if (!ev || !ev.isActive || Number(ev.creator?.telegramId) !== myId) {
        return res.status(403).json({ error: 'Управлять сбором может только организатор встречи' });
      }
      if (ev.smartGather?.mode === 'smart' && ev.smartGather.approvedAt) {
        return res.json({ ok: true, event: formatEvent(ev, myId) });
      }

      const used = await countHostSmartTrialsUsed(myId);
      if (used < SMART_FREE_TRIALS || isAdmin(myId)) {
        ev.smartGather = {
          mode: 'smart',
          scope: ev.smartGather?.scope || 'city',
          freeTrial: !isAdmin(myId),
          approvedAt: new Date(),
          matchedCount: 0,
          deliveredCount: 0
        };
        ev.nearbyInvitedAt = new Date();
        await ev.save();
        await buildMatchesForEvent(ev, Date.now());
        const updated = (await Event.findById(ev._id)) || ev;
        return res.json({ ok: true, activated: true, event: formatEvent(updated, myId) });
      }

      ev.smartGather = {
        mode: 'basic',
        scope: ev.smartGather?.scope || 'city',
        requestedAt: new Date()
      };
      await ev.save();
      await notifySmartGatherAdminRequest(ev, myId);
      res.json({ ok: true, activated: false, event: formatEvent(ev, myId) });
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/:eventId/request:', err?.message || err);
      res.status(500).json({ error: 'Не получилось отправить запрос' });
    }
  });

  // Админ принудительно запускает Умный сбор для любой активной будущей сходки
  app.post('/api/smart-gather/:eventId/admin-run', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    if (!SMART_GATHER_ENABLED) return res.status(410).json({ error: 'Умный подбор сейчас выключен' });
    try {
      const myId = req.telegramUser!.id;
      if (!isAdmin(myId)) return res.status(403).json({ error: 'Только для администратора' });
      const eventId = String(req.params.eventId || '');
      if (!mongoose.Types.ObjectId.isValid(eventId)) return res.status(404).json({ error: 'Сходка не найдена' });
      const ev = await Event.findById(eventId);
      if (!ev) return res.status(404).json({ error: 'Сходка не найдена' });

      const result = await forceStartSmartGatherForEvent(ev);
      if (!result.ok) return res.status(400).json({ error: result.error });
      res.json({ ok: true, matchedCount: result.matchedCount, event: formatEvent(result.event, myId) });
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/:eventId/admin-run:', err?.message || err);
      res.status(500).json({ error: 'Не получилось запустить Умный сбор' });
    }
  });

  // Быстрая настройка вкуса и бюджета прямо из «Тёплой газеты» (бережно обновляет questionnaire без потери остальных ответов)
  app.post('/api/smart-gather/taste', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const user = await User.findOne({ telegramId: myId });
      if (!user) return res.json({ ok: true, saved: false });

      const prevQ: Record<string, any> = user.questionnaire
        ? JSON.parse(JSON.stringify(user.questionnaire))
        : { version: QUESTIONNAIRE_VERSION };

      if (Array.isArray(req.body?.activities)) {
        prevQ.activities = req.body.activities;
        if (prevQ.favouriteActivity && !prevQ.activities.includes(prevQ.favouriteActivity)) {
          delete prevQ.favouriteActivity;
        }
      }
      if (Array.isArray(req.body?.budget)) {
        prevQ.budget = req.body.budget;
      }

      const cleaned = cleanQuestionnaire(prevQ);
      const updateFields: Record<string, any> = { questionnaire: cleaned };
      if (cleaned.activities?.length) {
        Object.assign(updateFields, legacyActivities(cleaned.activities));
      }

      await User.updateOne({ telegramId: myId }, { $set: updateFields });
      const answeredCount = questionnaireCount(cleaned);
      if (answeredCount > 0) {
        captureAnalytics(myId, 'gulyai_questionnaire_saved', { answered_count: answeredCount, completed: answeredCount === 8 });
      }
      res.json({ ok: true, saved: true, questionnaire: cleaned });
    } catch (err: any) {
      console.warn('⚠️ /api/smart-gather/taste:', err?.message || err);
      res.status(400).json({ error: err?.message || 'Не получилось сохранить настройки вкуса' });
    }
  });
}
