import { IEventTemplate } from '../models/EventTemplate';

/**
 * Стартовый набор шаблонов сходок. При запуске сервер добавляет в базу те, которых там ещё нет;
 * правки автора (через /templates в боте) не затираются. Чтобы убрать шаблон — «Вкл: нет» в таблице
 */
export type TemplateSeed = { key: string; name: string } & Partial<
  Pick<IEventTemplate, 'order' | 'active' | 'emoji' | 'category' | 'title' | 'fallbackTitle' | 'description' | 'seats' | 'durationMinutes' | 'placeTypes' | 'tags' | 'fields' | 'paid' | 'wishPhrase'>
>;

export const DEFAULT_TEMPLATES: TemplateSeed[] = [
  {
    key: 'walk',
    wishPhrase: 'погулять',
    order: 10,
    emoji: '🚶',
    name: 'Погулять и поболтать',
    category: 'walk',
    title: 'Погулять и поболтать',
    description: 'Без маршрута и экскурсий, просто гуляем и разговариваем.',
    seats: 5,
    durationMinutes: 90,
    placeTypes: ['Парк', 'Сквер']
  },
  {
    key: 'coffee',
    wishPhrase: 'на кофе',
    order: 20,
    emoji: '☕',
    name: 'Кофе и поболтать',
    category: 'cafe',
    title: 'Кофе и поболтать',
    description: 'Без темы и без программы. Просто посидим, поговорим о чём угодно, посмеёмся. Можно уйти, когда захочется 🙂',
    seats: 4,
    durationMinutes: 90,
    placeTypes: ['Кофейня', 'Кафе']
  },
  {
    key: 'boardgames',
    wishPhrase: 'в настолки',
    order: 30,
    emoji: '🎲',
    name: 'Настолки',
    category: 'boardgames',
    title: 'Настолки и чай',
    description: 'Играем в простые настолки, правила объясним. Опыт не нужен.',
    seats: 6,
    durationMinutes: 150,
    placeTypes: ['Антикафе', 'Кафе']
  },
  {
    key: 'cinema',
    wishPhrase: 'в кино',
    order: 40,
    emoji: '🎬',
    name: 'Кино',
    category: 'cinema',
    title: 'Идём в кино: {фильм}',
    fallbackTitle: 'Идём в кино',
    description: 'Смотрим фильм вместе. После, если захочется, кофе рядом и обсудим. Билеты каждый покупает себе.',
    seats: 5,
    durationMinutes: 180,
    placeTypes: ['Кинотеатр'],
    paid: true,
    fields: [{ key: 'movie', token: 'фильм', label: 'Какой фильм?', type: 'text', placeholder: 'Например: «Дюна»' }]
  },
  {
    key: 'sport',
    wishPhrase: 'поиграть в {спорт}',
    order: 50,
    emoji: '🏓',
    name: 'Поиграем?',
    category: 'sport',
    title: '{спорт}: кто со мной?',
    fallbackTitle: 'Поиграем вместе',
    description: 'Играем в удовольствие, без счёта на результат. {уровень} Аренду корта или стола делим поровну.',
    seats: 4,
    durationMinutes: 90,
    placeTypes: ['Спорт', 'Парк'],
    paid: true,
    fields: [
      {
        key: 'sport',
        token: 'спорт',
        label: 'Во что играем?',
        type: 'select',
        required: true,
        badgeGroup: 'sport',
        allowCustom: true,
        customLabel: 'Во что именно?',
        options: [
          { value: 'tabletennis', label: 'Настольный теннис', emoji: '🏓', badge: '🏓 Настольный теннис', seatsHint: true },
          { value: 'tennis', label: 'Большой теннис', emoji: '🎾', badge: '🎾 Большой теннис', seatsHint: true },
          { value: 'squash', label: 'Сквош', emoji: '🟡', badge: '🟡 Сквош', seatsHint: true },
          { value: 'badminton', label: 'Бадминтон', emoji: '🏸', badge: '🏸 Бадминтон', seatsHint: true },
          { value: 'padel', label: 'Падел', emoji: '🎾', badge: '🎾 Падел' },
          { value: 'volleyball', label: 'Волейбол', emoji: '🏐', badge: '🏐 Волейбол' },
          { value: 'bowling', label: 'Боулинг', emoji: '🎳', badge: '🎳 Боулинг' },
          { value: 'billiards', label: 'Бильярд', emoji: '🎱', badge: '🎱 Бильярд', seatsHint: true },
          { value: 'other', label: 'Другое', emoji: '🏅', badge: '🏅' }
        ]
      },
      {
        key: 'level',
        token: 'уровень',
        label: 'Какой уровень?',
        type: 'select',
        default: 'any',
        badgeGroup: 'sport',
        options: [
          { value: 'novice', label: 'Новичок, только учусь', badge: 'для новичков', say: 'Все учимся, так что не стесняйся.' },
          { value: 'casual', label: 'Играю для себя', badge: 'играем для себя', say: 'Играем для себя, без напряга.' },
          { value: 'confident', label: 'Играю уверенно', badge: 'уверенный уровень', say: 'Если что, научим.' },
          { value: 'any', label: 'Любой', badge: 'любой уровень', say: 'Уровень любой, если что, научим.' }
        ]
      },
      {
        key: 'bring',
        label: 'Что взять?',
        type: 'text',
        placeholder: 'Например: ракетки дадут на месте, нужна спортивная обувь',
        badge: '🎒 {value}'
      }
    ]
  },
  {
    key: 'learn',
    wishPhrase: 'на экскурсию',
    order: 60,
    emoji: '🧭',
    name: 'Просвещение',
    category: 'learn',
    title: 'Экскурсия: {куда}',
    fallbackTitle: 'Экскурсия с гидом',
    description: 'Идём узнавать новое: интересное место или производство изнутри. Рассказывает гид или кто-то из нас, кто в теме.',
    seats: 8,
    durationMinutes: 120,
    placeTypes: ['Музей', 'Достопримечательность', 'Исторический', 'Архитектура'],
    fields: [
      { key: 'spot', token: 'куда', label: 'Куда идём?', type: 'text', placeholder: 'Например: пивоварня, обсерватория, старый город' },
      { key: 'guide', label: 'Кто рассказывает?', type: 'text', placeholder: 'Например: гид музея или я сам(а), работаю там', badge: '🎤 {value}' }
    ]
  },
  {
    key: 'relax',
    wishPhrase: 'в баню или бассейн',
    order: 70,
    emoji: '🧖',
    name: 'Релакс',
    category: 'relax',
    title: '{куда}: собираем компанию',
    fallbackTitle: 'Отдых компанией: баня, бассейн, медитация',
    description: 'Отдыхаем без спешки и разговоров о работе. Каждый платит за себя.',
    seats: 4,
    durationMinutes: 150,
    placeTypes: [],
    paid: true,
    fields: [
      {
        key: 'kind',
        token: 'куда',
        label: 'Куда идём?',
        type: 'select',
        required: true,
        allowCustom: true,
        customLabel: 'Куда именно?',
        options: [
          { value: 'banya', label: 'Баня', emoji: '🧖', badge: '🧖 Баня' },
          { value: 'aqua', label: 'Аквацентр', emoji: '🌊', badge: '🌊 Аквацентр' },
          { value: 'pool', label: 'Бассейн', emoji: '🏊', badge: '🏊 Бассейн' },
          { value: 'meditation', label: 'Медитация', emoji: '🧘', badge: '🧘 Медитация' },
          { value: 'other', label: 'Другое', emoji: '🌿', badge: '🌿' }
        ]
      },
      {
        key: 'bring',
        label: 'Что взять?',
        type: 'text',
        placeholder: 'Например: полотенце, тапочки, шапку для бани',
        badge: '🎒 {value}'
      }
    ]
  },
  {
    key: 'support',
    wishPhrase: 'поныть',
    order: 80,
    emoji: '🫂',
    name: 'Поныть',
    category: 'support',
    title: 'Поныть за чаем',
    description: 'Можно рассказать, что накопилось. Не осуждаем и не даём советов, если не просят. Что сказано здесь, остаётся здесь.',
    seats: 4,
    durationMinutes: 90,
    placeTypes: ['Кафе', 'Кофейня'],
    tags: ['empaths']
  },
  {
    key: 'expo',
    wishPhrase: 'на выставку',
    order: 90,
    emoji: '🖼',
    name: 'Выставка',
    category: 'exhibition',
    title: 'Сходим на выставку',
    description: 'Идём смотреть выставку, потом можно обсудить за кофе.',
    seats: 5,
    durationMinutes: 120,
    placeTypes: ['Музей', 'Галерея']
  },
  {
    key: 'skiing',
    wishPhrase: 'на горнолыжку',
    order: 100,
    emoji: '⛷️',
    name: 'Горнолыжка',
    category: 'sport',
    title: 'Едем на горнолыжку',
    description: 'Собираем компанию покататься на лыжах или сноуборде. Заранее обсудим, на какой склон поедем и как доберёмся.',
    seats: 5,
    durationMinutes: 180,
    placeTypes: ['Горнолыжка'],
    paid: true
  },
  {
    key: 'custom',
    order: 999,
    emoji: '✨',
    name: 'Своя идея',
    placeTypes: []
  }
];
