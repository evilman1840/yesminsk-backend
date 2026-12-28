import type { Express, Response } from 'express';
import { Schema, model } from 'mongoose';
import { News } from './models/News';
import { User } from './models/User';
import { Case, Pref, enabled } from './supportStore';
import { LEGAL_VERSION } from './legalVersion';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';

export const chatLaunchId = '6b327742f21dac038b911dc7';
const day = 86400000;
export const launchText = `💌 Теперь можно написать прямо в ГУЛЯЙ!

Есть идея, как сделать приложение лучше? Что-то сломалось? Кто-то ведёт себя неприятно? Или просто хочется задать вопрос?

Для этого появился «Чат с ГУЛЯЙ!» 🧡

Найти его можно в меню ☰ или в самом верху списка личных чатов.

Переписка приватная. Другие пользователи её не увидят. Ответим, как только сможем, иногда нужно будет немного подождать.

Многое в ГУЛЯЙ! уже появилось благодаря вашим идеям. И мне очень хочется, чтобы мы продолжали делать его вместе.

Так что не стесняйся писать 🤗

🤗 Миша Спасатель`;

// One stable id per release. Restarting Render cannot extend the window or undo /delnews.
export async function publishChatLaunch(now = new Date()) {
  if (!enabled()) return;
  await News.updateOne(
    { _id: chatLaunchId },
    {
      $setOnInsert: {
        text: launchText,
        photos: [],
        isPublished: true,
        createdAt: now,
        updatedAt: now,
        announcement: {
          target: 'contact',
          title: 'Теперь можно написать в ГУЛЯЙ!',
          summary: 'Есть идея, вопрос или что-то пошло не так? Напиши нам прямо здесь.',
          until: new Date(+now + 14 * day)
        }
      }
    },
    { upsert: true, timestamps: false }
  );
}

// Unique per account incarnation. No Telegram id, device data or message text.
export const AnnouncementReceipt = model(
  'AnnouncementReceipt',
  new Schema({
    _id: String,
    account: { type: Schema.Types.ObjectId, required: true, index: true },
    opened: Boolean,
    expires: { type: Date, required: true, expires: 0 }
  })
);

export function setupAnnouncements(app: Express) {
  app.post(
    '/api/announcements',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'объявления', max: 30, windowMs: 60000 }),
    async (req: AuthenticatedRequest, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      const { id, action } = req.body || {};
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || !['state', 'claim', 'open'].includes(action)) {
        return res.sendStatus(400);
      }
      try {
        const [me, item] = await Promise.all([
          User.findOne(
            {
              telegramId: req.telegramUser!.id,
              hasAgreedToRules: true,
              isBanned: { $ne: true },
              legalVersion: LEGAL_VERSION
            },
            '_id'
          ).lean(),
          News.findOne(
            { _id: id, isPublished: true, 'announcement.until': { $gt: new Date() } },
            'announcement'
          ).lean()
        ]);
        if (!me) return res.sendStatus(403);
        const promo = item?.announcement;
        const skip = { show: false, opened: true };
        if (!promo || (promo.target === 'contact' && !enabled())) return res.json(skip);
        const account = me._id;
        const key = String(account) + ':' + id;
        const fields = { account, expires: promo.until };
        if (action === 'open') {
          await AnnouncementReceipt.updateOne(
            { _id: key },
            { $set: { ...fields, opened: true } },
            { upsert: true }
          );
          return res.json(skip);
        }
        const receipt = await AnnouncementReceipt.findById(key).lean();
        if (receipt?.opened) return res.json(skip);
        if (
          id === chatLaunchId &&
          ((await Case.exists({ account, preview: { $ne: true } })) || (await Pref.exists({ account })))
        ) {
          return res.json(skip);
        }
        if (receipt) return res.json({ show: false, opened: false });
        if (action === 'claim') {
          const saved = await AnnouncementReceipt.updateOne(
            { _id: key },
            { $setOnInsert: fields },
            { upsert: true }
          );
          if (!saved.upsertedCount) return res.json({ show: false, opened: false });
        }
        return res.json({ show: true, opened: false });
      } catch (error: any) {
        if (error?.code === 11000) return res.json({ show: false, opened: false });
        return res.sendStatus(503);
      }
    }
  );
}
