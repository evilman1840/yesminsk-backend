import { telegramFetch } from './i18n/telegram';
import { Express, Response } from 'express';
import { User } from './models/User';
import { Reaction } from './models/Reaction';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { captureAnalytics } from './analytics';
import { DonationSource } from './analytics/contract';
import { isAdmin } from './news';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';

const DAY = 86400000;
export const supportCampaignEnabled = () =>
  process.env.DONATION_OUTREACH_ENABLED === '1' ||
  (process.env.DONATION_OUTREACH_ENABLED === undefined && Boolean(process.env.RENDER_GIT_COMMIT));

export const supportUrl = (source: DonationSource) =>
  `https://t.me/yesminsk_app_bot/start?startapp=support_${source}`;

const signature = '🤗 Миша Спасатель';
const launchReport = 'Нас уже тысячи! За один день 170 человек общались в 85 личных чатах, а на сходках суммарно набралось 250 посещений.';
const firstMessage = [
  'Привет! Это Миша, я один делаю ГУЛЯЙ!',
  'Каждый день, даже в выходные, я уделяю проекту минимум пять часов вдобавок к основной работе. Ещё я оплачиваю серверы и платные инструменты ИИ. Ты видишь изменения почти каждый день)) Скидки, новые игры, личные чаты, да и другое.',
  'Печку ГУЛЯЙ уже поддержали > 90 человек. И мне необходима твоя помощь, чтобы продолжать.',
  signature
].join('\n\n');

async function telegram(method: string, body: object): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  try {
    const result = await telegramFetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
    });
    return result.ok;
  } catch (err: any) {
    console.warn(`⚠️ Ошибка Telegram (${method} в donationSupport):`, err?.message || err);
    return false;
  }
}

function adminIds(): number[] {
  return (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map(Number).filter(id => id > 0);
}

function promptSpacing(now: number) {
  return { supportLastPromptAt: { $not: { $gte: new Date(now - 7 * DAY) } } };
}

export async function reserveSupportPrompt(telegramId: number): Promise<boolean> {
  if (!supportCampaignEnabled()) return false;
  const now = Date.now();
  const result = await User.updateOne({
    telegramId, supportOptedOut: { $ne: true }, isSupporter: { $ne: true }, ...promptSpacing(now)
  }, { $set: { supportLastPromptAt: new Date(now) } }).catch(() => null);
  return Boolean(result?.modifiedCount);
}

export async function stopSupportMessages(telegramId: number) {
  await User.updateOne({ telegramId }, { $set: { supportOptedOut: true } });
}

export function setupDonationSupportRoutes(app: Express) {
  app.get('/api/support/status', (_req, res) => {
    res.json({ available: true, outreach: supportCampaignEnabled(), version: process.env.RENDER_GIT_COMMIT || null });
  });
  app.post('/api/support/already', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await stopSupportMessages(req.telegramUser!.id);
      res.json({ success: true });
    } catch {
      res.sendStatus(503);
    }
  });
  app.post('/api/support/feedback', telegramAuthMiddleware as any,
    rateLimit({ name: 'support-feedback', windowMs: 3600000, max: 4 }),
    async (req: AuthenticatedRequest, res: Response) => {
      const answer = typeof req.body?.answer === 'string' ? req.body.answer.trim() : '';
      if (!answer || answer.length > 500) return void res.sendStatus(400);
      const admin = adminIds()[0];
      // Отправляем только сообщение. Не сохраняем отправителя, чат, ответ или время ответа в базе.
      const delivered = admin && await telegram('sendMessage', {
        chat_id: admin, text: `Ответ про поддержку ГУЛЯЙ! (анонимно)\n\n${answer}`
      }).catch(() => false);
      res.sendStatus(delivered ? 204 : 503);
    });
}

export async function handleSupportMessage(message: any): Promise<boolean> {
  if (message.chat?.type !== 'private' || typeof message.text !== 'string') return false;
  if (/^\/support(?:@\w+)?\s*$/i.test(message.text)) {
    await sendTelegramMessage(message.chat.id, '🍩 Поддержать ГУЛЯЙ! можно картой или через ЕРИП.', 'Поддержать ГУЛЯЙ!', '?support=bot_menu');
    return true;
  }
  if (!/^\/supportreport(?:@\w+)?\s+/i.test(message.text) || !isAdmin(message.from.id)) return false;
  const report = message.text.replace(/^\/supportreport(?:@\w+)?\s+/i, '').trim().slice(0, 900);
  await User.updateOne({ telegramId: message.from.id }, { $set: { supportReport: report } });
  await sendTelegramMessage(message.chat.id, `Сохранил обновление для второго письма.\n\n${escapeHtml(report)}\n\nСсылка для отчёта в канале:\n${supportUrl('channel_report')}`);
  return true;
}

export async function handleSupportCallback(query: any): Promise<boolean> {
  if (query.data !== 'support:stop') return false;
  await stopSupportMessages(query.from.id);
  captureAnalytics(query.from.id, 'gulyai_donation_opted_out');
  await telegram('answerCallbackQuery', { callback_query_id: query.id, text: 'Больше не буду напоминать 💛' });
  return true;
}

async function runSupportMessages() {
  if (!supportCampaignEnabled()) return;
  const now = Date.now();
  const savedReport = await User.findOne({ telegramId: { $in: adminIds() }, supportReport: { $exists: true } }, { supportReport: 1 }).sort({ updatedAt: -1 }).lean();
  const report = savedReport?.supportReport || launchReport;
  const base = {
    ...promptSpacing(now),
    canMessage: true, hasAgreedToRules: true, ageConfirmed: true, isBanned: { $ne: true },
    isSupporter: { $ne: true }, supportOptedOut: { $ne: true },
    lastActiveAt: { $gte: new Date(now - 3 * DAY) }
  };
  const active = await User.find({
    ...base,
    $or: [
      { createdAt: { $lte: new Date(now - 7 * DAY), $gte: new Date(now - 21 * DAY) }, supportFirstAt: { $exists: false } },
      { supportFirstAt: { $lte: new Date(now - 14 * DAY) }, supportFirstDelivered: true, supportSecondAt: { $exists: false } }
    ]
  }).select('telegramId supportFirstAt lastActiveAt').sort({ lastActiveAt: -1 }).limit(100).lean();
  for (const user of active) {
    const second = !!user.supportFirstAt;
    if (second && user.lastActiveAt <= user.supportFirstAt!) continue;
    const dialogs = await Reaction.find({ fromTelegramId: user.telegramId, type: 'like', directChatDialogDone: true }).distinct('toTelegramId');
    if (!dialogs.length || !await Reaction.exists({ fromTelegramId: { $in: dialogs }, toTelegramId: user.telegramId, type: 'like' })) continue;
    const field = second ? 'supportSecondAt' : 'supportFirstAt';
    const claimed = await User.updateOne({ ...base, telegramId: user.telegramId, [field]: { $exists: false } }, { $set: { [field]: new Date(), supportLastPromptAt: new Date() } });
    if (!claimed.modifiedCount) continue;
    const source = second ? 'bot_week3' : 'bot_week1';
    const sent = await telegram('sendMessage', {
      chat_id: user.telegramId,
      text: second ? `Привет, это Миша!\n\n${report}\n\nС донатом ты помогаешь развитию дружбы, знакомств и сходок 💛\n\n${signature}` : firstMessage,
      reply_markup: { inline_keyboard: [
        [{ text: 'Поддержать', url: supportUrl(source) }, { text: 'Не сейчас', url: `${supportUrl(source)}_later` }]
      ] }
    }).catch(() => false);
    if (sent) {
      if (!second) await User.updateOne({ telegramId: user.telegramId }, { $set: { supportFirstDelivered: true } });
      captureAnalytics(user.telegramId, 'gulyai_donation_message_sent', { donation_source: source });
    }
  }
}

export function startDonationSupportLoop() {
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    void runSupportMessages().catch(() => {}).finally(() => { running = false; });
  }, 15 * 60 * 1000).unref();
}
