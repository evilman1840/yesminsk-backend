import { User } from './models/User';
import { Reaction } from './models/Reaction';
import { Event, participantPending, type IEvent } from './models/Event';
import { questionnaireComplete, type Questionnaire } from './profile/questionnaire';
import { BELARUS_CITIES } from './data/belarusCities';
import { igniteGoalForKind } from './utils/cityScope';
import { calculateDistanceMeters } from './utils/geoUtils';

const day = 86400000;
type Member = {
  telegramId: number; cityId?: string; cityName?: string; cityCenter?: number[];
  createdAt?: Date; questionnaire?: Questionnaire;
};
type Wave = { fromTelegramId: number; toTelegramId: number; firstMoveAt?: Date };
type Meeting = Pick<IEvent, 'creator' | 'participants' | 'attendanceAnswer' | 'byRequest' | 'dateTime'>;

export function rankSettlements(users: Member[], waves: Wave[], events: Meeting[], now: number) {
  const recent = (date: Date | undefined, days: number) =>
    !!date && +date <= now && +date > now - days * day;
  const make = (id: string, name: string, goal: number) => ({
    id, name, goal, count: 0, joined: 0, previous: 0, profiles: 0,
    friends: new Set<number>(), hosts: new Set<number>(), guests: new Set<number>()
  });
  const towns = new Map(BELARUS_CITIES.map(c => [c.slug, make(c.slug, c.name, igniteGoalForKind(c.kind))]));
  const villages: { lat: number; lng: number; town: ReturnType<typeof make> }[] = [];
  const home = new Map<number, ReturnType<typeof make>>();
  for (const u of users) {
    const id = u.cityId?.trim().toLowerCase() || 'minsk';
    let town = towns.get(id);
    if (id.startsWith('geo:') && u.cityCenter?.length === 2 && u.cityName) {
      const [lng, lat] = u.cityCenter;
      let group = villages.find(v => calculateDistanceMeters(v.lat, v.lng, lat, lng) <= 8000);
      if (!group) {
        const key = 'area-' + villages.length;
        group = { lat, lng, town: make(key, u.cityName, igniteGoalForKind('village')) };
        villages.push(group);
        towns.set(key, group.town);
      }
      town = group.town;
    }
    if (!town) continue;
    home.set(u.telegramId, town);
    town.count++;
    if (recent(u.createdAt, 7)) town.joined++;
    else if (recent(u.createdAt, 14)) town.previous++;
    if (questionnaireComplete(u.questionnaire)) town.profiles++;
  }
  const likes = new Set(waves.map(w => w.fromTelegramId + ':' + w.toTelegramId));
  for (const w of waves) {
    const { fromTelegramId: a, toTelegramId: b } = w;
    const t = home.get(a);
    if (a !== b && t && t === home.get(b) && recent(w.firstMoveAt, 30) && likes.has(b + ':' + a)) {
      t.friends.add(a);
      t.friends.add(b);
    }
  }
  for (const event of events) {
    if (!event.attendanceAnswer || !recent(event.dateTime, 30)) continue;
    const host = event.creator.telegramId;
    const guests = event.participants.filter(p => p.telegramId !== host && !p.noShowAt && !participantPending(event, p));
    if (!guests.length) continue;
    home.get(host)?.hosts.add(host);
    for (const guest of guests) home.get(guest.telegramId)?.guests.add(guest.telegramId);
  }
  // Only return aggregate scores. No coordinates, member IDs or pairs.
  return Array.from(towns.values(), t => ({
    id: t.id, name: t.name, count: t.count, goal: t.goal, joined: t.joined, previous: t.previous,
    score: t.count < 15 ? null : Math.round(25 *
      (t.profiles + t.friends.size + t.hosts.size + t.guests.size) / t.count)
  }));
}

async function loadRanking() {
  const now = Date.now();
  const since = new Date(now - 30 * day);
  const [members, waves, events] = await Promise.all([
    User.find({ hasAgreedToRules: true, isBanned: { $ne: true } },
      'telegramId cityId cityName cityCenter createdAt questionnaire -_id').sort({ _id: 1 }).lean<Member[]>(),
    Reaction.find({ type: 'like', firstMoveAt: { $gt: since } }, 'fromTelegramId toTelegramId firstMoveAt -_id').lean(),
    Event.find({ dateTime: { $gt: since, $lte: new Date(now) }, isActive: true, attendanceAnswer: { $in: ['all', 'marked'] } },
      'creator.telegramId participants.telegramId participants.noShowAt participants.approvalRequired participants.approvedAt byRequest attendanceAnswer dateTime -_id').lean()
  ]);
  return { asOf: new Date(now).toISOString(), towns: rankSettlements(members, waves, events, now) };
}

let cached: Awaited<ReturnType<typeof loadRanking>> | undefined;
let loading: ReturnType<typeof loadRanking> | undefined;
export async function cityRanking() {
  if (cached && Date.now() - Date.parse(cached.asOf) < 300000) return cached;
  if (!loading) loading = loadRanking().then(data => cached = data).finally(() => { loading = undefined; });
  return loading;
}
