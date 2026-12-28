import { randomUUID } from 'node:crypto';
import type { Response } from 'express';

type Channel = 'direct' | 'meetup';
type Cursor = Record<Channel, string>;
// Only short-lived invalidation tokens. All content still goes through the authorized chat routes.
const versions = new Map<number, Cursor & { until: number }>();
const waiting = new Map<number, Set<() => void>>();
setInterval(() => {
  const now = Date.now();
  for (const [id, state] of versions) if (state.until <= now) versions.delete(id);
}, 60_000).unref();

export function chatChanged(id: number, channel: Channel) {
  const state = versions.get(id) ?? { direct: '', meetup: '', until: 0 };
  state[channel] = randomUUID();
  state.until = Date.now() + 60_000;
  versions.set(id, state);
  waiting.get(id)?.forEach((finish) => finish());
}

export function waitForChats(id: number, cursor: Partial<Cursor> | undefined, res: Response) {
  res.set('Cache-Control', 'private, no-store');
  const current = () => {
    const state = versions.get(id);
    return { direct: state?.direct ?? '', meetup: state?.meetup ?? '' };
  };
  const now = current();
  if (cursor?.direct !== now.direct || cursor?.meetup !== now.meetup) return res.json(now);
  const clients = waiting.get(id) ?? new Set<() => void>();
  if (clients.size >= 5) return res.sendStatus(429);
  const finish = () => {
    clearTimeout(timer);
    res.off('close', finish);
    clients.delete(finish);
    if (!clients.size) waiting.delete(id);
    if (!res.destroyed && !res.writableEnded) res.json(current());
  };
  const timer = setTimeout(finish, 12_000);
  clients.add(finish);
  waiting.set(id, clients);
  res.once('close', finish);
}
