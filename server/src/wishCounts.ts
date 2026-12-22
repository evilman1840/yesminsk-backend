import type { WishWindow } from './models/Wish';

type Row = { kind: string; sport: string | null; timeWindow: WishWindow; userIds: number[] };

// Один человек может отметить несколько мест на одно время. Идентификаторы остаются на сервере.
export function wishWindowCounts(rows: Row[], visibleOthers: ReadonlySet<number>) {
  const groups = new Map<string, { kind: string; sport: string | null; timeWindow: WishWindow; users: Set<number> }>();
  for (const { kind, sport, timeWindow, userIds } of rows) {
    if (kind === 'support' || kind === 'custom') continue;
    const key = JSON.stringify([kind, sport, timeWindow]);
    const group = groups.get(key) ?? { kind, sport, timeWindow, users: new Set<number>() };
    for (const id of userIds) if (visibleOthers.has(id)) group.users.add(id);
    if (group.users.size) groups.set(key, group);
  }
  return Array.from(groups.values(), ({ users, ...item }) => ({ ...item, count: users.size }));
}
