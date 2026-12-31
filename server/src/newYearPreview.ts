import type { mongo } from 'mongoose';
import { isAdmin } from './adminAccess';

const launch = 'ny2027_preview';
const first = 'Пусть в новом году сбудется важное для тебя';
const second =
  'Тебе не нужно становиться лучше, чтобы тебя любили. Тебя можно любить уже сейчас. Просто так. 🤍';
const isAuthor = (name?: string) => name?.toLowerCase() === 'evilman1840';

// Called only after telegramAuthMiddleware has verified this exact initData.
export function previewForAuthor(
  user: { id: number; username?: string },
  data: string,
  avatar: string,
) {
  if (
    !isAdmin(user.id) ||
    !isAuthor(user.username) ||
    new URLSearchParams(data).get('start_param') !== launch
  )
    return;
  return { first, second, wish: 'Честно. Дурачься. Больше!', avatar };
}

type Ticket = { _id: string; release: string; expires: Date; state: string };
const ticketId = 'ny2027-author-preview';

// One explicit, expiring ticket for one Render release. No recipient or message from the ticket.
// Claim before contacting Telegram. An ambiguous timeout must never cause a duplicate.
export async function deliverPreview(db: mongo.Db) {
  const {
    RENDER_GIT_COMMIT: release,
    RENDER,
    TELEGRAM_BOT_TOKEN: token,
  } = process.env;
  if (!RENDER || !release || !token) return;
  const tickets = db.collection<Ticket>('migrations');
  const claim = await tickets.updateOne(
    { _id: ticketId, release, state: 'approved', expires: { $gt: new Date() } },
    { $set: { state: 'checking' } },
  );
  if (claim.modifiedCount !== 1) return;
  const mark = (state: string) =>
    tickets.updateOne({ _id: ticketId, release }, { $set: { state } });
  const telegram = async (method: string, body: object) => {
    const response = await fetch(
      'https://api.telegram.org/bot' + token + '/' + method,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      },
    );
    const data = (await response.json()) as {
      ok: boolean;
      result?: {
        id?: number;
        username?: string;
        type?: string;
        chat?: { id?: number };
        message_id?: number;
      };
    };
    return data.ok ? data.result : undefined;
  };
  const users = await db
    .collection('users')
    .find(
      { username: /^evilman1840$/i, isBanned: { $ne: true } },
      { projection: { telegramId: 1, _id: 0 } },
    )
    .limit(2)
    .toArray();
  const id = users[0]?.telegramId;
  if (
    users.length !== 1 ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    !isAdmin(id)
  )
    return mark('no-author');
  const bot = await telegram('getMe', {});
  if (bot?.username?.toLowerCase() !== 'yesminsk_app_bot')
    return mark('wrong-bot');
  const chat = await telegram('getChat', { chat_id: id });
  if (chat?.type !== 'private' || chat.id !== id || !isAuthor(chat.username))
    return mark('wrong-chat');
  await mark('sending');
  const result = await telegram('sendMessage', {
    chat_id: id,
    text: '💌 Тебе письмо!\n\nВ нём две записки от гуляк и кое-что от меня.\n\n🤗 Миша Спасатель',
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: '🎄 Открыть письмо',
            url: 'https://t.me/yesminsk_app_bot/start?startapp=' + launch,
          },
        ],
      ],
    },
  });
  await mark(
    result?.chat?.id === id && result?.message_id ? 'sent' : 'unconfirmed',
  );
}
