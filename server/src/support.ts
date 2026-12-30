import { inspectMember, inspectPhoto } from './supportMember';
import { Express, Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AuthenticatedRequest, telegramAuthMiddleware } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { User } from './models/User';
import { Event } from './models/Event';
import { DirectMessage } from './models/DirectMessage';
import { removeUserPhotos, removeEventPhotos } from './photoModeration';
import { Report, REASONS, banUser, clearUser, clearEvent, removeEvent, unbanUser } from './moderation';
import { LEGAL_VERSION } from './legalVersion';
import { sendTelegramMessage, escapeHtml } from './utils/telegramNotify';
import { hasVisiblePhoto } from './preferences';
import { memberPortrait, supportPortrait } from './avatars';
import {
  Case,
  Grant,
  Audit,
  Pref as LivePref,
  PreviewPref,
  canPreview,
  DAY,
  owner,
  enabled,
  topics,
  live,
  wake,
  launch,
  alertTeam,
  changes
} from './supportStore';

const id = z.string().regex(/^[a-f0-9]{24}$/);
const base = { desk: z.boolean().default(false) };
const category = z.enum(['question', 'bug', 'idea']);
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary'), wait: z.boolean().optional() }),
  z.strictObject({ action: z.literal('prefs'), notify: z.boolean(), news: z.boolean(), pushNews: z.boolean() }),
  z.strictObject({
    action: z.literal('list'),
    ...base,
    topic: z.enum(topics).optional(),
    state: z.enum(['pending', 'waiting', 'closed', 'unread']).optional(),
    offset: z.number().int().min(0).max(10000).default(0)
  }),
  z.strictObject({ action: z.literal('open'), ...base, id, version: z.string().max(80).optional() }),
  z.strictObject({ action: z.literal('read'), ...base, id, size: z.number().int().positive() }),
  z.strictObject({
    action: z.literal('send'),
    ...base,
    id: id.optional(),
    to: id.optional(),
    topic: z.enum(topics).optional(),
    key: z.string().uuid(),
    text: z.string().trim().min(1).max(1000)
  }),
  z.strictObject({
    action: z.literal('status'),
    id,
    state: z.enum(['pending', 'waiting', 'closed']),
    size: z.number().int()
  }),
  z.strictObject({ action: z.literal('lookup'), telegram: z.number().int().positive() }),
  z.strictObject({ action: z.literal('team') }),
  z.strictObject({
    action: z.literal('grant'),
    account: id,
    topics: z.array(category).max(3),
    reply: z.boolean()
  }),
  z.strictObject({
    action: z.literal('moderate'),
    id,
    reason: z.string().trim().min(1).max(240).optional(),
    decision: z.enum(['ban', 'dismiss', 'hide', 'removePhotos', 'restorePhotos', 'unban'])
  }),
  z.strictObject({ action: z.literal('member'), id }),
  z.strictObject({ action: z.literal('reports'), id, before: id.optional() }),
  z.strictObject({ action: z.literal('evidence'), id, report: id }),
  z.strictObject({ action: z.literal('profilePhoto'), id, side: z.enum(['member', 'target']), index: z.number().int().min(0).max(5) }),
  z.strictObject({ action: z.literal('context'), id })
]);
const userFields = {
  telegramId: 1,
  firstName: 1,
  isBanned: 1,
  hasAgreedToRules: 1,
  legalVersion: 1,
  canMessage: 1,
  photosHidden: 1
};
const accountId = (v: unknown) => new Types.ObjectId(String(v));
const bad = (res: Response, code = 403, error = 'Нет доступа к обращению') => res.status(code).json({ error });
const info = (u: { _id: unknown; firstName?: string }) => ({
  account: String(u._id),
  name: u.firstName || 'Участник'
});
const meta = 'topic at state urgent size userRead teamRead lastTeam lastUser account';
// Only a short-lived presence hint. Never use it to authorize access.
const viewing = new Map<string, number>();
function visited(id: string, desk: boolean) {
  viewing.set(id + desk, Date.now());
}
setInterval(() => {
  for (const [k, v] of viewing) if (Date.now() - v > 6000) viewing.delete(k);
}, 10000).unref();
const minutes = new Map<string, number[]>();
function allow(key: string, limit: number, period: number) {
  const now = Date.now(),
    times = (minutes.get(key) || []).filter((n) => n > now - period);
  if (times.length >= limit) return false;
  times.push(now);
  minutes.set(key, times);
  return true;
}
setInterval(() => {
  for (const [k, v] of minutes) if (v[v.length - 1] < Date.now() - 3600000) minutes.delete(k);
}, 3600000).unref();
async function notifyUser(
  user: { _id: unknown; telegramId: number; canMessage?: boolean },
  name: string,
  news: boolean,
  caseId: string,
  preview: boolean
) {
  if (user.canMessage === false) return;
  const pref = await (preview ? PreviewPref : LivePref).findOne({ account: user._id }).lean();
  if (news ? !pref?.news || !pref.pushNews : pref?.notify === false) return;
  const title = news ? '📰 <b>Новость от ГУЛЯЙ!</b>' : '🧡 <b>Тебе пишет ' + escapeHtml(name) + '</b>';
  await sendTelegramMessage(
    user.telegramId,
    title +
      '\n\n' +
      (news
        ? 'Открой новость в приложении.'
        : 'Новое личное сообщение в чате с ГУЛЯЙ!\nТекст виден только в приложении.'),
    news ? 'Читать новость' : 'Открыть чат 💬',
    launch('contact_' + caseId)
  );
}
function waitForChange(key: string, res: Response) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      changes.off(key, finish);
      res.off('close', finish);
      resolve();
    };
    const timer = setTimeout(finish, 15000);
    changes.once(key, finish);
    res.once('close', finish);
  });
}
export function setupSupport(app: Express, mode: 'live' | 'preview' = 'live') {
  const preview = mode === 'preview';
  if (preview && process.env.NODE_ENV !== 'test') throw Error('Preview is test-only');
  const Pref = preview ? PreviewPref : LivePref;
  // Mounted before banGuard only for this exact route. Banned accounts have a separate, restricted action set.
  app.post(
    '/api/contact',
    telegramAuthMiddleware as any,
    rateLimit({ name: 'связь', max: 100, windowMs: 60000 }),
    async (req: AuthenticatedRequest, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        if (!req.headers['x-telegram-init-data'] || !process.env.TELEGRAM_BOT_TOKEN) return bad(res, 401);
        if (preview ? !canPreview(req.telegramUser!.id) : !enabled()) return bad(res, 404, 'Чат пока недоступен');
        const parsed = input.safeParse(req.body);
        if (!parsed.success) return bad(res, 400, 'Проверь сообщение');
        const p = parsed.data;
        const tid = req.telegramUser!.id;
        // A preview never resolves a real recipient, grants access or applies a moderation decision.
        if (preview && !['summary', 'prefs', 'list', 'open', 'read', 'send', 'status'].includes(p.action))
          return bad(res);
        if (preview && p.action === 'send' && p.to) return bad(res);
        // Only "Написать себе". Wait before loading account state and notifying either channel.
        if (preview && p.action === 'send' && p.desk && !p.id && p.topic === 'question') {
          await new Promise<void>((resolve) => setTimeout(resolve, 10_000));
        }
        if (p.action === 'summary' && p.wait) {
          await waitForChange('u' + tid, res);
          if (res.destroyed) return;
        }
        const me = await User.findOne({ telegramId: tid }, userFields).lean();
        if (
          !me ||
          (preview && me.isBanned) ||
          (!me.isBanned && (!me.hasAgreedToRules || me.legalVersion !== LEGAL_VERSION))
        )
          return bad(res);
        const account = accountId(me._id),
          banned = !!me.isBanned,
          root = !banned && tid === owner();
        const grant = !root && !banned ? await Grant.findOne({ account }).lean() : null;
        const scopes = root
          ? [...topics]
          : grant?.topics.filter((t) => ['idea', 'bug', 'question'].includes(t)) || [];
        const reply = root || !!grant?.reply;
        const audit = (action: string, subject: Types.ObjectId) =>
          Audit.create({ actor: account, action, subject });
        const isolation = preview ? { preview: true, report: null } : { preview: { $ne: true } };
        const mine = { account, ...isolation, ...live(), ...(banned ? { topic: 'appeal' } : {}) };
        // A conversation started by the owner may involve the second party to a report.
        const staff = {
          ...isolation,
          ...live(),
          ...(!root ? { ownerOnly: { $ne: true } } : {}),
          topic: { $in: scopes },
          account: preview ? account : { $ne: account }
        };
        const unread = (desk: boolean) => ({
          $expr: { $gt: desk ? ['$lastUser', '$teamRead'] : ['$lastTeam', '$userRead'] }
        });
        if (p.action === 'summary') {
          const [fresh, count, prefs] = await Promise.all([
            Case.findOne({ ...mine, ...(!banned ? { topic: { $ne: 'news' } } : {}), ...unread(false) })
              .sort({ at: -1 })
              .select(meta)
              .lean(),
            scopes.length ? Case.countDocuments({ ...staff, state: 'pending' }) : 0,
            Pref.findOne({ account }, 'news pushNews notify').lean()
          ]);
          return res.json({
            root,
            preview,
            scopes,
            reply,
            count,
            fresh: fresh ? { id: fresh._id, n: fresh.lastTeam } : null,
            prefs: { notify: prefs?.notify !== false, news: !!prefs?.news, pushNews: !!prefs?.pushNews }
          });
        }
        if (banned && !['send', 'list', 'open', 'read'].includes(p.action)) return bad(res);
        if (p.action === 'prefs') {
          await Pref.updateOne(
            { account },
            { $set: { notify: p.notify, news: p.news, pushNews: p.news && p.pushNews } },
            { upsert: true }
          );
          return res.json({ ok: true });
        }
        if (p.action === 'lookup' || p.action === 'grant' || p.action === 'team') {
          if (!root) return bad(res);
          if (p.action === 'team') {
            const grants = await Grant.find().lean();
            const users = await User.find(
              { _id: { $in: grants.map((g) => g.account) } },
              { firstName: 1, isBanned: 1 }
            ).lean();
            return res.json({
              items: users.map((u) => ({
                ...info(u),
                banned: !!u.isBanned,
                topics: grants.find((g) => g.account.equals(String(u._id)))?.topics,
                reply: grants.find((g) => g.account.equals(String(u._id)))?.reply
              }))
            });
          }
          const target = await User.findOne(
            p.action === 'lookup' ? { telegramId: p.telegram } : { _id: p.account },
            userFields
          ).lean();
          if (!target || target.telegramId === tid) return bad(res, 404, 'Аккаунт не найден');
          const to = accountId(target._id);
          if (p.action === 'lookup') {
            await audit('lookup', to);
            return res.json({ ...info(target), banned: !!target.isBanned });
          }
          if (!p.topics.length) await Grant.deleteOne({ account: to });
          else {
            if (target.isBanned || !target.hasAgreedToRules) return bad(res);
            await Grant.updateOne(
              { account: to },
              { $set: { topics: p.topics, reply: p.reply } },
              { upsert: true }
            );
          }
          await audit('grant:' + p.topics.join(',') + ':' + p.reply, to);
          changes.emit('u' + target.telegramId);
          return res.json({ ok: true });
        }
        if (p.action === 'member' || p.action === 'reports' || p.action === 'evidence') {
          if (!root || preview) return bad(res);
          const thread = await Case.findOne({ ...staff, _id: p.id }, 'account').lean();
          if (!thread) return bad(res, 404);
          await audit(p.action, thread._id);
          const result = await inspectMember(thread.account, p);
          return result ? res.json(result) : bad(res, 404);
        }
        if (p.action === 'profilePhoto' && !root) return bad(res);
        if (!root && (p.action === 'moderate' || p.action === 'context')) return bad(res);
        const desk = 'desk' in p ? p.desk : true;
        if (desk && (!scopes.length || (!reply && ['send', 'status', 'read'].includes(p.action)))) return bad(res);
        const scope = desk ? staff : mine;
        if (p.action === 'list') {
          if (p.topic && (!desk || !scopes.includes(p.topic))) return bad(res);
          const rows = await Case.find({
            ...scope,
            ...(p.topic ? { topic: p.topic } : {}),
            ...(p.state === 'unread' ? unread(desk) : p.state ? { state: p.state } : {})
          })
            .sort({ ...(desk ? { urgent: -1 as const } : {}), at: -1, _id: -1 })
            .skip(p.offset)
            .limit(41)
            .select(meta)
            .lean();
          const users = desk
            ? await User.find({ _id: { $in: rows.map((r) => r.account) } }, { firstName: 1 }).lean()
            : [];
          return res.json({
            more: rows.length > 40,
            items: rows.slice(0, 40).map((r) => ({
              id: r._id,
              topic: r.topic,
              state: r.state,
              at: r.at,
              urgent: r.urgent,
              unread: desk ? r.lastUser > r.teamRead : r.lastTeam > r.userRead,
              name: users.find((u) => String(u._id) === String(r.account))?.firstName
            }))
          });
        }
        // Check authorization before returning even an unchanged marker. Poll only metadata.
        if (p.action === 'open' && p.version) {
          const snapshot = await Case.findOne({ ...scope, _id: p.id })
            .select(meta)
            .lean();
          if (!snapshot) return bad(res, 404);
          if (!desk || reply) visited(p.id, desk);
          if (p.version === [snapshot.size, snapshot.teamRead, snapshot.userRead, snapshot.state].join(':'))
            return res.json({ unchanged: true });
        }
        let c = p.id ? await Case.findOne({ ...scope, _id: p.id }) : null;
        if (p.id && !c) return bad(res, 404);
        if (p.action === 'send') {
          if (!preview && root && !desk) return bad(res);
          if (!allow('m' + tid, desk ? 45 : 10, 60000) || !allow('h' + tid, desk ? 600 : 60, 3600000))
            return bad(res, 429, 'Слишком много сообщений. Попробуй чуть позже');
          const topic = c?.topic || p.topic || 'question';
          if (p.id && (p.to || p.topic)) return bad(res);
          if (
            !c &&
            (desk
              ? !root || (!preview && !p.to) || !['news', 'question'].includes(topic)
              : p.to ||
                (banned
                  ? topic !== 'appeal'
                  : !(preview && topic === 'appeal') && !['idea', 'bug', 'question', 'complaint'].includes(topic)))
          )
            return bad(res);
          const target = desk && !preview ? await User.findById(c?.account || p.to, userFields).lean() : me;
          if (
            !target ||
            (desk && !target.hasAgreedToRules) ||
            (desk && !preview && target.telegramId === tid) ||
            (desk && target.isBanned && topic !== 'appeal')
          )
            return bad(res);
          const to = accountId(target._id);
          if (desk && topic === 'news' && !(await Pref.exists({ account: to, news: true })))
            return bad(res, 409, 'Новости в чате отключены');
          const key = (desk ? 'd' + account : 'u') + p.key;
          if (!c) c = await Case.findOne({ ...scope, account: to, firstKey: key });
          if (c?.entries.some((e) => e.key === key)) return res.json({ id: c._id });
          if (c?.topic === 'news') return bad(res);
          if (banned || (preview && !desk && topic === 'appeal')) {
            if (c && c.state !== 'waiting') return bad(res, 429, 'Дождись ответа на обжалование');
            if (!c && !preview) {
              if (await Case.exists({ ...mine, state: { $ne: 'closed' } }))
                return bad(res, 409, 'Обжалование уже на рассмотрении');
              await Pref.updateOne({ account }, { $setOnInsert: { account } }, { upsert: true });
              if (
                !(
                  await Pref.updateOne(
                    { account, $or: [{ lastAppeal: null }, { lastAppeal: { $lt: new Date(Date.now() - DAY) } }] },
                    { $set: { lastAppeal: new Date() } }
                  )
                ).modifiedCount
              )
                return bad(res, 429, 'Новое обжалование доступно раз в сутки');
            }
          }
          const first = !c || c.state === 'closed';
          c ??= new Case({ account: to, firstKey: key, topic, ownerOnly: desk || preview, preview });
          if (c.size >= 500) return bad(res, 409, 'Начни новое обращение');
          const now = new Date(),
            name = root ? 'Миша Спасатель' : me.firstName || 'Помощник';
          const otherIsHere = !preview && +now - (viewing.get(String(c._id) + !desk) || 0) < 5000;
          const ping =
            !otherIsHere &&
            (first ||
              !c.notified ||
              +now - +c.notified > 900000 ||
              (desk
                ? c.lastUser > c.lastTeam || c.userRead >= c.size
                : c.lastTeam > c.lastUser || c.teamRead >= c.size));
          c.entries.push({
            key,
            by: desk ? (root ? 'owner' : 'helper') : 'user',
            text: p.text,
            at: now,
            ...(desk ? { name, author: account } : {})
          });
          c.size = c.entries.length;
          if (desk) c.lastTeam = c.size;
          else c.lastUser = c.size;
          c.at = now;
          c.state = topic === 'news' ? 'closed' : desk ? 'waiting' : 'pending';
          c.expires = c.state === 'closed' ? new Date(+now + 30 * DAY) : undefined;
          if (ping) c.notified = now;
          else if (otherIsHere) c.notified = undefined;
          if (desk) await audit('send', c._id);
          await c.save();
          changes.emit('u' + target.telegramId);
          changes.emit('u' + owner());
          wake(to);
          if (ping)
            void (
              desk
                ? notifyUser(
                    target,
                    root ? 'Миша Спасатель, автор ГУЛЯЙ!' : name + ' · команда ГУЛЯЙ!',
                    topic === 'news',
                    c.id,
                    preview
                  )
                : preview
                  ? me.canMessage === false
                    ? Promise.resolve(false)
                    : sendTelegramMessage(
                        tid,
                        '🧡 <b>Тестовое обращение · ГУЛЯЙ!</b>\n\nОткрой его как администратор и ответь себе.',
                        'Ответить себе',
                        launch('desk_' + c.id)
                      )
                  : alertTeam(c._id, topic, false, c.ownerOnly)
            ).catch(() => {});
          return res.json({ id: c._id });
        }
        if (!c) return bad(res, 404);
        if (p.action === 'read') {
          if (p.size > c.size) return bad(res, 400);
          await Case.updateOne({ ...scope, _id: c._id }, { $max: { [desk ? 'teamRead' : 'userRead']: p.size } });
          return res.json({ ok: true });
        }
        if (p.action === 'status') {
          if (c.size !== p.size || c.topic === 'news') return bad(res, 409, 'Пришло новое сообщение. Обнови чат');
          c.state = p.state;
          c.expires = p.state === 'closed' ? new Date(Date.now() + 30 * DAY) : undefined;
          await audit('status:' + p.state, c._id);
          await c.save();
          return res.json({ ok: true });
        }
        if (p.action === 'profilePhoto' && p.side === 'member') {
          await audit('memberPhoto', c._id);
          const photo = await inspectPhoto(c.account, p.index);
          return photo ? res.json(photo) : bad(res, 404);
        }
        const person = desk ? await User.findById(c.account, p.action === 'context'
          ? { ...userFields, age: 1, ageConfirmed: 1, cityName: 1 }
          : userFields).lean() : me;
        if (!person) return bad(res, 404);
        const report = c.report
          ? await Report.findOne({ _id: c.report, fromTelegramId: person.telegramId }).lean()
          : null;
        if (p.action === 'moderate') {
          if (!root) return bad(res);
          if (c.topic === 'appeal' && person.isBanned && p.decision === 'unban') {
            await audit('unban', c._id);
            await unbanUser(person.telegramId, p.reason || 'По итогам обжалования', 'Админка');
            return res.json({ ok: true });
          }
          if (!report || report.status !== 'open') return bad(res, 409, 'Жалоба уже рассмотрена');
          const event =
            report.targetType === 'event' ? await Event.findById(report.targetId, 'creator.telegramId') : null;
          if (report.targetType === 'event' && !event) return bad(res, 404);
          const who = event?.creator.telegramId || Number(report.targetId);
          const subject = await User.findOne({ telegramId: who }, 'createdAt').lean<{
            _id: Types.ObjectId;
            createdAt?: Date;
          }>();
          if (
            !subject ||
            who === tid ||
            who === person.telegramId ||
            (subject.createdAt && subject.createdAt > report.createdAt)
          )
            return bad(res);
          await audit('moderate:' + p.decision, c._id);
          if (p.decision === 'ban') {
            const reason = (event ? 'Жалоба на сходку · ' : 'Жалоба на участника · ') + REASONS[report.reason];
            await banUser(who, p.reason || reason, 'Админка');
          }
          else if (p.decision === 'dismiss') await (event ? clearEvent(report.targetId) : clearUser(who));
          else if (p.decision === 'hide' && event) await removeEvent(report.targetId);
          else if (report.reason === 'photo' && p.decision === 'removePhotos') {
            if (event) await removeEventPhotos(report.targetId);
            else await removeUserPhotos(who);
          } else if (report.reason === 'photo' && p.decision === 'restorePhotos') {
            if (event) await Event.updateOne({ _id: event._id }, { $set: { photosHidden: false } });
            else await User.updateOne({ _id: subject._id }, { $set: { photosHidden: false } });
          } else return bad(res);
          return res.json({ ok: true });
        }
        const reportedUser = (telegramId: number) => ({
          telegramId,
          // A re-registered account is not the profile that was reported.
          $or: [{ createdAt: { $lte: report?.createdAt } }, { createdAt: null }]
        });
        if (p.action === 'context' || p.action === 'profilePhoto') {
          if (!root || !report) return bad(res);
          await audit(p.action, c._id);
          const ev =
            report.targetType === 'event'
              ? await Event.findById(report.targetId, 'title creator.telegramId').lean()
              : null;
          const target =
            report.targetType === 'event' && !ev
              ? null
              : await User.findOne(
                  reportedUser(ev?.creator.telegramId || Number(report.targetId)),
                  p.action === 'profilePhoto' ? { _id: 1 } : { ...userFields, bio: 1, hiddenByReports: 1, age: 1, ageConfirmed: 1,
                    cityName: 1, goals: 1, avatarUrl: 1, photos: 1 }
                ).lean();
          if (p.action === 'profilePhoto') {
            const photo = target && await inspectPhoto(target._id, p.index);
            return photo ? res.json(photo) : bad(res, 404);
          }
          const evidence =
            target && report.targetType === 'user'
              ? await DirectMessage.find(
                  {
                    _id: { $in: report.evidence || [] },
                    expiresAt: { $gt: new Date() },
                    $or: [
                      { senderId: person.telegramId, recipientId: target.telegramId },
                      { senderId: target.telegramId, recipientId: person.telegramId }
                    ]
                  },
                  'text createdAt senderId'
                )
                  .sort({ _id: 1 })
                  .lean()
              : [];
          return res.json({
            reporter: { name: person.firstName || 'Участник', age: person.ageConfirmed ? person.age : undefined, city: person.cityName },
            reason: REASONS[report.reason],
            targetType: report.targetType,
            profile: target ? {
              age: target.ageConfirmed ? target.age : undefined,
              city: target.cityName,
              goals: target.goals,
              photosHidden: !!target.photosHidden,
              photoCount: target.photosHidden ? undefined : Number(hasVisiblePhoto(target)) + (target.photos?.length || 0),
              portrait: hasVisiblePhoto(target) ? await memberPortrait(target._id).catch(() => '') : ''
            } : undefined,
            photo: report.reason === 'photo',
            bio: target?.bio,
            hidden: target?.hiddenByReports,
            event: ev?.title,
            target: target ? info(target) : null,
            status: report.status,
            comment: report.comment,
            lines: evidence.map((m) => ({
              from: m.senderId === person.telegramId ? 'Заявитель' : 'Собеседник',
              text: m.text
            }))
          });
        }
        if (!desk || reply) visited(String(c._id), desk);
        if (desk && allow('open' + account + c.id, 1, 60000)) await audit('view', c._id);
        // One private thumbnail per conversation response, never the owner's Telegram ID or profile URL.
        const author = !desk && c.entries.find((entry) => entry.by === 'owner' && entry.author);
        const ownerPortrait = author && author.author
          ? await supportPortrait(author.author).catch(() => undefined)
          : undefined;
        const portraits: Record<string, string> = {};
        for (const e of c.entries)
          if (e.by === 'helper' && e.author && !(String(e.author) in portraits))
            portraits[String(e.author)] = await supportPortrait(e.author).catch(() => '');
        let complaint;
        if (desk && root && report && c.topic === 'complaint') {
          const event = report.targetType === 'event';
          const name = event
            ? (await Event.findById(report.targetId, 'title').lean())?.title
            : (await User.findOne(reportedUser(Number(report.targetId)), 'firstName').lean())?.firstName;
          complaint = { event, name, comment: report.comment };
        }
        return res.json({
          complaint,
          version: [c.size, c.teamRead, c.userRead, c.state].join(':'),
          ownerPortrait,
          canUnban: root && desk && person.isBanned && c.topic === 'appeal',
          id: c._id,
          name: desk ? person.firstName : undefined,
          recipient: desk && root ? info(person) : undefined,
          topic: c.topic,
          state: c.state,
          reason: report ? REASONS[report.reason] : undefined,
          read: desk ? c.userRead : c.teamRead,
          entries: c.entries.map((e, i) => ({
            text: e.text,
            at: e.at,
            by: e.by,
            name: e.name,
            portrait: e.author ? portraits[String(e.author)] : undefined,
            mine: desk ? e.by === 'owner' || e.by === 'helper' : e.by === 'user',
            n: i + 1
          }))
        });
      } catch (e: any) {
        if (e?.name === 'VersionError' || e?.code === 11000) return bad(res, 409, 'Обнови чат и повтори отправку');
        return bad(res, 500, 'Не получилось загрузить чат. Попробуй ещё раз');
      }
    }
  );
}
