import { Schema, model } from 'mongoose';
import { User } from './models/User';
import { adminIds, isAdmin } from './news';
import { sendWithButtons } from './wishes';

const CAMPAIGN = 'return_people_meetups_v1';
const GROUP_SIZE = 100;
const DAY = 86_400_000;
const intro = 'Привет, это Миша 🙂 Помнишь ГУЛЯЙ? Это где в Минске ищут друзей и компанию. Может, в тот раз было просто любопытно, а потом и забылось)\n\n';
const messages = {
  people: {
    html: intro + 'С тех пор у нас появился чат. Загляни, посмотри, кто живёт рядом. Вдруг найдётся человек, которому захочется написать «Пойдём гулять?» 🤗',
    button: 'Посмотреть, кто рядом', tab: 'feed'
  },
  meetups: {
    html: intro + 'У нас люди сами зовут друг друга на прогулки, настолки и другие встречи. Посмотри, что тебе по душе, и приходи, даже если пока никого не знаешь. Там как раз и знакомятся 🤗',
    button: 'Посмотреть встречи в Минске', tab: 'events'
  }
};
type Group = keyof typeof messages;
type State = 'pending' | 'sending' | 'delivered' | 'unconfirmed' | 'skipped';
interface Member { telegramId: number; group: Group; state: State; sentAt?: Date }
const memberSchema = new Schema<Member>({
  telegramId: { type: Number, required: true }, group: { type: String, required: true },
  state: { type: String, required: true }, sentAt: Date
}, { _id: false });
// Весь случайный набор сохраняется атомарно. У повторного запуска тот же список.
const Test = model('ReturnTest', new Schema<{ _id: string; members: Member[] }>({
  _id: String, members: { type: [memberSchema], required: true }
}));

function audience() {
  return {
    telegramId: { $gt: 0, $nin: adminIds() }, hasAgreedToRules: true, canMessage: true,
    isBanned: { $ne: true }, nudgeOptedOut: { $ne: true },
    gender: { $in: [null, 'not_specified'] }, genderConfirmed: { $ne: true },
    lastActiveAt: { $lt: new Date(Date.now() - 14 * DAY) }
  };
}

function sendVariant(chatId: number, group: Group) {
  const copy = messages[group];
  return sendWithButtons(chatId, copy.html, [[{ text: copy.button, path: `?tab=${copy.tab}&from=return_test` }]]);
}

async function loadOrCreate() {
  const existing = await Test.findById(CAMPAIGN).lean();
  if (existing) return existing;
  const sample = await User.aggregate<{ telegramId: number }>([
    { $match: audience() }, { $sample: { size: GROUP_SIZE * 2 } }, { $project: { telegramId: 1 } }
  ]);
  if (sample.length < GROUP_SIZE * 2) return null;
  const members: Member[] = sample.map(({ telegramId }, i) => ({
    telegramId, group: i % 2 === 0 ? 'people' : 'meetups', state: 'pending'
  }));
  return Test.findOneAndUpdate({ _id: CAMPAIGN }, { $setOnInsert: { members } }, { upsert: true, new: true }).lean();
}

async function report(chatId: number) {
  const test = await Test.findById(CAMPAIGN).lean();
  if (!test) {
    const count = await User.countDocuments(audience());
    return sendWithButtons(chatId, `Подходят сейчас: ${count}. Для теста нужны 200 человек.\n/returntest preview — оба сообщения себе\n/returntest send — запустить обе группы`, []);
  }
  const ids = test.members.filter(m => m.state === 'delivered').map(m => m.telegramId);
  const users = await User.find({ telegramId: { $in: ids } }, { telegramId: 1, lastActiveAt: 1 }).lean();
  const activity = new Map(users.map(u => [u.telegramId, u.lastActiveAt]));
  const lines = ['Итоги теста. Возврат — вход в приложение после сообщения, из любого источника.'];
  for (const group of ['people', 'meetups'] as const) {
    const members = test.members.filter(m => m.group === group);
    const delivered = members.filter(m => m.state === 'delivered');
    const returned = delivered.filter(m => m.sentAt && (activity.get(m.telegramId)?.getTime() ?? 0) >= m.sentAt.getTime()).length;
    const count = (state: State) => members.filter(m => m.state === state).length;
    lines.push(`<b>${group === 'people' ? 'Люди' : 'Сходки'}</b> · ${members.length}\nДоставлено: ${delivered.length}. Вернулись: ${returned} (${delivered.length ? Math.round(100 * returned / delivered.length) : 0}% от доставленных).\nВ очереди: ${count('pending')}. Пропущено: ${count('skipped')}. Без подтверждения доставки: ${count('sending') + count('unconfirmed')}.`);
  }
  return sendWithButtons(chatId, lines.join('\n\n'), []);
}

async function runTest(chatId: number) {
  const test = await loadOrCreate();
  if (!test) { await report(chatId); return; }
  for (const member of test.members) {
    if (member.state !== 'pending') continue;
    const telegramId = member.telegramId;
    const filter = audience();
    const eligible = await User.exists({ ...filter, telegramId: { ...filter.telegramId, $eq: telegramId } });
    const sentAt = new Date();
    // Закрепляем попытку до вызова Telegram, в том числе при параллельных командах.
    const claim = await Test.updateOne(
      { _id: CAMPAIGN, members: { $elemMatch: { telegramId, state: 'pending' } } },
      { $set: { 'members.$.state': eligible ? 'sending' : 'skipped', 'members.$.sentAt': sentAt } }
    );
    if (!eligible || !claim.modifiedCount) continue;
    const ok = await sendVariant(telegramId, member.group);
    await Test.updateOne({ _id: CAMPAIGN, 'members.telegramId': telegramId },
      { $set: { 'members.$.state': ok ? 'delivered' : 'unconfirmed' } });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await report(chatId);
}

type CommandMessage = { text?: string; from?: { id?: number }; chat: { id: number; type: string } };
let running = false;
export async function handleReturnTest(message: CommandMessage): Promise<boolean> {
  const match = message.text?.trim().match(/^\/returntest(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (!match) return false;
  const chatId = message.chat.id;
  if (message.chat.type !== 'private' || !isAdmin(message.from?.id)) return true;
  const action = match[1]?.trim().toLowerCase();
  if (!action || action === 'stats') await report(chatId);
  else if (action !== 'preview' && action !== 'send') {
    await sendWithButtons(chatId, 'Команды: /returntest, /returntest preview, /returntest send, /returntest stats', []);
  } else if (!process.env.MINI_APP_URL) {
    await sendWithButtons(chatId, 'Для кнопок нужен адрес MINI_APP_URL в настройках сервера.', []);
  } else if (action === 'preview') {
    await sendVariant(chatId, 'people');
    await sendVariant(chatId, 'meetups');
  } else if (running) {
    await sendWithButtons(chatId, 'Отправка уже идёт. Прогресс: /returntest stats', []);
  } else {
    running = true;
    try {
      await runTest(chatId);
    } catch {
      await sendWithButtons(chatId, 'Отправка прервалась. /returntest stats покажет прогресс. /returntest send продолжит очередь.', []);
    } finally { running = false; }
  }
  return true;
}
