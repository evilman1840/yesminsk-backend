import { Express, Response } from 'express';
import { Schema, model, Types } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Event, IEvent } from './models/Event';
import { User } from './models/User';
import { joinBlockReason, freeSeats } from './eventJoin';
import { eventSummaryHtml, eventAppPath, formatWhen } from './eventNotify';
import { audienceUsersQuery } from './eventAudience';
import { theirPreferencesAllow, preferencesAllow } from './preferences';
import { RecruitPing } from './recruitHelp';
import { invitePoint, isDefaultPoint, isKnownArea, isMinskUser, nearestArea } from './utils/userLocation';
import { inCityPhrase } from './data/belarusCities';
import { calculateDistanceMeters } from './utils/geoUtils';
import { escapeHtml, markCannotMessage } from './utils/telegramNotify';
import { minskDayStart } from './waveLimit';
import { NEARBY_TEXTS as T } from './texts';
import { Wish } from './models/Wish';
import { nearbyMatchScore, nearbyDescription } from './nearbyMatch';

/**
 * «Сходки рядом»: через полчаса после создания сходки бот зовёт тех, кто живёт недалеко.
 * Полчаса — чтобы организатор успел поправить или удалить сходку.
 *
 * Кому: район из анкеты или своя метка в пределах выбранного расстояния. По умолчанию «мой район»: сходка в том же районе
 * или не дальше 1,5 км (соседи через границу района). Можно 1 / 3 / 5 км или «весь Минск»;
 * кто в Минске проездом и метку не ставил — считаем от центра; район не выбран — только при «весь Минск».
 * Заходил за 21 день, подходит по условиям сходки, не организатор и не записан.
 * Сколько: не больше выбранного в день (по умолчанию 3, общим счётом с «Помощью в наборе»), не больше 60 человек
 * на сходку — сначала с подходящими интересами, затем по близости. Только с 10 до 22: ночную сходку разошлём утром.
 * Настройки — в анкете, блок «Сходки рядом» (кнопка под каждым приглашением ведёт туда)
 */

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MINSK = 3 * HOUR; // Минск: UTC+3 круглый год
const DELAY = 30 * MIN;          // ждём после создания
const MAX_WAIT = 36 * HOUR;      // старше — уже не рассылаем
const MIN_AHEAD = HOUR;          // до начала меньше часа — звать поздно
const ACTIVE_DAYS = 21;
const PER_EVENT_MAX = 60; // было 30: из 206 позванных за первые сутки бота остановил 1
export const NEARBY_PER_DAY = [1, 3, 5, 0];   // 0 — сколько угодно
export const NEARBY_RADIUS_KM = [-1, 1, 3, 5, 0]; // -1 — мой район, 0 — весь Минск
export const MY_AREA = -1;
const MY_AREA_EXTRA_M = 1500; // «мой район» захватывает и соседей не дальше 1,5 км
const DEFAULT_PER_DAY = 3;
const DEFAULT_RADIUS_KM = MY_AREA;
// Район, который ставится сам, если человек не выбрал. Таким в приглашении — строка «живёшь в другом? поменяй»
const DEFAULT_AREA = 'Немига / Центр';
// «Можно зайти на полчаса» — только там, где это правда: не кино, не выезд и не встреча вдвоём
const HALF_HOUR_OK = new Set(['walk', 'cafe', 'bar', 'restaurant', 'cafe_bar', 'boardgames', 'talk']);
export const halfHourOk = (ev: { category: string; maxParticipants?: number }) => HALF_HOUR_OK.has(ev.category) && ev.maxParticipants !== 2;

const isDaytime = (now = Date.now()) => {
  const h = new Date(now + MINSK).getUTCHours();
  return h >= 10 && h < 22;
};

const perDayOf = (u: any) => (NEARBY_PER_DAY.includes(u?.nearbyPerDay) ? (u.nearbyPerDay as number) : DEFAULT_PER_DAY);
const radiusOf = (u: any) => (NEARBY_RADIUS_KM.includes(u?.nearbyRadiusKm) ? (u.nearbyRadiusKm as number) : DEFAULT_RADIUS_KM);

// Район человека для «мой район»: по метке, если ставил её сам или он проездом, иначе из анкеты
const userAreaOf = (u: any, point: [number, number] | null): string | null =>
  u?.locationManual || u?.isTourist ? nearestArea(point || undefined) : isKnownArea(u?.areaName) ? u.areaName : null;

const WHOLE_CITY_RADIUS_M = 25_000; // «весь мой город» (r === 0) не должен выходить за пределы города на 300 км

const fits = (u: any, meters: number | null, area: string | null, evArea: string | null) => {
  const r = radiusOf(u);
  if (meters === null) return false;
  if (r === 0) return meters <= WHOLE_CITY_RADIUS_M;
  if (r === MY_AREA) return Boolean(evArea && area === evArea) || meters <= MY_AREA_EXTRA_M;
  return meters <= r * 1000;
};

// Настройки для приложения. hasPoint — знаем ли, что для человека «рядом»
export const nearbySettingsOf = (u: any) => ({
  on: u?.nearbyNotify !== false,
  perDay: perDayOf(u),
  radiusKm: radiusOf(u),
  hasPoint: Boolean(invitePoint(u))
});

/* ---------- Кому уже писали ---------- */

type PingStatus = 'sent' | 'opened' | 'undelivered';

interface INearbyPing {
  _id: Types.ObjectId;
  eventId: Types.ObjectId;
  toId: number;
  status: PingStatus;
  meters?: number;
  createdAt: Date;
}

const NearbyPingSchema = new Schema<INearbyPing>(
  {
    eventId: { type: Schema.Types.ObjectId, required: true },
    toId: { type: Number, required: true },
    status: { type: String, enum: ['sent', 'opened', 'undelivered'], default: 'sent' },
    meters: { type: Number }
  },
  { timestamps: true }
);
// Одному человеку про одну сходку — один раз
NearbyPingSchema.index({ eventId: 1, toId: 1 }, { unique: true });
NearbyPingSchema.index({ toId: 1, createdAt: -1 });
NearbyPingSchema.index({ createdAt: -1 });

export const NearbyPing = model<INearbyPing>('NearbyPing', NearbyPingSchema);

/* ---------- Отправка ---------- */

const tg = async (method: string, body: any): Promise<any> => {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => null);
  return res ? res.json().catch(() => null) : null;
};

const appUrl = () => (process.env.MINI_APP_URL || '').replace(/\/+$/, '');

// Сколько сообщений «о сходке» человек уже получил сегодня: «Сходки рядом» и «Компания собирается» вместе
async function sentToday(ids: number[], now: number): Promise<Map<number, number>> {
  const match = { toId: { $in: ids }, createdAt: { $gte: minskDayStart(now) }, status: { $ne: 'undelivered' } };
  const group = [{ $match: match }, { $group: { _id: '$toId', n: { $sum: 1 } } }];
  const [near, recruit] = await Promise.all([NearbyPing.aggregate(group), RecruitPing.aggregate(group)]);
  const map = new Map<number, number>();
  for (const r of [...near, ...recruit]) map.set(Number(r._id), (map.get(Number(r._id)) || 0) + r.n);
  return map;
}

// Пост для Тредса: кнопка «Скопировать» вмещает 256 символов — длинное название подрезаем
function threadsPost(ev: IEvent): string {
  const link = `https://gulyai.app/e/${ev._id}?src=threads&post=host_share`;
  const when = formatWhen(ev.dateTime);
  const where = nearestArea(ev.location?.coordinates) || ev.locationName;
  const room = 256 - T.post('', when, where, link).length;
  const title = ev.title.length > room ? `${ev.title.slice(0, Math.max(10, room - 1)).trim()}…` : ev.title;
  return T.post(title, when, where, link).slice(0, 256);
}

// Организатору: скольких позвали, совет рассказать в Тредсе и готовый текст
async function tellHost(ev: IEvent, sent: number) {
  const post = threadsPost(ev);
  const url = appUrl();
  await tg('sendMessage', {
    chat_id: ev.creator.telegramId,
    text: T.host(escapeHtml(ev.title), sent, escapeHtml(post)),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [{ text: T.copyBtn, copy_text: { text: post } }],
        [{ text: T.threadsBtn, url: `https://www.threads.net/intent/post?text=${encodeURIComponent(post)}` }],
        ...(url ? [[{ text: T.openBtn, web_app: { url: `${url}/${eventAppPath(ev)}` } }]] : [])
      ]
    }
  });
}

async function inviteNearby(ev: IEvent, now: number) {
  // Отметку ставим первой: два сервера или перезапуск не разошлют дважды
  const claimed = await Event.updateOne({ _id: ev._id, nearbyInvitedAt: { $exists: false } }, { $set: { nearbyInvitedAt: new Date() } });
  if (!claimed.modifiedCount) return;
  if (freeSeats(ev) <= 0) return;

  const hostId = ev.creator.telegramId;
  const host = await User.findOne({ telegramId: hostId }, { gender: 1, age: 1, blockedUsers: 1, avatarUrl: 1, photosHidden: 1, photoOnly: 1 }).lean();
  const already = await RecruitPing.distinct('toId', { eventId: ev._id });
  const skip = [...new Set<number>([hostId, ...ev.participants.map((p) => p.telegramId), ...(ev.cancellations || []).map((c) => c.telegramId), ...already.map(Number), ...(host?.blockedUsers || [])])];

  const users = await User.find(
    {
      telegramId: { $nin: skip },
      hasAgreedToRules: true,
      isBanned: { $ne: true },
      canMessage: { $ne: false },
      nearbyNotify: { $ne: false },
      lastActiveAt: { $gte: new Date(now - ACTIVE_DAYS * DAY) },
      blockedUsers: { $ne: hostId },
      hiddenEvents: { $ne: String(ev._id) },
      // Сохранившим это место бот уже написал при создании сходки
      ...(ev.placeId ? { savedPlaces: { $ne: String(ev.placeId) } } : {}),
      ...audienceUsersQuery(ev), // пол и возраст
      $and: theirPreferencesAllow(host) // не пишем тем, кто не хочет общаться с полом или возрастом организатора
    },
    { telegramId: 1, gender: 1, age: 1, isEmpath: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, isTourist: 1, locationExact: 1, locationManual: 1, nearbyPerDay: 1, nearbyRadiusKm: 1,
      goal: 1, goals: 1, 'questionnaire.activities': 1, 'questionnaire.favouriteActivity': 1,
      'questionnaire.availability': 1, 'questionnaire.meetingAreas': 1, 'questionnaire.budget': 1 }
  ).lean();

  const [evLng, evLat] = ev.location.coordinates;
  const evArea = nearestArea(ev.location.coordinates);
  const near = users
    .map((u) => {
      const p = invitePoint(u);
      const meters = p ? calculateDistanceMeters(p[1], p[0], evLat, evLng) : null;
      return { u, meters, point: p, area: p ? userAreaOf(u, p) : null };
    })
    .filter(({ u, meters, area }) => fits(u, meters, area, evArea))
    .sort((a, b) => (a.meters ?? Infinity) - (b.meters ?? Infinity));
  if (!near.length) return;

  const today = await sentToday(near.map((x) => x.u.telegramId), now);
  // An explicit wish counts only for this template/place and the actual event time.
  const wishes = ev.templateId && ev.templateId !== 'custom' ? await Wish.find({
    telegramId: { $in: near.map(x => x.u.telegramId) },
    status: { $in: ['active', 'matched'] }, kind: ev.templateId,
    windowStart: { $lte: ev.dateTime }, windowEnd: { $gte: ev.dateTime },
    ...(ev.placeId ? { $or: [{ placeId: { $exists: false } }, { placeId: null }, { placeId: '' }, { placeId: String(ev.placeId) }] }
      : { $or: [{ placeId: { $exists: false } }, { placeId: null }, { placeId: '' }] }),
    ...(ev.category === 'sport' ? { sport: ev.extras?.sport || null } : {})
  }, { telegramId: 1 }).lean().catch(() => {
    // Optional priority must not lose a claimed invitation when wishes are unavailable.
    console.warn('⚠️ «Сходки рядом»: не получилось учесть желания, подбираем по анкете');
    return [];
  }) : [];
  const wishIds = new Set(wishes.map(w => w.telegramId));
  const fit = near
    .filter(({ u }) => perDayOf(u) === 0 || (today.get(u.telegramId) || 0) < perDayOf(u))
    // «Только эмпаты», отказ организатора — как при записи
    .filter(({ u }) => !joinBlockReason(ev, u as any, u.telegramId))
    .map(x => ({ ...x, score: nearbyMatchScore(ev, x.u, evArea, wishIds.has(x.u.telegramId)) }))
    .sort((a, b) => b.score - a.score || (a.meters ?? Infinity) - (b.meters ?? Infinity) || a.u.telegramId - b.u.telegramId)
    .slice(0, PER_EVENT_MAX);
  if (!fit.length) return;

  const url = appUrl();
  const free = freeSeats(ev);
  const description = nearbyDescription(ev.description);
  const body = `${eventSummaryHtml(ev)}${Number.isFinite(free) ? T.seatsLeft(free) : ''}` +
    `\n${T.organizer(escapeHtml(nearbyDescription(ev.creator.name)))}` +
    (description ? `\n\n${escapeHtml(description)}` : '') +
    `\n\n${T.comfort}${halfHourOk(ev) ? T.halfHour : ''}`;
  let sent = 0;
  for (const { u, meters, point, area } of fit) {
    let ping: INearbyPing;
    try {
      ping = (await NearbyPing.create({ eventId: ev._id, toId: u.telegramId, ...(meters !== null ? { meters } : {}) })).toObject();
    } catch (err: any) {
      if (err?.code === 11000) continue;
      throw err;
    }
    const head = T.head({
      meters,
      sameArea: Boolean(evArea && area === evArea && !(u.isTourist && point && isDefaultPoint(point))),
      touristCenter: Boolean(u.isTourist && point && isDefaultPoint(point)),
      inCity: inCityPhrase(u.cityId, u.cityName)
    });
    // Район «Немига / Центр» стоит у половины людей в Минске сам собой: просим поставить настоящий
    const areaHint = isMinskUser(u) && !u.locationManual && !u.isTourist && u.areaName === DEFAULT_AREA ? `\n\n${T.centerHint}` : '';
    const res = await tg('sendMessage', {
      chat_id: u.telegramId,
      text: `${head}\n\n${body}${areaHint}`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...(url
        ? {
            reply_markup: {
              inline_keyboard: [
                [{ text: T.openBtn, web_app: { url: `${url}/${eventAppPath(ev)}&near=${ping._id}` } }],
                [{ text: areaHint ? T.areaBtn : T.settingsBtn, web_app: { url: `${url}/?settings=nearby` } }]
              ]
            }
          }
        : {})
    });
    if (res?.ok) sent += 1;
    else {
      await NearbyPing.updateOne({ _id: ping._id }, { $set: { status: 'undelivered' } });
      if (res?.error_code === 403) markCannotMessage(u.telegramId);
    }
    await new Promise((r) => setTimeout(r, 60));
  }

  if (!sent) return;
  await Event.updateOne({ _id: ev._id }, { $set: { nearbyInvitedCount: sent } });
  console.log(`📍 «Сходки рядом»: «${ev.title}» — позвали ${sent}`);
  await tellHost(ev, sent);
}

let running = false;
async function runNearby() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    if (!isDaytime(now) || !process.env.TELEGRAM_BOT_TOKEN) return;
    const events = await Event.find({
      isActive: true,
      nearbyInvitedAt: { $exists: false },
      createdAt: { $lte: new Date(now - DELAY), $gte: new Date(now - MAX_WAIT) },
      dateTime: { $gt: new Date(now + MIN_AHEAD) }
    });
    for (const ev of events) {
      await inviteNearby(ev, now).catch((err) => console.warn(`⚠️ «Сходки рядом»:`, err?.message || err));
    }
  } finally {
    running = false;
  }
}

export function startNearbyLoop() {
  setTimeout(() => squashOnce().catch(() => console.warn('Squash invitation interrupted')), 10000);
  const run = () => runNearby().catch((err) => console.warn('⚠️ «Сходки рядом»:', err?.message || err));
  setTimeout(run, 4 * 60 * 1000);
  setInterval(run, 5 * 60 * 1000);
}

/* ---------- Приложение: настройки и отметка «открыл» ---------- */

export function setupNearbyRoutes(app: Express) {
  // Блок «Сходки рядом» в анкете: сохраняется сразу
  app.post('/api/users/nearby-settings', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { on, perDay, radiusKm } = req.body || {};
      const set: Record<string, any> = {};
      if (typeof on === 'boolean') set.nearbyNotify = on;
      if (NEARBY_PER_DAY.includes(perDay)) set.nearbyPerDay = perDay;
      if (NEARBY_RADIUS_KM.includes(radiusKm)) set.nearbyRadiusKm = radiusKm;
      const user = await User.findOneAndUpdate({ telegramId: req.telegramUser!.id }, { $set: set }, { new: true }).lean();
      if (!user) return res.status(400).json({ error: 'Сначала прими правила на первом экране' });
      res.json(nearbySettingsOf(user));
    } catch (err: any) {
      console.warn('⚠️ Настройки «Сходки рядом»:', err?.message || err);
      res.status(500).json({ error: 'Не получилось сохранить, попробуй ещё раз' });
    }
  });

  // Человек открыл сходку по кнопке из приглашения — для /stats
  app.post('/api/nearby/opened', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.body?.id || '');
    if (Types.ObjectId.isValid(id)) {
      await NearbyPing.updateOne({ _id: id, toId: req.telegramUser!.id, status: 'sent' }, { $set: { status: 'opened' } }).catch(() => {});
    }
    res.json({ ok: true });
  });
}

/* ---------- /stats ---------- */

export async function nearbyStatsLines(): Promise<string[]> {
  const since = new Date(Date.now() - 7 * DAY);
  const pings = await NearbyPing.find({ createdAt: { $gte: since }, status: { $ne: 'undelivered' } }, { eventId: 1, toId: 1, status: 1, createdAt: 1 }).lean();
  const [off, tuned] = await Promise.all([
    User.countDocuments({ nearbyNotify: false }),
    User.countDocuments({ nearbyNotify: { $ne: false }, $or: [{ nearbyPerDay: { $exists: true } }, { nearbyRadiusKm: { $exists: true } }] })
  ]);
  if (!pings.length && !off && !tuned) return [];
  // Записался — есть в списке сходки и записался после приглашения
  const events = await Event.find({ _id: { $in: [...new Set(pings.map((p) => String(p.eventId)))] } }, { participants: 1 }).lean();
  const byId = new Map(events.map((e) => [String(e._id), e]));
  const joined = pings.filter((p) => {
    const mine = byId.get(String(p.eventId))?.participants?.find((x) => x.telegramId === p.toId);
    return Boolean(mine && new Date(mine.joinedAt).getTime() >= new Date(p.createdAt).getTime());
  }).length;
  // Не вредит ли рассылка: до скольких позванных бот потом перестал доходить (остановили или заблокировали).
  // Узнаём об этом не сразу, а когда следующее сообщение не дошло, поэтому число растёт с опозданием
  const lastPing = new Map<number, number>();
  for (const p of pings) lastPing.set(p.toId, Math.max(lastPing.get(p.toId) || 0, new Date(p.createdAt).getTime()));
  const [stopped, stoppedAll] = await Promise.all([
    User.find({ telegramId: { $in: [...lastPing.keys()] }, canMessage: false, botBlockedAt: { $gte: since } }, { telegramId: 1, botBlockedAt: 1 }).lean(),
    User.countDocuments({ canMessage: false, botBlockedAt: { $gte: since } })
  ]);
  const stoppedAfter = stopped.filter((u) => new Date(u.botBlockedAt!).getTime() > (lastPing.get(u.telegramId) || Infinity)).length;
  return [
    T.statsTitle,
    T.stats(new Set(pings.map((p) => String(p.eventId))).size, pings.length, pings.filter((p) => p.status === 'opened').length, joined),
    T.statsOff(off, tuned),
    T.statsStopped(stoppedAfter, lastPing.size, stoppedAll)
  ];
}

async function squashOnce() {
  const now = Date.now();
  const eventId = new Types.ObjectId('6b33925136c9d3923330aa37');
  const dateTime = new Date('2026-12-29T17:00:00Z');
  if (now < +dateTime - 6 * HOUR || now > +dateTime - HOUR || !isDaytime(now) || !process.env.TELEGRAM_BOT_TOKEN) return;
  const filter = { _id: eventId, isActive: true, stopWordsHold: { $ne: true }, dateTime, price: 20,
    maxParticipants: 2, 'extras.sport': 'squash', locationName: /Городская/i, category: 'sport', isPaid: true };
  const ev = await Event.findOne(filter);
  if (!ev || freeSeats(ev) !== 1 || ev.participants.some(p => p.telegramId !== ev.creator.telegramId) || await NearbyPing.exists({eventId})) return;
  const hostId = ev.creator.telegramId;
  const host = await User.findOne({telegramId: hostId, gender:'female', age:{$gte:18}, isBanned:{$ne:true}})
    .select('gender age blockedUsers preferredGender preferredAgeRange photoOnly avatarUrl photosHidden').lean();
  if (!host) return;
  const busy = await Event.find({isActive:true, dateTime:{$gte:new Date(+dateTime-90*MIN),$lte:new Date(+dateTime+90*MIN)}})
    .select('creator.telegramId participants.telegramId').lean();
  const skip = [hostId,...(host.blockedUsers||[]), ...(ev.cancellations||[]).map(c=>c.telegramId),
    ...busy.flatMap(b=>[b.creator.telegramId,...b.participants.map(p=>p.telegramId)]),...await RecruitPing.distinct('toId',{eventId})];
  const query = {
    gender:'female', age:{$gte:Math.max(18,host.age-10),$lte:host.age+10}, hasAgreedToRules:true, isBanned:{$ne:true},
    hiddenByReports:{$ne:true}, nearbyNotify:true, canMessage:true, blockedUsers:{$ne:hostId},
    hiddenEvents:{$ne:String(eventId)}, lastActiveAt:{$gte:new Date(now-ACTIVE_DAYS*DAY)},
    'questionnaire.availability':{$in:['В будни вечером','У меня плавающий график']},
    'questionnaire.budget.0':{$in:['Больше 15, но не больше 35 BYN','Больше 35 BYN','Зависит от события, обсужу заранее']},
    $or:[{'questionnaire.activities':'Спорт и тренировки'},{goals:'sport'},{goal:'sport'}],
    $and:theirPreferencesAllow(host)
  };
  const fields = 'telegramId gender age areaName cityId locationExact locationManual isTourist nearbyPerDay nearbyRadiusKm avatarUrl photosHidden photoOnly isEmpath questionnaire.activities questionnaire.favouriteActivity questionnaire.availability questionnaire.budget questionnaire.meetingAreas goals goal';
  const area = nearestArea(ev.location.coordinates);
  function eligible(u:any) {
    if (!isMinskUser(u) || !preferencesAllow(host,u) || joinBlockReason(ev!,u,u.telegramId)) return false;
    const point = invitePoint(u);
    if (!point) return false;
    const [lng,lat] = ev!.location.coordinates;
    return fits(u,calculateDistanceMeters(point[1],point[0],lat,lng),userAreaOf(u,point),area);
  }
  const users = await User.find({...query,telegramId:{$nin:skip}}).select(fields).lean();
  const today = await sentToday(users.map(u=>u.telegramId),now);
  const candidates = users.filter(u=>eligible(u) && (!perDayOf(u)||(today.get(u.telegramId)||0)<perDayOf(u)))
    .sort((a,b)=>nearbyMatchScore(ev,b,area)-nearbyMatchScore(ev,a,area)).slice(0,15);
  const url = appUrl();
  let first = true;
  for (const candidate of candidates) {
    const toId = candidate.telegramId;
    const u = await User.findOne({...query,telegramId:toId}).select(fields).lean();
    if (!u || !eligible(u) || await RecruitPing.exists({eventId,toId})) continue;
    if (perDayOf(u) && ((await sentToday([toId],Date.now())).get(toId)||0)>=perDayOf(u)) continue;
    const current = await Event.findOne({...filter,'creator.telegramId':hostId});
    if (!current || freeSeats(current)!==1 || current.participants.some(p=>p.telegramId!==hostId) || Date.now()>+dateTime-HOUR) break;
    // Unique first reservation across concurrent workers. Pending is never counted as a delivery.
    const _id = first ? eventId : new Types.ObjectId();
    await NearbyPing.create({_id,eventId,toId,status:'undelivered'});
    first = false;
    const res = await tg('sendMessage',{
      chat_id:toId,
      text:'🟡 Сыграешь сегодня в сквош?\n\nСегодня в 20:00 на Городской улице в Минске девушке не хватает пары для игры.\n\nМожно с нуля, тебе покажут, как играть 🤗 Игра для удовольствия, без счёта. Аренду корта делите пополам, по 20 руб. с человека.',
      reply_markup:{inline_keyboard:[
        [{text:'Посмотреть сходку',...(url ? {web_app:{url:url+'/'+eventAppPath(ev)+'&near='+_id}} : {url:'https://t.me/yesminsk_app_bot/start?startapp=event_'+eventId})}],
        ...(url ? [[{text:T.settingsBtn,web_app:{url:url+'/?settings=nearby'}}]] : [])
      ]}
    });
    if (res?.ok) await NearbyPing.updateOne({_id,status:'undelivered'},{$set:{status:'sent'}});
    if (!res || res.error_code===429 || res.error_code===401) break;
    await new Promise(resolve=>setTimeout(resolve,700));
  }
}
