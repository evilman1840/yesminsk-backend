import sharp from 'sharp';
import { checkedBytes } from './photoAccess';
import { hasVisiblePhoto } from './preferences';
import { getPhoto, limited } from './utils/telegramFile';
import { BanEvidence } from './models/BanEvidence';
import { Types } from 'mongoose';
import { memberPortrait } from './avatars';
import { Report, REASONS } from './moderation';
import { User } from './models/User';
import { DirectMessage } from './models/DirectMessage';
import { Audit, Case } from './supportStore';

// Only a case-derived account can be passed here. Never send photo URLs or file IDs.
export async function inspectPhoto(account: Types.ObjectId, index: number) {
  const user = await User.findById(account, 'telegramId avatarUrl photos photosHidden').lean();
  if (!user || user.photosHidden) return null;
  const main = hasVisiblePhoto(user);
  const photos = (user.photos || []).slice(0, 5);
  const count = Number(main) + photos.length;
  if (!count) return { count };
  if (index >= count) return null;
  const first = main && index === 0;
  const source = first ? (user.avatarUrl.startsWith('https://') ? 'telegram' : 'main') : 'extra';
  const file = photos[index - Number(main)];
  const bytes = first ? await checkedBytes(user) : (await getPhoto(file))?.body;
  if (!bytes) return { count, source };
  const image = await limited(() => sharp(bytes, { limitInputPixels: 16_000_000 })
    .rotate().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 }).toBuffer());
  return { count, source, image: 'data:image/webp;base64,' + image.toString('base64') };
}

type Request =
  { action: 'member' } | { action: 'reports'; before?: string } | { action: 'evidence'; report: string };

// Only called after owner authorization and case lookup. Never take a participant ID from the client.
export async function inspectMember(account: Types.ObjectId, request: Request) {
  const member = await User.findById(
    account,
    'telegramId firstName age ageConfirmed cityName bio goals isBanned createdAt hiddenByReports photosHidden'
  ).select(request.action === 'member' ? '+banHistory' : '').lean();
  if (!member) return null;
  const since = (member as { createdAt?: Date }).createdAt;
  const target = {
    targetType: 'user',
    targetId: String(member.telegramId),
    ...(since ? { createdAt: { $gte: since } } : {})
  };
  if (request.action === 'member') {
    const ids = (member.banHistory || []).flatMap(b => b.evidenceId ? [b.evidenceId] : []);
    const [count, portrait, evidence] = await Promise.all([
      Report.countDocuments(target),
      memberPortrait(account).catch(() => ''),
      ids.length ? BanEvidence.find({ account, _id: { $in: ids }, expiresAt: { $gt: new Date() } },
        'words text').lean() : []
    ]);
    const details = new Map(evidence.map(e => [String(e._id), { words: e.words, text: e.text }]));
    return {
      name: member.firstName || 'Участник',
      telegramId: member.telegramId,
      age: member.ageConfirmed ? member.age : undefined,
      city: member.cityName,
      bio: member.bio,
      goals: member.goals,
      joined: since,
      portrait,
      count,
      banned: !!member.isBanned,
      bans: (member.banHistory || []).slice().reverse().map(({ at, ban, reason, source, evidenceId }) => ({
        at, ban, reason, source, ...(ban && evidenceId ? { evidence: details.get(String(evidenceId)) } : {})
      })),
      hidden: !!member.hiddenByReports,
      photosHidden: !!member.photosHidden
    };
  }
  if (request.action === 'evidence') {
    const report = await Report.findOne(
      { ...target, _id: request.report },
      'evidence fromTelegramId createdAt'
    ).lean();
    if (!report) return null;
    const reporter = await User.exists({
      telegramId: report.fromTelegramId,
      $or: [{ createdAt: { $lte: report.createdAt } }, { createdAt: null }]
    });
    if (!reporter) return { lines: [] };
    const lines = await DirectMessage.find(
      {
        _id: { $in: report.evidence || [] },
        expiresAt: { $gt: new Date() },
        $or: [
          { senderId: member.telegramId, recipientId: report.fromTelegramId },
          { senderId: report.fromTelegramId, recipientId: member.telegramId }
        ]
      },
      'text createdAt senderId'
    )
      .sort({ _id: 1 })
      .lean();
    return {
      lines: lines.map((m) => ({
        from: m.senderId === member.telegramId ? 'Участник' : 'Заявитель',
        at: m.createdAt,
        text: m.text
      }))
    };
  }
  const rows = await Report.find(
    { ...target, ...(request.before ? { _id: { $lt: request.before } } : {}) },
    'fromTelegramId reason comment status createdAt evidence'
  )
    .sort({ _id: -1 })
    .limit(11)
    .lean();
  const page = rows.slice(0, 10);
  const authors = await User.find(
    { telegramId: { $in: page.map((r) => r.fromTelegramId) } },
    'telegramId firstName createdAt'
  ).lean();
  // Audit records describe commands in the app, not confirmed dates for bans issued by the bot.
  const cases = await Case.distinct('_id', {
    preview: { $ne: true },
    $or: [{ account, topic: 'appeal' }, { report: { $in: page.map((r) => r._id) } }]
  });
  const actions = cases.length
    ? await Audit.find({ subject: { $in: cases }, action: { $in: ['moderate:ban', 'unban'] } }, 'action at')
        .sort({ at: -1 })
        .limit(20)
        .lean()
    : [];
  return {
    more: rows.length > 10,
    actions: actions.map((a) => ({ at: a.at, ban: a.action === 'moderate:ban' })),
    items: page.map((r) => {
      const author = authors.find((u) => u.telegramId === r.fromTelegramId);
      const created = (author as { createdAt?: Date } | undefined)?.createdAt;
      const valid = author && (!created || created <= r.createdAt);
      return {
        id: String(r._id),
        at: r.createdAt,
        reason: REASONS[r.reason],
        status: r.status,
        comment: r.comment,
        author: valid ? author.firstName : 'Аккаунт недоступен',
        authorId: valid ? author.telegramId : undefined,
        evidence: !!r.evidence?.length
      };
    })
  };
}
