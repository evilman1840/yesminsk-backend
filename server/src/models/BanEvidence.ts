import { Schema, model } from 'mongoose';

// Текст не входит в профиль или журнал действий. Доступ только через обращение владельца.
export const BanEvidence = model('BanEvidence', new Schema({
  account: { type: Schema.Types.ObjectId, required: true, index: true },
  words: { type: [String], required: true },
  text: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { versionKey: false }));
