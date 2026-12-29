import { telegramFetch } from './i18n/telegram';
import { Express, Request, Response } from 'express';
import { Schema, model } from 'mongoose';
import sharp from 'sharp';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { User } from './models/User';
import { avatarFor } from './avatars';
import { reportStopWords } from './moderation';
import { checkProfanity, checkStopWords } from './stopWords';
import { sendWithButtons } from './wishes';
import { escapeHtml, markCanMessage, markCannotMessage } from './utils/telegramNotify';

/**
 * Игра «Нарисуй!» (сломанный телефон с рисунками).
 *
 * Как работает:
 *   • 4 живых игрока по очереди: Рисунок → Догадка → Рисунок → Догадка.
 *   • Каждый следующий видит только предыдущий шаг (не зная исходного задания).
 *   • Пока человек рисует или пишет догадку, шаг бронируется на 90 секунд.
 *   • Когда 4-й шаг готов — комикс закрывается, всем участникам приходит сообщение от бота.
 *   • В финале можно ставить реакции, голосовать за самый смешной шаг и делиться открыткой в Threads.
 */

const MAX_STEPS = 4;
const LOCK_MS = 90 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_IMAGE_LEN = 160_000; // ~120 KB base64
const ALLOWED_REACTIONS = new Set(['😂', '🔥', '❤️']);

const DRAW_PROMPTS: string[] = [
  // Еда, кухня и Комаровка
  'Зубр пьёт кофе',
  'Драник со сметаной',
  'Бульба в короне',
  'Холодник в жару',
  'Шкварка на вилке',
  'Мешок бульбы в багажнике',
  'Закатка огурцов на зиму',
  'Бабушка кормит борщом',
  'Шаурма на Комаровке',
  'Берёзовый сок в банке',
  'Клюква в сахаре',
  'Сало с чесноком',
  'Сырок в холодильнике',
  'Пирожок с картошкой',
  'Сырники на завтрак',
  'Арбуз на Комаровке',
  'Бабушка с пакетом',
  'Пакет с пакетами',
  'Кот украл колбасу',
  'Пёс украл сосиску',
  'Тёплый батон из магазина',
  'Чай с лимоном и мёдом',
  'Кофе на вынос',
  'Очередь за кофе',

  // Минск, транспорт и города Беларуси
  'Трактор на Немиге',
  'Библиотека-алмаз',
  'Рыбак на Минском море',
  'Утка на Свислочи',
  'Троллейбус потерял рога',
  'Бегу за синим автобусом',
  'Сломался эскалатор в метро',
  'Уснул в метро до конечной',
  'Опоздал на метро',
  'Опаздываю на электричку',
  'Пробка на МКАДе',
  'Заблудился в Минск-Мире',
  'Вечер на Зыбицкой',
  'Кот на Комаровке',
  'Собака ждёт трамвай',
  'Чайка на Цнянке',
  'Фонтан в парке Горького',
  'Белка в парке Челюскинцев',
  'Велосипед в парке',
  'Палатка на Браславах',
  'Нарочь и комары',
  'Замок в Мире',
  'Вокзал и чемодан',
  'Маршрутка без мест',

  // Природа, дача и родные зверюшки
  'Аист несёт пиццу',
  'Аист на крыше дома',
  'Зубр переходит дорогу',
  'Копаем картошку в сентябре',
  'Дачник с рассадой в автобусе',
  'Комары на шашлыках',
  'Костёр на шашлыках',
  'Грибник нашёл боровик',
  'Лисички в корзинке',
  'Ёжик с яблоком',
  'Ёжик в тумане',
  'Бобёр строит плотину',
  'Василёк в поле',
  'Белка украла булку',
  'Голубь важнее всех',
  'Голубь идёт пешком',
  'Утка с утятами',
  'Сосед косит газон в 7 утра',
  'Кот на заборе на даче',
  'Лягушка на кувшинке',

  // Житейский белорусский юмор
  'Выключили горячую воду летом',
  'Тазик с кипятком в ванной',
  'Включили отопление в октябре',
  'Кот греется на батарее',
  'Помыл машину и пошёл дождь',
  'Ветер сломал зонтик',
  'Забыл зонт под дождём',
  'Вышел в куртке, а на улице жара',
  'Снеговик растаял в декабре',
  'Гололёд у подъезда',
  'Ищу парковку во дворе',
  'Забыл пакет и купил новый',
  'Очередь на кассе',
  'Проспал будильник в понедельник',
  'Сбежал с работы в пятницу',
  'Жду зарплату',
  'Кот сбросил чашку',
  'Кот в коробке',
  'Кот смотрит в окно',
  'Пёс в зимней куртке',
  'Пёс в шарфике',
  'Пингвин на санках',
  'Сосед сверлит в субботу',
  'Несу ёлку домой',
  'Сломался лифт на 9 этаже',
  'Ищу второй носок',
  'Забыл выключить утюг',
  'Грею руки о чашку'
];

interface DrawStepDoc {
  idx: number;
  kind: 'draw' | 'guess';
  telegramId: number;
  firstName: string;
  age?: number;
  cityId?: string;
  cityName?: string;
  areaName?: string;
  avatar: string;
  image?: string;
  text?: string;
  reactions: Map<string, number[]>;
  createdAt: Date;
}

interface DrawChainDoc {
  status: 'open' | 'finished';
  maxSteps: number;
  stepsCount: number;
  cityId?: string;
  prompt: string;
  steps: DrawStepDoc[];
  participants: number[];
  lock?: { telegramId: number; until: Date } | null;
  votes: { from: number; stepIdx: number }[];
  seenBy: number[];
  reports: { from: number; stepIdx: number; at: Date }[];
  hidden: boolean;
  finishedAt?: Date;
  expireAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const DrawStepSchema = new Schema(
  {
    idx: { type: Number, required: true },
    kind: { type: String, enum: ['draw', 'guess'], required: true },
    telegramId: { type: Number, required: true },
    firstName: { type: String, default: '' },
    age: { type: Number },
    cityId: { type: String },
    cityName: { type: String },
    areaName: { type: String },
    avatar: { type: String, default: '' },
    image: { type: String },
    text: { type: String },
    reactions: { type: Map, of: [Number], default: () => new Map() },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const DrawChain = model<DrawChainDoc>(
  'DrawChain',
  new Schema<DrawChainDoc>(
    {
      status: { type: String, enum: ['open', 'finished'], default: 'open', index: true },
      maxSteps: { type: Number, default: MAX_STEPS },
      stepsCount: { type: Number, default: 0, index: true },
      cityId: { type: String, index: true },
      prompt: { type: String, required: true },
      steps: { type: [DrawStepSchema], default: [] },
      participants: { type: [Number], default: [], index: true },
      lock: {
        type: new Schema({ telegramId: Number, until: Date }, { _id: false }),
        default: null
      },
      votes: {
        type: [new Schema({ from: Number, stepIdx: Number }, { _id: false })],
        default: []
      },
      seenBy: { type: [Number], default: [] },
      reports: {
        type: [new Schema({ from: Number, stepIdx: Number, at: Date }, { _id: false })],
        default: []
      },
      hidden: { type: Boolean, default: false, index: true },
      finishedAt: { type: Date, index: true },
      expireAt: { type: Date, default: () => new Date(Date.now() + 7 * DAY_MS) }
    },
    { timestamps: true }
  )
    .index({ status: 1, hidden: 1, updatedAt: 1 })
    .index({ expireAt: 1 }, { expireAfterSeconds: 0 })
);

async function pickFreshPrompt(myId: number, exclude?: string): Promise<string> {
  try {
    const [recentDocs, myDocs] = await Promise.all([
      DrawChain.find({}, { prompt: 1 }).sort({ createdAt: -1 }).limit(60).lean(),
      DrawChain.find({ participants: myId }, { prompt: 1 }).sort({ createdAt: -1 }).limit(60).lean()
    ]);

    const recentAll = new Set(recentDocs.map((d) => d.prompt));
    const recentShort = new Set(recentDocs.slice(0, 20).map((d) => d.prompt));
    const mySeen = new Set(myDocs.map((d) => d.prompt));
    if (exclude) {
      recentAll.add(exclude);
      recentShort.add(exclude);
      mySeen.add(exclude);
    }

    // 1. Идеально: не было ни в последних 60 комиксах, ни у этого игрока
    let pool = DRAW_PROMPTS.filter((p) => !recentAll.has(p) && !mySeen.has(p));
    // 2. Если почти всё прокрутили: не было у этого игрока и в последних 20 комиксах
    if (!pool.length) pool = DRAW_PROMPTS.filter((p) => !recentShort.has(p) && !mySeen.has(p));
    // 3. Запасной вариант: просто не из последних 20 и не текущее
    if (!pool.length) pool = DRAW_PROMPTS.filter((p) => !recentShort.has(p));
    if (!pool.length) pool = DRAW_PROMPTS.filter((p) => p !== exclude);

    return pool[Math.floor(Math.random() * pool.length)] || DRAW_PROMPTS[0];
  } catch {
    const pool = exclude ? DRAW_PROMPTS.filter((p) => p !== exclude) : DRAW_PROMPTS;
    return pool[Math.floor(Math.random() * pool.length)] || DRAW_PROMPTS[0];
  }
}

function formatReactions(raw: any, myId: number): { emoji: string; count: number; picked: boolean }[] {
  const result: { emoji: string; count: number; picked: boolean }[] = [];
  for (const em of ['😂', '🔥', '❤️']) {
    let arr: number[] = [];
    if (raw instanceof Map) arr = raw.get(em) || [];
    else if (raw && Array.isArray(raw[em])) arr = raw[em];
    result.push({ emoji: em, count: arr.length, picked: arr.includes(myId) });
  }
  return result;
}

function stepOriginLabel(s: any): string {
  const city = String(s?.cityName || '').trim();
  const area = String(s?.areaName || '').trim();
  if (city && city !== 'Минск') {
    return area && area !== city && area !== 'Минск' ? `${city}, ${area}` : city;
  }
  if (area && area !== 'Минск') return `Минск, ${area}`;
  return city || 'Минск';
}

function stepShortCity(s: any): string {
  const city = String(s?.cityName || '').trim();
  if (city) return city;
  const area = String(s?.areaName || '').trim();
  return area || 'Минск';
}

function serializeComic(chain: any, myId: number) {
  const voteCounts: Record<number, number> = {};
  let myVote: number | null = null;
  for (const v of chain.votes || []) {
    voteCounts[v.stepIdx] = (voteCounts[v.stepIdx] || 0) + 1;
    if (v.from === myId) myVote = v.stepIdx;
  }

  let topStepIdx: number | null = null;
  let topCount = 0;
  for (const [idxStr, count] of Object.entries(voteCounts)) {
    if (count > topCount) {
      topCount = count;
      topStepIdx = Number(idxStr);
    }
  }

  return {
    id: String(chain._id),
    status: chain.status,
    maxSteps: chain.maxSteps,
    prompt: chain.prompt,
    finishedAt: chain.finishedAt || null,
    myVote,
    topStepIdx,
    steps: (chain.steps || []).map((s: any) => ({
      idx: s.idx,
      kind: s.kind,
      telegramId: s.telegramId,
      isMe: s.telegramId === myId,
      firstName: s.firstName || 'Участник',
      age: s.age || null,
      areaName: stepOriginLabel(s),
      avatar: s.avatar || '',
      image: s.image || null,
      text: s.text || null,
      reactions: formatReactions(s.reactions, myId),
      votes: voteCounts[s.idx] || 0
    }))
  };
}

function startOfMinskDay(): Date {
  const now = Date.now();
  const offset = 3 * 60 * 60 * 1000;
  return new Date(now - ((now + offset) % DAY_MS));
}

async function notifyComicReady(chain: any, finisherId: number) {
  const lastGuess = chain.steps[chain.steps.length - 1]?.text || '';
  const tail = lastGuess ? ` → «${escapeHtml(lastGuess)}»` : '';
  const msg =
    `🎉 <b>Ваш комикс в «Нарисуй!» готов!</b>\n\n` +
    `Было: «${escapeHtml(chain.prompt)}»${tail}\n` +
    `Загляни посмотреть все рисунки и выбрать самый смешной шаг 🏆`;
  const url = `https://t.me/yesminsk_app_bot/start?startapp=draw_${chain._id}`;

  for (const uid of chain.participants || []) {
    if (uid === finisherId) continue;
    try {
      const u = await User.findOne({ telegramId: uid }, { canMessage: 1, isBanned: 1 }).lean();
      if (!u || u.isBanned || u.canMessage === false) continue;
      await sendWithButtons(uid, msg, [[{ text: '🎨 Смотреть комикс', url }]]);
    } catch {
      /* не мешаем завершению игры */
    }
  }
}

async function notifyVoteWinner(targetId: number, chainId: string, prompt: string) {
  try {
    const u = await User.findOne({ telegramId: targetId }, { canMessage: 1, isBanned: 1 }).lean();
    if (!u || u.isBanned || u.canMessage === false) return;
    const url = `https://t.me/yesminsk_app_bot/start?startapp=draw_${chainId}`;
    await sendWithButtons(
      targetId,
      `🏆 <b>Твой шаг в «Нарисуй!» выбрали самым смешным!</b>\n\nКомикс «${escapeHtml(prompt)}» уже собирает реакции 😂`,
      [[{ text: '🎨 Открыть комикс', url }]]
    );
  } catch {
    /* тихо пропускаем */
  }
}

async function buildComicOgPng(chain: any): Promise<Buffer> {
  const lastText = chain.steps?.[chain.steps.length - 1]?.text || 'Смешной финал';
  const bgSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <rect width="1200" height="630" fill="#FAF7F2"/>
    <rect x="28" y="24" width="1144" height="582" rx="34" fill="#2B2623"/>
    <text x="68" y="76" fill="#E2A03F" font-family="DejaVu Sans, sans-serif" font-size="24" font-weight="700">ГУЛЯЙ! · БЕЛАРУСЬ РИСУЕТ</text>
    <text x="68" y="128" fill="#FAF7F2" font-family="DejaVu Serif, Georgia, serif" font-size="36" font-weight="700">Было: «${escapeHtml(chain.prompt).slice(0, 34)}»</text>
    <text x="68" y="176" fill="#E8714F" font-family="DejaVu Serif, Georgia, serif" font-size="38" font-weight="700">Стало: «${escapeHtml(lastText).slice(0, 34)}»</text>
    <rect x="68" y="208" width="510" height="340" rx="22" fill="#FFFDF9"/>
    <rect x="622" y="208" width="510" height="340" rx="22" fill="#FFFDF9"/>
    <text x="68" y="586" fill="#B2A9A0" font-family="DejaVu Sans, sans-serif" font-size="22">Попробуй сам в Telegram: gulyai.app</text>
  </svg>`);

  const drawings = (chain.steps || [])
    .filter((s: any) => s.kind === 'draw' && typeof s.image === 'string' && s.image.includes(','))
    .slice(0, 2);

  const composites: sharp.OverlayOptions[] = [];
  for (let i = 0; i < drawings.length; i++) {
    try {
      const b64 = (drawings[i].image || '').split(',')[1];
      if (!b64) continue;
      const buf = Buffer.from(b64, 'base64');
      const resized = await sharp(buf)
        .resize(486, 316, { fit: 'contain', background: { r: 255, g: 253, b: 249, alpha: 1 } })
        .png()
        .toBuffer();
      composites.push({ input: resized, left: i === 0 ? 80 : 634, top: 220 });
    } catch {
      /* пропускаем битую картинку */
    }
  }

  return sharp(bgSvg).composite(composites).png({ compressionLevel: 8 }).toBuffer();
}

export function setupDrawRoutes(app: Express) {
  // Публичная страница-открытка для Threads (Open Graph превью + весь комикс в стиле «Тёплый зин»)
  app.get('/share/draw/:id', async (req: Request, res: Response) => {
    try {
      const chain = await DrawChain.findOne({ _id: req.params.id, status: 'finished', hidden: false }).lean();
      if (!chain) return res.status(404).send('Комикс не найден');
      const lastText = chain.steps[chain.steps.length - 1]?.text || 'Смешной финал';
      const title = `Было: «${chain.prompt}» → Стало: «${lastText}» 😂`;
      const desc = 'Сломанный телефон с рисунками от живых людей из Беларуси · ГУЛЯЙ!';
      const host = req.get('host') || 'yesminsk-api.onrender.com';
      const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
      const base = `${proto}://${host}`;
      const ogImg = `${base}/share/draw/${chain._id}/og.png`;
      const appUrl = `https://t.me/yesminsk_app_bot/start?startapp=draw`;

      const stepsHtml = (chain.steps || [])
        .map((s: any, idx: number) => {
          const role = s.kind === 'draw' ? 'нарисовал(а)' : 'угадал(а) так';
          const body =
            s.kind === 'draw' && s.image
              ? `<div class="pic"><img src="${s.image}" alt="Рисунок ${idx + 1}" /></div>`
              : `<div class="quote">«${escapeHtml(s.text || '')}»</div>`;
          const origin = stepShortCity(s);
          return `<div class="step">
            <div class="who"><b>${escapeHtml(s.firstName || 'Участник')}</b>${origin ? ` (${escapeHtml(origin)})` : ''} · ${role}</div>
            ${body}
          </div>`;
        })
        .join('');

      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
      );
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} · ГУЛЯЙ!</title>
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:image" content="${ogImg}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(desc)}" />
  <meta name="twitter:image" content="${ogImg}" />
  <style>
    *{box-sizing:border-box}
    body{margin:0;background:#FAF7F2;color:#2B2623;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:18px 14px 40px}
    .wrap{max-width:440px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
    .hero{background:#2B2623;color:#FAF7F2;border-radius:24px;padding:18px;text-align:center}
    .tag{font-size:12px;font-weight:800;color:#E2A03F;letter-spacing:.04em}
    h1{font-family:Georgia,serif;font-size:21px;line-height:1.28;margin:8px 0 6px}
    .sub{margin:0;font-size:14px;color:rgba(250,247,242,.78)}
    .step{background:#FFFDF9;border:1px solid #E8DFD5;border-radius:20px;padding:14px}
    .who{font-size:13px;color:#6B635C;margin-bottom:8px}
    .who b{color:#2B2623}
    .pic{border-radius:14px;border:1px solid #E8DFD5;background:#FFFDF9;overflow:hidden;text-align:center}
    .pic img{width:100%;height:auto;max-height:260px;object-fit:contain;display:block;margin:0 auto}
    .quote{background:#F4EFEA;border-radius:14px;padding:12px;font-family:Georgia,serif;font-size:18px;font-weight:700;text-align:center}
    .cta{display:block;text-align:center;margin-top:6px;padding:16px 20px;background:#D95C3C;color:#FFFDF9;text-decoration:none;border-radius:18px;font-weight:700;font-size:16px;box-shadow:0 8px 20px rgba(217,92,60,.28)}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div class="tag">ГУЛЯЙ! · БЕЛАРУСЬ РИСУЕТ</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="sub">Сломанный телефон с рисунками от живых людей со всей Беларуси</p>
    </div>
    <div class="step">
      <div class="who">🎲 Исходное задание</div>
      <div class="quote">«${escapeHtml(chain.prompt)}»</div>
    </div>
    ${stepsHtml}
    <a class="cta" href="${appUrl}">🎨 Нарисовать свой ход в ГУЛЯЙ!</a>
  </div>
</body>
</html>`);
    } catch {
      res.status(404).send('Комикс не найден');
    }
  });

  // Настоящая PNG-открытка 1200×630 для превью в Threads / Telegram (через sharp + реальные рисунки!)
  app.get('/share/draw/:id/og.png', async (req: Request, res: Response) => {
    try {
      const chain = await DrawChain.findOne({ _id: req.params.id, status: 'finished', hidden: false }).lean();
      if (!chain) return res.status(404).send('');
      const png = await buildComicOgPng(chain);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(png);
    } catch (err) {
      console.error('draw og.png error:', err);
      res.status(404).send('');
    }
  });

  // Прислать готовую PNG-открытку комикса прямо в чат с ботом (100% работает на iPhone и Android)
  app.post('/api/draw/:id/send-card', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const botToken = process.env.TELEGRAM_BOT_TOKEN;
      if (!botToken) return res.status(503).json({ error: 'Бот временно недоступен' });

      const chain = await DrawChain.findOne({ _id: req.params.id, status: 'finished', hidden: false }).lean();
      if (!chain) return res.status(404).json({ error: 'Комикс не найден' });
      if (!(chain.participants || []).includes(myId)) {
        return res.status(403).json({ error: 'Этот комикс доступен только его участникам' });
      }

      const png = await buildComicOgPng(chain);
      const lastText = chain.steps?.[chain.steps.length - 1]?.text || 'Смешной финал';
      const caption =
        `🎨 <b>Открытка из «Нарисуй!» готова!</b>\n\n` +
        `Было: «${escapeHtml(chain.prompt)}» → Стало: «${escapeHtml(lastText)}» 😂\n\n` +
        `Сохрани фото и делись в Threads или с друзьями!`;

      const form = new FormData();
      form.append('chat_id', String(myId));
      form.append('caption', caption);
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), `gulyai-comic-${String(chain._id).slice(-5)}.png`);

      const tgRes = await telegramFetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
        method: 'POST',
        body: form
      });
      const tgJson: any = await tgRes.json().catch(() => ({}));
      if (!tgRes.ok || !tgJson?.ok) {
        if (tgRes.status === 403) markCannotMessage(myId);
        return res.status(400).json({
          error: 'Открой чат с @yesminsk_app_bot и нажми «Старт», чтобы бот мог прислать тебе картинку'
        });
      }
      markCanMessage(myId);
      res.json({ ok: true });
    } catch (err) {
      console.error('draw send-card error:', err);
      res.status(500).json({ error: 'Не получилось прислать открытку' });
    }
  });

  // Лобби игры «Нарисуй!»
  app.get('/api/draw/lobby', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const today = startOfMinskDay();

      const [activeChains, finishedToday, totalFinished, stepsAgg, playersAgg, myDocs] = await Promise.all([
        DrawChain.countDocuments({ status: 'open', hidden: false, 'steps.0': { $exists: true } }),
        DrawChain.countDocuments({ status: 'finished', hidden: false, finishedAt: { $gte: today } }),
        DrawChain.countDocuments({ status: 'finished', hidden: false }),
        DrawChain.aggregate([
          { $match: { hidden: false, 'steps.0': { $exists: true } } },
          { $project: { n: { $size: '$steps' } } },
          { $group: { _id: null, total: { $sum: '$n' } } }
        ]),
        DrawChain.aggregate([
          { $match: { hidden: false, 'participants.0': { $exists: true } } },
          { $unwind: '$participants' },
          { $group: { _id: '$participants' } },
          { $count: 'n' }
        ]),
        DrawChain.find(
          { participants: myId, hidden: false, 'reports.from': { $ne: myId } },
          { status: 1, prompt: 1, maxSteps: 1, 'steps.idx': 1, 'steps.text': 1, 'steps.firstName': 1, 'steps.cityName': 1, 'steps.areaName': 1, seenBy: 1, finishedAt: 1, updatedAt: 1 }
        )
          .sort({ updatedAt: -1 })
          .limit(12)
          .lean()
      ]);

      const totalSteps = stepsAgg[0]?.total || 0;
      const totalPlayers = playersAgg[0]?.n || 0;

      const myComics = myDocs.map((c: any) => {
        const lastStep = c.steps?.[c.steps.length - 1];
        const unseen = c.status === 'finished' && !(c.seenBy || []).includes(myId);
        return {
          id: String(c._id),
          status: c.status,
          prompt: c.status === 'finished' ? c.prompt : null,
          lastGuess: c.status === 'finished' ? lastStep?.text || '' : null,
          stepsCount: c.steps?.length || 0,
          maxSteps: c.maxSteps || MAX_STEPS,
          authors: (c.steps || []).map((s: any) => {
            const name = s.firstName || 'Участник';
            const city = stepShortCity(s);
            return city ? `${name} (${city})` : name;
          }),
          unseen,
          finishedAt: c.finishedAt || null
        };
      });

      const unseenReady = myComics.filter((c) => c.unseen).length;
      res.json({ activeChains, finishedToday, totalFinished, totalSteps, totalPlayers, unseenReady, myComics });
    } catch (err) {
      console.error('draw lobby error:', err);
      res.status(500).json({ error: 'Не получилось загрузить игру' });
    }
  });

  // Взять один ход (нарисовать или угадать) — без ожидания очереди!
  app.post('/api/draw/take', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const user = await User.findOne({ telegramId: myId }, { isBanned: 1, blockedUsers: 1, cityId: 1 }).lean();
      if (user?.isBanned) return res.status(403).json({ error: 'Доступ ограничен' });

      const now = new Date();
      const lockUntil = new Date(now.getTime() + LOCK_MS);
      const blocked = user?.blockedUsers || [];
      const myCityId = (user?.cityId || 'minsk').trim().toLowerCase() || 'minsk';

      // Освобождаем прошлую бронь этого же игрока и удаляем просроченные пустые черновики (0 шагов)
      await Promise.all([
        DrawChain.updateMany({ 'lock.telegramId': myId }, { $set: { lock: null } }),
        DrawChain.deleteMany({ 'steps.0': { $exists: false }, $or: [{ lock: null }, { 'lock.until': { $lt: now } }] })
      ]);

      // Ищем открытый комикс: сначала приоритетно из своего города, а если таких нет — любой открытый по Беларуси
      const baseFilter = {
        status: 'open' as const,
        hidden: false,
        'steps.0': { $exists: true },
        participants: { $nin: [myId, ...blocked] },
        'reports.from': { $ne: myId },
        $or: [{ lock: null }, { 'lock.until': { $lt: now } }]
      };
      const lockUpdate = { $set: { lock: { telegramId: myId, until: lockUntil } } };
      const lockOpts = { sort: { stepsCount: -1, updatedAt: 1 }, new: true } as const;

      const sameCityFilter =
        myCityId === 'minsk'
          ? { ...baseFilter, $and: [{ $or: [{ cityId: 'minsk' }, { cityId: { $exists: false } }, { cityId: null }] }] }
          : { ...baseFilter, cityId: myCityId };

      const candidate =
        (await DrawChain.findOneAndUpdate(sameCityFilter, lockUpdate, lockOpts).lean()) ||
        (await DrawChain.findOneAndUpdate(baseFilter, lockUpdate, lockOpts).lean());

      if (candidate) {
        const stepIdx = candidate.steps.length;
        const kind: 'draw' | 'guess' = stepIdx % 2 === 0 ? 'draw' : 'guess';
        const prev = candidate.steps[stepIdx - 1];
        return res.json({
          chainId: String(candidate._id),
          stepIdx,
          maxSteps: candidate.maxSteps,
          kind,
          prompt: kind === 'draw' ? (prev?.text || candidate.prompt) : null,
          prevImage: kind === 'guess' ? prev?.image || null : null,
          prevAuthor: prev ? { firstName: prev.firstName, age: prev.age || null, areaName: stepOriginLabel(prev) } : null
        });
      }

      // Нет открытых — создаём новый комикс с весёлым заданием и городом автора (без повторов)
      const prompt = await pickFreshPrompt(myId);
      const created = await DrawChain.create({
        status: 'open',
        maxSteps: MAX_STEPS,
        cityId: myCityId,
        prompt,
        steps: [],
        participants: [],
        lock: { telegramId: myId, until: lockUntil },
        expireAt: new Date(Date.now() + 7 * DAY_MS)
      });

      res.json({
        chainId: String(created._id),
        stepIdx: 0,
        maxSteps: MAX_STEPS,
        kind: 'draw',
        prompt,
        prevImage: null,
        prevAuthor: null
      });
    } catch (err) {
      console.error('draw take error:', err);
      res.status(500).json({ error: 'Не получилось подобрать ход' });
    }
  });

  // Сменить задание на шаге 0 (пока ещё не нарисовали)
  app.post('/api/draw/:id/reroll', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const chain = await DrawChain.findById(req.params.id);
      if (!chain || chain.status !== 'open' || chain.steps.length !== 0 || chain.lock?.telegramId !== myId) {
        return res.status(400).json({ error: 'Задание уже нельзя поменять' });
      }
      chain.prompt = await pickFreshPrompt(myId, chain.prompt);
      chain.lock = { telegramId: myId, until: new Date(Date.now() + LOCK_MS) };
      await chain.save();
      res.json({ prompt: chain.prompt });
    } catch {
      res.status(500).json({ error: 'Не получилось сменить задание' });
    }
  });

  // Снять бронь, если человек передумал
  app.post('/api/draw/:id/release', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const chain = await DrawChain.findById(req.params.id);
      if (chain && chain.lock?.telegramId === myId) {
        if (chain.steps.length === 0) {
          await DrawChain.deleteOne({ _id: chain._id });
        } else {
          chain.lock = null;
          await chain.save();
        }
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // Отправить рисунок или догадку
  app.post('/api/draw/:id/submit', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const chain = await DrawChain.findById(req.params.id);
      if (!chain || chain.status !== 'open' || chain.hidden) {
        return res.status(410).json({ error: 'Этот ход уже успели забрать. Возьми новый!' });
      }
      if (chain.participants.includes(myId)) {
        return res.status(400).json({ error: 'Ты уже участвовал(а) в этом комиксе' });
      }

      const stepIdx = chain.steps.length;
      const kind: 'draw' | 'guess' = stepIdx % 2 === 0 ? 'draw' : 'guess';
      const { image, text } = req.body || {};

      let cleanImage: string | undefined;
      let cleanText: string | undefined;

      if (kind === 'draw') {
        if (typeof image !== 'string' || !/^data:image\/(png|webp|jpeg);base64,/.test(image) || image.length > MAX_IMAGE_LEN) {
          return res.status(400).json({ error: 'Рисунок получился слишком большим или пустым' });
        }
        cleanImage = image;
      } else {
        cleanText = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (cleanText.length < 2) {
          return res.status(400).json({ error: 'Напиши хотя бы пару букв' });
        }
        const hit = checkStopWords(cleanText);
        if (hit?.level === 'review') {
          void reportStopWords(hit, 'draw', myId, [cleanText]);
        } else if (hit) {
          return res.status(400).json({ error: 'Пожалуйста, без запрещённых тем. Напиши что-нибудь весёлое!' });
        }
        const badWords = checkProfanity(cleanText);
        if (badWords) {
          return res.status(400).json({ error: 'Пожалуйста, без мата и грубостей. Напиши что-нибудь весёлое!' });
        }
      }

      const u = await User.findOne({ telegramId: myId }, { firstName: 1, age: 1, cityId: 1, cityName: 1, areaName: 1, avatarUrl: 1, photosHidden: 1 }).lean();
      const avatar = u && !u.photosHidden ? avatarFor(myId, u.avatarUrl) : '';
      const stepCityId = (u?.cityId || 'minsk').trim().toLowerCase() || 'minsk';
      const stepCityName = (u?.cityName || 'Минск').trim() || 'Минск';
      if (stepIdx === 0 && !chain.cityId) chain.cityId = stepCityId;

      chain.steps.push({
        idx: stepIdx,
        kind,
        telegramId: myId,
        firstName: u?.firstName || req.telegramUser?.first_name || 'Участник',
        age: u?.age || undefined,
        cityId: stepCityId,
        cityName: stepCityName,
        areaName: u?.areaName || '',
        avatar,
        image: cleanImage,
        text: cleanText,
        reactions: new Map(),
        createdAt: new Date()
      });
      chain.participants.push(myId);
      chain.stepsCount = chain.steps.length;
      chain.lock = null;

      let finished = false;
      if (chain.steps.length >= chain.maxSteps) {
        chain.status = 'finished';
        chain.finishedAt = new Date();
        chain.expireAt = new Date(Date.now() + 30 * DAY_MS);
        chain.seenBy.push(myId);
        finished = true;
      }

      await chain.save();

      if (finished) {
        notifyComicReady(chain, myId).catch(() => {});
        return res.json({ finished: true, comic: serializeComic(chain, myId) });
      }

      res.json({ finished: false, stepsCount: chain.steps.length, maxSteps: chain.maxSteps });
    } catch (err) {
      console.error('draw submit error:', err);
      res.status(500).json({ error: 'Не получилось сохранить ход' });
    }
  });

  // Открыть готовый комикс
  app.get('/api/draw/:id', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const chain = await DrawChain.findById(req.params.id);
      if (!chain || chain.hidden || chain.status !== 'finished') {
        return res.status(404).json({ error: 'Комикс ещё собирается или уже скрыт' });
      }
      if (!chain.participants.includes(myId)) {
        return res.status(403).json({ error: 'Этот комикс доступен только его участникам' });
      }
      if (!chain.seenBy.includes(myId)) {
        chain.seenBy.push(myId);
        await chain.save();
      }
      res.json(serializeComic(chain, myId));
    } catch {
      res.status(404).json({ error: 'Комикс не найден' });
    }
  });

  // Реакция на шаг комикса (😂 / 🔥 / ❤️)
  app.post('/api/draw/:id/react', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const stepIdx = Number(req.body?.stepIdx);
      const emoji = String(req.body?.emoji || '');
      if (!ALLOWED_REACTIONS.has(emoji)) return res.status(400).json({ error: 'Неизвестная реакция' });

      const chain = await DrawChain.findById(req.params.id);
      if (!chain || chain.status !== 'finished' || !chain.participants.includes(myId)) {
        return res.status(404).json({ error: 'Комикс не найден' });
      }
      const step = chain.steps.find((s) => s.idx === stepIdx);
      if (!step) return res.status(404).json({ error: 'Шаг не найден' });

      if (!step.reactions) step.reactions = new Map();
      const had = (step.reactions.get(emoji) || []).includes(myId);
      for (const em of ALLOWED_REACTIONS) {
        const list = (step.reactions.get(em) || []).filter((id) => id !== myId);
        step.reactions.set(em, list);
      }
      if (!had) {
        const list = step.reactions.get(emoji) || [];
        list.push(myId);
        step.reactions.set(emoji, list);
      }
      chain.markModified('steps');
      await chain.save();
      res.json(serializeComic(chain, myId));
    } catch {
      res.status(500).json({ error: 'Не получилось поставить реакцию' });
    }
  });

  // Голосование «🏆 Самый смешной шаг»
  app.post('/api/draw/:id/vote', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const stepIdx = Number(req.body?.stepIdx);

      const chain = await DrawChain.findById(req.params.id);
      if (!chain || chain.status !== 'finished' || !chain.participants.includes(myId)) {
        return res.status(404).json({ error: 'Комикс не найден' });
      }
      const step = chain.steps.find((s) => s.idx === stepIdx);
      if (!step) return res.status(404).json({ error: 'Шаг не найден' });
      if (step.telegramId === myId) return res.status(400).json({ error: 'За свой шаг голосовать нельзя 😄' });

      const hadVoted = chain.votes.some((v) => v.from === myId);
      chain.votes = chain.votes.filter((v) => v.from !== myId);
      chain.votes.push({ from: myId, stepIdx });
      await chain.save();

      if (!hadVoted) {
        notifyVoteWinner(step.telegramId, String(chain._id), chain.prompt).catch(() => {});
      }
      res.json(serializeComic(chain, myId));
    } catch {
      res.status(500).json({ error: 'Не получилось проголосовать' });
    }
  });

  // Жалоба на неуместный рисунок или подпись
  app.post('/api/draw/:id/report', telegramAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const stepIdx = Number(req.body?.stepIdx || 0);
      const chain = await DrawChain.findById(req.params.id);
      if (!chain) return res.json({ ok: true });

      if (!chain.reports.some((r) => r.from === myId)) {
        chain.reports.push({ from: myId, stepIdx, at: new Date() });
        if (chain.reports.length >= 2) chain.hidden = true;
        await chain.save();
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });
}

// Сводка для /stats
export async function drawStatsLines(): Promise<string[]> {
  const weekAgo = new Date(Date.now() - 7 * DAY_MS);
  const [totalFinished, finished7, openNow, playersAgg] = await Promise.all([
    DrawChain.countDocuments({ status: 'finished', hidden: false }),
    DrawChain.countDocuments({ status: 'finished', hidden: false, finishedAt: { $gte: weekAgo } }),
    DrawChain.countDocuments({ status: 'open', hidden: false }),
    DrawChain.aggregate([
      { $match: { hidden: false } },
      { $unwind: '$participants' },
      { $group: { _id: '$participants' } },
      { $count: 'n' }
    ])
  ]);
  const players = playersAgg[0]?.n || 0;
  if (!totalFinished && !openNow && !players) return [];
  return [`🎨 <b>Нарисуй!</b>: готовых комиксов ${totalFinished} (за 7 дн. +${finished7}), в пути ${openNow}, игроков ${players}`];
}

export async function purgeUserDrawData(telegramId: number) {
  await Promise.all([
    DrawChain.updateMany(
      {
        $or: [
          { participants: telegramId },
          { seenBy: telegramId },
          { 'votes.from': telegramId },
          { 'reports.from': telegramId }
        ]
      },
      {
        $pull: {
          participants: telegramId,
          seenBy: telegramId,
          votes: { from: telegramId },
          reports: { from: telegramId }
        }
      }
    ),
    DrawChain.updateMany({ 'lock.telegramId': telegramId }, { $set: { lock: null } }),
    DrawChain.updateMany(
      { 'steps.telegramId': telegramId },
      {
        $set: {
          'steps.$[s].telegramId': 0,
          'steps.$[s].firstName': '',
          'steps.$[s].avatar': ''
        },
        $unset: {
          'steps.$[s].age': 1,
          'steps.$[s].cityId': 1,
          'steps.$[s].cityName': 1,
          'steps.$[s].areaName': 1
        }
      },
      { arrayFilters: [{ 's.telegramId': telegramId }] }
    )
  ]);
  await DrawChain.deleteMany({ participants: { $size: 0 }, 'steps.telegramId': 0 });
}
