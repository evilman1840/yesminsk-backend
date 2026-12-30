import { AsyncLocalStorage } from 'node:async_hooks';
import { User } from '../models/User';
import { cities, inBelarusian } from './cities';
import { translate } from './translate';
import { canUseBelarusian, languageSettings } from './access';

// Callback answers have no chat_id. Keep the sender scoped to this webhook only.
export const sender = new AsyncLocalStorage<{ id: number; language_code?: string }>();

export async function prefersBelarusian(id: number) {
  if (!canUseBelarusian(id)) return false;
  const account = await User.findOne({ telegramId: id }).select('_id language').lean();
  return !!account && languageSettings(id, account.language).language === 'be';
}

const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const beMonths = ['студзеня','лютага','сакавіка','красавіка','мая','чэрвеня','ліпеня','жніўня','верасня','кастрычніка','лістапада','снежня'];
const days = ['понедельник','вторник','среда','четверг','пятница','суббота','воскресенье'];
const beDays = ['панядзелак','аўторак','серада','чацвер','пятніца','субота','нядзеля'];

function locationPhrase(phrase: string) {
  if (inBelarusian[phrase]) return inBelarusian[phrase];
  if (phrase === 'рядом с тобой') return 'побач з табой';
  if (phrase.startsWith('в г. ')) return 'у г. ' + (cities[phrase.slice(5)] || phrase.slice(5));
  return phrase;
}

// Only localize built-in wishes in bot templates. Free-form wishes, names and venues stay as entered.
function wishLine(line: string) {
  const match = line.match(/^(🙋 Вас уже \d+, кто хочет |🙋 Ты хотел\(а\) |🙋 Хочешь |🕒 Когда тебе удобно |Соберу я: |• )(.+?)( сегодня| завтра| на выходных| на неделе)?(!.*|\?.*|, и как раз собрали сходку!|: вас уже \d+|)$/);
  if (!match) return line;
  const [, prefix, wish, when = '', tail] = match;
  const known = ['погулять','на кофе','в настолки','в кино','на экскурсию','в баню или бассейн','поныть','на выставку','на горнолыжку'];
  if (!known.includes(wish)) return line;
  return prefix + translate(wish) + translate(when) + tail;
}

export function telegramText(text: string) {
  return text.split('\n').map(line => {
    if (line.startsWith('«') && line.endsWith('»')) return line;
    const nearby = '📍 Может, тебя заинтересует: ';
    if (line.startsWith(nearby)) {
      const phrase = line.slice(nearby.length);
      const where = phrase.match(/^(?:недалеко от центра \()?(.+?)\)? собирают /);
      const place = where?.[1];
      const be = place ? phrase.replace(place, () => locationPhrase(place)) : phrase;
      return '📍 Цябе можа зацікавіць: ' + translate(be);
    }
    const seats = line.match(/^👥 Идут: (\d+) · осталось (\d+) мест[оа]?$/);
    if (seats) return `👥 Ідуць: ${seats[1]} · вольных месцаў: ${seats[2]}`;
    const halfHour = ' Можно зайти на полчаса.';
    if (line.startsWith('Приходи, даже если') && line.endsWith(halfHour)) {
      return translate(line.slice(0, -halfHour.length)) + translate(halfHour);
    }
    const bundle = line.match(/^<i>Только живые встречи (.+) под твою анкету и бюджет:<\/i>$/);
    if (bundle) return `<i>Толькі жывыя сустрэчы ${locationPhrase(bundle[1])} паводле тваёй анкеты і бюджэту:</i>`;
    const reason = line.match(/^(\s*)<i>([^<>]+)<\/i>$/);
    if (reason) {
      const label = reason[2].replace(/(Твоё любимое: |Тебе близки |По твоим лайкам: |По твоим интересам: )(.+)$/, (_, prefix, value) => prefix + translate(value));
      return reason[1] + '<i>' + translate(label) + '</i>';
    }
    const digest = line.match(/^👋 <b>Сегодня с тобой хотят пообщаться ещё (\d+) человека?<\/b>$/);
    if (digest) {
      const n = Number(digest[1]);
      const single = n % 10 === 1 && n % 100 !== 11;
      const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);
      return `👋 <b>Сёння ${single ? 'хоча' : 'хочуць'} камунікаваць з табой яшчэ ${n} ${single ? 'чалавек' : few ? 'чалавекі' : 'чалавек'}</b>`;
    }
    if (/^🕒 [а-я]+, \d+ [а-я]+/.test(line)) {
      return line.replace(/^🕒 ([а-я]+), (\d+) ([а-я]+)/, (raw, day, date, month) =>
        days.includes(day) && months.includes(month) ? `🕒 ${beDays[days.indexOf(day)]}, ${date} ${beMonths[months.indexOf(month)]}` : raw);
    }
    const postcard = line.match(/^🗺 <b>Открытка «([^<>]+)» готова!<\/b>$/);
    if (postcard) return translate(line.replace(postcard[1], () => cities[postcard[1]] || postcard[1]));
    const game = line.match(/ зовёт сыграть в «?(Крестики-Нолики|Морской бой|Нарисуй!)»?(?: на вопрос!|\.)$/);
    if (game) return translate(line.replace(game[0], () => game[0].replace(game[1], () => translate(game[1]))));
    const result = translate(wishLine(line));
    if (result !== line) return result.replace(/с детьми 👶(?=\)[.!]$)/, 'з дзецьмі 👶');
    return line.replace(/<b>([^<>]+)<\/b>/g, (raw, label) =>
      ['Напоминаем о сходке','Скоро сходка: меньше чем через час!','Спасибо за поддержку!', 'Сходка отменена', 'Сходка собрана!', 'Сходка опубликована', 'Сходка изменилась'].includes(label)
        ? '<b>' + translate(label) + '</b>' : raw);
  }).join('\n');
}

export function translatedPayload(body: any) {
  const result = { ...body };
  if (typeof body.text === 'string') result.text = telegramText(body.text);
  if (typeof body.caption === 'string') result.caption = telegramText(body.caption);
  const rows = body.reply_markup?.inline_keyboard;
  if (Array.isArray(rows)) {
    result.reply_markup = { ...body.reply_markup, inline_keyboard: rows.map(row =>
      row.map((button: any) => ({ ...button, text: translate(wishLine(button.text)) }))) };
  }
  return result;
}

export async function telegramFetch(url: string, init: RequestInit) {
  if (typeof init.body === 'string' && /\/(sendMessage|sendPhoto|editMessageText|editMessageReplyMarkup|answerCallbackQuery)$/.test(url)) {
    const body = JSON.parse(init.body);
    const id = Number(body.chat_id ?? sender.getStore()?.id);
    // Keep delivery working when the language lookup fails.
    if (canUseBelarusian(id) && await prefersBelarusian(id).catch(() => false)) {
      init = { ...init, body: JSON.stringify(translatedPayload(body)) };
    }
  }
  if (init.body instanceof FormData && url.endsWith('/sendPhoto')) {
    const form = init.body;
    const caption = form.get('caption');
    const id = Number(form.get('chat_id'));
    if (typeof caption === 'string' && canUseBelarusian(id) && await prefersBelarusian(id).catch(() => false)) {
      const localized = new FormData();
      form.forEach((value, key) => localized.append(key, key === 'caption' ? telegramText(caption) : value));
      init = { ...init, body: localized };
    }
  }
  return fetch(url, init);
}
