import { telegramFetch } from './i18n/telegram';
import { calculateDistanceMeters } from './utils/geoUtils';
import { Express, Response } from 'express';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import mongoose from 'mongoose';
import { Wish, WishGroup, IWishGroup } from './models/Wish';
import { EventTemplate } from './models/EventTemplate';
import { Event, participantPending } from './models/Event';
import { Place } from './models/Place';
import { User } from './models/User';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { formatWhen } from './eventNotify';
import { joinAccountError, joinEvent } from './eventJoin';
import { buildExtras } from './eventTemplates';
import { sendWithButtons, Btn, phraseFor, proposalSlots, proposalLead, endsToday, groupSize, buildPath, setAfterMatch, CUSTOM_WISH, proposeAt } from './wishes';
import { isAdmin, adminIds } from './news';
import { PROPOSAL_FALLBACK_PLACES } from './data/wishProposals';
import { PROPOSAL_TEXTS as T, WISH_TEXTS as W, SUGGEST_TEXTS as SG } from './texts';
import { parsePlaceText, suggestPlace } from './placeSuggestions';
import { isYandexMapsLink } from './places';
import { parseRuTime } from './utils/parseRuTime';
import { OUTDOOR_TRIP_RADIUS_M, userAnchorLngLat } from './utils/cityScope';
import { isMinskUser, userCityCenter } from './utils/userLocation';

/**
 * «Хочу сходить» без организатора: когда в группе набирается PROPOSE_AT человек, бот сам предлагает
 * время и место. Как только CONFIRM_MIN нажмут «✅ Пойду», создаётся официальная сходка от ГУЛЯЙ!
 */

const HOUR = 60 * 60 * 1000;
const MINSK = 3 * HOUR;
const CONFIRM_MIN = () => Math.max(2, Number(process.env.CONFIRM_MIN) || 3);
const leadHoursFor = (g: IWishGroup) => proposalLead(g);

// «Сб 31.10, 14:00» — коротко для кнопок
const shortWhen = (d: Date) => {
  const m = new Date(d.getTime() + MINSK);
  const days = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${days[m.getUTCDay()]} ${pad(m.getUTCDate())}.${pad(m.getUTCMonth() + 1)}, ${pad(m.getUTCHours())}:${pad(m.getUTCMinutes())}`;
};

const isDaytime = (now = new Date()) => {
  const h = new Date(now.getTime() + MINSK).getUTCHours();
  return h >= 10 && h < 22;
};

const MAX_PROPOSAL_PLACE_DISTANCE_M = 20_000;

async function loadGroupUsers(group: IWishGroup) {
  const ids = (await Wish.find({ groupId: group._id, status: { $in: ['matched', 'fulfilled'] } }, { telegramId: 1 }).lean()).map((w) => w.telegramId);
  return ids.length
    ? User.find({ telegramId: { $in: ids } }, { telegramId: 1, cityId: 1, cityName: 1, cityCenter: 1, areaName: 1, locationExact: 1, locationFuzzy: 1 }).lean()
    : [];
}

// Место в пределах города группы (до 20 км, а для горнолыжки — до 65 км), до которого всем участникам группы в сумме ближе всего
async function closestToGroup<T extends { location: { coordinates: number[] }; rating?: number | null }>(
  users: any[],
  places: T[],
  maxDistanceM = MAX_PROPOSAL_PLACE_DISTANCE_M
): Promise<T | null> {
  if (!places.length) return null;
  const points = users.map((u) => userAnchorLngLat(u)).filter((c): c is [number, number] => Array.isArray(c) && c.length === 2);
  if (!points.length) return null;
  const avgDistance = (pl: T) =>
    points.reduce((sum, [lng, lat]) => sum + calculateDistanceMeters(lat, lng, pl.location.coordinates[1], pl.location.coordinates[0]), 0) /
    points.length;
  const localPlaces = places.filter((pl) => avgDistance(pl) <= maxDistanceM);
  if (!localPlaces.length) return null;
  return localPlaces.reduce((best, pl) => (avgDistance(pl) < avgDistance(best) ? pl : best));
}

function groupCityInfo(users: any[]) {
  const regional = users.find((u) => u && !isMinskUser(u));
  const sample = regional || users[0];
  const minsk = !sample || isMinskUser(sample);
  const cityName = minsk ? 'Минск' : (sample?.cityName || 'В центре города').trim();
  const [cLng, cLat] = sample ? userCityCenter(sample) : [27.5615, 53.9045];
  return { minsk, cityName, coords: [cLat, cLng] as [number, number] };
}

// Где встречаться: место группы → место из «Мест» подходящего типа в этом же городе → точка встречи в центре города (в регионах не тормозим сбор, а даём предложить любимое место по желанию)
async function placeFor(group: IWishGroup): Promise<ProposalPlace | null> {
  const users = await loadGroupUsers(group);
  if (group.placeId && mongoose.Types.ObjectId.isValid(group.placeId)) {
    const p = await Place.findById(group.placeId).lean();
    if (p) return { placeId: String(p._id), placeName: p.name, coords: [p.location.coordinates[1], p.location.coordinates[0]] as [number, number] };
  }
  const tpl = await EventTemplate.findOne({ key: group.kind }).lean();
  // Типы мест по порядку — это приоритет: для кофе сначала кофейни, кафе — только если кофеен нет
  for (const type of tpl?.placeTypes || []) {
    const places = await Place.find({ category: type }).lean();
    const maxDistanceM = group.kind === 'skiing' || type === 'Горнолыжка' ? OUTDOOR_TRIP_RADIUS_M : MAX_PROPOSAL_PLACE_DISTANCE_M;
    const p = await closestToGroup(users, places, maxDistanceM);
    if (p) return { placeId: String(p._id), placeName: p.name, coords: [p.location.coordinates[1], p.location.coordinates[0]] as [number, number] };
  }
  const city = groupCityInfo(users);
  if (city.minsk) {
    const fb = PROPOSAL_FALLBACK_PLACES[group.kind];
    return fb ? { placeName: fb.name, coords: fb.coords, note: fb.note } : null;
  }
  if (group.kind === 'walk') {
    return {
      placeName: `${city.cityName}, в центре`,
      coords: city.coords,
      note: 'Встречаемся в центре, а точный ориентир выберем вместе 🚶',
      canSuggestPlace: true
    };
  }
  return {
    placeName: `${city.cityName}, в центре (место выберем вместе)`,
    coords: city.coords,
    note: 'Знаешь классное место? Нажми «📍 Предложить место» ниже (лучше со ссылкой из Яндекс Карт) или выберем вместе, когда соберёмся 🙂',
    canSuggestPlace: true
  };
}

// Создать предложение для группы (force — по кнопке автора, даже если людей меньше порога)
type ProposalPlace = { placeId?: string; placeName: string; coords: [number, number]; note?: string; canSuggestPlace?: boolean };

export async function proposeForGroup(group: IWishGroup, force = false, override?: ProposalPlace): Promise<boolean> {
  if (group.status !== 'open' || group.proposal) return false;
  if (!force && (await groupSize(group._id)) < proposeAt()) return false;
  const times = proposalSlots(group, leadHoursFor(group), 3);
  if (!times.length) return false;
  const place = override || (await placeFor(group));
  if (!place) {
    // Нет подходящего места (например, свой вид в Минске): спрашиваем группу — первая присланная ссылка станет местом сходки
    if (!group.askPlaceAt) {
      await WishGroup.updateOne({ _id: group._id }, { $set: { askPlaceAt: new Date() } });
      await Wish.updateMany({ groupId: group._id, status: 'matched' }, { $set: { pending: 'askplace' } });
    }
    if (!group.noPlaceNotifiedAt) {
      await WishGroup.updateOne({ _id: group._id }, { $set: { noPlaceNotifiedAt: new Date() } });
      const what = await phraseFor(group.kind, group.sport);
      const city = groupCityInfo(await loadGroupUsers(group));
      for (const id of adminIds()) {
        sendTelegramMessage(id, SG.adminAsked(escapeHtml(what), await groupSize(group._id), escapeHtml(city.cityName)), 'Открыть «ГУЛЯЙ!»', '?tab=places');
      }
    }
    return false;
  }
  await WishGroup.updateOne(
    { _id: group._id, proposal: { $exists: false } },
    {
      $set: { proposal: { options: times.map((at) => ({ at, yes: [] })), ...place, no: [], createdAt: new Date() } },
      $unset: { askPlaceAt: 1 }
    }
  );
  await Wish.updateMany({ groupId: group._id, status: 'matched' }, { $set: { pending: 'proposal' } });
  return true;
}

// У старых сообщений есть только индекс. После повторного предложения на его месте
// может быть другая дата, поэтому новые кнопки также содержат время начала.
const slotButton = (action: 'yes' | 'solo', group: IWishGroup, index: number) =>
  `prp:${action}:${group._id}:${index}:${+group.proposal!.options[index].at}`;

function openSlot(group: IWishGroup, index: number) {
  return {
    _id: group._id, status: 'open',
    'proposal.createdAt': group.proposal!.createdAt,
    [`proposal.options.${index}.at`]: { $eq: group.proposal!.options[index].at, $gt: new Date() }
  };
}

// Текст предложения: место и варианты времени кнопками
async function offerMessage(group: IWishGroup) {
  const p = group.proposal!;
  const what = await phraseFor(group.kind, group.sport);
  const size = await groupSize(group._id);
  const now = Date.now();
  const slots = p.options.map((o, index) => ({ at: o.at, index })).filter(o => +o.at > now);
  if (!slots.length) return null;
  return {
    html: (group.proposalRounds ? `${T.reofferLead}\n\n` : '') + T.offer(size, escapeHtml(what), escapeHtml(p.placeName), p.note, slots.map((o) => formatWhen(o.at)), CONFIRM_MIN()),
    rows: [
      ...slots.map(({ at, index }) => [{ text: T.optionBtn(shortWhen(at)), data: slotButton('yes', group, index) }]),
      [{ text: T.ownBtn, data: `prp:own:${group._id}` }],
      [{ text: T.noBtn, data: `prp:no:${group._id}` }],
      ...(p.canSuggestPlace ? [[{ text: SG.groupAskBtn, path: `?wishGroup=${group._id}&suggest=1` }]] : []),
      [{ text: T.whoBtn, path: `?wishGroup=${group._id}` }]
    ] as Btn[][]
  };
}

// Набралось «Пойду» — создаём официальную сходку от ГУЛЯЙ!
async function createEventFromProposal(snapshot: IWishGroup, optionIndex: number, minimum: number, onCreated?: () => void) {
  // Один и тот же барьер для «Пойду», самостоятельной публикации и фонового выбора.
  const group = await WishGroup.findOneAndUpdate(
    openSlot(snapshot, optionIndex), { $set: { status: 'fulfilled' } }, { new: true }
  );
  if (!group) return false;
  const p = group.proposal!;
  const option = p.options[optionIndex];
  const yesUsers = await User.find({
    telegramId: { $in: option.yes },
    hasAgreedToRules: true,
    isBanned: { $ne: true }
  }).lean();
  const yesIds = yesUsers.map((u) => u.telegramId);
  const ineligibleIds = option.yes.filter((id) => !yesIds.includes(id));
  if (ineligibleIds.length || yesIds.length < minimum) {
    await WishGroup.updateOne(
      { _id: group._id },
      {
        ...(ineligibleIds.length ? { $pull: { 'proposal.options.$[].yes': { $in: ineligibleIds } } } : {}),
        ...(yesIds.length < minimum ? { $set: { status: 'open' } } : {})
      }
    );
    if (yesIds.length < minimum) return false;
  }
  const tpl = await EventTemplate.findOne({ key: group.kind }).lean();
  const subField = (tpl?.fields || []).find((f: any) => f.type === 'select' && f.required);
  const extrasRaw = subField && group.sport ? { [subField.key]: group.sport } : {};
  const built = tpl ? buildExtras(tpl.fields || [], extrasRaw) : { extras: {}, badges: [] as string[] };
  // Название и описание из шаблона, {спорт} и т.п. — из вида спорта
  const fill = (text: string) =>
    text.replace(/\{([^}]+)\}/g, (_, token) => {
      const f = (tpl?.fields || []).find((x: any) => x.token === token);
      const opt = f?.options?.find((o: any) => o.value === (extrasRaw as any)[f.key] || o.value === f.default);
      return opt ? opt.say ?? opt.label : '';
    }).replace(/\s{2,}/g, ' ').trim();
  const hasAllTokens = !/\{[^}]+\}/.test(tpl?.title || '') || Boolean(group.sport);
  // «Своё» желание: название — сам текст («Караоке»), шаблон «Своя идея» тут не подсказчик
  const isCustom = group.kind === CUSTOM_WISH;
  const customText = isCustom ? (group.sport || '').replace(/^./, (c) => c.toUpperCase()) : '';
  const title = isCustom ? customText : (hasAllTokens ? fill(tpl?.title || '') : tpl?.fallbackTitle) || (await phraseFor(group.kind, group.sport));
  const description = [fill(tpl?.description || ''), p.note].filter(Boolean).join('\n\n') || 'Сходка из «Хочу сходить»';

  // Хозяин встречи — первый, кто нажал «Пойду» (а не автор проекта): он в списке и может написать остальным
  const host = yesUsers.find((u) => u.telegramId === option.yes[0]) || yesUsers[0];
  const maxParticipants = Math.max(tpl?.seats || 0, (await groupSize(group._id)) + 2);
  // Пока читали анкеты и шаблон, последний доступный момент мог пройти.
  if (!(+option.at > Date.now())) {
    await WishGroup.updateOne(
      { _id: group._id, status: 'fulfilled', meetupId: { $exists: false }, 'proposal.createdAt': p.createdAt },
      { $set: { status: 'open' } }
    );
    return false;
  }
  const event = await Event.create({
    title: title.slice(0, 100),
    description: description.slice(0, 600),
    category: isCustom ? 'other' : tpl?.category || 'other',
    customCategory: isCustom ? customText.slice(0, 30) : tpl?.category ? '' : tpl?.name || '',
    tags: tpl?.tags || [],
    placeId: p.placeId,
    templateId: tpl?.key,
    durationMinutes: tpl?.durationMinutes || 0,
    extras: built.extras,
    badges: built.badges,
    isPaid: Boolean(tpl?.paid),
    locationName: p.placeName,
    location: { type: 'Point', coordinates: [p.coords[1], p.coords[0]] },
    dateTime: option.at,
    creator: { telegramId: host.telegramId, name: host.firstName, username: host.username, avatarUrl: host.avatarUrl || '' },
    participants: yesUsers.map((u) => ({ telegramId: u.telegramId, name: u.firstName, username: u.username, avatarUrl: u.avatarUrl || '', joinedAt: new Date() })),
    maxParticipants,
    isActive: true
  });

  const eventId = String(event._id);
  await WishGroup.updateOne({ _id: group._id }, { $set: { status: 'fulfilled', meetupId: eventId } });
  await Wish.updateMany({ groupId: group._id, telegramId: { $in: yesIds } }, { $set: { status: 'fulfilled', meetupId: eventId, pending: null } });
  // Остальным (не ответили или выбрали другое время) — «Сходку собрали», кроме «Не смогу ни в один»
  await Wish.updateMany({ groupId: group._id, telegramId: { $nin: [...yesIds, ...ineligibleIds, ...p.no] }, status: 'matched' }, { $set: { meetupId: eventId, pending: 'built' } });

  onCreated?.();
  const when = formatWhen(event.dateTime);
  for (const id of yesIds) {
    if (+event.dateTime <= Date.now()) break;
    const text = id === host?.telegramId ? T.createdForHost(escapeHtml(event.title), when, escapeHtml(event.locationName)) : T.createdForYes(escapeHtml(event.title), when, escapeHtml(event.locationName));
    await sendWithButtons(id, text, [[{ text: T.openEvent, path: `?event=${eventId}` }]]);
  }
  const city = groupCityInfo(yesUsers);
  for (const id of adminIds()) {
    if (+event.dateTime <= Date.now()) break;
    sendTelegramMessage(id, T.adminCreated(escapeHtml(event.title), when, yesIds.length, escapeHtml(city.cityName)), T.openEvent, `?event=${eventId}`);
  }
  return true;
}

/* ---------- Догоняем предложения: собрать встречу или напомнить ---------- */

const REMIND_AFTER = 4 * HOUR;   // не ответил на предложение — один раз напоминаем
const WINNER_AFTER = 12 * HOUR;  // голоса разошлись — собираем на варианте, где больше всего «Пойду» (от двух)
const SOLO_AFTER = 12 * HOUR;    // «Пойду» только у одного — спрашиваем его, опубликовать ли сходку
const MAX_ROUNDS = 2;            // сколько раз предлагаем новое время, если прежние варианты прошли

// Вариант с наибольшим числом «Пойду» среди тех, что ещё впереди (с запасом в 2 часа)
const bestOption = (g: IWishGroup) => {
  let best = -1;
  let yes = 0;
  g.proposal!.options.forEach((o, i) => {
    if (!(+o.at >= Date.now() + 2 * HOUR)) return;
    if (o.yes.length > yes) {
      best = i;
      yes = o.yes.length;
    }
  });
  return { best, yes };
};

export async function followUpProposals() {
  for (const g of await WishGroup.find({ status: 'open', proposal: { $exists: true } })) {
    const p = g.proposal!;
    const age = Date.now() - new Date(p.createdAt || Date.now()).getTime();
    const { best, yes } = bestOption(g);

    // Все варианты прошли, а окно группы ещё открыто — предлагаем новое время (не больше MAX_ROUNDS раз)
    if (best < 0 && !p.options.some((o) => new Date(o.at).getTime() > Date.now() + 2 * HOUR) && (g.proposalRounds || 0) < MAX_ROUNDS) {
      const reset = await WishGroup.findOneAndUpdate(
        { _id: g._id, status: 'open', 'proposal.createdAt': p.createdAt },
        { $unset: { proposal: 1 }, $inc: { proposalRounds: 1 } },
        { new: true }
      );
      if (reset) await proposeForGroup(reset, true); // отправит runProposals через pending: 'proposal'
      continue;
    }
    // Порог набран (например, после снижения CONFIRM_MIN) или время вышло и есть хотя бы двое — собираем
    if (best >= 0 && (yes >= CONFIRM_MIN() || (age > WINNER_AFTER && yes >= 2))) {
      await createEventFromProposal(g, best, age > WINNER_AFTER ? 2 : CONFIRM_MIN());
      continue;
    }
    // «Пойду» только у одного: спрашиваем его, опубликовать ли сходку — остальные увидят и присоединятся
    if (best >= 0 && yes === 1 && age > SOLO_AFTER && !p.soloAskedAt) {
      await WishGroup.updateOne({ _id: g._id }, { $set: { 'proposal.soloAskedAt': new Date() } });
      const option = p.options[best];
      await sendWithButtons(option.yes[0], T.soloAsk(escapeHtml(await phraseFor(g.kind, g.sport)), formatWhen(option.at), escapeHtml(p.placeName), await groupSize(g._id)), [
        [{ text: T.soloYesBtn, data: slotButton('solo', g, best) }],
        [{ text: T.soloWaitBtn, data: `prp:wait:${g._id}` }]
      ]);
      continue;
    }
    // Один раз напоминаем тем, кто не нажал ни одного варианта
    if (age > REMIND_AFTER && !p.remindedAt) {
      await WishGroup.updateOne({ _id: g._id }, { $set: { 'proposal.remindedAt': new Date() } });
      const answered = new Set([...p.no, ...p.options.flatMap((o) => o.yes)]);
      const silent = (await Wish.find({ groupId: g._id, status: 'matched' }, { telegramId: 1 }).lean()).map((w) => w.telegramId).filter((id) => !answered.has(id));
      if (!silent.length) continue;
      const what = escapeHtml(await phraseFor(g.kind, g.sport));
      const when = best >= 0 ? formatWhen(p.options[best].at) : '';
      const msg = await offerMessage(g);
      if (!msg) continue;
      for (const id of silent) {
        await sendWithButtons(id, T.remind(yes, what, when, escapeHtml(p.placeName)), msg.rows);
        await new Promise((r) => setTimeout(r, 60));
      }
    }
  }
}

/* ---------- Цикл: предложить, отправить днём ---------- */

let running = false;
export async function runProposals() {
  if (running) return;
  running = true;
  try {
    // 1. Группы, где набралось достаточно людей, а предложения ещё нет
    for (const g of await WishGroup.find({ status: 'open', proposal: { $exists: false }, windowEnd: { $gt: new Date() } })) await proposeForGroup(g);

    // Присоединились к группе уже после предложения — им тоже предложение, а не «соберите сами»
    const withProposal = await WishGroup.find({ status: 'open', proposal: { $exists: true } }, { _id: 1 }).lean();
    if (withProposal.length) {
      await Wish.updateMany({ groupId: { $in: withProposal.map((g) => g._id) }, status: 'matched', pending: { $in: ['match', 'askplace'] } }, { $set: { pending: 'proposal' } });
    }
    const asking = await WishGroup.find({ status: 'open', proposal: { $exists: false }, askPlaceAt: { $exists: true } }, { _id: 1 }).lean();
    if (asking.length) {
      await Wish.updateMany({ groupId: { $in: asking.map((g) => g._id) }, status: 'matched', pending: 'match' }, { $set: { pending: 'askplace' } });
    }

    // 2. Отправляем днём
    if (!process.env.TELEGRAM_BOT_TOKEN || !isDaytime()) return;
    // Собрать встречу, где голосов уже хватает, или напомнить молчащим
    await followUpProposals();
    // Места нет — просим группу прислать ссылку
    for (const w of await Wish.find({ pending: 'askplace', status: 'matched' })) {
      const g = await WishGroup.findById(w.groupId);
      w.pending = null;
      await w.save();
      if (!g || g.status !== 'open' || g.proposal) continue;
      await sendWithButtons(w.telegramId, SG.groupAsk(await groupSize(g._id), escapeHtml(await phraseFor(g.kind, g.sport))), [
        [{ text: SG.groupAskBtn, path: `?wishGroup=${g._id}&suggest=1` }],
        [{ text: T.whoBtn, path: `?wishGroup=${g._id}` }]
      ]);
      await new Promise((r) => setTimeout(r, 60));
    }

    // Своё время от человека из группы — остальным (кроме автора и уже записавшихся на это время)
    for (const g of await WishGroup.find({ status: 'open', 'proposal.notify.0': { $exists: true } })) {
      const p = g.proposal!;
      await WishGroup.updateOne({ _id: g._id }, { $set: { 'proposal.notify': [] } });
      const what = escapeHtml(await phraseFor(g.kind, g.sport));
      const members = (await Wish.find({ groupId: g._id, status: 'matched' }, { telegramId: 1 }).lean()).map((w) => w.telegramId);
      for (const idx of p.notify || []) {
        const o = p.options[idx];
        if (!o || new Date(o.at).getTime() < Date.now() + HOUR) continue;
        const author = o.by ? await User.findOne({ telegramId: o.by }, { firstName: 1 }).lean() : null;
        const when = shortWhen(new Date(o.at));
        for (const id of members.filter((m) => m !== o.by && !o.yes.includes(m))) {
          await sendWithButtons(id, T.ownNotify(escapeHtml(author?.firstName || 'Кто-то из группы'), what, formatWhen(new Date(o.at)), escapeHtml(p.placeName)), [
            [{ text: T.ownGoBtn(when), data: slotButton('yes', g, idx) }],
            [{ text: T.ownBtn, data: `prp:own:${g._id}` }],
            [{ text: T.whoBtn, path: `?wishGroup=${g._id}` }]
          ]);
          await new Promise((r) => setTimeout(r, 60));
        }
      }
    }

    for (const w of await Wish.find({ pending: 'proposal', status: 'matched' })) {
      const g = await WishGroup.findById(w.groupId);
      w.pending = null;
      await w.save();
      if (!g || g.status !== 'open' || !g.proposal) continue;
      const msg = await offerMessage(g);
      if (!msg) continue;
      await sendWithButtons(w.telegramId, msg.html, msg.rows);
      await new Promise((r) => setTimeout(r, 60));
    }
  } finally {
    running = false;
  }
}

export function startProposalLoop() {
  // Группа доросла до порога — сразу предложение, без промежуточного «соберите сами»
  setAfterMatch(async (groupId) => {
    const g = await WishGroup.findById(groupId);
    if (g && (await proposeForGroup(g))) runProposals().catch(() => {});
  });
  const run = () => runProposals().catch((err) => console.warn('⚠️ Предложения «Хочу сходить»:', err?.message || err));
  setTimeout(run, 4 * 60 * 1000);
  setInterval(run, 10 * 60 * 1000);
}

/* ---------- Кнопки ---------- */

export async function handleProposalCallback(query: any): Promise<boolean> {
  const data: string = query.data || '';
  if (!data.startsWith('prp:') && !data.startsWith('prpa:')) return false;
  const fromId: number = query.from?.id;
  const answer = (text = '') =>
    telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: query.id, text })
    }).catch(() => {});

  // Кнопки автора из /wishes: prpa:<группа>
  if (data.startsWith('prpa:')) {
    if (!isAdmin(fromId)) return answer(), true;
    const g = mongoose.Types.ObjectId.isValid(data.slice(5)) ? await WishGroup.findById(data.slice(5)) : null;
    const ok = g ? await proposeForGroup(g, true) : false;
    answer(ok ? T.proposedNow : T.cantPropose);
    if (ok) runProposals().catch(() => {});
    return true;
  }

  const [, action, id, idxRaw, stamp] = data.split(':');
  const g = mongoose.Types.ObjectId.isValid(id) ? await WishGroup.findById(id) : null;
  const inGroup = g ? await Wish.exists({ groupId: g._id, telegramId: fromId }) : null;
  if (!g || !g.proposal || !inGroup) return answer(T.gone), true;
  const idx = Number(idxRaw);
  const option = g.proposal.options[idx];
  if (action === 'yes' || action === 'solo') {
    if (!Number.isInteger(idx) || !option || !(+option.at > Date.now())) return answer(T.gone), true;
    if (stamp === undefined ? !!g.proposalRounds : stamp !== String(+option.at)) return answer(T.gone), true;
  }
  const fromUser = action === 'yes' || action === 'solo' ? await User.findOne({ telegramId: fromId }).lean() : null;
  if (action === 'yes' || action === 'solo') {
    const accountError = joinAccountError(fromUser);
    if (accountError) return answer(accountError), true;
  }

  // Сходку уже собрали: «Пойду» на то же время — записываем, на другое — подсказываем
  if (g.status === 'fulfilled' && g.meetupId && action === 'yes') {
    const ev = mongoose.Types.ObjectId.isValid(g.meetupId) ? await Event.findById(g.meetupId) : null;
    if (!ev || !ev.isActive || !(+ev.dateTime > Date.now())) return answer(T.gone), true;
    if (ev.dateTime.getTime() !== new Date(option.at).getTime()) return answer(T.otherTime(formatWhen(ev.dateTime))), true;
    if (!ev.participants.some((p) => p.telegramId === fromId)) {
      const joined = await joinEvent(ev, fromUser, { id: fromId, first_name: query.from?.first_name }, { guests: 0, withKids: false });
      if (!joined.ok) return answer(joined.error), true;
      await Wish.updateMany({ groupId: g._id, telegramId: fromId }, { $set: { status: 'fulfilled', meetupId: g.meetupId, pending: null } });
    }
    answer(ev.participants.some((p) => p.telegramId === fromId && participantPending(ev, p)) ? 'Заявка ждёт подтверждения организатора' : T.lateJoin);
    return true;
  }
  if (g.status !== 'open') return answer(T.gone), true;

  // «Предложить своё время»: ждём ответ текстом (handleOwnTimeReply)
  if (action === 'own') {
    if (g.proposal.options.length >= OWN_MAX_OPTIONS) return answer(T.ownTooMany), true;
    if (g.proposal.options.filter((o) => o.by === fromId).length >= OWN_PER_PERSON) return answer(T.ownLimit), true;
    await WishGroup.updateOne({ _id: g._id }, { $set: { [`proposal.timeAsk.${fromId}`]: new Date() } });
    answer();
    await sendWithButtons(fromId, T.ownAsk(escapeHtml(await phraseFor(g.kind, g.sport))), []);
    return true;
  }

  // Ответ единственного «Пойду»: опубликовать сходку сейчас или подождать
  if (action === 'wait') return answer(T.soloWaitOk), true;
  if (action === 'solo') {
    const picked = g.proposal.options[idx];
    // Публиковать может только тот, кто нажал «Пойду» на это время, и пока до него больше часа
    if (!picked?.yes.includes(fromId) || new Date(picked.at).getTime() < Date.now() + HOUR) return answer(T.gone), true;
    answer(await createEventFromProposal(g, idx, 1) ? T.soloDone : T.gone);
    return true;
  }

  if (action === 'no') {
    // «Не смогу ни в один»: снимаем все мои «Пойду»
    const pulls = Object.fromEntries(g.proposal.options.map((_, i) => [`proposal.options.${i}.yes`, fromId]));
    await WishGroup.updateOne({ _id: g._id, status: 'open' }, { $addToSet: { 'proposal.no': fromId }, $pull: pulls });
    answer(T.noAck);
    await sendWithButtons(fromId, T.noOk, [
      [{ text: T.ownBtn, data: `prp:own:${g._id}` }],
      [{ text: T.wishBtn, path: '?want=1' }]
    ]);
    return true;
  }

  if (action !== 'yes') return answer(T.gone), true;
  const updated = await WishGroup.findOneAndUpdate(
    openSlot(g, idx),
    { $addToSet: { [`proposal.options.${idx}.yes`]: fromId }, $pull: { 'proposal.no': fromId } },
    { new: true }
  );
  if (!updated?.proposal || !(+updated.proposal.options[idx].at > Date.now())) return answer(T.gone), true;
  const yes = updated.proposal.options[idx].yes.length;
  const minimum = CONFIRM_MIN();
  const confirm = () => answer(T.yesOk(yes, minimum, shortWhen(option.at)));
  if (yes < minimum) confirm();
  else if (!(await createEventFromProposal(updated, idx, minimum, confirm))) answer(T.gone);
  return true;
}

/* ---------- Своё время от человека из группы ---------- */

const OWN_MAX_OPTIONS = 6;          // 3 от бота и до 3 от людей
const OWN_PER_PERSON = 2;           // один человек — не больше двух своих вариантов
const OWN_ASK_TTL = HOUR;           // сколько ждём ответ после «Предложить своё время»
const OWN_MIN_LEAD = 2 * HOUR;      // чтобы остальные успели ответить
const OWN_MAX_AHEAD = 21 * 24 * HOUR;

// Ответ на «Предложить своё время»: «пятница 19:00» → новый вариант с моим «Пойду», остальным — днём
export async function handleOwnTimeReply(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  const fromId: number = message.from?.id;
  if (!text || text.startsWith('/') || !fromId) return false;
  const askKey = `proposal.timeAsk.${fromId}`;
  const g = await WishGroup.findOne({ status: 'open', [askKey]: { $gte: new Date(Date.now() - OWN_ASK_TTL) } }).sort({ [askKey]: -1 });
  if (!g?.proposal) return false;
  const reply = (html: string) => sendWithButtons(message.chat.id, html, []);

  if (/^(адмена|адмяніць|скасаваць|не трэба|перадумаў|перадумала|отмена|отменить|не надо|передумал)/i.test(text)) {
    await WishGroup.updateOne({ _id: g._id }, { $unset: { [askKey]: 1 } });
    await reply(T.ownCancelled);
    return true;
  }
  // Не разобрали или время не подходит — ждём следующий ответ
  const parsed = parseRuTime(text);
  if ('error' in parsed) return await reply(parsed.error === 'noTime' ? T.ownNoTime : T.ownBad), true;
  const at = parsed.at;
  if (at.getTime() < Date.now() + OWN_MIN_LEAD) return await reply(T.ownTooSoon), true;
  if (at.getTime() > Date.now() + OWN_MAX_AHEAD) return await reply(T.ownTooFar), true;

  // Такое время уже есть — просто «Пойду» на него
  const same = g.proposal.options.findIndex((o) => new Date(o.at).getTime() === at.getTime());
  if (same >= 0) {
    const vote = await WishGroup.updateOne(openSlot(g, same), { $addToSet: { [`proposal.options.${same}.yes`]: fromId }, $pull: { 'proposal.no': fromId }, $unset: { [askKey]: 1 } });
    await reply(vote.matchedCount ? T.ownExists(shortWhen(at)) : T.gone);
    return true;
  }
  const updated = await WishGroup.findOneAndUpdate(
    { _id: g._id, status: 'open', [`proposal.options.${OWN_MAX_OPTIONS - 1}`]: { $exists: false } },
    { $push: { 'proposal.options': { at, yes: [fromId], by: fromId } }, $pull: { 'proposal.no': fromId }, $unset: { [askKey]: 1 } },
    { new: true }
  );
  if (!updated?.proposal) {
    await WishGroup.updateOne({ _id: g._id }, { $unset: { [askKey]: 1 } });
    await reply(T.ownTooMany);
    return true;
  }
  await WishGroup.updateOne({ _id: g._id }, { $addToSet: { 'proposal.notify': updated.proposal.options.length - 1 } });
  await reply(T.ownAdded(shortWhen(at), CONFIRM_MIN()));
  runProposals().catch(() => {});
  return true;
}

/* ---------- /wishes — для автора ---------- */

export async function handleWishesCommand(message: any): Promise<boolean> {
  if (!/^\/wishes\b/i.test((message.text || '').trim()) || !isAdmin(message.from?.id)) return false;
  const groups = await WishGroup.find({ status: 'open', windowEnd: { $gt: new Date() } }).sort({ createdAt: 1 });
  if (!groups.length) {
    await sendWithButtons(message.chat.id, `${T.listTitle}\n\n${T.listEmpty}`, []);
    return true;
  }
  const lines = [T.listTitle, ''];
  const rows: Btn[][] = [];
  for (const g of groups) {
    const what = await phraseFor(g.kind, g.sport);
    const sample = await Wish.findOne({ groupId: g._id }).lean();
    const city = groupCityInfo(await loadGroupUsers(g));
    const state = g.proposal
      ? T.stateProposed(g.proposal.options.map((o) => `${shortWhen(new Date(o.at))} ✅ ${o.yes.length}`).join(', '), g.proposal.no.length)
      : T.stateNone;
    lines.push(T.listLine(escapeHtml(what), W.when[sample?.timeWindow || 'week'], await groupSize(g._id), state, escapeHtml(city.cityName)));
    if (!g.proposal) rows.push([{ text: T.proposeBtn(what), data: `prpa:${g._id}` }]);
    rows.push([{ text: T.buildBtn(what), path: buildPath(g) }]);
  }
  await sendWithButtons(message.chat.id, lines.join('\n'), rows);
  return true;
}

/* ---------- Ответ группы: ссылка на место ---------- */

// Предложить место группе (ответом боту или из приложения). Возвращает текст ответа человеку
export async function suggestGroupPlace(
  group: IWishGroup,
  fromId: number,
  text: string,
  extra?: { coords?: [number, number] | null; description?: string }
): Promise<{ ok: boolean; published?: boolean; message: string }> {
  if (group.proposal && !group.proposal.canSuggestPlace) {
    return { ok: false, message: SG.groupAlready(group.proposal.placeName) };
  }
  const sender = await User.findOne({ telegramId: fromId }, { cityName: 1 }).lean();
  const parsed = await parsePlaceText(text, sender?.cityName || 'Минск', extra?.coords);
  if (!parsed) return { ok: false, message: SG.notFound };
  const tpl = await EventTemplate.findOne({ key: group.kind }, { placeTypes: 1 }).lean();
  const what = await phraseFor(group.kind, group.sport);
  let created: { published: boolean; placeId?: string } = { published: false };
  try {
    created = await suggestPlace(fromId, parsed, tpl?.placeTypes?.[0] || '', SG.fromGroup(what), extra?.description || '');
  } catch (err: any) {
    if (err?.userMessage) return { ok: false, message: err.userMessage };
  }

  if (group.proposal?.canSuggestPlace) {
    const updated = await WishGroup.findOneAndUpdate(
      { _id: group._id, status: 'open', 'proposal.canSuggestPlace': true },
      {
        $set: {
          'proposal.placeName': parsed.name,
          'proposal.coords': parsed.coords,
          'proposal.canSuggestPlace': false,
          ...(created.placeId ? { 'proposal.placeId': created.placeId } : {})
        },
        $unset: { 'proposal.note': 1 }
      },
      { new: true }
    );
    if (!updated) {
      const fresh = await WishGroup.findById(group._id).lean();
      return { ok: false, message: SG.groupAlready(fresh?.proposal?.placeName || parsed.name) };
    }
    return { ok: true, published: created.published, message: SG.groupPlaceUpdated(parsed.name, created.published) };
  }

  const ok = await proposeForGroup(group, true, {
    ...(created.placeId ? { placeId: created.placeId } : {}),
    placeName: parsed.name,
    coords: parsed.coords
  });
  if (ok) runProposals().catch(() => {});
  return { ok, published: created.published, message: ok ? SG.groupThanks(parsed.name) : SG.thanks };
}

// Человек из группы прислал ссылку на место — ставим это место для встречи
export async function handleGroupPlaceReply(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  const fromId: number = message.from?.id;
  if (!text || text.startsWith('/') || !fromId) return false;
  const wishes = await Wish.find({ telegramId: fromId, status: 'matched', groupId: { $exists: true } }).lean();
  if (!wishes.length) return false;
  const url = text.match(/https?:\/\/\S+/)?.[0];
  const hasYandexUrl = Boolean(url && isYandexMapsLink(url));
  const since = new Date(Date.now() - 3 * 24 * HOUR);
  const groups = await WishGroup.find({
    _id: { $in: wishes.map((w) => w.groupId) },
    status: 'open',
    $or: [
      { askPlaceAt: { $gte: since } },
      ...(hasYandexUrl ? [{ 'proposal.canSuggestPlace': true, 'proposal.createdAt': { $gte: since } }] : [])
    ]
  });
  const group = groups[0];
  if (!group) return false;
  const res = await suggestGroupPlace(group, fromId, text);
  await sendWithButtons(message.chat.id, escapeHtml(res.message), []);
  return true;
}

// Из приложения: POST /api/wishes/groups/:id/place { text, coords?, description? }
export function setupProposalRoutes(app: Express) {
  app.post('/api/wishes/groups/:id/place', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      const myId = req.telegramUser!.id;
      const group = mongoose.Types.ObjectId.isValid(id) ? await WishGroup.findById(id) : null;
      if (!group || group.status !== 'open' || !(await Wish.exists({ groupId: group._id, telegramId: myId }))) return res.status(404).json({ error: SG.notFound });
      const text = String(req.body?.text || '').slice(0, 500);
      if (!text.trim()) return res.status(400).json({ error: SG.needLink });
      const rawCoords = req.body?.coords;
      const coords =
        Array.isArray(rawCoords) && rawCoords.length === 2 && Number.isFinite(Number(rawCoords[0])) && Number.isFinite(Number(rawCoords[1]))
          ? ([Number(rawCoords[0]), Number(rawCoords[1])] as [number, number])
          : null;
      const description = typeof req.body?.description === 'string' ? req.body.description.slice(0, 300) : '';
      const result = await suggestGroupPlace(group, myId, text, { coords, description });
      if (!result.ok && (!group.proposal || group.proposal.canSuggestPlace)) return res.status(400).json({ error: result.message });
      res.json(result);
    } catch {
      res.status(500).json({ error: SG.notFound });
    }
  });
}

// Один раз: у старых встреч из «Хочу сходить», где бот ставил автора проекта организатором без его участия, передаём первому участнику
export async function fixAutoMeetupHosts() {
  try {
    const KEY = 'fix-auto-meetup-hosts-2026-12-23';
    const migrations = mongoose.connection.db?.collection('migrations');
    if (migrations && (await migrations.findOne({ key: KEY }))) return;

    const groups = await WishGroup.find({ meetupId: { $exists: true } }, { meetupId: 1 }).lean();
    const admins = adminIds();
    for (const g of groups) {
      if (!g.meetupId || !mongoose.Types.ObjectId.isValid(g.meetupId)) continue;
      const ev = await Event.findById(g.meetupId);
      if (!ev || !admins.includes(Number(ev.creator.telegramId))) continue;
      // Если админ сам записан участником этой встречи (сам идёт по «Хочу сходить»), он настоящий организатор — не трогаем
      if (ev.participants.some((p) => Number(p.telegramId) === Number(ev.creator.telegramId))) continue;
      const first = ev.participants.find((p) => !participantPending(ev, p) && !admins.includes(p.telegramId));
      if (!first) continue;
      ev.creator = { telegramId: first.telegramId, name: first.name, username: first.username, avatarUrl: first.avatarUrl || '' } as any;
      await Event.updateOne({ _id: ev._id }, { $set: { creator: ev.creator } });
      sendWithButtons(first.telegramId, T.createdForHost(escapeHtml(ev.title), formatWhen(ev.dateTime), escapeHtml(ev.locationName)), [[{ text: T.openEvent, path: `?event=${ev._id}` }]]).catch(() => {});
      console.log(`✅ Организатор выбран`);
    }
    if (migrations) await migrations.insertOne({ key: KEY, at: new Date() });
  } catch (err: any) {
    console.warn('⚠️ Хозяева встреч:', err?.message || err);
  }
}
