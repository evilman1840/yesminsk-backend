import { catalog } from './i18n/catalog';

export const AUTO_BAN_NOTICE = '🚫 Аккаунт в «ГУЛЯЙ!» заблокирован: в тексте нашлись слова о митингах, протестах или политике, а это запрещено правилами. Если это ошибка, модератор проверит и снимет блокировку.';
// Убираем только дословную цитату. Текст до и после неё проверяется как обычно.
const notices = [AUTO_BAN_NOTICE, catalog[AUTO_BAN_NOTICE]].filter(Boolean).map(message =>
  message.replace(/^🚫\s*/, '').toLowerCase().replace(/\s+/g, ' ')
);

function prepareText(text: string) {
  let clean = text.toLowerCase().replace(/\s+/g, ' ');
  for (const notice of notices) clean = clean.replaceAll(notice, ' ');
  return maskStreetName(clean);
}

/**
 * Стоп-слова о митингах, акциях протеста и политике (см. Соглашение, разделы 3 и 5).
 * ban — однозначные: автор сразу в бан, сходка скрыта, решение за администратором в боте.
 * review — ничего не скрываем, пишем администратору для ручной проверки.
 * Текст сначала приводится к одному виду: регистр, ё → е, белорусские буквы, латиница-двойник, «м.и.т.и.н.г»
 */

export type StopLevel = 'ban' | 'review';
export interface StopHit {
  level: StopLevel;
  withheld?: true; // только для отклонённого личного сообщения
  matches: string[]; // что нашли — показываем администратору
}

// Левая граница слова: перед стеблем не буква и не цифра
const L = '(?<![а-яa-z0-9])';

const POLITICAL_BAN: string[] = [
  // Массовые мероприятия
  'митинг', 'пикет', 'забастов', 'стачк', 'майдан',
  'несанкционир', 'акци[а-я]*\\s+(?:протест|солидарн|против|в\\s+поддержку)',
  'марш(?:а|у|ем|е|и|ей|ам|ами|ах)?\\s+(?:протеста|свобод|мира|несоглас|солидарн|женщин|пенсионер|за\\s|против)',
  'день\\s+воли',
  // Символика
  'бчб', 'бело-?красно-?бел', 'красно-?бело-?красн', 'пагон[яеи]', 'жыве', 'живе\\s+бел', 'слава\\s+украин',
  // Политика и персоналии
  'оппозиц', 'политзаключ', 'политзэк', 'политузник', 'политвязн', 'палитвязн', 'змагар', 'киберпартизан', 'кибер-партизан',
  '(?:свободн|честн)[а-я]*\\s+выбор(?:ы|ов|ах|ам)(?![а-я])', 'фальсифик[а-я]*\\s+выбор', 'запрещенн[а-я]*\\s+символ',
  // Политический подтекст, символика, призывы на улицу
  'петици', 'экстремист', 'автозак', 'омон(?:а|у|ом|е|ы|ов)?(?![а-я])', 'силовик',
  'дзяды', 'бнр(?![а-я])', 'ждем\\s+перемен'
];

const COMMERCIAL_BAN: string[] = [
  // Коммерческий секс, эскорт, спонсорство (запрещено правилами и ст. 171 УК РБ)
  'эскорт', 'содержанк', 'интим[а-я]*\\s+за\\s+(?:деньг|оплат|подарк|вознагражд)',
  'секс[а-я]*\\s+за\\s+(?:деньг|оплат|подарк|вознагражд)', 'вирт[а-я]*\\s+за\\s+(?:деньг|оплат)',
  'платн[а-я]*\\s+(?:интим|свидани|секс)', 'прайс(?:\\s+на)?\\s+(?:интим|встреч)',
  'ищу\\s+спонсор', 'стану\\s+спонсор', 'нужен\\s+спонсор'
];

// В личке политические совпадения отправляем на проверку без доставки собеседнику.
const POLITICAL_REVIEW: string[] = [
  'протест(?!ир|ант)', 'политик', 'политич', 'выбор(?:ы|ов|ах|ам)(?![а-я])', 'революц',
  'за\\s+свобод(?:у|ы)(?![а-я])',
  'санкци[а-я]*', 'путин(?![а-я])', 'зеленск',
  'лукашенк', 'тихановск', 'бабарик', 'цепкал', 'латушк', 'статкевич', 'навальн',
];

// Бытовые и неоднозначные фразы не мешают отправке сообщения.
const REVIEW: string[] = [
  'задержан', 'куропат', 'шестви', 'сбор[а-я]*\\s+подпис', 'акци[а-я]*\\s+памяти',
  'прайс(?:\\s+на)?\\s+услуг',
  // Двусмысленные поводы (из Соглашения)
  'в\\s+знак\\s+(?:поддержк|протест|солидарн|несоглас|памяти)',
  'выраз[а-я]*\\s+(?:сво[а-я]+\\s+|наш[а-я]+\\s+)?(?:мнени|позици|несоглас|протест|недовольств)',
  'прогулк[а-я]*\\s+(?:против|за\\s+(?:свобод|перемен|справедлив|правд|бел))',
  '(?:выходим|выйдем|выходите|все)\\s+на\\s+улиц[а-я]*',
  '(?:в|во)\\s+(?:(?:белом|красном)(?![а-яa-z0-9])|бело-?красн[а-я]*)',
  'марш(?!рут|ал|ир|мел|-брос)',
  'демонстрац', 'флешмоб', 'плакат(?!ь)', 'транспарант', 'лозунг', 'символик', 'ленточк',
  'дресс-?код', 'массов[а-я]*\\s+(?:собрани|мероприят|акци|выход)'
];

const compile = (rules: string[]) => rules.map(p => new RegExp(L + p, 'g'));
const politicalBanRe = compile(POLITICAL_BAN);
const commercialRe = compile(COMMERCIAL_BAN);
const politicalReviewRe = compile(POLITICAL_REVIEW);
const politicalDirectRe = [...politicalBanRe, ...politicalReviewRe];
const banRe = [...politicalBanRe, ...commercialRe];
const reviewRe = [...politicalReviewRe, ...compile(REVIEW)];

// Латиница и цифры, похожие на кириллицу: «митинr», «пр0тест», «п1зда»
const LOOKALIKE: Record<string, string> = { a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т', h: 'н', '0': 'о', '3': 'з', '6': 'б', '1': 'и' };

function normalizeBase(text: string): string {
  let s = text.toLowerCase().replace(/ё/g, 'е').replace(/і/g, 'и').replace(/ў/g, 'у');
  // Двойники меняем только внутри слов, где есть кириллица, чтобы не портить числа и ссылки
  s = s.replace(/[а-яa-z0-9]+/g, (w) => (/[а-я]/.test(w) ? w.replace(/[aeopcxykmth0361]/g, (ch) => LOOKALIKE[ch]) : w));
  // «м.и.т.и.н.г», «м_и_т_и_н_г», «м и т и н г» → «митинг»
  s = s.replace(/(?<=[а-я])[.\_*·•]+(?=[а-я])/g, '');
  s = s.replace(/(?<![а-я])(?:[а-я][\s.\-_*]){2,}[а-я](?![а-я])/g, (w) => w.replace(/[\s.\-_*]/g, ''));
  return s.replace(/\s+/g, ' ');
}

export function normalizeForStopWords(text: string): string {
  let s = normalizeBase(text);
  // Отрицание вместе со списком после него: «без политики, символики и флагов» — это не нарушение
  s = s.replace(/(?<![а-я])(?:без|никак[а-я]*|не\s+(?:про|о|об|будет)|вне)\s+[«"]?[а-я]+(?:\s*(?:,|\sи\s|\sили\s)\s*[«"]?[а-я]+)*/g, ' ');
  return s.replace(/\s+/g, ' ');
}

// Мат и грубые оскорбления (для игр и публичных подписей, с защитой от ложных срабатываний на обычные слова)
const PROFANITY: string[] = [
  // пизд* (в любой форме, с приставками и без)
  '[а-я]*пизд[а-я]*',
  // хуй / хуя / хуе / хуи / хую (только в начале слова или после матерных приставок — не задевает «страхуй», «художник», «похудеть»)
  '(?:на|по|до|ни|о|а|за|с|в)?ху[йяеию][а-я]*',
  // еб* (только с чёткими приставками и окончаниями — не задевает «хлеб», «небо», «ребёнок», «тебе», «требовать», «погреб»)
  '(?:вы|до|за|из|на|недо|об|от|пере|по|под|при|про|раз|рас|с|у|в)?[ъь]?еб(?:а[лнтвшсчк][а-я]*|у[тчн][а-я]*|и[тшс][а-я]*|н[уеия][а-я]*|л[аоия][а-я]*|к[аиуе][а-я]*|ок(?![а-я])|ан[а-я]*|ищ[а-я]*|ар[а-я]*|ош[а-я]*|е[тмш](?![а-я])|ут(?![а-я])|т(?![а-я]))',
  'долбоеб[а-я]*', 'мозгоеб[а-я]*', 'рукоеб[а-я]*',
  // бля* (с левой границей слова — не задевает «рубля», «корабля», «сабля», «употреблять»)
  'бля(?![а-я])', 'бляд[а-я]*', 'блять(?![а-я])', 'блят[а-я]*', 'блядуш[а-я]*', 'ублюд[а-я]*', 'выбляд[а-я]*',
  // прочие матерные и грубые слова
  'сук(?:а|и|у|ой|е)(?![а-я])', 'сучк[а-я]*', 'сучар[а-я]*', 'сучий(?![а-я])', 'сучь[еяи][а-я]*',
  'мудак[а-я]*', 'мудач[а-я]*', 'мудил[а-я]*', 'мудозв[а-я]*', 'муден[ья][а-я]*',
  'пидор[а-я]*', 'пидар[а-я]*', 'пидр[а-я]*', 'педик(?![а-я])',
  'гандон[а-я]*', 'гондон[а-я]*',
  'шлюх[а-я]*', 'шлюш[а-я]*', 'шалав[а-я]*',
  'залуп[а-я]*',
  'манд(?:а|ы|у|ой|е)(?![а-я])', 'мандовош[а-я]*',
  '(?:на|по|до|ни|о|а)?хер(?![а-я])',
  '(?:на|по|до|ни|о|а)?хер(?:н[яиюе][а-я]*|ов[а-я]*|ач[а-я]*|е[тлв][а-я]*|л[ия](?![а-я])|а(?![а-я]))',
  'дроч(?:и[тлвшс][а-я]*|у(?![а-я])|к[аиуе][а-я]*|ер[а-я]*|ил[а-я]*)',
  'чмо(?![а-я])', 'чмошн[а-я]*',
  '(?:обо|за|вы|на|про|по|у)?сра(?:ть(?:ся)?|л[аои]?(?:сь|ся)?|н[а-я]*|к[аиуе])(?![а-я])'
];

// Маскировка звёздочками и символами: «п*зда», «х@й», «бл*ть»
const MASKED_PROFANITY_RE = [
  /(?<![а-яa-z0-9])п[*@#$%!]+зд/g,
  /(?<![а-яa-z0-9])пи[*@#$%!]+д/g,
  /(?<![а-яa-z0-9])х[*@#$%!]+й/g,
  /(?<![а-яa-z0-9])бл[*@#$%!]+(?:ть|д)/g,
  /(?<![а-яa-z0-9])е[*@#$%!]+ать/g
];

const profanityRe = PROFANITY.map((p) => new RegExp(L + p, 'g'));

/**
 * Проверка текста на мат и грубые оскорбления. Возвращает список совпадений или null, если чисто.
 */
export function checkProfanity(...texts: Array<string | undefined | null>): string[] | null {
  const raw = texts.filter(Boolean).join('\n').toLowerCase().replace(/ё/g, 'е');
  if (!raw.trim()) return null;
  const masked = findAll(raw, MASKED_PROFANITY_RE);
  if (masked.length) return masked;
  const s = normalizeBase(raw);
  const found = findAll(s, profanityRe);
  return found.length ? found : null;
}

const findAll = (s: string, list: RegExp[]) => {
  const found = new Set<string>();
  for (const re of list) for (const m of s.matchAll(re)) found.add(m[0].trim());
  return [...found];
};

// До нормализации, пока «ул.Революционная» не склеилось и цифры дома не стали буквами.
// Заменяем только название, сохраняя для проверки остальные слова и границы полей.
const streetFirst = /(?<![\p{L}\d])(ул(?:иц[аыеу]|ицей)?(?:\.\s*|\s+))революционн(?:ая|ой|ую)(?![\p{L}\d])/giu;
const nameFirst = /(?<![\p{L}\d])революционн(?:ая|ой|ую)(?=\s+ул(?:иц[аыеу]|ицей)?(?![\p{L}\d])|(?:\s*,\s*|\s+)(?:д(?:ом)?\.?\s*)?\d)/giu;

function maskStreetName(text: string): string {
  return text
    .replace(streetFirst, '$1рев-я')
    .replace(nameFirst, 'рев-я')
    .replace(/(?<![\p{L}\d])на\s+революционной(?![\p{L}\d])/giu, 'на рев-й')
    .replace(/(?<![\p{L}\d])марш\.\s*лосика(?![\p{L}\d])/giu, 'маршала лосика')
    .replace(/(?<![\p{L}\d])в\s+красном\s+бор[уе](?![\p{L}\d])/giu, 'в мкр. красный бор');
}

/**
 * Проверка текстов сходки, анкеты или сообщения. null — всё чисто
 */
export function checkStopWords(...texts: Array<string | undefined | null>): StopHit | null {
  const s = normalizeForStopWords(texts.filter(Boolean).map(text => prepareText(String(text))).join('\n'));
  if (!s.trim()) return null;
  const ban = findAll(s, banRe);
  if (ban.length) return { level: 'ban', matches: ban };
  const review = findAll(s, reviewRe);
  return review.length ? { level: 'review', matches: review } : null;
}

// Коммерческие нарушения сохраняют приоритет, даже если в тексте есть политические слова.
export function checkDirectStopWords(text: string): StopHit | null {
  const s = normalizeForStopWords(prepareText(text));
  const commercial = findAll(s, commercialRe);
  if (commercial.length) return { level: 'ban', matches: commercial };
  const political = findAll(s, politicalDirectRe);
  if (political.length) return { level: 'review', withheld: true, matches: political };
  const review = findAll(s, reviewRe);
  return review.length ? { level: 'review', matches: review } : null;
}

// Тексты из доп. полей шаблона (фильм, что взять…) — в одну строку для проверки
export const extrasText = (extras: unknown): string =>
  extras && typeof extras === 'object' ? Object.values(extras as Record<string, unknown>).map((v) => (Array.isArray(v) ? v.join(' ') : String(v ?? ''))).join(' ') : '';

// Раскрываем усечённые совпадения («митинг» → «митингах») для модератора.
// В карточку попадают только сработавшие поля, а не все ответы анкеты.
export function stopDetails(hit: StopHit, texts: Array<string | undefined>) {
  const fields = texts.filter((text): text is string => !!text).map(String);
  const words = new Set<string>();
  const rules = hit.withheld ? politicalDirectRe : hit.level === 'ban' ? banRe : reviewRe;
  const found = new Set<string>();
  const collect = (s: string) => {
    let matched = false;
    for (const re of rules) for (const m of s.matchAll(re)) {
      if (!hit.matches.includes(m[0].trim())) continue;
      found.add(m[0].trim());
      const suffix = s.slice(m.index! + m[0].length).match(/^[а-яa-z]*/)?.[0] || '';
      words.add(m[0] + suffix);
      matched = true;
    }
    return matched;
  };
  const relevant = fields.filter(text => collect(normalizeForStopWords(prepareText(text))));
  // Для совпадения на стыке полей оставляем только участвующие соседние поля.
  for (let i = 1; i < fields.length && found.size < hit.matches.length; i++) {
    const before = found.size;
    collect(normalizeForStopWords(prepareText(fields[i-1]) + ' ' + prepareText(fields[i])));
    if (found.size > before) relevant.push(fields[i-1], fields[i]);
  }
  for (const match of hit.matches) if (!found.has(match)) words.add(match);
  return { words: [...words], text: [...new Set(relevant)].join('\n') };
}
