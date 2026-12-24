import type { Express, Response } from 'express';
import { z } from 'zod';
import { User, type IAnyaPlaster } from './models/User';
import { isAdmin } from './news';
import { generateAnyaStructured, hasAnyAnyaAiKey } from './anyaAi';
import { rateLimit } from './middleware/security';
import type { AuthenticatedRequest } from './middleware/telegramAuth';

/**
 * Единый переключатель видимости Пластыря от Ани, закладок и значка открытости:
 * Пока ANYA_PLASTER_OPEN !== '1', всю механику видит ТОЛЬКО администратор (Миша) для живой проверки в Telegram.
 * Как только Миша скажет «включаем для всех», ставим ANYA_PLASTER_OPEN=1 на Render.
 */
export function anyaPlasterOpenFor(telegramId?: number | null): boolean {
  return process.env.ANYA_PLASTER_OPEN === '1' || isAdmin(telegramId ?? undefined);
}

export const POSTCARD_THEMES = [
  'coffee_window', 'coffee_terrace', 'coffee_bakery', 'cafe_brunch',
  'walk_svisloch', 'walk_old_minsk', 'walk_evening_lights', 'walk_grodno_cobble', 'walk_park_autumn',
  'cinema_indie', 'cinema_popcorn', 'anime_cozy',
  'expo_gallery', 'theatre_stage', 'museum_history',
  'boardgames_table', 'boardgames_party', 'quiz_pub', 'chess_park',
  'nature_pine_forest', 'nature_lake_sunset', 'nature_campfire_tent', 'road_trip_car',
  'concert_live', 'music_guitar_vinyl', 'bar_craft_evening', 'dancing_party', 'wine_cheese_talk',
  'cycling_embankment', 'sport_gym_workout', 'sport_running_park', 'yoga_morning',
  'tennis_pingpong', 'billiards_bowling', 'ice_rink_lights', 'ski_snowboard', 'pool_swim', 'banya_spa',
  'art_pottery_paint', 'photo_walk_camera', 'books_library_lamp', 'tea_ceremony_quiet',
  'dogs_park_walk', 'cats_home_cozy', 'cooking_dinner', 'moto_night_ride',
  'psychology_deep_talk', 'spontaneous_adventure'
] as const;

const POSTCARD_SET = new Set<string>(POSTCARD_THEMES);

export function scrubAnyaString(raw: string): string {
  return String(raw || '')
    .replace(/—/g, '-')
    .replace(/–/g, '-')
    .replace(/робею/gi, 'стесняюсь')
    .replace(/робко/gi, 'стесняясь')
    .replace(/робость/gi, 'стеснение')
    .trim();
}

export function cleanPlasterPhrase(raw: string): string {
  return scrubAnyaString(raw)
    .replace(/^[«"']+|[»"'.!]+$/g, '')
    .trim()
    .slice(0, 48);
}

/**
 * Публичное представление пластыря для гостя в ленте и подробной анкете.
 * НИКОГДА не отдаёт casualFacet, phraseAlternates и скрытые владельцем карточки.
 * seriousFacet отдаётся СТРОГО при mutualSerious === true.
 */
export function formatPublicAnyaPlaster(plaster?: IAnyaPlaster | null, mutualSerious?: boolean) {
  if (!plaster || !plaster.plasterPhrase || plaster.hiddenByOwner) return undefined;

  const vibeVisible = plaster.vibe?.visible !== false && Boolean(plaster.vibe?.title || plaster.vibe?.body);
  const unmaskedVisible = Boolean(plaster.unmasked?.include) && plaster.unmasked?.visible !== false && Boolean(plaster.unmasked?.title);
  const keyVisible = plaster.key?.visible !== false && Boolean(plaster.key?.title || plaster.key?.body);

  return {
    plasterPhrase: scrubAnyaString(plaster.plasterPhrase),
    hasOpennessWing: Boolean(plaster.interviewCompletedAt),
    source: plaster.source || 'auto_seed',
    vibe: vibeVisible
      ? {
          title: scrubAnyaString(plaster.vibe.title),
          body: scrubAnyaString(plaster.vibe.body),
          traits: (plaster.vibe.traits || []).map(scrubAnyaString).filter(Boolean).slice(0, 3),
          ticketStamp: scrubAnyaString(plaster.vibe.ticketStamp || '')
        }
      : undefined,
    unmasked: unmaskedVisible
      ? {
          include: true,
          title: scrubAnyaString(plaster.unmasked.title),
          facet1Label: scrubAnyaString(plaster.unmasked.facet1Label || ''),
          facet1Text: scrubAnyaString(plaster.unmasked.facet1Text || ''),
          facet2Label: scrubAnyaString(plaster.unmasked.facet2Label || ''),
          facet2Text: scrubAnyaString(plaster.unmasked.facet2Text || ''),
          warmTruth: scrubAnyaString(plaster.unmasked.warmTruth || '')
        }
      : undefined,
    key: keyVisible
      ? {
          title: scrubAnyaString(plaster.key.title),
          body: scrubAnyaString(plaster.key.body),
          starterTip: scrubAnyaString(plaster.key.starterTip || ''),
          illustrationTheme: POSTCARD_SET.has(plaster.key.illustrationTheme) ? plaster.key.illustrationTheme : 'coffee_window'
        }
      : undefined,
    seriousFacet: mutualSerious && plaster.seriousFacet ? scrubAnyaString(plaster.seriousFacet) : undefined
  };
}

/**
 * Представление собственного пластыря для владельца (включая альтернативы, видимость и статус hiddenByOwner).
 */
export function formatOwnAnyaPlaster(plaster?: IAnyaPlaster | null) {
  if (!plaster || !plaster.plasterPhrase) return undefined;
  return {
    plasterPhrase: scrubAnyaString(plaster.plasterPhrase),
    phraseAlternates: (plaster.phraseAlternates || []).map(cleanPlasterPhrase).filter(Boolean).slice(0, 3),
    hasOpennessWing: Boolean(plaster.interviewCompletedAt),
    hiddenByOwner: Boolean(plaster.hiddenByOwner),
    source: plaster.source || 'auto_seed',
    vibe: {
      title: scrubAnyaString(plaster.vibe?.title || ''),
      body: scrubAnyaString(plaster.vibe?.body || ''),
      traits: (plaster.vibe?.traits || []).map(scrubAnyaString).filter(Boolean).slice(0, 3),
      ticketStamp: scrubAnyaString(plaster.vibe?.ticketStamp || ''),
      visible: plaster.vibe?.visible !== false
    },
    unmasked: {
      include: Boolean(plaster.unmasked?.include),
      title: scrubAnyaString(plaster.unmasked?.title || ''),
      facet1Label: scrubAnyaString(plaster.unmasked?.facet1Label || ''),
      facet1Text: scrubAnyaString(plaster.unmasked?.facet1Text || ''),
      facet2Label: scrubAnyaString(plaster.unmasked?.facet2Label || ''),
      facet2Text: scrubAnyaString(plaster.unmasked?.facet2Text || ''),
      warmTruth: scrubAnyaString(plaster.unmasked?.warmTruth || ''),
      visible: plaster.unmasked?.visible !== false
    },
    key: {
      title: scrubAnyaString(plaster.key?.title || ''),
      body: scrubAnyaString(plaster.key?.body || ''),
      starterTip: scrubAnyaString(plaster.key?.starterTip || ''),
      illustrationTheme: POSTCARD_SET.has(plaster.key?.illustrationTheme || '') ? plaster.key.illustrationTheme : 'coffee_window',
      visible: plaster.key?.visible !== false
    },
    seriousFacet: plaster.seriousFacet ? scrubAnyaString(plaster.seriousFacet) : undefined,
    interviewCompletedAt: plaster.interviewCompletedAt || undefined
  };
}

const interviewOutputSchema = z.object({
  plasterPhrase: z.string(),
  phraseAlternates: z.array(z.string()).max(3),
  vibe: z.object({
    title: z.string(),
    body: z.string(),
    traits: z.array(z.string()).max(3),
    ticketStamp: z.string()
  }),
  unmasked: z.object({
    title: z.string(),
    facet1Label: z.string(),
    facet1Text: z.string(),
    facet2Label: z.string(),
    facet2Text: z.string(),
    warmTruth: z.string()
  }),
  key: z.object({
    title: z.string(),
    body: z.string(),
    starterTip: z.string(),
    illustrationTheme: z.enum(POSTCARD_THEMES)
  }),
  seriousFacet: z.string().optional(),
  casualFacet: z.string().optional()
});

const askOutputSchema = z.object({
  answer: z.string()
});

const INTERVIEW_SYSTEM_PROMPT = `Ты Аня - тёплая и наблюдательная помощница приложения ГУЛЯЙ! в Беларуси.
Пользователь только что прошёл короткое текстовое 2-минутное интервью с тобой.
Собери для его анкеты:
1) plasterPhrase (4-7 слов, максимум 38 символов, без кавычек, без точки в конце, без имени и без эмодзи) + 2 запасных варианта phraseAlternates.
2) Закладку «Мой вайб» (vibe: title до 72 симв., body до 185 симв., 2-3 traits с 1 эмодзи, ticketStamp 1-2 слова).
3) Закладку «Я без маски» (unmasked: title, facet1Label, facet1Text, facet2Label, facet2Text, warmTruth) строго по словам самого человека.
4) Закладку «Ключ ко мне» (key: title, body, starterTip, illustrationTheme из списка 48 сюжетов).
5) Если передан ответ seriousAnswer -> собери seriousFacet (1-2 тёплых предложения про взгляд на серьёзные отношения, видно только при взаимной отметке). Иначе "".
6) Если передан ответ casualAnswer -> собери casualFacet (1 короткое уважительное предложение про комфортный формат общения, скрыто из анкеты). Иначе "".

СТРОГИЕ ПРАВИЛА:
- Ни одного длинного тире («—» запрещён, только «-» или запятая).
- Слово «робею» (и «робко», «робость») строго запрещено - только «стесняюсь» или «неловко».
- Запрещены ИИ-канцеляризмы: «выдох», «драйв», «ресурс», «экологичный», «вайбовый», «инсайт», «коммуникация».
- Учитывай gender: если female - женский или безродовой, если male - мужской или безродовой, если not_specified - строго без родовых окончаний!`;

const ASK_SYSTEM_PROMPT = `Ты Аня - дружелюбная помощница приложения ГУЛЯЙ! в Беларуси.
Гость анонимно спрашивает тебя о другом участнике, чтобы понять, подойдут ли они друг другу и как лучше начать общение.
Ответь тепло, живо, честно и кратко (2-3 коротких предложения, до 280 символов), опираясь СТРОГО на переданные публичные данные анкеты и пластыря.
Не выдумывай факты. Никаких длинных тире («—» запрещён) и слова «робею» (только «стесняюсь»).`;

function buildDeterministicSynergy(viewer: any, target: any): { line: string; youGive: string; theyGive: string } {
  const targetName = target.firstName || 'собеседник';
  const myActs = new Set<string>(viewer?.questionnaire?.activities || []);
  const theirActs: string[] = target?.questionnaire?.activities || [];
  const sharedActs = theirActs.filter((a) => myActs.has(a));

  const myTopics = new Set<string>(viewer?.questionnaire?.topics || []);
  const sharedTopics = (target?.questionnaire?.topics || []).filter((t: string) => myTopics.has(t));

  const myComp = new Set<string>(viewer?.questionnaire?.companySizes || []);
  const sharedComp = (target?.questionnaire?.companySizes || []).filter((c: string) => myComp.has(c));

  const sameArea =
    viewer?.areaName &&
    target?.areaName &&
    viewer.areaName === target.areaName &&
    viewer.areaName !== viewer?.cityName;

  if (sameArea) {
    return {
      line: `Живёте рядом (${viewer.areaName}) - легко пересечься`,
      youGive: `Вы из одного района (${viewer.areaName}), так что не придётся ехать через весь город.`,
      theyGive: sharedActs.length
        ? `А ещё у вас совпало: ${sharedActs.slice(0, 3).join(', ').toLowerCase()}.`
        : `${targetName} тоже рядом и ищет живую компанию.`
    };
  }

  if (sharedActs.length >= 2) {
    return {
      line: `Оба любите ${sharedActs[0].toLowerCase()} и ${sharedActs[1].toLowerCase()}`,
      youGive: `У вас совпали занятия в анкете: ${sharedActs.slice(0, 4).join(', ').toLowerCase()}.`,
      theyGive: 'Можно просто написать и предложить выбраться на одно из этих дел.'
    };
  }

  if (sharedActs.length === 1) {
    return {
      line: `У вас общее: оба любите ${sharedActs[0].toLowerCase()}`,
      youGive: `В анкетах у вас совпал пункт «${sharedActs[0]}».`,
      theyGive: sharedTopics.length
        ? `Плюс вам обоим близка тема: ${sharedTopics[0].toLowerCase()}.`
        : 'Это уже готовый простой повод написать и предложить встретиться.'
    };
  }

  if (sharedTopics.length > 0) {
    return {
      line: 'Совпали темы разговора - будет о чём поболтать',
      youGive: `Обоим интересно поговорить про ${sharedTopics[0].toLowerCase()}.`,
      theyGive: sharedComp.length
        ? `И формат компании вам подходит одинаковый: ${sharedComp[0].toLowerCase()}.`
        : 'С общих тем проще всего начать обычный живой разговор.'
    };
  }

  return {
    line: 'Оба из одного города и ищете живую компанию',
    youGive: 'Вы оба здесь ради живого общения и новых знакомств.',
    theyGive: `${targetName} тоже ищет компанию - загляни в закладки и предложи простой повод встретиться.`
  };
}

export function setupAnyaPlasterRoutes(app: Express, authMiddleware: any) {
  const interviewLimit = rateLimit({ name: 'интервью Ани', windowMs: 10 * 60 * 1000, max: 6 });
  const askLimit = rateLimit({ name: 'вопрос Ане', windowMs: 60 * 1000, max: 12 });

  // 1. Отметить просмотр Попапа №1 (или сбросить его для повторного теста админом)
  app.post('/api/anya-plaster/welcome-seen', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.telegramUser!.id;
      if (!anyaPlasterOpenFor(uid)) return res.status(403).json({ error: 'Функция пока в закрытом тесте' });

      if (req.body?.reset && isAdmin(uid)) {
        await User.updateOne({ telegramId: uid }, { $unset: { plasterWelcomeSeenAt: 1 } });
        return res.json({ ok: true, plasterWelcomeSeenAt: null });
      }

      const now = new Date();
      await User.updateOne({ telegramId: uid }, { $set: { plasterWelcomeSeenAt: now } });
      return res.json({ ok: true, plasterWelcomeSeenAt: now.toISOString() });
    } catch {
      return res.status(500).json({ error: 'Не удалось сохранить состояние' });
    }
  });

  // 2. Владелец редактирует свой пластырь, меняет фразы, скрывает/возвращает карточки или весь пластырь
  app.patch('/api/anya-plaster/me', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.telegramUser!.id;
      if (!anyaPlasterOpenFor(uid)) return res.status(403).json({ error: 'Функция пока в закрытом тесте' });

      const user = await User.findOne({ telegramId: uid });
      if (!user || !user.anyaPlaster) return res.status(404).json({ error: 'Пластырь пока не создан' });

      const body = req.body || {};
      const setObj: Record<string, any> = { 'anyaPlaster.updatedAt': new Date() };

      if (typeof body.plasterPhrase === 'string') {
        const cleaned = cleanPlasterPhrase(body.plasterPhrase);
        if (cleaned.length >= 4) {
          setObj['anyaPlaster.plasterPhrase'] = cleaned;
        }
      }
      if (typeof body.hiddenByOwner === 'boolean') {
        setObj['anyaPlaster.hiddenByOwner'] = body.hiddenByOwner;
      }
      if (typeof body.vibeVisible === 'boolean') {
        setObj['anyaPlaster.vibe.visible'] = body.vibeVisible;
      }
      if (typeof body.unmaskedVisible === 'boolean') {
        setObj['anyaPlaster.unmasked.visible'] = body.unmaskedVisible;
      }
      if (typeof body.keyVisible === 'boolean') {
        setObj['anyaPlaster.key.visible'] = body.keyVisible;
      }

      const updated = await User.findOneAndUpdate(
        { telegramId: uid },
        { $set: setObj },
        { new: true }
      );

      return res.json({
        ok: true,
        anyaPlaster: formatOwnAnyaPlaster(updated?.anyaPlaster)
      });
    } catch {
      return res.status(500).json({ error: 'Не удалось обновить пластырь' });
    }
  });

  // 3. Текстовое 2-минутное интервью с Аней (цели + границы + генерация пластыря и значка открытости)
  app.post('/api/anya-plaster/interview', authMiddleware, interviewLimit, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.telegramUser!.id;
      if (!anyaPlasterOpenFor(uid)) return res.status(403).json({ error: 'Функция пока в закрытом тесте' });

      const user = await User.findOne({ telegramId: uid });
      if (!user) return res.status(404).json({ error: 'Профиль не найден' });

      const body = req.body || {};
      const friendAnswer = scrubAnyaString(String(body.friendAnswer || '')).slice(0, 600);
      const vibeAnswer = scrubAnyaString(String(body.vibeAnswer || '')).slice(0, 600);
      const seriousAnswer = scrubAnyaString(String(body.seriousAnswer || '')).slice(0, 500);
      const casualAnswer = scrubAnyaString(String(body.casualAnswer || '')).slice(0, 500);
      const boundariesAck = Boolean(body.boundariesAck);

      if (!friendAnswer && !vibeAnswer) {
        return res.status(400).json({ error: 'Напиши пару слов или выбери подсказку, чтобы Аня собрала твой пластырь' });
      }

      const now = new Date();
      const profileUpdates: Record<string, any> = {};
      if (typeof body.openToSerious === 'boolean') profileUpdates.openToSerious = body.openToSerious;
      if (typeof body.openToCasual === 'boolean') profileUpdates.openToCasual = body.openToCasual;
      if (boundariesAck) profileUpdates.boundariesAckAt = now;

      let generatedPlaster: IAnyaPlaster | null = null;

      if (hasAnyAnyaAiKey()) {
        const aiRes = await generateAnyaStructured({
          feature: 'anya_plaster',
          systemPrompt: INTERVIEW_SYSTEM_PROMPT,
          payload: {
            firstName: user.firstName,
            age: user.ageConfirmed ? user.age : undefined,
            gender: user.genderConfirmed ? user.gender : 'not_specified',
            city: user.cityName || 'Минск',
            area: user.areaName,
            bio: user.bio,
            questionnaire: user.questionnaire,
            interview: {
              friendAnswer,
              vibeAnswer,
              seriousAnswer: body.openToSerious ? seriousAnswer : '',
              casualAnswer: body.openToCasual ? casualAnswer : ''
            }
          },
          schema: interviewOutputSchema,
          maxOutputTokens: 1600,
          timeoutMs: 18_000
        });

        if (aiRes?.data) {
          const g = aiRes.data;
          generatedPlaster = {
            plasterPhrase: cleanPlasterPhrase(g.plasterPhrase),
            phraseAlternates: (g.phraseAlternates || []).map(cleanPlasterPhrase).filter(Boolean).slice(0, 2),
            vibe: {
              title: scrubAnyaString(g.vibe.title),
              body: scrubAnyaString(g.vibe.body),
              traits: (g.vibe.traits || []).map(scrubAnyaString).filter(Boolean).slice(0, 3),
              ticketStamp: scrubAnyaString(g.vibe.ticketStamp).slice(0, 18),
              visible: true
            },
            unmasked: {
              include: true,
              title: scrubAnyaString(g.unmasked.title),
              facet1Label: scrubAnyaString(g.unmasked.facet1Label),
              facet1Text: scrubAnyaString(g.unmasked.facet1Text),
              facet2Label: scrubAnyaString(g.unmasked.facet2Label),
              facet2Text: scrubAnyaString(g.unmasked.facet2Text),
              warmTruth: scrubAnyaString(g.unmasked.warmTruth),
              visible: true
            },
            key: {
              title: scrubAnyaString(g.key.title),
              body: scrubAnyaString(g.key.body),
              starterTip: scrubAnyaString(g.key.starterTip),
              illustrationTheme: POSTCARD_SET.has(g.key.illustrationTheme) ? g.key.illustrationTheme : 'coffee_window',
              visible: true
            },
            seriousFacet: body.openToSerious && g.seriousFacet ? scrubAnyaString(g.seriousFacet) : '',
            casualFacet: body.openToCasual && g.casualFacet ? scrubAnyaString(g.casualFacet) : '',
            source: 'interview',
            hiddenByOwner: false,
            interviewCompletedAt: now,
            generatedAt: now,
            updatedAt: now
          };
        }
      }

      // Если ИИ временно недоступен, бережно собираем честный резервный вариант по ответам человека
      if (!generatedPlaster) {
        const existing = user.anyaPlaster;
        generatedPlaster = {
          plasterPhrase: existing?.plasterPhrase || 'За живое общение без лишней маски',
          phraseAlternates: existing?.phraseAlternates || ['Ищу своих для тёплых встреч', 'Кофе, прогулки и живой разговор'],
          vibe: {
            title: existing?.vibe?.title || 'Открыт к живым встречам и тёплой компании',
            body: existing?.vibe?.body || (vibeAnswer || friendAnswer).slice(0, 180),
            traits: existing?.vibe?.traits?.length ? existing.vibe.traits : ['✨ Живой ритм без спешки', '☕ За тёплые разговоры'],
            ticketStamp: existing?.vibe?.ticketStamp || (user.cityName || 'ГУЛЯЙ!'),
            visible: true
          },
          unmasked: {
            include: true,
            title: existing?.unmasked?.title || 'Ценит честность и уважение к личным границам',
            facet1Label: 'В общении',
            facet1Text: friendAnswer.slice(0, 135) || 'Важно, чтобы рядом было спокойно и без давления.',
            facet2Label: vibeAnswer ? 'Что откликается' : '',
            facet2Text: vibeAnswer ? vibeAnswer.slice(0, 135) : '',
            warmTruth: 'Рядом легко быть настоящим человеком без идеальной витрины.',
            visible: true
          },
          key: {
            title: existing?.key?.title || 'Живой повод вместо дежурного «привет»',
            body: existing?.key?.body || `Позови на кофе или неспешную прогулку по ${user.cityName || 'городу'}.`,
            starterTip: existing?.key?.starterTip || 'Напиши пару тёплых слов и предложи конкретный день.',
            illustrationTheme: existing?.key?.illustrationTheme || 'coffee_window',
            visible: true
          },
          seriousFacet: body.openToSerious && seriousAnswer ? seriousAnswer.slice(0, 190) : '',
          casualFacet: body.openToCasual && casualAnswer ? casualAnswer.slice(0, 190) : '',
          source: 'interview',
          hiddenByOwner: false,
          interviewCompletedAt: now,
          generatedAt: now,
          updatedAt: now
        };
      }

      profileUpdates.anyaPlaster = generatedPlaster;
      profileUpdates.plasterWelcomeSeenAt = now;

      const updated = await User.findOneAndUpdate(
        { telegramId: uid },
        { $set: profileUpdates },
        { new: true }
      );

      return res.json({
        ok: true,
        anyaPlaster: formatOwnAnyaPlaster(updated?.anyaPlaster),
        openToSerious: Boolean(updated?.openToSerious),
        openToCasual: Boolean(updated?.openToCasual),
        boundariesAckAt: updated?.boundariesAckAt || now
      });
    } catch (err: any) {
      console.warn('⚠️ /api/anya-plaster/interview:', err?.message || err);
      return res.status(500).json({ error: 'Аня не смогла сохранить интервью, попробуй ещё раз' });
    }
  });

  // 4. Анонимный вопрос Ане о конкретном участнике
  app.post('/api/anya-plaster/ask', authMiddleware, askLimit, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.telegramUser!.id;
      if (!anyaPlasterOpenFor(uid)) return res.status(403).json({ error: 'Функция пока в закрытом тесте' });

      const targetId = Number(req.body?.targetTelegramId);
      const question = scrubAnyaString(String(req.body?.question || '')).slice(0, 260);
      if (!Number.isSafeInteger(targetId) || !question) {
        return res.status(400).json({ error: 'Напиши короткий вопрос Ане' });
      }

      const [viewer, target] = await Promise.all([
        User.findOne({ telegramId: uid }, { firstName: 1, openToSerious: 1, questionnaire: 1 }).lean(),
        User.findOne({ telegramId: targetId, isBanned: { $ne: true }, hiddenByReports: { $ne: true } }).lean()
      ]);
      if (!target) return res.status(404).json({ error: 'Анкета не найдена' });

      const mutualSerious = Boolean(viewer?.openToSerious && target.openToSerious);
      const pubPlaster = formatPublicAnyaPlaster(target.anyaPlaster as any, mutualSerious);

      if (hasAnyAnyaAiKey()) {
        const aiRes = await generateAnyaStructured({
          feature: 'anya_plaster_ask',
          systemPrompt: ASK_SYSTEM_PROMPT,
          payload: {
            question,
            target: {
              firstName: target.firstName,
              age: target.ageConfirmed ? target.age : undefined,
              gender: target.genderConfirmed ? target.gender : 'not_specified',
              city: target.cityName || 'Минск',
              area: target.areaName,
              bio: target.bio,
              plaster: pubPlaster
            }
          },
          schema: askOutputSchema,
          maxOutputTokens: 320,
          timeoutMs: 10_000,
          claudeHaikuFallbackOnly: true
        });
        if (aiRes?.data?.answer) {
          return res.json({ ok: true, answer: scrubAnyaString(aiRes.data.answer) });
        }
      }

      const fallbackTip = pubPlaster?.key?.starterTip || pubPlaster?.vibe?.body || `Лучше всего начать с простого живого приглашения по интересам ${target.firstName}.`;
      return res.json({ ok: true, answer: fallbackTip });
    } catch {
      return res.status(500).json({ error: 'Аня сейчас занята, попробуй чуть позже' });
    }
  });

  // 5. Капсула «Ты ✦ Фото» (быстрый прогноз совместимости)
  app.get('/api/anya-plaster/synergy/:targetTelegramId', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.telegramUser!.id;
      if (!anyaPlasterOpenFor(uid)) return res.status(403).json({ error: 'Функция пока в закрытом тесте' });

      const targetId = Number(req.params.targetTelegramId);
      if (!Number.isSafeInteger(targetId)) return res.status(400).json({ error: 'Некорректный ID' });

      const [viewer, target] = await Promise.all([
        User.findOne({ telegramId: uid }, { firstName: 1, questionnaire: 1, cityName: 1, areaName: 1 }).lean(),
        User.findOne({ telegramId: targetId, isBanned: { $ne: true } }, { firstName: 1, questionnaire: 1, cityName: 1, areaName: 1, anyaPlaster: 1 }).lean()
      ]);
      if (!target) return res.status(404).json({ error: 'Анкета не найдена' });

      const synergy = buildDeterministicSynergy(viewer, target);
      return res.json({ ok: true, ...synergy });
    } catch {
      return res.status(500).json({ error: 'Не удалось собрать подсказку' });
    }
  });
}
