import { owner } from '../adminAccess';

// Private rollout. Trust only the authenticated Telegram identity or the bot recipient.
export function canUseBelarusian(id?: number): boolean {
  return !!id && id === owner();
}

export function languageSettings(id: number, stored?: string) {
  const languageAvailable = canUseBelarusian(id);
  return { languageAvailable, language: languageAvailable && stored === 'be' ? 'be' : 'ru' };
}
