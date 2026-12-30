import { telegramFetch } from './i18n/telegram';
import { wishWindowCounts } from './wishCounts';
import { Express, Response } from 'express';
import mongoose from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Wish, WishGroup, IWish, IWishGroup, WISH_WINDOWS, WishWindow, WISH_COMFORTS, WishComfort } from './models/Wish';
import { EventTemplate, IEventTemplate, CUSTOM_TEMPLATE_KEY } from './models/EventTemplate';
import { Event, IEvent } from './models/Event';
import { Place } from './models/Place';
import { User } from './models/User';
import { escapeHtml, markCannotMessage } from './utils/telegramNotify';
import { meetupCreatePath } from './eventTemplates';
import { formatWhen } from './eventNotify';
import { WISH_TEXTS as T } from './texts';
import { checkStopWords } from './stopWords';
import { audienceUsersQuery } from './eventAudience';
import { theirPreferencesAllow } from './preferences';
import { legalVisibleQuery } from './legal';
import { reportStopWords, BANNED_ERROR } from './moderation';
import { getMeetupStats } from './meetupStats';
import { arePointsWithinMeters, cityStatusForUser, userAnchorLngLat } from './utils/cityScope';

/**
 * «Хочу сходить»: желания без обязательств, группы совпадений и сообщения бота.
 * Совпадение: один вид (и вид спорта) + пересекающееся время + одно место или «где угодно».
 * Сообщения — только днём (10:00–22:00 по Минску), о совпадениях не чаще раза в день
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINSK = 3 * HOUR; // Минск: UTC+3 круглый год
const MAX_ACTIVE = 5;
const REMIND_AFTER = DAY;
const matchThreshold = () => Math.max(2, Number(process.env.MATCH_THRESHOLD) || 2);
// Сколько человек в группе, чтобы бот сам предложил время и место (proposals.ts); приложение показывает «вас 2 из 3»
export const proposeAt = () => Math.max(2, Number(process.env.PROPOSE_AT) || 3);

/* ---------- Время по Минску ---------- */

const minskMidnight = (now: Date, addDays = 0) => {
  const m = new Date(now.getTime() + MINSK);
  return Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), m.getUTCDate() + addDays) - MINSK;
};
const minskDow = (now: Date) => new Date(now.getTime() + MINSK).getUTCDay(); // 0 — воскресенье
const minskHour = (now: Date) => new Date(now.getTime() + MINSK).getUTCHours();
const isDaytime = (now = new Date()) => minskHour(now) >= 10 && minskHour(now) < 22;

// Окно времени желания: сегодня, завтра, ближайшие выходные, ближайшие 7 дней
export function wishWindow(w: WishWindow, now = new Date()): [Date, Date] {
  const today = minskMidnight(now);
  if (w === 'today') return [now, new Date(today + DAY - 1)];
  if (w === 'tomorrow') return [new Date(today + DAY), new Date(today + 2 * DAY - 1)];
  if (w === 'weekend') {
    const dow = minskDow(now);
    if (dow === 6) return [now, new Date(today + 2 * DAY - 1)];
    if (dow === 0) return [now, new Date(today + DAY - 1)];
    const saturday = today + (6 - dow) * DAY;
    return [new Date(saturday), new Date(saturday + 2 * DAY - 1)];
  }
  return [now, new Date(now.getTime() + 7 * DAY)];
}

// Какое быстрое время подставить в форму «Соберу я»: первое, что попадает в общее окно группы
const QUICK_SLOTS: { id: 'today' | 'tomorrow' | 'saturday' | 'sunday'; at: (now: Date) => number }[] = [
  { id: 'today', at: (now) => minskMidnight(now) + 19 * HOUR },
  { id: 'tomorrow', at: (now) => minskMidnight(now, 1) + 19 * HOUR },
  { id: 'saturday', at: (now) => minskMidnight(now, (6 - minskDow(now) + 7) % 7) + 14 * HOUR },
  { id: 'sunday', at: (now) => minskMidnight(now, (7 - minskDow(now)) % 7) + 14 * HOUR }
];
const whenForGroup = (g: { windowStart: Date; windowEnd: Date }, now = new Date()) => slotForGroup(g, 1, now)?.id;

// Варианты времени для предложения бота: вечера ближайших дней и выходные днём,
// не раньше чем через leadHours и внутри общего окна группы. Не больше max вариантов
export const proposalSlots = (g: { windowStart: Date; windowEnd: Date }, leadHours: number, max = 3, now = new Date()) => {
  const dow = minskDow(now);
  const candidates = [
    ...[0, 1, 2, 3].map((d) => minskMidnight(now, d) + 19 * HOUR),
    minskMidnight(now, (6 - dow + 7) % 7) + 14 * HOUR,
    minskMidnight(now, (7 - dow) % 7) + 14 * HOUR,
    minskMidnight(now, ((6 - dow + 7) % 7) + 7) + 14 * HOUR
  ];
  return [...new Set(candidates)]
    .filter((t) => t > now.getTime() + leadHours * HOUR && t >= g.windowStart.getTime() && t <= g.windowEnd.getTime())
    .sort((a, b) => a - b)
    .slice(0, max)
    .map((t) => new Date(t));
};

// Окно группы заканчивается сегодня (кто-то хотел «сегодня») — тогда можно предлагать и сегодняшний вечер
export const endsToday = (g: { windowEnd: Date }, now = new Date()) => g.windowEnd.getTime() < minskMidnight(now, 1);
// Предложение бота — не раньше чем через 20 часов (почти сутки), если только люди не хотели «сегодня» — тогда через 4 часа
export const proposalLead = (g: { windowEnd: Date }, now = new Date()) => (endsToday(g, now) ? 4 : 20);
// В общем окне группы должно остаться время, которое бот сможет предложить. Иначе один «сегодня» сжимает окно
// группы из 15 человек до пары часов, и она истекает раньше, чем бот успел кому-то написать
const usableWindow = (start: Date, end: Date, now = new Date()) =>
  proposalSlots({ windowStart: start, windowEnd: end }, proposalLead({ windowEnd: end }, now), 1, now).length > 0;

// Первое быстрое время в общем окне группы, не раньше чем через leadHours
export const slotForGroup = (g: { windowStart: Date; windowEnd: Date }, leadHours = 1, now = new Date()) => {
  const slot = QUICK_SLOTS.find((s) => {
    const t = s.at(now);
    return t > now.getTime() + leadHours * HOUR && t >= g.windowStart.getTime() && t <= g.windowEnd.getTime();
  });
  return slot ? { id: slot.id, date: new Date(slot.at(now)) } : null;
};

/* ---------- Виды желаний = шаблоны с фразой ---------- */

interface WishKind {
  tpl: IEventTemplate;
  subField?: { key: string; token?: string; options: { value: string; label: string }[] }; // вид спорта
}

async function loadKind(kind: string): Promise<WishKind | null> {
  if (!/^[a-z0-9_]{1,30}$/.test(kind) || kind === CUSTOM_TEMPLATE_KEY) return null;
  const tpl = await EventTemplate.findOne({ key: kind, active: true, wishPhrase: { $nin: ['', null] } });
  if (!tpl) return null;
  const f = (tpl.fields || []).find((x) => x.type === 'select' && x.required);
  return { tpl, subField: f ? { key: f.key, token: f.token, options: (f.options || []).filter((o) => o.value !== 'other') } : undefined };
}

// «в кино», «поиграть в настольный теннис»
const phraseOf = (k: WishKind, sport?: string) => {
  let phrase = k.tpl.wishPhrase;
  const opt = k.subField?.options.find((o) => o.value === sport);
  if (k.subField?.token) phrase = phrase.replace(`{${k.subField.token}}`, opt ? opt.label.toLowerCase() : '').trim();
  return phrase;
};

/**
 * «Своё» желание: kind = custom, а текст лежит в sport — так совпадения работают как с видом спорта.
 * Приводим к одному виду, чтобы «Караоке!» и «в караоке» совпали
 */
export const CUSTOM_WISH = CUSTOM_TEMPLATE_KEY;
export const normalizeCustomWish = (text: unknown) =>
  String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:сходить|пойти|поиграть|хочу|в|во|на|по)\s+/, '')
    .replace(/^(?:в|во|на|по)\s+/, '')
    .slice(0, 40)
    .trim();

export async function phraseFor(kind: string, sport?: string) {
  if (kind === CUSTOM_WISH) return sport || 'своё';
  const k = await loadKind(kind);
  return k ? phraseOf(k, sport) : kind;
}

/* ---------- Совпадения ---------- */

const overlaps = (a: { windowStart: Date; windowEnd: Date }, b: { windowStart: Date; windowEnd: Date }) =>
  a.windowStart < b.windowEnd && b.windowStart < a.windowEnd;
const placeOk = (a?: string | null, b?: string | null) => !a || !b || a === b;

// Новое (или ещё не совпавшее) желание: в открытую группу или в новую, если набрался порог
export async function tryMatch(wish: IWish): Promise<boolean> {
  if (wish.status !== 'active') return false;
  const sport = wish.sport || null;
  const me = await User.findOne({ telegramId: wish.telegramId }, { cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }).lean();
  const myAnchor = userAnchorLngLat(me);

  const groups = await WishGroup.find({ status: 'open', kind: wish.kind, sport, windowEnd: { $gt: new Date() } }).sort({ createdAt: 1 });
  for (const g of groups) {
    if (!overlaps(g, wish) || !placeOk(g.placeId, wish.placeId)) continue;
    if (!usableWindow(new Date(Math.max(g.windowStart.getTime(), wish.windowStart.getTime())), new Date(Math.min(g.windowEnd.getTime(), wish.windowEnd.getTime())))) continue;
    if (await Wish.exists({ groupId: g._id, telegramId: wish.telegramId, status: { $in: ['matched', 'fulfilled'] } })) continue;
    const sampleMember = await Wish.findOne({ groupId: g._id, status: { $in: ['matched', 'fulfilled'] } }, { telegramId: 1 }).lean();
    if (sampleMember) {
      const sampleUser = await User.findOne({ telegramId: sampleMember.telegramId }, { cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }).lean();
      if (!arePointsWithinMeters(myAnchor, userAnchorLngLat(sampleUser))) continue;
    }
    await joinGroup(g, [wish]);
    return true;
  }

  const rawCands = await Wish.find({
    status: 'active',
    kind: wish.kind,
    sport,
    telegramId: { $ne: wish.telegramId },
    windowStart: { $lt: wish.windowEnd },
    windowEnd: { $gt: wish.windowStart }
  }).sort({ createdAt: 1 });
  const candUsers = rawCands.length
    ? await User.find({ telegramId: { $in: [...new Set(rawCands.map((c) => c.telegramId))] } }, { telegramId: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }).lean()
    : [];
  const anchorByUser = new Map(candUsers.map((u) => [u.telegramId, userAnchorLngLat(u)]));
  const cands = rawCands.filter((c) => arePointsWithinMeters(myAnchor, anchorByUser.get(c.telegramId)));

  // Место: у нового указано — только с ним или «где угодно»; не указано — самое частое место среди остальных
  let place = wish.placeId || null;
  if (!place) {
    const counts = new Map<string, number>();
    cands.forEach((c) => c.placeId && counts.set(c.placeId, (counts.get(c.placeId) || 0) + 1));
    place = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  }

  const members: IWish[] = [wish];
  const users = new Set([wish.telegramId]);
  let start = wish.windowStart;
  let end = wish.windowEnd;
  for (const c of cands) {
    if (users.has(c.telegramId) || !placeOk(place, c.placeId)) continue;
    if (!(c.windowStart < end && start < c.windowEnd)) continue;
    const nextStart = new Date(Math.max(start.getTime(), c.windowStart.getTime()));
    const nextEnd = new Date(Math.min(end.getTime(), c.windowEnd.getTime()));
    if (!usableWindow(nextStart, nextEnd)) continue;
    members.push(c);
    users.add(c.telegramId);
    start = nextStart;
    end = nextEnd;
  }
  if (users.size < matchThreshold()) return false;

  const group = await WishGroup.create({ kind: wish.kind, sport: wish.sport, placeId: place || undefined, windowStart: start, windowEnd: end });
  await joinGroup(group, members);
  return true;
}

async function joinGroup(g: IWishGroup, members: IWish[]) {
  for (const w of members) {
    g.windowStart = new Date(Math.max(g.windowStart.getTime(), w.windowStart.getTime()));
    g.windowEnd = new Date(Math.min(g.windowEnd.getTime(), w.windowEnd.getTime()));
    if (w.placeId && !g.placeId) g.placeId = w.placeId;
  }
  await g.save();
  await Wish.updateMany(
    { _id: { $in: members.map((m) => m._id) } },
    { $set: { groupId: g._id, status: 'matched', matchedAt: new Date(), pending: 'match' } }
  );
}

export const groupSize = (groupId: unknown) => Wish.countDocuments({ groupId, status: { $in: ['matched', 'fulfilled'] } });

/* ---------- Создание и отмена ---------- */

// После совпадения: модуль предложений проверяет, не пора ли сразу предложить время и место
// (подключается из proposals.ts, чтобы не было круговых импортов)
let afterMatch: ((groupId: unknown) => Promise<void>) | null = null;
export const setAfterMatch = (fn: (groupId: unknown) => Promise<void>) => {
  afterMatch = fn;
};

export async function createWish(
  telegramId: number,
  input: { kind?: unknown; sport?: unknown; timeWindow?: unknown; placeId?: unknown; comfort?: unknown },
  source: 'app' | 'link'
): Promise<{ wish?: IWish; sameCount?: number; error?: string; atLimit?: boolean }> {
  const isCustom = String(input.kind || '') === CUSTOM_WISH;
  const k = isCustom ? null : await loadKind(String(input.kind || ''));
  if (!k && !isCustom) return { error: T.badKind };
  const timeWindow = String(input.timeWindow || '') as WishWindow;
  if (!WISH_WINDOWS.includes(timeWindow)) return { error: T.badKind };
  let sport: string | undefined;
  if (isCustom) {
    sport = normalizeCustomWish(input.sport);
    if (sport.replace(/[^a-zа-я]/g, '').length < 2) return { error: T.badCustom };
    // Свой текст — та же проверка на митинги и политику, что у сходок
    const stop = checkStopWords(sport);
    if (stop) {
      await reportStopWords(stop, 'wish', telegramId, [sport]);
      if (stop.level === 'ban') return { error: BANNED_ERROR };
    }
  } else if (k!.subField) {
    const subField = k!.subField;
    sport = String(input.sport || '');
    if (!subField.options.some((o) => o.value === sport)) return { error: T.badKind };
  }
  const kindKey = isCustom ? CUSTOM_WISH : k!.tpl.key;
  let placeId: string | undefined;
  if (input.placeId && mongoose.Types.ObjectId.isValid(String(input.placeId)) && (await Place.exists({ _id: String(input.placeId) }))) placeId = String(input.placeId);

  const now = new Date();
  const live = { telegramId, status: { $in: ['active', 'matched'] }, windowEnd: { $gt: now } };
  if (await Wish.exists({ ...live, kind: kindKey, sport: sport || null, timeWindow, placeId: placeId || null })) return { error: T.duplicate };
  if ((await Wish.countDocuments(live)) >= MAX_ACTIVE) return { error: T.tooMany(MAX_ACTIVE), atLimit: true };

  const [windowStart, windowEnd] = wishWindow(timeWindow, now);
  const comfortVal = WISH_COMFORTS.includes(String(input.comfort || '') as WishComfort)
    ? (String(input.comfort) as WishComfort)
    : undefined;
  const wish = await Wish.create({
    telegramId,
    kind: kindKey,
    sport,
    timeWindow,
    windowStart,
    windowEnd,
    placeId,
    ...(comfortVal ? { comfort: comfortVal } : {}),
    source
  });

  // Сколько ещё людей рядом хотят того же (для подтверждения в приложении)
  const meForCount = await User.findOne({ telegramId }, { cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }).lean();
  const myAnchor = userAnchorLngLat(meForCount);
  const others = await Wish.find({
    telegramId: { $ne: telegramId },
    kind: wish.kind,
    sport: sport || null,
    status: { $in: ['active', 'matched'] },
    windowStart: { $lt: windowEnd },
    windowEnd: { $gt: windowStart }
  }).lean();
  const otherUsers = others.length
    ? await User.find({ telegramId: { $in: [...new Set(others.map((o) => o.telegramId))] } }, { telegramId: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }).lean()
    : [];
  const otherAnchors = new Map(otherUsers.map((u) => [u.telegramId, userAnchorLngLat(u)]));
  const sameCount = new Set(
    others.filter((o) => placeOk(o.placeId, placeId) && arePointsWithinMeters(myAnchor, otherAnchors.get(o.telegramId))).map((o) => o.telegramId)
  ).size;

  if (await tryMatch(wish)) {
    const matched = await Wish.findById(wish._id);
    if (matched?.groupId && afterMatch) await afterMatch(matched.groupId).catch(() => {});
    sendPending().catch(() => {});
  }
  return { wish: (await Wish.findById(wish._id)) || wish, sameCount };
}

// Кто-то собрал сходку по ссылке «Соберу я»: группа исполнена, остальным — «Сходку собрали»
export async function onMeetupFromWish(groupId: unknown, event: IEvent, creatorId: number) {
  if (!groupId || !mongoose.Types.ObjectId.isValid(String(groupId))) return;
  const group = await WishGroup.findOneAndUpdate({ _id: String(groupId), status: 'open' }, { $set: { status: 'fulfilled', meetupId: String(event._id) } });
  if (!group) return;
  const meetupId = String(event._id);
  await Wish.updateMany({ groupId: group._id, telegramId: creatorId, status: 'matched' }, { $set: { status: 'fulfilled', meetupId, pending: null } });
  await Wish.updateMany({ groupId: group._id, telegramId: { $ne: creatorId }, status: 'matched' }, { $set: { meetupId, pending: 'built' } });
  sendPending().catch(() => {});
}

/**
 * Сходку собрали из шторки «Тоже хотят»: пишем тем, у кого такое же желание и время сходки попадает в их окно.
 * Группу, из которой собирали, не трогаем — ей пишет onMeetupFromWish
 */
export async function notifyWishersOfMeetup(event: IEvent, skipGroupId?: unknown, skipIds: number[] = []) {
  // «Своя идея» — у всех разное, по шаблону совпадений нет
  if (!event.templateId || event.templateId === CUSTOM_WISH) return;
  const wishes = await Wish.find({
    kind: event.templateId,
    status: { $in: ['active', 'matched'] },
    telegramId: { $nin: [event.creator.telegramId, ...skipIds] },
    windowStart: { $lte: event.dateTime },
    windowEnd: { $gte: event.dateTime },
    $or: [{ notifyNewSince: { $exists: false } }, { notifyNewSince: { $gte: event.createdAt } }],
    ...(skipGroupId && mongoose.Types.ObjectId.isValid(String(skipGroupId)) ? { groupId: { $ne: new mongoose.Types.ObjectId(String(skipGroupId)) } } : {})
  }).limit(50).lean();
  // Только тем, кому сходка подходит по полу, возрасту и городу/радиусу 35 км
  const evCoords = event.location?.coordinates as [number, number] | undefined;
  const candUsers = await User.find(
    { telegramId: { $in: wishes.map((w) => w.telegramId) }, ...audienceUsersQuery(event) },
    { telegramId: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }
  ).lean();
  const fit = new Set(
    candUsers
      .filter((u) => !evCoords || evCoords.length < 2 || arePointsWithinMeters(userAnchorLngLat(u), evCoords))
      .map((u) => u.telegramId)
  );
  const ids = [...new Set(wishes.map((w) => w.telegramId))].filter((id) => fit.has(id)).slice(0, 30);
  if (!ids.length) return;
  const what = escapeHtml(await phraseFor(event.templateId));
  const html = T.kindMeetup(what, escapeHtml(event.title), formatWhen(event.dateTime), escapeHtml(event.locationName));
  for (const id of ids) {
    await sendWithButtons(id, html, [[{ text: T.kindMeetupBtn, path: `?event=${event._id}` }]]);
    await new Promise((r) => setTimeout(r, 60));
  }
}

// Сколько человек можно позвать в компанию за одну сходку
export const INVITE_MAX = 10;

/**
 * «Позвать в компанию» из «Тоже хотят»: личное приглашение от организатора.
 * Только тем, у кого есть желание «Хочу сходить» (они сами согласились, что их зовут), кто не заблокировал и подходит по полу и возрасту
 */
export async function inviteToMeetup(event: IEvent, ids: number[], inviter: any) {
  const myId = event.creator.telegramId;
  const wishers = new Set((await Wish.find({ telegramId: { $in: ids }, status: { $in: ['active', 'matched'] } }, { telegramId: 1 }).lean()).map((w) => w.telegramId));
  const fit = await User.find(
    {
      telegramId: { $in: [...wishers].filter((id) => id !== myId && !(inviter?.blockedUsers || []).includes(id)) },
      blockedUsers: { $ne: myId },
      isBanned: { $ne: true },
      ...audienceUsersQuery(event),
      $and: theirPreferencesAllow(inviter) // не зовём тех, кто не хочет общаться с моим полом или возрастом
    },
    { telegramId: 1 }
  ).lean();
  if (!fit.length) return;
  const html = T.invite(escapeHtml(inviter?.firstName || event.creator.name || 'Кто-то'), escapeHtml(event.title), formatWhen(event.dateTime), escapeHtml(event.locationName));
  for (const u of fit) {
    await sendWithButtons(u.telegramId, html, [[{ text: T.inviteBtn, path: `?event=${event._id}` }]]);
    await new Promise((r) => setTimeout(r, 60));
  }
}

/* ---------- Сообщения бота ---------- */

export type Btn = { text: string; path?: string; data?: string; url?: string };

export async function sendWithButtons(chatId: number, html: string, rows: Btn[][]) {
  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
  const keyboard = rows
    .map((row) =>
      row
        .filter((b) => b.data || b.url || appUrl)
        .map((b) => (b.data ? { text: b.text, callback_data: b.data } : b.url ? { text: b.text, url: b.url } : { text: b.text, web_app: { url: `${appUrl}/${b.path || ''}` } }))
    )
    .filter((row) => row.length);
  const res = await telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: keyboard } })
  }).catch(() => null);
  if (res?.status === 403) markCannotMessage(chatId);
  return Boolean(res?.ok);
}

// «Соберу я»: форма с шаблоном, временем, местом и видом спорта; wish — чтобы после публикации написать остальным
export const buildPath = (g: IWishGroup) => {
  const base = meetupCreatePath({ template: g.kind, when: whenForGroup(g), placeId: g.placeId });
  return `${base}&wish=${g._id}${g.sport ? `&opt=${encodeURIComponent(g.sport)}` : ''}`;
};

const callAnswer = (id: string, text = '') =>
  telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: id, text })
  }).catch(() => {});

let sending = false;
export async function sendPending() {
  if (sending || !process.env.TELEGRAM_BOT_TOKEN || !isDaytime()) return;
  sending = true;
  try {
    const now = new Date();
    const today = new Date(minskMidnight(now));

    // 1. Совпадения: одно сообщение на человека в день, несколько желаний — вместе
    const pendingMatch = await Wish.find({ pending: 'match', status: 'matched' });
    const byUser = new Map<number, IWish[]>();
    pendingMatch.forEach((w) => byUser.set(w.telegramId, [...(byUser.get(w.telegramId) || []), w]));
    for (const [telegramId, wishes] of byUser) {
      if (await Wish.exists({ telegramId, notifiedAt: { $gte: today } })) continue; // уже писали сегодня — завтра утром
      const items = [];
      for (const w of wishes) {
        const g = await WishGroup.findById(w.groupId);
        if (g?.status === 'open' && (g.proposal || g.askPlaceAt)) {
          // У группы уже есть предложение бота (или бот спрашивает место) — пришлём его, а не «соберите сами»
          const next = g.proposal ? 'proposal' : 'askplace';
          await Wish.updateOne({ _id: w._id }, { $set: { pending: next } });
          w.pending = next;
          continue;
        }
        if (!g || g.status !== 'open') continue;
        items.push({ w, g, n: await groupSize(g._id), what: await phraseFor(w.kind, w.sport), when: T.when[w.timeWindow] });
      }
      if (!items.length) {
        await Wish.updateMany({ _id: { $in: wishes.filter((w) => w.pending === 'match').map((w) => w._id) } }, { $set: { pending: null } });
        continue;
      }
      const html =
        items.length === 1
          ? T.matchOne(items[0].n, items[0].what, items[0].when)
          : [T.matchManyTitle, '', ...items.map((i) => T.matchManyLine(i.n, i.what, i.when)), '', T.matchManyEnd].join('\n');
      // Каждая кнопка на своей строке, чтобы текст не обрезался
      const rows: Btn[][] = items.flatMap((i) => [
        [{ text: items.length === 1 ? T.buildBtn : T.buildBtnFor(i.what), path: buildPath(i.g) }],
        [{ text: items.length === 1 ? T.whoBtn : T.whoBtnFor(i.what), path: `?wishGroup=${i.g._id}` }],
        [{ text: T.waitBtn, data: `wsh:wait:${i.w._id}` }],
        [{ text: T.cancelBtn, data: `wsh:cancel:${i.w._id}` }]
      ]);
      await sendWithButtons(telegramId, html, rows);
      await Wish.updateMany({ _id: { $in: wishes.filter((w) => w.pending === 'match').map((w) => w._id) } }, { $set: { pending: null, notifiedAt: now } });
    }

    // 2. «Сходку собрали»
    for (const w of await Wish.find({ pending: 'built' })) {
      const ev = w.meetupId && mongoose.Types.ObjectId.isValid(w.meetupId) ? await Event.findById(w.meetupId) : null;
      if (ev && ev.isActive && +ev.dateTime > Date.now()) {
        await sendWithButtons(w.telegramId, T.built(escapeHtml(ev.title), formatWhen(ev.dateTime), escapeHtml(ev.locationName)), [
          [{ text: T.builtBtn, path: `?event=${ev._id}` }]
        ]);
      }
      w.pending = null;
      await w.save();
    }

    // 3. Через сутки никто не собрал, а время ещё есть — одно напоминание
    const stale = await WishGroup.find({ status: 'open', proposal: { $exists: false }, askPlaceAt: { $exists: false }, reminderSentAt: { $exists: false }, createdAt: { $lte: new Date(now.getTime() - REMIND_AFTER) }, windowEnd: { $gt: now } });
    for (const g of stale) {
      g.reminderSentAt = now;
      await g.save();
      for (const w of await Wish.find({ groupId: g._id, status: 'matched' })) {
        await sendWithButtons(w.telegramId, T.reminder(await phraseFor(w.kind, w.sport), T.when[w.timeWindow]), [
          [{ text: T.buildBtn, path: buildPath(g) }],
          [{ text: T.whoBtn, path: `?wishGroup=${g._id}` }]
        ]);
      }
    }
  } finally {
    sending = false;
  }
}

// Прошло время — желания и группы сами исчезают; ещё не совпавшие пробуем свести снова
async function housekeeping() {
  const now = new Date();
  await Wish.updateMany({ status: { $in: ['active', 'matched'] }, windowEnd: { $lte: now } }, { $set: { status: 'expired', pending: null } });
  await WishGroup.updateMany({ status: 'open', windowEnd: { $lte: now } }, { $set: { status: 'expired' } });
  // Группа истекла без сходки, а желание ещё живо («на неделе») — возвращаем его в поиск, иначе оно так и висит «совпавшим»
  const stuck = await Wish.find({ status: 'matched', windowEnd: { $gt: now } }, { groupId: 1 }).lean();
  const dead = await WishGroup.find({ _id: { $in: stuck.map((w) => w.groupId) }, status: 'expired', meetupId: { $exists: false } }, { _id: 1 }).lean();
  if (dead.length) {
    await Wish.updateMany(
      { status: 'matched', windowEnd: { $gt: now }, groupId: { $in: dead.map((g) => g._id) } },
      { $set: { status: 'active', pending: null }, $unset: { groupId: 1, matchedAt: 1 } }
    );
  }
  for (const w of await Wish.find({ status: 'active' }).sort({ createdAt: 1 })) await tryMatch(w);
}

export function startWishLoop() {
  const tick = () => sendPending().catch((err) => console.warn('⚠️ «Хочу сходить», отправка:', err?.message || err));
  const hourly = () => housekeeping().then(tick).catch((err) => console.warn('⚠️ «Хочу сходить», проверка:', err?.message || err));
  setTimeout(hourly, 2 * 60 * 1000);
  setInterval(tick, 5 * 60 * 1000);
  setInterval(hourly, HOUR);
}

/* ---------- Кнопки и ссылка из поста ---------- */

export async function handleWishCallback(query: any): Promise<boolean> {
  const data: string = query.data || '';
  if (!data.startsWith('wsh:') && !data.startsWith('wshc:')) return false;
  const fromId: number = query.from?.id;

  if (data.startsWith('wshc:')) {
    // ✅ Хочу! — из ссылки wish_…
    const [, kind, sport, timeWindow] = data.split(':');
    const res = await createWish(fromId, { kind, sport: sport === '-' ? undefined : sport, timeWindow }, 'link');
    callAnswer(query.id, res.error || '');
    if (res.wish) {
      const lines = [T.created];
      if (res.sameCount) lines.push('', T.sameCount(res.sameCount));
      await sendWithButtons(query.message.chat.id, lines.join('\n'), [[{ text: T.openApp, path: '?tab=events' }]]);
    }
    return true;
  }

  const [, action, id] = data.split(':');
  const wish = mongoose.Types.ObjectId.isValid(id) ? await Wish.findOne({ _id: id, telegramId: fromId }) : null;
  if (!wish) return callAnswer(query.id), true;
  if (action === 'cancel') {
    wish.status = 'cancelled';
    wish.pending = null;
    await wish.save();
    callAnswer(query.id, T.cancelOk);
  } else callAnswer(query.id, T.waitOk);
  return true;
}

// /start wish_cinema_weekend или wish_sport_tabletennis_weekend
export async function handleWishStart(chatId: number, param: string) {
  const parts = param.split('_');
  const timeWindow = parts.pop() as WishWindow;
  const [kind, sport] = parts;
  const k = kind ? await loadKind(kind) : null;
  const sportOk = !k?.subField || k.subField.options.some((o) => o.value === sport);
  if (!k || !WISH_WINDOWS.includes(timeWindow) || !sportOk) {
    await sendWithButtons(chatId, T.linkBad, [[{ text: T.openApp, path: '?tab=events' }]]);
    return;
  }
  await sendWithButtons(chatId, T.linkAsk(phraseOf(k, sport), T.when[timeWindow]), [[{ text: T.linkBtn, data: `wshc:${kind}:${sport || '-'}:${timeWindow}` }]]);
}

/* ---------- Для приложения ---------- */

const formatWish = async (w: IWish) => ({
  id: String(w._id),
  kind: w.kind,
  sport: w.sport || null,
  timeWindow: w.timeWindow,
  placeId: w.placeId || null,
  status: w.status,
  what: await phraseFor(w.kind, w.sport),
  when: T.when[w.timeWindow],
  groupSize: w.groupId ? await groupSize(w.groupId) : 0
});

// Сколько людей чего хотят: вид + вид спорта + когда + место
async function wishSummary() {
  const rows = await Wish.aggregate([
    { $match: { status: { $in: ['active', 'matched'] }, windowEnd: { $gt: new Date() } } },
    { $group: { _id: { kind: '$kind', sport: '$sport', timeWindow: '$timeWindow', placeId: '$placeId' }, users: { $addToSet: '$telegramId' } } }
  ]);
  return Promise.all(
    rows.map(async (r) => ({
      kind: r._id.kind,
      sport: r._id.sport || null,
      timeWindow: r._id.timeWindow,
      placeId: r._id.placeId || null,
      count: r.users.length,
      userIds: r.users as number[],
      what: await phraseFor(r._id.kind, r._id.sport),
      when: T.when[r._id.timeWindow]
    }))
  );
}

export function setupWishRoutes(app: Express) {
  app.get('/api/wishes', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const me = req.telegramUser!.id;
      const mine = await Wish.find({ telegramId: me, status: { $in: ['active', 'matched'] }, windowEnd: { $gt: new Date() } }).sort({ createdAt: -1 });
      const summary = await wishSummary();
      // Считаем только тех, кого я увижу в списке «Тоже хотят»: видимая анкета, не заблокировали друг друга
      // и их настройки «с кем хочу общаться» (пол, возраст) допускают меня. Себя — считаем
      const meUser = await User.findOne(
        { telegramId: me },
        { gender: 1, age: 1, blockedUsers: 1, photoOnly: 1, avatarUrl: 1, photosHidden: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1, hasAgreedToRules: 1 }
      ).lean();
      const myAnchor = userAnchorLngLat(meUser);
      const cityStatus = await cityStatusForUser(meUser);
      const maxReachM = cityStatus.radiusKm * 1000;
      const allIds = [...new Set(summary.flatMap((s) => s.userIds))].filter((id) => id !== me);
      const seen = new Set(
        (
          await User.find(
            {
              telegramId: { $in: allIds, $nin: meUser?.blockedUsers || [] },
              hasAgreedToRules: true,
              profileCompleted: true,
              isBanned: { $ne: true },
              hiddenByReports: { $ne: true },
              blockedUsers: { $ne: me },
              ...legalVisibleQuery(),
              $and: theirPreferencesAllow(meUser)
            },
            { telegramId: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1 }
          ).lean()
        )
          .filter((u) => arePointsWithinMeters(myAnchor, userAnchorLngLat(u), maxReachM))
          .map((u) => u.telegramId)
      );
      const localUserIds = new Set<number>([me, ...seen]);
      res.json({
        mine: await Promise.all(mine.map(formatWish)),
        // Общая цифра хотелок рядом с человеком (в его городе / радиусе), чтобы Минск не перекрывал регионы
        totalActive: summary.reduce((sum, s) => sum + s.userIds.filter((id) => localUserIds.has(id)).length, 0),
        // Без списка людей: только сколько и есть ли среди них я
        summary: summary
          .map(({ userIds, ...s }) => ({ ...s, count: userIds.filter((id) => id === me || seen.has(id)).length, includesMe: userIds.includes(me) }))
          .filter((s) => s.count > 0),
        // Пилюли видов в «Сходках»: сколько разных людей (кроме меня) хотят этого в любое время и в любом месте.
        // Сумма по summary считала бы дважды того, кто хочет на кофе и «на неделе», и «в выходные»
        kindCounts: Object.fromEntries(
          [...new Set(summary.map((s) => s.kind))].map((kind) => [
            kind,
            new Set(summary.filter((s) => s.kind === kind).flatMap((s) => s.userIds.filter((id) => seen.has(id)))).size
          ])
        ),
        windowCounts: wishWindowCounts(summary, seen),
        maxActive: MAX_ACTIVE,
        proposeAt: proposeAt(),
        stats: await getMeetupStats() // для подбадривания в карточках: только то, где данных достаточно
      });
    } catch {
      res.status(500).json({ error: 'Не удалось загрузить желания' });
    }
  });

  app.post('/api/wishes', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await createWish(req.telegramUser!.id, req.body || {}, 'app');
      // Упёрлись в лимит — 409: приложение предложит открыть «Мои желания»
      if (result.error) return res.status(result.atLimit ? 409 : 400).json({ error: result.error });
      res.status(201).json({ wish: await formatWish(result.wish!), sameCount: result.sameCount || 0 });
    } catch {
      res.status(500).json({ error: 'Не удалось сохранить желание' });
    }
  });

  app.delete('/api/wishes/:id', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      if (!mongoose.Types.ObjectId.isValid(id)) return res.sendStatus(404);
      await Wish.updateOne({ _id: id, telegramId: req.telegramUser!.id }, { $set: { status: 'cancelled', pending: null } });
      res.sendStatus(204);
    } catch {
      res.sendStatus(500);
    }
  });
}

/* ---------- /stats ---------- */

export async function wishStatsLines(since: Date): Promise<string[]> {
  const [created, byKind, groups, fulfilled, linkUsers, active] = await Promise.all([
    Wish.countDocuments({ createdAt: { $gte: since } }),
    Wish.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$kind', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    WishGroup.countDocuments({ createdAt: { $gte: since } }),
    WishGroup.find({ createdAt: { $gte: since }, status: 'fulfilled' }, { meetupId: 1 }).lean(),
    Wish.distinct('telegramId', { source: 'link', createdAt: { $gte: since } }),
    Wish.countDocuments({ status: { $in: ['active', 'matched'] }, windowEnd: { $gt: new Date() } })
  ]);
  const names = new Map((await EventTemplate.find({}, { key: 1, emoji: 1 }).lean()).map((t) => [t.key, t.emoji]));
  const withProfile = linkUsers.length ? await User.countDocuments({ telegramId: { $in: linkUsers }, hasAgreedToRules: true }) : 0;
  // Собрали — только если сходка жива: организатор мог её удалить (раньше это была почти каждая)
  const meetupIds = fulfilled.map((g) => g.meetupId).filter((id): id is string => !!id && mongoose.Types.ObjectId.isValid(id));
  const built = meetupIds.length ? await Event.countDocuments({ _id: { $in: meetupIds }, isActive: true }) : 0;
  const deleted = fulfilled.length - built;
  const rate = groups ? `${Math.round((built / groups) * 100)}%` : '0%';
  // Открытые группы: на каком шаге стоят
  const open = await WishGroup.find({ status: 'open' }, { proposal: 1, askPlaceAt: 1, meetupId: 1 }).lean();
  const waitPlace = open.filter((g) => !g.proposal && g.askPlaceAt).length;
  const proposedGroups = open.filter((g) => g.proposal && !g.meetupId);
  const waitPeople = open.length - waitPlace - proposedGroups.length - open.filter((g) => g.meetupId).length;
  // Лучший вариант времени в предложениях: сколько уже нажали «Пойду»
  const yesCounts = proposedGroups.map((g: any) => Math.max(0, ...(g.proposal?.options || []).map((o: any) => (o.yes || []).length)));
  const best = yesCounts.length ? ` (больше всего «Пойду» на одном варианте: ${Math.max(...yesCounts)})` : '';
  const expired = await WishGroup.countDocuments({ createdAt: { $gte: since }, status: 'expired', meetupId: { $exists: false } });
  // Почему желания без пары: больше никто не хочет того же, хотят, но в другое время, или мешает место
  const now = new Date();
  const live = await Wish.find({ status: { $in: ['active', 'matched'] }, windowEnd: { $gt: now } }).lean<IWish[]>();
  const alone = { kind: 0, time: 0, place: 0 };
  for (const w of live.filter((x) => x.status === 'active')) {
    const same = live.filter((o) => o.telegramId !== w.telegramId && o.kind === w.kind && (o.sport || null) === (w.sport || null));
    const sameTime = same.filter((o) => overlaps(o, w));
    if (!same.length) alone.kind++;
    else if (!sameTime.length) alone.time++;
    else if (!sameTime.some((o) => placeOk(o.placeId, w.placeId))) alone.place++;
  }
  return [
    T.statsTitle,
    T.statsCreated(created, byKind.map((k) => `${names.get(k._id) || k._id} ${k.n}`).join(' · ')),
    T.statsGroups(groups, built, rate, deleted),
    T.statsFunnel(waitPeople, waitPlace, proposedGroups.length, best, expired),
    T.statsLinks(linkUsers.length, withProfile),
    T.statsActive(active),
    ...(alone.kind + alone.time + alone.place ? [T.statsAlone(alone.kind, alone.time, alone.place)] : [])
  ];
}
