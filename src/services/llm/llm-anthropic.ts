import 'server-only'

/** Anthropic（Claude）：Messages 缓冲补全。（o-llm 拆分，2026-11-01；见 docs/design/llm.md） */

import { z } from 'zod'
import {
  LLM_TEXT_DEFAULT_MAX_TOKENS,
  AI_PROVIDER_ENDPOINTS,
  ANTHROPIC_API,
} from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { LLM_STRUCTURED_OUTPUT_MODELS } from '@/constants/llm-capability'
import {
  LLM_TEXT_MODELS,
  type LlmTextInput,
  type LlmTextUsage,
  checkTextFinishReason,
  compactUsage,
  fetchLlmTextBuffered,
  getLlmImages,
  parseInlineImage,
  readLlmErrorBody,
  reportUsage,
  serializeLlmRequest,
  textResponseError,
  toLlmTextProviderError,
  toLlmTextRefusalError,
  withImageLabels,
} from '@/services/llm/llm-core'

const AnthropicUsageFieldsSchema = z.object({
  input_tokens: z.number().nullish(),
  output_tokens: z.number().nullish(),
  cache_read_input_tokens: z.number().nullish(),
  cache_creation_input_tokens: z.number().nullish(),
})

/** Claude 的 `input_tokens` 不含缓存读写，三段相加才是整个输入。 */
function toAnthropicUsage(
  usage: z.infer<typeof AnthropicUsageFieldsSchema>,
): LlmTextUsage | null {
  const inputParts = [
    usage.input_tokens,
    usage.cache_read_input_tokens,
    usage.cache_creation_input_tokens,
  ].filter((part): part is number => typeof part === 'number')
  return compactUsage({
    inputTokens:
      inputParts.length > 0
        ? inputParts.reduce((sum, part) => sum + part, 0)
        : null,
    outputTokens: usage.output_tokens,
    reasoningTokens: null,
    cachedInputTokens: usage.cache_read_input_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens,
  })
}

const AnthropicResponseUsageSchema = z.object({
  usage: AnthropicUsageFieldsSchema,
})

/**
 * Claude (Anthropic) text completion — the Messages API, NOT an
 * OpenAI-compatible drop-in. Models: Opus 5.6, Sonnet 5.6, and Fable 5.2.
 * Deliberate differences from the branches above
 * (docs/references/pages/assistant-shell.md):
 *  1. `max_tokens` is required on every request — `providerManagedOutput`
 *     can't mean "omit the field" the way it does for OpenAI/DeepSeek,
 *     so it maps to a wide ceiling. Adaptive thinking is on by default and `max_tokens`
 *     caps thinking + answer together, so that ceiling is also the floor
 *     for explicit caller budgets (`resolveAnthropicMaxTokens`).
 *  2. The system prompt is a top-level `system` field, not a `role:'system'`
 *     message.
 *  3. There is no `response_format` and assistant-turn prefill is a 400, so
 *     JSON mode is `output_config.format` when the caller passes a schema,
 *     and a system-prompt instruction otherwise (see the builder).
 *  4. No `thinking` configuration is sent: these models reject
 *     `{type:'disabled'}` and `budget_tokens` with a 400, and run adaptive
 *     thinking when the field is omitted. Only `type: 'text'` content blocks
 *     are read, so thinking never leaks into the reply.
 *  5. Refusals: the safety classifiers can decline a request with HTTP 200
 *     and `stop_reason: 'refusal'` (empty or partial `content`). We opt into
 *     the server-side fallback chain (`fallbacks: 'default'` + beta header),
 *     which lets the provider select the fallback model; if the whole
 *     chain declines, the completion throws `PROVIDER_REFUSED` instead of
 *     returning empty/partial text. Branch on `stop_reason` only —
 *     `stop_details` is informational and may be null.
 *  6. Images use native URL/base64 blocks. Web search uses the separate
 *     `anthropicNativeWebSearch` path; video input and inline grounding throw.
 *  7. Opus 5.6 and Fable 5.2 require 30-day data retention on the key's organization; a
 *     zero-data-retention org gets a 400 on every request, which surfaces
 *     through `toLlmTextProviderError` like any other 400.
 */
const AnthropicTextResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    }),
  ),
  stop_reason: z.string().nullable().optional(),
  stop_details: z
    .object({ category: z.string().nullable().optional() })
    .nullable()
    .optional(),
})

/**
 * Claude's default adaptive thinking shares `max_tokens` with the answer,
 * so every explicit budget is raised to the Anthropic floor — it is a cap,
 * not spend, so the floor costs nothing on short replies.
 */
function resolveAnthropicMaxTokens(input: LlmTextInput): number {
  if (input.providerManagedOutput) return LLM_TEXT_DEFAULT_MAX_TOKENS.ANTHROPIC
  return Math.max(
    input.maxTokens ?? LLM_TEXT_DEFAULT_MAX_TOKENS.DEFAULT,
    LLM_TEXT_DEFAULT_MAX_TOKENS.ANTHROPIC,
  )
}

/** 见 `ANTHROPIC_API.PROMPT_CACHE`：会重发的用途 + 够长的系统提示才打断点。 */
function shouldCacheSystemPrompt(
  input: LlmTextInput,
  systemPrompt: string,
): boolean {
  const repeated: readonly string[] =
    ANTHROPIC_API.PROMPT_CACHE.REPEATED_PURPOSES
  return (
    input.purpose !== undefined &&
    repeated.includes(input.purpose) &&
    systemPrompt.length >= ANTHROPIC_API.PROMPT_CACHE.MIN_SYSTEM_CHARS
  )
}

function buildAnthropicMessagesRequest(input: LlmTextInput): {
  endpoint: string
  modelId: string
  body: string
} {
  if (input.videoData) {
    throw new Error('Claude text completion does not support video input.')
  }

  const modelId = input.modelId ?? LLM_TEXT_MODELS[AI_ADAPTER_TYPES.ANTHROPIC]
  const baseUrl =
    input.providerConfig.baseUrl || AI_PROVIDER_ENDPOINTS.ANTHROPIC

  const wantsJson = input.responseFormat === 'json_object'
  const jsonSchema = LLM_STRUCTURED_OUTPUT_MODELS[
    AI_ADAPTER_TYPES.ANTHROPIC
  ]?.includes(modelId)
    ? input.jsonSchema
    : undefined
  // ⚠ Anthropic has NO `response_format`, and **assistant-turn prefill returns
  // a 400 on Fable 5.2** (removed across the 4.6+ family) — so the usual
  // "prefill a `{`" trick is not available here; don't reintroduce it.
  // With a caller schema the API constrains the output (`output_config.format`).
  // Schemaless `'json_object'` callers still get the system-prompt
  // instruction and the fence-tolerant parse downstream.
  const systemPrompt =
    wantsJson && !jsonSchema
      ? `${input.systemPrompt}\n\nRespond with a single valid JSON object and nothing else — no prose, no markdown code fences.`
      : input.systemPrompt

  return {
    endpoint: `${baseUrl.replace(/\/$/, '')}${ANTHROPIC_API.MESSAGES_PATH}`,
    modelId,
    body: serializeLlmRequest(input, {
      model: modelId,
      max_tokens: resolveAnthropicMaxTokens(input),
      // Omission enables adaptive thinking; disabled and budget_tokens are
      // unsupported. No sampling parameters or forced tool choice are sent.
      // Effort stays at the model default (Opus/Sonnet/Haiku: medium; Fable: high); tune via
      // `output_config.effort` only after re-measuring the assistant route.
      // Server-side refusal fallback — routes a classifier decline through the
      // provider's default chain in the same round trip (needs the beta below).
      fallbacks: 'default',
      ...(jsonSchema || input.reasoningEffort
        ? {
            output_config: {
              ...(jsonSchema
                ? { format: { type: 'json_schema', schema: jsonSchema } }
                : {}),
              ...(input.reasoningEffort
                ? { effort: input.reasoningEffort }
                : {}),
            },
          }
        : {}),
      // The operator re-sends the same system prompt on every step of a run;
      // the breakpoint lets steps 2..N read it from cache instead of paying
      // full input price each time. One-off purposes skip it: a cache write
      // costs 1.25x base input and nothing would ever read it (11-18).
      system: [
        {
          type: 'text',
          text: systemPrompt,
          ...(shouldCacheSystemPrompt(input, systemPrompt)
            ? { cache_control: { type: 'ephemeral' } }
            : {}),
        },
      ],
      messages: [{ role: 'user', content: toAnthropicUserContent(input) }],
    }),
  }
}

/**
 * Images go before the text, as the vision guide recommends. Data URLs become
 * `base64` sources; http(s) URLs become `url` sources that Anthropic fetches.
 */
function toAnthropicUserContent(
  input: LlmTextInput,
): string | Array<Record<string, unknown>> {
  if (!input.imageData) return input.userPrompt
  const images = getLlmImages(input)
  const content: Array<Record<string, unknown>> = withImageLabels<
    Record<string, unknown>
  >(
    input,
    images.map((image) => {
      const inline = parseInlineImage(image)
      return {
        type: 'image',
        source: inline
          ? { type: 'base64', media_type: inline.mimeType, data: inline.data }
          : { type: 'url', url: image },
      }
    }),
    (text) => ({ type: 'text', text }),
  )
  content.push({ type: 'text', text: input.userPrompt })
  return content
}

/** Anthropic 的鉴权头与那四家不同（`x-api-key` + 版本号），两个消费者共用。 */
export function anthropicRequestInit(
  apiKey: string,
  body: string,
  workspaceId?: string,
) {
  return {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API.VERSION,
      'anthropic-beta': ANTHROPIC_API.SERVER_SIDE_FALLBACK_BETA,
      ...(workspaceId ? { 'anthropic-workspace-id': workspaceId } : {}),
      'content-type': 'application/json',
    },
    body,
  }
}

export async function anthropicTextCompletion(
  input: LlmTextInput,
): Promise<string> {
  const { endpoint, modelId, body } = buildAnthropicMessagesRequest(input)

  const response = await fetchLlmTextBuffered(
    endpoint,
    anthropicRequestInit(
      input.apiKey,
      body,
      input.providerConfig.anthropicWorkspaceId,
    ),
    { adapterType: AI_ADAPTER_TYPES.ANTHROPIC, modelId },
    input.signal,
  )

  if (!response.ok) {
    const errorBody = await readLlmErrorBody(response, input.signal)
    throw toLlmTextProviderError(response.status, errorBody, {
      adapterType: AI_ADAPTER_TYPES.ANTHROPIC,
      modelId,
    })
  }

  const json: unknown = await response.json()
  const usage = AnthropicResponseUsageSchema.safeParse(json)
  if (usage.success) reportUsage(input, toAnthropicUsage(usage.data.usage))
  const data = AnthropicTextResponseSchema.parse(json)
  // Check `stop_reason` before touching `content`: a refusal is HTTP 200 with
  // an empty (pre-output) or partial (mid-output) content array.
  if (data.stop_reason === ANTHROPIC_API.REFUSAL_STOP_REASON) {
    throw toLlmTextRefusalError({
      modelId,
      category: data.stop_details?.category,
    })
  }
  checkTextFinishReason(data.stop_reason, modelId)
  const textBlock = data.content.find((block) => block.type === 'text')

  if (!textBlock?.text?.trim()) {
    throw textResponseError(modelId)
  }

  return textBlock.text.trim()
}
