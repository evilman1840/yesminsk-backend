import { createHash } from 'node:crypto';

type Vote = {
  telegramId: number;
  options?: string[];
  option?: string;
  custom?: string;
};
type Option = { key: string; label: string };
type Recipient = {
  telegramId: number;
  canMessage?: boolean;
  botBlockedAt?: Date | null;
};
type Approval = { original: string; edited: string | null };
export const mailLaunch = 'ny2027';
export const personalWish = 'Честно. Дурачься. Больше!';
export const invitation = {
  text: '💌 Тебе письмо!\n\nВнутри две записки от гуляк и кое-что лично от меня.\n\n🤗 Миша Спасатель',
  reply_markup: {
    inline_keyboard: [
      [
        {
          text: '🎄 Открыть письмо',
          url: 'https://t.me/yesminsk_app_bot/start?startapp=' + mailLaunch,
        },
      ],
    ],
  },
};

// Dry run only. Same snapshot gives the same order. No Telegram calls or writes.
// Match before editing, never by position in a changing poll.
export function planLetters(
  recipients: Recipient[],
  votes: Vote[],
  options: Option[],
  review: Approval[],
) {
  const approved = new Map(review.map((r) => [r.original, r.edited]));
  const byId = new Map(votes.map((v) => [v.telegramId, v]));
  const byText = new Map<string, Set<number>>();
  let pending = 0;
  for (const v of votes) {
    if (!v.custom?.trim()) continue;
    if (!approved.has(v.custom)) {
      pending++;
      continue;
    }
    const text = approved.get(v.custom);
    if (!text) continue;
    const authors = byText.get(text) ?? new Set<number>();
    authors.add(v.telegramId);
    byText.set(text, authors);
  }
  if (
    options.length !== 6 ||
    new Set(options.map((o) => o.key)).size !== 6 ||
    byText.size < 3
  )
    throw Error('Проверь варианты опроса');
  const ready = options.map((o) => ({ ...o, authors: new Set<number>() }));
  const custom = [...byText].map(([label, authors], i) => ({
    label,
    authors,
    key: 'custom' + i,
  }));
  const uses = new Map([...ready, ...custom].map((o) => [o.key, 0]));
  const order = (id: number) =>
    createHash('sha256')
      .update('ny2027:' + id)
      .digest('hex');
  const unique = new Map(recipients.map((r) => [r.telegramId, r]));
  if (unique.size !== recipients.length) throw Error('Повтор получателя');
  const sorted = recipients
    .map((r) => ({ ...r, rank: order(r.telegramId) }))
    .sort((a, b) => a.rank.localeCompare(b.rank));
  const letters = sorted.map(
    ({ telegramId, canMessage, botBlockedAt, rank }) => {
      if (!Number.isSafeInteger(telegramId) || telegramId <= 0)
        throw Error('Неверный получатель');
      const vote = byId.get(telegramId);
      const chosen = new Set(
        vote?.options?.length ? vote.options : [vote?.option],
      );
      const pool = ready.filter((o) => !chosen.has(o.key));
      const other = custom.filter((o) => !o.authors.has(telegramId));
      const take = (list: typeof ready, offset: number) => {
        const min = Math.min(...list.map((x) => uses.get(x.key)!));
        const ties = list.filter((x) => uses.get(x.key) === min);
        if (!ties.length) throw Error('Не хватает записок');
        const pick =
          ties[parseInt(rank.slice(offset, offset + 8), 16) % ties.length];
        uses.set(pick.key, min + 1);
        return pick;
      };
      const first = take(pool.length ? pool : other, 0);
      const second = take(
        other.filter((o) => o.label !== first.label),
        8,
      );
      if (
        [first, second].some(
          (o) => o.authors.has(telegramId) || chosen.has(o.key),
        ) ||
        first.label === second.label
      )
        throw Error('Ошибка распределения');
      return {
        telegramId,
        bot: canMessage === true && !botBlockedAt,
        doubleCustom: !pool.length,
        first: first.label,
        second: second.label,
      };
    },
  );
  return { letters, pending, uses };
}

// No letters are created by this module. Only retrieve a previously assigned,
// unexpired pair for the account resolved by the authenticated /me handler.
export async function readLetter(
  db: import('mongoose').mongo.Db,
  account: import('mongoose').Types.ObjectId,
  signedData: string,
  portrait: () => Promise<string>,
  track = false,
) {
  if (new URLSearchParams(signedData).get('start_param') !== mailLaunch) return;
  const row = await db
    .collection('newYear2027Letters')
    .findOne(
      { _id: account, expiresAt: { $gt: new Date() } },
      { projection: { _id: 0, first: 1, second: 1, nyStep: 1, nyChanged: 1, nyThreads: 1 } },
    );
  if (
    !row ||
    typeof row.first !== 'string' ||
    typeof row.second !== 'string' ||
    !row.first ||
    !row.second ||
    row.first === row.second
  )
    return;
  const avatar = await portrait();
  return {
    ...(track ? {progress: {step:Number(row.nyStep)||0, changed:!!row.nyChanged, threads:!!row.nyThreads}} : {}),
    first: row.first,
    second: row.second,
    avatar: avatar || '/misha-questionnaire-v1.jpg',
    wish: personalWish,
  };
}
