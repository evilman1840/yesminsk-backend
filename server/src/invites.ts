import { Schema, model } from 'mongoose';
import { User } from './models/User';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';

/**
 * Приглашения в приложение:
 * 1) Прямая ссылка в мини-апп: t.me/<бот>/start?startapp=inv_<telegramId>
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
    ? await User.findOne({ telegramId: inviterId }, { firstName: 1 }).lean()
    : null;
  const bot = (process.env.BOT_USERNAME || 'yesminsk_app_bot').replace(/^@/, '');
  const launchUrl = `https://t.me/${bot}/start${inviter ? `?startapp=inv_${inviterId}` : ''}`;

  const who = inviter ? `<b>${escapeHtml(inviter.firstName)}</b> зовёт тебя в «ГУЛЯЙ!»` : 'Тебя зовут в «ГУЛЯЙ!»';
  await sendTelegramMessage(
    chatId,
    `👋 Привет${firstName ? `, ${escapeHtml(firstName)}` : ''}! ${who}: компанию для прогулок, кофе и общения в Минске.\n\n` +
      `Без дейтинга, только дружеское общение. Жми кнопку ниже 👇`,
    'Открыть «ГУЛЯЙ!»',
    { url: launchUrl }
  );
}

// Друг впервые открыл приложение — отмечаем и благодарим пригласившего
export async function markInviteJoined(inviteeId: number, inviteeName: string) {
  const invite = await Invite.findOneAndUpdate({ inviteeId, joined: false }, { $set: { joined: true } });
  if (!invite) return;
  await User.updateOne({ telegramId: inviteeId }, { $set: { invitedBy: invite.inviterId } });
  sendTelegramMessage(
    invite.inviterId,
    `🎉 <b>${escapeHtml(inviteeName)}</b> теперь в «ГУЛЯЙ!» по твоему приглашению. Спасибо, что зовёшь друзей!`
  );
}

export async function purgeUserInvites(telegramId: number) {
  await Invite.deleteMany({ $or: [{ inviteeId: telegramId }, { inviterId: telegramId }] });
}
