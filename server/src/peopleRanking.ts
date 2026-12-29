import { Wish } from './models/Wish';
import { Event } from './models/Event';
import { Reaction } from './models/Reaction';
import { EventTemplate } from './models/EventTemplate';
import { PeopleSeen } from './models/PeopleSeen';
import { calculateDistanceMeters } from './utils/geoUtils';
import { realPoint, shownPoint } from './utils/userLocation';
import { PEOPLE_TEXTS as T } from './texts';
import { CUSTOM_WISH } from './wishes';
import { isOwnPhotoUrl } from './avatars';
import { CORE_QUESTIONS, Questionnaire } from './profile/questionnaire';
import { invitedCountOf } from './invites';
import { anyaPlasterOpenFor } from './anyaPlaster';

/**
 * Порядок во вкладке «Люди» и на карте: по тому, что сближает (общие интересы и планы, близость, как человек ходит),
 * с приоритетом заполненных Пластырей от Ани (витрина из полных пластырей + лесенка баллов).
 * Новичкам и тем, кого мало замечают, — небольшой плюс, чтобы каждого кто-то увидел.
 * Похожие по очкам анкеты каждый день немного перемешиваются, у каждого зрителя по-своему
 */

const DAY = 24 * 60 * 60 * 1000;
const SAME_FORMAT_BONUS = 12;
export const SHOWCASE_FULL_PLASTER_COUNT = 5;

export interface PlasterRankInfo {
  hasPlaster: boolean;
  openTabs: number;      // 0..3 открытых для гостя закладок
  isFull: boolean;       // открыты все 3 закладки («Мой вайб» + «Я без маски» + «Ключ ко мне»)
  hasInterview: boolean; // пройдено живое интервью с Аней (крылышко открытости)
  feedBonus: number;     // бонус очков в ленте «Люди»
  mapBonus: number;      // бонус очков при отборе 300 кружков на «Карту»
}

/**
 * Оценка полноты видимого гостю Пластыря от Ани:
 * - Полный (все 3 закладки открыты): +14 в «Людях» (+2 за личное интервью = +16), +11 на «Карте» (+1.5 за интервью)
 * - Неполный на 2 закладки: +8 в «Людях» (+2 за интервью), +6 на «Карте» (+1.5 за интервью)
 * - Неполный на 1 закладку или только наклейка: +5 в «Людях» (+2 за интервью), +4 на «Карте» (+1.5 за интервью)
 * - Скрытый владельцем или пустой: 0
 */
export function assessPlaster(plaster: any): PlasterRankInfo {
  if (!plaster || !plaster.plasterPhrase || plaster.hiddenByOwner) {
    return { hasPlaster: false, openTabs: 0, isFull: false, hasInterview: false, feedBonus: 0, mapBonus: 0 };
  }
  const vibeOpen = plaster.vibe?.visible !== false && Boolean(plaster.vibe?.title || plaster.vibe?.body);
  const unmaskedOpen = Boolean(plaster.unmasked?.include) && plaster.unmasked?.visible !== false && Boolean(plaster.unmasked?.title);
  const keyOpen = plaster.key?.visible !== false && Boolean(plaster.key?.title || plaster.key?.body);
  const openTabs = Number(vibeOpen) + Number(unmaskedOpen) + Number(keyOpen);
  const isFull = openTabs === 3;
  const hasInterview = Boolean(plaster.interviewCompletedAt);

  const interviewFeed = hasInterview ? 2 : 0;
  const interviewMap = hasInterview ? 1.5 : 0;
  const feedBonus = isFull ? 14 + interviewFeed : openTabs === 2 ? 8 + interviewFeed : 5 + interviewFeed;
  const mapBonus = isFull ? 11 + interviewMap : openTabs === 2 ? 6 + interviewMap : 4 + interviewMap;

  return { hasPlaster: true, openTabs, isFull, hasInterview, feedBonus, mapBonus };
}
const MATCH_QUESTIONS = ['topics', 'companySizes', 'budget'] as const;
const MATCH_QUESTION_OPTIONS = new Map(CORE_QUESTIONS.map(q => [q.key, q.options]));
const GENERAL_ANSWERS = new Set(['Понемногу обо всём', 'Размер компании не важен', 'Зависит от события, обсужу заранее']);
type PeopleAnswerMatches = Pick<Questionnaire, typeof MATCH_QUESTIONS[number]>;
type PeopleMatchProfile = { questionnaire?: Questionnaire; openToSerious?: boolean; openToCasual?: boolean };

export function sharedPeopleAnswers(mine?: Questionnaire, theirs?: Questionnaire): PeopleAnswerMatches | undefined {
  if (!mine || !theirs) return undefined;
  const matches: PeopleAnswerMatches = {};
  for (const key of MATCH_QUESTIONS) {
    const myAnswers = mine[key];
    const theirAnswers = theirs[key];
    if (!Array.isArray(myAnswers) || !Array.isArray(theirAnswers)) continue;
    const options = MATCH_QUESTION_OPTIONS.get(key) || [];
    const common = options.filter(option => myAnswers.includes(option) && theirAnswers.includes(option));
    if (common.length) matches[key] = common;
  }
  return Object.keys(matches).length ? matches : undefined;
}

export interface RankContext {
  viewerId: number;
  myGoals: Set<string>;
  myCoords: [number, number] | null; // [lng, lat]
  myGoesWith?: string;
  myAge?: number;
  sharedPlans: Map<number, { kind: string; sport?: string; name: string }[]>; // человек → общие «Хочу сходить» (у «Своего» — текст в sport)
  sameEvent: Set<number>;             // идём на одну сходку
  likesIn: Map<number, number>;       // сколько «Пообщаться» получил человек
  seen: Map<number, { count: number; at: number }>; // кого я уже видел(а) в «Людях»
  dayKey: string;
  peopleMatchProfile?: PeopleMatchProfile;
  plasterOpen?: boolean;
}

// Устойчивое «случайное» число 0..1 на зрителя, человека и день
const jitter = (viewerId: number, id: number, day: string) => {
  let h = 2166136261;
  for (const ch of `${viewerId}:${id}:${day}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};

const hasOwnPhoto = (u: any) => isOwnPhotoUrl(u.avatarUrl);

export function scoreUser(u: any, ctx: RankContext, flags?: { iLiked: boolean; likedMe: boolean }, now = Date.now()) {
  let s = 0;
  const goals: string[] = u.goals?.length ? u.goals : u.goal ? [u.goal] : [];
  const common = goals.filter((g) => g !== 'other' && ctx.myGoals.has(g)).length;
  s += Math.min(common, 4) * 3;

  const viewer = ctx.peopleMatchProfile;
  if (viewer) {
    if ((viewer.openToSerious && u.openToSerious) || (viewer.openToCasual && u.openToCasual)) s += SAME_FORMAT_BONUS;
    const answers = sharedPeopleAnswers(viewer.questionnaire, u.questionnaire);
    for (const key of MATCH_QUESTIONS) {
      for (const answer of answers?.[key] || []) s += GENERAL_ANSWERS.has(answer) ? 1 : 3;
    }
  }

  const plans = ctx.sharedPlans.get(u.telegramId) || [];
  if (plans.length) s += 8 + (plans.length - 1) * 2;
  if (ctx.sameEvent.has(u.telegramId)) s += 5;

  const their = shownPoint(u);
  if (ctx.myCoords && their) {
    const km = calculateDistanceMeters(ctx.myCoords[1], ctx.myCoords[0], their[1], their[0]) / 1000;
    s += 6 * Math.exp(-km / 4); // рядом ~6, 3 км ~3, 10 км ~0,5
  }

  if (ctx.myGoesWith && u.goesWith === ctx.myGoesWith) s += ctx.myGoesWith === 'kids' ? 3 : 2;
  if (ctx.myAge && u.age) {
    const d = Math.abs(Number(u.age) - ctx.myAge);
    s += d <= 5 ? 1.5 : d <= 10 ? 0.5 : 0;
  }

  const seen = u.lastActiveAt ? now - new Date(u.lastActiveAt).getTime() : Infinity;
  s += seen < DAY ? 3 : seen < 3 * DAY ? 2 : seen < 7 * DAY ? 1 : 0;

  if (hasOwnPhoto(u)) s += 2;
  if (u.bio && String(u.bio).trim().length >= 10) s += 1;
  if (u.availableUntil && new Date(u.availableUntil).getTime() > now) s += 8;
  if (ctx.plasterOpen !== false) {
    s += assessPlaster(u.anyaPlaster).feedBonus;
  }
  // «👑 Зорка ГУЛЯЙ!» (привёл 3+ друзей) и «🌟 Бадди ГУЛЯЙ!» (волонтёр-помощник) — бонус в ленте города
  if (invitedCountOf(u.telegramId) >= 3) s += 2;
  if (u.isBuddy) s += 3;

  // Равные шансы: кого и так много зовут — чуть ниже, новичкам первых дней — чуть выше
  s -= Math.min(3, (ctx.likesIn.get(u.telegramId) || 0) / 10);
  const created = u.createdAt ? new Date(u.createdAt).getTime() : 0;
  if (created && now - created < 3 * DAY) s += 2;

  // Уже видел(а) — заметно ниже, чтобы в 300 лучших попадали новые лица. Через неделю человек возвращается на своё место
  const viewed = ctx.seen.get(u.telegramId);
  if (viewed && now - viewed.at < 7 * DAY) {
    const ago = now - viewed.at;
    s -= (ago < DAY ? 15 : ago < 3 * DAY ? 10 : 5) + Math.min(5, viewed.count - 1);
  }

  if (flags?.likedMe) s += 2;
  if (flags?.iLiked) s -= 10; // уже позвал(а) — ждёт ответа, вниз

  return s + jitter(ctx.viewerId, u.telegramId, ctx.dayKey) * 2;
}

const FRESH_AFTER = 3 * DAY;

// Три очереди в порядке рейтинга. На каждом шаге выбираем группу,
// которая больше всего отстаёт от своей доли. Остатки от округления
// переносятся между страницами, а первые места витрины идут в общий зачёт.
function proportionalFeed<T extends { u: { gender?: string }; quiet?: boolean }>(
  showcase: T[], fresh: T[], recent: T[]
): T[] {
  const group = (x: T) => x.u.gender === 'male' ? 0 : x.u.gender === 'female' ? 1 : 2;
  const result: T[] = [];
  for (const quiet of [false, true]) {
    const tiers = [
      quiet ? [] : showcase,
      fresh.filter(x => !!x.quiet === quiet),
      recent.filter(x => !!x.quiet === quiet)
    ];
    const weights = [0, 0, 0];
    for (const tier of tiers) for (const x of tier) weights[group(x)]++;
    const total = weights[0] + weights[1] + weights[2];
    const balance = [0, 0, 0];
    for (const tier of tiers) {
      const queues: number[][] = [[], [], []];
      tier.forEach((item, index) => queues[group(item)].push(index));
      const cursor = [0, 0, 0];
      // Если в свежих анкетах группа закончилась, делим места между оставшимися.
      // Дефицит не переносим в просмотренные, иначе они начнутся длинной серией.
      const isShowcase = tier === tiers[0];
      let activeWeight = total;
      if (!isShowcase) {
        for (let g = 0; g < 3; g++) if (!queues[g].length) activeWeight -= weights[g];
        if (tier === tiers[2] || activeWeight !== total) balance.fill(0);
      }
      for (let i = 0; i < tier.length; i++) {
        let pick = -1;
        for (let g = 0; g < 3; g++) {
          const next = queues[g][cursor[g]];
          if (isShowcase || next !== undefined) balance[g] += weights[g];
          if (next === undefined) continue;
          if (pick < 0 || balance[g] > balance[pick] ||
              (balance[g] === balance[pick] && next < queues[pick][cursor[pick]])) {
            pick = g;
          }
        }
        result.push(tier[queues[pick][cursor[pick]++]]);
        balance[pick] -= activeWeight;
        if (!isShowcase && cursor[pick] === queues[pick].length) {
          activeWeight -= weights[pick];
          balance.fill(0);
        }
      }
    }
  }
  return result;
}

/**
 * Порядок в ленте:
 * 1) Гибридная витрина: первые 5 непросмотренных карточек берём строго из лучших полных пластырей (все 3 закладки),
 * 2) Остальные непросмотренные за последние 3 дня по очкам (где работает лесенка +16 / +14 / +8 / +5),
 * 3) Уже виденные за последние 3 дня — давно и редко виденные раньше.
 */
export function orderForFeed<T extends { u: any; score: number; quiet?: boolean }>(
  list: T[],
  ctx: RankContext,
  now = Date.now()
): T[] {
  const viewed = (x: T) => {
    const v = ctx.seen.get(x.u.telegramId);
    return v && now - v.at < FRESH_AFTER ? v : null;
  };

  const fresh: T[] = [];
  const seenRecent: T[] = [];
  for (const item of list) {
    if (viewed(item)) seenRecent.push(item);
    else fresh.push(item);
  }

  fresh.sort((a, b) => Number(Boolean(a.quiet)) - Number(Boolean(b.quiet)) || b.score - a.score);
  seenRecent.sort((a, b) => {
    const qDiff = Number(Boolean(a.quiet)) - Number(Boolean(b.quiet));
    if (qDiff !== 0) return qDiff;
    const va = viewed(a)!;
    const vb = viewed(b)!;
    if (va.count !== vb.count) return va.count - vb.count;
    if (va.at !== vb.at) return va.at - vb.at;
    return b.score - a.score;
  });

  if (ctx.plasterOpen === false || fresh.length === 0) {
    return proportionalFeed([], fresh, seenRecent);
  }

  const showcase: T[] = [];
  const restFresh: T[] = [];
  for (const item of fresh) {
    if (
      showcase.length < SHOWCASE_FULL_PLASTER_COUNT &&
      !item.quiet &&
      assessPlaster(item.u.anyaPlaster).isFull
    ) {
      showcase.push(item);
    } else {
      restFresh.push(item);
    }
  }

  return proportionalFeed(showcase, restFresh, seenRecent);
}

// «Почему показан»: общие планы и сходки (общие интересы карточка подсвечивает сама)
export const whyShown = (id: number, ctx: RankContext): string[] => {
  const out: string[] = [];
  if (ctx.sameEvent.has(id)) out.push(T.sameEvent);
  const plans = ctx.sharedPlans.get(id) || [];
  if (plans.length) out.push(T.samePlans(plans.slice(0, 2).map((p) => p.name).join(', ')));
  return out;
};

// Общие «Хочу сходить» ключами — нажать на строку «Тоже хочет» и увидеть, кто ещё хочет того же
export const sharedKinds = (id: number, ctx: RankContext) => ctx.sharedPlans.get(id) || [];

/**
 * Данные для очков одним заходом: мои планы и сходки, планы и сходки кандидатов, сколько их зовут
 */
export async function buildRankContext(me: any, candidateIds: number[], peopleFeed = false): Promise<RankContext> {
  const viewerId = me.telegramId;
  const myWishes = await Wish.find({ telegramId: viewerId, status: { $in: ['active', 'matched'] } }, { kind: 1, sport: 1 }).lean();
  const myKinds = [...new Set(myWishes.map((w) => w.kind))];
  // «Своё» совпадает только с тем же текстом
  const myCustom = new Set(myWishes.filter((w) => w.kind === CUSTOM_WISH).map((w) => w.sport));

  const sharedPlans = new Map<number, { kind: string; sport?: string; name: string }[]>();
  if (myKinds.length) {
    const templates = await EventTemplate.find({ key: { $in: myKinds } }, { key: 1, name: 1 }).lean();
    const nameOf = new Map(templates.map((t: any) => [t.key, t.name]));
    const theirs = await Wish.find({ kind: { $in: myKinds }, status: { $in: ['active', 'matched'] }, telegramId: { $in: candidateIds } }, { telegramId: 1, kind: 1, sport: 1 }).lean();
    for (const w of theirs) {
      const custom = w.kind === CUSTOM_WISH;
      if (custom && !myCustom.has(w.sport)) continue;
      const list = sharedPlans.get(w.telegramId) || [];
      if (list.some((p) => p.kind === w.kind && (!custom || p.sport === w.sport))) continue;
      const name = custom ? (w.sport || '').replace(/^./, (c: string) => c.toUpperCase()) : nameOf.get(w.kind) || w.kind;
      sharedPlans.set(w.telegramId, [...list, { kind: w.kind, ...(custom ? { sport: w.sport } : {}), name }]);
    }
  }

  const sameEvent = new Set<number>();
  const myEvents = await Event.find({ isActive: true, dateTime: { $gt: new Date() }, 'participants.telegramId': viewerId }, { participants: 1 }).lean();
  for (const ev of myEvents) for (const p of ev.participants) if (p.telegramId !== viewerId) sameEvent.add(p.telegramId);

  const likesIn = new Map<number, number>();
  const counts = await Reaction.aggregate([{ $match: { type: 'like', toTelegramId: { $in: candidateIds } } }, { $group: { _id: '$toTelegramId', n: { $sum: 1 } } }]);
  for (const c of counts) likesIn.set(c._id, c.n);

  const seen = new Map<number, { count: number; at: number }>();
  for (const r of await PeopleSeen.find({ viewerId, userId: { $in: candidateIds } }, { userId: 1, count: 1, lastSeenAt: 1 }).lean()) {
    seen.set(r.userId, { count: r.count, at: new Date(r.lastSeenAt).getTime() });
  }

  const coords = realPoint(me);
  const myGoals = new Set<string>((me.goals?.length ? me.goals : me.goal ? [me.goal] : []).filter((g: string) => g !== 'other'));
  const dayKey = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10); // день по Минску

  return {
    viewerId,
    myGoals,
    myCoords: coords,
    myGoesWith: me.goesWith,
    myAge: Number(me.age) || undefined,
    sharedPlans,
    sameEvent,
    likesIn,
    seen,
    dayKey,
    plasterOpen: anyaPlasterOpenFor(viewerId),
    peopleMatchProfile: peopleFeed ? {
      questionnaire: me.questionnaire, openToSerious: me.openToSerious, openToCasual: me.openToCasual
    } : undefined
  };
}
