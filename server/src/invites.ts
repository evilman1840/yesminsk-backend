import { Schema, model } from 'mongoose';
import { User } from './models/User';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { inCityPhrase } from './data/belarusCities';

/**
 * Приглашения в приложение:
 * 1) Прямая ссылка в мини-апп: t.me/<бот>/start?startapp=inv_<telegramId>_<citySlug>
 * 2) Классическая ссылка в бота: t.me/<бот>?start=invite_<telegramId>
 * Обе ссылки передают приглашение в мини-приложение, где оно сохраняется при согласии с правилами.
 */

const InviteSchema = new Schema(
  {
    inviteeId: { type: Number, required: true, unique: true }, // кого позвали (первое приглашение — главное)
    inviterId: { type: Number, required: true, index: true },
    joined: { type: Boolean, default: false }
  },
  { timestamps: true }
);
export const Invite = model('Invite', InviteSchema);

// Кэш числа приведённых друзей для значков «🤗 Сябр ГУЛЯЙ!» (1+) и «👑 Зорка ГУЛЯЙ!» (3+)
let invitedCache: { at: number; map: Map<number, number> } | null = null;

export async function ensureInvitedCounts(): Promise<Map<number, number>> {
  if (invitedCache && Date.now() - invitedCache.at < 60 * 1000) return invitedCache.map;
  const rows = await Invite.aggregate([
    { $match: { joined: true } },
    { $group: { _id: '$inviterId', n: { $sum: 1 } } }
  ]).catch(() => []);
  const map = new Map<number, number>(rows.map((r: any) => [Number(r._id), Number(r.n)]));
  invitedCache = { at: Date.now(), map };
  return map;
}

export function invitedCountOf(telegramId?: number | null): number {
  if (!telegramId || !invitedCache) return 0;
  return invitedCache.map.get(Number(telegramId)) || 0;
}

// Запомнить приглашение по прямой ссылке ?startapp=inv_<inviterId>
export async function recordDirectInvite(inviteeId: number, inviterId: number) {
  if (!inviteeId || !inviterId || inviteeId === inviterId || !Number.isSafeInteger(inviterId)) return;
  const alreadyUser = await User.exists({ telegramId: inviteeId, hasAgreedToRules: true });
  if (alreadyUser) return;
  const inviterExists = await User.exists({ telegramId: inviterId });
  if (!inviterExists) return;
  await Invite.updateOne({ inviteeId }, { $setOnInsert: { inviteeId, inviterId } }, { upsert: true }).catch(() => {});
}

// Друг нажал «Старт» по приглашению
export async function handleInviteStart(chatId: number, inviteeId: number, inviterId: number, firstName?: string) {
  const inviter = Number.isSafeInteger(inviterId) && inviterId > 0 && inviterId !== inviteeId
    ? await User.findOne({ telegramId: inviterId }, { firstName: 1, cityId: 1, cityName: 1 }).lean()
    : null;
  const bot = (process.env.BOT_USERNAME || 'yesminsk_app_bot').replace(/^@/, '');
  const launchUrl = `https://t.me/${bot}/start${inviter ? `?startapp=inv_${inviterId}` : ''}`;

  const who = inviter ? `<b>${escapeHtml(inviter.firstName)}</b> зовёт тебя в «ГУЛЯЙ!»` : 'Тебя зовут в «ГУЛЯЙ!»';
  const where = inviter ? inCityPhrase(inviter.cityId, inviter.cityName) : 'в Беларуси';
  await sendTelegramMessage(
    chatId,
    `👋 Привет${firstName ? `, ${escapeHtml(firstName)}` : ''}! ${who}: компанию для прогулок, кофе и общения ${escapeHtml(where)}.\n\n` +
      `Без дейтинга, только дружеское общение. Жми кнопку ниже 👇`,
    'Открыть «ГУЛЯЙ!»',
    { url: launchUrl }
  );
}

// Только подтверждённые регистрации. Рост населённого пункта не доказывает авторство.
export function inviteThanks(total: number): string | null {
  if (![1, 3, 10, 25, 50].includes(total) && !(total >= 100 && total % 100 === 0)) return null;
  const signature = '\n\n🤗 Миша Спасатель';
  if (total === 1) return (
    '💛 По твоей ссылке в ГУЛЯЙ! пришёл первый человек!\n\n' +
    'Знаешь, иногда очень хочется выйти на прогулку, а позвать некого. ' +
    'И вот благодаря тебе у кого-то теперь есть шанс найти своих. Спасибо тебе за это!\n\n' +
    'В твоей анкете теперь есть значок <b>«🤗 Сябр ГУЛЯЙ!»</b>.' + signature
  );

  if (total === 10) return (
    '🏅 <b>Амбассадор дружбы</b>\n\n' +
    'По твоей ссылке в ГУЛЯЙ! пришли уже 10 человек! Спасибо тебе, что зажигаешь дружбу по всей Беларуси 💛\n\n' +
    'В твоей анкете теперь медаль! Забери именную открытку в разделе «Мой профиль» → «Амбассадор дружбы».' + signature
  );
  const headline = total === 3
    ? 'По твоей ссылке в ГУЛЯЙ! теперь уже трое!'
    : 'По твоей ссылке в ГУЛЯЙ! уже ' + total + ' человек!';
  const note = total === 3
    ? 'Я один всю Беларусь не соберу)) Спасибо, что помогаешь людям найти друг друга. ' +
      'Ты зажигаешь дружбу 💛\n\nВ твоей анкете теперь значок <b>«👑 Зорка ГУЛЯЙ!»</b>.'
    : 'Представь, если хотя бы двое из них однажды напишут друг другу «Пойдём гулять?» и подружатся. ' +
      'А началось всё с твоего приглашения)) Спасибо тебе, амбассадор дружбы 💛';
  return '<b>' + headline + '</b>\n\n' + note + signature;
}

export async function markInviteJoined(inviteeId: number) {
  const invite = await Invite.findOneAndUpdate({ inviteeId, joined: false }, { $set: { joined: true } });
  if (!invite) return;
  invitedCache = null;
  const inviterId = invite.inviterId;
  await User.updateOne({ telegramId: inviteeId }, { $set: { invitedBy: inviterId } });
  const total = await Invite.countDocuments({ inviterId, joined: true });
  const text = inviteThanks(total);
  if (!text) return;

  // Два одновременных согласия могут увидеть один и тот же итог.
  const claimed = await User.updateOne({
    telegramId: inviterId, isBanned: { $ne: true }, canMessage: { $ne: false },
    $or: [{ inviteThanksAtCount: { $exists: false } }, { inviteThanksAtCount: { $lt: total } }]
  }, { $set: { inviteThanksAtCount: total } });
  if (claimed.modifiedCount === 1) await sendTelegramMessage(inviterId, text);
}

export async function purgeUserInvites(telegramId: number) {
  await Invite.deleteMany({ $or: [{ inviteeId: telegramId }, { inviterId: telegramId }] });
  invitedCache = null;
}
