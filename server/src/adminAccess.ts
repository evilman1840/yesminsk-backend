export const adminIds = () =>
  (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter(Boolean);

export const isAdmin = (telegramId?: number) => Boolean(telegramId && adminIds().includes(telegramId));

export function owner() {
  const ids = adminIds();
  const id = Number(process.env.SUPPORT_OWNER_ID || (ids.length === 1 ? ids[0] : 0));
  return Number.isSafeInteger(id) && id > 0 && ids.includes(id) ? id : 0;
}
