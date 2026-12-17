import { Schema, model, Types } from 'mongoose';

export type AnyaVibeChoice = 'friends' | 'more' | 'unsure';

export interface IDirectChatNoteAnswer {
  userId: number;
  choice: 0 | 1;
  answeredAt: Date;
}

export interface IDirectChatNoteCard {
  question: string;
  options: [string, string];
  hookSame: string;
  hookDiff: string;
  meetupHint?: string;
  isRomantic?: boolean;
}

export interface IDirectChatNoteRound extends IDirectChatNoteCard {
  answers: IDirectChatNoteAnswer[];
}

export interface IDirectChatVibeAnswer {
  userId: number;
  answer: AnyaVibeChoice;
  answeredAt: Date;
}

export interface IDirectChatNote {
  _id: Types.ObjectId;
  pairKey: string;
  userA: number;
  userB: number;
  introNote: string;
  rounds: IDirectChatNoteRound[];
  romanticRound?: IDirectChatNoteCard;
  activeRound: number;
  vibeEligible: boolean;
  vibeAnswers: IDirectChatVibeAnswer[];
  romanticUnlocked?: boolean;
  followUpGenerated?: boolean;
  source: 'sonnet' | 'fallback';
  lastActionBy?: number;
  lastActionAt?: Date;
  lastActionKind?: 'answer' | 'reveal' | 'next_round';
  lastNotifiedAt?: Date;
  lastNotifiedTo?: number;
  createdAt: Date;
  expiresAt: Date;
}

const cardFields = {
  question: { type: String, required: true, maxlength: 240 },
  options: { type: [String], required: true },
  hookSame: { type: String, required: true, maxlength: 220 },
  hookDiff: { type: String, required: true, maxlength: 220 },
  meetupHint: { type: String, maxlength: 200 },
  isRomantic: { type: Boolean, default: false }
};

const roundSchema = new Schema<IDirectChatNoteRound>(
  {
    ...cardFields,
    answers: {
      type: [
        {
          userId: { type: Number, required: true },
          choice: { type: Number, enum: [0, 1], required: true },
          answeredAt: { type: Date, required: true }
        }
      ],
      default: []
    }
  },
  { _id: false }
);

const romanticCardSchema = new Schema<IDirectChatNoteCard>(cardFields, { _id: false });

const schema = new Schema<IDirectChatNote>({
  pairKey: { type: String, required: true, unique: true },
  userA: { type: Number, required: true },
  userB: { type: Number, required: true },
  introNote: { type: String, required: true, maxlength: 260 },
  rounds: { type: [roundSchema], required: true, default: [] },
  romanticRound: { type: romanticCardSchema, default: undefined },
  activeRound: { type: Number, required: true, default: 0, min: 0, max: 2 },
  vibeEligible: { type: Boolean, required: true, default: false },
  vibeAnswers: {
    type: [
      {
        userId: { type: Number, required: true },
        answer: { type: String, enum: ['friends', 'more', 'unsure'], required: true },
        answeredAt: { type: Date, required: true }
      }
    ],
    default: []
  },
  romanticUnlocked: { type: Boolean, default: false },
  followUpGenerated: { type: Boolean, default: undefined },
  source: { type: String, enum: ['sonnet', 'fallback'], required: true, default: 'fallback' },
  lastActionBy: { type: Number },
  lastActionAt: { type: Date },
  lastActionKind: { type: String, enum: ['answer', 'reveal', 'next_round'] },
  lastNotifiedAt: { type: Date },
  lastNotifiedTo: { type: Number },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true }
});

schema.index({ userA: 1, expiresAt: 1 });
schema.index({ userB: 1, expiresAt: 1 });
schema.index({ createdAt: -1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const DirectChatNote = model<IDirectChatNote>('DirectChatNote', schema);
