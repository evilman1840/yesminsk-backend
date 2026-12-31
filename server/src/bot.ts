import { acceptsNy, nyReport } from './newYearStats';
import { sendWithButtons } from './wishes';
import { sender } from './i18n/telegram';
import { captureAnalytics } from './analytics';
import { handleSupportCallback, handleSupportMessage } from './donationSupport';
import crypto from 'crypto';
import { handleGameCallback } from './games';
import { handleTemplatesCommand, handleTemplatesCallback } from './eventTemplates';
import { handleWishCallback, handleWishStart } from './wishes';
import { handleBuddyCallback } from './buddyInvites';
import { handleRecruitCallback } from './recruitHelp';
import { handleNudgeCallback, handleNudgeCommand } from './nudges';
import { handleProposalCallback, handleWishesCommand, handleGroupPlaceReply, handleOwnTimeReply } from './proposals';
import { handleSuggestionCallback, handleSuggestionEditMessage } from './placeSuggestions';
import { Express, Request, Response } from 'express';
import mongoose from 'mongoose';
import { sendTelegramMessage, escapeHtml } from './utils/telegramNotify';
import { Event } from './models/Event';
import { Donation } from './models/Donation';
import { User } from './models/User';
import { handleNewsMessage } from './news';
import { handleModerationCallback, handleModerationCommand, handleEventLookupCommand, banUser } from './moderation';
import { handlePhotoModerationCallback, handlePhotosCommand } from './photoModeration';
import { handleStatsCommand, handleCitiesCommand } from './stats';
import { handleFundCommand } from './fund';
import { handlePechkaCommand, handleBuddyCommand, handleSyabryCommand } from './hostStats';
import { handlePollCommand } from './polls';
import { handleMeetupSurveyCommand } from './meetupSurvey';
import { handleReturnTest } from './returnTest';
import { handleCoffeeCommand } from './coffee';
import { handleIdeasCommand } from './ideas';
import { handleDigestCommand } from './digest';
import { handleAfishaCommand, handleAfishaCallback, handleAfishaEditMessage, isAfishaEnabled } from './afisha';
import { handleThreadsCommand, handleThreadsCallback, handleThreadsEditMessage, handleThreadsLinkMessage } from './threadsCurator';
import { handleHostFollowCallback } from './hostFollow';
import { handleSmartGatherCallback, handleSmartGatherCommand, handleSmartGatherHostReply } from './smartGather';
import { handleWeeklySeriesCallback } from './weeklySeries';
import { handleAnyaPlanCallback, handleAnyaPlanCommand } from './anyaWeeklyPlan';
import { handleInviteStart } from './invites';
import { markCanMessage } from './utils/telegramNotify';
import { handlePlaceMessage, handlePlaceCallback } from './places';
import { handleCsvMessage, handleCsvCallback } from './csvImport';
import { handleHiddenCallback } from './quietSort';
import { handleFeedbackCallback, handleFeedbackText, handleFeedbackCommand } from './feedback';
import { eventSummaryHtml, eventAppPath } from './eventNotify';

/**
 * Telegram-бот: отвечает на /start приветствием и кнопкой «Открыть «ГУЛЯЙ!»».
 * Работает через вебхук: Telegram сам присылает сообщения боту на наш сервер.
 * На Render адрес сервера берётся из RENDER_EXTERNAL_URL (Render задаёт его автоматически)
 * или из PUBLIC_URL. Локально вебхук не включается.
 */

const WEBHOOK_PATH = '/api/telegram/webhook';

// Секрет, по которому проверяем, что запрос пришёл именно от Telegram (выводится из токена бота)
const getWebhookSecret = (botToken: string) =>
  crypto.createHash('sha256').update(`yesminsk-webhook:${botToken}`).digest('hex').slice(0, 64);

const GREETING = (firstName?: string) =>
  `👋 Привет${firstName ? `, ${escapeHtml(firstName)}` : ''}! Это <b>ГУЛЯЙ!</b> 🙂 Здесь легко найти, куда и с кем выйти погулять в Минске и любом городе или селе Беларуси.\n\n` +
  `📍 Места по настроению: куда сходить соло, компанией или с детьми\n` +
  `🗓 Сходки: присоединяйся к прогулкам, кофе и настолкам или собери свою\n` +
  `👋 Люди рядом: без флирта, только дружба\n\n` +
  `Жми кнопку ниже, чтобы открыть приложение 👇`;

const HINT = `Я пока не умею отвечать на сообщения 🙂\nВсё есть в приложении «ГУЛЯЙ!». Жми кнопку ниже 👇`;

export function setupTelegramBot(app: Express) {
  app.post(WEBHOOK_PATH, (req: Request, res: Response) => {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken || req.header('X-Telegram-Bot-Api-Secret-Token') !== getWebhookSecret(botToken)) {
      return res.sendStatus(401);
    }

    // Сразу отвечаем Telegram «ок», а сообщение обрабатываем следом
    res.sendStatus(200);

    // Нажатие кнопки под жалобой (бан / всё в порядке)
    if (req.body?.callback_query) {
      const q = req.body.callback_query;
      if (q.from?.is_bot === true) return;
      sender.run(q.from, async () => (await handleSupportCallback(q)) || (await handleAnyaPlanCallback(q)) || (await handleBuddyCallback(q)) || (await handleRecruitCallback(q)) || (await handleHostFollowCallback(q)) || (await handleSmartGatherCallback(q)) || (await handleWeeklySeriesCallback(q)) || (await handleFeedbackCallback(q)) || (await handleCsvCallback(q)) || (await handleTemplatesCallback(q)) || (await handleWishCallback(q)) || (await handleNudgeCallback(q)) || (await handleProposalCallback(q)) || (await handleSuggestionCallback(q)) || (await handleThreadsCallback(q)) || (await handleAfishaCallback(q)) || (await handlePhotoModerationCallback(q, banUser)) || (await handlePlaceCallback(q)) || (await handleHiddenCallback(q)) || (await handleModerationCallback(q)) || (await handleGameCallback(q))).catch((err) =>
        console.warn('⚠️ Ошибка обработки кнопки:', err?.message || err)
      );
      return;
    }

    // Донат звёздами: Telegram спрашивает «можно принять оплату?» — отвечаем «да» (в течение 10 секунд)
    const preCheckout = req.body?.pre_checkout_query;
    if (preCheckout) {
      answerPreCheckout(preCheckout.id);
      return;
    }

    // Оплата прошла — сохраняем и благодарим
    const payment = req.body?.message?.successful_payment;
    if (payment) {
      handleDonation(req.body.message.chat.id, req.body.message.from?.id, payment);
      return;
    }

    const message = req.body?.message;
    const chatId = message?.chat?.id;
    // Отвечаем только в личной переписке с ботом
    if (!chatId || message.chat.type !== 'private' || message.from?.is_bot === true) return;

    sender.run(message.from, () => handleMessage(message, chatId)).catch((err) => console.warn('⚠️ Ошибка обработки сообщения боту:', err?.message || err));
  });
}

async function handleMessage(message: any, chatId: number) {
  // Человек написал боту (в том числе «Старт») — теперь бот может ему писать
  markCanMessage(chatId);
  if (acceptsNy(message)) {
    await sendWithButtons(chatId, await nyReport(mongoose.connection.db!), []);
    return;
  }
  if (await handleSupportMessage(message)) return;
  // Ответ на «Предложить своё время» — раньше остальных текстов: человек только что нажал кнопку
  if (await handleOwnTimeReply(message)) return;
  // Пара слов организатору после «Как прошло?»
  if (await handleFeedbackText(message)) return;
  // Ответ организатора на кнопку «Написать Мише впечатление»
  if (await handleSmartGatherHostReply(message)) return;
  // Таблицы (CSV-файл) и шаблоны (/template) — раньше мест, чтобы файл не попал в черновик места
  if (await handleCsvMessage(message)) return;
  // Добавление мест (/place …) — раньше новостей, чтобы фото места не попали в новости
  if (await handleSuggestionEditMessage(message)) return;
  if (await handleThreadsEditMessage(message)) return;
  if (await handleAfishaEditMessage(message)) return;
  if (await handlePlaceMessage(message)) return;
  // Новости проекта (/news, /delnews, /tip, /deltip, /myid) — в том числе фото и альбомы
  if (await handleNewsMessage(message)) return;
  if (await handleModerationCommand(message)) return;
  if (await handleEventLookupCommand(message)) return;
  if (await handlePhotosCommand(message)) return;
  if (await handleStatsCommand(message)) return;
  if (await handleCitiesCommand(message)) return;
  if (await handleFundCommand(message)) return;
  if (await handlePechkaCommand(message)) return;
  if (await handleBuddyCommand(message)) return;
  if (await handleSyabryCommand(message)) return;
  if (await handleReturnTest(message)) return;
  if (await handlePollCommand(message)) return;
  if (await handleMeetupSurveyCommand(message)) return;
  if (await handleCoffeeCommand(message)) return;
  if (await handleIdeasCommand(message)) return;
  if (await handleDigestCommand(message)) return;
  if (await handleThreadsCommand(message)) return;
  if (await handleSmartGatherCommand(message)) return;
  if (await handleAnyaPlanCommand(message)) return;
  if (await handleAfishaCommand(message)) return;
  if (await handleFeedbackCommand(message)) return;
  if (await handleTemplatesCommand(message)) return;
  if (await handleNudgeCommand(message)) return;
  if (await handleWishesCommand(message)) return;
  // Ссылка на место от участника группы «Хочу сходить», которую бот спросил про место
  if (await handleGroupPlaceReply(message)) return;
  // Ссылки из Threads от администратора — разбор через Claude Haiku в карточку сходки
  if (await handleThreadsLinkMessage(message)) return;

  if (typeof message.text !== 'string') return;
  const text = message.text.trim();

  // Приглашение в приложение от друга: t.me/<бот>?start=invite_<id>
  const inviteMatch = text.match(/^\/start\s+invite_(\d+)$/i);
  if (inviteMatch) {
    await handleInviteStart(chatId, message.from?.id, Number(inviteMatch[1]), message.from?.first_name);
    return;
  }

  // «Хочу сходить» из поста: t.me/<бот>?start=wish_cinema_weekend
  const wishMatch = text.match(/^\/start\s+wish_([a-z0-9_]{3,60})$/i);
  if (wishMatch) {
    handleWishStart(chatId, wishMatch[1].toLowerCase());
    return;
  }

  // Ссылка-приглашение на сходку: t.me/<бот>?start=event_<id>
  const eventMatch = text.match(/^\/start\s+event_([a-f0-9]{24})$/i);
  if (eventMatch) {
    sendEventInvite(chatId, eventMatch[1], message.from?.first_name);
    return;
  }

  if (text.startsWith('/start') || text.startsWith('/help')) {
    sendTelegramMessage(chatId, GREETING(message.from?.first_name), 'Открыть «ГУЛЯЙ!»');
  } else {
    sendTelegramMessage(chatId, HINT, 'Открыть «ГУЛЯЙ!»');
  }
}

async function answerPreCheckout(queryId: string) {
  try {
    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/answerPreCheckoutQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pre_checkout_query_id: queryId, ok: true })
    });
  } catch (err: any) {
    console.warn('⚠️ Ошибка подтверждения оплаты:', err?.message || err);
  }
}

async function handleDonation(chatId: number, telegramId: number, payment: any) {
  try {
    const paymentRecord = await Donation.updateOne(
      { chargeId: payment.telegram_payment_charge_id },
      { $setOnInsert: { telegramId, stars: payment.total_amount, chargeId: payment.telegram_payment_charge_id } },
      { upsert: true }
    );
    console.log(`💛 Получена поддержка звёздами`);
    if (paymentRecord.upsertedCount && telegramId) captureAnalytics(telegramId, 'gulyai_donation_stars_paid', { donation_method: 'stars' });
    // Факт поддержки сохраняем отдельно от добровольного значка.
    if (telegramId) await User.updateOne({ telegramId }, { $set: { supportOptedOut: true } });
  } catch (err: any) {
    console.warn('⚠️ Не удалось сохранить донат:', err?.message || err);
  }
  sendTelegramMessage(chatId, `💛 <b>Спасибо за поддержку!</b>\n\nТвои ${payment.total_amount} ⭐ помогают «ГУЛЯЙ!» развивать дружбу, знакомства и сходки.`, 'Забрать пончик 🍩', '?support=bot_menu_already');
}

// Ответ на ссылку-приглашение: карточка сходки и кнопка, открывающая её в приложении
async function sendEventInvite(chatId: number, eventId: string, firstName?: string) {
  try {
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive || event.dateTime.getTime() < Date.now() - 2 * 60 * 60 * 1000) {
      sendTelegramMessage(chatId, `Эта сходка уже прошла или отменена 😔\nНо в приложении есть другие встречи, загляни!`, 'Открыть «ГУЛЯЙ!»', '?tab=events');
      return;
    }
    sendTelegramMessage(
      chatId,
      `👋 Привет${firstName ? `, ${escapeHtml(firstName)}` : ''}! Тебя зовут на сходку:\n\n${eventSummaryHtml(event)}\n\nОткрой, чтобы посмотреть подробности и присоединиться 👇`,
      'Открыть сходку',
      eventAppPath(event)
    );
  } catch (err: any) {
    console.warn('⚠️ Ошибка приглашения на сходку:', err?.message || err);
  }
}

// Меню команд (кнопка «/» в чате): всем — только /start, администраторам — свои команды
async function registerBotCommands(botToken: string) {
  const call = (body: any) =>
    fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => {});

  await call({ commands: [{ command: 'start', description: 'Открыть «ГУЛЯЙ!»' }, { command: 'support', description: 'Поддержать ГУЛЯЙ! 🍩' }] });

  const adminCommands = [
    { command: 'stats', description: 'Статистика приложения' },
    { command: 'ny', description: 'Новогодние письма и переходы в Threads' },
    { command: 'threads', description: 'Находки и авторы из Threads' },
    ...(isAfishaEnabled() ? [{ command: 'afisha', description: 'Афиша из Telegram-каналов' }] : []),
    { command: 'ideas', description: 'Что вписывают в «Своя идея»' },
    { command: 'digest', description: 'Моя подборка сейчас: /digest daily|weekend|weekly' },
    { command: 'feedback', description: 'Проверить «Ну как вы там?» на своей сходке' },
    { command: 'stories', description: 'Истории участников после сходок' },
    { command: 'template', description: 'Шаблоны таблиц (места, отзывы)' },
    { command: 'place', description: 'Добавить место' },
    { command: 'places', description: 'Список мест' },
    { command: 'delplace', description: 'Удалить место: /delplace номер' },
    { command: 'placecat', description: 'Тип места: /placecat номер' },
    { command: 'placephoto', description: 'Фото к месту: /placephoto номер' },
    { command: 'delphotos', description: 'Убрать фото места: /delphotos номер' },
    { command: 'placelink', description: 'Ссылка на Яндекс Карты: /placelink номер ссылка' },
    { command: 'cancel', description: 'Отменить добавление места' },
    { command: 'news', description: 'Опубликовать новость: /news текст' },
    { command: 'supportreport', description: 'Обновить текст второго письма о поддержке' },
    { command: 'fund', description: 'Донаты: /fund всего котёл люди' },
    { command: 'goal', description: 'Цель месяца: /goal 500' },
    { command: 'pechka', description: 'Отметка 🍩 вручную: /pechka @ник' },
    { command: 'buddy', description: 'Значок 🌟 Бадди-помощника: /buddy @ник' },
    { command: 'syabry', description: 'Список актива (3+ сходок/друзей) для чата Сябры' },
    { command: 'thanks', description: 'Кому сказать спасибо по имени' },
    { command: 'sent', description: 'Перевод приюту: /sent 15 Приют «Хвостики»' },
    { command: 'delsent', description: 'Удалить последний перевод приюту' },
    { command: 'poll', description: 'Опрос в шапке карты: /poll вопрос | вариант | вариант' },
    { command: 'pollend', description: 'Закрыть опрос и прислать итоги' },
    { command: 'pollcsv', description: 'Таблица голосов и идей' },
    { command: 'coffee', description: 'Розыгрыш кофе организаторам прошлой недели' },
    { command: 'placeedit', description: 'Поправить место: /placeedit номер' },
    { command: 'delnews', description: 'Удалить последнюю новость' },
    { command: 'tip', description: 'Запись в подсказках, в конце: /tip текст (до 80 символов)' },
    { command: 'tiptop', description: 'Запись в подсказках, первой: /tiptop текст' },
    { command: 'deltip', description: 'Убрать запись из строки подсказок' },
    { command: 'unban', description: 'Разбанить: /unban ID' },
    { command: 'myid', description: 'Мой Telegram ID' },
    { command: 'start', description: 'Открыть «ГУЛЯЙ!»' }
  ];
  for (const id of (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map((x) => Number(x.trim())).filter(Boolean)) {
    await call({ commands: adminCommands, scope: { type: 'chat', chat_id: id } });
  }
}

// Регистрирует вебхук в Telegram при запуске сервера
export async function registerTelegramWebhook() {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const publicUrl = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (!botToken || !publicUrl) {
    console.log('ℹ️ Вебхук бота не настроен (нет TELEGRAM_BOT_TOKEN или публичного адреса сервера)');
    return;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `${publicUrl}${WEBHOOK_PATH}`,
        secret_token: getWebhookSecret(botToken),
        allowed_updates: ['message', 'pre_checkout_query', 'callback_query'],
        drop_pending_updates: true
      })
    });
    const data: any = await res.json();
    if (data.ok) {
      console.log(`🤖 Вебхук бота подключён: ${publicUrl}${WEBHOOK_PATH}`);
      registerBotCommands(botToken);
    } else {
      console.warn('⚠️ Не удалось подключить вебхук бота:', data.description);
    }
  } catch (err: any) {
    console.warn('⚠️ Ошибка подключения вебхука бота:', err?.message || err);
  }
}
