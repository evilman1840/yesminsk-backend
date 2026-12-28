import { Schema, model } from 'mongoose';

const reasons = {
  expired: 'истёк срок', wavesDone: 'приветствия разобраны', visible: 'анкета включена',
  wave: 'новое приветствие', note: 'ждёт записка', event: 'встреча недоступна',
  joined: 'уже на встрече', talked: 'начался диалог', answered: 'ответ на записку'
};
export type StaleReason = keyof typeof reasons;
export type TipTrigger = 'auto' | 'open' | 'more' | 'reopen' | 'legacy' | 'legacyRefresh';
type Outcome = 'hitAI' | 'hitLocal' | 'hitUnknown' | 'shared' | 'local' | 'ai' | 'fallback' | 'error';
export interface TipMetric {
  trigger: TipTrigger;
  outcome: Outcome;
  stale?: StaleReason;
  attempted?: boolean;
  retryFallback?: boolean;
  missing?: boolean;
}

export function tipTrigger(refresh: boolean, via: unknown): TipTrigger {
  if (refresh) return via === 'more' || via === 'reopen' ? via : 'legacyRefresh';
  return via === 'auto' || via === 'open' ? via : 'legacy';
}

// One increment per authenticated handler invocation. Never persist raw query values.
const Stats = model('TipDaily', new Schema({
  _id: String, day: {type: String, index: true}, trigger: String, outcome: String,
  stale: String, count: Number, attempts: Number, retriesAfterFallback: Number, missing: Number,
  expiresAt: {type: Date, expires: 0}
}, {versionKey: false}));

export function recordTip(m: TipMetric) {
  const day = new Date().toISOString().slice(0,10);
  const {trigger, outcome, stale} = m;
  const key = [day, trigger, outcome, stale].join(':');
  void Stats.updateOne({_id:key}, {
    $setOnInsert: {day, trigger, outcome, stale, expiresAt:new Date(Date.now()+90*86400000)},
    $inc: {count:1, missing:Number(!!m.missing), attempts:Number(!!m.attempted), retriesAfterFallback:Number(!!m.retryFallback)}
  }, {upsert:true}).catch(()=>console.warn('[tipStats] Не удалось записать счётчики'));
}

export async function tipLines(since: string, today: string, avgNano?: number): Promise<string[]> {
  const rows = await Stats.find({day:{$gte:since,$lte:today}}).lean();
  if (!rows.length) return ['Карта Ани · пока нет обращений за период'];
  type Row = typeof rows[number];
  const sum = (list: Row[], key: 'count'|'missing'|'attempts'|'retriesAfterFallback' = 'count') =>
    list.reduce((n,r)=>n+(r[key] ?? 0),0);
  const count = (outcome: Outcome) => sum(rows.filter(r=>r.outcome===outcome));
  const hits = count('hitAI') + count('hitLocal') + count('hitUnknown');
  const stale = Object.entries(reasons).map(([key,title])=>{
    const n = sum(rows.filter(r=>r.stale===key));
    return n ? title + ' ' + n : '';
  }).filter(Boolean);
  const triggers: [TipTrigger,string][] = [
    ['auto','Автопроверка'],['open','Открытие'],['more','Кнопка «Ещё совет»'],
    ['reopen','Повторное открытие'],['legacy','Без метки'],['legacyRefresh','Обновление без метки']
  ];
  const estimate = !count('hitAI') ? '$0' : avgNano === undefined ? 'пока нет средней цены' :
    '≈ $' + (count('hitAI') * avgNano / 1e9).toFixed(4);
  return [
    '🗺 Карта Ани · с ' + rows.map(r=>r.day!).sort()[0] + ' по ' + today + ' UTC',
    'Обращений к серверу ' + sum(rows) + ' · из кэша ' + hits + ' (' + Math.round(100*hits/sum(rows)) + '%)',
    'В кэше выдано советов ИИ ' + count('hitAI') + ', готовых фраз ' + count('hitLocal') + ', без метки ' + count('hitUnknown'),
    'Новые ответы ИИ ' + count('ai') + ', готовые фразы ' + count('local') + ', объединено ' + count('shared') +
      ', запасные ответы ' + count('fallback') + ', ошибки ' + count('error'),
    'Обращения / запуски ИИ',
    ...triggers.flatMap(([key,title])=>{
      const list = rows.filter(r=>r.trigger===key);
      return list.length ? [title + ' ' + sum(list) + ' / ' + sum(list,'attempts')] : [];
    }),
    'Без записи (включая удалённые по сроку) ' + sum(rows,'missing'),
    'Устарело ' + sum(rows.filter(r=>!!r.stale)) + (stale.length ? ' · ' + stale.join(', ') : ''),
    'Новых попыток после запасного ответа ' + sum(rows,'retriesAfterFallback'),
    'Оценка экономии кэша ' + estimate + ' · повторы советов ИИ × средняя цена обычного совета Gemini за период.'
  ];
}
