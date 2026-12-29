import { owner, isAdmin } from '../adminAccess';
import type { Db } from 'mongodb';

// A single private rollout slot, independent of all staff and support roles.
// Never resolve a username at sign-in or accept a preview flag from the client.
let reviewer = 0;
export async function refreshLanguagePreview(db: Db) {
  try {
    const slots = db.collection<{ _id: string; telegramId: number; loadedRelease?: string }>('belarusian_preview');
    const slot = await slots.findOne({ _id: 'reviewer' });
    const id = slot?.telegramId;
    reviewer = id && Number.isSafeInteger(id) && id > 0 && !isAdmin(id) ? id : 0;
    // Private acknowledgement of this deployment. No identity in health responses or logs.
    const release = process.env.RENDER_GIT_COMMIT?.slice(0, 12);
    if (reviewer && release && slot?.loadedRelease !== release) {
      await slots.updateOne({ _id: 'reviewer', telegramId: reviewer }, { $set: { loadedRelease: release } });
    }
  } catch {
    reviewer = 0;
    console.warn('Не удалось загрузить доступ к тесту языка');
  }
}

export function canUseBelarusian(id?: number): boolean {
  return !!id && (id === owner() || id === reviewer);
}

export function languageSettings(id: number, stored?: string) {
  const languageAvailable = canUseBelarusian(id);
  const wantsBe = stored === 'be' || (stored == null && id === reviewer);
  return { languageAvailable, language: languageAvailable && wantsBe ? 'be' : 'ru' };
}
