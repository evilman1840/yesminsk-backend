import sharp from 'sharp';
import { avatarBytes } from './avatars';
import { hasVisiblePhoto, theirPreferencesAllow } from './preferences';
import { limited } from './utils/telegramFile';

type Profile = {
  telegramId?: number;
  avatarUrl?: string;
  photosHidden?: boolean;
  photoOnly?: boolean;
  gender?: string;
  age?: number;
};

const MAX_BYTES = 2 * 1024 * 1024;
const pending = new Map<string, Promise<boolean>>();

// Разрешены только адреса фотографий Telegram, включая каждый переход на CDN.
function telegramPhoto(url: URL) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (url.hostname === 't.me') return url.pathname.startsWith('/i/userpic/');
  return /^cdn[0-9]+\.telegram-cdn\.org$/.test(url.hostname) && url.pathname.startsWith('/file/');
}

async function downloadPhoto(address: string) {
  let url = new URL(address);
  const signal = AbortSignal.timeout(3000);
  for (let step = 0; step <= 2 && telegramPhoto(url); step++) {
    const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
      await response.body?.cancel();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) return;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }
}

async function checkImage(id: number, address: string): Promise<boolean> {
  let bytes: Buffer | null | undefined;
  if (address.startsWith('avatar:')) {
    bytes = await avatarBytes(id, address.slice(7));
  } else if (address.startsWith('data:')) {
    const match = address.match(/^data:image\/(?:jpeg|png|webp);base64,(.+)$/s);
    if (match) bytes = Buffer.from(match[1], 'base64');
  } else {
    bytes = await downloadPhoto(address);
  }
  if (!bytes?.length || bytes.length > MAX_BYTES) return false;
  const input = bytes;
  // Не передаём SVG и документы декодеру. Проверяем размер и декодирование, без анализа лиц.
  if (!(input[0] === 0xff && input[1] === 0xd8) && !input.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    && !(input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP')) return false;
  return limited(async () => {
    const image = sharp(input, { limitInputPixels: 16_000_000 });
    const { width, height } = await image.metadata();
    if (width <= 2 || height <= 2) return false;
    await image.resize(8, 8).raw().toBuffer();
    return true;
  });
}

// Одновременные запросы карты, ленты и счётчика делят проверку. После неё результат не сохраняем.
export async function availablePhoto(user?: Profile | null): Promise<boolean> {
  if (!user?.telegramId || !user.avatarUrl || !hasVisiblePhoto(user)) return false;
  const key = user.telegramId + ':' + user.avatarUrl;
  const existing = pending.get(key);
  if (existing) return existing;
  if (pending.size >= 32) return false;
  const check = checkImage(user.telegramId, user.avatarUrl)
    .catch(() => false)
    .finally(() => pending.delete(key));
  pending.set(key, check);
  return check;
}

// Для выдачи проверяем смотрящего один раз. Фотографии кандидатов проверяет клиент при показе.
export async function discoveryPreferences(me?: Profile | null) {
  return theirPreferencesAllow({
    gender: me?.gender, age: me?.age, photoOnly: me?.photoOnly, hasProfilePhoto: await availablePhoto(me)
  });
}

// Прямая ссылка и первый привет: учитываем обе настройки, не раскрывая причину отказа.
export async function photoAccessAllowed(me: Profile | null, target: Profile) {
  if (me?.telegramId && me.telegramId === target.telegramId) return true;
  if (target.photoOnly && !(await availablePhoto(me))) return false;
  return !me?.photoOnly || availablePhoto(target);
}
