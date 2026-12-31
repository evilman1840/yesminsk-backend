import { z } from 'zod';
import { publicQuestionnaire } from './profile/validation';
import type { Questionnaire } from './profile/questionnaire';
import { searchPreferenceRules } from './preferences';

const times = {
  mornings: 'В будни утром', days: 'В будни днём', evenings: 'В будни вечером',
  weekendDay: 'В выходные днём', weekendEve: 'В выходные вечером', late: 'Поздним вечером и ночью'
};
const groups = {
  duo: 'Вдвоём', small: 'Втроём-вчетвером', medium: 'Компанией 5–8 человек', big: 'Большой компанией, от 9 человек'
};
const flexible = 'Размер компании не важен';
const teacher = 'Объяснить правила настольной игры';
const guide = 'Показать любимые места города';
const regular = 'Найти постоянную компанию';
const outing = 'Чаще выбираться из дома';

const activities = [
  'tabletennis', 'squash', 'boardgames', 'theatre', 'bar', 'bike', 'concert', 'exhibition',
  'cinema', 'trip', 'hike', 'dance', 'sport', 'walk', 'coffee', 'food', 'chat'
] as const;
type Activity = typeof activities[number];
export const plusSearchInput = z.object({
  activity: z.enum(['auto', 'any', ...activities]).default('auto'),
  time: z.enum(['any', 'mornings','days','evenings','weekendDay','weekendEve','late']).default('any'),
  group: z.enum(['any','duo','small','medium','big']).default('any'),
  flexible: z.boolean().default(false),
  seen: z.boolean().default(false),
  countOnly: z.boolean().default(false)
}).strict();
type Filters = z.infer<typeof plusSearchInput>;

// "Спорт" сам по себе не означает сквош, а цель cafe_bar не означает «Бары».
// Для свободного текста возвращаем только осторожную подсказку об упоминании, без самой цитаты.
type ActivityRule = { label: string; option?: string; goal?: string; mention?: RegExp; idea: string; opener: string };
const rules: Record<Activity, ActivityRule> = {
  tabletennis: {
    label: 'настольный теннис', mention: /(?:^|[^а-яёa-z])(?:настольн[а-яё]*\s+теннис[а-яё]*|пинг[\s-]*понг[а-яё]*|ping[\s-]*pong|table tennis)(?=$|[^а-яёa-z])/i,
    idea: 'Пара партий в пинг-понг', opener: 'Привет! Как насчёт пары партий в настольный теннис? Где тебе удобно играть?'
  },
  squash: {
    label: 'сквош', mention: /(?:^|[^а-яёa-z])(?:сквош(?:а|ем|у|е)?|squash)(?=$|[^а-яёa-z])/i,
    idea: 'Встретиться на корте', opener: 'Привет! Ищу компанию для сквоша. Как тебе идея сыграть одну партию для разминки?'
  },
  boardgames: {
    label: 'настолки', option: 'Настольные игры', goal: 'boardgames',
    mention: /(?:^|[^а-яё])(?:настолк[а-яё]*|настольн[а-яё]*\s+игр[а-яё]*)(?=$|[^а-яё])/i,
    idea: 'Выбрать игру на полчаса', opener: 'Привет! В какую настолку с удовольствием сыграешь ещё раз? Давай соберёмся!'
  },
  theatre: { label: 'театр и выступления', option: 'Театр и выступления', idea: 'Театр и прогулка после', opener: 'Привет! Какой спектакль хочется увидеть ещё раз? Давай выберем один вместе?' },
  bar: { label: 'бары', option: 'Бары', mention: /(?:^|[^а-яё])бар(?:ы|ах|ам|ов|у|е|ом|ами)?(?=$|[^а-яё])/i, idea: 'Найти бар, где слышно друг друга', opener: 'Привет! Знаешь бар, где можно спокойно поговорить? Давай заглянем вместе?' },
  bike: { label: 'велосипед', option: 'Велосипед', idea: 'Обменяться любимыми маршрутами', opener: 'Привет! Куда любишь ездить на велосипеде? Как насчёт небольшой совместной поездки?' },
  concert: { label: 'концерты', option: 'Концерты', idea: 'Услышать любимые песни вживую', opener: 'Привет! Кого давно хочется услышать вживую? Может, выберем концерт вместе?' },
  exhibition: { label: 'выставки и музеи', option: 'Выставки и музеи', idea: 'Угадать любимую картину друг друга', opener: 'Привет! Давай сходим на выставку и в конце попробуем угадать, кому что понравилось?' },
  cinema: { label: 'кино', option: 'Кино', idea: 'Выбрать фильм по одному кадру', opener: 'Привет! Что скажешь про кино наугад? Выберем фильм по одному кадру, без трейлера.' },
  trip: { label: 'поездки за город', option: 'Поездки за город', idea: 'Выбрать городок на один день', opener: 'Привет! Если выехать утром и вернуться вечером, куда тебе хочется съездить?' },
  hike: { label: 'прогулки на природе', option: 'Походы и прогулки на природе', idea: 'Пройтись с термосом по экотропе', opener: 'Привет! Есть любимая экотропа рядом с городом? Я захвачу чай.' },
  dance: { label: 'вечеринки и танцы', option: 'Вечеринки и танцы', idea: 'Вынести плейлист на танцпол', opener: 'Привет! Какая песня точно вытянет тебя на танцпол?' },
  sport: { label: 'спорт и тренировки', option: 'Спорт и тренировки', goal: 'sport', idea: 'Начать с одной тренировки', opener: 'Привет! Какой спорт хочется попробовать вместе?' },
  walk: { label: 'прогулки', option: 'Прогулки по городу', goal: 'walk', idea: 'По одному любимому месту от каждого', opener: 'Привет! Покажем друг другу по одному любимому месту в городе? Можно начать с короткой прогулки.' },
  coffee: { label: 'кофе и разговоры', option: 'Кофе и разговоры', idea: 'Кофе с одной историей от каждого', opener: 'Привет! Что тебя недавно приятно удивило? Давай обменяемся историями за кофе?' },
  food: { label: 'кафе и рестораны', option: 'Кафе и рестораны', idea: 'Найти любимое блюдо в новом месте', opener: 'Привет! За каким блюдом тебе хочется вернуться в кафе? Давай сходим вместе?' },
  chat: { label: 'спокойный разговор', idea: 'Разговор без спешки', opener: 'Привет! Что в этом месяце так увлекло, что хочется рассказать об этом кому-нибудь?' }
};

const topics: Record<string, [string, string]> = {
  'Смешные истории и повседневная жизнь': ['смешные истории', 'Что недавно рассмешило тебя до слёз?'],
  'Кино, сериалы, музыка и книги': ['кино, сериалы, музыку и книги', 'Какой фильм тебе хочется забыть, чтобы посмотреть заново?'],
  'Путешествия и новые места': ['путешествия и новые места', 'Куда хочется вернуться хотя бы на один день?'],
  'Увлечения и творчество': ['увлечения и творчество', 'За каким увлечением ты легко забываешь про время?'],
  'Работа, бизнес и проекты': ['работу и проекты', 'Какую идею тебе давно хочется попробовать воплотить?'],
  'Технологии и наука': ['технологии и науку', 'Какое открытие удивило тебя в последнее время?'],
  'Жизнь, ценности и философские вопросы': ['жизнь и ценности', 'Как выглядит твой идеальный свободный день?']
};

type Profile = {
  telegramId: number; bio?: string; questionnaire?: Questionnaire;
  customGoal?: string; goals?: string[]; goal?: string; openToSerious?: boolean;
};
type Viewer = Profile & {
  cityId?: string; preferredGender?: string; preferredAgeRange?: { min: number; max: number };
};
type Wish = { kind: string; sport?: string };
type Source = 'offer' | 'activity' | 'mention';

function readProfile(p: Profile) {
  const q = publicQuestionnaire(p.questionnaire) || { version: 1 };
  const goals = p.goals?.length ? p.goals : [p.goal || ''];
  const parts = [p.bio, p.goals?.includes('other') ? p.customGoal : '', q.wantDetails, q.offerDetails]
    .filter((s): s is string => !!s)
    .flatMap(s => s.split(/[.!?;,\n]/)).filter(s => !/(?:^|\s)(?:не|нет|кроме|без|никаких|терпеть|избегаю|ненавижу)(?:\s|$)/i.test(s));
  const options = new Map<Activity, Source>();
  for (const key of activities) {
    const { option, goal, mention } = rules[key];
    if (key === 'boardgames' && q.offers?.includes(teacher)) options.set(key, 'offer');
    else if (key === 'chat' && (q.wants?.includes('Просто поговорить и побыть в компании') || q.restStyles?.includes('Спокойно посидеть и поговорить'))) options.set(key, 'activity');
    else if ((option && q.activities?.includes(option)) || (goal && !q.activities?.length && goals.includes(goal))) options.set(key, 'activity');
    else if (mention && parts.some(part => mention.test(part))) options.set(key, 'mention');
  }
  return { q, options };
}

export function searchConditions(me: Viewer, now: number) {
  const city = me.cityId || 'minsk';
  return [
    ...searchPreferenceRules({ myPrefs: '1' }, me),
    { cityId: city === 'minsk' ? { $in: ['minsk', null] } : city },
    { lastActiveAt: { $gte: new Date(now - 7 * 86400000) } },
    { skipped: { $not: { $elemMatch: { telegramId: me.telegramId, until: { $gt: new Date(now) } } } } }
  ];
}

// Белый список для чтения. Не загружаем личные вопросы, переписку, координаты и фотографии галереи.
export const searchFields = {
  telegramId: 1, firstName: 1, age: 1, avatarUrl: 1, photosHidden: 1,
  goal: 1, goals: 1, customGoal: 1, bio: 1,
  'questionnaire.activities': 1, 'questionnaire.favouriteActivity': 1, 'questionnaire.availability': 1,
  'questionnaire.companySizes': 1, 'questionnaire.topics': 1, 'questionnaire.restStyles': 1,
  'questionnaire.wants': 1, 'questionnaire.offers': 1, 'questionnaire.wantDetails': 1, 'questionnaire.offerDetails': 1
};

// Перемешиваем равные варианты отдельно для каждого зрителя и дня. Повторный подсчёт в течение дня стабилен.
function tieBreaker(day: number, viewerId: number, candidateId: number) {
  let hash = 0;
  for (const char of [day, viewerId, candidateId].join('/')) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x45d9f3b);
    hash ^= hash >>> 16;
  }
  return hash >>> 0;
}

const firstShared = (a: string[] | undefined, b: string[] | undefined, choices: string[]) =>
  a?.find(x => b?.includes(x) && choices.includes(x));

function suggestion(me: ReturnType<typeof readProfile>, wishKeys: Set<string>, p: Profile, f: Filters) {
  const { q, options } = readProfile(p);
  const strictTime = f.time !== 'any' && times[f.time];
  if (strictTime && !q.availability?.includes(strictTime)) return;
  const strictGroup = f.group !== 'any' && groups[f.group];
  const anySize = !!q.companySizes?.includes(flexible);
  const relaxed = !!strictGroup && !q.companySizes?.includes(strictGroup);
  if (relaxed && !anySize) return;

  const time = strictTime || firstShared(me.q.availability, q.availability, Object.values(times));
  const size = strictGroup || firstShared(me.q.companySizes, q.companySizes, Object.values(groups));
  const sharedTopic = firstShared(me.q.topics, q.topics, Object.keys(topics));
  const topic = sharedTopic && topics[sharedTopic];
  const sharedWish = (v: string) => me.q.wants?.includes(v) && q.wants?.includes(v);
  const chosen = f.activity === 'auto' || f.activity === 'any' ? null : f.activity;

  let best: { score: number; activity: Activity; source: Source } | undefined;
  for (const [activity, source] of options) {
    if (chosen && chosen !== activity) continue;
    const common = me.options.has(activity);
    const wish = wishKeys.has(activity);
    if (f.activity === 'auto' && !common && !wish) continue;
    const rule = rules[activity];
    const rare = activity === 'squash' || activity === 'tabletennis';
    const guideMatch = activity === 'walk' && q.offers?.includes(guide);
    const score = (wish ? 50 : 0) + (common ? 16 : 0) + (rare ? 16 : 0)
      + (source === 'offer' || guideMatch ? 12 : source === 'mention' ? -3 : 1)
      + (rule.option && rule.option === q.favouriteActivity ? 5 : 0)
      + (rule.option && rule.option === me.q.favouriteActivity ? 8 : 0);
    if (!best || score > best.score) best = { score, activity, source };
  }
  if (!best) return;
  const { activity, source } = best;
  const rule = rules[activity];
  const hasGuide = activity === 'walk' && q.offers?.includes(guide);
  const sharedTime = time && me.q.availability?.includes(time);
  const sharedSize = size && me.q.companySizes?.includes(size) && !relaxed;
  const context = sharedWish(regular) ? 'Вы оба ищете постоянную компанию.'
    : sharedWish(outing) ? 'Вам обоим хочется чаще выбираться из дома.' : '';
  const scheduling = [
    time ? (sharedTime ? 'Вам обоим обычно удобно ' : 'По анкете удобно ') + time.toLowerCase() + '.' : '',
    size && anySize ? 'Размер компании не важен.' :
      size ? (sharedSize ? 'Вам обоим комфортно знакомиться ' : 'Комфортно знакомиться ') + size.toLowerCase() + '.' : ''
  ].filter(Boolean);
  const detail = topic ? 'Вы оба любите обсуждать ' + topic[0] + '.' : '';
  const fact = source === 'offer' ? 'В анкете прямо предлагают объяснить правила настолки.'
    : hasGuide ? 'Есть кому показать тебе любимые места города.'
    : source === 'mention' ? 'В тексте анкеты нашла упоминание про ' + rule.label + '.'
    : rule.option && rule.option === q.favouriteActivity ? 'В графе «Любимое занятие» вижу «' + rule.option + '».'
    : activity === 'chat' ? 'В анкете отмечен интерес к спокойному разговору.'
    : me.options.get(activity) === 'activity' ? 'У вас в анкетах совпало занятие «' + rule.option + '».'
    : 'В анкете есть отметка «' + rule.option + '».';
  const caveat = source === 'mention' ? 'Сначала спроси, хочется ли этого сейчас.'
    : !time ? 'Когда удобно встретиться, лучше спросить.' : 'Конкретный день ещё нужно выбрать.';
  const hook = source === 'offer' ? 'Первая партия без чтения правил'
    : hasGuide ? 'Прогулка с личным маршрутом'
    : sharedTopic === 'Смешные истории и повседневная жизнь' && activity === 'theatre' ? 'На комедию, а потом обменяться историями из жизни'
    : sharedTopic === 'Путешествия и новые места' && activity === 'walk' ? 'Один час в роли туристов в своём городе'
    : topic && (activity === 'chat' || activity === 'coffee' || activity === 'bar') ? topic[1]
    : sharedWish(regular) && activity === 'boardgames' ? 'Проверить, хочется ли реванша через неделю'
    : rule.idea;
  const opener = source === 'offer' ? 'Привет! С какой игры посоветуешь начать, если хочется разобраться за одну партию?'
    : hasGuide ? 'Привет! Если показать в городе только одно место, что выберешь? Давай покажем друг другу по одному!'
    : topic && (activity === 'chat' || activity === 'coffee') ? 'Привет! ' + topic[1] : rule.opener;
  return {
    score: best.score + (topic ? 6 : 0) + (context ? 7 : 0) + (sharedTime ? 7 : 0) + (sharedSize ? 5 : 0),
    relaxed,
    card: { activity, hook, why: [context, fact, detail, ...scheduling].filter(Boolean).join(' '), caveat, opener, fromWish: wishKeys.has(activity) }
  };
}

export function selectIntroductions(
  me: Viewer, candidates: Profile[], wishes: Wish[], seen: Set<number>, f: Filters, now: number,
  quiet: (id: number) => boolean = () => false
) {
  const viewer = readProfile(me);
  const wishKeys = new Set(wishes.filter(w => w.kind !== 'custom').map(w => w.kind === 'sport' ? w.sport || '' : w.kind));
  for (const w of wishes) {
    if (w.kind !== 'custom' || !w.sport) continue;
    for (const key of readProfile({ telegramId: me.telegramId, bio: w.sport }).options.keys()) wishKeys.add(key);
  }
  let seenCount = 0;
  let flexCount = 0;
  const matches = [];
  for (const p of candidates) {
    if (p.telegramId === me.telegramId) continue;
    const result = suggestion(viewer, wishKeys, p, f);
    if (!result) continue;
    const previous = seen.has(p.telegramId);
    if (result.relaxed && !f.flexible) {
      if (previous === f.seen) flexCount++;
      continue;
    }
    if (previous !== f.seen) {
      seenCount++;
      continue;
    }
    matches.push({
      telegramId: p.telegramId, previous, quiet: quiet(p.telegramId),
      // Взаимную открытую цель можно учитывать только в порядке показа. Ни фильтра, ни счётчика по ней нет.
      score: result.score + (me.openToSerious && p.openToSerious ? 14 : 0),
      tie: tieBreaker(Math.floor(now / 86400000), me.telegramId, p.telegramId),
      card: result.card
    });
  }
  const cards = f.countOnly ? [] : matches.sort((a,b) =>
    Number(a.previous) - Number(b.previous) || Number(a.quiet) - Number(b.quiet) ||
    b.score - a.score || a.tie - b.tie
  ).slice(0, 3).map(({ telegramId, previous, card }) => ({ telegramId, previous, ...card }));
  return { cards, count: matches.length, seenCount, flexCount };
}
