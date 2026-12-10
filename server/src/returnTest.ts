import { Schema, model } from 'mongoose';
import { User } from './models/User';
import { adminIds, isAdmin } from './news';
import { sendWithButtons } from './wishes';

const CAMPAIGN = 'return_people_meetups_v1';
const PEOPLE_CAMPAIGN = 'return_people_followup_v1';
const GROUP_SIZE = 100;
const PEOPLE_LIMIT = 1174;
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

async function remainingAudience() {
  const test = await Test.findById(CAMPAIGN).lean();
  if (!test) return null;
  const filter = audience();
  return {
    ...filter,
    telegramId: { ...filter.telegramId, $nin: [...filter.telegramId.$nin, ...test.members.map(m => m.telegramId)] }
  };
}

async function loadOrCreatePeople() {
  const existing = await Test.findById(PEOPLE_CAMPAIGN).lean();
  if (existing) return existing;
  const filter = await remainingAudience();
  if (!filter) return null;
  const users = await User.find(filter, { telegramId: 1 }).sort({ lastActiveAt: 1, telegramId: 1 }).limit(PEOPLE_LIMIT).lean();
  if (!users.length) return null;
  const members: Member[] = users.map(({ telegramId }) => ({ telegramId, group: 'people', state: 'pending' }));
  return Test.findOneAndUpdate({ _id: PEOPLE_CAMPAIGN }, { $setOnInsert: { members } }, { upsert: true, new: true }).lean();
}

async function report(chatId: number, campaign: string) {
  const peopleOnly = campaign === PEOPLE_CAMPAIGN;
  const test = await Test.findById(campaign).lean();
  if (!test) {
    if (peopleOnly) {
      const filter = await remainingAudience();
      if (!filter) return sendWithButtons(chatId, 'Список участников теста не найден. Рассылка «Люди» не запущена.', []);
      const count = await User.countDocuments(filter);
      return sendWithButtons(chatId, `Рассылка «Люди». Подходят сейчас: ${count}. В отправку попадут до ${PEOPLE_LIMIT} человек, начиная с тех, кто дольше всего не заходил.\n/returntest people send — запустить рассылку`, []);
    }
    const count = await User.countDocuments(audience());
    return sendWithButtons(chatId, `Подходят сейчас: ${count}. Для теста нужны 200 человек.\n/returntest preview — оба сообщения себе\n/returntest send — запустить обе группы\n/returntest people — проверить аудиторию рассылки «Люди»`, []);
  }
  const ids = test.members.filter(m => m.state === 'delivered').map(m => m.telegramId);
  const users = await User.find({ telegramId: { $in: ids } }, { telegramId: 1, lastActiveAt: 1 }).lean();
  const activity = new Map(users.map(u => [u.telegramId, u.lastActiveAt]));
  const lines = [peopleOnly ? 'Рассылка «Люди». Возврат — вход в приложение после сообщения, из любого источника.' : 'Итоги теста. Возврат — вход в приложение после сообщения, из любого источника.'];
  const groups: Group[] = peopleOnly ? ['people'] : ['people', 'meetups'];
  for (const group of groups) {
    const members = test.members.filter(m => m.group === group);
    const delivered = members.filter(m => m.state === 'delivered');
    const returned = delivered.filter(m => m.sentAt && (activity.get(m.telegramId)?.getTime() ?? 0) >= m.sentAt.getTime()).length;
    const count = (state: State) => members.filter(m => m.state === state).length;
    lines.push(`<b>${group === 'people' ? 'Люди' : 'Сходки'}</b> · ${members.length}\nДоставлено: ${delivered.length}. Вернулись: ${returned} (${delivered.length ? Math.round(100 * returned / delivered.length) : 0}% от доставленных).\nВ очереди: ${count('pending')}. Пропущено: ${count('skipped')}. Без подтверждения доставки: ${count('sending') + count('unconfirmed')}.`);
  }
  return sendWithButtons(chatId, lines.join('\n\n'), []);
}

async function runCampaign(chatId: number, campaign: string) {
  const test = campaign === PEOPLE_CAMPAIGN ? await loadOrCreatePeople() : await loadOrCreate();
  if (!test) { await report(chatId, campaign); return; }
  for (const member of test.members) {
    if (member.state !== 'pending') continue;
    const telegramId = member.telegramId;
    const filter = audience();
    const eligible = await User.exists({ ...filter, telegramId: { ...filter.telegramId, $eq: telegramId } });
    const sentAt = new Date();
    // Закрепляем попытку до вызова Telegram, в том числе при параллельных командах.
    const claim = await Test.updateOne(
      { _id: campaign, members: { $elemMatch: { telegramId, state: 'pending' } } },
      { $set: { 'members.$.state': eligible ? 'sending' : 'skipped', 'members.$.sentAt': sentAt } }
    );
    if (!eligible || !claim.modifiedCount) continue;
    const ok = await sendVariant(telegramId, member.group);
    await Test.updateOne({ _id: campaign, 'members.telegramId': telegramId },
      { $set: { 'members.$.state': ok ? 'delivered' : 'unconfirmed' } });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await report(chatId, campaign);
}

type CommandMessage = { text?: string; from?: { id?: number }; chat: { id: number; type: string } };
let running = false;
export async function handleReturnTest(message: CommandMessage): Promise<boolean> {
  const match = message.text?.trim().match(/^\/returntest(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (!match) return false;
  const chatId = message.chat.id;
  if (message.chat.type !== 'private' || !isAdmin(message.from?.id)) return true;
  const action = match[1]?.trim().toLowerCase();
  const campaign = action === 'people' || action === 'people send' ? PEOPLE_CAMPAIGN : CAMPAIGN;
  const progressCommand = campaign === PEOPLE_CAMPAIGN ? '/returntest people' : '/returntest stats';
  if (!action || action === 'stats' || action === 'people') await report(chatId, campaign);
  else if (action !== 'preview' && action !== 'send' && action !== 'people send') {
    await sendWithButtons(chatId, 'Команды: /returntest, /returntest preview, /returntest send, /returntest stats, /returntest people, /returntest people send', []);
  } else if (!process.env.MINI_APP_URL) {
    await sendWithButtons(chatId, 'Для кнопок нужен адрес MINI_APP_URL в настройках сервера.', []);
  } else if (action === 'preview') {
    await sendVariant(chatId, 'people');
    await sendVariant(chatId, 'meetups');
  } else if (running) {
    await sendWithButtons(chatId, `Отправка уже идёт. Прогресс: ${progressCommand}`, []);
  } else {
    running = true;
    try {
      await runCampaign(chatId, campaign);
    } catch {
      await sendWithButtons(chatId, `Отправка прервалась. ${progressCommand} покажет прогресс. /returntest ${action} продолжит очередь.`, []);
    } finally { running = false; }
  }
  return true;
}

export async function purgeUserReturnTest(telegramId: number) {
  await Test.updateMany({ 'members.telegramId': telegramId }, { $pull: { members: { telegramId } } });
}
