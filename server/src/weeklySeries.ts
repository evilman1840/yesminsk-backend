import { telegramFetch } from './i18n/telegram';
import mongoose from 'mongoose';
import { Event, IEvent } from './models/Event';
import { User } from './models/User';
import { prepareEventSmartGather, notifySmartGatherAdminRequest } from './smartGather';
import { eventAppPath, eventSummaryHtml } from './eventNotify';
import { resolveEventCityFromLatLng } from './data/belarusCities';
import { escapeHtml, markCannotMessage, sendTelegramMessage } from './utils/telegramNotify';
import { adminIds, isAdmin } from './news';
import { EVENT_MESSAGE_TEXTS } from './texts';

/**
 * Еженедельные регулярные сходки («🔁 Каждую субботу»).
 *
 * Чтобы лента не забивалась мёртвыми карточками-призраками, в ленте висит только ближайшая встреча,
 * а на следующее утро после прошедшей встречи бот предлагает организатору опубликовать следующую неделю в 1 тап.
 */

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MINSK = 3 * HOUR; // UTC+3 круглый год

const OFFER_AFTER_MS = 14 * HOUR; // суббота 18:00 -> воскресенье с утра (в дневное окно)
const OFFER_MAX_AGE_MS = 10 * DAY;

const ACCUSATIVE_DAYS: Record<number, string> = {
  0: 'Каждое воскресенье',
  1: 'Каждый понедельник',
  2: 'Каждый вторник',
  3: 'Каждую среду',
  4: 'Каждый четверг',
  5: 'Каждую пятницу',
  6: 'Каждую субботу'
};

export function weeklyLabelOf(date: Date): string {
  const local = new Date(new Date(date).getTime() + MINSK);
  return ACCUSATIVE_DAYS[local.getUTCDay()] || 'Каждую неделю';
}

export function weeklySchedulePhrase(date: Date): string {
  const local = new Date(new Date(date).getTime() + MINSK);
  const dayLabel = (ACCUSATIVE_DAYS[local.getUTCDay()] || 'Каждую неделю').toLowerCase();
  const hh = String(local.getUTCHours()).padStart(2, '0');
  const mm = String(local.getUTCMinutes()).padStart(2, '0');
  return `${dayLabel} в ${hh}:${mm}`;
}

export function nextWeeklySlot(fromDate: Date, now = Date.now()): Date {
  let ms = new Date(fromDate).getTime();
  if (!Number.isFinite(ms)) return new Date(now + 7 * DAY);
  do {
    ms += 7 * DAY;
  } while (ms <= now + 2 * HOUR);
  return new Date(ms);
}

const formatMinskSlot = (d: Date) =>
  new Date(d).toLocaleString('ru-RU', {
    timeZone: 'Europe/Minsk',
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit'
  });

const isDaytimeMinsk = (now = Date.now()) => {
  const h = new Date(now + MINSK).getUTCHours();
  return h >= 10 && h < 21;
};

const tgCall = async (method: string, body: any): Promise<any> => {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  const res = await telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => null);
  return res ? res.json().catch(() => null) : null;
};

async function offerNextWeeklyEvent(ev: IEvent, now: number) {
  const hostId = Number(ev.creator?.telegramId);
  if (!hostId || hostId <= 0) return;

  const host = await User.findOne(
    { telegramId: hostId, isBanned: { $ne: true }, canMessage: { $ne: false } },
    { telegramId: 1 }
  ).lean();
  if (!host) return;

  const seriesId = ev.weekly?.seriesId || String(ev._id);

  // Если организатор уже сам собрал следующую встречу этой серии (или с таким же названием), связываем и не беспокоим
  const existingUpcoming = await Event.findOne(
    {
      isActive: true,
      'creator.telegramId': hostId,
      dateTime: { $gt: new Date(now) },
      $or: [{ 'weekly.seriesId': seriesId }, { title: ev.title }]
    },
    { _id: 1 }
  ).lean();

  if (existingUpcoming) {
    await Event.updateOne(
      { _id: ev._id },
      { $set: { 'weekly.nextEventId': String(existingUpcoming._id), 'weekly.nextOfferedAt': new Date(now) } }
    );
    return;
  }

  const nextDate = nextWeeklySlot(ev.dateTime, now);
  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
  const botName = (process.env.TELEGRAM_BOT_USERNAME || 'yesminsk_app_bot').replace(/^@/, '');

  const editBtn = appUrl
    ? { web_app: { url: `${appUrl}/?repeat=${ev._id}` } }
    : { url: `https://t.me/${botName}/start?startapp=repeat_${ev._id}` };

  const text =
    `🔁 <b>Продолжаем еженедельную встречу?</b>\n\n` +
    `Твоя регулярная сходка <b>«${escapeHtml(ev.title)}»</b> идёт по расписанию: <b>${escapeHtml(weeklySchedulePhrase(ev.dateTime))}</b>.\n\n` +
    `Открываем запись на ближайшую дату - <b>${escapeHtml(formatMinskSlot(nextDate))}</b>?\n` +
    `<i>Описание, фото, место и условия перенесутся автоматически.</i>`;

  const res = await tgCall('sendMessage', {
    chat_id: hostId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ Да, опубликовать в 1 тап', callback_data: `wk:pub:${ev._id}` }],
        [{ text: '✏️ Изменить время или место', ...editBtn }],
        [
          { text: '⏸ Пропустить неделю', callback_data: `wk:skip:${ev._id}` },
          { text: '⏹ Остановить повтор', callback_data: `wk:stop:${ev._id}` }
        ]
      ]
    }
  });

  if (res?.ok) {
    await Event.updateOne(
      { _id: ev._id },
      {
        $set: { 'weekly.nextOfferedAt': new Date(now) },
        $unset: { 'weekly.skippedUntil': 1 }
      }
    );
  } else if (res && (res.error_code === 403 || /blocked|deactivated|chat not found/i.test(res.description || ''))) {
    await markCannotMessage(hostId);
  }
}

let weeklyBusy = false;

export async function runWeeklySeriesLoop() {
  if (weeklyBusy) return;
  const now = Date.now();
  if (!isDaytimeMinsk(now)) return;
  weeklyBusy = true;
  try {
    const candidates = await Event.find({
      isActive: true,
      'weekly.enabled': true,
      'weekly.nextEventId': { $exists: false },
      'creator.telegramId': { $gt: 0 },
      $or: [
        {
          dateTime: { $lte: new Date(now - OFFER_AFTER_MS), $gte: new Date(now - OFFER_MAX_AGE_MS) },
          'weekly.nextOfferedAt': { $exists: false }
        },
        {
          'weekly.skippedUntil': { $lte: new Date(now), $gte: new Date(now - 7 * DAY) }
        }
      ]
    }).limit(25);

    for (const ev of candidates) {
      await offerNextWeeklyEvent(ev, now);
      await new Promise((r) => setTimeout(r, 65));
    }
  } catch (err: any) {
    console.warn('⚠️ Ошибка цикла еженедельных встреч:', err?.message || err);
  } finally {
    weeklyBusy = false;
  }
}

export function startWeeklySeriesLoop() {
  setTimeout(() => runWeeklySeriesLoop(), 95 * 1000);
  setInterval(() => runWeeklySeriesLoop(), 10 * MIN);
}

export async function handleWeeklySeriesCallback(query: any): Promise<boolean> {
  const data = String(query?.data || '');
  if (!data.startsWith('wk:')) return false;

  const fromId = Number(query.from?.id);
  const chatId = Number(query.message?.chat?.id);
  const messageId = query.message?.message_id;
  const [, action, eventId] = data.split(':');

  const answer = (text = '', showAlert = false) =>
    tgCall('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text, show_alert: showAlert } : {}) });

  if (!mongoose.Types.ObjectId.isValid(eventId)) {
    await answer('Встреча не найдена');
    return true;
  }

  const ev = await Event.findById(eventId);
  if (!ev || Number(ev.creator?.telegramId) !== fromId) {
    await answer('Управлять встречей может только её автор', true);
    return true;
  }

  if (action === 'stop') {
    ev.weekly = { ...(ev.weekly || { enabled: false }), enabled: false, skippedUntil: undefined };
    await ev.save();
    await answer('Еженедельный повтор отключён');
    if (messageId) await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    sendTelegramMessage(chatId, `⏹ Остановили еженедельный повтор для «${escapeHtml(ev.title)}». Захочешь снова - включи галочку при создании встречи.`);
    return true;
  }

  if (action === 'skip') {
    const skippedSlot = nextWeeklySlot(ev.dateTime);
    // Предложим следующую дату на утро после пропущенного слота
    const askAgainAt = new Date(skippedSlot.getTime() + OFFER_AFTER_MS);
    ev.weekly = {
      enabled: true,
      seriesId: ev.weekly?.seriesId || String(ev._id),
      nextOfferedAt: new Date(),
      skippedUntil: askAgainAt
    };
    await ev.save();
    await answer('Пропускаем эту неделю 👌');
    if (messageId) await tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    sendTelegramMessage(
      chatId,
      `⏸ Хорошо, пропускаем ближайшую дату (${escapeHtml(formatMinskSlot(skippedSlot))}). Через неделю снова спрошу про следующую встречу!`
    );
    return true;
  }

  if (action === 'pub') {
    if (ev.weekly?.nextEventId) {
      await answer('Следующая встреча уже опубликована 👌');
      return true;
    }

    const hostUser = await User.findOne({ telegramId: fromId });
    if (!hostUser || hostUser.isBanned) {
      await answer('Не удалось опубликовать встречу', true);
      return true;
    }

    const nextDate = nextWeeklySlot(ev.dateTime);
    const seriesId = ev.weekly?.seriesId || String(ev._id);
    const isCommercialHostFixed = Boolean(ev.isPaid && ev.payTo === 'host' && !ev.donation);
    const smartPrep = await prepareEventSmartGather(
      {
        smartGatherMode: ev.smartGather?.mode === 'smart' ? 'smart' : 'basic',
        smartGatherScope: ev.smartGather?.scope || 'city'
      },
      fromId,
      isCommercialHostFixed,
      { fromWeeklyClone: true }
    );

    const newId = new mongoose.Types.ObjectId();
    const created = await Event.create({
      _id: newId,
      title: ev.title,
      description: ev.description,
      category: ev.category,
      customCategory: ev.customCategory,
      tags: ev.tags || [],
      placeId: ev.placeId,
      templateId: ev.templateId,
      durationMinutes: ev.durationMinutes || 0,
      extras: ev.extras,
      badges: ev.badges || [],
      photos: ev.photos || [],
      isPaid: ev.isPaid,
      price: ev.price,
      payTo: ev.payTo,
      donation: ev.donation,
      payFor: ev.payFor,
      byRequest: Boolean(ev.byRequest),
      welcome: ev.welcome,
      welcomesSolo: Boolean(ev.welcomesSolo),
      ...(smartPrep.smartGather ? { smartGather: smartPrep.smartGather } : {}),
      ...(smartPrep.suppressNearby ? { nearbyInvitedAt: new Date() } : {}),
      weekly: {
        enabled: true,
        seriesId
      },
      locationName: ev.locationName,
      cityId: ev.cityId,
      cityName: ev.cityName,
      location: ev.location,
      dateTime: nextDate,
      creator: {
        telegramId: fromId,
        name: hostUser.firstName || ev.creator.name,
        username: hostUser.username || ev.creator.username,
        avatarUrl: hostUser.avatarUrl || ev.creator.avatarUrl || ''
      },
      participants: [
        {
          telegramId: fromId,
          name: hostUser.firstName || ev.creator.name,
          username: hostUser.username || ev.creator.username,
          avatarUrl: hostUser.avatarUrl || ev.creator.avatarUrl || '',
          joinedAt: new Date(),
          approvedAt: new Date()
        }
      ],
      maxParticipants: ev.maxParticipants || 0,
      audienceGender: ev.audienceGender || 'all',
      ageMin: ev.ageMin ?? null,
      ageMax: ev.ageMax ?? null,
      isActive: true
    });

    ev.weekly = {
      enabled: true,
      seriesId,
      nextOfferedAt: ev.weekly?.nextOfferedAt || new Date(),
      nextEventId: String(created._id)
    };
    await ev.save();

    await answer('Опубликовано! 🎉');

    const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
    const botName = (process.env.TELEGRAM_BOT_USERNAME || 'yesminsk_app_bot').replace(/^@/, '');
    const openNewBtn = appUrl
      ? { web_app: { url: `${appUrl}/${eventAppPath(created)}` } }
      : { url: `https://t.me/${botName}/start?startapp=event_${created._id}` };

    if (messageId) {
      await tgCall('editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: {
          inline_keyboard: [[{ text: '👀 Открыть новую встречу', ...openNewBtn }]]
        }
      });
    }

    sendTelegramMessage(
      chatId,
      `✅ <b>Готово! Встреча открыта на ${escapeHtml(formatMinskSlot(nextDate))}</b>\n\n` +
        `${eventSummaryHtml(created)}\n\n` +
        `<i>Твоим подписчикам 🔔 придёт уведомление автоматически.</i>`,
      'Открыть сходку',
      eventAppPath(created)
    );

    if (smartPrep.notifyAdminRequest) {
      notifySmartGatherAdminRequest(created, fromId).catch(() => {});
    }

    const author = `${escapeHtml(created.creator.name || 'Без имени')}${created.creator.username ? ` (@${escapeHtml(created.creator.username)})` : ''}`;
    const evCity = resolveEventCityFromLatLng(
      created.location?.coordinates?.[1],
      created.location?.coordinates?.[0],
      created.locationName,
      created.cityId,
      created.cityName
    );
    for (const id of adminIds()) {
      if (id !== fromId && !isAdmin(fromId)) {
        sendTelegramMessage(id, EVENT_MESSAGE_TEXTS.adminNew(eventSummaryHtml(created), author, '🔁 Еженедельный повтор в 1 тап', escapeHtml(evCity.cityName)), 'Открыть сходку', eventAppPath(created));
      }
    }
    return true;
  }

  return false;
}
