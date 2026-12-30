import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';
import { IUser, User } from './models/User';
import { visitsCity } from './peopleCities';

type Sender = Pick<IUser, 'firstName' | 'cityName' | 'cityId' | 'age' | 'frequentCityIds'>;

export function waveMessage(from: Sender, home: string, context: string, explain: boolean) {
  const away = (from.cityId || 'minsk') !== home;
  const name = escapeHtml(from.firstName);
  const title = away ? '💌 <b>Привет из другого города!</b>\n' : '';
  const city = away ? '\n📍 <b>' + escapeHtml(from.cityName || 'Минск') + '</b>' : '';
  const age = away && from.age ? ', ' + from.age : '';
  const visit = away && visitsCity(from, home) ? '\n🧳 <b>Часто бывает в твоём городе</b>' : '';
  const info = away && explain ? '\n\nТеперь в ГУЛЯЙ! можно знакомиться и с людьми из других городов.' : '';
  const hello = `👋 <b>${name}${age}</b> передаёт тебе привет и хочет пообщаться${context ? ' ' + escapeHtml(context) : ''}!`;
  return title + hello + city + visit + info + '\n\nЗагляни в «Хотят пообщаться». Если тоже захочешь, нажми 👋, и сможете написать друг другу.';
}

export async function notifyWave(from: IUser, to: IUser, context: string) {
  const home = to.cityId || 'minsk';
  const id = to.telegramId;
  const claimedAt = new Date();
  let explain = false;
  if ((from.cityId || 'minsk') !== home && !to.waveNotify?.cityIntroAt) {
    // Одновременные приветы не должны повторять пояснение.
    const claim = await User.updateOne(
      { telegramId: id, 'waveNotify.cityIntroAt': { $exists: false } },
      { $set: { 'waveNotify.cityIntroAt': claimedAt } }
    ).catch(() => null);
    explain = !!claim?.modifiedCount;
  }
  const ok = await sendTelegramMessage(id, waveMessage(from, home, context, explain),
    'Посмотреть анкету', `?user=${from.telegramId}`).catch(() => false);
  if (!ok && explain) {
    await User.updateOne({ telegramId: id, 'waveNotify.cityIntroAt': claimedAt },
      { $unset: { 'waveNotify.cityIntroAt': 1 } });
  }
}
