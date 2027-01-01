import type { IEvent } from '../models/Event';
import { arePointsWithinMeters } from './cityScope';

const MINSK_OFFSET_MS = 3 * 3600 * 1000;
const GENERIC_EXTERNAL_NAMES = new Set(['из threads', 'автор в threads', 'организатор', '']);
// Центр Минска по умолчанию для карточек без точного адреса — по нему одному близость мест не считаем
const DEFAULT_MINSK_LNG = 27.5618;
const DEFAULT_MINSK_LAT = 53.9023;

export function normalizeEventText(raw?: string | null): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function normalizeExternalUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^threads\.net$/, 'threads.com');
    const path = u.pathname.replace(/\/+$/, '');
    return `${host}${path}`;
  } catch {
    return trimmed.toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

function minskDayKeyOf(dateInput: Date | string | number): string {
  const d = new Date(new Date(dateInput).getTime() + MINSK_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hostIdentityOf(ev: any): string {
  const tgId = Number(ev?.creator?.telegramId || ev?.external?.claimedBy || 0);
  if (tgId > 0) return `tg:${tgId}`;
  const handle = String(ev?.external?.authorHandle || '').trim().toLowerCase().replace(/^@/, '');
  if (handle) return `th:${handle}`;
  const name = normalizeEventText(ev?.external?.authorName || ev?.creator?.name);
  if (name && !GENERIC_EXTERNAL_NAMES.has(name)) return `name:${name}`;
  return '';
}

function isRealClaimedHost(ev: any): boolean {
  return Number(ev?.creator?.telegramId || 0) > 0 || Number(ev?.external?.claimedBy || 0) > 0;
}

function isDefaultCenterCoords(coords?: number[] | null): boolean {
  if (!Array.isArray(coords) || coords.length < 2) return true;
  const [lng, lat] = coords;
  return Math.abs(lng - DEFAULT_MINSK_LNG) < 0.0005 && Math.abs(lat - DEFAULT_MINSK_LAT) < 0.0005;
}

function cleanVenueText(raw?: string | null): string {
  return normalizeEventText(raw)
    .replace(/\b(ул|улица|пр|проспект|пер|переулок)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sameVenue(a: any, b: any): boolean {
  if (a?.placeId && b?.placeId && String(a.placeId) === String(b.placeId)) return true;
  const locA = cleanVenueText(a?.locationName);
  const locB = cleanVenueText(b?.locationName);
  if (locA && locB && locA !== 'минск' && locB !== 'минск') {
    if (locA === locB || (locA.length >= 10 && locB.includes(locA)) || (locB.length >= 10 && locA.includes(locB))) {
      return true;
    }
    const headA = locA.split(' ').slice(0, 3).join(' ');
    const headB = locB.split(' ').slice(0, 3).join(' ');
    if (headA.length >= 8 && headA === headB) return true;
  }
  const coordsA = a?.location?.coordinates;
  const coordsB = b?.location?.coordinates;
  if (
    Array.isArray(coordsA) &&
    Array.isArray(coordsB) &&
    coordsA.length >= 2 &&
    coordsB.length >= 2 &&
    !isDefaultCenterCoords(coordsA) &&
    !isDefaultCenterCoords(coordsB)
  ) {
    return arePointsWithinMeters(coordsA as [number, number], coordsB as [number, number], 160);
  }
  return false;
}

function shareSignificantTitlePrefix(titleA: string, titleB: string): boolean {
  const wordsA = titleA.split(' ').filter((w) => w.length >= 3);
  const wordsB = titleB.split(' ').filter((w) => w.length >= 3);
  if (wordsA.length < 2 || wordsB.length < 2) return false;
  return wordsA[0] === wordsB[0] && wordsA[1] === wordsB[1];
}

/**
 * Проверяет, являются ли две карточки дублем одной и той же сходки
 * (или повтором одного клуба/ведущего в короткой персональной подборке «Хочу» / «Аня»).
 */
export function areDuplicateRecommendedEvents(a: Partial<IEvent> | any, b: Partial<IEvent> | any): boolean {
  if (!a || !b) return false;
  const idA = String(a._id || a.id || '');
  const idB = String(b._id || b.id || '');
  if (idA && idB && idA === idB) return true;

  const urlA = normalizeExternalUrl(a?.external?.url);
  const urlB = normalizeExternalUrl(b?.external?.url);
  if (urlA && urlB && urlA === urlB) return true;

  const seriesA = a?.weekly?.enabled && a?.weekly?.seriesId ? String(a.weekly.seriesId) : '';
  const seriesB = b?.weekly?.enabled && b?.weekly?.seriesId ? String(b.weekly.seriesId) : '';
  if (seriesA && seriesB && seriesA === seriesB) return true;

  const titleA = normalizeEventText(a?.title);
  const titleB = normalizeEventText(b?.title);
  if (titleA.length >= 4 && titleA === titleB) return true;

  const timeA = new Date(a?.dateTime).getTime();
  const timeB = new Date(b?.dateTime).getTime();
  if (!Number.isFinite(timeA) || !Number.isFinite(timeB)) return false;

  const sameDay = minskDayKeyOf(timeA) === minskDayKeyOf(timeB);
  const diffMinutes = Math.abs(timeA - timeB) / 60000;

  const hostA = hostIdentityOf(a);
  const hostB = hostIdentityOf(b);
  // Один и тот же ведущий или автор из Threads в один день не должен занимать два слота в короткой подборке
  if (sameDay && hostA && hostB && hostA === hostB) {
    return true;
  }

  // Карточка из Threads без ведущего + карточка самого организатора в том же месте и в то же время
  if (sameDay && diffMinutes <= 90 && sameVenue(a, b)) {
    const oneIsUnclaimedExternal = !isRealClaimedHost(a) || !isRealClaimedHost(b);
    if (oneIsUnclaimedExternal || shareSignificantTitlePrefix(titleA, titleB)) {
      return true;
    }
  }

  return false;
}

function shouldPreferCandidateOverKept(candidateEv: any, keptEv: any): boolean {
  const candReal = isRealClaimedHost(candidateEv);
  const keptReal = isRealClaimedHost(keptEv);
  if (candReal !== keptReal) return candReal;

  const candCount = Array.isArray(candidateEv?.participants)
    ? candidateEv.participants.length
    : Number(candidateEv?.participantsCount || 0);
  const keptCount = Array.isArray(keptEv?.participants)
    ? keptEv.participants.length
    : Number(keptEv?.participantsCount || 0);
  if (candCount !== keptCount) return candCount > keptCount;

  return false;
}

/**
 * Убирает дубли сходок из персональных подборок («Подбор от Ани», «Хочу», «Подобрано»),
 * сохраняя порядок и отдавая приоритет живой карточке настоящего ведущего.
 */
export function dedupeRecommendedEvents<T>(items: T[], getEvent: (item: T) => any): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const ev = getEvent(item);
    if (!ev) continue;
    const dupIdx = kept.findIndex((existing) => areDuplicateRecommendedEvents(getEvent(existing), ev));
    if (dupIdx === -1) {
      kept.push(item);
    } else if (shouldPreferCandidateOverKept(ev, getEvent(kept[dupIdx]))) {
      kept[dupIdx] = item;
    }
  }
  return kept;
}
