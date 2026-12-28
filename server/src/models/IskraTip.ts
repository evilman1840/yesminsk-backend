import { Schema, model, Document } from 'mongoose';

export type IskraPose = 'wave' | 'explain' | 'wink' | 'idle';
export type IskraAction =
  | 'open_chat'
  | 'open_waves'
  | 'open_questionnaire'
  | 'open_filters'
  | 'open_events'
  | 'open_people'
  | 'open_games'
  | 'open_profile'
  | 'open_wishes'
  | 'open_places'
  | 'open_share';

export interface IIskraTip extends Document {
  telegramId: number;
  pose: IskraPose;
  text: string;
  ctaLabel: string;
  action: IskraAction;
  targetId?: string;
  source: 'sonnet' | 'fallback';
  generatedByAi?: boolean;
  refreshDay: string;    // YYYY-MM-DD (UTC) для дневного лимита «Ещё совет»
  refreshCount: number;  // сколько раз сегодня обновляли совет
  shownActionsToday?: IskraAction[]; // какие темы уже показывали сегодня (в порядке от старых к свежим)
  recentTargetIds?: string[];        // последние предложенные люди/сходки (чтобы не повторять одного и того же каждый день)
  generatedAt: Date;
  expiresAt: Date;
}

const IskraTipSchema = new Schema<IIskraTip>(
  {
    telegramId: { type: Number, required: true, unique: true, index: true },
    pose: { type: String, enum: ['wave', 'explain', 'wink', 'idle'], required: true },
    text: { type: String, required: true, maxlength: 260 },
    ctaLabel: { type: String, default: '', maxlength: 48 },
    action: {
      type: String,
      enum: [
        'open_chat',
        'open_waves',
        'open_questionnaire',
        'open_filters',
        'open_events',
        'open_people',
        'open_games',
        'open_profile',
        'open_wishes',
        'open_places',
        'open_share'
      ],
      required: true
    },
    targetId: { type: String, maxlength: 80 },
    source: { type: String, enum: ['sonnet', 'fallback'], required: true },
    generatedByAi: Boolean,
    refreshDay: { type: String, required: true, maxlength: 16 },
    refreshCount: { type: Number, required: true, default: 0 },
    shownActionsToday: { type: [String], default: [] },
    recentTargetIds: { type: [String], default: [] },
    generatedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: false }
);

// Автоудаление просроченного кэша (18 часов)
IskraTipSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IskraTip = model<IIskraTip>('IskraTip', IskraTipSchema);
