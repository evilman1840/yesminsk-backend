import { telegramFetch } from './i18n/telegram';
import { Express, Response } from 'express';
import mongoose, { Schema, model } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Place, PlaceTip, matchPlaceType, PLACE_TYPES, PLACE_MOODS, PlaceMood } from './models/Place';
import { User } from './models/User';
import { WishGroup } from './models/Wish';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { geocode, placeFromYandexLink, isYandexMapsLink, startPlacePhotos, MAX_PLACE_PHOTOS } from './places';
import { sendWithButtons } from './wishes';
import { isAdmin, adminIds } from './news';
import { SUGGEST_TEXTS as T } from './texts';
import { checkStopWords, checkProfanity } from './stopWords';
import { reportStopWords, BANNED_ERROR } from './moderation';
import { isMinskUser } from './utils/userLocation';
import { calculateDistanceMeters } from './utils/geoUtils';
import { inBelarusBounds } from './data/belarusCities';

/**
 * Люди предлагают места: ссылкой из Яндекс Карт или названием с адресом.
 * Автор получает карточку «✅ Добавить в Места / ❌ Нет», автор места — спасибо
 */

interface IPlaceSuggestion {
  telegramId: number;
  name: string;
  address: string;
  mapUrl: string;
  coords: [number, number]; // [lat, lng]
  category: string;         // тип: выбирает человек, или понятен из контекста (кофе → «Кофейня»)
  description: string;      // одна фраза, может дописать автор
  context: string;          // откуда: «Для группы … на кофе»
  status: 'pending' | 'approved' | 'rejected';
  placeId?: string;
  createdAt: Date;
}

export const PlaceSuggestion = model<IPlaceSuggestion>(
  'PlaceSuggestion',
  new Schema<IPlaceSuggestion>({
    telegramId: { type: Number, required: true },
    name: { type: String, required: true, maxlength: 80 },
    address: { type: String, default: '' },
    mapUrl: { type: String, default: '' },
    coords: { type: [Number], required: true },
    category: { type: String, default: '' },
    description: { type: String, default: '', maxlength: 300 },
    context: { type: String, default: '' },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    placeId: { type: String },
    createdAt: { type: Date, default: Date.now }
  })
);

const MAX_PER_DAY = 10;
const MINSK_CENTER_LAT = 53.9045;
const MINSK_CENTER_LNG = 27.5615;
const MINSK_RADIUS_M = 25_000;
const DUPLICATE_PLACE_RADIUS_M = 5_000;

const normPlaceName = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

async function findNearbyExistingPlace(name: string, coords: [number, number]) {
  const target = normPlaceName(name);
  if (!target) return null;
  const candidates = await Place.find({});
  return (
    candidates.find(
      (p) =>
        normPlaceName(p.name) === target &&
        Array.isArray(p.location?.coordinates) &&
        p.location.coordinates.length === 2 &&
        calculateDistanceMeters(coords[0], coords[1], p.location.coordinates[1], p.location.coordinates[0]) <= DUPLICATE_PLACE_RADIUS_M
    ) || null
  );
}

// Ссылка или «название, адрес» (или название + точка на карте) → место в выбранном городе Беларуси.
// Яндекс копирует «Название\nАдрес\nссылка» — название и адрес берём из текста, точку из ссылки;
// если прислали только ссылку — вытаскиваем название и адрес прямо со страницы Яндекс Карт
export async function parsePlaceText(
  text: string,
  cityName = 'Минск',
  explicitCoords?: [number, number] | null
): Promise<{ name: string; address: string; mapUrl: string; coords: [number, number] } | null> {
  const url = text.match(/https?:\/\/\S+/)?.[0];
  const lines = text
    .replace(/https?:\/\/\S+/g, '')
    .split(/\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const userName = lines[0]?.split(',')[0].trim().slice(0, 80) || '';
  const inlineAddr = lines.length === 1 ? lines[0].split(',').slice(1).join(', ').trim() : '';
  const userAddress = (lines.slice(1).join(', ').trim() || inlineAddr).slice(0, 120);

  if (url && isYandexMapsLink(url)) {
    const found = await placeFromYandexLink(url);
    if (found) {
      // «Художественный дом Угринович, магазин подарков, Минск, Раковская улица, 25» → название и адрес
      const labelParts = (found.label || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const fromPage = labelParts[0] || '';
      const addrFromPage = (labelParts.length >= 3 ? labelParts.slice(2).join(', ') : labelParts.slice(1).join(', ')).slice(0, 120);
      return {
        name: (userName || fromPage || 'Место').slice(0, 80),
        address: userAddress || addrFromPage,
        mapUrl: url,
        coords: found.coords
      };
    }
  }
  if (
    Array.isArray(explicitCoords) &&
    explicitCoords.length === 2 &&
    inBelarusBounds(explicitCoords[0], explicitCoords[1]) &&
    userName.replace(/[^a-zа-яё0-9]/gi, '').length >= 2
  ) {
    return {
      name: userName.slice(0, 80),
      address: userAddress,
      mapUrl: url && isYandexMapsLink(url) ? url : '',
      coords: [Number(explicitCoords[0].toFixed(6)), Number(explicitCoords[1].toFixed(6))]
    };
  }
  if (!lines.length) return null;
  // Адрес может быть в любой части — пробуем целиком, потом части с конца
  const plain = lines.join(', ');
  const parts = plain.split(',').map((x) => x.trim()).filter(Boolean);
  for (const q of [userAddress, plain, ...parts.slice().reverse()].filter(Boolean)) {
    const found = await geocode(q, cityName);
    // Адрес — как написал человек (геокодер иногда подписывает точку чужим названием)
    const typed = userAddress || (lines.length === 1 ? parts.slice(1).join(', ') : '') || q;
    if (found) return { name: (userName || parts[0]).slice(0, 80), address: typed.slice(0, 120), mapUrl: url && isYandexMapsLink(url) ? url : '', coords: found.coords };
  }
  return null;
}

// Сохранить предложение: в других городах (у жителя с анкетой и без стоп-слов) — сразу публикуем в «Места» и шлём автору карточку правки/удаления
export async function suggestPlace(
  telegramId: number,
  parsed: { name: string; address: string; mapUrl: string; coords: [number, number] },
  category = '',
  context = '',
  description = ''
): Promise<{ suggestion: any; published: boolean; placeId?: string; cityName: string }> {
  const cleanDesc = (description || '').trim().slice(0, 300);
  const stop = checkStopWords(parsed.name, parsed.address, cleanDesc);
  if (stop) {
    await reportStopWords(stop, 'place', telegramId, [parsed.name, parsed.address, cleanDesc].filter(Boolean));
    if (stop.level === 'ban') {
      const err: any = new Error(BANNED_ERROR);
      err.statusCode = 403;
      err.userMessage = BANNED_ERROR;
      throw err;
    }
  }
  if (checkProfanity(parsed.name, parsed.address, cleanDesc)) {
    const err: any = new Error(T.profanityError);
    err.statusCode = 400;
    err.userMessage = T.profanityError;
    throw err;
  }

  const sender = await User.findOne(
    { telegramId },
    { firstName: 1, username: 1, cityId: 1, cityName: 1, hasAgreedToRules: 1, isBanned: 1 }
  ).lean();
  if (sender?.isBanned) {
    const err: any = new Error(BANNED_ERROR);
    err.statusCode = 403;
    err.userMessage = BANNED_ERROR;
    throw err;
  }

  const cleanCat = matchPlaceType(category) || '';
  const cityName = (sender?.cityName || 'Минск').trim();
  const outsideMinsk = calculateDistanceMeters(MINSK_CENTER_LAT, MINSK_CENTER_LNG, parsed.coords[0], parsed.coords[1]) > MINSK_RADIUS_M;
  const autoPublish = Boolean(sender?.hasAgreedToRules && !isMinskUser(sender) && outsideMinsk);

  if (autoPublish) {
    const existing = await findNearbyExistingPlace(parsed.name, parsed.coords);
    const place =
      existing ||
      (await Place.create({
        authorId: telegramId,
        name: parsed.name,
        category: cleanCat,
        address: parsed.address,
        description: cleanDesc,
        mapUrl: parsed.mapUrl,
        location: { type: 'Point', coordinates: [parsed.coords[1], parsed.coords[0]] },
        photos: [],
        moods: []
      }));
    const s = await PlaceSuggestion.create({
      telegramId,
      ...parsed,
      category: cleanCat,
      description: cleanDesc,
      context,
      status: 'approved',
      placeId: String(place._id)
    });
    for (const id of adminIds()) await sendPublishedSuggestionCard(id, place, s, cityName);
    return { suggestion: s, published: true, placeId: String(place._id), cityName };
  }

  const s = await PlaceSuggestion.create({
    telegramId,
    ...parsed,
    category: cleanCat,
    description: cleanDesc,
    context
  });
  for (const id of adminIds()) await sendSuggestionCard(id, s);
  return { suggestion: s, published: false, cityName };
}

const whoOf = async (telegramId: number) => {
  const user = await User.findOne({ telegramId }, { firstName: 1, username: 1, cityName: 1 }).lean();
  const city = user?.cityName ? ` · ${escapeHtml(user.cityName)}` : '';
  return `${escapeHtml(user?.firstName || 'кто-то')}${user?.username ? ` (@${escapeHtml(user.username)})` : ''}${city}`;
};

// Кнопки правки: s — предложение, p — опубликованное место
const editButtons = (kind: 's' | 'p', id: string) => [
  [
    { text: T.editName, data: `ed:${kind}:name:${id}` },
    { text: T.editCat, data: `ed:${kind}:cat:${id}` }
  ],
  [
    { text: T.editAddr, data: `ed:${kind}:addr:${id}` },
    { text: T.editDesc, data: `ed:${kind}:desc:${id}` }
  ],
  // Вайбы, фото, совет и статья — у опубликованного места
  ...(kind === 'p'
    ? [
        [
          { text: T.editMoods, data: `edm:${id}:open` },
          { text: T.editPhotos, data: `edp:${id}:open` }
        ],
        [
          { text: T.editTip, data: `ed:p:tip:${id}` },
          { text: T.editBlog, data: `ed:p:blog:${id}` }
        ]
      ]
    : [])
];

// Вайбы кнопками: ✅ выбранные, «Готово» — показать карточку
const moodButtons = (id: string, moods: string[]) => [
  ...(Object.keys(PLACE_MOODS) as PlaceMood[]).map((k) => [
    { text: `${moods.includes(k) ? '✅' : '▫️'} ${PLACE_MOODS[k].emoji} ${PLACE_MOODS[k].label}`, data: `edm:${id}:${k}` }
  ]),
  [{ text: T.moodsDone, data: `edm:${id}:done` }]
];

async function sendSuggestionCard(chatId: number, s: any) {
  await sendWithButtons(
    chatId,
    T.adminCard(escapeHtml(s.name), escapeHtml(s.category), escapeHtml(s.address), escapeHtml(s.description || ''), s.mapUrl, await whoOf(s.telegramId), escapeHtml(s.context)),
    [
      [
        { text: T.approveBtn, data: `sgp:ok:${s._id}` },
        { text: T.rejectBtn, data: `sgp:no:${s._id}` }
      ],
      ...editButtons('s', String(s._id))
    ]
  );
}

async function sendPublishedSuggestionCard(chatId: number, p: any, s: any, cityName: string) {
  const moods = (p.moods || []).map((m: PlaceMood) => `${PLACE_MOODS[m]?.emoji} ${PLACE_MOODS[m]?.label}`).join(', ');
  await sendWithButtons(
    chatId,
    T.adminPublishedCard(
      escapeHtml(p.name),
      escapeHtml(cityName),
      escapeHtml(p.category || ''),
      escapeHtml(p.address || ''),
      escapeHtml(p.description || ''),
      p.mapUrl || '',
      await whoOf(s.telegramId),
      escapeHtml(s.context || ''),
      moods,
      (p.photos || []).length
    ),
    [
      ...editButtons('p', String(p._id)),
      [{ text: T.deletePublishedBtn, data: `sgp:del:${p._id}:${s._id}` }]
    ]
  );
}

async function sendPlaceCard(chatId: number, p: any) {
  const moods = (p.moods || []).map((m: PlaceMood) => `${PLACE_MOODS[m]?.emoji} ${PLACE_MOODS[m]?.label}`).join(', ');
  await sendWithButtons(
    chatId,
    T.placeCard(escapeHtml(p.name), escapeHtml(p.category || ''), escapeHtml(p.address || ''), escapeHtml(p.description || ''), p.mapUrl || '', moods, (p.photos || []).length, escapeHtml(p.mishaTip || ''), escapeHtml(p.blogUrl || '')),
    editButtons('p', String(p._id))
  );
}

// Типы мест кнопками по два в ряд
const typeButtons = (kind: string, id: string) => {
  const rows: { text: string; data: string }[][] = [];
  PLACE_TYPES.forEach((t, i) => {
    if (i % 2 === 0) rows.push([]);
    rows[rows.length - 1].push({ text: t, data: `edc:${kind}:${id}:${i}` });
  });
  return rows;
};

// Подсказки автору — без кнопки «Открыть приложение»
const say = (chatId: number, html: string) => sendWithButtons(chatId, html, []);

// Автор правит поле: ждём следующее сообщение текстом
type EditField = 'name' | 'addr' | 'desc' | 'tip' | 'blog';
const editing = new Map<number, { kind: 's' | 'p'; field: EditField; id: string }>();

const loadTarget = async (kind: string, id: string): Promise<any> =>
  !mongoose.Types.ObjectId.isValid(id) ? null : kind === 's' ? PlaceSuggestion.findById(id) : Place.findById(id);

const showCard = (chatId: number, kind: string, doc: any) => (kind === 's' ? sendSuggestionCard(chatId, doc) : sendPlaceCard(chatId, doc));

// Ответ автора при правке названия, адреса или описания. /placeedit номер — карточка правки любого места
export async function handleSuggestionEditMessage(message: any): Promise<boolean> {
  const chatId: number = message.chat?.id;
  const text: string = (message.text || '').trim();
  if (!isAdmin(message.from?.id)) return false;

  const cmd = text.match(/^\/placeedit(?:\s+(.+))?$/i);
  if (cmd) {
    if (!cmd[1]) return say(chatId, T.editUsage), true;
    const places = await Place.find({}).sort({ createdAt: 1 });
    const n = Number(cmd[1].trim());
    const q = cmd[1].trim().toLowerCase();
    const target = Number.isInteger(n) && n > 0 ? places[n - 1] : places.find((p) => p.name.toLowerCase().includes(q));
    if (!target) return say(chatId, T.editNoPlace), true;
    await sendPlaceCard(chatId, target);
    return true;
  }

  const state = editing.get(chatId);
  if (!state) return false;
  if (/^\/cancel\b/i.test(text)) {
    editing.delete(chatId);
    say(chatId, T.editCancelled);
    return true;
  }
  if (!text || text.startsWith('/')) return false;
  const doc = await loadTarget(state.kind, state.id);
  editing.delete(chatId);
  if (!doc) return true;

  if (state.field === 'name') doc.name = text.slice(0, 80);
  if (state.field === 'desc') doc.description = text === '-' ? '' : text.slice(0, 300);
  if (state.field === 'tip') doc.mishaTip = text === '-' ? '' : text.slice(0, 400);
  if (state.field === 'blog') {
    const url = text === '-' ? '' : text.match(/https?:\/\/\S+/)?.[0] || '';
    if (text !== '-' && !url) {
      editing.set(chatId, state);
      say(chatId, T.editBadBlog);
      return true;
    }
    doc.blogUrl = url;
  }
  if (state.field === 'addr') {
    // Ссылка из Яндекс Карт или адрес: ищем точку с учётом города автора места
    const authorId = state.kind === 's' ? doc.telegramId : doc.authorId;
    const author = authorId ? await User.findOne({ telegramId: authorId }, { cityName: 1 }).lean() : null;
    const parsed = await parsePlaceText(text, author?.cityName || 'Минск');
    if (!parsed) {
      editing.set(chatId, state);
      say(chatId, T.editAddrNotFound);
      return true;
    }
    doc.address = text.replace(/https?:\/\/\S+/g, '').trim().replace(/\s*\n\s*/g, ', ').slice(0, 120) || parsed.address;
    if (parsed.mapUrl) doc.mapUrl = parsed.mapUrl;
    if (state.kind === 's') doc.coords = parsed.coords;
    else doc.location = { type: 'Point', coordinates: [parsed.coords[1], parsed.coords[0]] };
  }
  await doc.save();
  await showCard(chatId, state.kind, doc);
  return true;
}

export function setupPlaceSuggestionRoutes(app: Express) {
  // Из приложения: { text, category?, context?, description?, coords? }
  app.post('/api/places/suggest', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const text = String(req.body?.text || '').slice(0, 500);
      if (!text.trim()) return res.status(400).json({ error: T.needLink });
      const today = await PlaceSuggestion.countDocuments({ telegramId: myId, createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } });
      if (today >= MAX_PER_DAY) return res.status(429).json({ error: T.thanks });
      const sender = await User.findOne({ telegramId: myId }, { cityName: 1 }).lean();
      const rawCoords = req.body?.coords;
      const coords =
        Array.isArray(rawCoords) && rawCoords.length === 2 && Number.isFinite(Number(rawCoords[0])) && Number.isFinite(Number(rawCoords[1]))
          ? ([Number(rawCoords[0]), Number(rawCoords[1])] as [number, number])
          : null;
      const parsed = await parsePlaceText(text, sender?.cityName || 'Минск', coords);
      if (!parsed) return res.status(400).json({ error: T.notFound });
      const description = typeof req.body?.description === 'string' ? req.body.description.slice(0, 300) : '';
      const result = await suggestPlace(myId, parsed, String(req.body?.category || ''), String(req.body?.context || '').slice(0, 100), description);
      res.json({ ok: true, name: parsed.name, published: result.published, placeId: result.placeId || null });
    } catch (err: any) {
      if (err?.userMessage) return res.status(err.statusCode || 400).json({ error: err.userMessage });
      res.status(500).json({ error: T.notFound });
    }
  });
}

// Кнопки автора: sgp:ok:<id> / sgp:no:<id>
export async function handleSuggestionCallback(query: any): Promise<boolean> {
  const data: string = query.data || '';
  if (!/^(sgp|ed|edc|edm|edp):/.test(data)) return false;
  const call = (method: string, body: any) =>
    telegramFetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  call('answerCallbackQuery', { callback_query_id: query.id });
  if (!isAdmin(query.from?.id)) return true;
  const chatId = query.message?.chat?.id;

  // ✏️ Правка: название, адрес, описание — следующим сообщением; тип — кнопкой
  if (data.startsWith('ed:')) {
    const [, kind, field, id] = data.split(':');
    const doc = await loadTarget(kind, id);
    if (!doc) return true;
    if (kind === 's' && doc.status !== 'pending') return say(chatId, T.editDone), true;
    if (field === 'cat') {
      await sendWithButtons(chatId, T.editAskCat(escapeHtml(doc.name)), typeButtons(kind, id));
      return true;
    }
    // Совет и статья — только у опубликованного места
    if ((field === 'tip' || field === 'blog') && kind !== 'p') return true;
    if (!['name', 'addr', 'desc', 'tip', 'blog'].includes(field)) return true;
    editing.set(chatId, { kind: kind as 's' | 'p', field: field as EditField, id });
    say(
      chatId,
      field === 'name'
        ? T.editAskName(escapeHtml(doc.name))
        : field === 'addr'
        ? T.editAskAddr
        : field === 'tip'
        ? T.editAskTip(escapeHtml(doc.mishaTip || ''))
        : field === 'blog'
        ? T.editAskBlog(escapeHtml(doc.blogUrl || ''))
        : T.editAskDesc
    );
    return true;
  }
  // 🖼 Фото места: дальше просто шли фото; «Убрать все фото» — кнопкой
  if (data.startsWith('edp:')) {
    const [, id, action] = data.split(':');
    const place = mongoose.Types.ObjectId.isValid(id) ? await Place.findById(id) : null;
    if (!place) return true;
    if (action === 'clear') {
      const n = place.photos.length;
      place.photos = [];
      await place.save();
      call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message?.message_id, reply_markup: { inline_keyboard: [] } });
      await say(chatId, T.editPhotosCleared(escapeHtml(place.name), n));
      await sendPlaceCard(chatId, place);
      return true;
    }
    editing.delete(chatId);
    startPlacePhotos(chatId, id);
    await sendWithButtons(
      chatId,
      T.editAskPhotos(escapeHtml(place.name), place.photos.length, MAX_PLACE_PHOTOS),
      place.photos.length ? [[{ text: T.editClearPhotos, data: `edp:${id}:clear` }]] : []
    );
    return true;
  }
  // 🌈 Вайбы места: переключаем прямо в этом сообщении
  if (data.startsWith('edm:')) {
    const [, id, key] = data.split(':');
    const place = mongoose.Types.ObjectId.isValid(id) ? await Place.findById(id) : null;
    if (!place) return true;
    if (key === 'open') {
      await sendWithButtons(chatId, T.editAskMoods(escapeHtml(place.name)), moodButtons(id, place.moods));
      return true;
    }
    if (key === 'done') {
      call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message?.message_id, reply_markup: { inline_keyboard: [] } });
      await sendPlaceCard(chatId, place);
      return true;
    }
    if (!(key in PLACE_MOODS)) return true;
    const k = key as PlaceMood;
    place.moods = place.moods.includes(k) ? place.moods.filter((m) => m !== k) : [...place.moods, k];
    await place.save();
    const kb = moodButtons(id, place.moods).map((row) => row.map((b) => ({ text: b.text, callback_data: b.data })));
    call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message?.message_id, reply_markup: { inline_keyboard: kb } });
    return true;
  }
  if (data.startsWith('edc:')) {
    const [, kind, id, idx] = data.split(':');
    const doc = await loadTarget(kind, id);
    const type = PLACE_TYPES[Number(idx)];
    if (!doc || !type) return true;
    call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message?.message_id, reply_markup: { inline_keyboard: [] } });
    doc.category = type;
    await doc.save();
    await showCard(chatId, kind, doc);
    return true;
  }

  call('editMessageReplyMarkup', { chat_id: query.message?.chat?.id, message_id: query.message?.message_id, reply_markup: { inline_keyboard: [] } });
  const [, action, id, extraId] = data.split(':');

  // 🗑 Удалить авто-опубликованное место жителя другого города в 1 нажатие
  if (action === 'del') {
    const place = mongoose.Types.ObjectId.isValid(id) ? await Place.findById(id) : null;
    if (place) {
      const removedName = place.name;
      await PlaceTip.deleteMany({ placeId: place._id });
      await WishGroup.updateMany({ status: 'open', 'proposal.placeId': String(place._id) }, { $unset: { 'proposal.placeId': 1 }, $set: { 'proposal.canSuggestPlace': true } });
      await place.deleteOne();
      if (extraId && mongoose.Types.ObjectId.isValid(extraId)) {
        await PlaceSuggestion.updateOne({ _id: extraId }, { $set: { status: 'rejected' } });
      }
      sendTelegramMessage(query.message.chat.id, T.deletedPublished(escapeHtml(removedName)));
    }
    return true;
  }

  const s = mongoose.Types.ObjectId.isValid(id) ? await PlaceSuggestion.findById(id) : null;
  if (!s || s.status !== 'pending') return true;

  if (action === 'no') {
    s.status = 'rejected';
    await s.save();
    sendTelegramMessage(query.message.chat.id, T.rejected);
    if (!isAdmin(s.telegramId)) sendTelegramMessage(s.telegramId, T.authorRejected(escapeHtml(s.name)), 'Открыть «Места»', '?tab=places');
    return true;
  }
  // Уже есть такое место рядом (в пределах 5 км) — не дублируем
  const existing = await findNearbyExistingPlace(s.name, s.coords);
  const place =
    existing ||
    (await Place.create({
      authorId: s.telegramId,
      name: s.name,
      category: s.category,
      address: s.address,
      description: s.description || '',
      mapUrl: s.mapUrl,
      location: { type: 'Point', coordinates: [s.coords[1], s.coords[0]] },
      photos: [],
      moods: []
    }));
  s.status = 'approved';
  s.placeId = String(place._id);
  await s.save();
  await sendWithButtons(query.message.chat.id, T.approved(escapeHtml(place.name), place.category), editButtons('p', String(place._id)));
  if (!isAdmin(s.telegramId)) sendTelegramMessage(s.telegramId, T.authorApproved(escapeHtml(place.name)), 'Открыть «Места»', `?place=${place._id}`);
  return true;
}

// Один раз: у мест, добавленных из предложений, автор — тот, кто предложил
export async function backfillPlaceAuthors() {
  try {
    const approved = await PlaceSuggestion.find({ status: 'approved', placeId: { $exists: true } }, { placeId: 1, telegramId: 1 }).lean();
    let n = 0;
    for (const s of approved) {
      if (!mongoose.Types.ObjectId.isValid(s.placeId!)) continue;
      const r = await Place.updateOne({ _id: s.placeId, authorId: { $exists: false } }, { $set: { authorId: s.telegramId } });
      n += r.modifiedCount;
    }
    if (n) console.log(`✅ Авторы мест из предложений: ${n}`);
  } catch (err: any) {
    console.warn('⚠️ Авторы мест:', err?.message || err);
  }
}
