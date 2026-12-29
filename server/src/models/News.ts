import { Schema, model, Document } from 'mongoose';

// Пост в «Новостях проекта». Автор пишет его боту командой /news (можно с фото или альбомом)
export const destinations = ['contact', 'feed', 'events', 'places', 'news'] as const;
export interface INews extends Document {
  be?: { text: string; title?: string; summary?: string };
  text: string;
  photos: string[];       // file_id фотографий в Telegram
  mediaGroupId?: string;  // альбом: несколько фото приходят отдельными сообщениями
  isPublished: boolean;   // альбом публикуется, когда пришла подпись с /news
  announcement?: { target: typeof destinations[number]; title: string; summary: string; until: Date };
  createdAt: Date;
  updatedAt: Date;
}

const NewsSchema = new Schema<INews>(
  {
    be: { type: new Schema({
      text: { type: String, required: true, maxlength: 4000 },
      title: { type: String, maxlength: 90 },
      summary: { type: String, maxlength: 220 }
    }, { _id: false }), default: undefined },
    text: { type: String, default: '', maxlength: 4000 },
    photos: { type: [String], default: [] },
    mediaGroupId: { type: String, index: true },
    announcement: { type: new Schema({
      target: {type:String, enum:destinations, required:true},
      title: {type:String, maxlength:90, required:true},
      summary: {type:String, maxlength:220, required:true},
      until: {type:Date,required:true}
    }, {_id:false}), default:undefined },
    isPublished: { type: Boolean, default: false, index: true }
  },
  { timestamps: true }
);

export const News = model<INews>('News', NewsSchema);
