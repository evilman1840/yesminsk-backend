import { model, Schema } from 'mongoose';
import { learnablePhrase } from './stopWords';
import { replaceLearnedContexts } from './safeContexts';

// Только подтверждённая фраза. Без автора, ссылки на чат или исходного сообщения.
const SafePhrase = model('SafePhrase', new Schema({
  phrase: { type: String, required: true, unique: true, maxlength: 56 }
}, { versionKey: false }));

let refreshing: Promise<void> = Promise.resolve();
export function refreshPhrases() {
  // Чтение, начатое до нажатия кнопки, не должно затереть более новое состояние.
  refreshing = refreshing.catch(() => {}).then(async () => {
    const rows = await SafePhrase.find({}, 'phrase').lean();
    replaceLearnedContexts(rows.map(row => row.phrase).filter(learnablePhrase));
  });
  return refreshing;
}

export function startPhraseDictionary() {
  const load = () => refreshPhrases().catch(() => console.warn('Не удалось обновить словарь модерации'));
  setInterval(load, 60_000).unref();
  return load();
}

export async function savePhrase(phrase: string) {
  if (!learnablePhrase(phrase)) throw new Error('Недопустимое исключение');
  const row = await SafePhrase.findOneAndUpdate({ phrase }, { $setOnInsert: { phrase } },
    { upsert: true, new: true });
  await refreshPhrases();
  return String(row._id);
}

export async function removePhrase(id: string) {
  await SafePhrase.deleteOne({ _id: id });
  await refreshPhrases();
}
