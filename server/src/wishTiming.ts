import type { WishWindow } from './models/Wish';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINSK = 3 * HOUR;

export const minskMidnight = (now: Date, addDays = 0) => {
  const m = new Date(now.getTime() + MINSK);
  return Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), m.getUTCDate() + addDays) - MINSK;
};
const minskDow = (now: Date) => new Date(now.getTime() + MINSK).getUTCDay(); // 0 — воскресенье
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
export const whenForGroup = (g: { windowStart: Date; windowEnd: Date }, now = new Date()) => slotForGroup(g, 1, now)?.id;

// Варианты времени для предложения бота: вечера ближайших дней и выходные днём,
// не раньше чем через leadHours и внутри общего окна группы. Не больше max вариантов
export const proposalSlots = (g: { windowStart: Date; windowEnd: Date }, leadHours: number, max = 3, now = new Date()) => {
  const dow = minskDow(now);
  // Поздние варианты добавляем только если прежний слот на 19:00 уже недоступен.
  // В 23:00 даже завтра в 19:00 ровно 20 часов, поэтому нужен резерв и на завтра.
  const day = minskMidnight(now);
  const cutoff = +now + Math.max(0, leadHours) * HOUR;
  const late = [0, 1].flatMap(d => {
    const start = day + d * DAY;
    if (start + 19 * HOUR > Math.max(cutoff, +now + 4 * HOUR) || start > +g.windowEnd || +g.windowEnd >= start + DAY) return [];
    return [20, 21, 22].map(h => start + h * HOUR);
  });
  const candidates = [
    ...late,
    ...[0, 1, 2, 3].map((d) => minskMidnight(now, d) + 19 * HOUR),
    minskMidnight(now, (6 - dow + 7) % 7) + 14 * HOUR,
    minskMidnight(now, (7 - dow) % 7) + 14 * HOUR,
    minskMidnight(now, ((6 - dow + 7) % 7) + 7) + 14 * HOUR
  ];
  return [...new Set(candidates)]
    .filter((t) => t > cutoff && t >= g.windowStart.getTime() && t <= g.windowEnd.getTime())
    .sort((a, b) => a - b)
    .slice(0, max)
    .map((t) => new Date(t));
};

// Окно группы заканчивается сегодня (кто-то хотел «сегодня») — тогда можно предлагать и сегодняшний вечер
export const endsToday = (g: { windowEnd: Date }, now = new Date()) => g.windowEnd.getTime() < minskMidnight(now, 1);
// Для «сегодня» оставляем прежние 4 часа до 15:00, потом даём строго больше
// двух часов, как в проверке ответов группы в followUpProposals.
export const proposalLead = (g: { windowEnd: Date }, now = new Date()) =>
  endsToday(g, now) ? (+now < minskMidnight(now) + 15 * HOUR ? 4 : 2) : 20;
// В общем окне группы должно остаться время, которое бот сможет предложить. Иначе один «сегодня» сжимает окно
// группы из 15 человек до пары часов, и она истекает раньше, чем бот успел кому-то написать
export const usableWindow = (start: Date, end: Date, now = new Date()) =>
  proposalSlots({ windowStart: start, windowEnd: end }, proposalLead({ windowEnd: end }, now), 1, now).length > 0;

// Первое быстрое время в общем окне группы, не раньше чем через leadHours
export const slotForGroup = (g: { windowStart: Date; windowEnd: Date }, leadHours = 1, now = new Date()) => {
  const slot = QUICK_SLOTS.find((s) => {
    const t = s.at(now);
    return t > now.getTime() + leadHours * HOUR && t >= g.windowStart.getTime() && t <= g.windowEnd.getTime();
  });
  return slot ? { id: slot.id, date: new Date(slot.at(now)) } : null;
};
