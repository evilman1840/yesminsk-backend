import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { Schema, model } from 'mongoose';
import { z } from 'zod';

/**
 * Единый ИИ-движок Ани (НЕ)Сводника:
 * 1) Основная модель: Gemini 4 Carbon (покрывается ежемесячным бонусом Google AI Ultra $40/мес).
 *    - Фиксированный thinkingLevel: "LOW" (быстрый отклик, минимум лишних thinking-токенов и стабильный префикс кэша).
 *    - Автоматический Implicit Context Caching со скидкой 95% на входные токены (срабатывает от 4 096 токенов статического префикса).
 * 2) Автоматическая страховка: Claude Sonnet 5.5 -> Claude Haiku 5.5, если Gemini временно недоступен.
 * 3) Суточный учёт токенов, попаданий в кэш и расчётной стоимости в долларах для команды /stats в боте.
 */

export const GEMINI_PRIMARY_MODEL = process.env.ANYA_GEMINI_MODEL || 'gemini-4-carbon';
export const CLAUDE_SONNET_MODEL = process.env.ISKRA_MODEL || 'claude-sonnet-5-5';
export const CLAUDE_HAIKU_MODEL = 'claude-haiku-5-5';

export type AnyaAiFeature = 'map_tip' | 'chat_opening' | 'chat_followup' | 'threads_post';

interface IAnyaAiDailyStat {
  day: string; // YYYY-MM-DD (UTC)
  geminiCalls: number;
  claudeCalls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  geminiUsdMicros: number; // 1 USD = 1_000_000 micros
  claudeUsdMicros: number;
  expiresAt: Date;
}

const anyaAiStatSchema = new Schema<IAnyaAiDailyStat>(
  {
    day: { type: String, required: true, unique: true, index: true },
    geminiCalls: { type: Number, default: 0 },
    claudeCalls: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    cachedTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    thinkingTokens: { type: Number, default: 0 },
    geminiUsdMicros: { type: Number, default: 0 },
    claudeUsdMicros: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: false }
);

anyaAiStatSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AnyaAiDailyStat = model<IAnyaAiDailyStat>('AnyaAiDailyStat', anyaAiStatSchema);

const utcDayKey = (d = new Date()) => d.toISOString().slice(0, 10);

function recordUsageAsync(params: {
  provider: 'gemini' | 'claude';
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  thinkingTokens?: number;
  usdMicros: number;
}) {
  const now = new Date();
  const day = utcDayKey(now);
  const expiresAt = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  void AnyaAiDailyStat.updateOne(
    { day },
    {
      $inc: {
        geminiCalls: params.provider === 'gemini' ? 1 : 0,
        claudeCalls: params.provider === 'claude' ? 1 : 0,
        inputTokens: Math.max(0, Math.round(params.inputTokens)),
        cachedTokens: Math.max(0, Math.round(params.cachedTokens)),
        outputTokens: Math.max(0, Math.round(params.outputTokens)),
        thinkingTokens: Math.max(0, Math.round(params.thinkingTokens || 0)),
        geminiUsdMicros: params.provider === 'gemini' ? Math.max(0, Math.round(params.usdMicros)) : 0,
        claudeUsdMicros: params.provider === 'claude' ? Math.max(0, Math.round(params.usdMicros)) : 0
      },
      $setOnInsert: { expiresAt }
    },
    { upsert: true }
  ).catch(() => {});
}

export async function anyaAiCostStatsLines(): Promise<string[]> {
  const since = utcDayKey(new Date(Date.now() - 6 * 24 * 60 * 60 * 1000));
  const today = utcDayKey();
  const rows = await AnyaAiDailyStat.find({ day: { $gte: since } }).lean();
  if (!rows.length) return [];

  const sum = (list: IAnyaAiDailyStat[]) =>
    list.reduce(
      (acc, r) => ({
        geminiCalls: acc.geminiCalls + (r.geminiCalls || 0),
        claudeCalls: acc.claudeCalls + (r.claudeCalls || 0),
        inputTokens: acc.inputTokens + (r.inputTokens || 0),
        cachedTokens: acc.cachedTokens + (r.cachedTokens || 0),
        geminiUsd: acc.geminiUsd + (r.geminiUsdMicros || 0) / 1_000_000,
        claudeUsd: acc.claudeUsd + (r.claudeUsdMicros || 0) / 1_000_000
      }),
      { geminiCalls: 0, claudeCalls: 0, inputTokens: 0, cachedTokens: 0, geminiUsd: 0, claudeUsd: 0 }
    );

  const todayRow = sum(rows.filter((r) => r.day === today));
  const weekRow = sum(rows);
  const cachePct =
    weekRow.inputTokens > 0 ? Math.round((weekRow.cachedTokens / weekRow.inputTokens) * 100) : 0;
  const fmtUsd = (v: number) => `$${v.toFixed(2)}`;

  return [
    `🤖 ИИ Ани (сегодня / 7 дн., UTC): Gemini ${fmtUsd(todayRow.geminiUsd)} / ${fmtUsd(weekRow.geminiUsd)} (${todayRow.geminiCalls} / ${weekRow.geminiCalls} выз., кэш ${cachePct}%, из бонуса Ultra $40/мес) · Claude ${fmtUsd(todayRow.claudeUsd)} / ${fmtUsd(weekRow.claudeUsd)} (${todayRow.claudeCalls} / ${weekRow.claudeCalls} выз.)`
  ];
}

/**
 * Компактный концентрат живого белорусского стиля и географии ГУЛЯЙ! (~280 токенов без воды):
 * даёт Gemini 4 Carbon 100% контекста по областным и малым городам Беларуси, анти-штампам и границам,
 * не раздувая входные токены на каждом запросе.
 */
export const ANYA_BELARUS_PLAYBOOK = `ПАМЯТКА БЕЛОРУССКОГО КОНТЕКСТА И СТИЛЯ АНИ (ГУЛЯЙ!, 18+):
- Основа ГУЛЯЙ! - живая дружба, компании на прогулки/кофе/настолки и бережные знакомства по всей Беларуси (автор проекта - Миша Спасатель 🤗). Никогда не пиши «без дейтинга»: отметки «❤️ Серьёзные отношения» и «🔥 Без обязательств» видны только взаимно; если их нет - держи тёплый дружеский тон без намёков на свидания.
- Живой русский язык как в переписке близких друзей в Телеграме: считывается за 2 секунды, строго без длинных тире («—» и «–» заменяй на « - » или запятую) и без родовых окончаний о пользователе (никаких «сам/сама», «один/одна», «первым/первой», «пришёл/пришла» -> пиши «без компании», «сделать первый шаг», «тебе ближе», «выбраться»). О себе (Ане) говори в женском роде.
- Анти-штампы (строго запрещены): «выйти из зоны комфорта», «близкие по духу», «единомышленники», «вайб», «смол-ток», «коннект», «комьюнити», «магия момента», «вид с открытки», «режим невидимки».
- География Беларуси: скидки 10-50% на карте есть ТОЛЬКО в Минске (hasLocalDiscounts / isBothMinsk === true), вне Минска никогда не обещай скидки! Уважай реальный город человека и его живые ориентиры: Минск (Свислочь, Осмоловка, Немига, Троицкое, Октябрьская, парки), Гродно (пешеходная Советская, парк Жилибера, Неман), Брест (Советская с фонарщиком, бульвар Гоголя, Мухавец), Гомель (парк Паскевичей, набережная Сожа), Витебск (Суворова, Двина, Ратуша), Могилёв (Ленинская, площадь Звёзд, Подниколье), Пинск, Лида, Барановичи, Бобруйск, Полоцк, Мозырь, Борисов, Солигорск и малые города (уютный центр, парк, набережная, любимая местная кофейня).
- Всегда цепляйся за 1-2 конкретные живые детали из анкет, био или желаний «Хочу» (конкретная настолка, напиток, питомец, маршрут), а не перечисляй общие категории списком.`;

let anthropicClient: Anthropic | null = null;
const getAnthropicClient = () =>
  (anthropicClient ||= new Anthropic({ timeout: 11_000, maxRetries: 0 }));

function stripUnsupportedJsonSchemaKeys(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripUnsupportedJsonSchemaKeys);
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'additionalProperties' || k === '$schema') continue;
      out[k] = stripUnsupportedJsonSchemaKeys(v);
    }
    return out;
  }
  return node;
}

export function compactJsonPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(compactJsonPayload);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = compactJsonPayload(v);
    }
    return out;
  }
  return value;
}

async function callGeminiStructured<T>(params: {
  feature: AnyaAiFeature;
  systemPrompt: string;
  userJson: string;
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  timeoutMs: number;
}): Promise<T | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const modelName = GEMINI_PRIMARY_MODEL;
  const rawFormat = zodOutputFormat(params.schema as any) as any;
  const jsonSchema = stripUnsupportedJsonSchemaKeys(rawFormat?.schema || {});
  const fullSystemText = `${ANYA_BELARUS_PLAYBOOK}\n\n---\n\nИНСТРУКЦИЯ ТЕКУЩЕЙ ЗАДАЧИ:\n${params.systemPrompt}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'content-type': 'application/json'
      },
      signal: AbortSignal.timeout(params.timeoutMs),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: fullSystemText }] },
        contents: [{ role: 'user', parts: [{ text: params.userJson }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: jsonSchema,
          // Запас под внутренние thinking-токены Gemini 4 Carbon при thinkingLevel="LOW"
          maxOutputTokens: Math.max(params.maxOutputTokens + 1024, 1400),
          thinkingConfig: { thinkingLevel: 'LOW' }
        }
      })
    }
  );

  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(body?.error?.message || `Gemini HTTP ${res.status}`);
  }

  const usage = body?.usageMetadata || {};
  const promptTokens = Number(usage.promptTokenCount || 0);
  const cachedTokens = Number(usage.cachedContentTokenCount || 0);
  const candidateTokens = Number(usage.candidatesTokenCount || 0);
  const thoughtTokens = Number(usage.thoughtsTokenCount || 0);
  const uncachedInput = Math.max(0, promptTokens - cachedTokens);

  // Расценки Gemini 4 Carbon: $2.00/1M вход, $0.10/1M кэш (скидка 95%), $10.00/1M выход + thinking
  const usdMicros =
    uncachedInput * 2.0 +
    cachedTokens * 0.1 +
    (candidateTokens + thoughtTokens) * 10.0;

  recordUsageAsync({
    provider: 'gemini',
    inputTokens: promptTokens,
    cachedTokens,
    outputTokens: candidateTokens,
    thinkingTokens: thoughtTokens,
    usdMicros
  });

  const parts: any[] = body?.candidates?.[0]?.content?.parts || [];
  const textPart = parts.find((p) => typeof p?.text === 'string' && !p?.thought)?.text || '';
  if (!textPart) return null;

  const parsedJson = JSON.parse(textPart);
  const checked = params.schema.safeParse(parsedJson);
  if (!checked.success) {
    console.warn(`[anyaAi:${params.feature}] Gemini schema mismatch:`, checked.error.issues[0]?.message);
    return null;
  }
  return checked.data;
}

async function callClaudeStructured<T>(params: {
  feature: AnyaAiFeature;
  systemPrompt: string;
  userJson: string;
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  preferHaikuOnly?: boolean;
}): Promise<T | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;

  const models = params.preferHaikuOnly
    ? [CLAUDE_HAIKU_MODEL]
    : [CLAUDE_SONNET_MODEL, CLAUDE_HAIKU_MODEL];

  for (const modelName of models) {
    try {
      const response = await getAnthropicClient().messages.parse({
        model: modelName,
        max_tokens: params.maxOutputTokens,
        output_config: { effort: 'low', format: zodOutputFormat(params.schema as any) },
        system: [
          {
            type: 'text',
            text: params.systemPrompt,
            cache_control: { type: 'ephemeral' }
          }
        ],
        messages: [{ role: 'user', content: params.userJson }]
      });

      const u: any = response.usage || {};
      const uncachedIn = Number(u.input_tokens || 0);
      const cacheWrite = Number(u.cache_creation_input_tokens || 0);
      const cacheRead = Number(u.cache_read_input_tokens || 0);
      const outTokens = Number(u.output_tokens || 0);
      const isHaiku = modelName.includes('haiku');

      const usdMicros = isHaiku
        ? uncachedIn * 1.0 + cacheWrite * 1.25 + cacheRead * 0.1 + outTokens * 5.0
        : uncachedIn * 3.0 + cacheWrite * 3.75 + cacheRead * 0.3 + outTokens * 15.0;

      recordUsageAsync({
        provider: 'claude',
        inputTokens: uncachedIn + cacheWrite + cacheRead,
        cachedTokens: cacheRead,
        outputTokens: outTokens,
        usdMicros
      });

      if (response.parsed_output) {
        return response.parsed_output as T;
      }
      return null;
    } catch (err: any) {
      console.warn(`[anyaAi:${params.feature}] Claude ${modelName} error:`, err?.message || err);
    }
  }
  return null;
}

export function hasAnyAnyaAiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

/**
 * Главная точка вызова ИИ Ани:
 * Сначала Gemini 4 Carbon (по бесплатным кредитам Ultra с 95%-м кэшем),
 * при любой сетевой ошибке или отсутствии ключа - бесшовная страховка через Claude.
 */
export async function generateAnyaStructured<T>(params: {
  feature: AnyaAiFeature;
  systemPrompt: string;
  payload: unknown;
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  timeoutMs?: number;
  claudeHaikuFallbackOnly?: boolean;
}): Promise<{ data: T; provider: 'gemini' | 'claude' } | null> {
  const userJson = JSON.stringify(compactJsonPayload(params.payload));

  if (process.env.GEMINI_API_KEY) {
    try {
      const geminiOut = await callGeminiStructured({
        feature: params.feature,
        systemPrompt: params.systemPrompt,
        userJson,
        schema: params.schema,
        maxOutputTokens: params.maxOutputTokens,
        timeoutMs: params.timeoutMs ?? 15_000
      });
      if (geminiOut) {
        return { data: geminiOut, provider: 'gemini' };
      }
    } catch (err: any) {
      console.warn(`[anyaAi:${params.feature}] Gemini (${GEMINI_PRIMARY_MODEL}) error, falling back to Claude:`, err?.message || err);
    }
  }

  const claudeOut = await callClaudeStructured({
    feature: params.feature,
    systemPrompt: params.systemPrompt,
    userJson,
    schema: params.schema,
    maxOutputTokens: params.maxOutputTokens,
    preferHaikuOnly: params.claudeHaikuFallbackOnly
  });
  if (claudeOut) {
    return { data: claudeOut, provider: 'claude' };
  }
  return null;
}
