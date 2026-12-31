import { AnnouncementReceipt } from './announcements';
import type mongoose from "mongoose";
import { forgetAnalyticsUser } from './analytics';
import { Express, Response } from 'express';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { User } from './models/User';
import { DeletedAccountBan } from './models/DeletedAccountBan';
import { Event } from './models/Event';
import { MeetupMessage } from './models/MeetupMessage';
import { DirectMessage } from './models/DirectMessage';
import { Reaction } from './models/Reaction';
import { Wish, WishGroup } from './models/Wish';
import { forgetBoardgameVisits } from './wishPilot';
import { PlaceTip } from './models/Place';
import { PeopleSeen } from './models/PeopleSeen';
import { Donation } from './models/Donation';
import {forgetSupport} from './supportStore';
import { Report } from './moderation';
import { InvitationMetric } from './invitationMetrics';
import { MeetupFormEvent } from './meetupMetrics';
import { NudgeLog } from './nudges';
import { HostFollow, HostFollowPing } from './hostFollow';
import { SmartMatch, SmartUserPref, SmartFeedbackLog, SmartHostPushLog } from './smartGather';
import { RecruitPing } from './recruitHelp';
import { NearbyPing } from './nearbyInvite';
import { BuddyInvite } from './buddyInvites';
import { EventExit } from './eventLeave';
import { sendTelegramMessage, escapeHtml } from './utils/telegramNotify';
import { purgePhoto } from './utils/telegramFile';
import { formatWhen } from './eventNotify';
import { ACCOUNT_TEXTS as T } from './texts';
import { deleteAvatar } from './avatars';
import { PlaceSuggestion } from './placeSuggestions';
import { rememberDeletedAccount } from './deletedAccounts';
import { purgeUserInvites } from './invites';
import { purgeUserPhotoUploads } from './photoModeration';
import { purgeUserGameScores } from './gameScores';
import { purgeUserGameMatches } from './games';
import { purgeUserSeaMatches } from './sea';
import { purgeUserDrawData } from './draw';
import { purgeUserPolls } from './polls';
import { purgeUserSerialViews } from './serial';
import { purgeUserCoffeeWins } from './coffee';
import { purgeUserReturnTest } from './returnTest';

/**
 * Удалить себя из приложения: анкета, фото, желания, реакции, советы, донаты, игры, опросы,
 * приглашения и жалобы удаляются (остаётся короткая запись без анкеты — deletedAccounts.ts,
 * и минимальная запись о блокировке при её наличии — DeletedAccountBan);
 * свои сходки отменяются (участникам пишет бот), из чужих — выписываем.
 * Если открыть приложение снова — начнётся с чистого листа
 */
export function setupAccountRoutes(app: Express) {
  app.delete('/api/users/me', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const myId = req.telegramUser!.id;
      const me = await User.findOne({ telegramId: myId });
      if (!me) return res.sendStatus(204);

      // Свои сходки: предстоящим участникам — «Сходка отменена»
      const mine = await Event.find({ 'creator.telegramId': myId });
      for (const ev of mine) {
        if (!ev.isActive || ev.dateTime.getTime() < Date.now()) continue;
        for (const p of ev.participants) {
          if (p.telegramId === myId) continue;
          sendTelegramMessage(p.telegramId, T.eventCancelled(escapeHtml(ev.title), formatWhen(ev.dateTime)), T.findOther, '?tab=events');
        }
      }
      const photoFileIds = [
        ...new Set(
          [...(me.photos || []), ...mine.flatMap((ev) => ev.photos || [])].filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          )
        )
      ];
      await Event.deleteMany({ 'creator.telegramId': myId });
      // Из чужих сходок — выписываем (и убираем мои отзывы, лайки и отмены)
      await Promise.all([
        Event.updateMany({ 'participants.telegramId': myId }, { $pull: { participants: { telegramId: myId } } }),
        Event.updateMany({ 'feedback.telegramId': myId }, { $pull: { feedback: { telegramId: myId } } }),
        Event.updateMany({ 'cancellations.telegramId': myId }, { $pull: { cancellations: { telegramId: myId } } }),
        Event.updateMany({ $or:[{likedBy:myId},{'watchers.id':myId},{'timeRequests.telegramId':myId}] }, { $pull: { likedBy: myId, watchers:{id:myId}, timeRequests:{telegramId:myId} } }),
        WishGroup.updateMany(
          {
            $or: [
              { 'proposal.no': myId },
              { 'proposal.notify': myId },
              { 'proposal.options.yes': myId },
              { [`proposal.timeAsk.${myId}`]: { $exists: true } }
            ]
          },
          {
            $pull: {
              'proposal.no': myId,
              'proposal.notify': myId,
              'proposal.options.$[].yes': myId
            },
            $unset: { [`proposal.timeAsk.${myId}`]: 1 }
          }
        )
      ]);

      // Короткая запись о прежней анкете: чтобы удаление не обнуляло жалобы и счётчик 👋. Сбой здесь удалению не мешает
      try {
        const reportsOnMe = await Report.find({ targetType: 'user', targetId: String(myId) }, { reason: 1, status: 1 }).lean();
        await rememberDeletedAccount({ telegramId: myId, createdAt: (me as any).createdAt }, reportsOnMe);
      } catch (err: any) {
        console.warn('⚠️ Запись об удалённом аккаунте:', err?.message || err);
      }

      await Promise.all([
        AnnouncementReceipt.deleteMany({ account: me._id }),
        User.db.collection('newYear2027Letters').deleteOne({ _id: me._id }),
        forgetSupport(me._id as mongoose.Types.ObjectId),
        MeetupMessage.deleteMany({ $or: [
          { eventId: { $in: mine.map((event) => event._id) } },
          { askerId: myId }, { hostId: myId }, { senderId: myId }
        ] }),
        DirectMessage.deleteMany({ $or: [{ senderId: myId }, { recipientId: myId }] }),
        Reaction.deleteMany({ $or: [{ fromTelegramId: myId }, { toTelegramId: myId }] }),
        Wish.deleteMany({ telegramId: myId }),
        forgetBoardgameVisits(me._id),
        PlaceTip.deleteMany({ telegramId: myId }),
        PeopleSeen.deleteMany({ $or: [{ viewerId: myId }, { userId: myId }] }),
        Donation.deleteMany({ telegramId: myId }),
        Report.deleteMany({ $or: [{ fromTelegramId: myId }, { targetType: 'user', targetId: String(myId) }] }),
        InvitationMetric.deleteMany({ telegramId: myId }),
        MeetupFormEvent.deleteMany({ telegramId: myId }),
        NudgeLog.deleteMany({ telegramId: myId }),
        HostFollow.deleteMany({ $or: [{ followerId: myId }, { hostId: myId }] }),
        HostFollowPing.deleteMany({ $or: [{ hostId: myId }, { toId: myId }] }),
        SmartMatch.deleteMany({ $or: [{ hostId: myId }, { toId: myId }] }),
        SmartUserPref.deleteMany({ telegramId: myId }),
        SmartFeedbackLog.deleteMany({ telegramId: myId }),
        SmartHostPushLog.deleteMany({ telegramId: myId }),
        RecruitPing.deleteMany({ toId: myId }),
        NearbyPing.deleteMany({ toId: myId }),
        BuddyInvite.deleteMany({ $or: [{ fromId: myId }, { toId: myId }] }),
        EventExit.deleteMany({ $or: [{ creatorId: myId }, { byId: myId }] }),
        PlaceSuggestion.deleteMany({ telegramId: myId }),
        deleteAvatar(myId),
        ...photoFileIds.map((fileId) => purgePhoto(fileId)),
        purgeUserInvites(myId),
        purgeUserPhotoUploads(myId),
        purgeUserGameScores(myId),
        purgeUserGameMatches(myId),
        purgeUserSeaMatches(myId),
        purgeUserDrawData(myId),
        purgeUserPolls(myId),
        purgeUserSerialViews(myId),
        purgeUserCoffeeWins(myId),
        purgeUserReturnTest(myId)
      ]);
      await forgetAnalyticsUser(myId).catch(() => {});
      const removed = await User.deleteOne({ _id: me._id, isBanned: { $ne: true } });
      if (!removed.deletedCount) {
        // Блокировку фиксируем в той же транзакции, которая удаляет анкету.
        // Перечитываем её статус на случай решения модератора во время удаления.
        await User.db.transaction(async (session) => {
          const current = await User.findById(me._id, { isBanned: 1 }).session(session).lean();
          if (!current) return;
          if (current.isBanned) {
            await DeletedAccountBan.updateOne({ _id: myId }, { $setOnInsert: { _id: myId } }, { upsert: true, session });
          }
          await User.deleteOne({ _id: me._id }, { session });
        });
      }
      console.log(`🗑 Аккаунт удалён по просьбе пользователя`);
      res.sendStatus(204);
    } catch (err: any) {
      console.warn('⚠️ Удаление аккаунта:', err?.message || err);
      res.status(500).json({ error: T.failed });
    }
  });
}
