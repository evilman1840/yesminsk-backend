import { phraseRow, handlePhraseButton } from './phraseButtons';
import { Express, Request, Response, NextFunction } from 'express';
import { Schema, model, Document } from 'mongoose';
import mongoose from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { User } from './models/User';
import { DeletedAccountBan } from './models/DeletedAccountBan';
import { Event } from './models/Event';
import { escapeHtml, sendTelegramMessage, userMentionHtml } from './utils/telegramNotify';
import { isAdmin } from './news';
import { formatWhen, eventSummaryHtml, eventAppPath } from './eventNotify';
import { formatLocationWithCity, resolveEventCityFromLatLng } from './data/belarusCities';
import { audienceNote } from './eventAudience';
import { removeUserPhotos, removeEventPhotos } from './photoModeration';
import { AUTO_BAN_NOTICE, stopDetails, StopHit } from './stopWords';
import { BanEvidence } from './models/BanEvidence';
import { enabled as contactEnabled,linkReport,owner as contactOwner } from './supportStore';
import { pastAccount } from './deletedAccounts';

/**
 * Модерация: жалобы на анкеты и сходки, автоскрытие после 3 жалоб, бан через кнопки в боте.
 * Жалобы приходят администраторам (ADMIN_TELEGRAM_IDS) в чат с ботом.
 */

export type ReportReason = 'boundary' | 'flirt' | 'rude' | 'spam' | 'fake' | 'photo' | 'danger' | 'minor' | 'other';

export const REASONS: Record<ReportReason, string> = {
  boundary: '🛑 Нарушает границы, давит в общении',
  flirt: '💋 Флирт, намёки на свидания',
  rude: '😠 Грубость, оскорбления',
  spam: '📢 Спам или реклама',
  fake: '🎭 Фейк, чужие фото',
  photo: '📷 Неприличное фото',
  danger: '⚠️ Опасное поведение',
  minor: '🔞 Похоже, младше 18',
  other: '❓ Другое'
};

const AUTO_HIDE_AFTER = 3; // столько разных людей пожаловались — скрываем до проверки
const WAVE_PAUSE_AFTER = 2; // 2 открытые жалобы от разных людей (или 1 danger) — пауза на новые 👋 до проверки

// Жалоба «неприличное фото» прячет фото сразу только у новых аккаунтов: у давних так можно было бы скрыть фото кому угодно
const NEW_ACCOUNT_DAYS = 7;
const isNewAccount = (u: any) => {
  const created = u?.createdAt ? new Date(u.createdAt).getTime() : u?._id?.getTimestamp?.().getTime();
  return !created || Date.now() - created < NEW_ACCOUNT_DAYS * 24 * 60 * 60 * 1000;
};

/** Строка для карточек модератора: человек уже удалял аккаунт. Пустая, если не удалял */
export const pastAccountLine = (past?: { times: number; reports: number; reasons: string[] } | null): string => {
  if (!past?.times) return '';
  const reasons = past.reasons.map((r) => REASONS[r as ReportReason] || r).join(', ');
  return `♻️ Удалял(а) аккаунт: ${past.times} раз${past.times > 1 && past.times < 5 ? 'а' : ''}` + (past.reports ? ` · жалоб на прежние анкеты: ${past.reports}${reasons ? ` (${escapeHtml(reasons)})` : ''}` : '');
};

interface IReport extends Document {
  evidence?:mongoose.Types.ObjectId[];
  fromTelegramId: number;
  targetType: 'user' | 'event';
  targetId: string;
  reason: ReportReason;
  comment: string;
  status: 'open' | 'dismissed' | 'actioned';
  createdAt: Date;
}

const ReportSchema = new Schema<IReport>(
  {
    fromTelegramId: { type: Number, required: true },
    targetType: { type: String, enum: ['user', 'event'], required: true },
    targetId: { type: String, required: true, index: true },
    reason: { type: String, enum: Object.keys(REASONS), required: true },
    evidence: {type:[Schema.Types.ObjectId],default:undefined},
    comment: { type: String, maxlength: 500, default: '' },
    status: { type: String, enum: ['open', 'dismissed', 'actioned'], default: 'open', index: true }
  },
  { timestamps: true }
);
// Один человек — одна жалоба на одну цель
ReportSchema.index({ fromTelegramId: 1, targetType: 1, targetId: 1 }, { unique: true });

export const Report = model<IReport>('Report', ReportSchema);

/* ---------- Сообщения администраторам ---------- */

const adminIds = () =>
  (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean);

async function callBot(method: string, body: any, signal?: AbortSignal) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    return await res.json().catch(() => ({}));
  } catch (err: any) {
    console.warn(`⚠️ Ошибка Telegram (${method} в moderation):`, err?.message || err);
    return {};
  }
}

export async function notifyAdmins(html: string, buttons: { text: string; data: string }[], recipients = adminIds(), reviewQuote = ''): Promise<boolean> {
  const sent = await Promise.all(recipients.map(async (id) => {
    const response = await callBot('sendMessage', {
      chat_id: id,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data })), ...(reviewQuote ? phraseRow(id, reviewQuote) : [])] }
    }, AbortSignal.timeout(5000)).catch(() => null);
    return response?.ok === true;
  }));
  return sent.some(Boolean);
}

export function notifyLiveStatusReview(
  author: { telegramId: number; firstName: string; username?: string },
  status: { id: string; want: string; offer: string },
  reason: string
) {
  const key = `${author.telegramId}:${status.id}`;
  return notifyAdmins(
    `⚠️ <b>Статус «Хочу / Могу» на проверке</b>\n\n` +
      `${userMentionHtml(author)} · ID ${author.telegramId}\n` +
      `Хочу: ${escapeHtml(status.want || 'не заполнено')}\n` +
      `Могу: ${escapeHtml(status.offer || 'не заполнено')}\n\n` +
      `Причина: ${escapeHtml(reason)}\nСтатус скрыт до твоего решения.`,
    [
      { text: '✅ Опубликовать', data: `lsok:${key}` },
      { text: '🗑 Отклонить', data: `lsno:${key}` }
    ]
  );
}

async function decideLiveStatusReview(telegramId: number, id: string, approve: boolean) {
  const query = { telegramId, 'liveStatusReview.id': id };
  const review = (await User.findOne(query, { liveStatusReview: 1 }).lean())?.liveStatusReview;
  if (!review) return 'Статус уже заменён, снят или проверен';
  const { want, offer, expiresAt } = review;
  if (approve && expiresAt.getTime() > Date.now()) {
    const result = await User.updateOne(
      { ...query, isBanned: { $ne: true }, 'liveStatusReview.expiresAt': { $gt: new Date() } },
      { $set: { liveStatus: { want, offer, expiresAt } }, $unset: { liveStatusReview: 1 } }
    );
    return result.modifiedCount ? '✅ Статус опубликован' : 'Статус уже недоступен для публикации';
  }
  const result = await User.updateOne(query, { $unset: { liveStatusReview: 1 } });
  return result.modifiedCount
    ? approve ? 'Срок статуса уже истёк' : '🗑 Статус отклонён'
    : 'Статус уже заменён, снят или проверен';
}

/* ---------- Стоп-слова: митинги, протесты, политика ---------- */

export const BANNED_ERROR = 'Аккаунт заблокирован за нарушение правил';

export type StopSource = 'event' | 'eventEdit' | 'message' | 'profile' | 'wish' | 'directChat' | 'place' | 'gamePrize' | 'meetupChat' | 'draw';
const STOP_SOURCES: Record<StopSource, string> = {
  event: 'новая сходка',
  eventEdit: 'изменение сходки',
  message: 'сообщение участникам сходки',
  profile: 'анкета',
  wish: 'своё желание в «Хочу сходить»',
  directChat: 'личный чат 1 на 1',
  place: 'предложение места',
  meetupChat: 'чат сходки или вопрос организатору',
  draw: 'текст в игре «Нарисуй!»',
  gamePrize: 'вопрос или ответ в «Крестиках-Ноликах»'
};

/**
 * Нашли стоп-слова (stopWords.ts). ban — автор сразу в бан, его сходки скрыты; review — только сообщаем.
 * В обоих случаях администратор получает текст и решает кнопкой
 */
export async function reportStopWords(hit: StopHit, source: StopSource, telegramId: number, texts: Array<string | undefined>, eventId?: string) {
  const u = await User.findOne({ telegramId }, { firstName: 1, username: 1, age: 1 }).lean();
  const who = `👤 <b>${escapeHtml(u?.firstName || '-')}</b>${u?.age ? `, ${u.age}` : ''}${u?.username ? ` · @${escapeHtml(u.username)}` : ''} · ID ${telegramId}`;
  const details = stopDetails(hit, texts);
  const quote = escapeHtml(details.text.slice(0, 1200));
  const head = `Источник: ${STOP_SOURCES[source]}\nНашли: <b>${escapeHtml(details.words.join(', ').slice(0, 500))}</b>\n\n${who}\n\n📝 ${quote}`;

  if (hit.level === 'ban') {
    // Видимые сейчас сходки помечаем: если это ошибка, вернём ровно их
    await Event.updateMany({ 'creator.telegramId': telegramId, isActive: true }, { $set: { stopWordsHold: true } });
    if (eventId && mongoose.Types.ObjectId.isValid(eventId)) await Event.updateOne({ _id: eventId }, { $set: { stopWordsHold: true, isActive: false } });
    const evidenceId = new mongoose.Types.ObjectId();
    await banUser(telegramId, 'Стоп-слова · ' + STOP_SOURCES[source], 'Автоматический фильтр', evidenceId);
    if (u?._id && details.text) {
      await BanEvidence.create({ _id: evidenceId, account: u._id, ...details,
        expiresAt: new Date(Date.now() + 7 * 86400000) })
        .catch(() => console.warn('Не удалось сохранить основание автобана'));
    }
    sendTelegramMessage(
      telegramId,
      AUTO_BAN_NOTICE
    );
    notifyAdmins(`🚨 <b>Стоп-слова: автобан</b>\n${head}\n\n🙈 Человек забанен, его сходки скрыты. Реши сам.`, [
      { text: '✅ Ошибка, вернуть', data: `swok:${telegramId}` },
      { text: '🚫 Бан оставить', data: `swban:${telegramId}` }
    ]);
    return;
  }

  if (source === 'directChat' && hit.withheld) {
    const owner = contactOwner();
    return notifyAdmins(
      `👀 <b>Проверь личное сообщение</b>\n${head}\n\nСообщение не доставлено собеседнику. Аккаунт не заблокирован. Одобрение не отправит сообщение.`,
      [
        { text: '🚫 Забанить', data: `ban:${telegramId}:review:directChat` },
        { text: '✅ Всё в порядке', data: 'swreviewok' }
      ],
      owner ? [owner] : adminIds(), details.text.slice(0, 1200)
    );
  }

  const isEvent = Boolean(eventId) && (source === 'event' || source === 'eventEdit' || source === 'message');
  notifyAdmins(
    `👀 <b>Стоп-слова: проверь</b>\n${head}\n\nНичего не скрыто, слова двусмысленные.`,
    isEvent
      ? [
          { text: '🗑 Скрыть сходку', data: `delev:${eventId}` },
          { text: '🚫 Забанить', data: `ban:${telegramId}:review:${source}` },
          { text: '✅ Всё в порядке', data: 'swreviewok' }
        ]
      : [
          { text: '🚫 Забанить', data: `ban:${telegramId}:review:${source}` },
          { text: '✅ Всё в порядке', data: 'swreviewok' }
        ],
    adminIds(), details.text.slice(0, 1200)
  );
}

// «Ошибка, вернуть»: снимаем бан и возвращаем сходки, скрытые автобаном
async function undoStopWordsBan(telegramId: number) {
  const hasAccount = await unbanUser(telegramId, 'Отмена автоматической блокировки');
  await Event.updateMany({ 'creator.telegramId': telegramId, stopWordsHold: true }, { $set: { isActive: true }, $unset: { stopWordsHold: 1 } });
  const text = hasAccount
    ? '✅ Модератор проверил: всё в порядке, блокировка снята, сходки снова видны. Извини за неудобство!'
    : '✅ Модератор снял блокировку. Можно снова открыть «ГУЛЯЙ!» и создать анкету.';
  sendTelegramMessage(telegramId, text, 'Открыть «ГУЛЯЙ!»');
}

/**
 * Стоп-слово в чате сходки: сам чат временно отключаем и отправляем сообщение администратору на проверку.
 */
export async function reportChatStopWords(
  hit: StopHit,
  telegramId: number,
  event: { _id: unknown; title: string },
  kind: 'group' | 'question',
  text: string
) {
  const u = await User.findOne({ telegramId }, { firstName: 1, username: 1, age: 1 }).lean();
  const who = `👤 <b>${escapeHtml(u?.firstName || '-')}</b>${u?.age ? `, ${u.age}` : ''}${u?.username ? ` · @${escapeHtml(u.username)}` : ''} · ID ${telegramId}`;
  const kindLabel = kind === 'group' ? 'общий чат сходки' : 'вопрос организатору';
  const eventId = String(event._id);
  const quote = escapeHtml(text.slice(0, 1000));
  notifyAdmins(
    `🚨 <b>Стоп-слова в чате сходки</b>\n` +
      `Сходка: «${escapeHtml(event.title)}» (${kindLabel})\n` +
      `Нашли: <b>${escapeHtml(hit.matches.join(', '))}</b>\n\n` +
      `${who}\n\n` +
      `📝 ${quote}\n\n` +
      `⏸ Чат этой сходки временно отключён до твоей проверки.`,
    [
      { text: '✅ Включить чат', data: `chatok:${eventId}` },
      { text: '🚫 Бан автора', data: `ban:${telegramId}:chat` },
      { text: '🗑 Скрыть сходку', data: `delev:${eventId}` }
    ]
  );
}

/* ---------- Действия модератора ---------- */

// Update the flag and the private timeline in the same document. A repeated click
// still runs the existing moderation side effects but cannot invent another transition.
async function setBanState(telegramId: number, ban: boolean, reason: string, source: string, evidenceId?: mongoose.Types.ObjectId) {
  return User.updateOne({ telegramId }, [{
    $set: {
      isBanned: ban,
      hiddenByReports: false,
      banHistory: { $cond: [
        { $eq: [{ $ifNull: ['$isBanned', false] }, ban] },
        '$banHistory',
        { $concatArrays: [
          { $ifNull: ['$banHistory', []] },
          [{ at: '$$NOW', ban, reason: { $literal: reason.slice(0, 240) }, source: { $literal: source }, ...(evidenceId ? { evidenceId } : {}) }]
        ] }
      ] }
    }
  }]);
}

function buttonReason(kind?: string, code?: string) {
  if ((kind === 'user' || kind === 'event') && code && Object.hasOwn(REASONS, code)) {
    return (kind === 'event' ? 'Жалоба на сходку · ' : 'Жалоба на участника · ') + REASONS[code as ReportReason];
  }
  if (kind === 'review' && code && Object.hasOwn(STOP_SOURCES, code))
    return 'Проверка стоп-слов · ' + STOP_SOURCES[code as StopSource];
  if (kind === 'chat') return 'Стоп-слова в чате сходки';
  if (kind === 'hidden') return 'Проверка частых блокировок участниками';
  if (kind === 'return') return 'Проверка после удаления анкеты с жалобами';
  return 'Причина не указана в старой кнопке';
}

export async function banUser(telegramId: number, reason: string, source = 'Бот', evidenceId?: mongoose.Types.ObjectId) {
  await setBanState(telegramId, true, reason, source, evidenceId);
  // Сходки забаненного скрываем
  await Event.updateMany({ 'creator.telegramId': telegramId, isActive: true }, { $set: { isActive: false } });
  await Report.updateMany({ targetType: 'user', targetId: String(telegramId), status: 'open' }, { $set: { status: 'actioned' } });
}

export async function unbanUser(telegramId: number, reason = 'Снято командой администратора', source = 'Бот'): Promise<boolean> {
  const updated = await setBanState(telegramId, false, reason, source);
  await DeletedAccountBan.deleteOne({ _id: telegramId });
  return updated.matchedCount > 0;
}

export async function clearUser(telegramId: number) {
  await User.updateOne({ telegramId }, { $set: { hiddenByReports: false } });
  await Report.updateMany({ targetType: 'user', targetId: String(telegramId), status: 'open' }, { $set: { status: 'dismissed' } });
}

export async function removeEvent(eventId: string) {
  if (!mongoose.Types.ObjectId.isValid(eventId)) return;
  await Event.updateOne({ _id: eventId }, { $set: { isActive: false } });
  await Report.updateMany({ targetType: 'event', targetId: eventId, status: 'open' }, { $set: { status: 'actioned' } });
}

export async function clearEvent(eventId: string) {
  if (!mongoose.Types.ObjectId.isValid(eventId)) return;
  await Event.updateOne({ _id: eventId, isActive: false }, { $set: { isActive: true } });
  await Report.updateMany({ targetType: 'event', targetId: eventId, status: 'open' }, { $set: { status: 'dismissed' } });
}

/**
 * Нажатие кнопки под жалобой в боте. Возвращает true, если это была кнопка модерации
 */
export async function handleModerationCallback(query: any): Promise<boolean> {
  if (await handlePhraseButton(query, callBot)) return true;
  const data: string = query.data || '';
  const [action, id, reviewId] = data.split(':');
  if (!['ban', 'okuser', 'delev', 'okev', 'delphu', 'delphe', 'okphu', 'okphe', 'swok', 'swban', 'swreviewok', 'chatok', 'lsok', 'lsno'].includes(action)) return false;

  if (!isAdmin(query.from?.id)) {
    callBot('answerCallbackQuery', { callback_query_id: query.id, text: 'Только для администратора' });
    return true;
  }

  let result = '';
  if (action === 'lsok' || action === 'lsno') {
    result = /^\d+$/.test(id || '') && /^[a-f0-9-]{36}$/.test(reviewId || '')
      ? await decideLiveStatusReview(Number(id), reviewId, action === 'lsok')
      : 'Статус не найден';
  } else if (action === 'ban') {
    await banUser(Number(id), buttonReason(reviewId, data.split(':')[3]));
    result = '🚫 Пользователь забанен';
  } else if (action === 'swreviewok') {
    // Решение относится только к уведомлению. Жалобы и видимость не меняем.
    result = '✅ Проверено, всё в порядке';
  } else if (action === 'swok') {
    await undoStopWordsBan(Number(id));
    result = '✅ Бан снят, сходки вернулись';
  } else if (action === 'swban') {
    await Event.updateMany({ 'creator.telegramId': Number(id), stopWordsHold: true }, { $unset: { stopWordsHold: 1 } });
    result = '🚫 Бан оставлен';
  } else if (action === 'okuser') {
    await clearUser(Number(id));
    result = '✅ Жалобы отклонены, анкета снова видна';
  } else if (action === 'delev') {
    await removeEvent(id);
    result = '🗑 Сходка скрыта';
  } else if (action === 'okev') {
    await clearEvent(id);
    result = '✅ Жалобы отклонены, сходка снова видна';
  } else if (action === 'delphu') {
    // Жалоба на фото: удаляем все фото человека и пишем ему
    await removeUserPhotos(Number(id));
    sendTelegramMessage(Number(id), '🗑 Твои фото удалены: они нарушают правила «ГУЛЯЙ!». Загрузи, пожалуйста, другие.', 'Открыть «ГУЛЯЙ!»', '?tab=profile');
    result = '🗑 Фото удалены';
  } else if (action === 'delphe') {
    await removeEventPhotos(id);
    result = '🗑 Фото сходки удалены';
  } else if (action === 'okphu') {
    await User.updateOne({ telegramId: Number(id) }, { $set: { photosHidden: false } });
    result = '✅ Фото в порядке, снова видны';
  } else if (action === 'okphe') {
    if (mongoose.Types.ObjectId.isValid(id)) await Event.updateOne({ _id: id }, { $set: { photosHidden: false } });
    result = '✅ Фото в порядке, снова видны';
  } else if (action === 'chatok') {
    if (mongoose.Types.ObjectId.isValid(id)) {
      await Event.updateOne({ _id: id }, { $unset: { chatPaused: 1, chatPausedAt: 1 } });
    }
    result = '✅ Чат сходки снова включён';
  }

  callBot('answerCallbackQuery', { callback_query_id: query.id, text: result });
  // Отмечаем решение прямо в сообщении с жалобой и убираем кнопки
  if (query.message) {
    callBot('editMessageText', {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: `${query.message.text}\n\n${result}`,
      disable_web_page_preview: true
    });
  }
  return true;
}

/**
 * Команды администратора: /unban <id>
 */
export async function handleModerationCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  const m = text.match(/^\/unban\s+(\d+)/i);
  if (!m) return false;
  if (!isAdmin(message.from?.id)) return false;
  await unbanUser(Number(m[1]));
  sendTelegramMessage(message.chat.id, `✅ Пользователь ${m[1]} разбанен.`);
  return true;
}

/**
 * /event руки вверх — найти сходку по названию или месту (и скрытые тоже) и показать, кому она видна и почему.
 * Удалённые организатором или модератором не хранятся — их бот не найдёт
 */
export async function handleEventLookupCommand(message: any): Promise<boolean> {
  const m = (message.text || '').trim().match(/^\/event(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (!m || !isAdmin(message.from?.id)) return false;
  const chatId = message.chat.id;
  const query = (m[1] || '').trim().slice(0, 60);
  if (!query) {
    sendTelegramMessage(chatId, '🔎 Напиши часть названия или места: <code>/event руки вверх</code>');
    return true;
  }
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const events = await Event.find({ $or: [{ title: re }, { locationName: re }], dateTime: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } })
    .sort({ dateTime: 1 })
    .limit(5);
  if (!events.length) {
    sendTelegramMessage(chatId, `🔎 По «${escapeHtml(query)}» ничего не нашёл среди сегодняшних и будущих сходок.\n\nЕсли сходка была, её удалили: организатор или модератор. Удалённые не хранятся.`);
    return true;
  }
  for (const ev of events) {
    const id = String(ev._id);
    const [creator, me, hiddenBy, reports] = await Promise.all([
      User.findOne({ telegramId: ev.creator.telegramId }, { isBanned: 1 }).lean(),
      User.findOne({ telegramId: message.from.id }, { hiddenEvents: 1 }).lean(),
      User.countDocuments({ hiddenEvents: id }),
      Report.countDocuments({ targetType: 'event', targetId: id, status: 'open' })
    ]);
    const status = ev.isActive
      ? '✅ Видна в ленте'
      : `🙈 Скрыта: ${ev.stopWordsHold ? 'стоп-слова' : creator?.isBanned ? 'организатор забанен' : reports ? 'жалобы' : 'модератор скрыл'}`;
    const lines = [
      eventSummaryHtml(ev),
      `👤 ${escapeHtml(ev.creator.name || '-')}${ev.creator.username ? ` · @${escapeHtml(ev.creator.username)}` : ''} · ID ${ev.creator.telegramId}`,
      '',
      status,
      `👥 Для кого: ${audienceNote(ev) || 'все'}`,
      ...(reports ? [`⚠️ Открытых жалоб: ${reports}`] : []),
      ...(hiddenBy ? [`👋 «Неинтересно» нажали: ${hiddenBy}${me?.hiddenEvents?.includes(id) ? ' (и ты тоже)' : ''}`] : []),
      ...(ev.participants.some((p) => p.telegramId === message.from.id) ? ['⭐ Ты записан: ищи во вкладке «Мои»'] : [])
    ];
    await sendTelegramMessage(chatId, lines.join('\n'), 'Открыть сходку', eventAppPath(ev));
  }
  return true;
}

/* ---------- Адреса для приложения ---------- */

/**
 * Забаненные могут удалить свой аккаунт, а остальные изменения блокируются.
 */
export function banGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.path.startsWith('/telegram/') ||
      (req.method === 'DELETE' && /^\/users\/me\/?$/i.test(req.path))) return next();
  return telegramAuthMiddleware(req as AuthenticatedRequest, res, async () => {
    try {
      const telegramId = (req as AuthenticatedRequest).telegramUser!.id;
      const me = await User.findOne({ telegramId }, { isBanned: 1 }).lean();
      if (me?.isBanned || (!me && await DeletedAccountBan.exists({ _id: telegramId }))) {
        return res.status(403).json({ error: BANNED_ERROR });
      }
      next();
    } catch {
      next();
    }
  });
}

/**
 * Автопауза на отправку новых 👋 незнакомым людям:
 * 2 открытые жалобы от разных людей ИЛИ 1 открытая жалоба с причиной danger.
 * Снимается сразу после нажатия модератором «✅ Всё в порядке» (статус жалоб -> dismissed).
 */
export async function isWavePausedByReports(telegramId: number): Promise<boolean> {
  const targetId = String(telegramId);
  const [openCount, hasDanger] = await Promise.all([
    Report.countDocuments({ targetType: 'user', targetId, status: 'open' }),
    Report.exists({ targetType: 'user', targetId, status: 'open', reason: 'danger' })
  ]);
  return openCount >= WAVE_PAUSE_AFTER || Boolean(hasDanger);
}

export interface ChatReportExcerpt {
  id?:mongoose.Types.ObjectId;
  senderName: string;
  text: string;
  createdAt: Date;
}

async function contactCase(fromTelegramId:number,targetType:string,targetId:string,account:unknown){
 if(!contactEnabled())return {};
 try{
 const report=await Report.findOne({fromTelegramId,targetType,targetId,status:'open'},'reason').lean();
 if(report)return {caseId:await linkReport(account as mongoose.Types.ObjectId,report._id as mongoose.Types.ObjectId,report.reason==='danger')};
 }catch{
 console.warn('Не удалось связать жалобу с обращением');
 void sendTelegramMessage(contactOwner(),'🛡 Жалоба сохранена. Не удалось открыть диалог. Проверь очередь модерации.').catch(()=>{});
 }
 return {};
}

export async function submitUserReport(opts: {
  fromId: number;
  targetId: number;
  reason: string;
  comment?: string;
  chatMessages?: ChatReportExcerpt[];
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { fromId, targetId: targetIdNum, reason } = opts;
  const comment = String(opts.comment || '').slice(0, 500);
  if (!Number.isSafeInteger(targetIdNum) || targetIdNum <= 0 || targetIdNum === fromId || !Object.prototype.hasOwnProperty.call(REASONS, reason)) {
    return { status: 400, body: { error: 'Неполная жалоба' } };
  }

  const reporter = await User.findOne({ telegramId: fromId });
  if (!reporter?.hasAgreedToRules || reporter.isBanned) {
    return { status: 403, body: { error: 'Жалобу можно отправить из активного аккаунта ГУЛЯЙ!' } };
  }

  const targetId = String(targetIdNum);
  // Тот, кто пожаловался, больше не видит этого человека (даже при повторной жалобе из чата)
  await User.updateOne({ telegramId: fromId }, { $addToSet: { blockedUsers: targetIdNum } });

  try {
    await Report.create({ fromTelegramId: fromId, targetType: 'user', targetId, reason, comment, evidence:contactEnabled()?opts.chatMessages?.map(m=>m.id):undefined });
  } catch (err: any) {
    if (err?.code === 11000) return { status: 200, body: { success: true, duplicate: true,...await contactCase(fromId,'user',targetId,reporter._id) } };
    throw err;
  }

  const [openCount, hasDanger, target, past] = await Promise.all([
    Report.countDocuments({ targetType: 'user', targetId, status: 'open' }),
    Report.exists({ targetType: 'user', targetId, status: 'open', reason: 'danger' }),
    User.findOne({ telegramId: targetIdNum }),
    pastAccount(targetIdNum)
  ]);

  const reporterLine = `От: ${escapeHtml(reporter?.firstName || 'пользователь')}${reporter?.username ? ` (@${escapeHtml(reporter.username)})` : ''} · ID ${fromId}`;
  const commentLine = comment ? `\n💬 «${escapeHtml(comment)}»` : '';
  const isPhoto = reason === 'photo';
  const photoHidden = isPhoto && isNewAccount(target);
  if (photoHidden) await User.updateOne({ telegramId: targetIdNum }, { $set: { photosHidden: true } });

  const pastLine = pastAccountLine(past);
  const autoHidden = openCount + (past?.reports || 0) >= AUTO_HIDE_AFTER && !target?.hiddenByReports;
  if (autoHidden) await User.updateOne({ telegramId: targetIdNum }, { $set: { hiddenByReports: true } });
  const wavePaused = !autoHidden && (openCount >= WAVE_PAUSE_AFTER || Boolean(hasDanger));

  const linked=await contactCase(fromId,'user',targetId,reporter._id);
  if(contactEnabled())return {status:200,body:{success:true,...linked}};
  let chatBlock = '';
  if (opts.chatMessages?.length) {
    const lines = opts.chatMessages.map((m) => {
      const time = m.createdAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Minsk' });
      return `${time} <b>${escapeHtml(m.senderName)}</b>: ${escapeHtml(m.text.slice(0, 220))}`;
    });
    chatBlock = `\n\n💬 <b>Последние сообщения пары (${opts.chatMessages.length}):</b>\n${lines.join('\n')}`.slice(0, 1800);
  }

  const header = opts.chatMessages
    ? `⚠️ <b>Жалоба из личного чата</b> (${openCount} открыт${openCount === 1 ? 'ая' : 'ых'})`
    : `⚠️ <b>Жалоба на анкету</b> (${openCount} открыт${openCount === 1 ? 'ая' : 'ых'})`;

  notifyAdmins(
    `${header}\n\n` +
      `👤 <b>${escapeHtml(target?.firstName || '-')}</b>${target?.age ? `, ${target.age}` : ''}` +
      `${target?.username ? ` · @${escapeHtml(target.username)}` : ''} · ID ${targetIdNum}\n` +
      `📝 ${escapeHtml(target?.bio || 'без описания')}\n\n` +
      `Причина: ${REASONS[reason as ReportReason]}${commentLine}\n${reporterLine}` +
      (pastLine ? `\n${pastLine}` : '') +
      chatBlock +
      (autoHidden ? `\n\n🙈 Анкета скрыта автоматически (${AUTO_HIDE_AFTER}+ жалоб) до твоего решения.` : '') +
      (wavePaused ? `\n\n⏸ Отправка новых 👋 временно приостановлена до твоего решения.` : '') +
      (isPhoto
        ? photoHidden
          ? `\n\n🙈 Фото человека скрыты до твоего решения (аккаунт новый). Посмотреть: /photos ${targetIdNum}`
          : `\n\n👀 Аккаунт давний — фото пока видны, реши сам. Посмотреть: /photos ${targetIdNum}`
        : ''),
    isPhoto
      ? [
          { text: '🗑 Удалить фото', data: `delphu:${targetIdNum}` },
          { text: '🚫 Забанить', data: `ban:${targetIdNum}:user:${reason}` },
          { text: '✅ Фото в порядке', data: `okphu:${targetIdNum}` }
        ]
      : [
          { text: '🚫 Забанить', data: `ban:${targetIdNum}:user:${reason}` },
          { text: '✅ Всё в порядке', data: `okuser:${targetIdNum}` }
        ]
  );

  return { status: 200, body: { success: true } };
}

export function setupModerationRoutes(app: Express) {
  app.post('/api/reports', telegramAuthMiddleware as any, rateLimit({ name: 'жалобы', windowMs: 10 * 60 * 1000, max: 8 }), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const fromId = req.telegramUser!.id;
      const { targetType, targetId: rawTargetId, reason } = req.body;
      const comment = String(req.body.comment || '').slice(0, 500);

      if (targetType === 'user') {
        const result = await submitUserReport({
          fromId,
          targetId: Number(rawTargetId),
          reason: String(reason || ''),
          comment
        });
        return res.status(result.status).json(result.body);
      }

      const targetId = String(rawTargetId ?? '').toLowerCase();
      if (targetType !== 'event' || !targetId || !mongoose.Types.ObjectId.isValid(targetId) || !Object.prototype.hasOwnProperty.call(REASONS, reason)) {
        return res.status(400).json({ error: 'Неполная жалоба' });
      }

      const reporter = await User.findOne({ telegramId: fromId });
      if (!reporter?.hasAgreedToRules || reporter.isBanned) return res.status(403).json({ error: 'Жалобу можно отправить из активного аккаунта ГУЛЯЙ!' });
      const reporterLine = `От: ${escapeHtml(reporter?.firstName || 'пользователь')}${reporter?.username ? ` (@${escapeHtml(reporter.username)})` : ''} · ID ${fromId}`;

      try {
        await Report.create({ fromTelegramId: fromId, targetType, targetId, reason, comment });
      } catch (err: any) {
        if (err?.code === 11000) return res.json({ success: true, duplicate: true,...await contactCase(fromId,'event',targetId,reporter._id) });
        throw err;
      }

      const openCount = await Report.countDocuments({ targetType, targetId, status: 'open' });
      const commentLine = comment ? `\n💬 «${escapeHtml(comment)}»` : '';

      const event = await Event.findById(targetId);
      if (!event) return res.status(404).json({ error: 'Сходка не найдена' });
      const autoHidden = openCount >= AUTO_HIDE_AFTER && event.isActive;
      if (autoHidden) await Event.updateOne({ _id: event._id }, { $set: { isActive: false } });
      const isPhoto = reason === 'photo';
      const photoHidden = isPhoto && isNewAccount(await User.findOne({ telegramId: event.creator.telegramId }, { createdAt: 1 }).lean());
      if (photoHidden) await Event.updateOne({ _id: event._id }, { $set: { photosHidden: true } });

      const linked=await contactCase(fromId,'event',targetId,reporter._id);
      if(contactEnabled())return res.json({success:true,...linked});
      const evCity = resolveEventCityFromLatLng(
        event.location?.coordinates?.[1],
        event.location?.coordinates?.[0],
        event.locationName,
        event.cityId,
        event.cityName
      );
      const reportWhere = formatLocationWithCity(event.locationName, evCity.cityName, { eventCityId: evCity.cityId, alwaysShowCity: true });

      notifyAdmins(
        `⚠️ <b>Жалоба на сходку · ${escapeHtml(evCity.cityName)}</b> (${openCount} открыт${openCount === 1 ? 'ая' : 'ых'})\n\n` +
          `📍 <b>${escapeHtml(event.title)}</b>\n🕒 ${formatWhen(event.dateTime)} · ${escapeHtml(reportWhere)}\n` +
          `📝 ${escapeHtml(event.description)}\n👤 Организатор: ${escapeHtml(event.creator.name)} · ID ${event.creator.telegramId}\n\n` +
          `Причина: ${REASONS[reason as ReportReason]}${commentLine}\n${reporterLine}` +
          (autoHidden ? `\n\n🙈 Сходка скрыта автоматически (${AUTO_HIDE_AFTER}+ жалоб) до твоего решения.` : '') +
          (isPhoto
            ? photoHidden
              ? `\n\n🙈 Фото сходки скрыты до твоего решения (организатор — новый аккаунт). Посмотреть: /photos ev:${event._id}`
              : `\n\n👀 Организатор давний — фото пока видны, реши сам. Посмотреть: /photos ev:${event._id}`
            : ''),
        isPhoto
          ? [
              { text: '🗑 Удалить фото', data: `delphe:${event._id}` },
              { text: '🚫 Забанить автора', data: `ban:${event.creator.telegramId}:event:${reason}` },
              { text: '✅ Фото в порядке', data: `okphe:${event._id}` }
            ]
          : [
              { text: '🗑 Скрыть сходку', data: `delev:${event._id}` },
              { text: '🚫 Забанить автора', data: `ban:${event.creator.telegramId}:event:${reason}` },
              { text: '✅ Всё в порядке', data: `okev:${event._id}` }
            ]
      );

      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: 'Не удалось отправить жалобу' });
    }
  });
}
