import { approvedPayload, type AnyaAiFeature } from './anyaPrivacy';
export type { AnyaAiFeature } from './anyaPrivacy';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { measuredClaude, recordAttempt, tokens, type UsageFeature } from './aiUsage';
import { z } from 'zod';

export const GEMINI_PRIMARY_MODEL = process.env.ANYA_GEMINI_MODEL || 'gemini-4-carbon';
export const CLAUDE_SONNET_MODEL = process.env.ISKRA_MODEL || 'claude-sonnet-5-5';
export const CLAUDE_HAIKU_MODEL = 'claude-haiku-5-5';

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
  feature: UsageFeature;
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

  const attempt: Parameters<typeof recordAttempt>[0] = {
    provider: 'gemini', feature: params.feature, model: modelName,
    started: Date.now(), fallback: false, outcome: 'error'
  };
  try {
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
          systemInstruction: { parts: [{ text: params.systemPrompt }] },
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

    const body: any = await res.json().catch(error => {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error;
      return null;
    });
    attempt.usage = tokens('gemini', body?.usageMetadata);
    if (!res.ok) throw new Error('Gemini HTTP ' + res.status);
    attempt.outcome = 'invalid';
    const parts: any[] = body?.candidates?.[0]?.content?.parts || [];
    const textPart = parts.find((p) => typeof p?.text === 'string' && !p?.thought)?.text || '';
    if (!textPart) return null;

    const parsedJson = JSON.parse(textPart);
    const checked = params.schema.safeParse(parsedJson);
    if (!checked.success) {
      console.warn(`[anyaAi:${params.feature}] Gemini schema mismatch:`, 'invalid response');
      return null;
    }
    attempt.outcome = 'ok';
    return checked.data;
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) attempt.outcome = 'timeout';
    throw error;
  } finally {
    recordAttempt(attempt);
  }
}

async function callClaudeStructured<T>(params: {
  feature: UsageFeature;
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

  for (const [index, modelName] of models.entries()) {
    try {
      const response = await measuredClaude(getAnthropicClient(), params.feature, {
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
      }, Boolean(process.env.GEMINI_API_KEY) || index > 0);

      if (response.parsed_output) {
        return response.parsed_output as T;
      }
      return null;
    } catch (err: any) {
      console.warn(`[anyaAi:${params.feature}] Claude ${modelName} error:`, 'request failed');
    }
  }
  return null;
}

export function hasAnyAnyaAiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

/**
 * Главная точка вызова ИИ Ани:
 * Сначала Gemini,
 * при любой сетевой ошибке или отсутствии ключа - бесшовная страховка через Claude.
 */
export async function generateAnyaStructured<T>(params: {
  feature: AnyaAiFeature;
  mapRefresh?: 'map_more' | 'map_reopen' | 'map_refresh';
  systemPrompt: string;
  payload: unknown;
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  timeoutMs?: number;
  claudeHaikuFallbackOnly?: boolean;
}): Promise<{ data: T; provider: 'gemini' | 'claude' } | null> {
  const approved = approvedPayload(params.feature, params.payload);
  if (!approved) {
    console.warn('[anyaAi] Blocked unexpected request fields');
    return null;
  }
  // The privacy boundary always validates map_tip, including manual refreshes.
  const feature = params.feature === 'map_tip' && params.mapRefresh ? params.mapRefresh : params.feature;
  const userJson = JSON.stringify(compactJsonPayload(approved));

  if (process.env.GEMINI_API_KEY) {
    try {
      const geminiOut = await callGeminiStructured({
        feature,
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
      console.warn(`[anyaAi:${params.feature}] Gemini (${GEMINI_PRIMARY_MODEL}) error, falling back to Claude:`, 'request failed');
    }
  }

  const claudeOut = await callClaudeStructured({
    feature,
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
