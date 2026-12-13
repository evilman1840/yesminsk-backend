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

// Друг впервые открыл приложение — отмечаем и благодарим пригласившего
export async function markInviteJoined(inviteeId: number, inviteeName: string) {
  const invite = await Invite.findOneAndUpdate({ inviteeId, joined: false }, { $set: { joined: true } });
  if (!invite) return;
  invitedCache = null;
  await User.updateOne({ telegramId: inviteeId }, { $set: { invitedBy: invite.inviterId } });
  const total = await Invite.countDocuments({ inviterId: invite.inviterId, joined: true }).catch(() => 1);
  const badgeNote =
    total === 1
      ? '\n\n🤗 У тебя появился значок <b>«Сябр ГУЛЯЙ!»</b> в анкете! Позови ещё двоих, чтобы открыть значок <b>«👑 Зорка ГУЛЯЙ!»</b>.'
      : total === 3
        ? '\n\n👑 Огонь! Ты привёл уже троих друзей и открыл значок <b>«Зорка ГУЛЯЙ!»</b> рядом с именем!'
        : '';
  sendTelegramMessage(
    invite.inviterId,
    `🎉 <b>${escapeHtml(inviteeName)}</b> теперь в «ГУЛЯЙ!» по твоему приглашению. Спасибо, что зовёшь своих!${badgeNote}`
  );
}

export async function purgeUserInvites(telegramId: number) {
  await Invite.deleteMany({ $or: [{ inviteeId: telegramId }, { inviterId: telegramId }] });
  invitedCache = null;
}
