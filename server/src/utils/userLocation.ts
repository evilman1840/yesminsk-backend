import { calculateDistanceMeters } from './geoUtils';
import { findCityBySlug, findCityByName } from '../data/belarusCities';

/**
 * Где человек на самом деле, для расстояния, фильтра «до N км», очков близости и метки на карте.
 * При регистрации всем ставится центр Минска; район потом выбирают в анкете, а точка оставалась в центре
 * (у 1586 человек на 05.11). Если точка — та самая по умолчанию, берём центр района из анкеты.
 * Районы — те же, что в приложении (yesminsk-app/src/config/areas.ts), [lat, lng]
 */
const AREA_POINTS: Record<string, [number, number]> = {
  'Немига / Центр': [53.9045, 27.552],
  'Троицкое предместье': [53.908, 27.5555],
  'Площадь Независимости / Вокзал': [53.893, 27.548],
  'Октябрьская': [53.8905, 27.574],
  'Площадь Победы': [53.9085, 27.575],
  'Осмоловка': [53.9115, 27.5612],
  'Комаровка': [53.919, 27.58],
  'Золотая Горка': [53.915, 27.585],
  'Парк Победы / Победителей': [53.924, 27.545],
  'Парк Челюскинцев': [53.924, 27.615],
  'Академия наук': [53.922, 27.6],
  'Восток / Маяк Минска': [53.9335, 27.653],
  'Уручье': [53.945, 27.688],
  'Зелёный Луг': [53.947, 27.607],
  'Цнянка': [53.962, 27.6],
  'Копище / Новая Боровая': [53.96, 27.65],
  'Степянка': [53.92, 27.7],
  'Лебяжий': [53.94, 27.48],
  'Веснянка': [53.933, 27.498],
  'Тракторный завод / Партизанский': [53.888, 27.623],
  'Серебрянка': [53.865, 27.62],
  'Ангарская': [53.879, 27.678],
  'Чижовка': [53.845, 27.63],
  'Шабаны': [53.837, 27.67],
  'Лошица': [53.84, 27.575],
  'Курасовщина': [53.855, 27.53],
  'Сельхозпосёлок': [53.832, 27.53],
  'Грушевка': [53.887, 27.518],
  'Розочка': [53.893111, 27.513537],
  'Пушкинская': [53.909, 27.496],
  'Запад': [53.903, 27.472],
  'Кунцевщина': [53.908, 27.465],
  'Каменная Горка': [53.91, 27.44],
  'Сухарево': [53.884, 27.437],
  'Масюковщина': [53.93, 27.46],
  'Юго-Запад': [53.87, 27.48],
  'Петровщина': [53.865, 27.49],
  'Малиновка': [53.85, 27.47],
  'Минск-Мир': [53.868, 27.54],
  'Дрозды': [53.94, 27.47],
  'Боровляны': [53.985, 27.675],
  'Колодищи': [53.945, 27.782],
  'Ждановичи': [53.947, 27.425],
  'Ратомка': [53.93, 27.35],
  'Тарасово': [53.92, 27.4],
  'Заславль': [54.008, 27.285],
  'Сеница': [53.825, 27.54],
  'Мачулищи': [53.775, 27.585],
  'Фаниполь': [53.75, 27.333],
  'Пушкинская / Запад': [53.909, 27.496]
};

// Ближайший район к точке сходки ([lng, lat]); дальше 2,5 км от центра любого — null
export function nearestArea(coords?: number[]): string | null {
  if (coords?.length !== 2) return null;
  let best: { name: string; d: number } | null = null;
  for (const [name, [lat, lng]] of Object.entries(AREA_POINTS)) {
    if (name.includes(' / Запад')) continue; // дубль «Пушкинской»
    const d = calculateDistanceMeters(coords[1], coords[0], lat, lng);
    if (!best || d < best.d) best = { name, d };
  }
  return best && best.d <= 2500 ? best.name : null;
}

const DEFAULT_LNG = 27.5615;
const DEFAULT_LAT = 53.9045;
export const isDefaultPoint = (c?: number[]) => Boolean(c && c.length === 2 && Math.abs(c[0] - DEFAULT_LNG) < 1e-4 && Math.abs(c[1] - DEFAULT_LAT) < 1e-4);
const areaPoint = (u: any): [number, number] | null => {
  const p = AREA_POINTS[u?.areaName];
  return p ? [p[1], p[0]] : null; // [lng, lat]
};

// Город или село пользователя: у старых анкет без cityId — Минск
export function userCityCenter(u: any): [number, number] {
  if (Array.isArray(u?.cityCenter) && u.cityCenter.length === 2 && Number.isFinite(u.cityCenter[0]) && Number.isFinite(u.cityCenter[1])) {
    return [Number(u.cityCenter[0]), Number(u.cityCenter[1])]; // [lng, lat]
  }
  const known = findCityBySlug(u?.cityId) || findCityByName(u?.cityName);
  if (known) return [known.coords[1], known.coords[0]];
  return [DEFAULT_LNG, DEFAULT_LAT];
}

export function isMinskUser(u: any): boolean {
  const id = (u?.cityId || '').trim().toLowerCase();
  if (!id || id === 'minsk') return true;
  return false;
}

// Своя точка (не та, что по умолчанию) или центр района / выбранного города или села. [lng, lat]
export function realPoint(u: any): [number, number] | null {
  const exact = u?.locationExact?.coordinates;
  if (!isMinskUser(u)) {
    if (exact?.length === 2 && !isDefaultPoint(exact)) return [exact[0], exact[1]];
    return userCityCenter(u);
  }
  if (exact?.length === 2 && !isDefaultPoint(exact)) return [exact[0], exact[1]];
  return areaPoint(u) || (exact?.length === 2 ? [exact[0], exact[1]] : null);
}

// Выбран ли настоящий район (не «Минск» по умолчанию и не «проездом»)
export const isKnownArea = (name?: string | null) => Boolean(name && AREA_POINTS[name]);

/**
 * Точка для «Сходок рядом»: своя метка, центр района или центр своего города/села. [lng, lat]
 */
export function invitePoint(u: any): [number, number] | null {
  if (!isMinskUser(u)) return realPoint(u);
  const p = realPoint(u);
  if (!p) return null;
  if (isDefaultPoint(p) && !isKnownArea(u?.areaName) && !u?.isTourist) return null;
  return p;
}

// Смещение 500–800 м, одно и то же для человека (из telegramId), чтобы метка не прыгала между загрузками
function stableOffset(lng: number, lat: number, seed: number): [number, number] {
  const r1 = (Math.sin(seed * 12.9898) * 43758.5453) % 1;
  const r2 = (Math.sin(seed * 78.233) * 12345.6789) % 1;
  const dist = 500 + Math.abs(r1) * 300;
  const angle = Math.abs(r2) * 2 * Math.PI;
  const dLat = (dist * Math.cos(angle)) / 6378137;
  const dLng = (dist * Math.sin(angle)) / (6378137 * Math.cos((lat * Math.PI) / 180));
  return [Number((lng + (dLng * 180) / Math.PI).toFixed(6)), Number((lat + (dLat * 180) / Math.PI).toFixed(6))];
}

export function hasPublicMarker(u: { mapHidden?: boolean; isProfileActive?: boolean; plusPreview?: { hidden?: boolean } } | null) {
  return !!u && u.isProfileActive !== false && !u.mapHidden && !u.plusPreview?.hidden;
}

// Метка, которую видят другие. Только сам владелец может редактировать свою скрытую точку.
export function shownPoint(u: any, owner = false): [number, number] | null {
  if (!owner && !hasPublicMarker(u)) return null;
  const exact = u?.locationExact?.coordinates;
  const fuzzy = u?.locationFuzzy?.coordinates;
  if (!isMinskUser(u)) {
    if (u?.locationManual && fuzzy?.length === 2 && !isDefaultPoint(fuzzy)) return [fuzzy[0], fuzzy[1]];
    if (fuzzy?.length === 2 && !isDefaultPoint(fuzzy)) return [fuzzy[0], fuzzy[1]];
    const base = realPoint(u) || userCityCenter(u);
    return stableOffset(base[0], base[1], Number(u?.telegramId) || 1);
  }
  if (exact?.length === 2 && isDefaultPoint(exact)) {
    const area = areaPoint(u);
    if (area && !isDefaultPoint(area)) return stableOffset(area[0], area[1], Number(u.telegramId) || 1);
  }
  if (fuzzy?.length === 2) return [fuzzy[0], fuzzy[1]];
  return exact?.length === 2 ? [exact[0], exact[1]] : null;
}

// Метры между мной (моя настоящая точка) и меткой другого человека
export function metersBetween(me: any, u: any): number | null {
  const a = realPoint(me);
  const b = shownPoint(u);
  return a && b ? calculateDistanceMeters(a[1], a[0], b[1], b[0]) : null;
}

// Не даём даже примерных координат и расстояния до скрытой метки, в том числе по прямой ссылке.
export function publicMarkerFields(me: any, u: any) {
  if (!hasPublicMarker(u)) return {};
  const [lng, lat] = shownPoint(u) || [27.5615, 53.9045];
  return { coordinates: [lat, lng], distanceMeters: metersBetween(me, u) ?? 350 };
}
