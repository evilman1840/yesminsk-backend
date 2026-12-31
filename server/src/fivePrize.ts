import { Types } from 'mongoose';
import { DirectMessage } from './models/DirectMessage';
import { DirectChatNote } from './models/DirectChatNote';
import { Reaction } from './models/Reaction';
import { IUser } from './models/User';
import { DIRECT_CHAT_TTL_DAYS, directPairKey } from './directChat';
import { avatarFor } from './avatars';
import { checkProfanity, checkStopWords, StopHit } from './stopWords';
import { isWavePausedByReports } from './moderation';
import { tossCoin } from './hello';
import { captureAnalytics } from './analytics';
import { recordFirstMatch } from './analytics/dialog';

export type PrizeTopic = 'casual' | 'personal' | 'spicy' | 'custom';

export interface PrizeQuestionItem {
  id: string;
  topic: 'casual' | 'personal' | 'spicy';
  text: string;
  romantic?: boolean;
}

/**
 * Колода победных вопросов для «Крестиков-Ноликов».
 * На «ты», нейтрально по роду, без длинных тире.
 */
export const PRIZE_QUESTIONS: PrizeQuestionItem[] = [
  // ☕ Обычное
  { id: 'c1', topic: 'casual', text: 'Какое место в твоём городе для тебя как перезагрузка, куда хочется возвращаться?' },
  { id: 'c2', topic: 'casual', text: 'Идеальный выходной: тюленить дома с едой и сериалом или сорваться куда глаза глядят?' },
  { id: 'c3', topic: 'casual', text: 'Какую простую мелочь за последнюю неделю вспоминаешь с улыбкой?' },
  { id: 'c4', topic: 'casual', text: 'Если бы прямо сейчас в городе появились три свободных часа без дел, на что их потратишь?' },
  { id: 'c5', topic: 'casual', text: 'Какой фильм, сериал или книга недавно затянули так, что не оторваться?' },
  { id: 'c6', topic: 'casual', text: 'Утренний кофе в тишине или долгие ночные разговоры на кухне?' },
  { id: 'c7', topic: 'casual', text: 'Какое блюдо или напиток будешь защищать как самое вкусное на свете?' },
  { id: 'c8', topic: 'casual', text: 'Какая песня сейчас чаще всего играет у тебя в наушниках?' },
  { id: 'c9', topic: 'casual', text: 'Спонтанно сорваться на прогулку за полчаса или планировать встречу за неделю?' },
  { id: 'c10', topic: 'casual', text: 'Какое хобби или занятие давно хочется попробовать, но всё руки не доходят?' },

  // 💭 Личное
  { id: 'p1', topic: 'personal', text: 'Какой поступок другого человека сразу вызывает у тебя тёплое доверие?' },
  { id: 'p2', topic: 'personal', text: 'О чём ты сейчас больше всего мечтаешь, если убрать слово «надо»?' },
  { id: 'p3', topic: 'personal', text: 'Какая черта твоего характера тебе больше всего по душе?' },
  { id: 'p4', topic: 'personal', text: 'Что лучше всего вытаскивает тебя из хандры, когда день совсем не задался?' },
  { id: 'p5', topic: 'personal', text: 'Какой один совет хочется передать себе на три года назад?' },
  { id: 'p6', topic: 'personal', text: 'Рядом с какими людьми чувствуешь, что можно просто быть собой и не играть роль?' },
  { id: 'p7', topic: 'personal', text: 'За какое своё решение за последний год у тебя больше всего гордости?' },
  { id: 'p8', topic: 'personal', text: 'Какой разговор в жизни запомнился тебе надолго и почему?' },
  { id: 'p9', topic: 'personal', text: 'Чего тебе сейчас больше всего не хватает для полного ощущения спокойствия?' },
  { id: 'p10', topic: 'personal', text: 'Если бы можно было прожить один день из прошлого заново, какой это день?' },

  // 🌶 Острое (смелое жизненное, без нарушения дружеских границ)
  { id: 's1', topic: 'spicy', text: 'За какой свой поступок до сих пор чуточку неловко, но ужасно смешно вспоминать?' },
  { id: 's2', topic: 'spicy', text: 'Какая самая безумная или спонтанная выходка была в твоей жизни?' },
  { id: 's3', topic: 'spicy', text: 'Какое непопулярное мнение будешь отстаивать до последнего?' },
  { id: 's4', topic: 'spicy', text: 'В чём притворяешься серьёзным взрослым человеком, хотя внутри вообще нет?' },
  { id: 's5', topic: 'spicy', text: 'Какой тревожный звоночек в людях считываешь буквально за первые пять минут?' },
  { id: 's6', topic: 'spicy', text: 'Какую самую смешную отмазку приходилось придумывать, чтобы никуда не идти?' },
  { id: 's7', topic: 'spicy', text: 'Какая твоя странная привычка точно удивила бы нового знакомого?' },
  { id: 's8', topic: 'spicy', text: 'На что можешь спустить деньги вообще без капли сожаления?' },
  { id: 's9', topic: 'spicy', text: 'Какое первое впечатление о тебе у людей чаще всего оказывается полной ошибкой?' },
  { id: 's10', topic: 'spicy', text: 'Что способно вывести тебя из себя за три секунды, хотя со стороны кажется мелочью?' },

  // 🌶 Острое с лёгким флиртом (только при взаимном ❤️ или 🔥 у обоих и без инкогнито)
  { id: 'r1', topic: 'spicy', romantic: true, text: 'Что в человеке цепляет тебя с первой минуты живой встречи?' },
  { id: 'r2', topic: 'spicy', romantic: true, text: 'Идеальное свидание для тебя: уютный тихий вечер вдвоём или спонтанная авантюра?' },
  { id: 'r3', topic: 'spicy', romantic: true, text: 'Какой комплимент попадает тебе прямо в сердечко, а какой звучит банально?' },
  { id: 'r4', topic: 'spicy', romantic: true, text: 'Как быстро понимаешь, что между вами с человеком пробежала искра?' },
  { id: 'r5', topic: 'spicy', romantic: true, text: 'Что во флирте притягивает тебя сильнее всего, а что сразу выключает интерес?' },
  { id: 'r6', topic: 'spicy', romantic: true, text: 'Кто должен делать первый шаг, когда обоим явно интересно, или правила тут лишние?' }
];

const QUESTION_BY_ID = new Map(PRIZE_QUESTIONS.map((q) => [q.id, q]));

export const PRIZE_QUESTION_MAX = 140;
export const PRIZE_ANSWER_MAX = 400;

export function findPrizeQuestion(id: string): PrizeQuestionItem | undefined {
  return QUESTION_BY_ID.get(id);
}

export function sanitizePrizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const CONTACT_OR_LINK_RE = /(?:https?:\/\/|t\.me\/|telegram\.me\/|@[a-zA-Z0-9_]{4,}|(?:\+?375|80)\s*\(?\d{2}\)?[\s\-]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2})/i;

export function hasPrematureContact(text: string): boolean {
  return CONTACT_OR_LINK_RE.test(text);
}

export function checkPrizeSafety(text: string): { stop?: StopHit; profanity?: boolean } {
  const stop = checkStopWords(text);
  if (stop?.level === 'ban') return { stop };
  const prof = checkProfanity(text);
  return { ...(stop ? { stop } : {}), ...(prof?.length ? { profanity: true } : {}) };
}

export function hasMutualRomantic(players: any[]): boolean {
  if (!Array.isArray(players) || players.length !== 2) return false;
  if (players.some((p) => p?.incognito)) return false;
  const [a, b] = players;
  const oppositeGenders =
    (a?.gender === 'male' && b?.gender === 'female') ||
    (a?.gender === 'female' && b?.gender === 'male');
  if (!oppositeGenders) return false;
  if (a?.goesWith === 'couple' || b?.goesWith === 'couple') return false;
  return Boolean((a?.openToSerious && b?.openToSerious) || (a?.openToCasual && b?.openToCasual));
}

export function formatPrizeView(m: any, meIdx: number) {
  if (m.status !== 'finished' || m.reason !== 'win' || m.players?.length !== 2 || meIdx < 0) return undefined;
  const p = m.prize || {};
  const opp = m.players[1 - meIdx];
  const myId = m.players[meIdx]?.telegramId;
  const oppId = opp?.telegramId;
  const hasIncognito = m.players.some((pl: any) => pl?.incognito);
  const mutualRomantic = hasMutualRomantic(m.players);
  const connectIds: number[] = Array.isArray(p.connect) ? p.connect : [];
  const chatReady = Boolean(p.chatReady);

  return {
    eligible: true,
    mutualRomantic,
    allowCustom: !hasIncognito,
    hasIncognito,
    topic: p.topic || undefined,
    questionId: p.questionId || undefined,
    question: p.question || undefined,
    askedAt: p.askedAt || undefined,
    canReroll: !p.rerollUsed && !p.answer && !p.passed,
    rerollAsked: Boolean(p.rerollAsked && !p.question),
    passed: Boolean(p.passed),
    answer: p.answer || undefined,
    answeredAt: p.answeredAt || undefined,
    myConnect: Boolean(myId && connectIds.includes(myId)),
    oppConnect: Boolean(oppId && connectIds.includes(oppId)),
    chatReady,
    ...(chatReady && opp && !opp.incognito && opp.telegramId
      ? {
          chatPeer: {
            id: opp.telegramId,
            name: opp.rawFirstName || String(opp.firstName || 'Собеседник').split(' · ')[0],
            avatarUrl: opp.avatar || ''
          }
        }
      : {})
  };
}

/**
 * Идемпотентно переносит победный вопрос и ответ проигравшего в начало (или продолжение) личного чата 1 на 1.
 */
export async function seedPrizeToDirectChat(
  matchId: string,
  winner: Pick<IUser, 'telegramId' | 'firstName'>,
  loser: Pick<IUser, 'telegramId' | 'firstName'>,
  question: string,
  answer: string
): Promise<void> {
  const pairKey = directPairKey(winner.telegramId, loser.telegramId);
  const now = new Date();
  const qTime = new Date(now.getTime() - 1000);
  const expiresAt = new Date(now.getTime() + DIRECT_CHAT_TTL_DAYS * 24 * 60 * 60 * 1000);

  const qKey = { pairKey, senderId: winner.telegramId, clientId: `five-q-${matchId}` };
  const qText = `🎲 Победный вопрос в «Крестиках-Ноликах»:\n${question}`;
  await DirectMessage.updateOne(
    qKey,
    {
      $setOnInsert: {
        ...qKey,
        recipientId: loser.telegramId,
        text: qText.slice(0, 1000),
        createdAt: qTime,
        expiresAt
      }
    },
    { upsert: true }
  ).catch((err: { code?: number }) => {
    if (err?.code !== 11000) throw err;
  });

  const qDoc = await DirectMessage.findOne(qKey, { _id: 1 }).lean();

  const aKey = { pairKey, senderId: loser.telegramId, clientId: `five-a-${matchId}` };
  await DirectMessage.updateOne(
    aKey,
    {
      $setOnInsert: {
        ...aKey,
        recipientId: winner.telegramId,
        text: answer.slice(0, 1000),
        ...(qDoc?._id
          ? {
              replyTo: {
                messageId: qDoc._id as Types.ObjectId,
                senderId: winner.telegramId,
                senderName: (winner.firstName || 'Собеседник').slice(0, 80),
                text: `🎲 ${question}`.slice(0, 140)
              }
            }
          : {}),
        createdAt: now,
        expiresAt
      }
    },
    { upsert: true }
  ).catch((err: { code?: number }) => {
    if (err?.code !== 11000) throw err;
  });

  await Promise.all([
    DirectMessage.updateMany({ pairKey }, { $set: { expiresAt } }),
    DirectChatNote.updateOne({ pairKey }, { $set: { expiresAt } }),
    Reaction.updateMany(
      {
        $or: [
          { fromTelegramId: winner.telegramId, toTelegramId: loser.telegramId },
          { fromTelegramId: loser.telegramId, toTelegramId: winner.telegramId }
        ],
        type: 'like'
      },
      { $set: { helloPickedAt: now } }
    )
  ]);
}

/**
 * Когда оба участника партии нажали «Перейти в личный чат» (включая взаимное снятие масок в инкогнито),
 * создаёт взаимную связь «На связи», если нет блокировок или ограничений модерации.
 */
export async function ensureMutualMatchFromGame(a: IUser, b: IUser): Promise<{ ok: boolean; newlyMatched: boolean }> {
  if (
    a.telegramId === b.telegramId ||
    !a.hasAgreedToRules ||
    !b.hasAgreedToRules ||
    a.isBanned ||
    b.isBanned ||
    a.hiddenByReports ||
    b.hiddenByReports
  ) {
    return { ok: false, newlyMatched: false };
  }
  if ((a.blockedUsers || []).includes(b.telegramId) || (b.blockedUsers || []).includes(a.telegramId)) {
    return { ok: false, newlyMatched: false };
  }

  const [rAB, rBA] = await Promise.all([
    Reaction.findOne({ fromTelegramId: a.telegramId, toTelegramId: b.telegramId }).lean(),
    Reaction.findOne({ fromTelegramId: b.telegramId, toTelegramId: a.telegramId }).lean()
  ]);

  if (rAB?.type === 'dislike' || rBA?.type === 'dislike') return { ok: false, newlyMatched: false };
  const recentUnmatch = (r: any) => r?.type === 'unmatch' && Date.now() - new Date(r.updatedAt).getTime() < 24 * 60 * 60 * 1000;
  if (recentUnmatch(rAB) || recentUnmatch(rBA)) return { ok: false, newlyMatched: false };

  if (rAB?.type === 'like' && rBA?.type === 'like') {
    return { ok: true, newlyMatched: false };
  }

  const [pausedA, pausedB] = await Promise.all([
    rAB?.type === 'like' ? false : isWavePausedByReports(a.telegramId),
    rBA?.type === 'like' ? false : isWavePausedByReports(b.telegramId)
  ]);
  if (pausedA || pausedB) return { ok: false, newlyMatched: false };

  const now = new Date();
  await Promise.all([
    Reaction.updateOne(
      { fromTelegramId: a.telegramId, toTelegramId: b.telegramId },
      { $set: { type: 'like', likedAt: now, likeFree: true, helloPickedAt: now } },
      { upsert: true }
    ),
    Reaction.updateOne(
      { fromTelegramId: b.telegramId, toTelegramId: a.telegramId },
      { $set: { type: 'like', likedAt: now, likeFree: true, helloPickedAt: now } },
      { upsert: true }
    )
  ]);

  if (rAB?.type !== 'unmatch' && rBA?.type !== 'unmatch') {
    await recordFirstMatch(a.telegramId, b.telegramId).catch(() => {});
  }
  await tossCoin(a, b).catch(() => null);
  captureAnalytics(a.telegramId, 'gulyai_connection_created');
  return { ok: true, newlyMatched: true };
}

export function revealedPlayerFields(u: Pick<IUser, 'telegramId' | 'firstName' | 'avatarUrl' | 'photosHidden' | 'cityName'>) {
  const baseName = u.firstName || 'Игрок';
  const cityLabel = (u.cityName || 'Минск').trim();
  return {
    incognito: false,
    rawFirstName: baseName,
    firstName: cityLabel ? `${baseName} · ${cityLabel}` : baseName,
    avatar: !u.photosHidden ? avatarFor(u.telegramId, u.avatarUrl) : ''
  };
}
