import type { mongo } from 'mongoose';
import { isAdmin } from './adminAccess';
import { LEGAL_VERSION } from './legalVersion';
import { mailLaunch } from './newYearMail';

export type Progress = { step: number; changed: boolean; threads: boolean };

export function parseProgress(value: unknown): Progress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { step, changed, threads } = value as Progress;
  if (
    Object.keys(value).length !== 3 ||
    !Number.isInteger(step) ||
    step < 1 ||
    step > 5 ||
    typeof changed !== 'boolean' ||
    typeof threads !== 'boolean' ||
    (step !== 5 && (changed || threads))
  )
    return null;
  return { step, changed, threads };
}

// Authenticated Telegram request only. No upsert, event log or identifiers from the client.
export async function saveProgress(
  db: mongo.Db,
  id: number,
  signed: string,
  allowed: boolean,
  state: Progress,
) {
  if (
    !allowed ||
    isAdmin(id) ||
    new URLSearchParams(signed).get('start_param') !== mailLaunch
  )
    return;
  const reader = await db
    .collection('users')
    .findOne(
      {
        telegramId: id,
        legalVersion: LEGAL_VERSION,
        hasAgreedToRules: true,
        isBanned: { $ne: true },
      },
      { projection: { _id: 1 } },
    );
  if (!reader) return;
  const flags = {
    ...(state.changed ? { nyChanged: true } : {}),
    ...(state.threads ? { nyThreads: true } : {}),
  };
  await db
    .collection('newYear2027Letters')
    .updateOne(
      { _id: reader._id, expiresAt: { $gt: new Date() } },
      {
        $max: { nyStep: state.step },
        ...(Object.keys(flags).length ? { $set: flags } : {}),
      },
    );
}

export function acceptsNy(message: {
  text?: string;
  chat?: { id: number; type: string };
  from?: { id: number };
}) {
  return (
    /^\/ny(?:@yesminsk_app_bot)?$/i.test(message.text?.trim() || '') &&
    message.chat?.type === 'private' &&
    message.chat.id === message.from?.id &&
    isAdmin(message.from.id)
  );
}

type Counts = {
  sent: number;
  cover: number;
  first: number;
  second: number;
  wish: number;
  last: number;
  changed: number;
  threads: number;
};
export function formatNy(c: Counts) {
  const ratio = (n: number, d: number) =>
    d ? ' (' + ((100 * n) / d).toFixed(1).replace('.', ',') + '%)' : '';
  return [
    '💌 <b>Тайная почта добра · 2027</b>',
    'Бот отправил: ' + c.sent,
    '',
    '<b>Уникальные зрители</b>',
    '✉️ Увидели конверт: ' + c.cover,
    '📝 Открыли письмо, первая записка: ' + c.first + ratio(c.first, c.cover),
    '💌 Вторая записка: ' + c.second + ratio(c.second, c.first),
    '🤗 Поздравление Миши: ' + c.wish + ratio(c.wish, c.second),
    '🎄 Последняя сторис: ' + c.last + ratio(c.last, c.wish),
    '',
    'До финала от открытия письма: ' +
      (c.first
        ? ratio(c.last, c.first).trim().slice(1, -1)
        : 'пока нет данных'),
    '🔄 Меняли пожелание: ' + c.changed + ratio(c.changed, c.last),
    '🧵 Нажали «Поздравить людей в Threads»: ' +
      c.threads +
      ratio(c.threads, c.last),
    '',
    'Проценты на экранах от предыдущего шага, у кнопок от финала. Нажатие не подтверждает публикацию.',
    'Просмотры с момента включения счётчиков, включая вход по ссылке. Без администраторов. Обновление до 30 секунд.',
  ].join('\n');
}

// Single aggregation only when requested. Concurrent commands share the same result.
let cached: { until: number; report: Promise<string> } | undefined;
export function nyReport(db: mongo.Db) {
  if (cached && Date.now() < cached.until) return cached.report;
  const count = (condition: object) => ({ $sum: { $cond: [condition, 1, 0] } });
  const step = (n: number) => count({ $gte: ['$nyStep', n] });
  const report = db
    .collection('newYear2027Letters')
    .aggregate<Counts>(
      [
        {
          $group: {
            _id: null,
            sent: count({ $eq: ['$delivery', 'sent'] }),
            cover: step(1),
            first: step(2),
            second: step(3),
            wish: step(4),
            last: step(5),
            changed: count({ $eq: ['$nyChanged', true] }),
            threads: count({ $eq: ['$nyThreads', true] }),
          },
        },
      ],
      { maxTimeMS: 4000 },
    )
    .next()
    .then((row) =>
      row ? formatNy(row) : 'Срок хранения новогодних писем закончился.',
    )
    .catch(() => {
      cached = undefined;
      return 'Не удалось собрать статистику. Попробуй /ny ещё раз через минуту.';
    });
  cached = { until: Date.now() + 30000, report };
  return report;
}
