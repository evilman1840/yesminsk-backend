import { Schema, model, Document, Types } from 'mongoose';

/**
 * «Хочу сходить»: желание без обязательств («хочу в кино на выходных»).
 * Когда набирается несколько похожих, бот сводит их в группу и предлагает собрать сходку
 */

export const WISH_WINDOWS = ['today', 'tomorrow', 'weekend', 'week'] as const;
export type WishWindow = (typeof WISH_WINDOWS)[number];
export const WISH_COMFORTS = ['duo', 'small', 'big', 'meet_at_door'] as const;
export type WishComfort = (typeof WISH_COMFORTS)[number];
export const WISH_STATUSES = ['active', 'matched', 'fulfilled', 'expired', 'cancelled'] as const;
export type WishStatus = (typeof WISH_STATUSES)[number];

// Что ждёт отправки ботом (днём, с учётом «не больше одного сообщения о совпадении в день»)
export type WishPending = 'match' | 'built' | 'proposal' | 'askplace' | null;

export interface IWish extends Document {
  telegramId: number;
  kind: string;          // ключ шаблона: coffee, cinema, sport…
  sport?: string;        // для «Поиграем?»: tabletennis, squash…
  timeWindow: WishWindow;
  windowStart: Date;
  windowEnd: Date;
  placeId?: string;      // пусто — где угодно
  comfort?: WishComfort; // как комфортнее (из еженедельной карточки Ани)
  status: WishStatus;
  source: 'app' | 'link'; // из приложения или по ссылке из поста
  groupId?: Types.ObjectId;
  matchedAt?: Date;
  meetupId?: string;
  pending?: WishPending;
  notifiedAt?: Date;     // когда бот последний раз писал о совпадении
  notifyNewSince?: Date;
  notifyNewAttemptAt?: Date;
  notifyNewSentAt?: Date;
  openedMeetupIds?: string[];
  createdAt: Date;
}

const WishSchema = new Schema<IWish>(
  {
    telegramId: { type: Number, required: true, index: true },
    kind: { type: String, required: true },
    sport: { type: String },
    timeWindow: { type: String, enum: WISH_WINDOWS, required: true },
    windowStart: { type: Date, required: true },
    windowEnd: { type: Date, required: true, index: true },
    placeId: { type: String },
    comfort: { type: String, enum: WISH_COMFORTS },
    status: { type: String, enum: WISH_STATUSES, default: 'active', index: true },
    source: { type: String, enum: ['app', 'link'], default: 'app' },
    groupId: { type: Schema.Types.ObjectId, index: true },
    matchedAt: { type: Date },
    meetupId: { type: String },
    pending: { type: String, enum: ['match', 'built', 'proposal', 'askplace', null], default: null },
    notifiedAt: { type: Date },
    notifyNewSince: { type: Date },
    notifyNewAttemptAt: { type: Date },
    notifyNewSentAt: { type: Date },
    openedMeetupIds: { type: [String], default: undefined }
  },
  { timestamps: true }
);

WishSchema.index({ _id: 1, notifyNewSince: 1 }, { partialFilterExpression: { notifyNewSince: { $exists: true } } });
export const Wish = model<IWish>('Wish', WishSchema);

// Группа совпавших желаний: общее окно времени и место (если кто-то указал)
export interface IWishGroup extends Document {
  kind: string;
  sport?: string;
  placeId?: string;
  windowStart: Date;
  windowEnd: Date;
  status: 'open' | 'fulfilled' | 'expired';
  meetupId?: string;
  reminderSentAt?: Date;
  // Предложение бота: место и 2–3 варианта времени; на какое время первым наберётся 3 «Пойду» — та сходка и создаётся
  proposal?: {
    options: { at: Date; yes: number[]; by?: number }[]; // by — время предложил человек из группы, а не бот
    placeId?: string;
    placeName: string;
    coords: [number, number]; // [lat, lng]
    note?: string;
    canSuggestPlace?: boolean; // пока стоит «в центре (место выберем вместе)» — участники могут предложить конкретное место
    no: number[]; // «Не смогу» ни в один вариант
    createdAt: Date;
    remindedAt?: Date;  // молчащим напомнили
    soloAskedAt?: Date; // единственного «Пойду» спросили, опубликовать ли сходку
    timeAsk?: Record<string, Date>; // «Предложить своё время»: кого ждём с ответом (id → когда спросили)
    notify?: number[];              // новые варианты от людей — разослать остальным днём
  };
  proposalRounds?: number; // сколько раз предлагали новое время, потому что прежние варианты прошли
  noPlaceNotifiedAt?: Date; // автору уже написали, что нет подходящего места
  askPlaceAt?: Date;        // места нет — спросили группу, ждём ссылку
  createdAt: Date;
}

const WishGroupSchema = new Schema<IWishGroup>(
  {
    kind: { type: String, required: true },
    sport: { type: String },
    placeId: { type: String },
    windowStart: { type: Date, required: true },
    windowEnd: { type: Date, required: true },
    status: { type: String, enum: ['open', 'fulfilled', 'expired'], default: 'open', index: true },
    meetupId: { type: String },
    reminderSentAt: { type: Date },
    proposal: { type: Schema.Types.Mixed },
    noPlaceNotifiedAt: { type: Date },
    askPlaceAt: { type: Date },
    proposalRounds: { type: Number, default: 0 }
  },
  { timestamps: true }
);

export const WishGroup = model<IWishGroup>('WishGroup', WishGroupSchema);
