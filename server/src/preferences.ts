/**
 * «С кем хочу общаться» из анкеты: пол и возраст компании.
 * Везде, где показываем людей друг другу (лента, «Тоже хотят», приглашения, 👋), уважаем настройки того, кого показываем
 */

// Раньше анкета по умолчанию сохраняла «возраст компании 18–45» — такие значения считаем «не указано»
export const LEGACY_DEFAULT_AGE = { min: 18, max: 45 };

// Проверяем наличие главного фото. В снимке игрового поиска хранится только признак.
const stub = /images\.unsplash\.com|no-photo\.svg|favicon\.svg|dicebear|^\s*$/i;
export const hasVisiblePhoto = (u?: {avatarUrl?: string; hasProfilePhoto?: boolean; photosHidden?: boolean}) =>
  !u?.photosHidden && (u?.hasProfilePhoto ?? (typeof u?.avatarUrl === 'string' && !stub.test(u.avatarUrl)));
const photoQuery = { avatarUrl: { $type: 'string', $not: stub }, photosHidden: { $ne: true } };

/**
 * «Только с теми, у кого есть фото» работает в обе стороны: такого человека не видят люди без главного фото,
 * а он сам не видит их. Поэтому в условия «их предпочтения допускают меня» входят и мои настройки фото
 */
const photoRules = (me: any): any[] => [
  ...(hasVisiblePhoto(me) ? [] : [{ photoOnly: { $ne: true } }]),
  ...(me?.photoOnly ? [photoQuery] : [])
];

/**
 * Условия «их предпочтения допускают меня» — для запроса в Mongo
 */
export function theirPreferencesAllow(me: any): any[] {
  const myGender = me?.gender;
  const myAge = Number(me?.age) || 25;
  return [
    {
      preferredGender:
        myGender === 'male' ? { $in: ['all', 'male', null] } : myGender === 'female' ? { $in: ['all', 'female', null] } : { $in: ['all', null] }
    },
    {
      $or: [
        { preferredAgeRange: { $exists: false } },
        { 'preferredAgeRange.min': LEGACY_DEFAULT_AGE.min, 'preferredAgeRange.max': LEGACY_DEFAULT_AGE.max },
        { 'preferredAgeRange.min': { $lte: myAge }, 'preferredAgeRange.max': { $gte: myAge } }
      ]
    },
    ...photoRules(me)
  ];
}

/**
 * То же для уже загруженной анкеты: допускают ли настройки them меня (и фото-настройки обоих)
 */
export function preferencesAllow(them: any, me: any): boolean {
  if (them?.photoOnly && !hasVisiblePhoto(me)) return false;
  if (me?.photoOnly && !hasVisiblePhoto(them)) return false;
  const pg = them?.preferredGender;
  if (pg && pg !== 'all' && pg !== me?.gender) return false;
  const range = them?.preferredAgeRange;
  if (!range || (range.min === LEGACY_DEFAULT_AGE.min && range.max === LEGACY_DEFAULT_AGE.max)) return true;
  const myAge = Number(me?.age) || 25;
  return myAge >= range.min && myAge <= range.max;
}

const AGE_BUCKETS: Record<string, [number, number]> = { '18-25': [0, 25], '26-35': [26, 35], '36-50': [36, 50], '50+': [51, 200] };

// Только мои условия поиска. Ограничения человека, которого показываем, остаются в theirPreferencesAllow.
// При myPrefs=1 отсутствие поля означает «из анкеты», а all явно снимает ограничение.
export function searchPreferenceRules(q: { gender?: unknown; ages?: unknown; myPrefs?: unknown },
  me?: { preferredGender?: string; preferredAgeRange?: { min: number; max: number } } | null): Record<string, unknown>[] {
  const rules: Record<string, unknown>[] = [];
  const profile = q.myPrefs === '1' ? me : null;
  const gender = q.gender === 'male' || q.gender === 'female' || q.gender === 'all' ? q.gender : profile?.preferredGender;
  if (gender === 'male' || gender === 'female') rules.push({ gender });

  const ages = typeof q.ages === 'string' ? q.ages.split(',').filter(id => Object.hasOwn(AGE_BUCKETS, id)) : [];
  const range = profile?.preferredAgeRange;
  if (ages.length) {
    rules.push({ $or: ages.map(id => ({ age: { $gte: AGE_BUCKETS[id][0], $lte: AGE_BUCKETS[id][1] } })) });
  } else if (q.ages !== 'all' && range && !(range.min === 18 && (range.max === LEGACY_DEFAULT_AGE.max || range.max === 99))) {
    rules.push({ age: { $gte: range.min, $lte: range.max } });
  }
  return rules;
}
