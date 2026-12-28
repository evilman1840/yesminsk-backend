import { Schema, model, Types } from 'mongoose';
import { EventEmitter } from 'node:events';
import { adminIds } from './news';
import { sendTelegramMessage } from './utils/telegramNotify';
import { User } from './models/User';

export const topics = ['question', 'idea', 'bug', 'complaint', 'appeal', 'news'] as const;
export type Topic = (typeof topics)[number];
export const DAY = 86400000;
export function owner() {
  const ids = adminIds();
  const id = Number(process.env.SUPPORT_OWNER_ID || (ids.length === 1 ? ids[0] : 0));
  return Number.isSafeInteger(id) && id > 0 && ids.includes(id) ? id : 0;
}
// Fail closed if there is no unique, authorized owner. SUPPORT_CHAT=0 disables both entry and API.
export const enabled = () => process.env.SUPPORT_CHAT !== '0' && !!owner();
export const canPreview = (id: number) => Number.isSafeInteger(id) && id > 0 && id === owner();
export const changes = new EventEmitter();
changes.setMaxListeners(0);
export const wake = (id: Types.ObjectId) => changes.emit(String(id));
const oid = Schema.Types.ObjectId;
const entry = new Schema(
  {
    key: { type: String, required: true },
    text: { type: String, required: true, maxlength: 1000 },
    by: { type: String, enum: ['user', 'owner', 'helper', 'system'], required: true },
    author: oid,
    name: String,
    at: { type: Date, default: Date.now, required: true }
  },
  { _id: false }
);
// A thread is the set of cases belonging to one account incarnation.
// Keep transitions, message append and both read cursors in one atomic document.
const schema = new Schema(
  {
    account: { type: oid, required: true },
    topic: { type: String, required: true, enum: topics },
    preview: { type: Boolean, default: false },
    report: oid,
    ownerOnly: { type: Boolean, default: false },
    urgent: { type: Boolean, default: false },
    firstKey: { type: String, required: true },
    state: { type: String, enum: ['pending', 'waiting', 'closed'], required: true },
    entries: [entry],
    userRead: { type: Number, default: 0 },
    teamRead: { type: Number, default: 0 },
    size: { type: Number, default: 0 },
    lastUser: { type: Number, default: 0 },
    lastTeam: { type: Number, default: 0 },
    notified: Date,
    expires: Date,
    at: { type: Date, required: true, default: Date.now }
  },
  { optimisticConcurrency: true }
);
schema.index({ account: 1, firstKey: 1 }, { unique: true });
schema.index({ report: 1 }, { unique: true, sparse: true });
schema.index({ account: 1, at: -1 });
schema.index({ topic: 1, state: 1, urgent: -1, at: -1 });
schema.index({ expires: 1 }, { expireAfterSeconds: 0 });
export const Case = model('SupportCase', schema);
export const Grant = model(
  'SupportGrant',
  new Schema({
    account: { type: oid, required: true, unique: true },
    topics: [String],
    reply: Boolean
  })
);
const preferences = new Schema({
  account: { type: oid, required: true, unique: true },
  notify: Boolean,
  news: Boolean,
  pushNews: Boolean,
  lastAppeal: Date
});
export const Pref = model('SupportPref', preferences);
export const PreviewPref = model('SupportPreviewPref', preferences);
export const Audit = model(
  'SupportAudit',
  new Schema({
    actor: oid,
    action: String,
    subject: oid,
    at: { type: Date, default: Date.now, expires: 180 * 86400 }
  })
);
export const live = () => ({ $or: [{ expires: null }, { expires: { $gt: new Date() } }] });
export async function forgetSupport(account: Types.ObjectId) {
  await Promise.all([
    Case.deleteMany({ account }),
    Grant.deleteMany({ account }),
    Pref.deleteMany({ account }),
    PreviewPref.deleteMany({ account }),
    Case.updateMany(
      { 'entries.author': account },
      { $unset: { 'entries.$[e].author': 1, 'entries.$[e].name': 1 } },
      { arrayFilters: [{ 'e.author': account }] }
    ),
    Audit.deleteMany({ $or: [{ actor: account }, { subject: account }] })
  ]);
  wake(account);
}
export const launch = (param: string) => ({ url: 'https://t.me/yesminsk_app_bot/start?startapp=' + param });
export async function alertTeam(id: Types.ObjectId, topic: string, urgent = false, ownerOnly = false) {
  const people = ownerOnly || !['question', 'idea', 'bug'].includes(topic) ? [] : await Grant.distinct('account', { topics: topic, reply: true });
  const recipients = await User.find(
    {
      $or: [{ telegramId: owner() }, { _id: { $in: people } }],
      canMessage: { $ne: false },
      isBanned: { $ne: true }
    },
    { telegramId: 1 }
  ).lean();
  const title = urgent
    ? '🛡 Жалоба об опасном поведении'
    : topic === 'complaint'
      ? '🛡 Новая жалоба'
      : topic === 'appeal'
        ? '🛡 Обжалование блокировки'
        : '💬 Новое обращение';
  await Promise.all(
    recipients.map((u) =>
      sendTelegramMessage(
        u.telegramId,
        '<b>' + title + ' · ГУЛЯЙ!</b>\n\nПодробности доступны в приложении.',
        'Открыть обращение',
        launch('desk_' + id)
      )
    )
  );
}
// Report stays the source of truth. No copy of the other person's messages.
export async function linkReport(account: Types.ObjectId, report: Types.ObjectId, urgent: boolean) {
  const item = await Case.findOneAndUpdate(
    { report },
    {
      $setOnInsert: {
        account,
        topic: 'complaint',
        firstKey: 'report:' + report,
        state: 'pending',
        urgent,
        notified: new Date(),
        entries: [{ key: 'report', text: 'Жалоба получена', by: 'system', at: new Date() }],
        size: 1,
        lastUser: 1,
        userRead: 1
      }
    },
    { upsert: true, new: true, includeResultMetadata: true }
  );
  const c = item.value!;
  if (!c.account.equals(account)) throw Error('account mismatch');
  if (!item.lastErrorObject?.updatedExisting) {
    wake(account);
    changes.emit('u' + owner());
    void alertTeam(c._id, c.topic, urgent).catch(() => {});
  }
  return String(c._id);
}
