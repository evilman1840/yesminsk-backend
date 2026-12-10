import { Schema, model } from 'mongoose';

// После удаления анкеты сохраняется только Telegram ID, необходимый для блокировки.
export const DeletedAccountBan = model('DeletedAccountBan', new Schema<{ _id: number }>({
  _id: { type: Number, required: true }
}, { versionKey: false }));
