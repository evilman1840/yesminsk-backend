import type { Questionnaire } from './profile/questionnaire';
import type { IWish } from './models/Wish';
import { proposalLead, proposalSlots } from './wishTiming';

type Wanted = Pick<IWish, 'telegramId' | 'windowStart' | 'windowEnd' | 'placeId'>;

/** Анкетный ответ даёт основание предложить черновик, не назначить ведущего. */
export function canOfferBoardgameDraft(q?: Questionnaire) {
  return q?.activities?.includes('Настольные игры') === true
    && q.offers?.includes('Организовать сходку') === true
    && q.offers.includes('Объяснить правила настольной игры');
}

export function boardgameDraft(wishes: Wanted[], now: Date) {
  const times = new Set<number>();
  for (const wish of wishes) {
    for (const slot of proposalSlots(wish, proposalLead(wish, now), 3, now)) times.add(+slot);
  }
  let best: { at: Date; placeId?: string } | undefined;
  let most = 0;
  for (const t of [...times].sort((a,b) => a-b)) {
    const active = wishes.filter(w => +w.windowStart <= t && t <= +w.windowEnd);
    for (const placeId of new Set(active.map(w => w.placeId))) {
      const n = new Set(active.filter(w => !w.placeId || w.placeId === placeId).map(w => w.telegramId)).size;
      if (n > most) {
        best = { at: new Date(t), placeId };
        most = n;
      }
    }
  }
  return best;
}

export function boardgameFits(event: { dateTime: Date; placeId?: string }, wishes: Wanted[], status: { want?: string; expiresAt: Date } | undefined, now: Date) {
  const time = +event.dateTime;
  if (time <= +now) return false;
  const want = status?.want?.trim().toLowerCase();
  const live = status && +status.expiresAt >= time && (want === 'в настолки' || want === 'настолки' || want === 'в настолки или на квиз');
  return Boolean(live || wishes.some(w => +w.windowStart <= time && time <= +w.windowEnd && (!w.placeId || w.placeId === event.placeId)));
}

// Без записи на встречу не спрашиваем о посещении. Само посещение никогда не выводим
// из факта записи, кнопки «Точно приду» или отсутствия отметки о пропуске.
export function checkInAvailable(start: Date, durationMinutes: number | undefined, now: Date) {
  const end = +start + (durationMinutes || 120) * 60000;
  return +now >= end && +now < end + 7 * 86400000;
}
