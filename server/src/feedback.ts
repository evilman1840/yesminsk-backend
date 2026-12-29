import { telegramFetch } from './i18n/telegram';
import { reserveSupportPrompt, supportUrl } from './donationSupport';
import mongoose from 'mongoose';
import { Event, FeedbackOutcome, IEvent, IEventFeedbackEntry, participantPending } from './models/Event';
import { User } from './models/User';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { sendLike } from './social';
import { adminIds, isAdmin } from './news';
import { RECRUIT_TEXTS as RT } from './texts';
import { countFollowersOfHost, isFollowingHost } from './hostFollow';
import { resolveEventCityFromLatLng } from './data/belarusCities';
import { SMART_GATHER_ENABLED } from './smartGather';

/**
 * «Ну как вы там?» - после сходки бот спрашивает участников и организатора, как прошла встреча,
 * предлагает остаться на связи с участниками и добровольно рассказать историю Мише
 * (с отдельным согласием на анонимную публикацию без имён).
 * Через сутки организатор получает сводку.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const MINSK = 3 * HOUR;
const ASK_AFTER = 4 * HOUR;      // спрашиваем не раньше чем через 4 часа после начала
const ASK_UNTIL = 48 * HOUR;     // и не позже чем через двое суток
const SUMMARY_AFTER = 24 * HOUR; // сводка организатору - через сутки после вопроса
const UNCONFIRMED_STORY_AFTER = 30 * MINUTE; // если написали историю, но забыли нажать кнопку согласия - шлём Мише приватно
const STORY_MAX_LEN = 1500;
const COMMENT_MAX_LEN = 300;

const OUTCOMES: Record<FeedbackOutcome, { emoji: string; label: string; summaryLabel: string; score: number }> = {
  bonded: {
    emoji: '❤️',
    label: 'Нашли общий язык, будем общаться',
    summaryLabel: 'Нашли общий язык, будем общаться',
    score: 3
  },
  good_time: {
    emoji: '😊',
    label: 'Хорошо провели время',
    summaryLabel: 'Хорошо провели время',
    score: 3
  },
  not_my_crowd: {
    emoji: '😐',
    label: 'Не мои люди',
    summaryLabel: 'Не мои люди',
    score: 1
  },
  cancelled: {
    emoji: '😔',
    label: 'Встреча не состоялась',
    summaryLabel: 'Встреча не состоялась',
    score: 0
  }
};

// Поддержка кнопок из старых сообщений бота, отправленных до обновления
const LEGACY_OUTCOME_BY_SCORE: Record<string, FeedbackOutcome> = {
  '3': 'bonded',
  '2': 'good_time',
  '1': 'not_my_crowd'
};

function parseOutcome(raw: string): FeedbackOutcome | null {
  if (raw in OUTCOMES) return raw as FeedbackOutcome;
  if (raw in LEGACY_OUTCOME_BY_SCORE) return LEGACY_OUTCOME_BY_SCORE[raw];
  return null;
}

function outcomeOfEntry(entry: Pick<IEventFeedbackEntry, 'outcome' | 'score'>): FeedbackOutcome {
  if (entry.outcome && entry.outcome in OUTCOMES) return entry.outcome;
  if (entry.score === 3) return 'bonded';
  if (entry.score === 2) return 'good_time';
  if (entry.score === 0) return 'cancelled';
  return 'not_my_crowd';
}

type InlineButton =
  | { text: string; callback_data: string }
  | { text: string; web_app: { url: string } }
  | { text: string; url: string };

const outcomeKeyboard = (eventId: unknown): InlineButton[][] => [
  [{ text: `${OUTCOMES.bonded.emoji} ${OUTCOMES.bonded.label}`, callback_data: `fb:${eventId}:bonded` }],
  [{ text: `${OUTCOMES.good_time.emoji} ${OUTCOMES.good_time.label}`, callback_data: `fb:${eventId}:good_time` }],
  [{ text: `${OUTCOMES.not_my_crowd.emoji} ${OUTCOMES.not_my_crowd.label}`, callback_data: `fb:${eventId}:not_my_crowd` }],
  [{ text: `${OUTCOMES.cancelled.emoji} ${OUTCOMES.cancelled.label}`, callback_data: `fb:${eventId}:cancelled` }]
];

const storyConsentKeyboard = (eventId: unknown): InlineButton[][] => [
  [{ text: '✅ Да, можно анонимно (без имён)', callback_data: `fbs:pub:${eventId}` }],
  [{ text: '🤫 Нет, только лично для Миши', callback_data: `fbs:priv:${eventId}` }]
];

// Ждём текст от человека: историю для Миши или пару слов организатору
type PendingMode = 'story' | 'comment';
const pendingInputs = new Map<number, { eventId: string; mode: PendingMode; until: number }>();

async function callBot(method: string, body: any) {
  try {
    const res = await telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return await res.json().catch(() => ({}));
  } catch (err: any) {
    console.warn(`⚠️ Ошибка Telegram (${method} в feedback):`, err?.message || err);
    return {};
  }
}

const say = (chatId: number, html: string, keyboard?: InlineButton[][]) =>
  callBot('sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {})
  });

// Днём по Минску - чтобы не будить людей
const isDaytimeInMinsk = (now = Date.now()) => {
  const hour = new Date(now + MINSK).getUTCHours();
  return hour >= 11 && hour < 21;
};

function eventCityLabel(event: IEvent): string {
  const { cityName } = resolveEventCityFromLatLng(
    event.location?.coordinates?.[1],
    event.location?.coordinates?.[0],
    event.locationName,
    event.cityId,
    event.cityName
  );
  return cityName || 'Беларусь';
}

function formatAuthorMention(telegramId: number, name: string, username?: string): string {
  const safeName = escapeHtml((name || 'Участник').trim() || 'Участник');
  const link = `<a href="tg://user?id=${telegramId}">${safeName}</a>`;
  const cleanHandle = (username || '').replace(/^@/, '').trim();
  return cleanHandle ? `${link} (@${escapeHtml(cleanHandle)})` : link;
}

async function deliverStoryToAdmins(
  event: IEvent,
  entry: IEventFeedbackEntry,
  consentState: 'allow_anon' | 'private_only' | 'unanswered_private' | 'consent_upgraded'
) {
  const recipients = adminIds();
  if (!recipients.length || !entry.story) return;

  const city = escapeHtml(eventCityLabel(event));
  const outcome = OUTCOMES[outcomeOfEntry(entry)];
  const isHost = Number(event.creator?.telegramId) === Number(entry.telegramId);
  const participantDoc = (event.participants || []).find((p) => Number(p.telegramId) === Number(entry.telegramId));
  const userDoc = !participantDoc?.username
    ? await User.findOne({ telegramId: entry.telegramId }, { firstName: 1, username: 1 }).lean().catch(() => null)
    : null;
  const authorHtml = formatAuthorMention(
    entry.telegramId,
    entry.name || participantDoc?.name || userDoc?.firstName || 'Участник',
    participantDoc?.username || userDoc?.username
  );

  const consentLine =
    consentState === 'allow_anon'
      ? '🟢 <b>Можно делиться анонимно (без имён)</b>'
      : consentState === 'consent_upgraded'
        ? '🟢 <b>Обновление: разрешили поделиться анонимно (без имён)!</b>'
        : consentState === 'unanswered_private'
          ? '🔒 <b>Только лично Мише - кнопку согласия не нажали (не публиковать)</b>'
          : '🔒 <b>Только лично Мише - не публиковать</b>';

  const header =
    consentState === 'consent_upgraded'
      ? `💌 <b>Разрешение на публикацию истории</b> · ${city}`
      : `💌 <b>История после сходки</b> · ${city}`;

  const html = [
    header,
    consentLine,
    '',
    `🗓 Сходка: «<b>${escapeHtml(event.title)}</b>»`,
    `💬 Ответ: ${outcome.emoji} ${outcome.label}`,
    `👤 От: ${authorHtml} · ${isHost ? 'организатор' : 'участник'}`,
    '',
    `«${escapeHtml(entry.story)}»`
  ].join('\n');

  for (const adminId of recipients) {
    await sendTelegramMessage(adminId, html);
  }
}

async function askParticipants(event: IEvent) {
  const others = event.participants.filter(
    (p) => p.telegramId !== event.creator.telegramId && !p.noShowAt && !participantPending(event, p)
  );
  for (const p of others) {
    await say(
      p.telegramId,
      `Ну как вы там на «<b>${escapeHtml(event.title)}</b>»? 🥹`,
      outcomeKeyboard(event._id)
    );
    await new Promise((r) => setTimeout(r, 60));
  }
}

// Организатору - тот же вопрос про его сходку (если кто-то подтверждённый, кроме него, записался)
async function askHost(event: IEvent) {
  const hostId = event.creator.telegramId;
  if (!event.participants.some((p) => p.telegramId !== hostId && !participantPending(event, p))) return;
  await say(
    hostId,
    `Ну как вы там на твоей сходке «<b>${escapeHtml(event.title)}</b>»? 🥹`,
    outcomeKeyboard(event._id)
  );
  // Отдельным сообщением, чтобы ответ на оценку не убрал эти кнопки. Кто не пришёл, человеку не сообщаем
  if (event.attendanceAnsweredAt) return;
  const appUrl = (process.env.MINI_APP_URL || '').replace(/\/+$/, '');
  await say(hostId, RT.attendanceAsk(escapeHtml(event.title)), [
    [
      { text: RT.attendanceAll, callback_data: `att:all:${event._id}` },
      ...(appUrl ? [{ text: RT.attendanceMark, web_app: { url: `${appUrl}/?event=${event._id}&attendance=1` } }] : [])
    ]
  ]);
}

// «Да, все» на «Все, кто записался, пришли?»: снимаем отметки «Не пришёл(ла)», если были
const ATTENDANCE_DAYS = 3;
async function handleAttendanceCallback(query: any): Promise<boolean> {
  const [, , eventId] = String(query.data).split(':');
  const fromId: number = query.from?.id;
  const answer = (text = '') => callBot('answerCallbackQuery', { callback_query_id: query.id, text });
  const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
  if (!event || Number(event.creator.telegramId) !== Number(fromId)) return answer(), true;
  if (event.dateTime.getTime() < Date.now() - ATTENDANCE_DAYS * 24 * HOUR) {
    answer(RT.attendanceLate);
    return true;
  }
  const unmark = event.participants.filter((p) => p.noShowAt);
  unmark.forEach((p) => (p.noShowAt = undefined));
  event.attendanceAnswer = 'all';
  event.attendanceAnsweredAt = new Date();
  await event.save();
  for (const p of unmark) await User.updateOne({ telegramId: p.telegramId }, { $inc: { noShowCount: -1 } });
  answer(RT.attendanceThanks);
  callBot('editMessageText', { chat_id: query.message?.chat?.id, message_id: query.message?.message_id, text: RT.attendanceAllDone(event.title) });
  return true;
}

async function sendSummary(event: IEvent) {
  // Сводка - что думают участники; своя оценка организатора в неё не входит
  const feedback = (event.feedback || []).filter((f) => f.telegramId !== event.creator.telegramId);
  const payingHost = event.isPaid && event.payTo==='host';
  const attended = event.attendanceAnsweredAt ? event.participants.filter(p=>p.telegramId!==event.creator.telegramId && !participantPending(event,p) && !p.noShowAt).length : 0;
  if (!feedback.length && !(payingHost && attended)) return;

  const countBy = (key: FeedbackOutcome) => feedback.filter((f) => outcomeOfEntry(f) === key).length;
  const cancelledCount = countBy('cancelled');
  const countLines = [
    `${OUTCOMES.bonded.emoji} ${OUTCOMES.bonded.summaryLabel}: ${countBy('bonded')}`,
    `${OUTCOMES.good_time.emoji} ${OUTCOMES.good_time.summaryLabel}: ${countBy('good_time')}`,
    `${OUTCOMES.not_my_crowd.emoji} ${OUTCOMES.not_my_crowd.summaryLabel}: ${countBy('not_my_crowd')}`,
    ...(cancelledCount > 0 ? [`${OUTCOMES.cancelled.emoji} ${OUTCOMES.cancelled.summaryLabel}: ${cancelledCount}`] : [])
  ];

  const comments = feedback.filter((f) => f.comment).slice(0, 10);
  const wantContact = feedback.filter((f) => f.wantsContact).length;
  const lines = [`📊 <b>Как прошла твоя сходка «${escapeHtml(event.title)}»</b>`, '', ...countLines];
  if (comments.length) lines.push('', '<b>Что пишут:</b>', ...comments.map((f) => `«${escapeHtml(f.comment!)}», ${escapeHtml(f.name || 'участник')}`));
  if (wantContact) lines.push('', `🤝 Хотят общаться дальше: ${wantContact}`);
  if (event.creator?.telegramId > 0) {
    const followers = await countFollowersOfHost(event.creator.telegramId).catch(() => 0);
    if (followers > 0) lines.push(`🔔 Ждут твоих новых встреч: <b>${followers}</b>`);
  }
  if (SMART_GATHER_ENABLED && event.smartGather?.mode === 'smart' && event.smartGather.matchedCount) {
    lines.push(
      `🎯 Умный сбор: подобрано <b>${event.smartGather.matchedCount}</b> · увидели <b>${event.smartGather.deliveredCount || 0}</b>`
    );
  }
  const prompt = await reserveSupportPrompt(event.creator.telegramId);
  if (payingHost && attended && prompt) {
    lines.push('', 'По твоим отметкам пришли: '+attended+' (без гостей и тебя). Если ГУЛЯЙ! помог собрать компанию, поддержи проект небольшой частью взносов. Это по желанию 💛');
  }
  lines.push('', 'Спасибо, что собираешь людей! Соберёшь ещё одну? 🙌');
  await sendTelegramMessage(event.creator.telegramId, lines.join('\n'), 'Создать сходку', '?tab=events',
    prompt ? { text: 'Поддержать ГУЛЯЙ! 🍩', url: supportUrl('host_summary') } : undefined);
}

async function flushUnconfirmedStories(now: number) {
  const cutoff = new Date(now - UNCONFIRMED_STORY_AFTER);
  const eventsWithPendingStories = await Event.find({
    feedback: {
      $elemMatch: {
        story: { $exists: true, $ne: '' },
        storyAt: { $lte: cutoff },
        storySentAt: { $exists: false }
      }
    }
  });

  for (const event of eventsWithPendingStories) {
    for (const entry of event.feedback || []) {
      if (!entry.story || entry.storySentAt || !entry.storyAt || entry.storyAt.getTime() > cutoff.getTime()) {
        continue;
      }
      const claimed = await Event.updateOne(
        {
          _id: event._id,
          feedback: {
            $elemMatch: {
              telegramId: entry.telegramId,
              storySentAt: { $exists: false }
            }
          }
        },
        { $set: { 'feedback.$.storySentAt': new Date() } }
      );
      if (claimed.modifiedCount === 1) {
        await deliverStoryToAdmins(event, entry, 'unanswered_private');
      }
    }
  }
}

async function runFeedback() {
  const now = Date.now();
  if (isDaytimeInMinsk(now)) {
    const toAsk = await Event.find({
      isActive: true,
      dateTime: { $lte: new Date(now - ASK_AFTER), $gte: new Date(now - ASK_UNTIL) },
      feedbackAskedAt: { $exists: false }
    });
    for (const event of toAsk) {
      // Отмечаем сразу - чтобы не спросить дважды, если цикл запустится снова
      await Event.updateOne({ _id: event._id }, { $set: { feedbackAskedAt: new Date() } });
      await askParticipants(event);
    }
    // Организатор - отдельной отметкой: так спросим и по сходкам, где участников уже спросили до этого
    const hostsToAsk = await Event.find({
      isActive: true,
      dateTime: { $lte: new Date(now - ASK_AFTER), $gte: new Date(now - ASK_UNTIL) },
      feedbackHostAskedAt: { $exists: false }
    });
    for (const event of hostsToAsk) {
      await Event.updateOne({ _id: event._id }, { $set: { feedbackHostAskedAt: new Date() } });
      await askHost(event);
      await new Promise((r) => setTimeout(r, 60));
    }
  }

  const toSummarize = await Event.find({
    feedbackAskedAt: { $lte: new Date(now - SUMMARY_AFTER) },
    feedbackSummarySentAt: { $exists: false }
  });
  for (const event of toSummarize) {
    await Event.updateOne({ _id: event._id }, { $set: { feedbackSummarySentAt: new Date() } });
    await sendSummary(event);
  }

  await flushUnconfirmedStories(now);
}

export function startFeedbackLoop() {
  const run = () => runFeedback().catch((err) => console.warn('⚠️ Ошибка «Ну как вы там?»:', err?.message || err));
  setTimeout(run, 90 * 1000);
  setInterval(run, 10 * 60 * 1000);
}

/**
 * Кнопки:
 * - fb:<сходка>:<исход> (оценка встречи)
 * - fbc:<сходка>:yes|no (передать привет участникам)
 * - fbs:ask|pub|priv:<сходка> (рассказать историю Мише и согласие на анонимность)
 * - fbo:ask:<сходка> (написать пару слов организатору)
 */
export async function handleFeedbackCallback(query: any): Promise<boolean> {
  const data: string = query.data || '';
  if (data.startsWith('att:')) return handleAttendanceCallback(query);
  if (!data.startsWith('fb:') && !data.startsWith('fbc:') && !data.startsWith('fbs:') && !data.startsWith('fbo:')) {
    return false;
  }

  const chatId: number = query.message?.chat?.id;
  const fromId: number = query.from?.id;
  const parts = data.split(':');
  const kind = parts[0];
  const answer = (text = '') => callBot('answerCallbackQuery', { callback_query_id: query.id, text });

  const eventId = kind === 'fbs' || kind === 'fbo' ? parts[2] : parts[1];
  const value = kind === 'fbs' || kind === 'fbo' ? parts[1] : parts[2];

  if (!eventId || !mongoose.Types.ObjectId.isValid(eventId)) return answer(), true;
  const event = await Event.findById(eventId);
  const isHost = Boolean(event && Number(event.creator?.telegramId) === Number(fromId));
  const isValidParticipant = Boolean(
    event &&
      event.participants.some((p) => Number(p.telegramId) === Number(fromId) && !p.noShowAt && !participantPending(event, p))
  );
  if (!event || (!isHost && !isValidParticipant)) {
    answer('Сходка не найдена');
    return true;
  }

  if (kind === 'fb') {
    const outcomeKey = parseOutcome(value);
    if (!outcomeKey) return answer(), true;
    const outcome = OUTCOMES[outcomeKey];
    const score = outcome.score;

    const participantName = event.participants.find((p) => Number(p.telegramId) === Number(fromId))?.name;
    const name = participantName || (isHost ? event.creator.name : '') || query.from?.first_name || '';
    const existing = (event.feedback || []).find((f) => Number(f.telegramId) === Number(fromId));
    if (existing) {
      existing.score = score;
      existing.outcome = outcomeKey;
    } else {
      event.feedback = [
        ...(event.feedback || []),
        { telegramId: fromId, name, score, outcome: outcomeKey, createdAt: new Date() }
      ];
    }
    await event.save();

    answer(`${outcome.emoji} Спасибо!`);
    callBot('editMessageText', {
      chat_id: chatId,
      message_id: query.message?.message_id,
      text: `Ну как вы там на «${event.title}»? 🥹\n${outcome.emoji} ${outcome.label}`
    });

    if (outcomeKey === 'cancelled') {
      pendingInputs.delete(chatId);
      await say(
        chatId,
        'Спасибо за отметку! Бывает 🙂 Надеюсь, в следующий раз компания обязательно соберётся.'
      );
      return true;
    }

    if (outcomeKey === 'not_my_crowd') {
      if (!isHost) {
        pendingInputs.set(chatId, { eventId, mode: 'comment', until: Date.now() + 30 * MINUTE });
      } else {
        pendingInputs.delete(chatId);
      }
      await say(
        chatId,
        isHost
          ? 'Спасибо за честный ответ! 🙌 Когда участники отметятся, пришлю тебе сводку.'
          : 'Спасибо за честность! Такое бывает - своих людей иногда находишь не с первой встречи 🙂\n\nЕсли хочешь что-то подсказать организатору, напиши пару слов ответным сообщением.'
      );
      return true;
    }

    // Тёплый исход: «Нашли общий язык, будем общаться» или «Хорошо провели время»
    // Если человек начнёт сразу писать текст без нажатия кнопки - бережно примем его как историю и спросим согласие
    pendingInputs.set(chatId, { eventId, mode: 'story', until: Date.now() + 2 * HOUR });

    const others = event.participants.filter(
      (p) => Number(p.telegramId) !== Number(fromId) && !p.noShowAt && !participantPending(event, p)
    ).length;

    const lines = [
      outcomeKey === 'bonded' ? 'Как же тепло это слышать! 💛' : 'Здорово, что хорошо провели время! 💛'
    ];
    if (others > 0) {
      lines.push(
        '',
        '🤝 Хочешь остаться на связи с участниками? Бот передаст им 👋 от тебя - кто ответит тем же, появится в разделе «На связи».'
      );
    }
    lines.push(
      '',
      '💌 Если на встрече случилась тёплая история или удалось найти своих людей - расскажи об этом Мише (жми кнопку ниже или просто напиши ответным сообщением).'
    );
    if (isHost) {
      lines.push('', '<i>Сводку по ответам участников пришлю тебе через сутки.</i>');
    }

    const rows: InlineButton[][] = [];
    if (others > 0) {
      rows.push([{ text: '👋 Передать привет участникам', callback_data: `fbc:${eventId}:yes` }]);
    }
    rows.push([{ text: '💌 Рассказать историю Мише', callback_data: `fbs:ask:${eventId}` }]);
    if (!isHost) {
      rows.push([{ text: '✍️ Пару слов для организатора', callback_data: `fbo:ask:${eventId}` }]);
    }
    if (!existing && !isHost && score === 3 && (await reserveSupportPrompt(fromId))) {
      rows.push([{ text: 'Поддержать ГУЛЯЙ! 🍩', url: supportUrl('meetup_feedback') }]);
    }
    // Если участнику понравилось - предлагаем подписаться на будущие встречи этого автора
    if (!isHost && score === 3 && event.creator?.telegramId > 0) {
      const alreadyFollowing = await isFollowingHost(fromId, event.creator.telegramId).catch(() => false);
      if (!alreadyFollowing) {
        const hostLabel = (event.creator.name || 'автора').slice(0, 24);
        rows.push([{ text: `🔔 Звать на новые встречи (${hostLabel})`, callback_data: `hfw:on:${event.creator.telegramId}` }]);
      }
    }

    await say(chatId, lines.join('\n'), rows);
    return true;
  }

  if (kind === 'fbo') {
    if (isHost) return answer(), true;
    pendingInputs.set(chatId, { eventId, mode: 'comment', until: Date.now() + 30 * MINUTE });
    answer('✍️ Жду сообщение');
    await say(
      chatId,
      '✍️ Напиши ответным сообщением пару слов о встрече (до 300 знаков) - я передам их организатору в завтрашней сводке.'
    );
    return true;
  }

  if (kind === 'fbs') {
    const entry = (event.feedback || []).find((f) => Number(f.telegramId) === Number(fromId));
    if (!entry) return answer('Сначала отметь, как прошла встреча'), true;

    if (value === 'ask') {
      pendingInputs.set(chatId, { eventId, mode: 'story', until: Date.now() + 2 * HOUR });
      answer('💌 Жду твой рассказ');
      await say(
        chatId,
        '💌 Напиши ответным сообщением в свободной форме, как прошла встреча: с кем удалось разговориться, что запомнилось или порадовало 🙂\n\n<i>Следующим шагом я отдельно спрошу, можно ли поделиться этой историей анонимно без имён.</i>'
      );
      return true;
    }

    if (value === 'pub' || value === 'priv') {
      if (!entry.story) {
        answer('Сначала напиши саму историю 🙂');
        return true;
      }
      const allowAnon = value === 'pub';
      const wasAlreadySent = Boolean(entry.storySentAt);
      const previousAnon = entry.storyShareAnon;

      entry.storyShareAnon = allowAnon;
      entry.storySentAt = new Date();
      await event.save();

      answer(allowAnon ? '✅ Спасибо за разрешение!' : '🤫 Сохранил только для Миши');
      callBot('editMessageText', {
        chat_id: chatId,
        message_id: query.message?.message_id,
        parse_mode: 'HTML',
        text: allowAnon
          ? 'Спасибо огромное! 💛 Передал твою историю Мише с пометкой, что ею можно поделиться строго анонимно (без имён и ссылок).'
          : 'Спасибо огромное! 💛 Передал твою историю только лично Мише - нигде публиковаться она не будет.'
      });

      if (!wasAlreadySent) {
        await deliverStoryToAdmins(event, entry, allowAnon ? 'allow_anon' : 'private_only');
      } else if (allowAnon && previousAnon !== true) {
        await deliverStoryToAdmins(event, entry, 'consent_upgraded');
      }
      return true;
    }

    return answer(), true;
  }

  // fbc - передать привет участникам (не стираем остальные кнопки в сообщении, чтобы осталась кнопка истории)
  const entry = (event.feedback || []).find((f) => Number(f.telegramId) === Number(fromId));
  if (!entry || event.dateTime.getTime() > Date.now()) return answer('Сначала оцени встречу'), true;
  if (value !== 'yes') {
    answer('Хорошо');
    return true;
  }
  const claim = await Event.updateOne(
    { _id: event._id, feedback: { $elemMatch: { telegramId: fromId, wantsContact: { $ne: true } } } },
    { $set: { 'feedback.$.wantsContact': true } }
  );
  if (claim.modifiedCount !== 1) return answer('Приветы уже отправлены 👋'), true;
  const me = await User.findOne({ telegramId: fromId });
  if (!me) return answer(), true;
  const targets = await User.find({
    telegramId: {
      $in: event.participants
        .filter((p) => Number(p.telegramId) !== Number(fromId) && !p.noShowAt && !participantPending(event, p))
        .map((p) => p.telegramId)
    }
  });
  let sent = 0;
  let matches = 0;
  for (const target of targets.slice(0, 10)) {
    const res = await sendLike(me, target, `после сходки «${event.title}»`, { free: true, bulk: true });
    if (res) {
      sent++;
      if (res.isMatch) matches++;
    }
  }
  answer('👋 Готово');
  await sendTelegramMessage(
    chatId,
    sent
      ? `👋 Привет передан участникам: ${sent}.${matches ? ` С ${matches} вы уже на связи, можно писать!` : ''} Кто ответит 👋, тоже окажется «На связи».`
      : 'Не получилось передать привет. Возможно, вы скрыли друг друга.',
    'Открыть «На связи»',
    '?tab=feed'
  );
  return true;
}

/**
 * Текстовый ответ после оценки: история для Миши (с запросом согласия на анонимность) или пара слов организатору
 */
export async function handleFeedbackText(message: any): Promise<boolean> {
  const chatId: number = message.chat.id;
  const fromId: number = message.from?.id;
  const text: string = (message.text || '').trim();
  const pending = pendingInputs.get(chatId);
  if (!pending || !text || text.startsWith('/')) return false;
  pendingInputs.delete(chatId);
  if (pending.until < Date.now()) return false;

  const event = await Event.findById(pending.eventId);
  const entry = event?.feedback?.find((f) => Number(f.telegramId) === Number(fromId));
  if (!event || !entry) return false;

  if (pending.mode === 'story') {
    entry.story = text.slice(0, STORY_MAX_LEN);
    entry.storyAt = new Date();
    entry.storyShareAnon = undefined;
    entry.storySentAt = undefined;
    await event.save();

    await say(
      chatId,
      'Спасибо огромное за тёплую историю! 🥹💛\n\nМожно ли Мише однажды поделиться ею <b>анонимно</b> (без имён и ссылок на анкеты) в новостях ГУЛЯЙ! или в Threads, чтобы вдохновить других людей выбираться из дома?',
      storyConsentKeyboard(event._id)
    );
    return true;
  }

  entry.comment = text.slice(0, COMMENT_MAX_LEN);
  await event.save();
  await say(chatId, '🙌 Спасибо, передам организатору!');
  return true;
}

/**
 * /feedback - автор проверяет сценарий на своей последней прошедшей сходке
 * /stories [страница] - архив собранных историй участников
 */
export async function handleFeedbackCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();

  const storiesMatch = text.match(/^\/stories(?:@\w+)?(?:\s+(\d{1,4}))?$/i);
  if (storiesMatch) {
    if (!isAdmin(message.from?.id)) return false;
    const page = Math.max(1, Number(storiesMatch[1] || 1));
    const pageSize = 5;
    const rows = await Event.aggregate<{
      title: string;
      cityName?: string;
      cityId?: string;
      locationName: string;
      location?: { coordinates?: [number, number] };
      creatorId?: number;
      fb: IEventFeedbackEntry;
    }>([
      { $match: { 'feedback.story': { $exists: true, $ne: '' } } },
      { $unwind: '$feedback' },
      { $match: { 'feedback.story': { $exists: true, $ne: '' } } },
      { $sort: { 'feedback.storyAt': -1, 'feedback.createdAt': -1 } },
      {
        $project: {
          title: 1,
          cityName: 1,
          cityId: 1,
          locationName: 1,
          location: 1,
          creatorId: '$creator.telegramId',
          fb: '$feedback'
        }
      }
    ]);

    if (!rows.length) {
      await say(message.chat.id, '💌 Историй после сходок пока нет. Проверить сценарий на себе можно командой /feedback.');
      return true;
    }

    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const slice = rows.slice((safePage - 1) * pageSize, safePage * pageSize);
    const anonCount = rows.filter((r) => r.fb.storyShareAnon === true).length;

    const blocks = slice.map((r) => {
      const { cityName } = resolveEventCityFromLatLng(
        r.location?.coordinates?.[1],
        r.location?.coordinates?.[0],
        r.locationName,
        r.cityId,
        r.cityName
      );
      const badge = r.fb.storyShareAnon === true ? '🟢 Анонимно можно' : '🔒 Только для Миши';
      const dateStr = r.fb.storyAt
        ? new Date(r.fb.storyAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'Europe/Minsk' })
        : '';
      return [
        `${badge} · <b>${escapeHtml(cityName)}</b>${dateStr ? ` · ${dateStr}` : ''}`,
        `«${escapeHtml(r.title)}» (${escapeHtml(r.fb.name || 'участник')}):`,
        `<i>«${escapeHtml(r.fb.story || '')}»</i>`
      ].join('\n');
    });

    const nextHint = safePage < totalPages ? `\n\nДальше: <code>/stories ${safePage + 1}</code>` : '';
    await say(
      message.chat.id,
      `💌 <b>Истории после сходок</b> · всего: ${rows.length} (анонимно можно: ${anonCount}) · стр. ${safePage}/${totalPages}\n\n` +
        blocks.join('\n\n') +
        nextHint
    );
    return true;
  }

  if (!/^\/feedback\b/i.test(text)) return false;
  if (!isAdmin(message.from?.id)) return false;
  const fromId = Number(message.from.id);
  const event = await Event.findOne({
    $or: [{ 'participants.telegramId': fromId }, { 'creator.telegramId': fromId }],
    dateTime: { $lte: new Date() }
  }).sort({ dateTime: -1 });
  if (!event) {
    await say(message.chat.id, 'Не нашёл прошедших сходок, где ты участвовал.');
    return true;
  }
  await say(
    message.chat.id,
    `<i>Так участники увидят вопрос после сходки:</i>\n\nНу как вы там на «<b>${escapeHtml(event.title)}</b>»? 🥹`,
    outcomeKeyboard(event._id)
  );
  return true;
}
