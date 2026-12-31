import type { Express, Response } from 'express';
import { User, type IUser } from './models/User';
import { PeopleSeen } from './models/PeopleSeen';
import { Reaction } from './models/Reaction';
import { owner } from './adminAccess';
import { LEGAL_VERSION } from './legalVersion';
import { captureAnalytics } from './analytics';
import { PLUS_TEST_EVENTS } from './analytics/contract';
import { telegramAuthMiddleware, type AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';

const HOUR = 3600000, WEEK = 168 * HOUR;
const eligible = { hasAgreedToRules: true, profileCompleted: true, age: { $gte: 18, $lte: 99, $mod: [1, 0] },
  $and: [{ $or: [{ ageConfirmed: true }, { age: { $ne: 25 } }] }],
  legalVersion: LEGAL_VERSION, isBanned: { $ne: true }, hiddenByReports: { $ne: true } };
const ownerIs = (id: number) => id > 0 && id === owner();
const active = (now: number) => ({ 'plusPreview.level': { $in: ['plus', 'club'] }, 'plusPreview.until': { $gt: new Date(now) } });
const allowed = (id: number) => ({ telegramId: id, ...eligible, ...(!ownerIs(id) ? active(Date.now()) : {}) });
type Account = Pick<IUser, 'telegramId' | 'plusPreview' | 'firstName' | 'username' | 'isProfileActive'>;
const fields = 'telegramId firstName username isProfileActive +plusPreview';

export async function hasPlusAccess(id: number) {
  return Boolean(await User.exists(allowed(id)));
}

function level(u: Account, now: number) {
  if (ownerIs(u.telegramId)) return 'club';
  const p = u.plusPreview;
  return p?.until && p.until.getTime() > now && (p.level === 'plus' || p.level === 'club') ? p.level : null;
}

function look(u: Account, now: number) {
  const p = u.plusPreview;
  const material = p?.material === 'kraft' && level(u, now) !== 'club' ? 'cotton' : p?.material || 'cotton';
  return { material, badge: Boolean(p?.badge) };
}

function state(u: Account, now = Date.now()) {
  const p = u.plusPreview, tier = level(u, now);
  const base = { enabled: !!tier, hidden: !!p?.hidden, requested: !!p?.requested, interest: !!p?.interest };
  if (!tier) return base;
  const boostAt = p?.boostAt?.getTime() || 0;
  const boostUntil = p?.boostUntil?.getTime() || 0;
  const next = boostUntil > now || p?.boostViews ? boostAt + WEEK : 0;
  return { ...base, level: tier, owner: ownerIs(u.telegramId), look: look(u, now),
    expiresAt: ownerIs(u.telegramId) ? null : p?.until, paused: u.isProfileActive === false,
    boostUntil: boostUntil > now ? new Date(boostUntil) : null, boostViews: p?.boostViews || 0,
    boostNext: next > now ? new Date(next) : null, boostTried: !!boostAt };
}

export async function addPlusLooks(viewer: number, profiles: { telegramId?: number }[]) {
  if (!profiles.length || !(await hasPlusAccess(viewer))) return;
  const now = Date.now();
  const targets = await User.find({ ...eligible, telegramId: { $in: profiles.map(p => p.telegramId) },
    $or: [{ telegramId: owner() }, active(now)] }).select(fields).lean();
  const byId = new Map(targets.map(u => [u.telegramId, u]));
  for (const profile of profiles) {
    const target = byId.get(profile.telegramId || 0);
    if (target && level(target, now) && (target.plusPreview?.material || target.plusPreview?.badge)) {
      Object.assign(profile, { plusLook: look(target, now) });
    }
  }
}

export async function canSeeHidden(viewer: number, target: number) {
  return viewer === target || Boolean(await Reaction.exists({ fromTelegramId: target, toTelegramId: viewer, type: 'like' }));
}

// Only change the order within the filtered pool. Don't resurrect recent or quiet cards.
const placements = new Map<string, { at: Date; expires: number }>();
export async function placeBoosts<T extends { telegramId: number }>(
  viewer: number, rows: T[], isQuiet: (u: T) => boolean, start: number, limit: number
) {
  if (!rows.length || !(await hasPlusAccess(viewer))) return;
  const now = Date.now();
  const boosted = await User.find({ ...eligible, 'plusPreview.hidden': { $ne: true },
    'plusPreview.boostUntil': { $gt: new Date(now) }, $or: [{ telegramId: owner() }, active(now)] })
    .select('telegramId +plusPreview').sort({ 'plusPreview.boostAt': 1 }).lean();
  // Rotate equal-priority placements across viewers while keeping pagination stable for each.
  if (boosted.length > 1) boosted.push(...boosted.splice(0, viewer % boosted.length));
  if (!boosted.length) return;
  const recent = new Set(await PeopleSeen.distinct('userId', { viewerId: viewer, userId: { $in: boosted.map(b => b.telegramId) },
    lastSeenAt: { $gt: new Date(now - 72 * HOUR) } }));
  for (const [k,v] of placements) if (now >= v.expires) placements.delete(k);
  let pos = 0;
  for (const b of boosted) {
    const index = rows.findIndex(row => row.telegramId === b.telegramId);
    if (index < pos || viewer === b.telegramId || recent.has(b.telegramId) || isQuiet(rows[index]) || !b.plusPreview?.boostAt) continue;
    rows.splice(pos, 0, ...rows.splice(index, 1));
    if (pos >= start && pos < start + limit && placements.size < 2048) {
      placements.set(viewer + '/' + b.telegramId, { at: b.plusPreview.boostAt, expires: now + HOUR });
    }
    pos += 10;
  }
}

// The feed response alone is not a view. Keep the receipt in memory for at most an hour.
export async function recordBoostViews(viewer: number, ids: number[]) {
  for (const id of ids) {
    const key = viewer + '/' + id, item = placements.get(key);
    if (!item) continue;
    placements.delete(key);
    if (item.expires <= Date.now() || !(await hasPlusAccess(viewer))) continue;
    const updated = await User.updateOne({ ...allowed(id), 'plusPreview.boostAt': item.at, 'plusPreview.boostUntil': { $gt: new Date() },
      'plusPreview.hidden': { $ne: true } }, { $inc: { 'plusPreview.boostViews': 1 } }, { timestamps: false });
    if (updated.modifiedCount) captureAnalytics(id, 'gulyai_plus_test_boost_seen');
  }
}

function summary(u: Account) {
  return { id: u.telegramId, name: u.firstName, username: u.username, level: level(u, Date.now()), until: u.plusPreview?.until,
    requested: !!u.plusPreview?.requested };
}

async function manage(body: Record<string, unknown>, res: Response) {
  const { op, id, query, tier } = body;
  if (op === 'resolve') {
    const q = typeof query === 'string' ? query.trim().replace(/^@/, '') : '';
    const match = /^\d{1,16}$/.test(q) && Number.isSafeInteger(Number(q)) ? { telegramId: Number(q) }
      : /^[a-z][a-z0-9_]{3,31}$/i.test(q) ? { username: new RegExp('^' + q + '$', 'i') } : null;
    if (!match) return res.status(400).json({ error: 'Введи точный @username или числовой ID' });
    const found = await User.find({ ...eligible, ...match }).select(fields).limit(2).lean();
    if (found.length !== 1 || ownerIs(found[0].telegramId)) return res.status(404).json({ error: 'Проверь ID и заполнена ли анкета в ГУЛЯЙ!' });
    return res.json(summary(found[0]));
  }
  if (op !== 'list') {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || ownerIs(id)) return res.sendStatus(400);
    if (op === 'grant' && (tier === 'club' || tier === 'plus')) {
      const updated = await User.updateOne({ telegramId: id, ...eligible }, { $set: {
        'plusPreview.level': tier, 'plusPreview.until': new Date(Date.now() + WEEK),
        ...(tier === 'club' ? { 'plusPreview.requested': false } : {})
      } }, { timestamps: false });
      if (!updated.matchedCount) return res.status(404).json({ error: 'Не удалось открыть тест. Проверь анкету' });
    } else if (op === 'revoke') {
      await User.updateOne({ telegramId: id, 'plusPreview.level': { $exists: true } }, { $unset: {
        'plusPreview.level': 1, 'plusPreview.until': 1, 'plusPreview.boostUntil': 1, 'plusPreview.material': 1, 'plusPreview.badge': 1
      } }, { timestamps: false });
    } else return res.sendStatus(400);
  }
  const users = await User.find({ telegramId: { $ne: owner() }, $or: [active(Date.now()), { 'plusPreview.requested': true }] })
    .select(fields).sort({ 'plusPreview.until': 1 }).lean();
  return res.json(users.map(summary));
}

export function setupPlusRoutes(app: Express) {
  app.post('/api/plus', telegramAuthMiddleware as any,
    rateLimit({ name: 'закрытый тест', windowMs: 60000, max: 80 }),
    async (req: AuthenticatedRequest, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        const id = req.telegramUser!.id;
        const { op, action, material, badge, value, tier } = req.body || {};
        const me = await User.findOne({ telegramId: id, ...eligible }).select(fields).lean();
        if (op === 'state') return res.json(me ? state(me) : { enabled: false });
        if (!me) return res.sendStatus(403);
        if (['resolve', 'list', 'grant', 'revoke'].includes(op)) {
          if (!ownerIs(id)) return res.sendStatus(403);
          return await manage(req.body, res);
        }
        const now = Date.now();
        const current = level(me, now);
        const withdraw = op === 'notify' && value === false;
        const unhide = op === 'hide' && value === false;
        if (!current && !withdraw && !unhide) return res.sendStatus(403);
        if (op === 'track') {
          const name = PLUS_TEST_EVENTS.find(event => event === 'gulyai_plus_test_' + action);
          if (typeof action !== 'string' || !name || ['boost_activate','boost_seen','plus_intent','club_intent','intent_cancel','club_cancel'].includes(action)) return res.sendStatus(400);
          captureAnalytics(id, name);
          return res.sendStatus(204);
        }
        const where: Record<string, unknown> = withdraw || unhide ? { telegramId: id, ...eligible } : allowed(id);
        const change: Record<string, unknown> = {};
        let metric: typeof PLUS_TEST_EVENTS[number] | undefined;
        if (op === 'look' && ['cotton', 'linen', 'tram', 'kraft'].includes(material) && typeof badge === 'boolean') {
          if (material === 'kraft' && current !== 'club') return res.sendStatus(403);
          if (material === 'kraft' && !ownerIs(id)) where['plusPreview.level'] = 'club';
          change['plusPreview.material'] = material;
          change['plusPreview.badge'] = badge;
        } else if (op === 'hide' && typeof value === 'boolean') {
          if (unhide && !me.plusPreview?.hidden) return res.sendStatus(403);
          change['plusPreview.hidden'] = value;
          if (value) change['plusPreview.boostUntil'] = new Date(now);
          // A person's visibility choice stays in MongoDB. Never send it to analytics.
        } else if (op === 'boost') {
          const status = state(me);
          if (status.hidden || me.isProfileActive === false || ('boostNext' in status && status.boostNext)) {
            return res.status(409).json({ error: 'Проверь видимость и дату следующего подъёма' });
          }
          where['plusPreview.hidden'] = { $ne: true };
          where.isProfileActive = true;
          where['plusPreview.boostAt'] = me.plusPreview?.boostAt ?? null;
          where['plusPreview.boostViews'] = me.plusPreview?.boostViews ?? null;
          change['plusPreview.boostAt'] = new Date(now);
          change['plusPreview.boostViews'] = 0;
          change['plusPreview.boostUntil'] = new Date(Math.min(now + 2 * HOUR, ownerIs(id) ? Infinity : me.plusPreview!.until!.getTime()));
          metric = 'gulyai_plus_test_boost_activate';
        } else if (op === 'notify' && typeof value === 'boolean' && ['club','plus'].includes(tier)) {
          const club = tier === 'club';
          if (withdraw && !(club ? me.plusPreview?.requested : me.plusPreview?.interest)) return res.sendStatus(403);
          change[club ? 'plusPreview.requested' : 'plusPreview.interest'] = value;
          metric = club ? value ? 'gulyai_plus_test_club_intent' : 'gulyai_plus_test_club_cancel'
            : value ? 'gulyai_plus_test_plus_intent' : 'gulyai_plus_test_intent_cancel';
        } else return res.sendStatus(400);
        const updated = await User.findOneAndUpdate(where, { $set: change }, { new: true, timestamps: false }).select(fields).lean();
        if (!updated) return res.status(409).json({ error: 'Доступ изменился. Открой тест заново' });
        if (metric) captureAnalytics(id, metric);
        return res.json(state(updated));
      } catch {
        return res.status(500).json({ error: 'Не получилось обновить тест. Попробуй ещё раз' });
      }
    });
}
