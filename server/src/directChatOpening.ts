import { DirectMessage } from './models/DirectMessage';
import { HELLO_TEXTS } from './texts';

const OPENING_WINDOW_MS = 10 * 60_000;
const MIN_WORDS = 5;
const MIN_LENGTH = 24;
const SIMILARITY = 0.8;

const wordsOf = (text: string) => text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) || [];
const normalized = (text: string) => wordsOf(text).join(' ');

const readyPhrases = new Set([...HELLO_TEXTS.universal, ...Object.values(HELLO_TEXTS.goals)].map(normalized));
const templateSlot = 'подстановкапараметра';
const readyTemplates = [
  HELLO_TEXTS.wish(templateSlot, templateSlot),
  HELLO_TEXTS.event(templateSlot, templateSlot),
  HELLO_TEXTS.area(templateSlot)
].map((text) => new RegExp('^' + normalized(text).replaceAll(templateSlot, '.+?') + '$'));

function comparableWords(text: string): Set<string> | null {
  const words = wordsOf(text);
  const phrase = words.join(' ');
  const unique = new Set(words);
  if (unique.size < MIN_WORDS || phrase.length < MIN_LENGTH ||
      readyPhrases.has(phrase) || readyTemplates.some((template) => template.test(phrase))) return null;
  return unique;
}

export async function hasRepeatedOpening(senderId: number, pairKey: string, text: string, now: Date): Promise<boolean> {
  const openingWords = comparableWords(text);
  if (!openingWords) return false;

  const recent = await DirectMessage.find({
    senderId,
    pairKey: { $ne: pairKey },
    createdAt: { $gte: new Date(now.getTime() - OPENING_WINDOW_MS) },
    expiresAt: { $gt: now }
  }, { pairKey: 1, text: 1 }).sort({ _id: 1 }).lean();

  const seenChats = new Set<string>();
  let similarOpenings = 0;
  for (const message of recent) {
    if (seenChats.has(message.pairKey)) continue;
    seenChats.add(message.pairKey);
    const otherWords = comparableWords(message.text);
    if (!otherWords) continue;
    const common = [...openingWords].filter((word) => otherWords.has(word)).length;
    if (2 * common < SIMILARITY * (openingWords.size + otherWords.size)) continue;

    // Учитываем только первое сообщение диалога, в том числе в чатах без новых полей в базе.
    const earlier = await DirectMessage.exists({
      pairKey: message.pairKey,
      _id: { $lt: message._id },
      expiresAt: { $gt: now }
    });
    if (!earlier && ++similarOpenings >= 2) return true;
  }
  return false;
}
