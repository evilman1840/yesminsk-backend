import { tipLines } from './tipStats';
import { Schema, model } from 'mongoose';
import type Anthropic from '@anthropic-ai/sdk';
import { parseMessage } from '@anthropic-ai/sdk/lib/parser';
import type { AnyaAiFeature } from './anyaPrivacy';

export type UsageFeature = AnyaAiFeature | 'map_more' | 'map_reopen' | 'map_refresh' | 'threads_curator' | 'live_status';
const labels: Record<UsageFeature, string> = {
  map_tip: 'Совет на карте', map_refresh: 'Обновление без метки', map_more: 'Кнопка «Ещё совет»', map_reopen: 'Повторное открытие', threads_post: 'Пост для Threads',
  chat_opening: 'Начало чата', chat_followup: 'Продолжение чата',
  anya_plaster: 'Интервью', anya_plaster_ask: 'Вопрос Ане',
  threads_curator: 'Разбор Threads', live_status: 'Проверка статуса'
};

// USD per million tokens, Standard, text only. Keep the date in the key on repricing.
// https://aistudio.google.com/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
const revision = '2026-12-28';
const rates = new Map<string, readonly [number, number, number, number]>([
  // input, output (including thinking), cache read, 5-minute cache write
  ['gemini-4-carbon', [4, 20, .2, 0]],
  ['gemini-4-neon', [3, 15, .15, 0]],
  ['gemini-4-hydrogen', [1.5, 7.5, .075, 0]],
  ['claude-sonnet-5-5', [2, 10, .1, 2.5]],
  ['claude-haiku-5-5', [.1, .5, .01, .125]]
]);

type Provider = 'gemini' | 'claude';
type Tokens = { input: number; cached: number; write: number; output: number; thinking: number };
type Attempt = {
  feature: UsageFeature; provider: Provider; model: string; fallback: boolean;
  outcome: 'error' | 'invalid' | 'ok' | 'timeout';
  usage?: Tokens; retries?: number; started: number;
};

export function costNano(modelName: string, t: Tokens): number | undefined {
  const price = rates.get(modelName);
  if (!price) return undefined;
  const [input, output, cached, write] = modelName === 'claude-haiku-5-5' && t.input > 100_000
    ? [.5, 2.5, .05, .625] : price;
  // Integer billionths of a dollar, including fractional microdollars.
  return Math.round(1000 * ((t.input - t.cached - t.write) * input +
    t.cached * cached + t.write * write + (t.output + t.thinking) * output));
}

export function tokens(provider: Provider, u?: Record<string, unknown>): Tokens | undefined {
  if (!u) return;
  if (provider === 'gemini' && u.candidatesTokenCount == null && u.totalTokenCount == null) return;
  const t = provider === 'gemini' ? {
    input: u.promptTokenCount, cached: u.cachedContentTokenCount ?? 0, write: 0,
    output: u.candidatesTokenCount ?? 0, thinking: u.thoughtsTokenCount ?? 0
  } : {
    input: u.input_tokens, cached: u.cache_read_input_tokens ?? 0,
    write: u.cache_creation_input_tokens ?? 0, output: u.output_tokens, thinking: 0
  };
  if (!Object.values(t).every(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)) return;
  const result = t as Tokens;
  if (provider === 'claude') result.input += result.cached + result.write;
  if (result.input < result.cached + result.write) return;
  if (provider === 'gemini' && u.totalTokenCount != null &&
      u.totalTokenCount !== result.input + result.output + result.thinking) return;
  return result;
}

// Separate from the old daily totals: neither model nor feature can be recovered from those.
const daily = new Schema({
  _id: String, day: { type: String, index: true }, feature: String, provider: String,
  modelName: String, tariff: String, revision: String, expiresAt: { type: Date, expires: 0 },
  calls: Number, retries: Number, fallbacks: Number, failures: Number, invalid: Number,
  timeouts: Number, unknown: Number, input: Number, cached: Number, write: Number,
  output: Number, thinking: Number, nano: Number, elapsedMs: Number
}, { versionKey: false });
const Usage = model('AiUsageDaily', daily);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86_400_000;

export function recordAttempt(a: Attempt) {
  const now = Date.now();
  const day = dayOf(now);
  const modelName = rates.has(a.model) ? a.model : 'unknown';
  const nano = a.usage && costNano(modelName, a.usage);
  const retries = a.retries ?? 0;
  const tariff = 'standard';
  const key = [day, a.feature, a.provider, modelName, tariff, revision].join(':');
  void Usage.updateOne({ _id: key }, {
    $setOnInsert: { day, feature: a.feature, provider: a.provider, modelName, tariff,
      revision, expiresAt: new Date(now + 90 * DAY) },
    $inc: {
      ...a.usage, calls: 1 + retries, retries, fallbacks: Number(a.fallback),
      failures: retries + Number(a.outcome === 'error' || a.outcome === 'timeout'),
      invalid: Number(a.outcome === 'invalid'), timeouts: Number(a.outcome === 'timeout'),
      unknown: retries + Number(nano === undefined), nano: nano ?? 0,
      elapsedMs: Math.max(0, now - a.started)
    }
  }, { upsert: true }).catch(() => console.warn('[aiUsage] Не удалось записать расход'));
}

// Same SDK parser as messages.parse, but capture billed usage before JSON validation.
export async function measuredClaude<P extends Anthropic.MessageCreateParamsNonStreaming>(
  client: Anthropic, feature: UsageFeature, params: P, fallback = false
) {
  const a: Attempt = { feature, provider: 'claude', model: params.model,
    fallback, started: Date.now(), outcome: 'error' };
  let requests = 0;
  try {
    const scoped = client.withOptions({ fetch: (url, init) => {
      requests++;
      return fetch(url, init);
    } });
    const message = await scoped.messages.create(params);
    a.usage = tokens('claude', { ...message.usage });
    a.outcome = 'invalid';
    const result = parseMessage(message, params, { logger: console });
    if (result.parsed_output && message.stop_reason !== 'max_tokens' && message.stop_reason !== 'refusal') {
      a.outcome = 'ok';
    }
    return result;
  } catch (error) {
    if (error instanceof Error && error.constructor.name.includes('Timeout')) a.outcome = 'timeout';
    throw error;
  } finally {
    a.retries = Math.max(0, requests - 1);
    recordAttempt(a);
  }
}

const dollars = (nano: number) => '$' + (nano / 1e9).toFixed(nano > 0 && nano < 1000 ? 9 : 6);
export async function aiStats(days: 1 | 7 | 'month' = 7, detail = false): Promise<string[]> {
  const now = Date.now();
  const today = dayOf(now);
  const month = today.slice(0, 7) + '-01';
  const since = days === 'month' ? month : dayOf(now - (days - 1) * DAY);
  const rows = await Usage.find({ day: { $gte: detail ? since : [month, since].sort()[0], $lte: today } }).lean();
  if (!rows.length && !detail) return ['ИИ · за выбранный период новых записей нет. /stats ai'];
  type Entry = (typeof rows)[number];
  const sum = (list: Entry[], key: keyof Entry) => list.reduce((n, r) => n + Number(r[key] || 0), 0);
  const total = (list: Entry[]) => dollars(sum(list, 'nano'));
  const lines = ['🤖 ИИ · оценка до кредитов, UTC · только новый учёт'];
  for (const provider of ['gemini', 'claude']) {
    const list = rows.filter(r => r.provider === provider);
    if (!list.length) continue;
    if (!detail) {
      lines.push(provider + ' сегодня ' + total(list.filter(r => r.day === today)) +
        ' · 7 дн. ' + total(list.filter(r => r.day! >= since)) +
        ' · месяц ' + total(list.filter(r => r.day! >= month)));
      continue;
    }
    lines.push(provider + ' · Standard · ' + since + ' … ' + today + ' · ' + total(list));
    const groups = new Map<string, Entry[]>();
    for (const r of list) {
      const key = labels[r.feature as UsageFeature] + ' · ' + r.modelName;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    for (const [key, group] of [...groups].sort((a,b) => sum(b[1], 'nano') - sum(a[1], 'nano'))) {
      const n = (k: keyof Entry) => sum(group, k);
      lines.push(key + ' ' + total(group) + '\n' +
        'Запросов ' + n('calls') + ', запасных ' + n('fallbacks') + ', автоповторов ' + n('retries') +
        ', ошибок ' + n('failures') + ' (таймаутов ' + n('timeouts') + '), негодных ' + n('invalid') +
        ', без цены ' + n('unknown') + '\nВход ' + n('input') + ' (кэш ' + n('cached') +
        ', запись ' + n('write') + '), выход ' + n('output') + ', рассуждения ' + n('thinking') +
        ', среднее ' + Math.round(n('elapsedMs') / (n('calls') - n('retries'))) + ' мс');
    }
  }
  lines.push('Без цены за период сводки ' + sum(rows, 'unknown') + ' · в суммы не входят. /stats ai 1, /stats ai 7, /stats ai month');
  if (detail) {
    const ordinary = rows.filter(r=>r.feature==='map_tip' && r.provider==='gemini');
    const calls = sum(ordinary,'calls');
    const avg = calls && !sum(ordinary,'unknown') ? sum(ordinary,'nano') / calls : undefined;
    lines.push(...await tipLines(since, today, avg).catch(()=>['Счётчики карты временно недоступны']));
  }
  return lines;
}
