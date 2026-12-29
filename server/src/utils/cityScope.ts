import { telegramFetch } from '../i18n/telegram';
import { Schema, model } from 'mongoose';
import { User } from '../models/User';
import { calculateDistanceMeters } from './geoUtils';
import { isKnownArea, isMinskUser, realPoint, userCityCenter } from './userLocation';
import { escapeHtml, sendTelegramMessage } from './telegramNotify';
import {
  BELARUS_CITIES,
  BelarusSettlement,
  CityKind,
  findCityByName,
  findCityBySlug,
  inBelarusBounds,
  inCityPhrase,
  searchBelarusCities
} from '../data/belarusCities';

export const CITY_IGNITE_GOAL = 15;
export const CITY_TOWN_IGNITE_GOAL = 10;
export const CITY_LOCAL_RADIUS_KM = 25;
export const CITY_EXPANDED_RADIUS_KM = 35;
export const CITY_EXPANDED_RADIUS_M = CITY_EXPANDED_RADIUS_KM * 1000;
export const OUTDOOR_TRIP_RADIUS_M = 65 * 1000;

export function igniteGoalForKind(kind?: CityKind | null): number {
  return kind === 'town' || kind === 'village' ? CITY_TOWN_IGNITE_GOAL : CITY_IGNITE_GOAL;
}

export function igniteGoalForCityId(cityId?: string | null, cityName?: string | null): number {
  const id = (cityId || 'minsk').trim().toLowerCase();
  if (id.startsWith('geo:')) return CITY_TOWN_IGNITE_GOAL;
  const known = findCityBySlug(id) || findCityByName(cityName);
  return igniteGoalForKind(known?.kind);
}

// Запись о том, что город уже «зажёгся» и поздравление жителям отправлено (строго один раз на город)
interface ICityIgnition {
  cityId: string;
  cityName: string;
  goal: number;
  countAtIgnition: number;
  ignitedAt: Date;
}

const CityIgnition = model<ICityIgnition>(
  'CityIgnition',
  new Schema<ICityIgnition>({
    cityId: { type: String, required: true, unique: true },
    cityName: { type: String, required: true },
    goal: { type: Number, required: true },
    countAtIgnition: { type: Number, required: true },
    ignitedAt: { type: Date, default: Date.now }
  })
);

// Запись о том, что первого человека в новом городе/селе уже поздравили от Миши (строго один раз на город)
interface ICityPioneer {
  cityId: string;
  cityName: string;
  telegramId: number;
  sentAt: Date;
}

const CityPioneer = model<ICityPioneer>(
  'CityPioneer',
  new Schema<ICityPioneer>({
    cityId: { type: String, required: true, unique: true },
    cityName: { type: String, required: true },
    telegramId: { type: Number, required: true },
    sentAt: { type: Date, default: Date.now }
  })
);

// Запись о том, что новичку в незажжённом городе уже отправили тёплое письмо от Миши (строго один раз на человека)
interface ICityFounderGreet {
  telegramId: number;
  cityId: string;
  cityName: string;
  sentAt: Date;
}

const CityFounderGreet = model<ICityFounderGreet>(
  'CityFounderGreet',
  new Schema<ICityFounderGreet>({
    telegramId: { type: Number, required: true, unique: true },
    cityId: { type: String, required: true },
    cityName: { type: String, required: true },
    sentAt: { type: Date, default: Date.now }
  })
);

export interface CityStatus {
  cityId: string;
  cityName: string;
  center: [number, number]; // [lat, lng]
  cityCount: number;
  cityGoal: number;
  ignited: boolean;
  radiusKm: number;
  inCity: string;
}

// Опорная точка человека [lng, lat] для проверки «в одном городе / в радиусе 35 км»
export function userAnchorLngLat(u: any): [number, number] {
  return realPoint(u) || userCityCenter(u);
}

export function arePointsWithinMeters(aLngLat: [number, number] | null | undefined, bLngLat: [number, number] | null | undefined, maxMeters = CITY_EXPANDED_RADIUS_M): boolean {
  if (!aLngLat || !bLngLat || aLngLat.length < 2 || bLngLat.length < 2) return false;
  return calculateDistanceMeters(aLngLat[1], aLngLat[0], bLngLat[1], bLngLat[0]) <= maxMeters;
}

export function isEventInUserReach(user: any, evCoordsLngLat?: number[] | null, category?: string, radiusKm = CITY_EXPANDED_RADIUS_KM): boolean {
  if (!evCoordsLngLat || evCoordsLngLat.length < 2) return true;
  const anchor = userAnchorLngLat(user);
  const maxM = category === 'trip_outdoors' ? Math.max(OUTDOOR_TRIP_RADIUS_M, radiusKm * 1000) : radiusKm * 1000;
  return calculateDistanceMeters(anchor[1], anchor[0], evCoordsLngLat[1], evCoordsLngLat[0]) <= maxM;
}

// Кэш числа людей по городам (обновляется раз в 90 секунд)
interface GeoSettlementBucket {
  cityId: string;
  cityName: string;
  lng: number;
  lat: number;
  count: number;
}

let countsCache: {
  at: number;
  bySlug: Map<string, number>;
  namesBySlug: Map<string, string>;
  geoPoints: Array<{ lng: number; lat: number; cityId: string; cityName: string }>;
  totalUsers: number;
} | null = null;

export function invalidateCityCountsCache() {
  countsCache = null;
}

// Если человек выбрал неминский город, пока старый сервер ещё не знал поле cityId,
// восстанавливаем cityId / cityName / cityCenter из areaName (не трогая минские районы и пригороды).
export async function backfillMissingCitiesFromAreaName(): Promise<number> {
  try {
    const candidates = await User.find(
      {
        $or: [{ cityId: { $exists: false } }, { cityId: null }, { cityId: '' }],
        areaName: { $exists: true, $nin: [null, '', 'Минск', 'Немига / Центр'] }
      },
      { _id: 1, areaName: 1 }
    ).lean();
    let updated = 0;
    for (const u of candidates) {
      const area = String(u.areaName || '').trim();
      if (!area || isKnownArea(area)) continue;
      const city = findCityByName(area);
      if (!city || city.slug === 'minsk') continue;
      await User.updateOne(
        { _id: u._id },
        { $set: { cityId: city.slug, cityName: city.name, cityCenter: [city.coords[1], city.coords[0]] } }
      );
      updated++;
    }
    if (updated) {
      invalidateCityCountsCache();
      console.log(`✅ Восстановлен город по areaName: ${updated}`);
    }
    return updated;
  } catch (err: any) {
    console.warn('⚠️ Восстановление города по areaName:', err?.message || err);
    return 0;
  }
}

async function loadCityCounts() {
  if (countsCache && Date.now() - countsCache.at < 90 * 1000) return countsCache;
  const users = await User.find(
    { hasAgreedToRules: true, isBanned: { $ne: true } },
    { cityId: 1, cityName: 1, cityCenter: 1 }
  ).lean();
  const bySlug = new Map<string, number>();
  const namesBySlug = new Map<string, string>();
  const geoPoints: Array<{ lng: number; lat: number; cityId: string; cityName: string }> = [];
  for (const u of users) {
    const id = (u.cityId || 'minsk').trim().toLowerCase() || 'minsk';
    bySlug.set(id, (bySlug.get(id) || 0) + 1);
    if (u.cityName && !namesBySlug.has(id)) namesBySlug.set(id, String(u.cityName).trim());
    if (id.startsWith('geo:') && Array.isArray(u.cityCenter) && u.cityCenter.length === 2) {
      geoPoints.push({
        lng: Number(u.cityCenter[0]),
        lat: Number(u.cityCenter[1]),
        cityId: id,
        cityName: String(u.cityName || 'Село').trim()
      });
    }
  }
  countsCache = { at: Date.now(), bySlug, namesBySlug, geoPoints, totalUsers: users.length };
  return countsCache;
}

export interface BelarusCityCluster {
  cityId: string;
  cityName: string;
  coords: [number, number]; // [lat, lng]
  count: number;
  goal: number;
  ignited: boolean;
}

// Живая сводка всех городов и сёл с людьми для обзорной карты «🇧🇾 Вся Беларусь»
export async function getBelarusMapOverview(): Promise<{ cities: BelarusCityCluster[]; totalUsers: number }> {
  const counts = await loadCityCounts();
  const cities: BelarusCityCluster[] = [];

  for (const [slug, count] of counts.bySlug.entries()) {
    if (count <= 0 || slug.startsWith('geo:')) continue;
    const known = findCityBySlug(slug) || findCityByName(counts.namesBySlug.get(slug));
    if (!known) continue;
    const goal = igniteGoalForKind(known.kind);
    cities.push({
      cityId: known.slug,
      cityName: known.name,
      coords: known.coords,
      count,
      goal,
      ignited: slug === 'minsk' || count >= goal
    });
  }

  // Группируем произвольные деревни (geo:...) в радиусе 8 км, чтобы соседние хутора собирались в один аккуратный кружок
  const geoBuckets: GeoSettlementBucket[] = [];
  for (const pt of counts.geoPoints) {
    const existing = geoBuckets.find((b) => calculateDistanceMeters(b.lat, b.lng, pt.lat, pt.lng) <= 8000);
    if (existing) {
      existing.count += 1;
    } else {
      geoBuckets.push({ cityId: pt.cityId, cityName: pt.cityName, lng: pt.lng, lat: pt.lat, count: 1 });
    }
  }
  for (const b of geoBuckets) {
    cities.push({
      cityId: b.cityId,
      cityName: b.cityName,
      coords: [b.lat, b.lng],
      count: b.count,
      goal: CITY_TOWN_IGNITE_GOAL,
      ignited: b.count >= CITY_TOWN_IGNITE_GOAL
    });
  }

  cities.sort((a, b) => b.count - a.count);
  return { cities, totalUsers: counts.totalUsers };
}

export async function cityStatusForUser(u: any): Promise<CityStatus> {
  const minsk = isMinskUser(u);
  const cityId = minsk ? 'minsk' : String(u?.cityId || 'minsk').trim().toLowerCase();
  const known = findCityBySlug(cityId) || findCityByName(u?.cityName);
  const cityName = known?.name || (u?.cityName ? String(u.cityName).trim() : 'Минск');
  const [cLng, cLat] = userCityCenter(u);
  const counts = await loadCityCounts();

  let cityCount = counts.bySlug.get(cityId) || 0;
  if (cityId.startsWith('geo:') && counts.geoPoints.length) {
    cityCount = counts.geoPoints.filter((pt) => calculateDistanceMeters(cLat, cLng, pt.lat, pt.lng) <= 8000).length;
  }
  // Сам текущий пользователь (в том числе на этапе черновика до сохранения)
  if (cityCount === 0 && u?.hasAgreedToRules) cityCount = 1;

  const cityGoal = cityId.startsWith('geo:') ? CITY_TOWN_IGNITE_GOAL : igniteGoalForKind(known?.kind);
  const ignited = minsk || cityCount >= cityGoal;
  const radiusKm = minsk ? CITY_LOCAL_RADIUS_KM : ignited ? CITY_LOCAL_RADIUS_KM : CITY_EXPANDED_RADIUS_KM;
  return {
    cityId,
    cityName,
    center: [cLat, cLng],
    cityCount,
    cityGoal,
    ignited,
    radiusKm,
    inCity: inCityPhrase(cityId, cityName)
  };
}

// Разовое праздничное уведомление «🎉 Город зажёгся!» с кнопкой первой встречи в 1 тап
export async function maybeCelebrateCityIgnition(status: CityStatus, adminIds: number[] = []): Promise<void> {
  if (!status || !status.ignited || status.cityId === 'minsk') return;
  if (await CityIgnition.exists({ cityId: status.cityId })) return;

  try {
    await CityIgnition.create({
      cityId: status.cityId,
      cityName: status.cityName,
      goal: status.cityGoal,
      countAtIgnition: status.cityCount
    });
  } catch (err: any) {
    if (err?.code === 11000) return; // Уже зажёгся параллельным запросом
    throw err;
  }

  for (const adminId of adminIds) {
    sendTelegramMessage(
      adminId,
      `🔥 <b>Город зажёгся!</b>\n\n` +
        `<b>${escapeHtml(status.cityName)}</b> набрал <b>${status.cityCount}</b> из ${status.cityGoal} человек!\n` +
        `Жителям ушло поздравление с предложением собраться на первый кофе или прогулку в выходные. Отличный повод для поста в Threads!`,
      'Открыть «ГУЛЯЙ!»'
    );
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');

  const query = status.cityId.startsWith('geo:')
    ? { hasAgreedToRules: true, isBanned: { $ne: true }, canMessage: { $ne: false }, cityId: /^geo:/ }
    : { hasAgreedToRules: true, isBanned: { $ne: true }, canMessage: { $ne: false }, cityId: status.cityId };

  const rawResidents = await User.find(query, { telegramId: 1, cityCenter: 1 }).limit(80).lean();
  const residents = status.cityId.startsWith('geo:')
    ? rawResidents.filter(
        (r) =>
          Array.isArray(r.cityCenter) &&
          r.cityCenter.length === 2 &&
          calculateDistanceMeters(status.center[0], status.center[1], r.cityCenter[1], r.cityCenter[0]) <= 8000
      )
    : rawResidents;

  const text =
    `🎉 <b>Ура! ${escapeHtml(status.cityName)} зажёгся на карте ГУЛЯЙ!</b>\n\n` +
    `Вас здесь уже <b>${status.cityCount}</b> человек! Самое время устроить первую тёплую встречу на этих выходных: просто выпить кофе или прогуляться компанией.\n\n` +
    `Нажми кнопку ниже, если не против присоединиться. Когда откликнутся 2-3 человека, я сам помогу вам выбрать удобное время и место 🤗`;

  const inline_keyboard = [
    [{ text: '☕ Хочу на кофе в выходные', callback_data: 'wshc:coffee:-:weekend' }],
    [{ text: '🚶 Хочу погулять в выходные', callback_data: 'wshc:walk:-:weekend' }],
    ...(appUrl ? [[{ text: '🗺 Посмотреть земляков на карте', web_app: { url: appUrl } }]] : [])
  ];

  for (const r of residents.slice(0, 50)) {
    await telegramFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: r.telegramId,
        text,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard }
      })
    }).catch(() => null);
    await new Promise((res) => setTimeout(res, 65));
  }
}

// Разовое тёплое поздравление новичкам в неминском городе/селе, пока город ещё не зажёгся (до 15 человек / 10 для сёл)
export async function maybeGreetCityPioneer(user: any, status: CityStatus): Promise<boolean> {
  if (!user?.telegramId || !user?.hasAgreedToRules || user?.isBanned || user?.canMessage === false) return false;
  if (!status || status.cityId === 'minsk' || status.ignited) return false;
  const tgId = Number(user.telegramId);
  if (await CityFounderGreet.exists({ telegramId: tgId })) return false;
  if (await CityPioneer.exists({ telegramId: tgId })) return false;

  try {
    await CityFounderGreet.create({
      telegramId: tgId,
      cityId: status.cityId,
      cityName: status.cityName
    });
  } catch (err: any) {
    if (err?.code === 11000) return false; // Уже отправили параллельным запросом
    throw err;
  }

  const safeSlug = /^[a-z0-9_-]{2,40}$/i.test(status.cityId) ? `_${status.cityId}` : '';
  const inviteBase = `https://gulyai.app/i/${tgId}${safeSlug}`;
  const inviteUrl = `${inviteBase}?src=pioneer&post=city_pioneer`;
  const inviteShareUrl = `${inviteBase}?src=telegram&post=city_pioneer`;
  const where = escapeHtml(status.inCity || inCityPhrase(status.cityId, status.cityName));
  const cityTitle = escapeHtml(status.cityName);
  const goal = status.cityGoal || CITY_IGNITE_GOAL;
  const count = Math.max(1, status.cityCount || 1);

  const headline =
    count === 1
      ? `🎉 <b>Поздравляю! Ты самый первый человек ${where} в «ГУЛЯЙ!»</b>`
      : `🎉 <b>Поздравляю! Ты среди первых людей ${where} в «ГУЛЯЙ!» (вас уже ${count} из ${goal})</b>`;

  const html =
    `${headline}\n\n` +
    `Я только открыл приложение на всю Беларусь, и мне очень тепло и радостно видеть твой город на карте. Огромное спасибо тебе за доверие!\n\n` +
    `Очень нужна твоя поддержка. Понимаю, что сюда как раз и приходят искать друзей и компанию, а не приводить их с собой. Но чтобы ${where} поскорее появились свои люди и живые встречи, нам нужно вместе запустить эту волну дружбы 🌊\n\n` +
    `Если будет минутка, расскажи про «ГУЛЯЙ!» в Threads или поделись со знакомыми, кому тоже не хватает тёплой компании. Вот твоя личная ссылка, по ней земляки сразу попадут в <b>${cityTitle}</b>:\n` +
    `<code>${inviteUrl}</code>\n\n` +
    `Когда соберётся ${goal} человек, <b>${cityTitle}</b> зажжётся на карте, и можно будет устроить первую встречу на кофе или прогулку. Спасибо, что ты в самом начале этой истории!\n\n` +
    `🤗 Миша Спасатель`;

  const shareText = `Я в «ГУЛЯЙ!» (${status.cityName})! Тут ищут друзей и тёплую компанию для прогулок и кофе. Заходи, запустим наш город вместе:`;
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(inviteShareUrl)}&text=${encodeURIComponent(shareText)}`;

  const sent = await sendTelegramMessage(
    tgId,
    html,
    '🗺 Открыть «ГУЛЯЙ!»',
    '',
    { text: '💌 Поделиться со знакомыми', url: shareUrl }
  );
  if (!sent) {
    // Человек ещё не разрешил боту писать — пробуем позже, когда разрешит и сохранит анкету
    await CityFounderGreet.deleteOne({ telegramId: tgId }).catch(() => {});
    return false;
  }
  console.log('🎉 Поздравили первопроходца города');
  return true;
}

// Один раз после старта поздравляем новичков в незажжённых неминских городах (если им ещё не писали)
export async function greetExistingCityPioneers(): Promise<number> {
  try {
    const overview = await getBelarusMapOverview();
    const unignited = overview.cities.filter((c) => c.cityId !== 'minsk' && !c.ignited);
    let sentCount = 0;
    for (const c of unignited) {
      const residents = await User.find(
        { cityId: c.cityId, hasAgreedToRules: true, isBanned: { $ne: true }, canMessage: { $ne: false } },
        { telegramId: 1, hasAgreedToRules: 1, isBanned: 1, canMessage: 1, cityId: 1, cityName: 1, cityCenter: 1 }
      ).limit(20).lean();
      for (const u of residents) {
        const status = await cityStatusForUser(u);
        const ok = await maybeGreetCityPioneer(u, status);
        if (ok) {
          sentCount++;
          await new Promise((res) => setTimeout(res, 120));
        }
      }
    }
    return sentCount;
  } catch (err: any) {
    console.warn('⚠️ Поздравление первопроходцев городов:', err?.message || err);
    return 0;
  }
}

// Разбор выбора города из клиента или startapp-параметра
export function resolveCitySelection(input: { cityId?: unknown; cityName?: unknown; cityCoords?: unknown }): {
  cityId: string;
  cityName: string;
  cityNameBe?: string;
  cityCenter: [number, number]; // [lng, lat]
  kind: BelarusSettlement['kind'];
} | null {
  const rawId = typeof input.cityId === 'string' ? input.cityId.trim().toLowerCase() : '';
  const rawName = typeof input.cityName === 'string' ? input.cityName.trim().slice(0, 60) : '';

  const bySlug = findCityBySlug(rawId) || findCityByName(rawName);
  if (bySlug) {
    return {
      cityId: bySlug.slug,
      cityName: bySlug.name,
      cityCenter: [bySlug.coords[1], bySlug.coords[0]],
      kind: bySlug.kind
    };
  }

  // Произвольное село или деревня Беларуси из поиска по карте
  let lat = NaN;
  let lng = NaN;
  if (Array.isArray(input.cityCoords) && input.cityCoords.length === 2) {
    lat = Number(input.cityCoords[0]);
    lng = Number(input.cityCoords[1]);
  } else if (rawId.startsWith('geo:')) {
    const [a, b] = rawId.slice(4).split('_').map(Number);
    lat = a;
    lng = b;
  }
  if (rawName && inBelarusBounds(lat, lng)) {
    const slug = `geo:${lat.toFixed(3)}_${lng.toFixed(3)}`;
    return {
      cityId: slug,
      cityName: rawName,
      cityNameBe: villageNames.get(slug)?.get(rawName),
      cityCenter: [Number(lng.toFixed(5)), Number(lat.toFixed(5))],
      kind: 'village'
    };
  }
  return null;
}

// Кэш геопоиска мелких деревень Беларуси (OpenStreetMap Nominatim)
// Reuse the map result rather than accepting an arbitrary second name from a client.
const villageNames = new Map<string, Map<string, string>>();
const osmVillageCache = new Map<string, { at: number; items: BelarusSettlement[] }>();
const ALLOWED_OSM_PLACES = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'settlement', 'isolated_dwelling', 'administrative']);

export async function searchBelarusSettlementsWithVillages(query: string, limit = 20): Promise<BelarusSettlement[]> {
  const q = (query || '').trim().slice(0, 60);
  const local = searchBelarusCities(q, limit);
  if (q.length < 2 || local.length >= 8) return local;

  const key = q.toLowerCase();
  const cached = osmVillageCache.get(key);
  let remote: BelarusSettlement[] = [];
  if (cached && Date.now() - cached.at < 15 * 60 * 1000) {
    remote = cached.items;
  } else {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&namedetails=1&addressdetails=1&countrycodes=by&limit=10&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(3500),
        headers: { 'User-Agent': 'YesMinskApp/1.0 (https://yesminsk.com)', 'Accept-Language': 'ru' }
      });
      if (res.ok) {
        const data: any[] = await res.json();
        for (const item of Array.isArray(data) ? data : []) {
          const lat = parseFloat(item.lat);
          const lng = parseFloat(item.lon);
          if (!inBelarusBounds(lat, lng)) continue;
          const type = String(item.type || item.addresstype || '');
          const cls = String(item.class || '');
          if (cls !== 'place' && cls !== 'boundary' && !ALLOWED_OSM_PLACES.has(type)) continue;
          const addr = item.address || {};
          const rawTitle =
            addr.village || addr.hamlet || addr.town || addr.city || String(item.name || item.display_name || '').split(',')[0].trim();
          if (!rawTitle) continue;
          // Не дублируем то, что уже есть в статическом списке (в радиусе 4 км с тем же названием)
          const dup = BELARUS_CITIES.some(
            (c) => c.name.toLowerCase().replace(/ё/g, 'е') === rawTitle.toLowerCase().replace(/ё/g, 'е') &&
              calculateDistanceMeters(lat, lng, c.coords[0], c.coords[1]) < 6000
          );
          if (dup) continue;
          const district = [addr.county, addr.state].filter(Boolean).join(', ') || 'Беларусь';
          const prefix = type === 'village' || type === 'hamlet' ? (rawTitle.startsWith('д.') || rawTitle.startsWith('аг.') ? '' : 'д. ') : '';
          const name = `${prefix}${rawTitle}`.slice(0, 60);
          const slug = `geo:${lat.toFixed(3)}_${lng.toFixed(3)}`;
          if (!remote.some((r) => r.slug === slug)) {
            const be = item.namedetails?.['name:be'];
            const nameBe = typeof be === 'string' && be.trim() ? (prefix + be.trim()).slice(0, 60) : undefined;
            if (nameBe) {
              if (!villageNames.has(slug)) villageNames.set(slug, new Map());
              villageNames.get(slug)!.set(name, nameBe);
              if (villageNames.size > 2000) villageNames.delete(villageNames.keys().next().value!);
            }
            remote.push({ slug, name, nameBe, region: district, coords: [Number(lat.toFixed(5)), Number(lng.toFixed(5))], kind: 'village' });
          }
        }
        osmVillageCache.set(key, { at: Date.now(), items: remote });
      }
    } catch {
      // Если внешний геокодер недоступен — отдаём встроенный список без ошибки
    }
  }

  return [...local, ...remote].slice(0, limit);
}
