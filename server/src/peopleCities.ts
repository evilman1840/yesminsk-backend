import { findCityBySlug } from './data/belarusCities';

// Принимаем только идентификаторы из справочника, без координат и свободного текста.
export function cityIds(input: unknown, limit: number): string[] | null {
  if (!Array.isArray(input) || input.length > limit) return null;
  const ids = new Set<string>();
  for (const id of input) {
    if (typeof id !== 'string' || findCityBySlug(id)?.slug !== id) return null;
    ids.add(id);
  }
  return [...ids];
}

export function peopleCityFilter(value: unknown) {
  const ids = typeof value === 'string' ? cityIds(value.split(','), 10) : null;
  if (!ids?.length) return null;
  // Старые анкеты Минска могут не иметь cityId.
  return { $or: [
    { cityId: { $in: ids.includes('minsk') ? [...ids, '', null] : ids } },
    { frequentCityIds: { $in: ids } }
  ] };
}

export function visitsCity(user: { frequentCityIds?: string[] }, cityId: string) {
  return user.frequentCityIds?.includes(cityId) === true;
}
