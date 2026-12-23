import type { IEvent } from './models/Event';

type Topic = Pick<IEvent,'category'|'extras'|'templateId'|'customCategory'> & { creator:{telegramId:number} };
const normalized = (s?:string) => s?.trim().toLowerCase();
export function heartTaste(history: Topic[], ev: Topic) {
  const relevant=history.filter(h=>h.category===ev.category && (ev.category!=='other' ||
    Boolean(normalized(ev.customCategory) && normalized(h.customCategory)===normalized(ev.customCategory))));
  const likedHostCount=ev.creator.telegramId>0?history.filter(h=>h.creator.telegramId===ev.creator.telegramId).length:0;
  const sameType=relevant.some(h=>{
    const sport=ev.extras?.sport;
    if(sport) return sport===h.extras?.sport && (sport!=='other' ||
      Boolean(ev.extras?.sportCustom && normalized(ev.extras.sportCustom)===normalized(h.extras?.sportCustom)));
    return Boolean(ev.templateId && ev.templateId!=='custom' && ev.templateId!=='sport' && h.templateId===ev.templateId);
  });
  return {likedCatCount:relevant.length,likedHostCount,sameType};
}
