import { Express, Response } from 'express';
import mongoose from 'mongoose';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { CityEvent, CITY_EVENT_CATEGORIES, ICityEvent } from './models/CityEvent';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { sendWithButtons } from './wishes';
import { geocode } from './places';
import { isAdmin, adminIds } from './news';

/**
 * Афиша города: читаем публичные минские каналы (веб-версия t.me/s/…, без аккаунта),
 * Claude Haiku раскладывает пост по полям, автор одобряет карточку в боте.
 * Текст постов не копируем: своё короткое описание и ссылка на источник.
 *
 * Боту (только админам):
 *   /afisha      — прочитать каналы сейчас и показать, сколько ждёт одобрения
 *   /afisha list — прислать карточки всех, кто ждёт
 *   ✏️ Изменить под карточкой — бот присылает её текстом, автор правит и шлёт обратно
 */

// Каналы можно поменять без кода: AFISHA_CHANNELS=minsk_kuda,Minsk_kudaGo
const channels = () =>
  (process.env.AFISHA_CHANNELS || 'minsk_kuda,Minsk_kudaGo')
    .split(',')
    .map((s) => s.trim().replace(/^@/, ''))
    .filter(Boolean);

const MODEL = 'claude-haiku-5-5';
const MAX_AGE_DAYS = 14; // посты старше — не разбираем (первый запуск не тянет весь архив)
const EVERY_HOURS = 3;

export const isAfishaEnabled = () => process.env.AFISHA_ENABLED === '1';

// ---------- Чтение канала ----------

interface ChannelPost {
  key: string; // «minsk_kuda/1234»
  url: string;
  postedAt: Date;
  text: string;
  photoUrl: string;
}

const decode = (s: string) =>
  s
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();

// Последние ~20 постов канала из веб-версии
export async function fetchChannelPosts(channel: string): Promise<ChannelPost[]> {
  const res = await fetch(`https://t.me/s/${encodeURIComponent(channel)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; YesMinskAfisha/1.0)', 'Accept-Language': 'ru' }
  });
  if (!res.ok) throw new Error(`t.me/s/${channel}: ${res.status}`);
  const html = await res.text();
  const posts: ChannelPost[] = [];
  for (const block of html.split('<div class="tgme_widget_message_wrap').slice(1)) {
    const key = block.match(/data-post="([^"]+)"/)?.[1];
    const date = block.match(/<time[^>]+datetime="([^"]+)"/)?.[1];
    const body = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!key || !date || !body) continue;
    posts.push({
      key,
      url: `https://t.me/${key}`,
      postedAt: new Date(date),
      text: decode(body),
      photoUrl: block.match(/tgme_widget_message_photo_wrap[^>]+background-image:url\('([^']+)'\)/)?.[1] || ''
    });
  }
  return posts;
}

// ---------- Разбор поста ----------

const Parsed = z.object({
  isEvent: z.boolean().describe('true — анонс конкретного события в Минске, которое можно посетить. false — реклама канала, новость, ТВ-шоу, розыгрыш, событие не в Минске'),
  title: z.string().describe('Название события, коротко, без эмодзи'),
  summary: z.string().describe('Одна-две фразы своими словами, что там будет. Не копировать текст поста'),
  category: z.enum(CITY_EVENT_CATEGORIES),
  startDate: z.string().describe('Первый день, YYYY-MM-DD. Пусто, если дат нет'),
  endDate: z.string().describe('Последний день, YYYY-MM-DD. У разового события = startDate. У выставки «по 14 декабря» — 14 декабря'),
  when: z.string().describe('Когда, коротко для людей: «25 октября (вс), 17:00» или «по 14 декабря, пн-чт 12:00–20:00»'),
  venue: z.string().describe('Название площадки: «Эхо», «ТРЦ Galileo»'),
  address: z.string().describe('Улица и дом в Минске, без названия площадки и пояснений про вход'),
  price: z.string().describe('Как в посте: «Вход свободный», «любая купюра», «от 75 BYN»'),
  isFree: z.boolean().describe('true — вход свободный или «любая купюра»/донат'),
  indoor: z.boolean().describe('true — под крышей (зал, ТРЦ, музей, библиотека)'),
  kidsOk: z.boolean().describe('true — подходит детям или прямо написано про детей и семьи')
});
type ParsedEvent = z.infer<typeof Parsed>;

const SYSTEM = `Ты разбираешь посты минских Telegram-каналов с афишей и заполняешь карточку события.
Отвечай по-русски. Пиши только то, что есть в посте, ничего не выдумывай.
В постах обычно нет года: бери ближайшую дату не раньше даты поста.
Если в одном посте несколько показов (кинопоказы с расписанием), это одно событие: startDate — первый показ, endDate — последний.
Розыгрыш или конкурс ("разыгрываем билеты", "подпишись и выиграй") — всегда isEvent: false, даже если событие настоящее.`;

let client: Anthropic | null = null;
const getClient = () => (client ||= new Anthropic());

export async function parsePost(post: ChannelPost): Promise<ParsedEvent | null> {
  const response = await getClient().messages.parse({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: 'low', format: zodOutputFormat(Parsed) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Дата поста: ${post.postedAt.toISOString().slice(0, 10)}\n\n${post.text}` }]
  });
  if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') return null;
  return response.parsed_output;
}

const toDate = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+03:00`) : undefined);
// Полночь сегодняшнего дня по Минску — даты событий храним так же
const minskToday = () => toDate(new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10))!;

// ---------- Дубли ----------

// «Концерт «Комната #7»» → {концерт, комната, 7}
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[^a-zа-я0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length > 2)
  );

const similar = (a: string, b: string) => {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return false;
  let common = 0;
  A.forEach((w) => B.has(w) && common++);
  return common / Math.min(A.size, B.size) >= 0.6;
};

// То же событие из другого канала: похожее название и даты пересекаются
async function findDuplicate(ev: { channel: string; title: string; startDate?: Date; endDate?: Date }) {
  if (!ev.startDate || !ev.endDate) return null;
  const candidates = await CityEvent.find({
    isEvent: true,
    dupOf: { $exists: false },
    startDate: { $lte: ev.endDate },
    endDate: { $gte: ev.startDate }
  }).lean();
  return candidates.find((c) => similar(c.title, ev.title)) || null;
}

// ---------- Карточка автору ----------

const dateKey = (d?: Date) => (d ? d.toISOString().slice(0, 10) : '');

function cardHtml(e: ICityEvent | any) {
  return [
    `🎟 <b>${escapeHtml(e.title)}</b>`,
    e.summary ? escapeHtml(e.summary) : '',
    '',
    `⏰ ${escapeHtml(e.when || '—')}`,
    `📍 ${escapeHtml([e.venue, e.address].filter(Boolean).join(', ') || '—')}${e.coords ? '' : ' <i>(не нашёл на карте)</i>'}`,
    `💵 ${escapeHtml(e.price || '—')}`,
    [e.isFree ? '🆓 бесплатно' : '', e.indoor ? '🏠 под крышей' : '🌳 на улице', e.kidsOk ? '👶 с детьми' : ''].filter(Boolean).join(' · '),
    '',
    `<i>Источник: <a href="${e.sourceUrl}">@${escapeHtml(e.channel)}</a> · даты ${dateKey(e.startDate)}…${dateKey(e.endDate)}</i>`
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join('\n');
}

// Ждут одобрения — «В афишу / Нет»; одобренные и отклонённые можно только править
const sendCard = (chatId: number, e: any) =>
  sendWithButtons(chatId, cardHtml(e), [
    ...(e.status === 'pending'
      ? [
          [
            { text: '✅ В афишу', data: `aff:ok:${e._id}` },
            { text: '❌ Нет', data: `aff:no:${e._id}` }
          ]
        ]
      : []),
    [
      { text: '✏️ Изменить', data: `aff:ed:${e._id}` },
      { text: '🔗 Открыть пост', url: e.sourceUrl }
    ]
  ]);

// ---------- Правка карточки ----------

// Автор получает карточку текстом, меняет что хочет и присылает обратно
const FIELDS = [
  { label: 'Название', key: 'title', max: 200 },
  { label: 'Описание', key: 'summary', max: 400 },
  { label: 'Когда', key: 'when', max: 200 },
  { label: 'Даты', key: 'dates' },
  { label: 'Площадка', key: 'venue', max: 200 },
  { label: 'Адрес', key: 'address', max: 200 },
  { label: 'Цена', key: 'price', max: 100 },
  { label: 'Бесплатно', key: 'isFree' },
  { label: 'Под крышей', key: 'indoor' },
  { label: 'С детьми', key: 'kidsOk' }
] as const;

const ruDate = (d?: Date) => (d ? new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10).split('-').reverse().join('.') : '');

const editTemplate = (e: any) =>
  FIELDS.map(({ label, key }) => {
    if (key === 'dates') return `${label}: ${ruDate(e.startDate)}${e.endDate && ruDate(e.endDate) !== ruDate(e.startDate) ? ` — ${ruDate(e.endDate)}` : ''}`;
    if (key === 'isFree' || key === 'indoor' || key === 'kidsOk') return `${label}: ${e[key] ? 'да' : 'нет'}`;
    return `${label}: ${e[key] || ''}`;
  }).join('\n');

// «7.11», «07.11.2026» или «2026-11-07» → полночь по Минску; год по умолчанию — ближайший
const parseDay = (s: string, year: number) => {
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const ru = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
  const parts = iso ? [iso[1], iso[2], iso[3]] : ru ? [ru[3] ? (ru[3].length === 2 ? `20${ru[3]}` : ru[3]) : String(year), ru[2], ru[1]] : null;
  if (!parts) return undefined;
  const [y, m, d] = parts;
  return toDate(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
};

// Текст автора → поля, которые он прислал. Строка без «Поле:» продолжает предыдущее поле (длинное описание)
export function parseEditText(text: string, year = new Date().getFullYear()) {
  const values: Record<string, string> = {};
  let current = '';
  for (const line of text.split('\n')) {
    const field = FIELDS.find((f) => line.toLowerCase().startsWith(f.label.toLowerCase() + ':'));
    if (field) {
      current = field.key;
      values[current] = line.slice(field.label.length + 1).trim();
    } else if (current && line.trim()) values[current] += ' ' + line.trim();
  }
  const out: Record<string, any> = {};
  const errors: string[] = [];
  for (const f of FIELDS) {
    if (!(f.key in values)) continue;
    const v = values[f.key] === '-' ? '' : values[f.key];
    if (f.key === 'dates') {
      const [a, b] = v.replace(/^с\s+/i, '').split(/\s*[—–]\s*|\s+-{1,2}\s+|\s+по\s+/).filter(Boolean);
      const start = a ? parseDay(a, year) : undefined;
      const end = b ? parseDay(b, year) : start;
      if (!start || !end || end < start) errors.push('Даты: напиши «07.11» или «04.11 — 21.11»');
      else Object.assign(out, { startDate: start, endDate: end });
    } else if (f.key === 'isFree' || f.key === 'indoor' || f.key === 'kidsOk') {
      if (/^(да|yes|\+)$/i.test(v)) out[f.key] = true;
      else if (/^(нет|no|-)?$/i.test(v)) out[f.key] = false;
      else errors.push(`${f.label}: да или нет`);
    } else if (f.key === 'title' && !v) errors.push('Название не может быть пустым');
    else out[f.key] = v.slice(0, 'max' in f ? f.max : 200);
  }
  return { out, errors };
}

const editing = new Map<number, string>(); // chatId → id события

// Ответ автора с исправленной карточкой. /cancel — передумал
export async function handleAfishaEditMessage(message: any): Promise<boolean> {
  if (!isAfishaEnabled()) return false;
  const chatId: number = message.chat?.id;
  const id = editing.get(chatId);
  if (!id || !isAdmin(message.from?.id)) return false;
  const text: string = (message.text || '').trim();
  if (/^\/cancel\b/i.test(text)) {
    editing.delete(chatId);
    sendTelegramMessage(chatId, 'Ок, ничего не меняю.');
    return true;
  }
  if (!text || text.startsWith('/')) return false;
  const e = await CityEvent.findById(id);
  if (!e) return editing.delete(chatId), true;
  const { out, errors } = parseEditText(text, (e.startDate || e.postedAt).getFullYear());
  if (errors.length || !Object.keys(out).length) {
    sendTelegramMessage(chatId, `Не получилось 🙈\n${escapeHtml(errors.join('\n') || 'Пришли карточку в том же виде: «Поле: значение» на каждой строке.')}\n\nПопробуй ещё раз или /cancel`);
    return true;
  }
  editing.delete(chatId);
  if ('address' in out && out.address !== e.address) e.coords = out.address ? (await geocode(out.address).catch(() => null))?.coords : undefined;
  e.set(out);
  await e.save();
  await sendCard(chatId, e);
  return true;
}

// ---------- Обход каналов ----------

let running = false;

export async function runAfisha(): Promise<{ read: number; events: number; dups: number; errors: number }> {
  const stats = { read: 0, events: 0, dups: 0, errors: 0 };
  if (running || !isAfishaEnabled() || !process.env.ANTHROPIC_API_KEY) return stats;
  running = true;
  try {
    const minDate = new Date(Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
    const today = minskToday();
    for (const channel of channels()) {
      let posts: ChannelPost[] = [];
      try {
        posts = await fetchChannelPosts(channel);
      } catch (err: any) {
        stats.errors++;
        console.warn('⚠️ Афиша, канал:', err?.message || err);
        continue;
      }
      for (const post of posts) {
        if (post.postedAt < minDate || (await CityEvent.exists({ postKey: post.key }))) continue;
        stats.read++;
        let parsed: ParsedEvent | null = null;
        try {
          parsed = await parsePost(post);
        } catch (err: any) {
          stats.errors++;
          console.warn('⚠️ Афиша, разбор поста:', post.key, err?.message || err);
          continue; // не сохраняем — попробуем в следующий раз
        }
        const base = { postKey: post.key, channel, sourceUrl: post.url, postedAt: post.postedAt, photoUrl: post.photoUrl };
        if (!parsed?.isEvent) {
          await CityEvent.create({ ...base, isEvent: false, status: 'skipped' });
          continue;
        }
        const startDate = toDate(parsed.startDate);
        const endDate = toDate(parsed.endDate) || startDate;
        const dup = await findDuplicate({ channel, title: parsed.title, startDate, endDate });
        const found = parsed.address ? await geocode(parsed.address).catch(() => null) : null;
        const ev = await CityEvent.create({
          ...base,
          ...parsed,
          title: parsed.title.slice(0, 200),
          summary: parsed.summary.slice(0, 400),
          startDate,
          endDate,
          coords: found?.coords,
          dupOf: dup ? String(dup._id) : undefined,
          // Прошедшие и дубли автору не показываем
          status: dup || !endDate || endDate < today ? 'skipped' : 'pending'
        });
        if (dup) stats.dups++;
        if (ev.status !== 'pending') continue;
        stats.events++;
        for (const id of adminIds()) await sendCard(id, ev);
      }
    }
  } finally {
    running = false;
  }
  if (stats.read) console.log(`🎟 Афиша: разобрано ${stats.read}, новых событий ${stats.events}, дублей ${stats.dups}`);
  return stats;
}

export function startAfishaLoop() {
  if (!isAfishaEnabled()) return;
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log('ℹ️ Афиша выключена: нет ANTHROPIC_API_KEY');
    return;
  }
  const run = () => runAfisha().catch((err) => console.warn('⚠️ Ошибка афиши:', err?.message || err));
  setTimeout(run, 2 * 60 * 1000);
  setInterval(run, EVERY_HOURS * 60 * 60 * 1000);
}

// ---------- Бот ----------

export async function handleAfishaCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  const m = text.match(/^\/afisha(@\w+)?\s*(list)?/i);
  if (!m || !isAdmin(message.from?.id)) return false;
  const chatId = message.chat.id;
  if (!isAfishaEnabled()) {
    sendTelegramMessage(chatId, 'Афиша выключена.');
    return true;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    sendTelegramMessage(chatId, 'Афиша выключена: на сервере нет ANTHROPIC_API_KEY.');
    return true;
  }
  if (m[2]) {
    const pending = await CityEvent.find({ status: 'pending' }).sort({ startDate: 1 }).limit(20).lean();
    if (!pending.length) sendTelegramMessage(chatId, 'Одобрения никто не ждёт 🙂');
    for (const e of pending) await sendCard(chatId, e);
    return true;
  }
  sendTelegramMessage(chatId, `🎟 Читаю каналы: ${channels().map((c) => '@' + c).join(', ')}…`);
  const s = await runAfisha();
  const pending = await CityEvent.countDocuments({ status: 'pending' });
  sendTelegramMessage(
    chatId,
    `Готово. Новых постов: ${s.read}, событий: ${s.events}, дублей: ${s.dups}${s.errors ? `, ошибок: ${s.errors}` : ''}.\nЖдут одобрения: ${pending}. Показать все: /afisha list`
  );
  return true;
}

// Кнопки карточки: aff:ok:<id> / aff:no:<id> / aff:ed:<id>
export async function handleAfishaCallback(query: any): Promise<boolean> {
  const data: string = query.data || '';
  if (!data.startsWith('aff:')) return false;
  const call = (method: string, body: any) =>
    fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  if (!isAfishaEnabled()) {
    await call('answerCallbackQuery', { callback_query_id: query.id, text: 'Афиша выключена.' });
    return true;
  }
  call('answerCallbackQuery', { callback_query_id: query.id });
  if (!isAdmin(query.from?.id)) return true;
  const [, action, id] = data.split(':');
  const e = mongoose.Types.ObjectId.isValid(id) ? await CityEvent.findById(id) : null;
  if (!e) return true;
  const chatId = query.message?.chat?.id;
  // ✏️ Прислать карточку текстом: автор правит и шлёт обратно
  if (action === 'ed') {
    editing.set(chatId, id);
    await sendWithButtons(
      chatId,
      `✏️ Скопируй текст ниже (нажми на него), поменяй что нужно и пришли мне.\nМожно прислать только нужные строки. «-» — очистить поле. /cancel — отменить\n\n<pre>${escapeHtml(editTemplate(e))}</pre>`,
      []
    );
    return true;
  }
  if (e.status !== 'pending') return true;
  e.status = action === 'ok' ? 'approved' : 'rejected';
  await e.save();
  call('editMessageReplyMarkup', { chat_id: chatId, message_id: query.message?.message_id, reply_markup: { inline_keyboard: [] } });
  if (e.status === 'approved') await sendWithButtons(chatId, `✅ «${escapeHtml(e.title)}» в афише`, [[{ text: '✏️ Изменить', data: `aff:ed:${e._id}` }]]);
  else sendTelegramMessage(chatId, `❌ «${escapeHtml(e.title)}» пропускаем`);
  return true;
}

// ---------- Приложение ----------

export function setupAfishaRoutes(app: Express) {
  // Одобренные события, которые ещё не закончились. ?free=1 — бесплатные, ?indoor=1 — под крышей, ?days=7 — на ближайшие дни
  app.get('/api/afisha', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    if (!isAfishaEnabled()) return res.json([]);
    try {
      const today = minskToday();
      const q: any = { status: 'approved', endDate: { $gte: today } };
      if (req.query.free === '1') q.isFree = true;
      if (req.query.indoor === '1') q.indoor = true;
      const days = Number(req.query.days);
      if (days > 0) q.startDate = { $lte: new Date(today.getTime() + days * 24 * 60 * 60 * 1000) };
      const events = await CityEvent.find(q, { postKey: 0, isEvent: 0, dupOf: 0, status: 0 }).sort({ startDate: 1 }).limit(100).lean();
      res.json(events);
    } catch {
      res.status(500).json({ error: 'Не получилось загрузить афишу' });
    }
  });
}
