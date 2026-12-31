import { parseProgress, saveProgress } from './newYearStats';
import { runNewYearMail } from './newYearDelivery';
import { previewForAuthor } from './newYearPreview';
import { readLetter } from './newYearMail';
import { legalAcceptance, LEGAL_VERSION } from './legalVersion';
import { setupDonationSupportRoutes, startDonationSupportLoop } from './donationSupport';
import { setupMeetupHelp, startMeetupHelp, hostStats, welcome, reminderTime, timeRequestsSummary, myTimeRequestOf, notifyTimeRequestersOnReschedule, notifyTimeRequestersOnRepeat } from './meetupHelp';
import { setupEventLikeRoutes } from './eventLikes';
import { setupAnalyticsRoutes, analyticsConfigured, analyticsAvailableFor, invalidateAnalyticsUser, captureAnalytics } from './analytics';
import { enrollPlusRehearsal } from './analytics/plusTrial';
import { questionnaireCount } from './profile/questionnaire';
import { cleanQuestionnaire, publicQuestionnaire } from './profile/validation';
import { QUESTIONNAIRE_VERSION, legacyActivities } from './profile/questionnaire';
import dns from 'dns';
import net from 'net';
import express, { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';

// Только IPv4: у Render нет IPv6 (ENETUNREACH), а в Node 20+ внутренний Happy Eyeballs всё равно пробует IPv6 и режет тайм-аут к Telegram
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily?.(false);

// Защита процесса: временный обрыв сети до Telegram или внешнего API в фоновом запросе не должен ронять и перезапускать весь сервер
process.on('unhandledRejection', (reason: any) => {
  console.warn('⚠️ Непойманная ошибка промиса (сервер продолжает работу):', reason?.message || reason);
});
process.on('uncaughtException', (err: any) => {
  if (err?.code === 'EADDRINUSE') {
    console.error('❌ Порт уже занят:', err);
    process.exit(1);
  }
  console.error('⚠️ Непойманная ошибка (сервер продолжает работу):', err?.message || err);
});
import cors from 'cors';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { cityRanking } from './cityRanking';
import { securityHeaders, stripMongoOperators, rateLimit, corsOptions } from './middleware/security';
import { User, IUser, ActivityGoal, ACTIVITY_GOALS, GOES_WITH, DIGEST_FREQUENCIES, Gender, PreferredGender, CasualPace, CASUAL_PACES } from './models/User';
import { startDigestLoop } from './digest';
import { startWaveDigestLoop } from './waveNotify';
import { startQuietSortLoop, isQuiet, quietLast } from './quietSort';
import { startFeedbackLoop } from './feedback';
import { Event, EventCategory, IEvent, EVENT_TAGS, EVENT_CATEGORIES, SPLIT_CATEGORIES, normalizeCategory, participantPending } from './models/Event';
import { Place } from './models/Place';
import { EventTemplate } from './models/EventTemplate';
import { obfuscateCoordinates, calculateDistanceMeters } from './utils/geoUtils';
import { isKnownArea, metersBetween, realPoint, shownPoint, userCityCenter, publicMarkerFields } from './utils/userLocation';
import { Reaction, ReactionType } from './models/Reaction';
import { sendLike, WaveBurstError, WaveReportPauseError } from './social';
import { matchedUsername, meetupHostUsername } from './contactPrivacy';
import { waveQuota, WaveLimitError, rememberWaveLimitLaunch } from './waveLimit';
import { sendTelegramMessage, userMentionHtml, escapeHtml } from './utils/telegramNotify';
import { setupTelegramBot, registerTelegramWebhook } from './bot';
import { publishChatLaunch, setupAnnouncements } from './announcements';
import { canUseBelarusian, languageSettings, refreshLanguagePreview } from './i18n/access';
import { setupNewsRoutes, isAdmin, adminIds } from './news';
import { setupFundRoutes } from './fund';
import { setupHostRoutes, ensureHostStats, hostInfo, attendedCount } from './hostStats';
import { setupPollRoutes } from './polls';
import { setupMeetupSurveyRoutes } from './meetupSurvey';
import { setupSerialRoutes } from './serial';
import { registerIskraRoutes } from './iskraTip';
import { anyaPlasterOpenFor, formatOwnAnyaPlaster, formatPublicAnyaPlaster, setupAnyaPlasterRoutes } from './anyaPlaster';
import { setupAnyaWeeklyPlanRoutes, startAnyaWeeklyNotifyLoop } from './anyaWeeklyPlan';
import {setupSupport} from './support';
import { enabled as contactEnabled } from './supportStore';
import { banGuard, setupModerationRoutes, reportStopWords, BANNED_ERROR, notifyAdmins, notifyLiveStatusReview, pastAccountLine } from './moderation';
import { liveStatusReviewReason } from './liveStatusModeration';
import { pastAccount } from './deletedAccounts';
import { DeletedAccountBan } from './models/DeletedAccountBan';
import { checkStopWords, extrasText } from './stopWords';
import { startPhraseDictionary } from './phraseDictionary';
import { markInviteJoined, recordDirectInvite, ensureInvitedCounts, invitedCountOf } from './invites';
import { addedVisit, cityIds, citySearchScope, peopleCityFilter, visitsCity } from './peopleCities';
import { inBelarusBounds, resolveEventCityFromLatLng } from './data/belarusCities';
import {
  arePointsWithinMeters,
  backfillMissingCitiesFromAreaName,
  cityStatusForUser,
  getBelarusMapOverview,
  greetExistingCityPioneers,
  invalidateCityCountsCache,
  isEventInUserReach,
  maybeCelebrateCityIgnition,
  maybeGreetCityPioneer,
  resolveCitySelection,
  searchBelarusSettlementsWithVillages,
  userAnchorLngLat
} from './utils/cityScope';
import { joinEvent, isEventCreator, BY_REQUEST_LOCKED, joinAccountError } from './eventJoin';
import { setupBuddyRoutes, startBuddyLoop, buddyPairIds, inviteBuddyToNewEvent } from './buddyInvites';
import { setupEventLeaveRoutes, logEventExit } from './eventLeave';
import { meetupChatExpiresAt, setupMeetupChatRoutes } from './meetupChat';
import { setupDirectChatRoutes } from './directChat';
import { MeetupMessage } from './models/MeetupMessage';
import { setupPlacesRoutes } from './places';
import { seedEventTemplates, setupEventTemplateRoutes, findTemplate, buildExtras } from './eventTemplates';
import { setupInvitationMetrics, recordInvitationCreated } from './invitationMetrics';
import { setupMeetupMetricsRoutes } from './meetupMetrics';
import { rankEvent, distanceTo, Viewer } from './eventRanking';
import { assessPlaster, buildRankContext, scoreUser, whyShown, sharedKinds, orderForFeed, sharedPeopleAnswers } from './peopleRanking';
import { setupPlusRoutes, hasPlusAccess, addPlusLooks, placeBoosts, recordBoostViews, canSeeHidden } from './plusAccess';
import { PeopleSeen } from './models/PeopleSeen';
import { cleanAudience, audienceError, audienceFeedQuery, audienceUsersQuery, audienceNote } from './eventAudience';
import { setupPhotoRoutes, cleanPhotoIds, photoUrl } from './photos';
import { setupWishRoutes, startWishLoop, onMeetupFromWish, notifyWishersOfMeetup, inviteToMeetup, INVITE_MAX, sendWithButtons, Btn, CUSTOM_WISH } from './wishes';
import { EVENT_MESSAGE_TEXTS, BOT_ACCESS_TEXTS, WAVE_GATE_TEXTS } from './texts';
import { setupHelloRoutes, startHelloLoop } from './hello';
import { Wish, WishGroup, WISH_WINDOWS, WishWindow } from './models/Wish';
import { searchPreferenceRules, validProfileAge } from './preferences';
import { discoveryPreferences, photoAccessAllowed, publicAvatar, serveTelegramPhoto } from './photoAccess';
import { startNudgeLoop } from './nudges';
import { startProposalLoop, setupProposalRoutes, fixAutoMeetupHosts } from './proposals';
import { setupAccountRoutes } from './account';
import { setupPlaceSuggestionRoutes, backfillPlaceAuthors } from './placeSuggestions';
import { runPlaceImports } from './placesImport';
import { setupAfishaRoutes, startAfishaLoop } from './afisha';
import { setupThreadsCuratorRoutes } from './threadsCurator';
import { setupHostFollowRoutes, startHostFollowLoop, followedHostIdsOf } from './hostFollow';
import { setupSmartGatherRoutes, startSmartGatherLoop, prepareEventSmartGather, notifySmartGatherAdminRequest, smartReasonsForViewer, recordSmartInviteSignup, recordSmartInviteApproval } from './smartGather';
import { startWeeklySeriesLoop, weeklyLabelOf } from './weeklySeries';
import { setupGameRoutes, startGameStatsLoop } from './games';
import { setupGameScoreRoutes } from './gameScores';
import { setupSeaRoutes, startSeaStatsLoop } from './sea';
import { setupDrawRoutes } from './draw';
import { startReminderLoop, notifyParticipants, sendEventButtons, eventSummaryHtml, eventAppPath, formatWhen, seatsTaken, companyNote, rsvpButtons } from './eventNotify';

dotenv.config();

import compression from 'compression';
import { trafficMeter, startTrafficReport } from './middleware/traffic';
import { supportPortrait, avatarFor, setupAvatarRoutes, storeAvatar, isOwnAvatarLink, isOwnPhotoUrl, moveAvatarsOut, syncEventAvatars, syncAllEventAvatars, replaceOldStubAvatar, NO_PHOTO } from './avatars';
import { legalVisibleQuery, removeNonConsented } from './legal';
import { registerAvatarUpload } from './photoModeration';
import { needsRecruitHelp, startRecruitLoop } from './recruitHelp';
import { startNearbyLoop, setupNearbyRoutes, nearbySettingsOf } from './nearbyInvite';
import { comfortFor } from './eventComfort';

const app = express();
// Render стоит перед нами прокси: настоящий IP человека — в X-Forwarded-For
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders);
app.use(cors(corsOptions));
// Сколько трафика уходит по каждому адресу — раз в час в лог (стоит до сжатия, считает сжатые байты)
app.use(trafficMeter);
startTrafficReport();
// Сжатие ответов: списки людей и сходок становятся в разы легче
app.use(compression());
// Медленные запросы — в лог Render, чтобы было видно, что тормозит
app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - started;
    if (ms > 1500 || res.statusCode >= 500) console.log(`🐢 ${req.method} ${req.route?.path || '[route]'} ${res.statusCode} ${ms} мс`);
  });
  next();
});
app.use(express.json({ limit: '5mb' })); // фото приходят уже сжатыми (~100 КБ), запас — для старых тяжёлых
// Ключи «$ne», «a.b» из тела и адреса — вырезаем, чтобы нельзя было подменить запрос к базе
app.use(stripMongoOperators);
// Частота запросов: чтение (карта тянет сотни аватарок) — щедро, изменения — строже. Вебхук Telegram не ограничиваем
const isWebhook = (req: Request) => req.path.startsWith('/api/telegram/');
app.use('/api', rateLimit({ name: 'все запросы', windowMs: 60 * 1000, max: 1500, skip: isWebhook }));
app.use('/api', rateLimit({ name: 'изменения', windowMs: 60 * 1000, max: 120, skip: (req) => req.method === 'GET' || isWebhook(req) }));
// Забаненные не могут ничего менять
setupSupport(app);
// The statistics handler checks current consent and ban in one indexed lookup.
app.post('/api/new-year/progress', telegramAuthMiddleware as any,
  rateLimit({name:'ny-progress',windowMs:60000,max:12}), async (req:AuthenticatedRequest,res:Response) => {
    const progress=parseProgress(req.body);
    if(!progress)return res.sendStatus(400);
    const id=req.telegramUser!.id;
    try {
      await saveProgress(mongoose.connection.db!,id,req.get('x-telegram-init-data')||'',analyticsAvailableFor(id),progress);
      return res.status(204).end();
    } catch {return res.status(503).end();}
  });
app.use('/api', banGuard);

// Подключение к MongoDB
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/yesminsk';
// Первое подключение не удалось (Atlas занят, сеть) — пробуем снова каждые 5 секунд.
// Без повтора сервер так и остаётся без базы, и каждый запрос ждёт 10 секунд и падает
const connectDb = (attempt = 1): Promise<void> =>
  mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 10000 }).then(() => undefined, (err: any) => {
    console.warn(`⚠️ MongoDB не подключилась (попытка ${attempt}):`, err?.message || err);
    return new Promise<void>((r) => setTimeout(r, 5000)).then(() => connectDb(attempt + 1));
  });
mongoose.connection.on('disconnected', () => console.warn('⚠️ MongoDB отключилась, переподключаемся'));
mongoose.connection.on('reconnected', () => console.log('✅ MongoDB снова на связи'));
connectDb()
  .then(async () => {
    console.log('✅ MongoDB успешно подключена');
    void runNewYearMail(mongoose.connection.db!).catch(() => console.warn('Новогодняя почта остановлена'));
    const loadPreview = () => refreshLanguagePreview(mongoose.connection.db!);
    void startPhraseDictionary();
    await loadPreview();
    setInterval(loadPreview, 60_000).unref();
    void publishChatLaunch().catch(() => console.warn('Не удалось опубликовать новость о чате'));
    removeTestProfiles();
    runPlaceImports();
    markCompletedProfiles();
    restoreSwipeHides();
    fixMovedAreaPoints();
    widenFuzzyLocations();
    fixOneSeatEvents();
    fixAutoMeetupHosts();
    moveAvatarsOut().then(syncAllEventAvatars).then(replaceOldStubAvatar);
    backfillPlaceAuthors();
    backfillMissingCitiesFromAreaName().then(() => greetExistingCityPioneers());
    removeNonConsented();
    seedEventTemplates();
    rememberWaveLimitLaunch();
  })
  .catch((err: any) => console.warn('⚠️ Ошибка подключения MongoDB:', err?.message || err));

// Анкеты, заполненные до пометки «анкета заполнена»: интересы выбирали — значит, форму сохраняли
async function markCompletedProfiles() {
  try {
    const res = await User.updateMany({ profileCompleted: { $exists: false }, 'goals.0': { $exists: true } }, { $set: { profileCompleted: true } });
    if (res.modifiedCount) console.log(`✅ Отмечены заполненные анкеты: ${res.modifiedCount}`);
  } catch (err: any) {
    console.warn('⚠️ Пометка заполненных анкет:', err?.message || err);
  }
}

// Сходки «на 1 место» сразу полные (организатор занимает место сам) — делаем 2
async function fixOneSeatEvents() {
  try {
    const r = await Event.updateMany({ maxParticipants: 1 }, { $set: { maxParticipants: 2 } });
    if (r.modifiedCount) console.log(`✅ Сходки на 1 место → 2: ${r.modifiedCount}`);
  } catch (err: any) {
    console.warn('⚠️ Сходки на 1 место:', err?.message || err);
  }
}

// Точки районов, которые поправили: [lng, lat] было → стало. У «Минск-Мира» была опечатка (стоял за Малиновкой),
// остальные стояли на краю района. Кто сохранял анкету со старой точкой района, переносим на новую
const MOVED_AREA_POINTS: [[number, number], [number, number]][] = [
  [[27.44, 53.862], [27.54, 53.868]], // Минск-Мир
  [[27.66, 53.866], [27.678, 53.879]], // Ангарская
  [[27.5, 53.952], [27.48, 53.94]], // Лебяжий
  [[27.425, 53.897], [27.437, 53.884]], // Сухарево
  [[27.59, 53.942], [27.607, 53.947]] // Зелёный Луг
];
async function fixMovedAreaPoints() {
  try {
    let moved = 0;
    for (const [from, [lng, lat]] of MOVED_AREA_POINTS) {
      const users = await User.find({ 'locationExact.coordinates': from }, { _id: 1 }).lean();
      for (const u of users) {
        await User.updateOne({ _id: u._id }, { $set: { 'locationExact.coordinates': [lng, lat], 'locationFuzzy.coordinates': obfuscateCoordinates(lng, lat) } });
      }
      moved += users.length;
    }
    if (moved) console.log(`✅ Точки районов перенесены: ${moved}`);
  } catch (err: any) {
    console.warn('⚠️ Точки районов:', err?.message || err);
  }
}

// Метки раньше смещались на 300-500 м. Тем, у кого смещение меньше 500 м и метку не ставили сами, смещаем заново на 500-800 м
async function widenFuzzyLocations() {
  try {
    const users = await User.find({ locationManual: { $ne: true }, 'locationExact.coordinates.1': { $exists: true } }, { locationExact: 1, locationFuzzy: 1 }).lean();
    let moved = 0;
    for (const u of users) {
      const [lng, lat] = u.locationExact!.coordinates;
      const f = u.locationFuzzy?.coordinates;
      if (f && f.length === 2 && calculateDistanceMeters(lat, lng, f[1], f[0]) >= 490) continue;
      await User.updateOne({ _id: u._id }, { $set: { 'locationFuzzy.coordinates': obfuscateCoordinates(lng, lat) } });
      moved++;
    }
    if (moved) console.log(`✅ Метки смещены на 500-800 м: ${moved}`);
  } catch (err: any) {
    console.warn('⚠️ Смещение меток:', err?.message || err);
  }
}

// Раньше свайп влево скрывал человека навсегда. Один раз возвращаем всех скрытых так,
// кроме пар, где была жалоба: там скрытие остаётся
async function restoreSwipeHides() {
  const KEY = 'restore-swipe-hides-2026-10-25';
  try {
    const migrations = mongoose.connection.db!.collection('migrations');
    if (await migrations.findOne({ key: KEY })) return;
    const Report = mongoose.models.Report;
    const hides = await Reaction.find({ type: 'dislike' }).lean();
    let restored = 0;
    for (const h of hides) {
      const reported = Report ? await Report.exists({ fromTelegramId: h.fromTelegramId, targetType: 'user', targetId: String(h.toTelegramId) }) : null;
      if (reported) continue;
      await User.updateOne({ telegramId: h.fromTelegramId }, { $pull: { blockedUsers: h.toTelegramId } });
      await Reaction.deleteOne({ _id: h._id });
      restored++;
    }
    await migrations.insertOne({ key: KEY, restored, at: new Date() });
    console.log(`↩️ Возвращены скрытые свайпом: ${restored} из ${hides.length}`);
  } catch (err: any) {
    console.warn('⚠️ Возврат скрытых:', err?.message || err);
  }
}

// Самое большое фото в анкете (data:-строка, ~450 КБ)
const MAX_AVATAR_CHARS = 600_000;

// Фото профиля: своё сжатое фото (JPEG/PNG/WebP) или ссылка на фото из Telegram / заглушку.
// Чужие адреса не пускаем: по ним можно узнать IP каждого, кто открыл анкету
const AVATAR_DATA_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const AVATAR_HOSTS = ['t.me', 'cdn1.telegram-cdn.org', 'cdn4.telegram-cdn.org', 'cdn5.telegram-cdn.org', 'images.unsplash.com'];
function isAllowedAvatar(value: string): boolean {
  if (value.startsWith('data:')) return AVATAR_DATA_RE.test(value);
  try {
    const url = new URL(value);
    const appHost = process.env.MINI_APP_URL ? new URL(process.env.MINI_APP_URL).host : '';
    return url.protocol === 'https:' && (AVATAR_HOSTS.includes(url.host) || url.host === appHost || url.host === 'yesminsk-app.vercel.app');
  } catch {
    return false;
  }
}

// Строка из формы: обрезаем пробелы и длину; не строка — undefined
const cleanText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

// Точка [lat, lng] из формы: числа в разумных пределах, иначе null
function cleanLatLng(v: unknown): [number, number] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [lat, lng] = v.map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lat, lng];
}

// Выдуманные анкеты из /api/users/seed — удаляем с рабочего сервера, чтобы люди не писали «пустоте»
const TEST_PROFILES = [
  'daria_minsk', 'max_oktyabr', 'alena_art', 'andrei_borovaya', 'polly_uruchye',
  'dzmitry_chelyusk', 'sveta_pobeda', 'ilya_zyba', 'olga_komarovka', 'evgeny_vostok'
].map((username, i) => ({ telegramId: 90000001 + i, username }));

async function removeTestProfiles() {
  if (process.env.ALLOW_SEED === 'true') return; // при разработке тестовые анкеты нужны
  try {
    const result = await User.deleteMany({ $or: TEST_PROFILES });
    if (result.deletedCount) {
      const ids = TEST_PROFILES.map((p) => p.telegramId);
      await Reaction.deleteMany({ $or: [{ fromTelegramId: { $in: ids } }, { toTelegramId: { $in: ids } }] });
      console.log(`🧹 Удалены тестовые анкеты: ${result.deletedCount}`);
    }
  } catch (err: any) {
    console.warn('⚠️ Не удалось удалить тестовые анкеты:', err?.message || err);
  }
}

// Строгое извлечение string из req.params (устраняет TS2345 на Render)
const getParamId = (id: unknown): string => {
  if (Array.isArray(id)) return String(id[0] || '').trim();
  return String(id || '').trim();
};

// ==========================================
// 1. ПРОФИЛЬ ТЕКУЩЕГО ПОЛЬЗОВАТЕЛЯ («Я»)
// ==========================================
// Новая анкета из данных Telegram (по умолчанию — центр Минска, метка со смещением)
function newUserFields(tgUser: any) {
  const defaultLng = 27.5615;
  const defaultLat = 53.9045;
  return {
    telegramId: tgUser.id,
    firstName: tgUser.first_name,
    lastName: tgUser.last_name,
    username: tgUser.username,
    avatarUrl: tgUser.photo_url || NO_PHOTO, // нет фото в Telegram — нейтральный силуэт
    goal: 'walk',
    age: 25,
    gender: 'not_specified',
    preferredGender: 'all',
    preferredAgeRange: { min: 18, max: 99 },
    hasAgreedToRules: false,
    locationExact: { type: 'Point', coordinates: [defaultLng, defaultLat] },
    locationFuzzy: { type: 'Point', coordinates: obfuscateCoordinates(defaultLng, defaultLat) },
    areaName: 'Немига / Центр',
    isTourist: false,
    blockedUsers: [],
    ...(tgUser.allows_write_to_pm ? { canMessage: true } : {})
  };
}

// Поиск любого города, посёлка или маленькой деревни Беларуси (включая живой добор мелких сёл)
app.get('/api/cities/search', rateLimit({ name: 'поиск городов', windowMs: 60 * 1000, max: 60 }), async (req: Request, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const items = await searchBelarusSettlementsWithVillages(q, 24);
    res.json({ items });
  } catch {
    res.status(500).json({ error: 'Ошибка поиска города' });
  }
});

// Живая сводка реальных счётчиков людей по всем городам и сёлам для карты «🇧🇾 Вся Беларусь»
app.get('/api/cities/overview', rateLimit({ name: 'обзор городов', windowMs: 60 * 1000, max: 60 }), async (_req: Request, res: Response) => {
  try {
    const overview = await getBelarusMapOverview();
    res.json(overview);
  } catch {
    res.status(500).json({ error: 'Ошибка загрузки сводки городов' });
  }
});

app.get('/api/cities/ranking', rateLimit({ name: 'рейтинг мест', windowMs: 60000, max: 30 }), async (_req: Request, res: Response) => {
  try {
    res.json(await cityRanking());
  } catch {
    res.status(503).json({ error: 'Не удалось загрузить рейтинг' });
  }
});

// Share one thumbnail across the burst of holiday opens, never the recipient's letter.
let authorPhoto: {until:number; image:Promise<string>} | undefined;
function loadNewYearLetter(account:mongoose.Types.ObjectId, signed:string, track:boolean) {
  return readLetter(mongoose.connection.db!, account, signed, () => {
    if (!authorPhoto || Date.now() >= authorPhoto.until) {
      const image = User.findOne({ username: /^evilman1840$/i, telegramId: { $in: adminIds() } }, { _id: 1 }).lean()
        .then(author => author ? supportPortrait(author._id) : '').catch(() => '');
      authorPhoto = {until: Date.now() + 60000, image};
    }
    return authorPhoto.image;
  }, track);
}

app.get('/api/users/me', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    if (req.query.letter === 'ny2027') {
      res.set('Cache-Control', 'private, no-store');
      const reader = await User.findOne({telegramId:tgUser.id, hasAgreedToRules:true, isBanned:{$ne:true},
        legalVersion:LEGAL_VERSION}, {_id:1}).lean();
      const letter = reader && await loadNewYearLetter(reader._id, req.get('x-telegram-init-data') || '', analyticsAvailableFor(tgUser.id));
      return res.json({newYearLetter:letter || null});
    }
    let user = await User.findOne({ telegramId: tgUser.id }).select('+language +cityNameBe');
    if (user?.isBanned) return res.json({ telegramId: tgUser.id, isBanned: true, contactEnabled: contactEnabled() });
    if (!user && await DeletedAccountBan.exists({ _id: tgUser.id })) {
      return res.json({ telegramId: tgUser.id, isBanned: true, accountDeleted: true });
    }

    // До согласия с Соглашением и Политикой ничего не сохраняем: отдаём черновик в памяти,
    // запись в базе появится после «Выходим гулять!» (agree-rules)
    const isDraft = !user;
    if (!user) {
      user = new User(newUserFields(tgUser));
    } else {
      // Без save(): старая анкета с полем, которое не проходит проверку схемы, не должна ронять вход
      user.lastActiveAt = new Date();
      const set: Record<string, any> = { lastActiveAt: user.lastActiveAt };
      // Завёл или сменил @username в Telegram — запоминаем (иначе ему нельзя написать)
      // Но: initData в открытом приложении не обновляется. Если username только что подхватили через «Готово, проверь»
      // (Bot API), а initData ещё старый, без username, — не стираем
      const checkedFresh = user.usernameCheckedAt && Date.now() - new Date(user.usernameCheckedAt).getTime() < 24 * 60 * 60 * 1000;
      if ((tgUser.username || '') !== (user.username || '') && !(checkedFresh && !tgUser.username)) {
        user.username = tgUser.username || undefined;
        set.username = tgUser.username || '';
      }
      // Фото из Telegram (не своё загруженное): ссылка меняется, когда человек меняет фото в Telegram — обновляем
      if (tgUser.photo_url && user.avatarUrl !== tgUser.photo_url && /^https:\/\/t\.me\/i\/userpic\//.test(user.avatarUrl || '')) {
        user.avatarUrl = tgUser.photo_url;
        set.avatarUrl = tgUser.photo_url;
      }
      await User.updateOne({ _id: user._id }, { $set: set });
      if (set.avatarUrl) syncEventAvatars(user.telegramId, set.avatarUrl).catch(() => {});
    }
    // Telegram сообщает, разрешил ли человек боту писать. Если бот уже упёрся в блокировку (false) — не верим:
    // разрешение остаётся и после «Остановить бота», а вернёт его «Перезапустить» в чате (/start)
    if (!isDraft && tgUser.allows_write_to_pm && user.canMessage === undefined) {
      user.canMessage = true;
      user.botBlockedAt = undefined;
      await User.updateOne({ _id: user._id }, { $set: { canMessage: true }, $unset: { botBlockedAt: 1 } });
    }

    const userObj: any = user.toObject ? user.toObject() : { ...user };
    // Точку не ставил — центр района из анкеты, а не центр Минска по умолчанию
    const real = realPoint(user);
    userObj.coordinates = real ? [real[1], real[0]] : [53.9045, 27.5615]; // [lat, lng]
    // Где тебя видят другие: смещённая метка или та, что поставил сам
    const shown = shownPoint(user, true);
    if (shown) userObj.shownCoordinates = [shown[1], shown[0]];
    userObj.locationManual = Boolean(user.locationManual);
    userObj.photos = (user.photos || []).map(photoUrl); // ещё фото в анкете — адресами
    userObj.avatarUrl = avatarFor(user.telegramId, user.avatarUrl);
    delete userObj.faceCheckedFor;
    delete userObj.hasFacePhoto;
    userObj.analyticsAvailable = analyticsAvailableFor(user.telegramId);
    userObj.contactEnabled = contactEnabled();
    userObj.isAdmin = isAdmin(user.telegramId); // модератор: может удалять любые сходки
    if (userObj.isAdmin) userObj.newYearPreview = previewForAuthor(tgUser, req.get('x-telegram-init-data') || '', userObj.avatarUrl);
    if (!isDraft && userObj.hasAgreedToRules) {
      const letter = await loadNewYearLetter(userObj._id, req.get('x-telegram-init-data') || '', userObj.analyticsAvailable).catch(() => undefined);
      if (letter) {
        res.set('Cache-Control', 'private, no-store');
        userObj.newYearLetter = letter;
      }
    }
    userObj.gamesOpen = process.env.GAMES_OPEN === '1' || userObj.isAdmin; // вкладка «Игры» и человечки на карте
    userObj.anyaPlasterOpen = anyaPlasterOpenFor(user.telegramId); // Пластырь от Ани, закладки и значок открытости (пока только для админа, пока ANYA_PLASTER_OPEN !== '1')
    if (userObj.anyaPlasterOpen) {
      userObj.anyaPlaster = formatOwnAnyaPlaster(user.anyaPlaster);
      userObj.plasterWelcomeSeenAt = user.plasterWelcomeSeenAt || undefined;
      userObj.boundariesAckAt = user.boundariesAckAt || undefined;
    } else {
      delete userObj.anyaPlaster;
      delete userObj.plasterWelcomeSeenAt;
      delete userObj.boundariesAckAt;
    }
    Object.assign(userObj, languageSettings(tgUser.id, user.language));
    if (!isDraft) userObj.waves = await waveQuota(user).catch(() => undefined); // дневной лимит 👋: сколько осталось
    userObj.liveStatus = activeLiveStatus(user);
    userObj.nearby = nearbySettingsOf(user); // блок «Сходки рядом» в анкете
    await Promise.all([ensureHostStats(), ensureInvitedCounts()]);
    const myHost = hostInfo(user.telegramId);
    userObj.hostedCount = myHost?.held || undefined;
    userObj.hostActive = myHost?.active || undefined;
    userObj.attendedCount = attendedCount(user.telegramId);
    userObj.invitedCount = invitedCountOf(user.telegramId) || undefined;
    userObj.cityId = user.cityId || 'minsk';
    userObj.cityName = user.cityName || 'Минск';
    userObj.cityStatus = await cityStatusForUser(user);

    // Если открыли по ссылке друга (?startapp=inv_<id>), передаём город/село пригласившего (включая деревни geo:...)
    const initDataRaw = req.get('x-telegram-init-data') || '';
    const startParam = new URLSearchParams(initDataRaw).get('start_param') || '';
    const invMatch = startParam.match(/^inv_(\d+)/i);
    const invId = invMatch ? Number(invMatch[1]) : 0;
    if (Number.isSafeInteger(invId) && invId > 0 && invId !== tgUser.id) {
      const inviter = await User.findOne({ telegramId: invId }, { firstName: 1, cityId: 1, cityName: 1, cityCenter: 1 }).lean();
      if (inviter?.cityId && inviter.cityName) {
        const [iLng, iLat] = userCityCenter(inviter);
        userObj.inviterCity = {
          cityId: inviter.cityId,
          cityName: inviter.cityName,
          cityCoords: [iLat, iLng],
          inviterName: inviter.firstName
        };
      }
    }

    if (!isDraft) await enrollPlusRehearsal(tgUser.id).catch(() => {});
    res.json(userObj);
  } catch (err: any) {
    console.warn('⚠️ /api/users/me:', err?.message || err);
    res.status(500).json({ error: 'Ошибка получения профиля' });
  }
});

app.put('/api/users/language', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  if (!canUseBelarusian(req.telegramUser?.id)) return res.sendStatus(403);
  const language = req.body?.language;
  if (language !== 'be' && language !== 'ru') return res.sendStatus(400);
  try {
    const result = await User.updateOne(
      { telegramId: req.telegramUser!.id, isBanned: { $ne: true } }, { $set: { language } }
    );
    if (!result.matchedCount) return res.sendStatus(404);
    res.json({ language });
  } catch {
    res.sendStatus(503);
  }
});

app.post('/api/users/profile-invite-seen', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await User.findOneAndUpdate({ telegramId: req.telegramUser!.id }, { $set: { profileInviteSeenVersion: QUESTIONNAIRE_VERSION } });
    if (!user) return res.status(400).json({ error: 'Сначала заполни основную анкету' });
    res.json({ version: QUESTIONNAIRE_VERSION });
  } catch { res.status(500).json({ error: 'Не получилось сохранить' }); }
});

// Человек разрешил боту писать (системное окно в мини-приложении) — бот сразу пишет, чтобы появился диалог
app.post('/api/users/bot-access', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const myId = req.telegramUser!.id;
    if (!req.body?.allowed) return res.sendStatus(204);
    const before = await User.findOneAndUpdate({ telegramId: myId }, { $set: { canMessage: true }, $unset: { botBlockedAt: 1 } });
    // Приветствие — только если раньше бот не мог писать (чтобы не дублировать)
    if (before && before.canMessage !== true) sendTelegramMessage(myId, BOT_ACCESS_TEXTS.welcome, 'Открыть «ГУЛЯЙ!»');
    res.sendStatus(204);
  } catch {
    res.sendStatus(500);
  }
});

// Принять новую редакцию Соглашения и Политики (зарегистрированные раньше)
app.post('/api/users/accept-legal', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const accepted = legalAcceptance(req.body, req.body?.version);
    if (!accepted) {
      return res.status(400).json({ error: 'Открой приложение заново, чтобы увидеть актуальные условия' });
    }
    const telegramId = req.telegramUser!.id;
    const result = await User.updateOne(
      { telegramId, hasAgreedToRules: true },
      { $set: accepted }
    );
    if (!result.matchedCount) return res.status(404).json({ error: 'Аккаунт не найден' });
    invalidateAnalyticsUser(telegramId);
    await enrollPlusRehearsal(telegramId).catch(() => {});
    res.sendStatus(204);
  } catch (err: any) {
    console.warn('⚠️ /api/users/accept-legal:', err?.message || err);
    res.status(500).json({ error: 'Не получилось сохранить' });
  }
});

// Онбординг: согласие с правилами + выбор города/села + прямой инвайт
app.post('/api/users/agree-rules', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const accepted = legalAcceptance(req.body, req.body?.legalVersion);
    if (!accepted) {
      return res.status(400).json({ error: 'Открой приложение заново, чтобы увидеть актуальные условия' });
    }
    if (await DeletedAccountBan.exists({ _id: tgUser.id })) return res.status(403).json({ error: BANNED_ERROR });
    const acceptance = { hasAgreedToRules: true, ...accepted };
    // Заголовок уже проверен telegramAuthMiddleware. Поддерживаем ссылку и для старого клиента.
    const initData = req.get('x-telegram-init-data');
    const startParam = new URLSearchParams(initData).get('start_param');
    const inviteFromLink = startParam?.match(/^inv_(\d+)(?:_[a-z0-9_]+)?$/i);
    const inviterId = Number(inviteFromLink?.[1] ?? req.body?.inviterId);
    if (Number.isSafeInteger(inviterId) && inviterId > 0) {
      await recordDirectInvite(tgUser.id, inviterId);
    }
    const chosenCity = resolveCitySelection({
      cityId: req.body?.cityId,
      cityName: req.body?.cityName,
      cityCoords: req.body?.cityCoords
    });
    const customCoords = cleanLatLng(req.body?.coordinates);
    // Запись создаём только сейчас, после согласия
    if (!(await User.exists({ telegramId: tgUser.id }))) {
      const base = newUserFields(tgUser) as any;
      if (canUseBelarusian(tgUser.id) && req.body?.language === 'be') base.language = 'be';
      if (chosenCity) {
        base.cityId = chosenCity.cityId;
        base.cityName = chosenCity.cityName;
        base.cityNameBe = chosenCity.cityNameBe || null;
        base.cityCenter = chosenCity.cityCenter;
        const [cLng, cLat] = customCoords && inBelarusBounds(customCoords[0], customCoords[1])
          ? [customCoords[1], customCoords[0]]
          : chosenCity.cityCenter;
        base.locationExact = { type: 'Point', coordinates: [cLng, cLat] };
        base.locationFuzzy = { type: 'Point', coordinates: obfuscateCoordinates(cLng, cLat) };
        if (chosenCity.cityId !== 'minsk') base.areaName = chosenCity.cityName;
      }
      await User.create({ ...base, ...acceptance });
      // Вернулся после удаления аккаунта, а на прежнюю анкету жаловались — показываем модератору
      pastAccount(tgUser.id)
        .then((past) => {
          if (!past?.reports) return;
          notifyAdmins(`♻️ <b>Вернулся после удаления</b>\n${userMentionHtml({ telegramId: tgUser.id, firstName: tgUser.first_name, username: tgUser.username })} · ID ${tgUser.id}\n\n${pastAccountLine(past)}`, [
            { text: '🚫 Забанить', data: `ban:${tgUser.id}:return` }
          ]);
        })
        .catch(() => {});
    }
    const cityPatch: Record<string, any> = {};
    if (chosenCity) {
      cityPatch.cityId = chosenCity.cityId;
      cityPatch.cityName = chosenCity.cityName;
      cityPatch.cityNameBe = chosenCity.cityNameBe || null;
      cityPatch.cityCenter = chosenCity.cityCenter;
      if (chosenCity.cityId !== 'minsk') {
        const [cLng, cLat] = customCoords && inBelarusBounds(customCoords[0], customCoords[1])
          ? [customCoords[1], customCoords[0]]
          : chosenCity.cityCenter;
        cityPatch.areaName = chosenCity.cityName;
        cityPatch.locationExact = { type: 'Point', coordinates: [cLng, cLat] };
        cityPatch.locationFuzzy = { type: 'Point', coordinates: obfuscateCoordinates(cLng, cLat) };
      }
    }
    const user = await User.findOneAndUpdate(
      { telegramId: tgUser.id },
      { ...acceptance, ...cityPatch },
      { new: true }
    );
    invalidateCityCountsCache();
    // Пришёл по приглашению друга — благодарим того, кто позвал
    if (user?.hasAgreedToRules) {
      markInviteJoined(tgUser.id).catch(() => console.warn('Не удалось обработать приглашение'));
    }
    invalidateAnalyticsUser(tgUser.id);
    const cityStatus = await cityStatusForUser(user);
    maybeCelebrateCityIgnition(cityStatus, adminIds()).catch((err) => console.warn('⚠️ Поздравление города:', err?.message || err));
    maybeGreetCityPioneer(user, cityStatus).catch((err) => console.warn('⚠️ Поздравление первопроходца:', err?.message || err));
    res.json({ success: true, user, cityStatus });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка обновления правил' });
  }
});

// ==========================================
// 2. ОБНОВЛЕНИЕ ПРОФИЛЯ ПОЛЬЗОВАТЕЛЯ
// ==========================================
const handleUpdateProfile = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const {
      name,
      firstName,
      age,
      gender,
      preferredGender,
      preferredAgeRange,
      openToSerious,
      openToCasual,
      casualPace,
      bio,
      goal,
      goals,
      customGoal,
      goesWith,
      digest,
      isEmpath,
      coordinates,
      areaName,
      isTourist,
      avatarUrl,
      isProfileActive,
      mapHidden,
      isGuide,
      guideAbout,
      photoOnly,
      photos,
      ageConfirmed,
      genderConfirmed
    } = req.body;

    const updateData: any = {};
    if (req.body.questionnaire !== undefined) {
      try { updateData.questionnaire = cleanQuestionnaire(req.body.questionnaire); }
      catch (err: any) { return res.status(400).json({ error: err.message }); }
    }
    // Ещё до 5 фото в анкете (id из /api/photos)
    if (cleanPhotoIds(photos)) updateData.photos = cleanPhotoIds(photos);
    const cleanName = cleanText(firstName || name, 40);
    if (cleanName) updateData.firstName = cleanName;
    if (avatarUrl && !isOwnAvatarLink(String(avatarUrl))) {
      // Защита базы от огромных фото (приложение сжимает их до ~100 КБ)
      if (String(avatarUrl).length > MAX_AVATAR_CHARS) {
        return res.status(413).json({ error: 'Фото слишком большое. Загрузи его ещё раз, приложение сожмёт автоматически' });
      }
      if (typeof avatarUrl !== 'string' || !isAllowedAvatar(avatarUrl)) {
        return res.status(400).json({ error: 'Это фото не подходит. Выбери фото JPEG или PNG с телефона' });
      }
      // Новое фото — в коллекцию avatars, в анкету метку
      updateData.avatarUrl = String(avatarUrl).startsWith('data:') ? await storeAvatar(tgUser.id, String(avatarUrl)) : avatarUrl;
      // Новое фото — копия в канал модерации с кнопкой «Удалить»
      if (String(updateData.avatarUrl).startsWith('avatar:')) registerAvatarUpload(tgUser.id, String(avatarUrl), String(updateData.avatarUrl).slice(7)).catch(() => {});
    }
    if (bio !== undefined) updateData.bio = cleanText(bio, 200) ?? '';
    if (ACTIVITY_GOALS.includes(goal)) updateData.goal = goal as ActivityGoal;
    if (Array.isArray(goals)) {
      const clean = [...new Set(goals.filter((g: any) => ACTIVITY_GOALS.includes(g)))] as ActivityGoal[];
      if (clean.length) {
        updateData.goals = clean;
        updateData.goal = clean[0];
      }
    }
    if (customGoal !== undefined) updateData.customGoal = String(customGoal).trim().slice(0, 30);
    if (updateData.questionnaire?.activities?.length) Object.assign(updateData, legacyActivities(updateData.questionnaire.activities));
    if (GOES_WITH.includes(goesWith)) updateData.goesWith = goesWith;
    if (DIGEST_FREQUENCIES.includes(digest)) updateData.digest = digest;
    if (age !== undefined) {
      // ГУЛЯЙ! — только для взрослых
      if (!Number.isFinite(Number(age)) || Number(age) < 18) return res.status(400).json({ error: '«ГУЛЯЙ!» только для тех, кому 18+' });
      if (!validProfileAge(age)) return res.status(400).json({ error: 'Укажи возраст целым числом от 18 до 99 лет' });
      updateData.age = Number(age);
      if (ageConfirmed) updateData.ageConfirmed = true;
      // Возраст указан сам и интересы выбраны — анкету можно показывать
      if (ageConfirmed && Array.isArray(goals) && goals.length) updateData.profileCompleted = true;
    }
    if (isEmpath !== undefined) updateData.isEmpath = Boolean(isEmpath);
    if (gender && !['male', 'female', 'not_specified'].includes(gender)) return res.status(400).json({ error: 'Неизвестный пол' });
    if (gender) updateData.gender = gender as Gender;
    // Пол выбран самим человеком — больше не спрашиваем
    if (gender && genderConfirmed) updateData.genderConfirmed = true;
    if (['all', 'male', 'female'].includes(preferredGender)) updateData.preferredGender = preferredGender as PreferredGender;
    if (openToSerious !== undefined) updateData.openToSerious = Boolean(openToSerious);
    if (openToCasual !== undefined) updateData.openToCasual = Boolean(openToCasual);
    if (casualPace && (CASUAL_PACES as string[]).includes(casualPace)) updateData.casualPace = casualPace as CasualPace;
    if (photoOnly !== undefined) updateData.photoOnly = Boolean(photoOnly);
    if (preferredAgeRange && typeof preferredAgeRange === 'object') {
      const min = Math.floor(Number(preferredAgeRange.min));
      const max = Math.floor(Number(preferredAgeRange.max));
      if (min >= 18 && max <= 99 && min <= max) updateData.preferredAgeRange = { min, max };
    }
    if (isTourist !== undefined) updateData.isTourist = Boolean(isTourist);
    const cleanArea = cleanText(areaName, 60);
    if (cleanArea) {
      updateData.areaName = cleanArea;
      if (/турист|проездом/i.test(cleanArea)) {
        updateData.isTourist = true;
      }
    }
    if (isProfileActive !== undefined) updateData.isProfileActive = Boolean(isProfileActive);
    if (mapHidden !== undefined) {
      if (typeof mapHidden !== 'boolean') return res.status(400).json({ error: 'Проверь видимость на карте' });
      updateData.mapHidden = mapHidden;
    }
    // Новая команда вместо isProfileActive=true: старый сервер проигнорирует её и никого не раскроет.
    if (req.body.resumeOffMap === true) {
      updateData.isProfileActive = true;
      updateData.mapHidden = true;
    }
    if (isGuide !== undefined) updateData.isGuide = Boolean(isGuide);
    if (guideAbout !== undefined) updateData.guideAbout = String(guideAbout).slice(0, 140);

    let chosenCity =
      req.body?.cityId !== undefined || req.body?.cityName !== undefined
        ? resolveCitySelection({ cityId: req.body?.cityId, cityName: req.body?.cityName, cityCoords: req.body?.cityCoords })
        : null;
    if (!chosenCity && cleanArea && !isKnownArea(cleanArea)) {
      const byArea = resolveCitySelection({ cityName: cleanArea });
      if (byArea && byArea.cityId !== 'minsk') chosenCity = byArea;
    }
    if (chosenCity) {
      updateData.cityId = chosenCity.cityId;
      updateData.cityName = chosenCity.cityName;
      if (chosenCity.cityNameBe || !chosenCity.cityId.startsWith('geo:')) {
        updateData.cityNameBe = chosenCity.cityNameBe || null;
      } else {
        const sameCity = await User.exists({ telegramId: tgUser.id, cityId: chosenCity.cityId, cityName: chosenCity.cityName });
        if (!sameCity) updateData.cityNameBe = null;
      }
      updateData.cityCenter = chosenCity.cityCenter;
      if (chosenCity.cityId !== 'minsk' && (!cleanArea || cleanArea === 'Немига / Центр' || cleanArea === 'Минск')) {
        updateData.areaName = chosenCity.cityName;
      }
      invalidateCityCountsCache();
    }

    let latLng = cleanLatLng(coordinates);
    if (req.body?.frequentCityIds !== undefined) {
      const ids = cityIds(req.body.frequentCityIds, 5);
      if (!ids) return res.status(400).json({ error: 'Выбери до пяти городов из списка' });
      updateData.frequentCityIds = ids.filter(id => id !== chosenCity?.cityId);
    }

    // Если человек переключил город, а старые координаты остались в прежнем городе (> 40 км от нового центра) — переносим в выбранный город
    if (chosenCity) {
      const [cLng, cLat] = chosenCity.cityCenter;
      if (!latLng || calculateDistanceMeters(latLng[0], latLng[1], cLat, cLng) > 40_000) {
        latLng = [cLat, cLng];
      }
    }
    if (latLng) {
      const [lat, lng] = latLng;
      const prev = await User.findOne({ telegramId: tgUser.id }, { locationExact: 1, locationManual: 1, locationFuzzy: 1 }).lean();
      const old = prev?.locationExact?.coordinates;
      // Человек сам поставил метку и точка почти не изменилась (сохранил анкету) — метку не трогаем
      const keepManual = prev?.locationManual && old?.length === 2 && calculateDistanceMeters(lat, lng, old[1], old[0]) < 300;
      const oldFuzzy = prev?.locationFuzzy?.coordinates;
      // Та же точка — то же смещение, чтобы метка не прыгала при каждом сохранении анкеты
      const sameSpot = old?.length === 2 && calculateDistanceMeters(lat, lng, old[1], old[0]) < 50 && oldFuzzy?.length === 2;
      updateData.locationExact = { type: 'Point', coordinates: [lng, lat] };
      if (!keepManual && !sameSpot) {
        updateData.locationFuzzy = { type: 'Point', coordinates: obfuscateCoordinates(lng, lat) };
        updateData.locationManual = false;
      }
    }

    // Тексты анкеты: проверяем только изменившиеся, чтобы не писать модератору при каждом сохранении
    const textKeys = ['firstName', 'bio', 'customGoal', 'guideAbout', 'areaName'].filter((k) => typeof updateData[k] === 'string' && updateData[k]);
    const prevTexts: any = textKeys.length || updateData.questionnaire || updateData.frequentCityIds?.length ? await User.findOne({ telegramId: tgUser.id }, { ...Object.fromEntries(textKeys.map((k) => [k, 1])), questionnaire: 1, frequentCityIds: 1 }).lean() : null;
    const changedTexts = textKeys.filter((k) => prevTexts?.[k] !== updateData[k]).map((k) => updateData[k] as string);
    if (updateData.questionnaire) changedTexts.push(updateData.questionnaire.wantDetails || '', updateData.questionnaire.offerDetails || '');
    const stop = changedTexts.length ? checkStopWords(...changedTexts) : null;

    // Без upsert: запись появляется только после согласия с Соглашением (agree-rules)
    const updatedUser = await User.findOneAndUpdate({ telegramId: tgUser.id }, { $set: updateData }, { new: true });
    if (!updatedUser) return res.status(400).json({ error: 'Сначала прими правила на первом экране' });
    if (stop) {
      await reportStopWords(stop, 'profile', tgUser.id, changedTexts);
      if (stop.level === 'ban') return res.status(403).json({ error: BANNED_ERROR });
    }
    // Новое фото — сразу и в сходках, где человек организатор или участник
    if (updateData.avatarUrl) syncEventAvatars(tgUser.id, updateData.avatarUrl).catch((err) => console.warn('⚠️ Фото в сходках:', err?.message || err));

    // Completing registration does not require the user to reopen the app.
    await enrollPlusRehearsal(tgUser.id).catch(() => {});
    captureAnalytics(tgUser.id,'gulyai_profile_saved');
    if (updateData.frequentCityIds?.length && addedVisit(prevTexts?.frequentCityIds, updatedUser.frequentCityIds, updatedUser.cityId || 'minsk')) {
      captureAnalytics(tgUser.id, 'gulyai_frequent_cities_saved');
    }
    if (updateData.questionnaire && questionnaireCount(updateData.questionnaire)>0 && JSON.stringify(prevTexts?.questionnaire)!==JSON.stringify(updateData.questionnaire)) {
      const answered_count=questionnaireCount(updateData.questionnaire);
      captureAnalytics(tgUser.id,'gulyai_questionnaire_saved',{answered_count,completed:answered_count===8});
      if(answered_count===8 && questionnaireCount(prevTexts?.questionnaire)<8) captureAnalytics(tgUser.id,'gulyai_questionnaire_completed',{answered_count:8,completed:true});
    }
    const f = updatedUser?.locationFuzzy?.coordinates;
    const cityStatus = await cityStatusForUser(updatedUser);
    if (chosenCity) {
      maybeCelebrateCityIgnition(cityStatus, adminIds()).catch((err) => console.warn('⚠️ Поздравление города:', err?.message || err));
    }
    if (cityStatus.cityId !== 'minsk' && !cityStatus.ignited) {
      maybeGreetCityPioneer(updatedUser, cityStatus).catch((err) => console.warn('⚠️ Поздравление первопроходца:', err?.message || err));
    }
    res.json({
      success: true,
      user: updatedUser,
      shownCoordinates: f?.length === 2 ? [f[1], f[0]] : null,
      locationManual: Boolean(updatedUser?.locationManual),
      cityStatus
    });
  } catch (err: any) {
    console.warn('⚠️ Сохранение анкеты:', err?.message || err);
    res.status(500).json({ error: 'Ошибка сохранения профиля' });
  }
};

app.post('/api/users/profile', telegramAuthMiddleware as any, handleUpdateProfile);
app.put('/api/users/profile', telegramAuthMiddleware as any, handleUpdateProfile);

// ==========================================
// ДОНАТ ЗВЁЗДАМИ TELEGRAM
// ==========================================
const DONATE_AMOUNTS = [50, 100, 250, 500, 1000];

app.post('/api/donate/invoice', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const stars = Number(req.body.stars);
    if (!DONATE_AMOUNTS.includes(stars)) {
      return res.status(400).json({ error: 'Неизвестная сумма' });
    }
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) return res.status(500).json({ error: 'Бот не настроен' });

    // Ссылка на оплату звёздами (валюта XTR, платёжный провайдер не нужен)
    const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/createInvoiceLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Поддержать «ГУЛЯЙ!»',
        description: 'Спасибо, что помогаешь приложению жить и развиваться 💛',
        payload: `donate:${tgUser.id}:${stars}`,
        currency: 'XTR',
        prices: [{ label: 'Донат', amount: stars }]
      })
    });
    const data: any = await tgRes.json();
    if (!data.ok) return res.status(502).json({ error: data.description || 'Telegram не создал счёт' });

    res.json({ url: data.result });
  } catch (err: any) {
    res.status(500).json({ error: 'Ошибка создания доната' });
  }
});

// «⚡ Есть время»: hours = 1…6 включает статус, 0 — выключает
// «🫂 Хочется поныть» на несколько часов (0 — выключить). Видят только эмпаты
// Человек сам ставит свою метку на карте ({ coordinates: [lat, lng] }) или возвращает случайное смещение ({ reset: true })
app.post('/api/users/shown-location', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await User.findOne({ telegramId: req.telegramUser!.id });
    if (!user) return res.status(404).json({ error: 'Анкета не найдена' });
    if (req.body?.reset) {
      const base = realPoint(user);
      const [lng, lat] = base?.length === 2 ? base : [27.5615, 53.9045];
      user.locationFuzzy = { type: 'Point', coordinates: obfuscateCoordinates(lng, lat) };
      user.locationManual = false;
    } else {
      const [lat, lng] = (Array.isArray(req.body?.coordinates) ? req.body.coordinates : []).map(Number);
      if (!inBelarusBounds(lat, lng)) return res.status(400).json({ error: 'Поставь метку в пределах Беларуси' });
      user.locationFuzzy = { type: 'Point', coordinates: [Number(lng.toFixed(6)), Number(lat.toFixed(6))] };
      user.locationManual = true;
    }
    await user.save();
    const [lng, lat] = user.locationFuzzy.coordinates;
    res.json({ shownCoordinates: [lat, lng], locationManual: user.locationManual });
  } catch {
    res.status(500).json({ error: 'Не получилось сохранить метку' });
  }
});

app.post('/api/users/vent', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const hours = Math.min(Math.max(Number(req.body.hours) || 0, 0), 6);
    const ventUntil = hours > 0 ? new Date(Date.now() + hours * 60 * 60 * 1000) : null;
    await User.updateOne(
      { telegramId: tgUser.id },
      ventUntil ? { $set: { ventUntil, lastActiveAt: new Date() } } : { $unset: { ventUntil: 1 } }
    );
    res.json({ success: true, ventUntil });
  } catch (err) {
    res.status(500).json({ error: 'Не удалось изменить статус' });
  }
});

app.post('/api/users/live-status', telegramAuthMiddleware as any, rateLimit({
  name: 'статусы «Хочу / Могу»',
  windowMs: 60 * 1000,
  max: 6,
  skip: req => req.body?.hours === 0
}), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const telegramId = tgUser.id;
    const { want, offer, hours } = req.body || {};
    const alsoWantNow = req.body?.alsoWantNow !== false;
    const query = { telegramId, hasAgreedToRules: true, isBanned: { $ne: true } };
    if (hours === 0) {
      const prev = await User.findOne(query, { availableUntil: 1 }).lean();
      const hadAvailable = Boolean(prev?.availableUntil && new Date(prev.availableUntil).getTime() > Date.now());
      await User.updateOne(query, {
        $unset: { liveStatus: 1, liveStatusReview: 1, liveStatusSubmissionId: 1, availableUntil: 1 }
      });
      if (hadAvailable) captureAnalytics(telegramId, 'gulyai_want_now_disabled');
      return res.json({ liveStatus: null, availableUntil: null });
    }
    if (typeof want !== 'string' || typeof offer !== 'string' || !Number.isInteger(hours) || hours < 1 || hours > 48) {
      return res.status(400).json({ error: 'Выбери срок от 1 до 48 часов' });
    }
    const clean = (text: string) => text.trim().replace(/\s+/g, ' ');
    const cleanWant = clean(want);
    const cleanOffer = clean(offer);
    if ((!cleanWant && !cleanOffer) || cleanWant.length > 45 || cleanOffer.length > 45) {
      return res.status(400).json({ error: 'Добавь хотя бы одну короткую фразу, до 45 символов' });
    }
    const id = randomUUID();
    const started = await User.findOneAndUpdate(
      query,
      { $set: { liveStatusSubmissionId: id } },
      { projection: { availableUntil: 1 } }
    ).lean();
    if (!started) return res.status(403).json({ error: 'Сейчас нельзя опубликовать статус' });

    const reason = await liveStatusReviewReason(cleanWant, cleanOffer);
    const nowMs = Date.now();
    const liveStatus = { want: cleanWant, offer: cleanOffer, expiresAt: new Date(nowMs + hours * 60 * 60 * 1000) };
    const prevAvailMs = started.availableUntil ? new Date(started.availableUntil).getTime() : 0;
    const hadActiveAvail = prevAvailMs > nowMs;
    const nextAvailableUntil = !reason && alsoWantNow
      ? new Date(Math.max(prevAvailMs, nowMs + Math.min(hours, 24) * 60 * 60 * 1000))
      : hadActiveAvail
      ? new Date(prevAvailMs)
      : null;

    const saved = await User.updateOne(
      { ...query, liveStatusSubmissionId: id },
      reason
        ? { $set: { liveStatusReview: { ...liveStatus, id } }, $unset: { liveStatus: 1, liveStatusSubmissionId: 1 } }
        : {
            $set: {
              liveStatus,
              lastActiveAt: new Date(nowMs),
              ...( !reason && alsoWantNow && nextAvailableUntil ? { availableUntil: nextAvailableUntil } : {} )
            },
            $unset: { liveStatusReview: 1, liveStatusSubmissionId: 1 }
          }
    );
    if (!saved.matchedCount) {
      return res.status(409).json({ error: 'Статус уже изменился. Открой его заново' });
    }
    if (reason) {
      const sent = await notifyLiveStatusReview(
        { telegramId, firstName: tgUser.first_name, username: tgUser.username },
        { ...liveStatus, id },
        reason
      );
      if (!sent) {
        return res.status(503).json({ error: 'Статус скрыт. Пока не удалось отправить его на проверку. Попробуй ещё раз чуть позже' });
      }
      return res.status(202).json({ liveStatus: null, pendingReview: true });
    }
    if (alsoWantNow && !hadActiveAvail) {
      captureAnalytics(telegramId, 'gulyai_want_now_enabled');
    }
    res.json({ liveStatus, availableUntil: nextAvailableUntil });
  } catch {
    res.status(500).json({ error: 'Не удалось сохранить статус' });
  }
});

app.post('/api/users/available', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const rawHours = Number(req.body?.hours);
    const hours = Number.isFinite(rawHours) ? Math.min(Math.max(rawHours, 0), 24) : 0;
    const availableUntil = hours > 0
      ? new Date(Math.round((Date.now() + hours * 60 * 60 * 1000) / 60000) * 60000)
      : null;
    await User.updateOne(
      { telegramId: tgUser.id },
      availableUntil ? { $set: { availableUntil, lastActiveAt: new Date() } } : { $unset: { availableUntil: 1 } }
    );
    captureAnalytics(tgUser.id, availableUntil ? 'gulyai_want_now_enabled' : 'gulyai_want_now_disabled');
    res.json({ success: true, availableUntil });
  } catch (err) {
    res.status(500).json({ error: 'Не удалось изменить статус' });
  }
});

// ==========================================
// 3. БЛОКИРОВКА ПОЛЬЗОВАТЕЛЯ (ЧЕРНЫЙ СПИСОК)
// ==========================================
app.post('/api/users/block', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const blockedTelegramId = req.body.blockedTelegramId ?? req.body.targetTelegramId;

    if (!blockedTelegramId || !Number.isFinite(Number(blockedTelegramId))) {
      return res.status(400).json({ error: 'Не указан ID пользователя' });
    }

    await User.findOneAndUpdate(
      { telegramId: tgUser.id },
      { $addToSet: { blockedUsers: Number(blockedTelegramId) } }
    );

    res.json({ success: true, message: 'Пользователь заблокирован' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка блокировки' });
  }
});

// ==========================================
// 4. ПОЛЬЗОВАТЕЛИ РЯДОМ (ДЛЯ КАРТЫ И ЛЕНТЫ)
// ==========================================
// Кого показывать человеку на карте и в «Людях»: общий фильтр для списка и для счётчика
async function nearbyQuery(tgUser: { id: number }, currentUser: any, goal: any, peopleFeed = false) {
  const query: any = {
    isProfileActive: true,
    ...(!peopleFeed ? { mapHidden: { $ne: true } } : {}),
    'plusPreview.hidden': { $ne: true },
    hasAgreedToRules: true,
    age: { $gte: 18, $lte: 99, $mod: [1, 0] },
    profileCompleted: true, // пока человек не указал возраст и интересы, анкету не показываем
    telegramId: { $ne: tgUser.id }
  };

  // Скрытые навсегда и пропущенные свайпом (пока не прошёл срок)
  const skippedNow = (currentUser?.skipped || []).filter((s: any) => new Date(s.until).getTime() > Date.now()).map((s: any) => s.telegramId);
  const hiddenIds = [...(currentUser?.blockedUsers || []), ...skippedNow];
  if (hiddenIds.length > 0) {
    query.telegramId.$nin = hiddenIds;
  }

  // Исключаем тех, кто заблокировал меня, забаненных и скрытых после жалоб
  query.blockedUsers = { $ne: tgUser.id };
  query.isBanned = { $ne: true };
  query.hiddenByReports = { $ne: true };

  if (goal && goal !== 'all') {
    query.$or = [{ goal }, { goals: goal }];
  }

  // Уважаем предпочтения других: не показываем меня тем, кто не хочет встречаться с моим полом или возрастом
  query.$and = await discoveryPreferences(currentUser);
  // Не принял новую редакцию Соглашения за 2 недели — анкету не показываем
  Object.assign(query, legalVisibleQuery());

  return query;
}

/**
 * Фильтры «Людей» и карты — на сервере, до отбора лучших. Раньше приложение фильтровало уже присланные 300:
 * «50+» находил 4 человека из 50, «мужчины 26–35» — 49 из 482.
 * Параметры те же, что в шторке фильтров: gender, ages (через запятую), maxKm, who, available, recent, goesWith, myPrefs
 */
function peopleFilters(q: any, me: any, viewerId?: number): { and: any[]; maxKm: number } {
  const and = searchPreferenceRules(q, me);
  const str = (v: any) => (typeof v === 'string' ? v : '');
  if (q.who === 'locals') and.push({ isTourist: { $ne: true } });
  if (q.who === 'tourists') and.push({ isTourist: true });
  if (q.available === '1') and.push({ availableUntil: { $gt: new Date() } });
  if (q.liveStatus === '1') and.push({ 'liveStatus.expiresAt': { $gt: new Date() } });
  if (q.serious === '1' && me?.openToSerious) and.push({ openToSerious: true });
  if (q.recent === '1') and.push({ lastActiveAt: { $gte: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } });
  const goesWith = str(q.goesWith).split(',').filter((g) => (GOES_WITH as string[]).includes(g));
  if (goesWith.length) and.push({ goesWith: { $in: goesWith } });
  // Фильтр по Пластырю от Ани и его закладкам («Мой вайб», «Я без маски», «Ключ ко мне»)
  if (anyaPlasterOpenFor(viewerId ?? me?.telegramId)) {
    const plasterTabs = str(q.plasterTabs)
      .split(',')
      .filter((t) => ['vibe', 'unmasked', 'key'].includes(t));
    if (q.plaster === '1' || plasterTabs.length > 0) {
      and.push({
        'anyaPlaster.plasterPhrase': { $exists: true, $ne: '' },
        'anyaPlaster.hiddenByOwner': { $ne: true }
      });
      if (plasterTabs.includes('vibe')) {
        and.push({
          'anyaPlaster.vibe.visible': { $ne: false },
          $or: [
            { 'anyaPlaster.vibe.title': { $exists: true, $ne: '' } },
            { 'anyaPlaster.vibe.body': { $exists: true, $ne: '' } }
          ]
        });
      }
      if (plasterTabs.includes('unmasked')) {
        and.push({
          'anyaPlaster.unmasked.include': true,
          'anyaPlaster.unmasked.visible': { $ne: false },
          'anyaPlaster.unmasked.title': { $exists: true, $ne: '' }
        });
      }
      if (plasterTabs.includes('key')) {
        and.push({
          'anyaPlaster.key.visible': { $ne: false },
          $or: [
            { 'anyaPlaster.key.title': { $exists: true, $ne: '' } },
            { 'anyaPlaster.key.body': { $exists: true, $ne: '' } }
          ]
        });
      }
    }
  }
  const maxKm = [1, 3, 10].includes(Number(q.maxKm)) ? Number(q.maxKm) : 0;
  return { and, maxKm };
}

// Сколько анкет отдаём по умолчанию (для карты и старых клиентов); новая лента «Люди» просит пачками по limit=30
const PEOPLE_PAGE = 300;
const RAW_CANDIDATES_LIMIT = 3500;

// Лёгкие поля для гео-отбора и ранжирования (без длинных массивов фото, закладок пластыря и описаний гида):
// у активных пользователей сотни записей в skipped/blockedUsers, а тексты пластыря тяжёлые — не тянем их на все 3500 анкет
const RANK_USER_FIELDS = {
  mapHidden: 1,
  telegramId: 1, avatarUrl: 1, age: 1, gender: 1, goal: 1, goals: 1, goesWith: 1, isBuddy: 1, bio: 1,
  areaName: 1, cityId: 1, cityName: 1, cityCenter: 1, questionnaire: 1, availableUntil: 1, liveStatus: 1,
  lastActiveAt: 1, createdAt: 1, locationExact: 1, locationFuzzy: 1, locationManual: 1, openToSerious: 1
};

// Лёгкие поля присутствия и закладок Пластыря от Ани для ранжирования (без длинных текстов карточек и альтернативных фраз)
const PLASTER_RANK_FIELDS = {
  'anyaPlaster.plasterPhrase': 1,
  'anyaPlaster.hiddenByOwner': 1,
  'anyaPlaster.interviewCompletedAt': 1,
  'anyaPlaster.vibe.title': 1,
  'anyaPlaster.vibe.body': 1,
  'anyaPlaster.vibe.visible': 1,
  'anyaPlaster.unmasked.include': 1,
  'anyaPlaster.unmasked.title': 1,
  'anyaPlaster.unmasked.visible': 1,
  'anyaPlaster.key.title': 1,
  'anyaPlaster.key.body': 1,
  'anyaPlaster.key.visible': 1
};

// Полные поля карточки для ленты «Люди» — догружаются вторым коротким запросом ТОЛЬКО для тех 25–30 анкет, которые попали в срез
const DETAIL_USER_FIELDS = {
  mapHidden: 1,
  telegramId: 1, firstName: 1, username: 1, hasAgreedToRules: 1, photos: 1, photosHidden: 1,
  customGoal: 1, isEmpath: 1, isSupporter: 1, ventUntil: 1, isProfileActive: 1,
  isTourist: 1, isGuide: 1, guideAbout: 1
};

// Облегчённые поля для 300 кружков на «Карте» (без галереи доп. фото, текстов гида и тяжёлого пластыря — они подтягиваются по тапу)
const MAP_DETAIL_USER_FIELDS = {
  mapHidden: 1,
  telegramId: 1, firstName: 1, username: 1, hasAgreedToRules: 1, photosHidden: 1,
  customGoal: 1, isEmpath: 1, isSupporter: 1, ventUntil: 1, isProfileActive: 1,
  isTourist: 1, isGuide: 1
};

// Быстрый отбор живых точек для «Карты» в памяти (< 1 мс, без 5 тяжёлых запросов ленточного ранжирования к MongoDB)
function scoreMapCandidate(u: any, currentUser: any, myGoals: Set<string>, now: number, plasterVisible = true): number {
  let s = 0;
  if (u.liveStatus?.expiresAt && new Date(u.liveStatus.expiresAt).getTime() > now) s += 14;
  if (u.availableUntil && new Date(u.availableUntil).getTime() > now) s += 10;
  if (plasterVisible) s += assessPlaster(u.anyaPlaster).mapBonus;
  const goals: string[] = u.goals?.length ? u.goals : u.goal ? [u.goal] : [];
  const common = goals.filter((g) => g !== 'other' && myGoals.has(g)).length;
  s += Math.min(common, 4) * 2.5;
  const distM = metersBetween(currentUser, u);
  if (distM != null) s += 5 * Math.exp(-(distM / 1000) / 4);
  const seen = u.lastActiveAt ? now - new Date(u.lastActiveAt).getTime() : Infinity;
  s += seen < DAY ? 4 : seen < 3 * DAY ? 2.5 : seen < 7 * DAY ? 1 : 0;
  if (isOwnPhotoUrl(u.avatarUrl)) s += 2;
  if (u.isBuddy) s += 3;
  if (invitedCountOf(u.telegramId) >= 3) s += 2;
  return s;
}

// Сколько всего людей в приложении (прошли приветствие, не забанены). Считаем раз в 5 минут
let appUsersCache = { at: 0, n: 0 };
async function appUsersCount() {
  if (Date.now() - appUsersCache.at > 5 * 60 * 1000) appUsersCache = { at: Date.now(), n: await User.countDocuments({ hasAgreedToRules: true, isBanned: { $ne: true } }) };
  return appUsersCache.n;
}

// У скрытой метки проверяем только указанный город и частые поездки.
// Даже числом результатов не выдаём расстояние до человека.
function withinCity(u: any, cityId: string, anchor: [number, number], radius: number, people: boolean) {
  if (people && visitsCity(u, cityId)) return true;
  if (u.mapHidden) return people && (u.cityId || 'minsk') === cityId;
  return arePointsWithinMeters(anchor, userAnchorLngLat(u), radius);
}

// Сколько анкет видно человеку всего (на карту приходят только самые активные)
app.get('/api/users/nearby-count', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const peopleFeed = req.query.surface === 'people';
    const cities = peopleFeed && req.query.peopleCities !== undefined ? peopleCityFilter(req.query.peopleCities) : null;
    if (peopleFeed && req.query.peopleCities !== undefined && !cities) return res.status(400).json({ error: 'Проверь выбранные города' });
    const scopeAll = req.query.scope === 'all' || !!cities;
    const currentUser = await User.findOne(
      { telegramId: tgUser.id },
      { telegramId: 1, blockedUsers: 1, skipped: 1, gender: 1, age: 1, preferredGender: 1, preferredAgeRange: 1, photoOnly: 1, avatarUrl: 1, photosHidden: 1, locationExact: 1, areaName: 1, cityId: 1, cityName: 1, cityCenter: 1, hasAgreedToRules: 1, openToSerious: 1 }
    ).lean();
    const cityStatus = await cityStatusForUser(currentUser);
    const query = await nearbyQuery(tgUser, currentUser, typeof req.query.goal === 'string' ? req.query.goal : undefined, peopleFeed);
    if (req.query.surface === 'people') {
      const liked = await Reaction.find({ fromTelegramId: tgUser.id, type: 'like' }, { toTelegramId: 1 }).lean();
      if (liked.length) {
        const existingNin = Array.isArray(query.telegramId?.$nin) ? query.telegramId.$nin : [];
        query.telegramId = { ...query.telegramId, $nin: [...existingNin, ...liked.map((r) => r.toTelegramId)] };
      }
    }
    const { and, maxKm } = peopleFilters(req.query, currentUser, tgUser.id);
    if (cities) and.push(cities);
    if (and.length) query.$and = [...(query.$and || []), ...and];
    const myAnchor = userAnchorLngLat(currentUser);
    const cityMaxM = cityStatus.radiusKm * 1000;
    const total = scopeAll && !maxKm
      ? await User.countDocuments(query)
      : (
          await User.find(query, { telegramId: 1, mapHidden: 1, frequentCityIds: 1, locationExact: 1, locationFuzzy: 1, areaName: 1, cityId: 1, cityName: 1, cityCenter: 1 }).lean()
        ).filter((u) => {
          if (!scopeAll && !withinCity(u, cityStatus.cityId, myAnchor, cityMaxM, peopleFeed)) return false;
          if (maxKm && (metersBetween(currentUser, u) ?? Infinity) > maxKm * 1000) return false;
          return true;
        }).length;
    res.json({ total, all: await appUsersCount(), cityStatus });
  } catch (err: any) {
    console.warn('⚠️ /api/users/nearby-count:', err?.message || err);
    res.status(500).json({ error: 'Ошибка подсчёта' });
  }
});

const peopleReadLimit = rateLimit({ name: 'анкеты людей', windowMs: 60 * 1000, max: 45 });

import { plusSearchInput, searchConditions, searchFields, selectIntroductions } from './plusSearch';

app.post('/api/plus/search', telegramAuthMiddleware as any, peopleReadLimit, async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const tgUser = req.telegramUser!;
    if (!(await hasPlusAccess(tgUser.id))) return res.sendStatus(403);
    const parsed = plusSearchInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Проверь условия поиска' });
    const me = await User.findOne({
      telegramId: tgUser.id, hasAgreedToRules: true, profileCompleted: true,
      isBanned: { $ne: true }, hiddenByReports: { $ne: true }, ...legalVisibleQuery()
    });
    if (!me || !validProfileAge(me.age)) return res.sendStatus(403);
    const now = Date.now();
    const [query, reactions, wishes, seen] = await Promise.all([
      nearbyQuery(tgUser, me, undefined, true),
      Reaction.find({ $or: [{ fromTelegramId: tgUser.id }, { toTelegramId: tgUser.id }] }, { fromTelegramId: 1, toTelegramId: 1 }).lean(),
      Wish.find({ telegramId: tgUser.id, status: { $in: ['active', 'matched'] }, windowEnd: { $gt: new Date(now) } }, { kind: 1, sport: 1 }).lean(),
      PeopleSeen.distinct('userId', { viewerId: tgUser.id, lastSeenAt: { $gte: new Date(now - 30 * DAY) } })
    ]);
    const reacted = reactions.map(r => r.fromTelegramId === tgUser.id ? r.toTelegramId : r.fromTelegramId);
    // Добавляем условия, не затирая исключения и ограничения обычной ленты.
    query.$and.push(...searchConditions(me, now), { telegramId: { $nin: reacted } });
    const fields = me.openToSerious ? { ...searchFields, openToSerious: 1 } : searchFields;
    const pool = await User.find(query, fields).sort({ lastActiveAt: -1 }).limit(RAW_CANDIDATES_LIMIT + 1).lean();
    const limited = pool.length > RAW_CANDIDATES_LIMIT;
    if (limited) pool.pop();
    const result = selectIntroductions(me, pool, wishes, new Set(seen), parsed.data, now, isQuiet);
    const cards = result.cards.map(({ telegramId, ...card }) => {
      const p = pool.find(u => u.telegramId === telegramId)!;
      return { ...card, user: { telegramId, firstName: p.firstName, age: p.age, avatarUrl: publicAvatar(p, Boolean(me.photoOnly)) } };
    });
    res.json({ ...result, cards, limited });
  } catch {
    res.status(500).json({ error: 'Не получилось собрать подборку' });
  }
});

app.get('/api/users/nearby', telegramAuthMiddleware as any, peopleReadLimit, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await Promise.all([ensureHostStats(), ensureInvitedCounts()]);
    const tgUser = req.telegramUser!;
    const peopleFeed = req.query.surface === 'people';
    const cities = peopleFeed && req.query.peopleCities !== undefined ? peopleCityFilter(req.query.peopleCities) : null;
    if (peopleFeed && req.query.peopleCities !== undefined && !cities) return res.status(400).json({ error: 'Проверь выбранные города' });
    const scopeAll = req.query.scope === 'all' || !!cities;
    const currentUser = await User.findOne({ telegramId: tgUser.id });
    const cityStatus = await cityStatusForUser(currentUser);
    const query = await nearbyQuery(tgUser, currentUser, typeof req.query.goal === 'string' ? req.query.goal : undefined, peopleFeed);
    const { and, maxKm } = peopleFilters(req.query, currentUser, tgUser.id);
    if (cities) and.push(cities);
    if (and.length) query.$and = [...(query.$and || []), ...and];
    const offset = Math.max(0, Math.min(peopleFeed && scopeAll ? 100000 : 3000, Math.floor(Number(req.query.offset)) || 0));
    const requestedLimit = Math.floor(Number(req.query.limit));
    const pageLimit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.max(1, Math.min(PEOPLE_PAGE, requestedLimit))
      : PEOPLE_PAGE;
    const withMeta = req.query.withMeta === '1';

    // В ленте «Люди» не показываем повторно тех, кому человек уже отправил «привет» (ждут ответа или уже «На связи»)
    if (peopleFeed) {
      const liked = await Reaction.find({ fromTelegramId: tgUser.id, type: 'like' }, { toTelegramId: 1 }).lean();
      if (liked.length) {
        const existingNin = Array.isArray(query.telegramId?.$nin) ? query.telegramId.$nin : [];
        query.telegramId = { ...query.telegramId, $nin: [...existingNin, ...liked.map((r) => r.toTelegramId)] };
      }
    }

    const plasterVisible = anyaPlasterOpenFor(tgUser.id);
    const rankFields = {
      ...RANK_USER_FIELDS,
      ...(plasterVisible ? PLASTER_RANK_FIELDS : {}),
      ...(peopleFeed ? { openToCasual: 1, frequentCityIds: 1 } : {})
    };
    const myAnchor = userAnchorLngLat(currentUser);
    const cityMaxM = cityStatus.radiusKm * 1000;
    let candidates: any[];
    let rawHitLimit = false;
    // Для широкой ленты ранжируем стабильными блоками, не обрезая страну до обзора карты.
    const blockSize = Math.ceil(600 / pageLimit) * pageLimit;
    const blockStart = peopleFeed && scopeAll && !maxKm ? Math.floor(offset / blockSize) * blockSize : 0;
    if (peopleFeed && scopeAll) {
      const cursor = User.find(query, rankFields).sort({ lastActiveAt: -1, _id: 1 });
      candidates = await cursor.skip(blockStart).limit(maxKm ? RAW_CANDIDATES_LIMIT : blockSize).lean();
    } else if (scopeAll) {
      // Для карты «🇧🇾 Вся Беларусь» обязательно берём жителей всех регионов + активных минчан, чтобы ни одно село не потерялось
      const [regions, capital] = await Promise.all([
        User.find({ ...query, cityId: { $exists: true, $nin: ['', 'minsk'] } }, rankFields).sort({ lastActiveAt: -1 }).limit(250).lean(),
        User.find(query, rankFields).sort({ lastActiveAt: -1 }).limit(200).lean()
      ]);
      const seenIds = new Set<number>();
      candidates = [...regions, ...capital].filter((u) => !seenIds.has(u.telegramId) && (seenIds.add(u.telegramId), true));
    } else {
      const raw = await User.find(query, rankFields).sort({ lastActiveAt: -1 }).limit(RAW_CANDIDATES_LIMIT).lean();
      rawHitLimit = raw.length >= RAW_CANDIDATES_LIMIT;
      candidates = raw.filter(u => withinCity(u, cityStatus.cityId, myAnchor, cityMaxM, peopleFeed));
      // Свежие анкеты столицы не должны вытеснять местных и тех, кто бывает в городе.
      if (peopleFeed && rawHitLimit) {
        const local = await User.find({
          ...query,
          $and: [...(query.$and || []), cityStatus.cityId === 'minsk'
            ? { frequentCityIds: cityStatus.cityId }
            : { $or: [{ cityId: cityStatus.cityId }, { frequentCityIds: cityStatus.cityId }] }]
        }, rankFields).sort({ lastActiveAt: -1 }).limit(RAW_CANDIDATES_LIMIT).lean();
        const seen = new Set(candidates.map(u => u.telegramId));
        for (const u of local) {
          if (!seen.has(u.telegramId) && withinCity(u, cityStatus.cityId, myAnchor, cityMaxM, true)) candidates.push(u);
        }
      }
    }
    if (maxKm) candidates = candidates.filter((u) => (metersBetween(currentUser, u) ?? Infinity) <= maxKm * 1000);
    // Тихая сортировка: кто жмёт 👋 всем подряд без ответа — после всех остальных (quietSort.ts)
    const quietFlag = (u: any) => Number(isQuiet(u.telegramId));

    let formatted: any[];
    if (!peopleFeed) {
      // Быстрый путь для первого экрана («Карты»): без buildRankContext (экономим 5 запросов к БД и агрегацию лайков по 3500 анкетам)
      const now = Date.now();
      const myGoals = new Set<string>(
        ((currentUser?.goals?.length ? currentUser.goals : currentUser?.goal ? [currentUser.goal] : []) as string[]).filter((g) => g !== 'other')
      );
      const orderedMap = candidates
        .map((u) => ({ u, s: scoreMapCandidate(u, currentUser, myGoals, now, plasterVisible) }))
        .sort((a, b) => quietFlag(a.u) - quietFlag(b.u) || b.s - a.s)
        .map((x) => x.u);
      const selected = orderedMap.slice(offset, offset + pageLimit);
      const selectedIds = selected.map((u) => u.telegramId);
      const mapDetailFields = {
        ...MAP_DETAIL_USER_FIELDS,
        ...(plasterVisible ? { anyaPlaster: 1 } : {})
      };
      const [detailDocs, flags] = await Promise.all([
        selectedIds.length ? User.find({ $and: [query, { telegramId: { $in: selectedIds } }] }, mapDetailFields).lean() : Promise.resolve([]),
        getReactionFlags(tgUser.id, selectedIds)
      ]);
      const detailById = new Map((detailDocs as any[]).map((d: any) => [d.telegramId, d]));
      const users = selected.filter(u => detailById.has(u.telegramId)).map(u => ({ ...u, ...detailById.get(u.telegramId) }));
      formatted = users.map((u) => ({
        ...formatPublicUser(u, currentUser, flags.get(u.telegramId), Boolean(currentUser?.photoOnly)),
        _mapNoGallery: true
      }));
    } else {
      const ids = candidates.map((u) => u.telegramId);
      const [flags, ctx] = await Promise.all([getReactionFlags(tgUser.id, ids), currentUser ? buildRankContext(currentUser, ids, true) : null]);
      const orderedCandidates = ctx
        ? quietLast(
            orderForFeed(
              candidates.map((u) => ({
                u,
                score: scoreUser(u, ctx, flags.get(u.telegramId)),
                quiet: Boolean(quietFlag(u))
              })),
              ctx
            ).map((x) => x.u),
            (u) => u.telegramId
          )
        : quietLast(candidates, (u) => u.telegramId);

      await placeBoosts(tgUser.id, orderedCandidates, u => Boolean(quietFlag(u)), offset - blockStart, pageLimit);
      const selected = orderedCandidates.slice(offset - blockStart, offset - blockStart + pageLimit);
      // Догружаем фото, описания и Пластырь от Ани только для тех анкет, что реально попали в текущую порцию
      const detailFields = {
        ...DETAIL_USER_FIELDS,
        ...(plasterVisible ? { anyaPlaster: 1 } : {})
      };
      const selectedIds = selected.map((u) => u.telegramId);
      const detailDocs = selectedIds.length
        ? await User.find({ $and: [query, { telegramId: { $in: selectedIds } }] }, detailFields).lean()
        : [];
      const detailById = new Map(detailDocs.map((d: any) => [d.telegramId, d]));
      const users = selected.filter(u => detailById.has(u.telegramId)).map(u => ({ ...u, ...detailById.get(u.telegramId) }));

      formatted = users.map((u) => ({
        ...formatPublicUser(u, currentUser, flags.get(u.telegramId), Boolean(currentUser?.photoOnly)),
        ...(ctx ? { why: whyShown(u.telegramId, ctx), wishKinds: sharedKinds(u.telegramId, ctx) } : {}),
        sharedAnswers: sharedPeopleAnswers(currentUser?.questionnaire, u.questionnaire)
      }));
    }

    if (peopleFeed) await addPlusLooks(tgUser.id, formatted);
    if (withMeta) {
      let total: number;
      if (scopeAll && !maxKm) {
        total = await User.countDocuments(query);
      } else if (!scopeAll && !rawHitLimit) {
        total = candidates.length;
      } else {
        total = (
          await User.find(query, { telegramId: 1, mapHidden: 1, frequentCityIds: 1, locationExact: 1, locationFuzzy: 1, areaName: 1, cityId: 1, cityName: 1, cityCenter: 1 }).lean()
        ).filter((u) => {
          if (!scopeAll && !withinCity(u, cityStatus.cityId, myAnchor, cityMaxM, peopleFeed)) return false;
          if (maxKm && (metersBetween(currentUser, u) ?? Infinity) > maxKm * 1000) return false;
          return true;
        }).length;
      }
      const nowMs = Date.now();
      const availableCount = peopleFeed && scopeAll && !maxKm
        ? await User.countDocuments({ ...query, $and: [...(query.$and || []), { availableUntil: { $gt: new Date(nowMs) } }] })
        : candidates.filter((u) => u.availableUntil && new Date(u.availableUntil).getTime() > nowMs).length;
      const all = await appUsersCount();
      const search_scope = citySearchScope(req.query, cityStatus.cityId);
      if (search_scope) captureAnalytics(tgUser.id, 'gulyai_city_search_used', { search_scope });
      return res.json({ users: formatted, total, availableCount, all, cityStatus });
    }

    res.json(formatted);
  } catch (err: any) {
    console.warn('⚠️ /api/users/nearby:', err?.message || err);
    res.status(500).json({ error: 'Ошибка загрузки пользователей' });
  }
});

// Карточки, которые человек уже посмотрел в «Людях» (больше секунды на экране): при следующей загрузке они ниже
app.post('/api/users/seen', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const viewerId = req.telegramUser!.id;
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isSafeInteger(n) && n !== viewerId))].slice(0, 50) as number[];
    if (ids.length) {
      const now = new Date();
      await recordBoostViews(viewerId, ids).catch(() => undefined);
      await PeopleSeen.bulkWrite(ids.map((userId) => ({ updateOne: { filter: { viewerId, userId }, update: { $inc: { count: 1 }, $set: { lastSeenAt: now } }, upsert: true } })), { ordered: false });
    }
    res.sendStatus(204);
  } catch {
    res.sendStatus(500);
  }
});

// Можно ли мне видеть эту анкету: не забанен, не скрыт после жалоб, никто никого не заблокировал
const visibleUserQuery = (me: any, targetId: number, revealed = false) => ({
  ...(!revealed ? { 'plusPreview.hidden': { $ne: true } } : {}),
  telegramId: targetId,
  hasAgreedToRules: true,
  profileCompleted: true,
  isBanned: { $ne: true },
  hiddenByReports: { $ne: true },
  blockedUsers: { $ne: me?.telegramId },
  ...legalVisibleQuery(),
  ...(me?.blockedUsers?.includes(targetId) ? { _id: null } : {})
});

// Одна анкета — для ссылки «Посмотреть анкету» из сообщения бота
app.get('/api/users/:telegramId/public', telegramAuthMiddleware as any, peopleReadLimit, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await ensureHostStats();
    const targetId = Number(req.params.telegramId);
    if (!Number.isFinite(targetId)) return res.sendStatus(404);
    const me = await User.findOne({ telegramId: req.telegramUser!.id });
    const viewer = req.telegramUser!.id;
    const fromPlus = req.query.from === 'plus';
    res.set('Cache-Control', 'private, no-store');
    if (fromPlus && (!me || !(await hasPlusAccess(viewer)))) return res.sendStatus(403);
    const target = await User.findOne(fromPlus
      ? { $and: [await nearbyQuery(req.telegramUser!, me, undefined, true), ...searchConditions(me!, Date.now()), { telegramId: targetId }] }
      : visibleUserQuery(me, targetId, await canSeeHidden(viewer, targetId))).select('+plusPreview');
    if (!target || !(await photoAccessAllowed(me, target))) {
      return res.status(404).json({ error: 'Анкета скрыта или удалена' });
    }
    const flags = await getReactionFlags(req.telegramUser!.id, [targetId]);
    const card = {
      ...formatPublicUser(target, me, flags.get(targetId)),
      sharedAnswers: sharedPeopleAnswers(me?.questionnaire, target.questionnaire)
    };
    await addPlusLooks(req.telegramUser!.id, [card]);
    res.json(card);
  } catch {
    res.status(500).json({ error: 'Не удалось загрузить анкету' });
  }
});

// «Тоже хочет»: все, у кого сейчас такое же желание, и моя группа совпадения (если есть) — чтобы собрать сходку
app.get('/api/wishes/kind/:kind/people', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const kind = getParamId(req.params.kind).slice(0, 40);
    const myId = req.telegramUser!.id;
    const me = await User.findOne({ telegramId: myId });
    // «Своё» желание — шаблона в базе нет, совпадает только тот же текст
    const tpl = kind === CUSTOM_WISH ? null : await EventTemplate.findOne({ key: kind }, { name: 1, emoji: 1 }).lean();
    if (!tpl && kind !== CUSTOM_WISH) return res.sendStatus(404);
    const sport = String(req.query.sport || '').slice(0, kind === CUSTOM_WISH ? 40 : 100);
    if (kind === CUSTOM_WISH && !sport) return res.sendStatus(404);
    const sameWish = { kind, ...(sport ? { sport } : {}), status: { $in: ['active', 'matched'] }, windowEnd: { $gt: new Date() } };
    // Из счётчика «76 человек хотят на кофе на неделе» — только это окно (и место, если оно у желания есть)
    const win = String(req.query.window || '');
    const placeId = String(req.query.placeId || '').slice(0, 60);
    const exact = { ...(WISH_WINDOWS.includes(win as WishWindow) ? { timeWindow: win } : {}), ...(placeId ? { placeId } : {}) };
    const wishes = await Wish.find({ ...sameWish, ...exact, telegramId: { $ne: myId } }, { telegramId: 1 }).lean();
    const ids = [...new Set(wishes.map((w) => w.telegramId))];
    // Только те, чьи настройки «с кем хочу общаться» (пол, возраст) допускают меня
    const rawPeople = await User.find({ ...visibleUserQuery(me, 0), telegramId: { $in: ids, $nin: me?.blockedUsers || [] }, $and: await discoveryPreferences(me) })
      .sort({ lastActiveAt: -1 })
      .limit(150);
    const myAnchor = userAnchorLngLat(me);
    const radius = (await cityStatusForUser(me)).radiusKm * 1000;
    const people = rawPeople.filter(u => withinCity(u, me?.cityId || 'minsk', myAnchor, radius, true)).slice(0, 100);
    const mine = await Wish.findOne({ ...sameWish, ...exact, telegramId: myId }).lean();
    const group = mine?.groupId ? await WishGroup.findById(mine.groupId, { status: 1, meetupId: 1 }).lean() : null;
    const flags = await getReactionFlags(myId, people.map((u) => u.telegramId));
    res.json({
      kind,
      name: kind === CUSTOM_WISH ? sport.replace(/^./, (c) => c.toUpperCase()) : tpl!.name,
      emoji: tpl?.emoji || '✍️',
      people: people.map((u) => formatPublicUser(u, me, flags.get(u.telegramId))),
      wishGroupId: group?.status === 'open' ? String(group._id) : null,
      eventId: group?.meetupId || null
    });
  } catch {
    res.status(500).json({ error: 'Не удалось загрузить' });
  }
});

// «Хочу сходить»: кто ещё в группе совпадения (видят только участники группы)
app.get('/api/wishes/groups/:id/members', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = getParamId(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) return res.sendStatus(404);
    const myId = req.telegramUser!.id;
    const group = await WishGroup.findById(id);
    if (!group || !(await Wish.exists({ groupId: group._id, telegramId: myId }))) return res.sendStatus(404);
    const ids = (await Wish.find({ groupId: group._id, status: { $in: ['matched', 'fulfilled'] }, telegramId: { $ne: myId } }).lean()).map((w) => w.telegramId);
    const me = await User.findOne({ telegramId: myId });
    const others = await User.find({ ...visibleUserQuery(me, 0), telegramId: { $in: ids, $nin: me?.blockedUsers || [] }, $and: await discoveryPreferences(me) });
    const flags = await getReactionFlags(myId, others.map((u) => u.telegramId));
    res.json({
      kind: group.kind,
      sport: group.sport || null,
      eventId: group.meetupId || null,
      // Бот спросил место или пока стоит «в центре (место выберем вместе)» — в приложении покажем поле «Предложить место»
      askingPlace: Boolean(group.status === 'open' && ((group.askPlaceAt && !group.proposal) || group.proposal?.canSuggestPlace)),
      placeName: group.proposal?.placeName || null,
      members: others.map((u) => formatPublicUser(u, me, flags.get(u.telegramId)))
    });
  } catch {
    res.status(500).json({ error: 'Не удалось загрузить' });
  }
});

// ==========================================
// ОБЩИЕ ХЕЛПЕРЫ ДЛЯ АНКЕТ И РЕАКЦИЙ
// ==========================================
interface ReactionFlags {
  iLiked: boolean;
  likedMe: boolean;
  isMatch: boolean;
}

// Для списка людей: кого я лайкнул, кто лайкнул меня, с кем мэтч
async function getReactionFlags(myId: number, otherIds: number[]): Promise<Map<number, ReactionFlags>> {
  const map = new Map<number, ReactionFlags>();
  if (otherIds.length === 0) return map;

  const reactions = await Reaction.find({
    $or: [
      { fromTelegramId: myId, toTelegramId: { $in: otherIds }, type: { $in: ['like', 'decline'] } },
      { toTelegramId: myId, fromTelegramId: { $in: otherIds }, type: 'like' }
    ]
  }).lean();

  for (const id of otherIds) map.set(id, { iLiked: false, likedMe: false, isMatch: false });
  const declined = new Set(reactions.filter((r) => r.type === 'decline').map((r) => r.toTelegramId));
  for (const r of reactions) {
    if (r.type === 'decline') continue;
    if (r.fromTelegramId === myId) map.get(r.toTelegramId)!.iLiked = true;
    else if (!declined.has(r.fromTelegramId)) map.get(r.fromTelegramId)!.likedMe = true;
  }
  map.forEach((f) => (f.isMatch = f.iLiked && f.likedMe));
  return map;
}

// Публичная анкета. @username отдаём только при взаимной симпатии (мэтче)
function activeLiveStatus(user: Pick<IUser, 'liveStatus'>) {
  const status = user.liveStatus;
  if (!status || !status.expiresAt || status.expiresAt.getTime() <= Date.now()) return undefined;
  return { want: status.want, offer: status.offer, expiresAt: status.expiresAt };
}

function formatPublicUser(u: any, currentUser: any, flags?: ReactionFlags, checkTelegramPhoto = false) {
  // Не ставил точку сам — метка в его районе из анкеты, а не в центре Минска по умолчанию

  const isMatch = Boolean(flags?.isMatch);

  return {
    id: u.telegramId,
    telegramId: u.telegramId,
    firstName: u.firstName,
    username: matchedUsername(currentUser, u, isMatch),
    // Жалоба «неприличное фото» — фото не показываем до решения модератора
    avatarUrl: publicAvatar(u, checkTelegramPhoto),
    age: u.age,
    gender: u.gender,
    goal: u.goal,
    goals: u.goals?.length ? u.goals : [u.goal],
    customGoal: u.goals?.includes('other') ? u.customGoal || '' : '',
    goesWith: u.goesWith,
    isEmpath: Boolean(u.isEmpath),
    isSupporter: Boolean(u.isSupporter) || undefined,
    isBuddy: Boolean(u.isBuddy) || undefined,
    // «Свои видят своих»: пометка «Серьёзные отношения» видна СТРОГО когда отмечено у обоих
    mutualSerious: Boolean(currentUser?.openToSerious && u.openToSerious) || undefined,
    // Сколько сходок провёл и «🔥 Активный организатор» (hostStats.ts)
    hostedCount: hostInfo(u.telegramId)?.held || undefined,
    hostActive: hostInfo(u.telegramId)?.active || undefined,
    invitedCount: invitedCountOf(u.telegramId) || undefined,
    attendedCount: attendedCount(u.telegramId),
    // «Хочется поныть» — только для эмпатов (и не прошедший)
    ventUntil: currentUser?.isEmpath && u.ventUntil && new Date(u.ventUntil).getTime() > Date.now() ? u.ventUntil : undefined,
    bio: u.bio,
    questionnaire: publicQuestionnaire(u.questionnaire),
    areaName: u.areaName,
    cityId: u.cityId || 'minsk',
    cityName: u.cityName || 'Минск',
    frequentCityIds: u.frequentCityIds?.filter((id: string) => id !== (u.cityId || 'minsk')),
    isTourist: u.isTourist,
    ...publicMarkerFields(currentUser, u),
    iLiked: Boolean(flags?.iLiked),
    likedMe: Boolean(flags?.likedMe),
    isMatch,
    liveStatus: u.isProfileActive !== false ? activeLiveStatus(u) : undefined,
    availableUntil: isAvailableNow(u) ? u.availableUntil : undefined,
    isGuide: Boolean(u.isGuide) && !u.isTourist,
    // Для фильтра «Были недавно» — без точного времени, только «заходил за последние 3 дня»
    activeRecently: Boolean(u.lastActiveAt && Date.now() - new Date(u.lastActiveAt).getTime() < 3 * DAY),
    guideAbout: u.isGuide && !u.isTourist ? u.guideAbout || '' : undefined,
    photos: u.photosHidden ? [] : (u.photos || []).map(photoUrl),
    anyaPlaster: anyaPlasterOpenFor(currentUser?.telegramId)
      ? formatPublicAnyaPlaster(u.anyaPlaster, Boolean(currentUser?.openToSerious && u.openToSerious))
      : undefined
  };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const isAvailableNow = (u: any) => Boolean(u?.availableUntil && new Date(u.availableUntil).getTime() > Date.now());

// ==========================================
// 4.1 👋 ПООБЩАТЬСЯ / 🙈 СКРЫТЬ И «НА СВЯЗИ»
// ==========================================
app.post('/api/reactions', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const targetId = Number(req.body.targetTelegramId);
    const type = req.body.type as ReactionType;

    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === tgUser.id) {
      return res.status(400).json({ error: 'Не указан пользователь' });
    }
    if (type !== 'like' && type !== 'dislike') {
      return res.status(400).json({ error: 'Неизвестный тип реакции' });
    }

    const [me, target] = await Promise.all([
      User.findOne({ telegramId: tgUser.id }),
      User.findOne({ telegramId: targetId }).select('+plusPreview')
    ]);
    if (!me || !target || (type === 'like' && target.plusPreview?.hidden && !(await canSeeHidden(tgUser.id, targetId)))) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    // 🙈 Скрыть = больше не видим друг друга
    if (type === 'dislike') {
      await Reaction.findOneAndUpdate({ fromTelegramId: tgUser.id, toTelegramId: targetId }, { $set: { type } }, { upsert: true });
      await User.updateOne({ telegramId: tgUser.id }, { $addToSet: { blockedUsers: targetId } });
      return res.json({ success: true, isMatch: false });
    }

    // Перед первым 👋: пол (можно «не указывать»). @username больше не обязателен: общение идёт внутри чата ГУЛЯЙ!
    if (!me.genderConfirmed) return res.status(409).json({ error: WAVE_GATE_TEXTS.needGender, code: 'NEED_GENDER' });

    const liked = await sendLike(me, target);
    if (!liked) return res.status(403).json({ error: 'Этому человеку нельзя передать привет' });
    const { isMatch } = liked;

    res.json({
      success: true,
      isMatch,
      // Жребий «кто пишет первым» — приложение покажет, как падает монетка
      firstMove: liked.firstMove == null ? null : liked.firstMove === me.telegramId ? 'me' : 'them',
      user: formatPublicUser(target, me, { iLiked: true, likedMe: isMatch, isMatch }),
      waves: await waveQuota(me) // сколько 👋 осталось на сегодня
    });
  } catch (err: any) {
    // Дневной лимит 👋 исчерпан: 👋 не создаём, приложение покажет карточку про сходки
    if (err instanceof WaveReportPauseError) return res.status(403).json({ error: err.message, code: 'WAVE_REPORT_PAUSED' });
    if (err instanceof WaveBurstError) return res.status(429).json({ error: err.message });
    if (err instanceof WaveLimitError) {
      return res.status(429).json({ error: 'На сегодня «👋» закончились', code: 'DAILY_WAVE_LIMIT', limit: err.quota.limit, waves: err.quota });
    }
    res.status(500).json({ error: 'Ошибка сохранения реакции' });
  }
});

// «Готово, проверь» в шторке «Без @username тебе не смогут ответить»: initData в открытом приложении старый,
// поэтому спрашиваем username у Bot API (getChat) и сохраняем
app.post('/api/users/me/username-check', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const myId = req.telegramUser!.id;
    let username = req.telegramUser!.username || '';
    if (!username && process.env.TELEGRAM_BOT_TOKEN) {
      const r: any = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getChat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: myId })
      })
        .then((x) => x.json())
        .catch(() => null);
      if (r?.ok) username = r.result?.username || '';
    }
    const set: Record<string, any> = { usernameCheckedAt: new Date() };
    if (username) {
      set.username = username;
      set['waveGate.usernameDoneAt'] = new Date();
    }
    await User.updateOne({ telegramId: myId }, { $set: set });
    res.json({ username: username || null });
  } catch (err: any) {
    console.warn('⚠️ /api/users/me/username-check:', err?.message || err);
    res.status(500).json({ error: 'Не получилось проверить' });
  }
});

// Шторки перед первым 👋: показали / ответили / «Потом» — для /stats (первый раз каждого события)
const WAVE_GATE_EVENTS: Record<string, string> = {
  gender_shown: 'genderShownAt',
  gender_done: 'genderDoneAt',
  username_shown: 'usernameShownAt',
  username_done: 'usernameDoneAt',
  left: 'leftAt'
};
app.post('/api/users/me/wave-gate', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  const field = WAVE_GATE_EVENTS[String(req.body?.event || '')];
  if (!field) return res.sendStatus(400);
  try {
    await User.updateOne({ telegramId: req.telegramUser!.id, [`waveGate.${field}`]: { $exists: false } }, { $set: { [`waveGate.${field}`]: new Date() } });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Не получилось' });
  }
});

// «Отменить» в «На связи»: снимаю свой 👋. Человек пропадает из «На связи» у обоих, @username больше не видно.
// Ему ничего не пишем. Если снова нажать 👋 — снова «На связи»
app.post('/api/reactions/unmatch', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const myId = req.telegramUser!.id;
    const targetId = Number(req.body?.targetTelegramId);
    if (!Number.isSafeInteger(targetId) || targetId === myId) return res.status(400).json({ error: 'Не указан пользователь' });
    await Reaction.updateOne({ fromTelegramId: myId, toTelegramId: targetId, type: 'like' }, { $set: { type: 'unmatch' } });
    res.json({ success: true });
  } catch (err: any) {
    console.warn('⚠️ /api/reactions/unmatch:', err?.message || err);
    res.status(500).json({ error: 'Не получилось отменить' });
  }
});

// Отказ от входящего 👋. Уже отправленный ответ или скрытие не перезаписываем.
app.post('/api/reactions/decline', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const myId = req.telegramUser!.id;
    const targetId = Number(req.body?.targetTelegramId);
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === myId) return res.sendStatus(400);
    if (await Reaction.exists({ fromTelegramId: targetId, toTelegramId: myId, type: 'like' })) {
      const now = new Date();
      await Reaction.updateOne(
        { fromTelegramId: myId, toTelegramId: targetId },
        { $setOnInsert: { type: 'decline', createdAt: now, updatedAt: now } },
        { upsert: true, timestamps: false }
      );
    }
    res.sendStatus(204);
  } catch {
    res.sendStatus(500);
  }
});

// «Пропустить» (свайп влево): человек вернётся в ленту через 3 дня. { undo: true } — вернуть сразу
const SKIP_DAYS = 3;
app.post('/api/users/:telegramId/skip', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetId = Number(req.params.telegramId);
    if (!Number.isFinite(targetId)) return res.sendStatus(400);
    const myId = req.telegramUser!.id;
    await User.updateOne({ telegramId: myId }, { $pull: { skipped: { telegramId: targetId } } });
    if (!req.body?.undo) {
      const until = new Date(Date.now() + SKIP_DAYS * 24 * 60 * 60 * 1000);
      // Храним последние 500 пропусков
      await User.updateOne({ telegramId: myId }, { $push: { skipped: { $each: [{ telegramId: targetId, until }], $slice: -500 } } });
    }
    res.sendStatus(204);
  } catch {
    res.sendStatus(500);
  }
});

// «Хотят пообщаться» (мне нажали 👋, я ещё не ответил) и «На связи» (взаимно)
app.get('/api/reactions/inbox', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const me = await User.findOne({ telegramId: tgUser.id });

    const [likesToMe, myReactions] = await Promise.all([
      Reaction.find({ toTelegramId: tgUser.id, type: 'like' }).sort({ updatedAt: -1 }).lean(),
      Reaction.find({ fromTelegramId: tgUser.id }).lean()
    ]);

    const myReactionById = new Map(myReactions.map((r) => [r.toTelegramId, r.type]));
    const blocked = new Set(me?.blockedUsers || []);

    const likerIds = likesToMe.map((r) => r.fromTelegramId).filter((id) => !blocked.has(id));
    const likers = await User.find({ telegramId: { $in: likerIds }, blockedUsers: { $ne: tgUser.id }, isBanned: { $ne: true } }).select('+plusPreview');
    const likerById = new Map(likers.map((u) => [u.telegramId, u]));

    const likedMe: any[] = [];
    const matches: any[] = [];

    for (const id of likerIds) {
      const u = likerById.get(id);
      if (!u) continue;
      const mine = myReactionById.get(id);
      if (mine === 'like') {
        matches.push(formatPublicUser(u, me, { iLiked: true, likedMe: true, isMatch: true }));
      } else if (!mine) {
        likedMe.push(formatPublicUser(u, me, { iLiked: false, likedMe: true, isMatch: false }));
      }
    }

    await addPlusLooks(tgUser.id, [...likedMe, ...matches]);
    res.json({ likedMe, matches });
  } catch (err: any) {
    res.status(500).json({ error: 'Ошибка загрузки симпатий' });
  }
});

// ==========================================
// 5. СОБЫТИЯ / СХОДКИ (EVENTS API)
// ==========================================

// Сходка для приложения. participantsCount — занятые места (с гостями), groupsCount — сколько записей
// Мест: 0 — без ограничений; организатор сам занимает место, поэтому меньше 2 не бывает
const seatsLimit = (v: any) => {
  const n = Math.max(0, Math.floor(Number(v) || 0));
  return n === 1 ? 2 : Math.min(n, 1000);
};


const detectEventCityForSave = (
  lat: number,
  lng: number,
  locationName: string,
  owner?: { cityId?: string; cityName?: string; cityCenter?: number[] } | null
): { cityId: string; cityName: string } => {
  if (owner?.cityId?.startsWith('geo:') && owner?.cityName && Array.isArray(owner.cityCenter) && owner.cityCenter.length === 2) {
    const dist = calculateDistanceMeters(lat, lng, Number(owner.cityCenter[1]), Number(owner.cityCenter[0]));
    if (dist <= 15000) {
      return { cityId: owner.cityId.trim().toLowerCase(), cityName: owner.cityName.trim() };
    }
  }
  return resolveEventCityFromLatLng(lat, lng, locationName);
};

const formatEvent = (ev: IEvent, viewerId: number) => {
  const mine = ev.participants.find((p) => p.telegramId === viewerId);
  const viewerIsHost = isEventCreator(ev, viewerId);
  const reserved = ev.participants.filter((p) => !p.approvalRequired || !participantPending(ev, p));
  // «👯 идут вместе»: пришедший по приглашению и тот, кто позвал (если оба ещё в списке)
  const buddies = buddyPairIds(ev);
  const evCity = resolveEventCityFromLatLng(
    ev.location?.coordinates?.[1],
    ev.location?.coordinates?.[0],
    ev.locationName,
    ev.cityId,
    ev.cityName
  );
  return {
    id: ev._id.toString(),
    _id: ev._id.toString(),
    cityId: evCity.cityId,
    cityName: evCity.cityName,
    ...(ev.isActive === false ? { isHidden: true } : {}),
    ...(ev.external
      ? {
          external: {
            platform: ev.external.platform,
            url: ev.external.url,
            authorName: ev.external.authorName,
            ...(ev.external.authorHandle ? { authorHandle: ev.external.authorHandle } : {}),
            ...(ev.external.priceNote ? { priceNote: ev.external.priceNote } : {}),
            claimed: Boolean(ev.external.claimedBy),
            myClaimPending: Boolean(ev.external.claimRequests?.some((r) => r.telegramId === viewerId))
          }
        }
      : {}),
    likesCount: ev.likedBy?.length || 0,
    isLiked: Boolean(ev.likedBy?.includes(viewerId)),
    title: ev.title,
    description: ev.description,
    category: ev.category,
    customCategory: ev.customCategory || '',
    tags: ev.tags || [],
    locationName: ev.locationName,
    coordinates: [ev.location.coordinates[1], ev.location.coordinates[0]], // [lat, lng]
    dateTime: ev.dateTime,
    createdAt: ev.createdAt,
    chatExpiresAt: meetupChatExpiresAt(ev),
    creator: {
      telegramId: ev.creator.telegramId,
      name: ev.creator.name,
      username: meetupHostUsername(ev, viewerId, mine),
      avatarUrl: avatarFor(ev.creator.telegramId, ev.creator.avatarUrl)
    },
    participantsCount: seatsTaken(ev),
    groupsCount: reserved.length,
    withKidsCount: reserved.filter((p) => p.withKids).length,
    maxParticipants: ev.maxParticipants || 0,
    isJoined: Boolean(mine),
    myGuests: mine?.guests || 0,
    myWithKids: Boolean(mine?.withKids),
    myConfirmed: Boolean(mine?.confirmedAt),
    byRequest: Boolean(ev.byRequest),
    myApproved: Boolean(ev.byRequest && mine?.approvedAt),
    myPending: Boolean(mine && participantPending(ev, mine)),
    // Организатору: сколько пар пришло по «👯 Пойдём вместе»
    ...(isEventCreator(ev, viewerId) && buddies.pairs ? { buddyPairs: buddies.pairs } : {}),
    audienceGender: ev.audienceGender || 'all',
    ageMin: ev.ageMin || null,
    ageMax: ev.ageMax || null,
    // Ожидающую заявку на открытую сходку видят только её автор и организатор.
    participants: ev.participants.filter((p) => viewerIsHost || p.telegramId === viewerId || !p.approvalRequired || !participantPending(ev, p)).map((p) => ({
      telegramId: p.telegramId,
      name: p.name,
      avatarUrl: avatarFor(p.telegramId, p.avatarUrl),
      guests: p.guests || 0,
      withKids: Boolean(p.withKids),
      confirmed: Boolean(p.confirmedAt), // «✅ Точно приду» — значок у аватарки
      approved: Boolean(p.approvedAt),
      pending: Boolean(viewerIsHost && participantPending(ev, p)),
      ...(viewerIsHost && p.joinedAt ? { joinedAt: p.joinedAt.toISOString() } : {}),
      ...(buddies.ids.has(p.telegramId) ? { buddy: true } : {}),
      ...(viewerIsHost && p.noShowAt ? { noShow: true } : {})
    })),
    placeId: ev.placeId ? String(ev.placeId) : undefined, // сходка в месте из «Мест» — покажем её в карточке места
    templateId: ev.templateId || undefined,
    durationMinutes: ev.durationMinutes || 0,
    extras: ev.extras || {},
    badges: ev.badges || [],
    photos: ev.photosHidden ? [] : (ev.photos || []).map(photoUrl),
    isPaid: Boolean(ev.isPaid),
    price: ev.isPaid && ev.price ? ev.price : undefined,
    ...(ev.isPaid && ev.payTo === 'host' ? { payTo: 'host', donation: Boolean(ev.donation) || undefined, payFor: ev.payFor || undefined } : {}),
    ...(ev.weekly?.enabled ? { weekly: true, weeklyLabel: weeklyLabelOf(ev.dateTime), weeklySeriesId: ev.weekly.seriesId || String(ev._id) } : {}),
    ...(viewerIsHost ? { hostStats:hostStats(ev), ...(timeRequestsSummary(ev) ? { timeRequests: timeRequestsSummary(ev) } : {}) } : {}),
    myTimeRequest: viewerIsHost ? null : myTimeRequestOf(ev, viewerId),
    watch: ev.watchers?.find(w=>w.id===viewerId)?.kind || null,
    ...(ev.welcome ? {welcome:ev.welcome} : {}),
    ...(ev.welcomesSolo ? { welcomesSolo: true } : {}),
    // «Помощь в наборе»: до начала меньше 48 часов, а идут меньше трёх — выше в ленте и в подсказках
    ...(needsRecruitHelp(ev) ? { recruiting: true } : {}),
    // Организатору после сходки: ответил ли «Все, кто записался, пришли?»
    ...(isEventCreator(ev, viewerId) && ev.attendanceAnswer ? { attendanceAnswer: ev.attendanceAnswer } : {}),
    // Организатору и админу: статус Умного сбора и живая сводка
    ...((isEventCreator(ev, viewerId) || isAdmin(viewerId)) && ev.smartGather
      ? {
          smartGather: {
            mode: ev.smartGather.mode,
            scope: ev.smartGather.scope || 'city',
            freeTrial: Boolean(ev.smartGather.freeTrial),
            requested: Boolean(ev.smartGather.requestedAt && !ev.smartGather.approvedAt),
            approved: Boolean(ev.smartGather.approvedAt),
            matchedCount: ev.smartGather.matchedCount || 0,
            deliveredCount: ev.smartGather.deliveredCount || 0
          }
        }
      : {}),
    // «⭐ От ГУЛЯЙ!» — сходки автора проекта
    isOfficial: Boolean(ev.creator.telegramId && isAdmin(ev.creator.telegramId)),
    // Организатор: сколько сходок провёл, «🔥 Активный организатор», «🍩 Кормит Печку» (hostStats.ts)
    ...(ev.creator.telegramId && hostInfo(ev.creator.telegramId) ? { host: hostInfo(ev.creator.telegramId) } : {})
  };
};

// Шаблон и его доп. поля из формы: { templateId, extras, badges } или ошибка для пользователя
async function templateFields(templateId: unknown, rawExtras: unknown) {
  const tpl = await findTemplate(templateId);
  if (!tpl) return { templateId: undefined, extras: undefined, badges: [] as string[] };
  const built = buildExtras(tpl.fields || [], rawExtras || {});
  if (built.error) return { error: built.error };
  return { templateId: tpl.key, extras: built.extras, badges: built.badges };
}

// Примерная цена в BYN: число от 0 до 10 000, иначе не указана
// Кому платят: заведению (по умолчанию) или организатору — тогда фикс или донат и «за что»
const cleanPayment = (body: any) => {
  if (!body?.isPaid) return { isPaid: false, price: undefined, payTo: undefined, donation: undefined, payFor: undefined };
  const host = body.payTo === 'host';
  return {
    isPaid: true,
    price: cleanPrice(body.price),
    payTo: host ? ('host' as const) : undefined,
    donation: host && body.donation ? true : undefined,
    payFor: host ? cleanText(body.payFor, 60) || undefined : undefined
  };
};

const cleanPrice = (v: unknown) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 10000 ? Math.round(n * 100) / 100 : undefined;
};

const cleanDuration = (v: unknown) => Math.min(24 * 60, Math.max(0, Math.round(Number(v) || 0)));

const isEventCategory = (c: string): c is EventCategory => (EVENT_CATEGORIES as readonly string[]).includes(c);

// Дата сходки: настоящая дата не дальше чем через год
const cleanEventDate = (v: unknown) => {
  const d = new Date(v as any);
  const t = d.getTime();
  return Number.isFinite(t) && t > Date.now() - DAY && t < Date.now() + 366 * DAY ? d : null;
};

// Не больше 10 новых сходок в сутки от одного человека: иначе бот рассылает «собирают сходку» тысячам и Telegram считает его спамером
const EVENTS_PER_DAY = 10;

const cleanTags = (tags: unknown) =>
  Array.isArray(tags) ? [...new Set(tags.filter((t: any) => EVENT_TAGS.includes(t)))] : undefined;

// «В Лошицкий парк из твоих сохранённых собирают сходку» — тем, кто сохранил место
async function notifyPlaceSavers(event: IEvent) {
  const place = await Place.findById(event.placeId, { name: 1 }).lean();
  if (!place) return;
  const savers = await User.find(
    { savedPlaces: event.placeId, telegramId: { $ne: event.creator.telegramId }, isBanned: { $ne: true }, hasAgreedToRules: true, ...audienceUsersQuery(event) },
    { telegramId: 1, hiddenEvents: 1 }
  ).lean();
  for (const u of savers) {
    sendTelegramMessage(
      u.telegramId,
      `🔖 В «<b>${escapeHtml(place.name)}</b>» из твоих сохранённых собирают сходку!\n\n${eventSummaryHtml(event)}\n\nПойдёшь? 👇`,
      'Открыть сходку',
      eventAppPath(event)
    );
    await new Promise((r) => setTimeout(r, 60));
  }
  if (savers.length) console.log(`🔖 Сходка: написали ${savers.length} сохранившим`);
}

// Получить список событий
app.get('/api/events', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;

    const now = Date.now();
    const scopeAll = req.query.scope === 'all';
    const me = await User.findOne(
      { telegramId: tgUser.id },
      { hiddenEvents: 1, isEmpath: 1, goals: 1, goal: 1, locationExact: 1, gender: 1, age: 1, areaName: 1, cityId: 1, cityName: 1, cityCenter: 1, hasAgreedToRules: 1 }
    ).lean();
    const cityStatus = await cityStatusForUser(me);
    const mineQuery = { $or: [{ 'creator.telegramId': tgUser.id }, { 'participants.telegramId': tgUser.id }] };
    // Старое приложение просит прежний общий тип («Кафе и бар», «Арт, кино») — отдаём и новые, на которые его разделили
    const split = category ? SPLIT_CATEGORIES[category as EventCategory] : undefined;
    const categoryQuery = split
      ? { category: { $in: [category as EventCategory, ...split] } }
      : category && category !== 'all' ? { category: category as EventCategory } : {};

    // Лента: ближайшие 30 дней (начавшиеся — ещё полчаса, можно успеть подойти).
    // «Неинтересно» и «только для эмпатов» (если я не эмпат) — не показываем
    const hiddenIds = (me?.hiddenEvents || []).filter((id) => mongoose.Types.ObjectId.isValid(id));
    // Модератор видит все сходки, даже «только для девушек» или эмпатов — чтобы при нужде удалить
    const admin = isAdmin(tgUser.id);
    const moderationAll = admin && req.query.moderation === '1';

    if (moderationAll) {
      // Режим «🛡 Все сходки по Беларуси» для модератора: все будущие и недавние встречи во всех городах
      // без исключения нажатых «Неинтересно» и включая временно скрытые на проверку (помечены isHidden)
      const [allEvents, , , followedHosts] = await Promise.all([
        Event.find({
          ...categoryQuery,
          dateTime: { $gte: new Date(now - 2 * HOUR) }
        })
          .sort({ dateTime: 1 })
          .limit(500),
        ensureHostStats(),
        ensureInvitedCounts(),
        followedHostIdsOf(tgUser.id).catch(() => new Set<number>())
      ]);
      const notForMeAdmin = (ev: IEvent) =>
        ev.creator.telegramId === tgUser.id
          ? null
          : audienceError(ev, me) || ((ev.tags || []).includes('empaths') && !me?.isEmpath ? 'Эта сходка только для эмпатов' : null);
      return res.json(
        allEvents.map((ev) => {
          const reason = notForMeAdmin(ev);
          const hostId = Number(ev.creator?.telegramId);
          const isFollowingHost = Boolean(hostId > 0 && followedHosts.has(hostId));
          return {
            ...formatEvent(ev, tgUser.id),
            ...(isFollowingHost ? { isFollowingHost: true } : {}),
            ...(reason ? { notForMe: reason } : {})
          };
        })
      );
    }
    const feedQuery: any = {
      isActive: true,
      ...categoryQuery,
      dateTime: { $gte: new Date(now - 30 * 60 * 1000), $lte: new Date(now + 30 * DAY) },
      'creator.telegramId': { $ne: tgUser.id },
      'participants.telegramId': { $ne: tgUser.id },
      ...(hiddenIds.length ? { _id: { $nin: hiddenIds } } : {}),
      ...(me?.isEmpath || admin ? {} : { tags: { $ne: 'empaths' } }),
      // «Только девушки / мужчины», «25–35 лет» — кому не подходит, тот не видит
      ...(admin ? {} : { $and: audienceFeedQuery(me) })
    };
    // Свои и куда записан — даже дальше месяца; после сходки оставляем доступ к чату.
    // Свои прошедшие организатор видит ещё NO_SHOW_DAYS — чтобы отметить, кто не пришёл
    const [rawFeed, mine] = await Promise.all([
      Event.find(feedQuery).sort({ dateTime: 1 }).limit(300),
      Event.find({
        isActive: true,
        ...categoryQuery,
        $or: [
          { 'participants.telegramId': tgUser.id, dateTime: { $gte: new Date(now - 72 * HOUR) } },
          { 'creator.telegramId': tgUser.id, dateTime: { $gte: new Date(now - NO_SHOW_DAYS * DAY) } }
        ]
      })
        .sort({ dateTime: 1 })
        .limit(100)
    ]);
    const feed = scopeAll
      ? rawFeed
      : rawFeed.filter((ev) => isEventInUserReach(me, ev.location?.coordinates, ev.category, cityStatus.radiusKm));

    // Кто у меня «На связи»: я нажал 👋 и мне нажали
    const [myLikes, likesToMe] = await Promise.all([
      Reaction.distinct('toTelegramId', { fromTelegramId: tgUser.id, type: 'like' }),
      Reaction.distinct('fromTelegramId', { toTelegramId: tgUser.id, type: 'like' })
    ]);
    const toMe = new Set(likesToMe.map(Number));
    const viewer: Viewer = {
      goals: me?.goals?.length ? me.goals : me?.goal ? [me.goal] : [],
      home: me?.locationExact?.coordinates?.length === 2 ? (me.locationExact.coordinates as [number, number]) : undefined,
      matchIds: new Set(myLikes.map(Number).filter((id) => toMe.has(id))),
      now
    };

    // Порядок — по баллам (см. eventRanking.ts); приложение ещё поднимает непросмотренные
    const ranked = [...mine.filter((ev) => isEventCreator(ev, tgUser.id) || meetupChatExpiresAt(ev).getTime() > now), ...feed].map((ev) => {
      const input = {
        dateTime: ev.dateTime,
        category: ev.category,
        location: ev.location.coordinates as [number, number],
        participantIds: ev.participants.map((p) => p.telegramId),
        seatsTaken: seatsTaken(ev),
        maxParticipants: ev.maxParticipants || 0,
        isOfficial: isAdmin(ev.creator.telegramId),
        recruiting: needsRecruitHelp(ev, now)
      };
      return { ev, score: rankEvent(input, viewer), distanceMeters: distanceTo(input, viewer) };
    });
    ranked.sort((a, b) => b.score - a.score || a.ev.dateTime.getTime() - b.ev.dateTime.getTime());

    // Почему записаться нельзя (модератор видит и сходки не для него) — приложение покажет вместо «Пойду!»
    const notForMe = (ev: IEvent) =>
      ev.creator.telegramId === tgUser.id
        ? null
        : audienceError(ev, me) || ((ev.tags || []).includes('empaths') && !me?.isEmpath ? 'Эта сходка только для эмпатов' : null);
    // «Стесняешься идти?» — тем, кто ещё не был на сходках (eventComfort.ts). Не получилось посчитать — лента важнее
    const comfort = await comfortFor(feed, me, tgUser.id, { now, force: admin }).catch(() => new Map());
    const [, , followedHosts, smartReasons] = await Promise.all([
      ensureHostStats(),
      ensureInvitedCounts(),
      followedHostIdsOf(tgUser.id).catch(() => new Set<number>()),
      smartReasonsForViewer(tgUser.id).catch(() => new Map<string, string>())
    ]);
    res.json(
      ranked.map(({ ev, distanceMeters }) => {
        const reason = notForMe(ev);
        const calm = reason ? undefined : comfort.get(String(ev._id));
        const hostId = Number(ev.creator?.telegramId);
        const isFollowingHost = Boolean(hostId > 0 && followedHosts.has(hostId));
        const smartReason = smartReasons.get(String(ev._id));
        return {
          ...formatEvent(ev, tgUser.id),
          ...(isFollowingHost ? { isFollowingHost: true } : {}),
          ...(smartReason ? { smartReason } : {}),
          ...(distanceMeters !== null ? { distanceMeters } : {}),
          ...(reason ? { notForMe: reason } : {}),
          ...(calm ? { comfort: calm } : {})
        };
      })
    );
  } catch (err: any) {
    console.warn('⚠️ /api/events:', err?.message || err);
    res.status(500).json({ error: 'Ошибка загрузки событий' });
  }
});

// Создать событие
app.post('/api/events', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const user = await User.findOne({ telegramId: tgUser.id });
    const accountError = joinAccountError(user);
    if (accountError) return res.status(403).json({ error: accountError });

    const {
      title,
      description,
      category,
      customCategory,
      tags,
      placeId,
      locationName,
      coordinates, // [lat, lng]
      dateTime,
      maxParticipants,
      templateId,
      durationMinutes,
      extras,
      photos,
      wishGroupId
    } = req.body;

    const cleanTitle = cleanText(title, 100);
    const cleanDescription = cleanText(description, 600);
    const cleanLocation = cleanText(locationName, 150);
    const latLng = cleanLatLng(coordinates);
    const when = cleanEventDate(dateTime);
    if (!cleanTitle || !cleanDescription || !cleanLocation || !latLng || !when) {
      return res.status(400).json({ error: 'Заполните все обязательные поля события' });
    }
    if (category && !isEventCategory(category)) return res.status(400).json({ error: 'Неизвестный тип сходки' });
    if ((await Event.countDocuments({ 'creator.telegramId': tgUser.id, createdAt: { $gte: new Date(Date.now() - DAY) } })) >= EVENTS_PER_DAY) {
      return res.status(429).json({ error: 'Сегодня ты уже собрал(а) много сходок. Новые можно будет создать завтра' });
    }

    const tpl = await templateFields(templateId, extras);
    if ('error' in tpl) return res.status(400).json({ error: tpl.error });
    const audience = cleanAudience(req.body, { gender: user?.gender, age: user?.age });
    if (audience.error) return res.status(400).json({ error: audience.error });

    const [lat, lng] = latLng;
    const payment = cleanPayment(req.body);
    // Митинги, протесты, политика: однозначные слова — сходку не показываем, автора в бан
    const cleanCustom = category === 'other' ? String(customCategory || '').trim().slice(0, 30) : '';
    const stopTexts = [cleanTitle, cleanDescription, cleanLocation, cleanCustom, extrasText(tpl.extras), payment.payFor || ''];
    const stop = checkStopWords(...stopTexts);

    const isCommercialHostFixed = Boolean(payment.isPaid && payment.payTo === 'host' && !payment.donation);
    const smartPrep = await prepareEventSmartGather(req.body, tgUser.id, isCommercialHostFixed);
    const newEventId = new mongoose.Types.ObjectId();
    const incomingSeriesId = typeof req.body?.weeklySeriesId === 'string' && req.body.weeklySeriesId.trim() ? req.body.weeklySeriesId.trim().slice(0, 64) : String(newEventId);

    const newEventCity = detectEventCityForSave(lat, lng, cleanLocation, user);

    const newEvent = await Event.create({
      _id: newEventId,
      title: cleanTitle,
      description: cleanDescription,
      category: normalizeCategory(category || 'walk'),
      customCategory: cleanCustom,
      tags: cleanTags(tags) || [],
      placeId: placeId && mongoose.Types.ObjectId.isValid(String(placeId)) ? String(placeId) : undefined,
      templateId: tpl.templateId,
      durationMinutes: cleanDuration(durationMinutes),
      extras: tpl.extras,
      badges: tpl.badges,
      photos: cleanPhotoIds(photos) || [],
      ...payment,
      ...(smartPrep.smartGather ? { smartGather: smartPrep.smartGather } : {}),
      ...(smartPrep.suppressNearby ? { nearbyInvitedAt: new Date() } : {}),
      ...(req.body?.weekly ? { weekly: { enabled: true, seriesId: incomingSeriesId } } : {}),
      byRequest: Boolean(req.body?.byRequest),
      welcome: welcome(req.body?.welcome),
      welcomesSolo: Boolean(req.body?.welcomesSolo),
      locationName: cleanLocation,
      cityId: newEventCity.cityId,
      cityName: newEventCity.cityName,
      location: {
        type: 'Point',
        coordinates: [lng, lat]
      },
      dateTime: when,
      creator: {
        telegramId: tgUser.id,
        name: user?.firstName || tgUser.first_name,
        username: user?.username || tgUser.username,
        avatarUrl: user?.avatarUrl || tgUser.photo_url || ''
      },
      participants: [
        {
          telegramId: tgUser.id,
          name: user?.firstName || tgUser.first_name,
          username: user?.username || tgUser.username,
          avatarUrl: user?.avatarUrl || tgUser.photo_url || '',
          joinedAt: new Date(),
          approvedAt: new Date()
        }
      ],
      maxParticipants: seatsLimit(maxParticipants),
      ...(audience.value || {}),
      isActive: stop?.level !== 'ban'
    });

    if (stop) {
      await reportStopWords(stop, 'event', tgUser.id, stopTexts, String(newEvent._id));
      if (stop.level === 'ban') return res.status(403).json({ error: BANNED_ERROR });
    }

    captureAnalytics(tgUser.id,'gulyai_meetup_created');
    recordInvitationCreated(tgUser.id, req.body?.invitation, String(newEvent._id));
    res.status(201).json(formatEvent(newEvent, tgUser.id));

    // Организатору: напоминание про самостоятельный сбор (в 3,7 раза выше шанс) и кнопка на готовые шаблоны для Threads
    sendEventButtons(tgUser.id, EVENT_MESSAGE_TEXTS.createdTip(eventSummaryHtml(newEvent)), [
      [{ text: EVENT_MESSAGE_TEXTS.createdThreadsBtn, path: `${eventAppPath(newEvent)}&threads=1` }],
      [{ text: EVENT_MESSAGE_TEXTS.openBtn, path: eventAppPath(newEvent) }]
    ]);
    if (smartPrep.notifyAdminRequest) {
      notifySmartGatherAdminRequest(newEvent, tgUser.id).catch((err) => console.warn('⚠️ Запрос Умного сбора:', err?.message || err));
    }

    // Сходка в место — пишем тем, у кого оно в 🔖 сохранённых
    // Собрали по «Хочу сходить» → остальным в группе «Сходку собрали»
    if (wishGroupId) onMeetupFromWish(wishGroupId, newEvent, tgUser.id).catch((err) => console.warn('⚠️ «Хочу сходить» после сходки:', err?.message || err));
    // Собрали из «Тоже хотят» — пишем всем, кто хотел того же на это время
    // «Позвать в компанию»: отмеченным в «Тоже хотят» — личное приглашение от организатора (им общее «собрали сходку» не шлём)
    const inviteIds: number[] = Array.isArray(req.body?.inviteIds) ? [...new Set<number>(req.body.inviteIds.map(Number).filter(Number.isFinite))].slice(0, INVITE_MAX) : [];
    if (inviteIds.length) inviteToMeetup(newEvent, inviteIds, user).catch((err) => console.warn('⚠️ «Позвать в компанию»:', err?.message || err));
    // «👯 Пойдём вместе» → «Собери свою сходку»: после публикации бот зовёт этого знакомого из «На связи»
    if (req.body?.buddyId && user) inviteBuddyToNewEvent(newEvent, user, Number(req.body.buddyId)).catch((err) => console.warn('⚠️ «Пойдём вместе» после сходки:', err?.message || err));
    if (req.body?.notifyWishers) notifyWishersOfMeetup(newEvent, wishGroupId, inviteIds).catch((err) => console.warn('⚠️ «Тоже хотят» после сходки:', err?.message || err));
    if (newEvent.placeId) notifyPlaceSavers(newEvent).catch((err) => console.warn('⚠️ Уведомление сохранившим место:', err?.message || err));
    notifyTimeRequestersOnRepeat(newEvent).catch((err) => console.warn('⚠️ Уведомление по повтору сходки:', err?.message || err));
    // Модераторам — о каждой новой сходке: посмотреть и при нужде удалить
    const author = `${escapeHtml(newEvent.creator.name || 'Без имени')}${newEvent.creator.username ? ` (@${escapeHtml(newEvent.creator.username)})` : ''}`;
    for (const id of adminIds()) {
      if (id !== tgUser.id) {
        sendTelegramMessage(
          id,
          EVENT_MESSAGE_TEXTS.adminNew(eventSummaryHtml(newEvent), author, audienceNote(newEvent), escapeHtml(newEventCity.cityName)),
          'Открыть сходку',
          eventAppPath(newEvent)
        );
      }
    }
  } catch (err: any) {
    console.warn('⚠️ Создание сходки:', err?.message || err);
    res.status(500).json({ error: 'Ошибка создания события' });
  }
});

// «Прошедшие» в «⭐ Мои»: последние свои сходки за три месяца — чтобы собрать такую же ещё раз («Повторить»)
const PAST_MINE_DAYS = 90;
const PAST_MINE_MAX = 10;
app.get('/api/events/past-mine', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const events = await Event.find({ isActive: true, 'creator.telegramId': tgUser.id, dateTime: { $lt: new Date(), $gte: new Date(Date.now() - PAST_MINE_DAYS * DAY) } })
      .sort({ dateTime: -1 })
      .limit(PAST_MINE_MAX);
    res.json(events.map((ev) => formatEvent(ev, tgUser.id)));
  } catch {
    res.status(500).json({ error: 'Ошибка загрузки прошедших сходок' });
  }
});

// Скрытые сходки (ещё не прошедшие) — список в анкете, чтобы можно было вернуть
app.get('/api/events/hidden', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const me = await User.findOne({ telegramId: tgUser.id }, { hiddenEvents: 1 }).lean();
    const ids = (me?.hiddenEvents || []).filter((id) => mongoose.Types.ObjectId.isValid(id));
    const events = ids.length
      ? await Event.find({ _id: { $in: ids }, isActive: true, dateTime: { $gte: new Date(Date.now() - 4 * 60 * 60 * 1000) } }).sort({ dateTime: 1 })
      : [];
    res.json(events.map((ev) => formatEvent(ev, tgUser.id)));
  } catch {
    res.status(500).json({ error: 'Ошибка загрузки скрытых сходок' });
  }
});

// Одна сходка по прямой ссылке из бота или от друга (в любом городе Беларуси; модератор видит и скрытые/прошедшие)
app.get('/api/events/:id', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const id = getParamId(req.params.id);
  if (!mongoose.Types.ObjectId.isValid(id)) return next();
  try {
    const tgUser = req.telegramUser!;
    const admin = isAdmin(tgUser.id);
    const ev = await Event.findById(id);
    if (!ev) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!ev.isActive && !admin) return res.status(404).json({ error: 'Сходка не найдена' });

    const now = Date.now();
    const isMine =
      ev.creator.telegramId === tgUser.id ||
      ev.participants.some((p) => p.telegramId === tgUser.id);
    // Обычным людям совсем старые прошедшие встречи по чужим ссылкам не открываем
    if (!admin && !isMine && ev.dateTime.getTime() < now - 24 * HOUR) {
      return res.status(404).json({ error: 'Сходка уже прошла' });
    }

    const [me, , , followedHosts] = await Promise.all([
      User.findOne({ telegramId: tgUser.id }, { isEmpath: 1, gender: 1, age: 1, locationExact: 1 }).lean(),
      ensureHostStats(),
      ensureInvitedCounts(),
      followedHostIdsOf(tgUser.id).catch(() => new Set<number>())
    ]);
    const reason =
      ev.creator.telegramId === tgUser.id
        ? null
        : audienceError(ev, me) || ((ev.tags || []).includes('empaths') && !me?.isEmpath ? 'Эта сходка только для эмпатов' : null);
    const hostId = Number(ev.creator?.telegramId);
    const isFollowingHost = Boolean(hostId > 0 && followedHosts.has(hostId));
    const home = me?.locationExact?.coordinates?.length === 2 ? (me.locationExact.coordinates as [number, number]) : undefined;
    const dist =
      home && ev.location?.coordinates?.length === 2
        ? Math.round(calculateDistanceMeters(home[1], home[0], ev.location.coordinates[1], ev.location.coordinates[0]))
        : null;

    res.json({
      ...formatEvent(ev, tgUser.id),
      ...(isFollowingHost ? { isFollowingHost: true } : {}),
      ...(dist !== null ? { distanceMeters: dist } : {}),
      ...(reason ? { notForMe: reason } : {})
    });
  } catch (err: any) {
    console.warn('⚠️ /api/events/:id:', err?.message || err);
    res.status(500).json({ error: 'Ошибка загрузки сходки' });
  }
});

// «Неинтересно»: скрыть сходку из ленты ({ hidden: false } — вернуть)
// «Написать участникам»: организатор пишет текст, бот рассылает всем, кто записан
const eventMessages = new Map<string, number[]>(); // сходка → когда отправляли (не больше 5 в сутки)
app.post('/api/events/:id/message', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const myId = req.telegramUser!.id;
    const id = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(id) ? await Event.findById(id) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!isEventCreator(event, myId)) return res.status(403).json({ error: EVENT_MESSAGE_TEXTS.onlyCreator });
    const text = String(req.body?.text || '').trim().slice(0, 800);
    if (!text) return res.status(400).json({ error: EVENT_MESSAGE_TEXTS.empty });
    const stop = checkStopWords(text);
    if (stop) {
      await reportStopWords(stop, 'message', myId, [`Сходка «${event.title}»`, text], id);
      if (stop.level === 'ban') return res.status(403).json({ error: BANNED_ERROR });
    }
    const recipients = event.participants.filter((p) => p.telegramId !== myId && !participantPending(event, p));
    if (!recipients.length) return res.status(400).json({ error: EVENT_MESSAGE_TEXTS.noOne });
    const recent = (eventMessages.get(id) || []).filter((t) => Date.now() - t < 24 * 60 * 60 * 1000);
    if (recent.length >= 5) return res.status(429).json({ error: EVENT_MESSAGE_TEXTS.tooMany });
    eventMessages.set(id, [...recent, Date.now()]);

    const html = EVENT_MESSAGE_TEXTS.message(escapeHtml(event.title), escapeHtml(event.creator.name), escapeHtml(text));
    const rows: Btn[][] = [
      rsvpButtons(event),
      ...(event.creator.username ? [[{ text: EVENT_MESSAGE_TEXTS.replyBtn, url: `https://t.me/${event.creator.username.replace(/^@/, '')}` }]] : []),
      [{ text: EVENT_MESSAGE_TEXTS.openBtn, path: eventAppPath(event) }]
    ];
    let sent = 0;
    for (const p of recipients) {
      if (await sendWithButtons(p.telegramId, html, rows)) sent++;
      await new Promise((r) => setTimeout(r, 40));
    }
    res.json({ sent, total: recipients.length });
  } catch {
    res.status(500).json({ error: EVENT_MESSAGE_TEXTS.failed });
  }
});

setupMeetupHelp(app);
setupEventLikeRoutes(app, formatEvent, isAdmin);
setupThreadsCuratorRoutes(app, formatEvent);
setupHostFollowRoutes(app);
setupSmartGatherRoutes(app, formatEvent);

app.post('/api/events/:id/hide', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = getParamId(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Сходка не найдена' });
    const hidden = req.body?.hidden !== false;
    await User.updateOne({ telegramId: req.telegramUser!.id }, hidden ? { $addToSet: { hiddenEvents: id } } : { $pull: { hiddenEvents: id } });
    res.json({ hidden });
  } catch {
    res.status(500).json({ error: 'Не удалось скрыть сходку' });
  }
});

// Присоединиться к событию
app.post('/api/events/:id/join', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const user = await User.findOne({ telegramId: tgUser.id });
    const eventId = getParamId(req.params.id);
    const event = await Event.findById(eventId);

    if (!event || !event.isActive) {
      return res.status(404).json({ error: 'Событие не найдено' });
    }

    // Сколько человек ведёт с собой и идёт ли с детьми; проверки и сообщение организатору — в eventJoin.ts
    const result = await joinEvent(event, user, tgUser, {
      guests: Math.max(0, Math.floor(Number(req.body?.guests) || 0)),
      withKids: Boolean(req.body?.withKids),
      analyticsEntryPoint: req.body?.entryPoint === 'bottom_notice' ? 'bottom_notice' : undefined
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error });

    if (req.body?.entryPoint === 'smart_gather_bot' && !isEventCreator(event, tgUser.id)) {
      const member = event.participants.find(p => p.telegramId === tgUser.id);
      if (member?.joinedAt) {
        await recordSmartInviteSignup(event._id, tgUser.id, member.joinedAt, !participantPending(event, member))
          .catch(error => console.warn('⚠️ Учёт записи из Умного подбора:', error?.message));
      }
    }
    res.json({ success: true, event: formatEvent(event, tgUser.id) });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка присоединения' });
  }
});

// Покинуть событие
app.post('/api/events/:id/leave', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = await Event.findById(eventId);

    if (!event) {
      return res.status(404).json({ error: 'Событие не найдено' });
    }

    // Из списка убираем, но в базе оставляем пометку, что человек отменил
    const leaving = event.participants.find((p) => p.telegramId === tgUser.id);
    // «По записи»: подтверждённую запись снимает только организатор
    if (leaving && event.byRequest && leaving.approvedAt && !isEventCreator(event, tgUser.id) && event.dateTime.getTime() > Date.now()) {
      return res.status(403).json({ error: BY_REQUEST_LOCKED() });
    }
    if (leaving) {
      event.participants = event.participants.filter((p) => p.telegramId !== tgUser.id);
      event.cancellations = [
        ...(event.cancellations || []),
        { telegramId: tgUser.id, name: leaving.name, joinedAt: leaving.joinedAt, cancelledAt: new Date(), via: req.body?.via === 'bot' ? 'bot' : 'app' }
      ];
      await event.save();

      // Организатору: кто не придёт (только если сходка ещё впереди и отменил не он сам)
      if (event.isActive && event.dateTime.getTime() > Date.now() && leaving.telegramId !== event.creator.telegramId) {
        const note = companyNote(leaving.guests, leaving.withKids);
        sendTelegramMessage(
          event.creator.telegramId,
          `😕 <b>${escapeHtml(leaving.name)}${note ? ` (${note})` : ''} не придёт</b>${leaving.confirmedAt ? ', хотя раньше нажал(а) «Точно приду»' : ''}\n\n${eventSummaryHtml(event)}`,
          'Открыть сходку',
          eventAppPath(event)
        );
      }
    }

    res.json({ success: true, message: 'Вы покинули событие' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка выхода' });
  }
});

// Организатор отказывает участнику: из списка убираем, человеку пишем (с причиной, если она есть)
app.post('/api/events/:id/remove', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!isEventCreator(event, tgUser.id)) return res.status(403).json({ error: 'Отказать участнику может только организатор' });
    const targetId = Number(req.body?.telegramId);
    if (targetId === tgUser.id) return res.status(400).json({ error: 'Себе отказать нельзя' });
    const target = event.participants.find((p) => p.telegramId === targetId);
    if (!target) {
      if (event.cancellations?.some((c) => c.telegramId === targetId && c.via === 'host')) return res.json(formatEvent(event, tgUser.id));
      return res.status(404).json({ error: 'Этого человека уже нет в списке' });
    }
    const reason = cleanText(req.body?.reason, 800) || '';

    event.participants = event.participants.filter((p) => p.telegramId !== targetId);
    event.cancellations = [
      ...(event.cancellations || []),
      { telegramId: targetId, name: target.name, joinedAt: target.joinedAt, cancelledAt: new Date(), via: 'host', reason }
    ];
    await event.save();

    sendTelegramMessage(
      targetId,
      `😔 <b>Организатор отказал в участии</b>\n\n${eventSummaryHtml(event)}${reason ? `\n\n💬 ${escapeHtml(reason)}` : ''}\n\nЗагляни в «Сходки», там есть другие встречи.`,
      'Найти другую сходку',
      '?tab=events'
    );
    res.json(formatEvent(event, tgUser.id));
  } catch {
    res.status(500).json({ error: 'Не получилось, попробуй ещё раз' });
  }
});

// Организатор: подтвердить запись и/или поменять, сколько человек (вместе с детьми)
app.post('/api/events/:id/participant', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!isEventCreator(event, tgUser.id)) return res.status(403).json({ error: 'Это может только организатор' });
    const target = event.participants.find((p) => p.telegramId === Number(req.body?.telegramId));
    if (!target) return res.status(404).json({ error: 'Этого человека уже нет в списке' });

    const analyticsNewApproval = Boolean(req.body?.approve && !target.approvedAt);
    const notes: string[] = [];
    if (req.body?.people !== undefined) {
      const people = Math.min(50, Math.max(1, Math.floor(Number(req.body.people) || 1)));
      if (people - 1 !== (target.guests || 0)) {
        target.guests = people - 1;
        notes.push(`Организатор отметил: вас ${people}.`);
      }
    }
    if (req.body?.approve && !target.approvedAt) {
      if (target.approvalRequired && event.maxParticipants && seatsTaken(event) + 1 + (target.guests || 0) > event.maxParticipants) {
        return res.status(409).json({ error: 'Свободных мест для этой заявки уже не хватает' });
      }
      event.increment();
      target.approvedAt = new Date();
      notes.unshift('✅ <b>Организатор подтвердил твою запись!</b>');
    }
    await event.save();

    if (analyticsNewApproval && (event.byRequest || target.approvalRequired)) {
      captureAnalytics(target.telegramId, 'gulyai_meetup_joined', { meetup_id: String(event._id) });
      if (target.approvedAt) {
        await recordSmartInviteApproval(event._id, target.telegramId, target.approvedAt)
          .catch(error => console.warn('⚠️ Учёт подтверждения из Умного подбора:', error?.message));
      }
    }

    if (notes.length && target.telegramId !== tgUser.id) {
      sendTelegramMessage(target.telegramId, `${notes.join('\n')}\n\n${eventSummaryHtml(event)}`, 'Открыть сходку', eventAppPath(event));
    }
    res.json(formatEvent(event, tgUser.id));
  } catch {
    res.status(500).json({ error: 'Не получилось, попробуй ещё раз' });
  }
});

// Сколько дней после начала организатор может отмечать «Не пришёл(ла)»
const NO_SHOW_DAYS = 3;

// Организатор отмечает, кто не пришёл: копится внутренний рейтинг (User.noShowCount). Человеку не сообщаем
app.post('/api/events/:id/noshow', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!isEventCreator(event, tgUser.id)) return res.status(403).json({ error: 'Это может только организатор' });
    const started = event.dateTime.getTime();
    if (started > Date.now()) return res.status(400).json({ error: 'Отметить можно, когда сходка уже началась' });
    if (started < Date.now() - NO_SHOW_DAYS * DAY) return res.status(400).json({ error: 'Отметить можно в течение трёх дней после сходки' });
    const targetId = Number(req.body?.telegramId);
    const target = event.participants.find((p) => p.telegramId === targetId);
    if (!target || targetId === tgUser.id) return res.status(404).json({ error: 'Этого человека нет в списке' });

    const noShow = Boolean(req.body?.noShow);
    if (noShow !== Boolean(target.noShowAt)) {
      target.noShowAt = noShow ? new Date() : undefined;
      // Отмечает в списке — значит, ответил на «Все, кто записался, пришли?»
      event.attendanceAnswer = 'marked';
      event.attendanceAnsweredAt = new Date();
      await event.save();
      await User.updateOne({ telegramId: targetId }, { $inc: { noShowCount: noShow ? 1 : -1 } });
    }
    res.json(formatEvent(event, tgUser.id));
  } catch {
    res.status(500).json({ error: 'Не получилось, попробуй ещё раз' });
  }
});

// «Кто пришёл» → «Готово»: организатор проверил список (даже если все пришли и галочки не снимал)
app.post('/api/events/:id/attendance', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    if (!isEventCreator(event, tgUser.id)) return res.status(403).json({ error: 'Это может только организатор' });
    const started = event.dateTime.getTime();
    if (started > Date.now()) return res.status(400).json({ error: 'Отметить можно, когда сходка уже началась' });
    if (started < Date.now() - NO_SHOW_DAYS * DAY) return res.status(400).json({ error: 'Отметить можно в течение трёх дней после сходки' });
    const anyNoShow = event.participants.some((p) => p.noShowAt);
    event.attendanceAnswer = anyNoShow ? 'marked' : event.attendanceAnswer || 'all';
    event.attendanceAnsweredAt = new Date();
    await event.save();
    res.json(formatEvent(event, tgUser.id));
  } catch {
    res.status(500).json({ error: 'Не получилось, попробуй ещё раз' });
  }
});

// «✅ Точно приду»: отметка у аватарки участника
app.post('/api/events/:id/confirm', telegramAuthMiddleware as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);
    const event = mongoose.Types.ObjectId.isValid(eventId) ? await Event.findById(eventId) : null;
    if (!event || !event.isActive) return res.status(404).json({ error: 'Сходка не найдена' });
    const me = event.participants.find((p) => p.telegramId === tgUser.id);
    if (!me) return res.status(400).json({ error: 'Ты уже не записан(а) на эту сходку' });
    if (participantPending(event, me)) return res.status(409).json({ error: 'Подожди, пока организатор подтвердит заявку' });
    if (!me.confirmedAt) {
      me.confirmedAt = new Date();
      await event.save();
    }
    res.json(formatEvent(event, tgUser.id));
  } catch {
    res.status(500).json({ error: 'Не получилось отметить, попробуй ещё раз' });
  }
});

// Обновление события автором (PUT и POST)
const handleUpdateEventLogic = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);

    if (!eventId || eventId === 'undefined' || eventId === 'null') {
      return res.status(400).json({ error: 'Не указан ID события' });
    }

    let event = null;
    if (mongoose.Types.ObjectId.isValid(eventId)) {
      event = await Event.findById(eventId);
    }
    if (!event) {
      event = await Event.findOne({ _id: eventId });
    }

    if (!event) {
      return res.status(404).json({ error: 'Событие не найдено' });
    }

    if (Number(event.creator.telegramId) !== Number(tgUser.id)) {
      return res.status(403).json({ error: 'Только автор может редактировать сходку' });
    }

    const {
      title,
      description,
      category,
      customCategory,
      tags,
      locationName,
      coordinates,
      dateTime,
      maxParticipants,
      durationMinutes,
      extras,
      photos,
      isPaid,
      price
    } = req.body;

    if (isPaid !== undefined) {
      const pay = cleanPayment(req.body);
      event.isPaid = pay.isPaid;
      event.price = pay.price;
      event.payTo = pay.payTo;
      event.donation = pay.donation;
      event.payFor = pay.payFor;
    }
    // Включили «По записи» в уже созданной сходке: кто уже записался — подтверждён
    if (req.body?.byRequest !== undefined) {
      const on = Boolean(req.body.byRequest);
      if (on && !event.byRequest) for (const p of event.participants) if (!p.approvedAt && !p.approvalRequired) p.approvedAt = new Date();
      event.byRequest = on;
    }
    if (req.body?.welcome !== undefined) event.welcome = welcome(req.body.welcome);
    if (req.body?.welcomesSolo !== undefined) {
      event.welcomesSolo = Boolean(req.body.welcomesSolo);
    }
    if (req.body?.weekly !== undefined) {
      const on = Boolean(req.body.weekly);
      event.weekly = on
        ? { ...(event.weekly || {}), enabled: true, seriesId: event.weekly?.seriesId || String(event._id) }
        : event.weekly
          ? { ...event.weekly, enabled: false }
          : undefined;
    }
    if (cleanPhotoIds(photos)) event.photos = cleanPhotoIds(photos);
    // Доп. поля шаблона (вид спорта, уровень…) — пересобираем метки
    if (extras !== undefined && event.templateId) {
      const tpl = await templateFields(event.templateId, extras);
      if ('error' in tpl) return res.status(400).json({ error: tpl.error });
      event.extras = tpl.extras;
      event.badges = tpl.badges;
    }
    const oldChatExpiry = meetupChatExpiresAt(event);
    if (durationMinutes !== undefined) event.durationMinutes = cleanDuration(durationMinutes);
    // Для кого: пол и возраст (прислали — проверяем и меняем)
    const host = await User.findOne({ telegramId: tgUser.id }, { gender: 1, age: 1, cityId: 1, cityName: 1, cityCenter: 1 }).lean();
    const audience = cleanAudience(req.body, { gender: host?.gender, age: host?.age });
    if (audience.error) return res.status(400).json({ error: audience.error });
    if (audience.value) Object.assign(event, audience.value);

    const oldTime = event.dateTime.getTime();
    const oldPlace = event.locationName;
    const textsOf = () => [event!.title, event!.description, event!.locationName, event!.customCategory, extrasText(event!.extras), event!.payFor || ''];
    const oldTexts = textsOf().join('\n');

    const cleanTitle = cleanText(title, 100);
    const cleanDescription = cleanText(description, 600);
    const cleanLocation = cleanText(locationName, 150);
    if (cleanTitle) event.title = cleanTitle;
    if (cleanDescription) event.description = cleanDescription;
    if (category) {
      if (!isEventCategory(category)) return res.status(400).json({ error: 'Неизвестный тип сходки' });
      event.category = normalizeCategory(category) as EventCategory;
      event.customCategory = category === 'other' ? String(customCategory || '').trim().slice(0, 30) : '';
    }
    if (cleanTags(tags)) event.tags = cleanTags(tags);
    if (cleanLocation) event.locationName = cleanLocation;
    if (dateTime) {
      const when = cleanEventDate(dateTime);
      if (!when) return res.status(400).json({ error: 'Проверь дату и время сходки' });
      event.dateTime = when;
    }
    if (event.isModified('dateTime') && event.watchers?.length) {
      const next = reminderTime(+event.dateTime,Date.now());
      event.watchers = event.watchers.filter(w=>w.kind==='seat'||next).map(w=>w.kind==='seat'?w:{id:w.id,kind:w.kind,at:new Date(next)});
    }

    if (maxParticipants !== undefined) event.maxParticipants = seatsLimit(maxParticipants);
    const latLng = cleanLatLng(coordinates);
    if (latLng) {
      const [lat, lng] = latLng;
      event.location = {
        type: 'Point',
        coordinates: [lng, lat]
      };
    }
    if (latLng || cleanLocation || !event.cityId) {
      const curLat = event.location?.coordinates?.[1];
      const curLng = event.location?.coordinates?.[0];
      if (Number.isFinite(curLat) && Number.isFinite(curLng)) {
        const updatedCity = detectEventCityForSave(curLat, curLng, event.locationName, host);
        event.cityId = updatedCity.cityId;
        event.cityName = updatedCity.cityName;
      }
    }

    const timeChanged = event.dateTime.getTime() !== oldTime;
    const placeChanged = event.locationName !== oldPlace;
    if (timeChanged) {
      // Новое время — напоминания нужно отправить заново
      event.reminderDaySentAt = undefined;
      event.reminderHourSentAt = undefined;
    }

    // Тексты изменились — проверяем на митинги и политику (без изменений не дёргаем модератора повторно)
    const newTexts = textsOf();
    const stop = newTexts.join('\n') !== oldTexts ? checkStopWords(...newTexts) : null;
    if (stop?.level === 'ban') event.isActive = false;

    await event.save();
    const chatExpiry = meetupChatExpiresAt(event);
    if (chatExpiry.getTime() !== oldChatExpiry.getTime()) {
      await MeetupMessage.updateMany({ eventId: event._id, expiresAt: oldChatExpiry }, { $set: { expiresAt: chatExpiry } })
        .catch(() => console.warn('Не получилось обновить срок хранения переписки по сходке'));
    }

    if (stop) {
      await reportStopWords(stop, 'eventEdit', tgUser.id, newTexts, String(event._id));
      if (stop.level === 'ban') return res.status(403).json({ error: BANNED_ERROR });
    }

    if (timeChanged || placeChanged) {
      const changes = [
        timeChanged ? `🕒 Новое время: <b>${formatWhen(event.dateTime)}</b>` : '',
        placeChanged ? `📍 Новое место: <b>${escapeHtml(event.locationName)}</b>` : ''
      ].filter(Boolean).join('\n');
      notifyParticipants(event, `✏️ <b>Сходка изменилась</b>\n\n${changes}\n\n${eventSummaryHtml(event)}`, tgUser.id);
      if (timeChanged) {
        notifyTimeRequestersOnReschedule(event).catch((err) => console.warn('⚠️ Уведомление о переносе времени:', err?.message || err));
      }
    }

    res.json(formatEvent(event, tgUser.id));
  } catch (err: any) {
    res.status(500).json({ error: 'Ошибка обновления события' });
  }
};

app.put('/api/events/:id', telegramAuthMiddleware as any, handleUpdateEventLogic);
app.post('/api/events/:id/update', telegramAuthMiddleware as any, handleUpdateEventLogic);

// Удаление события автором
const handleDeleteEventLogic = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const tgUser = req.telegramUser!;
    const eventId = getParamId(req.params.id);

    let event = null;
    if (mongoose.Types.ObjectId.isValid(eventId)) {
      event = await Event.findById(eventId);
    }
    if (!event) {
      event = await Event.findOne({ _id: eventId });
    }

    if (!event) {
      return res.status(404).json({ error: 'Событие не найдено' });
    }

    const byModerator = Number(event.creator.telegramId) !== Number(tgUser.id);
    if (byModerator && !isAdmin(tgUser.id)) {
      return res.status(403).json({ error: 'Только создатель может удалить сходку' });
    }

    await logEventExit(event, 'deleted', tgUser.id);
    await Event.findByIdAndDelete(event._id);
    await MeetupMessage.deleteMany({ eventId: event._id })
      .catch(() => console.warn('Переписка удалённой сходки будет очищена по сроку хранения'));

    // Удалил модератор — организатору его текст, почему (а не «сходка отменена»)
    if (byModerator) {
      const reason = cleanText(req.body?.reason, 800);
      sendTelegramMessage(
        event.creator.telegramId,
        `🗑 <b>Модератор удалил твою сходку</b>\n\n«${escapeHtml(event.title)}», ${formatWhen(event.dateTime)}.${reason ? `\n\n${escapeHtml(reason)}` : ''}`
      );
    }

    // Предупреждаем участников, если сходка ещё не прошла
    if (event.dateTime.getTime() > Date.now()) {
      for (const p of event.participants) {
        if (p.telegramId === tgUser.id || p.telegramId === event.creator.telegramId) continue;
        sendTelegramMessage(
          p.telegramId,
          `😔 <b>Сходка отменена</b>\n\n«${escapeHtml(event.title)}», ${formatWhen(event.dateTime)}.\n\nЗагляни в приложение, там есть другие встречи.`,
          'Найти другую сходку',
          '?tab=events'
        );
      }
    }

    res.json({ success: true, message: 'Событие успешно удалено' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка удаления события' });
  }
};

app.delete('/api/events/:id', telegramAuthMiddleware as any, handleDeleteEventLogic);
app.post('/api/events/:id/delete', telegramAuthMiddleware as any, handleDeleteEventLogic);

// ==========================================
// 6. РОУТ СИДИРОВАНИЯ (10 ТЕСТОВЫХ АНКЕТ В МИНСКЕ)
// ==========================================
app.get('/api/users/seed', async (_req: Request, res: Response) => {
  // Тестовые анкеты только для разработки: на рабочем сервере адрес закрыт
  if (process.env.ALLOW_SEED !== 'true') return res.sendStatus(404);
  try {
    const seedProfiles = [
      {
        telegramId: 90000001,
        firstName: 'Дарья',
        username: 'daria_minsk',
        age: 23,
        gender: 'female',
        goal: 'cafe_bar',
        areaName: 'Осмоловка',
        bio: 'Люблю архитектуру старой Осмоловки, фильтр-кофе в «Зерне» и неспешные разговоры об искусстве.',
        avatarUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5612, 53.9115]
      },
      {
        telegramId: 90000002,
        firstName: 'Максим',
        username: 'max_oktyabr',
        age: 27,
        gender: 'male',
        goal: 'walk',
        areaName: 'Октябрьская',
        bio: 'Гуляю по Октябрьской вдоль граффити и Свислочи. Инженер, слушаю инди-рок, ценю честное общение.',
        avatarUrl: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5740, 53.8905]
      },
      {
        telegramId: 90000003,
        firstName: 'Алёна',
        username: 'alena_art',
        age: 31,
        gender: 'female',
        goal: 'expo_cinema',
        areaName: 'Немига / Центр',
        bio: 'Дизайнер интерьеров. Ищу компанию на выставки в Национальный музей или арт-хаус в кино.',
        avatarUrl: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5520, 53.9045]
      },
      {
        telegramId: 90000004,
        firstName: 'Андрей',
        username: 'andrei_borovaya',
        age: 35,
        gender: 'male',
        goal: 'trip_outdoors',
        areaName: 'Новая Боровая',
        bio: 'Катаюсь на гравийнике, люблю вылазки к Минскому морю или Цнянке на закате. За душевные разговоры.',
        avatarUrl: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.6750, 53.9550]
      },
      {
        telegramId: 90000005,
        firstName: 'Полина',
        username: 'polly_uruchye',
        age: 20,
        gender: 'female',
        goal: 'walk',
        areaName: 'Уручье',
        bio: 'Студентка. Часто гуляю в Музее валунов в Уручье с термосом чая и скетчбуком. Рада спокойной компании!',
        avatarUrl: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.6880, 53.9450]
      },
      {
        telegramId: 90000006,
        firstName: 'Дмитрий',
        username: 'dzmitry_chelyusk',
        age: 44,
        gender: 'male',
        goal: 'cafe_bar',
        areaName: 'Парк Челюскинцев',
        bio: 'Преподаватель истории. Люблю тихие аллеи ботанического сада, букинистику и хороший эспрессо.',
        avatarUrl: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.6150, 53.9240]
      },
      {
        telegramId: 90000007,
        firstName: 'Светлана',
        username: 'sveta_pobeda',
        age: 52,
        gender: 'female',
        goal: 'walk',
        areaName: 'Площадь Победы',
        bio: 'Люблю архитектуру сталинского ампира, парк Горького и пешие прогулки 10 000 шагов по Свислочи.',
        avatarUrl: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5750, 53.9085]
      },
      {
        telegramId: 90000008,
        firstName: 'Илья',
        username: 'ilya_zyba',
        age: 26,
        gender: 'male',
        goal: 'cafe_bar',
        areaName: 'Зыбицкая',
        bio: 'Frontend-разработчик. По вечерам не против выпить чай в Верхнем городе или поиграть в настолки.',
        avatarUrl: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5580, 53.9055]
      },
      {
        telegramId: 90000009,
        firstName: 'Ольга',
        username: 'olga_komarovka',
        age: 38,
        gender: 'female',
        goal: 'expo_cinema',
        areaName: 'Комаровка',
        bio: 'Флорист. Обожаю субботние походы за ягодами на Комаровку, пленочную фотографию и выставки.',
        avatarUrl: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.5800, 53.9190]
      },
      {
        telegramId: 90000010,
        firstName: 'Евгений',
        username: 'evgeny_vostok',
        age: 29,
        gender: 'male',
        goal: 'walk',
        areaName: 'Восток / Маяк Минска',
        bio: 'Люблю вечерние прогулки у Национальной библиотеки и Дана Молл, пью раф, играю в настольные игры.',
        avatarUrl: 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?auto=format&fit=crop&w=400&q=80',
        exactCoords: [27.6530, 53.9335]
      }
    ];

    for (const item of seedProfiles) {
      const [lng, lat] = item.exactCoords;
      const fuzzyCoords = obfuscateCoordinates(lng, lat);

      await User.findOneAndUpdate(
        { telegramId: item.telegramId },
        {
          $set: {
            telegramId: item.telegramId,
            username: item.username,
            firstName: item.firstName,
            age: item.age,
            gender: item.gender,
            preferredGender: 'all',
            preferredAgeRange: { min: 18, max: 99 },
            goal: item.goal,
            bio: item.bio,
            avatarUrl: item.avatarUrl,
            areaName: item.areaName,
            isTourist: false,
            hasAgreedToRules: true,
            profileCompleted: true,
            isProfileActive: true,
            blockedUsers: [],
            locationExact: { type: 'Point', coordinates: [lng, lat] },
            locationFuzzy: { type: 'Point', coordinates: fuzzyCoords },
            lastActiveAt: new Date()
          }
        },
        { upsert: true, new: true }
      );
    }

    res.json({
      success: true,
      count: seedProfiles.length,
      message: `Успешно загружено ${seedProfiles.length} тестовых анкет в Минске!`
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Ошибка сидирования' });
  }
});

// Проверка, что сервер жив (для «будильника», который не даёт серверу уснуть)
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, contactPreview: false, contactEnabled: contactEnabled(), legalVersion: LEGAL_VERSION, release: process.env.RENDER_GIT_COMMIT?.slice(0, 12), questionnaireVersion: QUESTIONNAIRE_VERSION, analyticsSchema: 3, invitationMetricsVersion: 1, analyticsReady: analyticsConfigured(), meetupExperienceSchema: 1, participantProtectionSchema: 1, meetupChatSchema: 1, directChatOpeningHint: 1, returnTestVersion: 1, liveStatusModerationVersion: 1, peopleFeedRankingVersion: 1, smartInviteVersion: 1, belarusCitiesVersion: 1, meetupHelpVersion: 1, wishWindowCountsVersion: 1, time: new Date().toISOString() });
});

// Product analytics: authenticated, allowlisted, and opt-in through the current privacy notice.
setupAnalyticsRoutes(app);
setupPlusRoutes(app);

// Новости проекта
setupNewsRoutes(app);
setupAnnouncements(app);
setupFundRoutes(app);
setupDonationSupportRoutes(app);
setupHostRoutes(app);
setupPollRoutes(app);
setupMeetupSurveyRoutes(app);
setupSerialRoutes(app);
registerIskraRoutes(app, telegramAuthMiddleware as any, rateLimit({ name: 'советы Искры', windowMs: 60 * 1000, max: 20 }));

// Предложение нового места в раздел «Скидки для своих» — уходит админам в Telegram-бот
app.post(
  '/api/partners/suggest',
  telegramAuthMiddleware as any,
  rateLimit({ name: 'предложение места со скидкой', windowMs: 10 * 60 * 1000, max: 5 }),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const tgUser = req.telegramUser!;
      const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim();
      if (text.length < 3) return res.status(400).json({ error: 'Напиши хотя бы название места' });
      if (text.length > 500) return res.status(400).json({ error: 'Слишком длинное сообщение (до 500 символов)' });

      const user = await User.findOne({ telegramId: tgUser.id }).select('firstName username').lean();
      const sender = userMentionHtml({
        telegramId: tgUser.id,
        firstName: user?.firstName || tgUser.first_name || 'Пользователь',
        username: user?.username || tgUser.username
      });
      const html = `🎁 <b>Предложение места в «Скидки для своих»</b>\nОт: ${sender}\n\n${escapeHtml(text)}`;
      await Promise.all(adminIds().map((id) => sendTelegramMessage(id, html).catch(() => {})));
      res.json({ ok: true });
    } catch (err) {
      console.error('Ошибка /api/partners/suggest:', err);
      res.status(500).json({ error: 'Не получилось отправить предложение' });
    }
  }
);

// Жалобы и модерация
setupModerationRoutes(app);

// Места по вайбу
setupPlacesRoutes(app);

// Шаблоны сходок и воронка формы
setupEventTemplateRoutes(app);
setupMeetupMetricsRoutes(app);
setupInvitationMetrics(app);

// Фото сходок и анкет (хранятся в Telegram)
setupPhotoRoutes(app);

// «Хочу сходить»
setupWishRoutes(app);
setupAnyaWeeklyPlanRoutes(app);

// «👯 Пойдём на сходку вместе»: позвать знакомого из «На связи»
setupBuddyRoutes(app, formatEvent);
setupEventLeaveRoutes(app, formatEvent);
setupMeetupChatRoutes(app);
setupDirectChatRoutes(app);

// Удаление аккаунта
setupAccountRoutes(app);

// Люди предлагают места
setupPlaceSuggestionRoutes(app);
setupAvatarRoutes(app);
app.get('/api/users/:telegramId/telegram-photo/:version', serveTelegramPhoto);
setupProposalRoutes(app);

// Афиша города из Telegram-каналов
setupAfishaRoutes(app);

// Мини-игры: «Крестики-Нолики» со случайным игроком или знакомым
setupGameScoreRoutes(app); // раньше /api/games/:id, иначе «summary» примут за номер партии
setupGameRoutes(app);
setupSeaRoutes(app); // «Морской бой»
setupDrawRoutes(app); // «Нарисуй!» (сломанный телефон с рисунками)
setupHelloRoutes(app); // «✍️ Что написать» после жребия «кто пишет первым»
setupNearbyRoutes(app); // «Сходки рядом»: настройки из анкеты и отметка «открыл приглашение»
setupAnyaPlasterRoutes(app, telegramAuthMiddleware as any); // Пластырь от Ани, цветные закладки, интервью на значок с крылом

// Telegram-бот (/start с кнопкой открытия приложения)
setupTelegramBot(app);

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`🚀 YesMinsk API запущен на порту ${PORT}`);
  registerTelegramWebhook();
  startReminderLoop();
  startDigestLoop();
  startWaveDigestLoop();
  startQuietSortLoop();
  startFeedbackLoop();
  startDonationSupportLoop();
  startWishLoop();
  startAnyaWeeklyNotifyLoop();
  startMeetupHelp();
  ensureHostStats();
  startBuddyLoop();
  startHelloLoop();
  startRecruitLoop();
  startNearbyLoop();
  startHostFollowLoop();
  startSmartGatherLoop();
  startWeeklySeriesLoop();
  startNudgeLoop();
  startProposalLoop();
  startAfishaLoop();
  startGameStatsLoop();
  startSeaStatsLoop();
});
