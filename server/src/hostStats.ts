import { Express, Response } from 'express';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { Event } from './models/Event';
import { User } from './models/User';
import { avatarFor } from './avatars';
import { isAdmin } from './news';
import { sendTelegramMessage, escapeHtml } from './utils/telegramNotify';
import { countAttendance } from './attendanceStats';
import { countFollowersByHost } from './hostFollow';
import { ensureInvitedCounts } from './invites';

/**
 * Организаторы: сколько сходок человек провёл, значки «🌱 Завадатар» (held ≥ 1, рисует приложение) и «🔥 Майстар Сходак»,
 * список «Организаторы месяца».
 * Считаем только состоявшиеся сходки — где было хотя бы двое (без отмеченных «Не пришёл(ла)»),
 * чтобы значок нельзя было набрать пустыми сходками
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const TTL = 15 * MINUTE;       // пересчитываем не чаще раза в 15 минут
const ACTIVE_DAYS = 60;        // «🔥»: за последние два месяца…
const ACTIVE_MIN = 3;          // …проведено хотя бы три сходки
const MONTH_DAYS = 30;         // «Организаторы месяца»: за последние 30 дней…
const MONTH_MIN = 1;           // …хотя бы одна сходка: благодарим и тех, кто собрал первую
const MONTH_TOP = 40;          // в шторке 🏆 — все (с разумным потолком); карточка в ленте берёт первых шестерых
const MONTH_MIN_HOSTS = 2;     // один человек — ещё не список

export interface HostInfo {
  held: number;        // всего проведено сходок
  active?: boolean;    // «🔥 Майстар Сходак»
  supporter?: boolean; // «🍩 Кормит ГУЛЯЙ-Печку»
  buddy?: boolean;     // «🌟 Бадди ГУЛЯЙ!» (волонтёр-помощник проекта)
  invited?: number;    // сколько друзей привёл («🤗 Сябр ГУЛЯЙ!» от 1, «👑 Зорка ГУЛЯЙ!» от 3)
  excellent?: number;  // сколько раз гости поставили «😍 Отлично»
  followers?: number;  // сколько человек нажали «🔔 Звать меня на встречи автора»
}

export interface MonthHost extends HostInfo {
  telegramId: number;
  excellent?: number;  // сколько раз участники поставили его сходкам «😍 Отлично» (своя оценка не в счёт); нет — поля нет
  name: string;
  avatarUrl: string;
}

let cache: { at: number; info: Map<number, HostInfo>; attended: Map<number, number>; month: MonthHost[] } | null = null;
let running: Promise<void> | null = null;

async function compute() {
  const now = Date.now();
  const events = await Event.find(
    { dateTime: { $lt: new Date(now) }, isActive: { $ne: false } },
    { dateTime: 1, 'creator.telegramId': 1, 'participants.telegramId': 1, 'participants.noShowAt': 1, 'feedback.telegramId': 1, 'feedback.score': 1 }
  ).lean();

  const byHost = new Map<number, { held: number; recent: number; month: number; monthPeople: number; excellent: number }>();
  for (const e of events) {
    const came = new Set((e.participants || []).filter((p) => !p.noShowAt).map((p) => p.telegramId));
    const hostId = Number(e.creator?.telegramId);
    if (came.size < 2 || !hostId) continue;
    const h = byHost.get(hostId) || { held: 0, recent: 0, month: 0, monthPeople: 0, excellent: 0 };
    const age = now - new Date(e.dateTime).getTime();
    h.held++;
    // Только хорошее: «Нормально» и «Не очень» организатор видит в личной сводке, публично их не показываем
    h.excellent += (e.feedback || []).filter((f) => f.score === 3 && Number(f.telegramId) !== hostId).length;
    if (age <= ACTIVE_DAYS * DAY) h.recent++;
    if (age <= MONTH_DAYS * DAY) {
      h.month++;
      h.monthPeople += came.size;
    }
    byHost.set(hostId, h);
  }

  const [supporterList, buddyList, followersByHost, invitedByUser] = await Promise.all([
    User.distinct('telegramId', { isSupporter: true }),
    User.distinct('telegramId', { isBuddy: true }),
    countFollowersByHost().catch(() => new Map<number, number>()),
    ensureInvitedCounts().catch(() => new Map<number, number>())
  ]);
  const supporters = new Set(supporterList.map(Number));
  const buddies = new Set(buddyList.map(Number));
  const info = new Map<number, HostInfo>();
  byHost.forEach((h, id) => {
    const followers = followersByHost.get(id) || 0;
    const invited = invitedByUser.get(id) || 0;
    info.set(id, {
      held: h.held,
      ...(h.recent >= ACTIVE_MIN ? { active: true } : {}),
      ...(supporters.has(id) ? { supporter: true } : {}),
      ...(buddies.has(id) ? { buddy: true } : {}),
      ...(invited > 0 ? { invited } : {}),
      ...(h.excellent > 0 ? { excellent: h.excellent } : {}),
      ...(followers > 0 ? { followers } : {})
    });
  });
  supporters.forEach((id) => {
    if (!info.has(id)) {
      const followers = followersByHost.get(id) || 0;
      const invited = invitedByUser.get(id) || 0;
      info.set(id, {
        held: 0,
        supporter: true,
        ...(buddies.has(id) ? { buddy: true } : {}),
        ...(invited > 0 ? { invited } : {}),
        ...(followers > 0 ? { followers } : {})
      });
    }
  });
  buddies.forEach((id) => {
    if (!info.has(id)) {
      const followers = followersByHost.get(id) || 0;
      const invited = invitedByUser.get(id) || 0;
      info.set(id, {
        held: 0,
        buddy: true,
        ...(invited > 0 ? { invited } : {}),
        ...(followers > 0 ? { followers } : {})
      });
    }
  });
  followersByHost.forEach((followers, id) => {
    if (followers > 0 && !info.has(id)) {
      const invited = invitedByUser.get(id) || 0;
      info.set(id, { held: 0, followers, ...(invited > 0 ? { invited } : {}) });
    }
  });
  invitedByUser.forEach((invited, id) => {
    if (invited > 0 && !info.has(id)) info.set(id, { held: 0, invited });
  });

  // Месяц: больше сходок — раньше, при равенстве — у кого было больше людей. Автор проекта тоже в списке
  const top = [...byHost.entries()]
    .filter(([, h]) => h.month >= MONTH_MIN)
    .sort((a, b) => b[1].month - a[1].month || b[1].monthPeople - a[1].monthPeople)
    .slice(0, MONTH_TOP * 2); // с запасом: часть анкет может быть скрыта или удалена
  const users = await User.find(
    { telegramId: { $in: top.map(([id]) => id) }, isBanned: { $ne: true }, hiddenByReports: { $ne: true }, isProfileActive: { $ne: false }, 'plusPreview.hidden': { $ne: true } },
    { telegramId: 1, firstName: 1, avatarUrl: 1, photosHidden: 1 }
  ).lean();
  const userById = new Map(users.map((u) => [u.telegramId, u]));
  const month: MonthHost[] = [];
  for (const [id, h] of top) {
    const u = userById.get(id);
    if (!u || month.length >= MONTH_TOP) continue;
    month.push({ telegramId: id, name: u.firstName, avatarUrl: u.photosHidden ? '' : avatarFor(id, u.avatarUrl), ...info.get(id)!, ...(h.excellent ? { excellent: h.excellent } : {}) });
  }

  cache = { at: now, info, attended: countAttendance(events, now), month: month.length >= MONTH_MIN_HOSTS ? month : [] };
}

/**
 * Посчитать, если ещё не считали. Устаревшие числа отдаём сразу и обновляем в фоне: лента сходок важнее свежего счётчика
 */
export async function ensureHostStats(): Promise<void> {
  if (cache && Date.now() - cache.at < TTL) return;
  if (!running) {
    running = compute()
      .catch((err) => console.warn('⚠️ Статистика организаторов:', err?.message || err))
      .finally(() => {
        running = null;
      });
  }
  if (!cache) await running;
}

// Для карточки сходки и анкеты: ничего не провёл, нет подписчиков и Печку не кормит — поля нет
export const hostInfo = (telegramId: number): HostInfo | undefined => cache?.info.get(Number(telegramId));

export const invalidateHostStats = () => {
  if (cache) cache.at = 0;
};

// Организатор тоже участник, если остался в составе. Нет данных — не выдаём ноль за проверенный результат.
export const attendedCount = (telegramId: number): number | undefined => cache ? cache.attended.get(Number(telegramId)) || 0 : undefined;

/**
 * «/pechka @ник» — автор проекта сам ставит отметку «🍩 Кормит ГУЛЯЙ-Печку» тому, кто задонатил, но не отметился.
 * «/pechka @ник off» — снять. Вместо ника можно номер аккаунта. Человеку бот ничего не пишет
 */
export async function handlePechkaCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  if (!/^\/pechka(@\w+)?(\s|$)/i.test(text)) return false;
  if (!isAdmin(message.from?.id)) return true;
  const chatId = message.chat.id;
  const [who, flag] = text.split(/\s+/).slice(1);
  const name = (who || '').replace(/^@/, '');
  if (!/^\w{2,40}$/.test(name)) {
    sendTelegramMessage(chatId, '🍩 Отметка Печки вручную:\n<code>/pechka @ник</code> — поставить\n<code>/pechka @ник off</code> — снять\nВместо ника можно номер аккаунта.');
    return true;
  }
  const query = /^\d+$/.test(name) ? { telegramId: Number(name) } : { username: new RegExp(`^${name}$`, 'i') };
  const users = await User.find(query, { telegramId: 1, firstName: 1, username: 1, isSupporter: 1 }).limit(3).lean();
  if (!users.length) {
    sendTelegramMessage(chatId, `Не нашёл в приложении никого с «${escapeHtml(who)}». Проверь ник: человек мог его сменить или ещё не заходил в приложение.`);
    return true;
  }
  if (users.length > 1) {
    sendTelegramMessage(chatId, `С таким ником несколько анкет, укажи номер аккаунта:\n${users.map((u) => `${escapeHtml(u.firstName)}: <code>/pechka ${u.telegramId}</code>`).join('\n')}`);
    return true;
  }
  const u = users[0];
  const on = !/^(off|нет|снять|-)$/i.test(flag || '');
  await User.updateOne({ telegramId: u.telegramId }, on ? { $set: { isSupporter: true } } : { $unset: { isSupporter: 1 } });
  if (cache) cache.at = 0; // значок на карточках сходок — со следующей загрузки ленты
  const label = `${escapeHtml(u.firstName)}${u.username ? ` (@${escapeHtml(u.username)})` : ''}`;
  sendTelegramMessage(chatId, on ? `🍩 Готово: ${label} теперь с отметкой «Кормит ГУЛЯЙ-Печку».${u.isSupporter ? ' Она уже стояла.' : ''}` : `Отметку Печки у ${label} снял.`);
  return true;
}

/**
 * «/buddy @ник» — выдать значок волонтёра-помощника «🌟 Бадди ГУЛЯЙ!» и выделить анкету в городе.
 * «/buddy @ник off» — снять значок.
 * «/buddy» без параметров — показать всех текущих бадди.
 */
export async function handleBuddyCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  if (!/^\/buddy(@\w+)?(\s|$)/i.test(text)) return false;
  if (!isAdmin(message.from?.id)) return true;
  const chatId = message.chat.id;
  const [who, flag] = text.split(/\s+/).slice(1);

  if (!who) {
    const list = await User.find({ isBuddy: true, isBanned: { $ne: true } }, { telegramId: 1, firstName: 1, username: 1, cityName: 1 })
      .sort({ cityName: 1, firstName: 1 })
      .lean();
    const rows = list.map(
      (u, idx) =>
        `${idx + 1}. <b>${escapeHtml(u.firstName)}</b>${u.username ? ` (@${escapeHtml(u.username)})` : ` (<code>${u.telegramId}</code>)`} · ${escapeHtml(u.cityName || 'Минск')}`
    );
    sendTelegramMessage(
      chatId,
      [
        `🌟 <b>Бадди-помощники ГУЛЯЙ! (${list.length})</b>`,
        ...(rows.length ? ['', ...rows] : ['Пока никого не отметили.']),
        '',
        'Поставить: <code>/buddy @ник</code>',
        'Снять: <code>/buddy @ник off</code>',
        'Кандидаты в чат актива (3+ сходок или друзей): <code>/syabry</code>'
      ].join('\n')
    );
    return true;
  }

  const name = (who || '').replace(/^@/, '');
  if (!/^\w{2,40}$/.test(name)) {
    sendTelegramMessage(chatId, '🌟 Значок Бадди-помощника:\n<code>/buddy @ник</code> — выдать\n<code>/buddy @ник off</code> — снять\n<code>/buddy</code> — список всех бадди.');
    return true;
  }
  const query = /^\d+$/.test(name) ? { telegramId: Number(name) } : { username: new RegExp(`^${name}$`, 'i') };
  const users = await User.find(query, { telegramId: 1, firstName: 1, username: 1, cityName: 1, isBuddy: 1, canMessage: 1 }).limit(3).lean();
  if (!users.length) {
    sendTelegramMessage(chatId, `Не нашёл в приложении никого с «${escapeHtml(who)}». Проверь ник: человек мог его сменить или ещё не заходил в приложение.`);
    return true;
  }
  if (users.length > 1) {
    sendTelegramMessage(chatId, `С таким ником несколько анкет, укажи номер аккаунта:\n${users.map((u) => `${escapeHtml(u.firstName)}: <code>/buddy ${u.telegramId}</code>`).join('\n')}`);
    return true;
  }
  const u = users[0];
  const on = !/^(off|нет|снять|-)$/i.test(flag || '');
  await User.updateOne({ telegramId: u.telegramId }, on ? { $set: { isBuddy: true } } : { $unset: { isBuddy: 1 } });
  if (cache) cache.at = 0;

  if (on && !u.isBuddy && u.canMessage !== false) {
    sendTelegramMessage(
      u.telegramId,
      `🌟 <b>У тебя появился значок «Бадди ГУЛЯЙ!»</b>\n\nМиша отметил тебя как друга и помощника проекта. Спасибо, что помогаешь собирать тёплое сообщество в Беларуси! Твоя анкета теперь выделена особым знаком и чаще показывается землякам 💛`,
      'Открыть «ГУЛЯЙ!»'
    );
  }

  const label = `${escapeHtml(u.firstName)}${u.username ? ` (@${escapeHtml(u.username)})` : ''} · ${escapeHtml(u.cityName || 'Минск')}`;
  sendTelegramMessage(
    chatId,
    on ? `🌟 Готово: ${label} теперь со значком «Бадди ГУЛЯЙ!».${u.isBuddy ? ' Он уже стоял.' : ''}` : `Значок «Бадди ГУЛЯЙ!» у ${label} снят.`
  );
  return true;
}

/**
 * «/syabry» — готовый список самых активных людей для приглашения в закрытый чат «Сябры ГУЛЯЙ!»:
 * организаторы (3+ сходок), частые участники (3+ сходок), те, кто привёл 3+ друзей, и бадди.
 */
export async function handleSyabryCommand(message: any): Promise<boolean> {
  const text: string = (message.text || '').trim();
  if (!/^\/syabry(@\w+)?(\s|$)/i.test(text)) return false;
  if (!isAdmin(message.from?.id)) return true;
  const chatId = message.chat.id;
  try {
    await ensureHostStats();
    const invitedMap = await ensureInvitedCounts().catch(() => new Map<number, number>());
    const candidateIds = new Set<number>();
    cache?.info.forEach((h, id) => {
      if (h.held >= 3 || h.buddy) candidateIds.add(id);
    });
    cache?.attended.forEach((cnt, id) => {
      if (cnt >= 3) candidateIds.add(id);
    });
    invitedMap.forEach((cnt, id) => {
      if (cnt >= 3) candidateIds.add(id);
    });

    if (!candidateIds.size) {
      sendTelegramMessage(chatId, 'Пока нет людей с 3+ проведёнными или посещёнными сходками и 3+ приглашёнными друзьями.');
      return true;
    }

    const users = await User.find(
      { telegramId: { $in: [...candidateIds] }, isBanned: { $ne: true } },
      { telegramId: 1, firstName: 1, username: 1, cityName: 1, isBuddy: 1 }
    ).lean();

    const scored = users
      .map((u) => {
        const held = cache?.info.get(u.telegramId)?.held || 0;
        const att = cache?.attended.get(u.telegramId) || 0;
        const inv = invitedMap.get(u.telegramId) || 0;
        return { u, held, att, inv, score: (u.isBuddy ? 100 : 0) + held * 3 + att + inv * 2 };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 50);

    const lines = scored.map(({ u, held, att, inv }) => {
      const tags: string[] = [];
      if (u.isBuddy) tags.push('🌟 бадди');
      if (held >= 3) tags.push(`🔥 собрал ${held}`);
      if (att >= 3) tags.push(`🎒 был на ${att}`);
      if (inv >= 3) tags.push(`👑 привёл ${inv}`);
      const who = u.username ? `@${escapeHtml(u.username)}` : `<code>${u.telegramId}</code>`;
      return `• <b>${escapeHtml(u.firstName)}</b> (${who}, ${escapeHtml(u.cityName || 'Минск')}) · ${tags.join(', ')}`;
    });

    sendTelegramMessage(
      chatId,
      [`🤗 <b>Кого позвать в чат «Сябры ГУЛЯЙ!» (${scored.length})</b>`, 'Организаторы 3+, участники 3+, Зоркі 3+ и Бадди:', '', ...lines].join('\n')
    );
  } catch (err: any) {
    sendTelegramMessage(chatId, `Ошибка списка /syabry: ${err?.message || err}`);
  }
  return true;
}

export function setupHostRoutes(app: Express) {
  // «Организаторы месяца» — без тех, кого я заблокировал и кто заблокировал меня
  app.get('/api/hosts/month', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await ensureHostStats();
      const hosts = cache?.month || [];
      if (!hosts.length) return res.json({ hosts: [] });
      const myId = req.telegramUser!.id;
      const [me, blockedMe] = await Promise.all([
        User.findOne({ telegramId: myId }, { blockedUsers: 1 }).lean(),
        User.distinct('telegramId', { telegramId: { $in: hosts.map((h) => h.telegramId) }, blockedUsers: myId })
      ]);
      const hidden = new Set([...(me?.blockedUsers || []), ...blockedMe].map(Number));
      res.json({ hosts: hosts.filter((h) => !hidden.has(h.telegramId)) });
    } catch (err: any) {
      console.warn('⚠️ /api/hosts/month:', err?.message || err);
      res.status(500).json({ error: 'Не удалось загрузить организаторов' });
    }
  });
}
