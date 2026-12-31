import { Schema, model, Document } from 'mongoose';
import type { Questionnaire } from '../profile/questionnaire';

export type ActivityGoal = 'walk' | 'cafe_bar' | 'expo_cinema' | 'trip_outdoors' | 'boardgames' | 'sport' | 'other';
// Подборки от бота: как часто присылать
export type DigestFrequency = 'daily' | 'weekend' | 'weekly' | 'off';
export const DIGEST_FREQUENCIES: DigestFrequency[] = ['daily', 'weekend', 'weekly', 'off'];
export type GoesWith = 'solo' | 'couple' | 'friends' | 'kids';
export const GOES_WITH: GoesWith[] = ['solo', 'couple', 'friends', 'kids'];
export const ACTIVITY_GOALS: ActivityGoal[] = ['walk', 'cafe_bar', 'expo_cinema', 'trip_outdoors', 'boardgames', 'sport', 'other'];
export type Gender = 'male' | 'female' | 'not_specified';
export type PreferredGender = 'all' | 'male' | 'female';

export type CasualPace = 'chat_first' | 'coffee_first' | 'direct';
export const CASUAL_PACES: CasualPace[] = ['chat_first', 'coffee_first', 'direct'];

type LiveStatus = { want: string; offer: string; expiresAt: Date };

export interface IAnyaPlaster {
  plasterPhrase: string;
  phraseAlternates: string[];
  vibe: {
    title: string;
    body: string;
    traits: string[];
    ticketStamp: string;
    visible?: boolean;
  };
  unmasked: {
    include: boolean;
    title: string;
    facet1Label: string;
    facet1Text: string;
    facet2Label: string;
    facet2Text: string;
    warmTruth: string;
    visible?: boolean;
  };
  key: {
    title: string;
    body: string;
    starterTip: string;
    illustrationTheme: string;
    visible?: boolean;
  };
  seriousFacet?: string;
  casualFacet?: string;
  source: 'auto_seed' | 'auto_live' | 'interview';
  hiddenByOwner?: boolean;
  interviewCompletedAt?: Date;
  generatedAt?: Date;
  updatedAt?: Date;
}

export interface IAnyaWeeklyPlan {
  when: 'today' | 'tomorrow' | 'weekend' | 'dates' | 'unsure';
  customDates?: string[];
  timeSlots?: Array<'morning' | 'day' | 'evening' | 'night'>;
  mood?: 'coffee' | 'walk' | 'games' | 'people' | 'anything';
  comfort?: 'duo' | 'small' | 'big' | 'meet_at_door';
  wishId?: string;
  seenEventIds?: string[];
  notifyWhenFound?: boolean;
  lastBotNotifyAt?: Date;
  notifiedAt?: Date;
  notifiedEventId?: string;
  updatedAt: Date;
  nextAskAt: Date;
}

export interface IUser extends Document {
  language?: 'ru' | 'be';
  telegramId: number;
  username?: string;
  firstName: string;
  lastName?: string;
  avatarUrl: string;
  photos?: string[]; // ещё до 5 фото в анкете (file_id в Telegram)
  bio: string;
  analyticsId?: string;
  plusPreview?: {
    level?: 'plus' | 'club'; until?: Date; material?: 'cotton' | 'linen' | 'tram' | 'kraft';
    badge?: boolean; hidden?: boolean; requested?: boolean; interest?: boolean;
    boostAt?: Date; boostUntil?: Date; boostViews?: number;
  };
  plusRehearsal?: {
    variant: 'a' | 'b';
    stratum: 'minsk_new' | 'minsk_returning' | 'other_new' | 'other_returning';
    assignedAt: Date;
    newConnectionAt?: Date;
    newDialogAt?: Date;
  };
  questionnaire?: Questionnaire;
  profileInviteSeenVersion?: number;
  age: number;
  ageConfirmed?: boolean; // человек сам указал возраст (по умолчанию стоит 25)
  skipped?: { telegramId: number; until: Date }[]; // «Пропустить» свайпом: не показываем до until
  gameNotify?: boolean;   // «Позови меня, когда кто-то захочет сыграть»
  gameNotifiedAt?: Date;  // когда бот последний раз звал в игры (не чаще раза в сутки)
  canMessage?: boolean;   // бот может писать: человек нажал «Старт» в боте или разрешил сообщения
  botBlockedAt?: Date;    // сообщение не дошло: не разрешал писать или заблокировал бота
  profileCompleted?: boolean; // сам указал возраст и интересы — только тогда анкету видят другие
  gender: Gender;
  preferredGender: PreferredGender;
  preferredAgeRange: {
    min: number;
    max: number;
  };
  openToSerious?: boolean;   // приватная отметка «❤️ Серьёзные отношения» (видят только те, у кого тоже true)
  openToCasual?: boolean;    // приватная отметка «🔥 Близость без обязательств» (только в чате при совпадении у обоих)
  casualPace?: CasualPace;   // выбранный темп для близости без обязательств
  photoOnly?: boolean;       // «Только с теми, у кого есть фото»: видим друг друга только с людьми, у кого есть главное фото
  hasFacePhoto?: boolean;    // старый результат, проверка лиц отключена
  faceCheckedFor?: string;   // устаревшее поле, не использовать для подбора
  goal: ActivityGoal;      // главная цель (первая из выбранных)
  goals: ActivityGoal[];   // все цели «Что тебе интересно?»
  customGoal?: string;     // своя идея, когда среди целей есть 'other'
  goesWith?: GoesWith;     // «Обычно хожу»: один, парой, компанией, с детьми
  digest?: DigestFrequency; // подборки от бота; не выбрано — «на выходные»
  // «Сходки рядом» (nearbyInvite.ts): бот зовёт, когда недалеко создали сходку. Не задано — включено, до 3 в день, мой район + 1,5 км
  nearbyNotify?: boolean;
  nearbyPerDay?: number;    // 1 / 3 / 5, 0 — сколько угодно
  nearbyRadiusKm?: number;  // -1 — мой район (по умолчанию), 1 / 3 / 5, 0 — весь Минск
  isEmpath?: boolean;      // «🫶 Эмпат» — человек отметил сам в анкете
  isSupporter?: boolean;   // «🥧 Кормлю ГУЛЯЙ-Печку» — сам отметил после доната (на честном слове) или задонатил звёздами (ставим сами)
  isBuddy?: boolean;       // «🌟 Бадди ГУЛЯЙ!» — волонтёр-помощник проекта (ставится командой /buddy @ник)
  thanksOk?: boolean;      // разрешил сказать спасибо по имени (список /thanks)
  thanksAt?: Date;
  supportLastPromptAt?: Date;
  supportOptedOut?: boolean;
  supportFirstAt?: Date;
  supportFirstDelivered?: boolean;
  supportSecondAt?: Date;
  supportReport?: string;
  ventUntil?: Date;        // «🫂 Хочется поныть» — до этого времени (видят только эмпаты)
  lastDigestAt?: Date;
  locationExact?: {
    type: 'Point';
    coordinates: [number, number]; // [lng, lat]
  };
  locationFuzzy: {
    type: 'Point';
    coordinates: [number, number]; // [lng, lat]
  };
  locationManual?: boolean; // метку на карте человек поставил сам
  frequentCityIds?: string[];
  cityId?: string;          // выбранный город или село Беларуси ('minsk', 'grodno', 'geo:53.6_23.8')
  cityNameBe?: string;
  cityName?: string;        // название города или села ('Минск', 'Гродно', 'д. Коробчицы')
  cityCenter?: [number, number]; // [lng, lat] центра выбранного населённого пункта
  areaName?: string;
  isTourist: boolean;
  hasAgreedToRules: boolean;
  genderConfirmed?: boolean; // пол выбран самим человеком (по умолчанию стоит «Не скажу»)
  legalVersion?: string;    // принятая редакция Пользовательского соглашения и Политики
  termsAcceptedVersion?: string;
  privacyAcceptedVersion?: string;
  legalAcceptedAt?: Date;   // когда принял(а) — доказательство согласия на обработку данных
  isProfileActive: boolean;
  mapHidden?: boolean; // Только метка. Старое isProfileActive=false продолжает скрывать анкету целиком.
  blockedUsers: number[]; // Список telegramId заблокированных пользователей
  liveStatus?: LiveStatus;
  liveStatusSubmissionId?: string;
  liveStatusReview?: LiveStatus & { id: string };
  availableUntil?: Date;  // «⚡ Есть время» — до этого времени
  isGuide: boolean;       // «🧭 Покажу город» — местный, готов показать город туристам
  banHistory?: { at: Date; ban: boolean; reason: string; source: string; evidenceId?: Schema.Types.ObjectId }[];
  isBanned?: boolean;        // забанен модератором
  inviteThanksAtCount?: number; // Последний отмеченный рубеж приглашений
  invitedBy?: number;        // кто позвал в приложение
  savedPlaces?: string[];    // 🔖 места, которые человек хочет посетить
  nudge1SentAt?: Date;       // приветственный толчок: первое сообщение (через сутки)
  nudge2SentAt?: Date;       // второе, последнее (через 4 дня)
  nudgeOptedOut?: boolean;   // нажал «Не сейчас» — больше не пишем
  profileNudgeSentAt?: Date; // разовое напоминание «заполни анкету подробнее»
  usernameNudgeSentAt?: Date; // разовое напоминание «заведи @username»
  recentJoinAttempts?: Date[];
  recentWaveAttempts?: Date[];
  dailyWaveAttempts?: Date[];
  dailyBulkWaveAttempts?: Date[];
  recentMeetupQuestions?: Date[];
  usernameCheckedAt?: Date;   // «Готово, проверь»: username спросили у Bot API (initData в открытом приложении старый)
  // Шторки перед первым 👋: когда впервые показали и когда человек ответил (для /stats)
  waveGate?: { genderShownAt?: Date; genderDoneAt?: Date; usernameShownAt?: Date; usernameDoneAt?: Date; leftAt?: Date };
  hiddenPlaces?: string[];   // места, смахнутые «Неинтересно»
  hiddenEvents?: string[];   // сходки, смахнутые «Неинтересно»
  hiddenByReports?: boolean; // скрыт после 3 жалоб до решения модератора
  noShowCount?: number;      // внутренний рейтинг: сколько раз организаторы отметили «Не пришёл(ла)». Никому не показываем
  photosHidden?: boolean;    // жалоба «неприличное фото»: фото не показываем до решения модератора
  guideAbout?: string;    // что может показать
  // Уведомления о входящих 👋: день (по Минску), сколько написали сразу, сколько ждут вечерней сводки
  waveNotify?: { cityIntroAt?: Date; day?: string; sent?: number; pending?: number; lastQueuedAt?: Date; digestDay?: string };
  waveLimitDays?: string[]; // дни (по Минску, 'YYYY-MM-DD'), когда человек упёрся в дневной лимит 👋 — для /stats
  anyaPlaster?: IAnyaPlaster;
  anyaWeeklyPlan?: IAnyaWeeklyPlan;
  plasterWelcomeSeenAt?: Date;
  boundariesAckAt?: Date;
  lastActiveAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    language: { type: String, enum: ['ru', 'be'], select: false },
    telegramId: { type: Number, required: true, unique: true, index: true },
    username: { type: String, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, trim: true },
    avatarUrl: { type: String, required: true },
    photos: { type: [String], default: undefined },
    bio: { type: String, maxlength: 200, default: '' },
    analyticsId: { type: String, select: false },
    // Internal measurement only. Never grants paid access or appears in a profile.
    // Only the private test endpoints may read this. Hiding survives expiry and revocation.
    plusPreview: { type: new Schema({
      level: { type: String, enum: ['plus', 'club'] }, until: Date,
      material: { type: String, enum: ['cotton', 'linen', 'tram', 'kraft'] },
      badge: Boolean, hidden: Boolean, requested: Boolean, interest: Boolean,
      boostAt: Date, boostUntil: Date, boostViews: Number
    }, { _id: false }), select: false, default: undefined },
    plusRehearsal: {
      type: new Schema({
        variant: { type: String, enum: ['a','b'], required: true },
        stratum: { type: String, enum: ['minsk_new','minsk_returning','other_new','other_returning'], required: true },
        assignedAt: { type: Date, required: true },
        newConnectionAt: Date,
        newDialogAt: Date
      }, { _id: false }),
      select: false,
      default: undefined
    },
    questionnaire: { type: Schema.Types.Mixed, default: undefined },
    profileInviteSeenVersion: { type: Number },
    age: { type: Number, default: 25, min: 18, max: 99, validate: Number.isInteger },
    ageConfirmed: { type: Boolean },
    profileCompleted: { type: Boolean, index: true },
    gameNotify: { type: Boolean, index: { sparse: true } },
    gameNotifiedAt: { type: Date },
    canMessage: { type: Boolean },
    botBlockedAt: { type: Date },
    skipped: { type: [{ telegramId: Number, until: Date, _id: false }], default: undefined }, // в приложении — только 18+ (проверка при сохранении анкеты)
    gender: {
      type: String,
      enum: ['male', 'female', 'not_specified'],
      default: 'not_specified'
    },
    preferredGender: {
      type: String,
      enum: ['all', 'male', 'female'],
      default: 'all'
    },
    preferredAgeRange: {
      min: { type: Number, default: 18, min: 16 },
      max: { type: Number, default: 99, max: 99 }
    },
    openToSerious: { type: Boolean, default: false },
    openToCasual: { type: Boolean, default: false },
    casualPace: { type: String, enum: CASUAL_PACES, default: 'chat_first' },
    goal: {
      type: String,
      enum: ACTIVITY_GOALS,
      default: 'walk',
      required: true
    },
    goals: { type: [{ type: String, enum: ACTIVITY_GOALS }], default: undefined },
    customGoal: { type: String, trim: true, maxlength: 30, default: '' },
    goesWith: { type: String, enum: GOES_WITH },
    digest: { type: String, enum: DIGEST_FREQUENCIES },
    nearbyNotify: { type: Boolean },
    nearbyPerDay: { type: Number },
    nearbyRadiusKm: { type: Number },
    isEmpath: { type: Boolean, default: false },
    isSupporter: { type: Boolean },
    isBuddy: { type: Boolean },
    thanksOk: { type: Boolean },
    thanksAt: { type: Date },
    supportLastPromptAt: Date,
    supportOptedOut: Boolean,
    supportFirstAt: Date,
    supportFirstDelivered: Boolean,
    supportSecondAt: Date,
    supportReport: String,
    ventUntil: { type: Date },
    lastDigestAt: { type: Date },
    locationExact: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number] }
    },
    locationFuzzy: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], required: true }
    },
    locationManual: { type: Boolean, default: false },
    frequentCityIds: { type: [String], default: undefined },
    cityId: { type: String, trim: true, index: { sparse: true } },
    cityName: { type: String, trim: true },
    cityNameBe: { type: String, trim: true, maxlength: 60, select: false },
    cityCenter: { type: [Number], default: undefined },
    areaName: { type: String, default: 'Минск' },
    isTourist: { type: Boolean, default: false },
    hasAgreedToRules: { type: Boolean, default: false },
    genderConfirmed: { type: Boolean, default: false },
    legalVersion: { type: String },
    termsAcceptedVersion: String,
    privacyAcceptedVersion: String,
    legalAcceptedAt: { type: Date },
    isProfileActive: { type: Boolean, default: true },
    mapHidden: { type: Boolean, default: false },
    blockedUsers: { type: [Number], default: [] },
    availableUntil: { type: Date },
    liveStatus: { type: new Schema({ want: String, offer: String, expiresAt: Date }, { _id: false }), default: undefined },
    liveStatusSubmissionId: { type: String, select: false },
    liveStatusReview: {
      type: new Schema({ id: String, want: String, offer: String, expiresAt: Date }, { _id: false }),
      select: false,
      default: undefined
    },
    isGuide: { type: Boolean, default: false },
    isBanned: { type: Boolean, default: false },
    banHistory: {
      type: [new Schema({
        at: { type: Date, required: true },
        ban: { type: Boolean, required: true },
        reason: { type: String, required: true, maxlength: 240 },
        source: { type: String, required: true },
        evidenceId: Schema.Types.ObjectId
      }, { _id: false })],
      default: undefined,
      select: false
    },
    inviteThanksAtCount: { type: Number, select: false },
    invitedBy: { type: Number },
    savedPlaces: { type: [String], default: [] },
    nudge1SentAt: { type: Date },
    nudge2SentAt: { type: Date },
    nudgeOptedOut: { type: Boolean },
    profileNudgeSentAt: { type: Date },
    usernameNudgeSentAt: { type: Date },
    recentJoinAttempts: { type: [Date], default: undefined, select: false },
    recentWaveAttempts: { type: [Date], default: undefined, select: false },
    dailyWaveAttempts: { type: [Date], default: undefined, select: false },
    dailyBulkWaveAttempts: { type: [Date], default: undefined, select: false },
    recentMeetupQuestions: { type: [Date], default: undefined, select: false },
    usernameCheckedAt: { type: Date },
    waveGate: {
      genderShownAt: { type: Date },
      genderDoneAt: { type: Date },
      usernameShownAt: { type: Date },
      usernameDoneAt: { type: Date },
      leftAt: { type: Date }
    },
    hiddenPlaces: { type: [String], default: [] },
    hiddenEvents: { type: [String], default: [] },
    hiddenByReports: { type: Boolean, default: false },
    noShowCount: { type: Number, default: 0 },
    photosHidden: { type: Boolean, default: false },
    photoOnly: { type: Boolean },
    hasFacePhoto: { type: Boolean },
    faceCheckedFor: { type: String },
    guideAbout: { type: String, maxlength: 140, default: '' },
    waveLimitDays: { type: [String], default: undefined },
    waveNotify: {
      cityIntroAt: { type: Date },
      day: { type: String },
      sent: { type: Number },
      pending: { type: Number },
      lastQueuedAt: { type: Date },
      digestDay: { type: String }
    },
    anyaPlaster: {
      type: new Schema(
        {
          plasterPhrase: { type: String, default: '' },
          phraseAlternates: { type: [String], default: [] },
          vibe: {
            title: { type: String, default: '' },
            body: { type: String, default: '' },
            traits: { type: [String], default: [] },
            ticketStamp: { type: String, default: '' },
            visible: { type: Boolean, default: true }
          },
          unmasked: {
            include: { type: Boolean, default: false },
            title: { type: String, default: '' },
            facet1Label: { type: String, default: '' },
            facet1Text: { type: String, default: '' },
            facet2Label: { type: String, default: '' },
            facet2Text: { type: String, default: '' },
            warmTruth: { type: String, default: '' },
            visible: { type: Boolean, default: true }
          },
          key: {
            title: { type: String, default: '' },
            body: { type: String, default: '' },
            starterTip: { type: String, default: '' },
            illustrationTheme: { type: String, default: 'coffee_window' },
            visible: { type: Boolean, default: true }
          },
          seriousFacet: { type: String, default: '' },
          casualFacet: { type: String, default: '', select: false },
          source: { type: String, enum: ['auto_seed', 'auto_live', 'interview'], default: 'auto_seed' },
          hiddenByOwner: { type: Boolean, default: false },
          interviewCompletedAt: { type: Date },
          generatedAt: { type: Date },
          updatedAt: { type: Date }
        },
        { _id: false }
      ),
      default: undefined
    },
    anyaWeeklyPlan: {
      type: new Schema(
        {
          when: { type: String, enum: ['today', 'tomorrow', 'weekend', 'dates', 'unsure'], required: true },
          customDates: { type: [String], default: undefined },
          timeSlots: {
            type: [{ type: String, enum: ['morning', 'day', 'evening', 'night'] }],
            default: undefined
          },
          mood: { type: String, enum: ['coffee', 'walk', 'games', 'people', 'anything'] },
          comfort: { type: String, enum: ['duo', 'small', 'big', 'meet_at_door'] },
          wishId: { type: String },
          seenEventIds: { type: [String], default: undefined },
          notifyWhenFound: { type: Boolean, default: false },
          lastBotNotifyAt: { type: Date },
          notifiedAt: { type: Date },
          notifiedEventId: { type: String },
          updatedAt: { type: Date, required: true },
          nextAskAt: { type: Date, required: true }
        },
        { _id: false }
      ),
      default: undefined
    },
    plasterWelcomeSeenAt: { type: Date },
    boundariesAckAt: { type: Date },
    lastActiveAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

// Пространственный 2dsphere-индекс для гео-запросов
UserSchema.index({ locationFuzzy: '2dsphere' });
UserSchema.index({ blockedUsers: 1 });
// Проверка «это фото из анкеты?» и лента людей без перебора всей коллекции
UserSchema.index({ photos: 1 });
UserSchema.index({ lastActiveAt: -1 });
UserSchema.index({ savedPlaces: 1 });

export const User = model<IUser>('User', UserSchema);
