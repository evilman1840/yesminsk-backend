import { Schema, model, Types } from 'mongoose';

export interface IMeetupChatRead {
  eventId: Types.ObjectId;
  userId: number;
  readAt?: Date;
  notifiedAt?: Date;
  expiresAt: Date;
}

const schema = new Schema<IMeetupChatRead>({
  eventId: { type: Schema.Types.ObjectId, required: true },
  userId: { type: Number, required: true },
  readAt: { type: Date },
  notifiedAt: { type: Date },
  expiresAt: { type: Date, required: true }
});

schema.index({ eventId: 1, userId: 1 }, { unique: true });
schema.index({ userId: 1, expiresAt: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const MeetupChatRead = model<IMeetupChatRead>('MeetupChatRead', schema);
