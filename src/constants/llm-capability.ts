import { LLM_TEXT_MODEL_IDS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'

export type LlmCapabilityScope = 'enhance' | 'planner' | 'assistant'

export const LLM_STRUCTURED_OUTPUT_MODELS: Partial<
  Record<AI_ADAPTER_TYPES, readonly string[]>
> = {
  [AI_ADAPTER_TYPES.OPENAI]: [
    LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_ASTRA,
    LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_SOL,
    LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_1_TERRA,
    LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_LUNA,
  ],
  [AI_ADAPTER_TYPES.GEMINI]: [
    LLM_TEXT_MODEL_IDS.GEMINI_3_5_FLASH_LITE,
    LLM_TEXT_MODEL_IDS.GEMINI_3_8_FLASH,
    LLM_TEXT_MODEL_IDS.GEMINI_4_HYDROGEN,
    LLM_TEXT_MODEL_IDS.GEMINI_4_NEON,
    LLM_TEXT_MODEL_IDS.GEMINI_4_ARGON,
    LLM_TEXT_MODEL_IDS.GEMINI_4_CARBON,
  ],
  [AI_ADAPTER_TYPES.ANTHROPIC]: [
    LLM_TEXT_MODEL_IDS.CLAUDE_OPUS_5_5,
    LLM_TEXT_MODEL_IDS.CLAUDE_SONNET_5_5,
    LLM_TEXT_MODEL_IDS.CLAUDE_FABLE_5_2,
    LLM_TEXT_MODEL_IDS.CLAUDE_HAIKU_5_5,
  ],
}

/**
 * 带思考档时**只能在 Responses API 上调工具**的 OpenAI 型号（11-26 照各自模型页）：
 * gpt-6.2-sol / gpt-6.2-astra / gpt-6.1-terra「Tool calling requires the Responses API.」；
 * gpt-6-luna「Chat Completions supports function calling only with `reasoning_effort` set to `none`.」
 * （助手不发 none）。
 * 助手走 OpenAI 代理时，代理没开 `/responses` 就退到 Chat Completions —— 这几个型号在那里注定被拒，
 * 报 `OPENAI_PROXY_NEEDS_RESPONSES_I18N_KEY` 那句话。
 */
export const OPENAI_TOOLS_NEED_RESPONSES_MODELS: ReadonlySet<string> = new Set([
  LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_SOL,
  LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_ASTRA,
  LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_1_TERRA,
  LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_LUNA,
])

/** `common` 文案里那句「这个代理没开 Responses API」的键。 */
export const OPENAI_PROXY_NEEDS_RESPONSES_I18N_KEY =
  'errors.provider.proxyNeedsResponsesApi'

// Route tables allow multiple tiers per adapter since 2026-08-23; the first
// entry for an adapter is that adapter's default tier. Enhance is short-in/
// short-out high-frequency work, so the cheap tier leads.
export const LLM_ENHANCE_ROUTE_MODELS = [
  {
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    modelId: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_LUNA,
    label: 'OpenAI GPT-6 Luna',
  },
  {
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    modelId: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_SOL,
    label: 'OpenAI GPT-6.2 Sol',
  },
  {
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    modelId: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_1_TERRA,
    label: 'OpenAI GPT-6.1 Terra',
  },
  {
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    modelId: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_ASTRA,
    label: 'OpenAI GPT-6.2 Astra',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_3_5_FLASH_LITE,
    label: 'Gemini 3.5 Flash Lite',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_3_8_FLASH,
    label: 'Gemini 3.8 Flash',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_4_HYDROGEN,
    label: 'Gemini 4 Hydrogen',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_4_NEON,
    label: 'Gemini 4 Neon',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_4_ARGON,
    label: 'Gemini 4 Argon',
  },
  {
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    modelId: LLM_TEXT_MODEL_IDS.GEMINI_4_CARBON,
    label: 'Gemini 4 Carbon',
  },
  {
    adapterType: AI_ADAPTER_TYPES.XAI,
    modelId: LLM_TEXT_MODEL_IDS.XAI_GROK_4_7,
    label: 'Grok 4.7',
  },
] as const

const ADAPTER_CAPABILITIES: Record<
  AI_ADAPTER_TYPES,
  ReadonlyArray<LlmCapabilityScope>
> = {
  [AI_ADAPTER_TYPES.OPENAI]: ['enhance', 'planner', 'assistant'],
  [AI_ADAPTER_TYPES.GEMINI]: ['enhance', 'planner', 'assistant'],
  [AI_ADAPTER_TYPES.DEEPSEEK]: ['planner', 'assistant'],
  // Claude (Anthropic): canvas-assistant structural reasoning only (multi-
  // scene continuity, character arcs, shot planning — the assistant's own
  // job). No enhance (that line isn't short on adapters, don't expand it),
  // no planner (SCRIPT_PLANNER_MODELS intentionally stays untouched — see
  // docs/references/pages/assistant-shell.md note).
  [AI_ADAPTER_TYPES.ANTHROPIC]: ['assistant'],
  // xAI (Grok): grok-4.7 has vision and is available for enhance.
  // No planner slot — that route's provider enum is
  // wired through three Zod schemas, and adding one there is its own change.
  [AI_ADAPTER_TYPES.XAI]: ['enhance', 'assistant'],
  [AI_ADAPTER_TYPES.VOLCENGINE]: [],
  [AI_ADAPTER_TYPES.BYTEPLUS]: [],
  // MiniMax has text models, but this route is video-only here — H3 is the
  // only reason the adapter exists.
  [AI_ADAPTER_TYPES.MINIMAX]: [],
  [AI_ADAPTER_TYPES.MINIMAX_CN]: [],
  [AI_ADAPTER_TYPES.KLING]: [],
  // Sand AI (MAGI-2) is video-only — no text/LLM capability.
  [AI_ADAPTER_TYPES.SAND_AI]: [],
  [AI_ADAPTER_TYPES.HUGGINGFACE]: [],
  [AI_ADAPTER_TYPES.FAL]: [],
  [AI_ADAPTER_TYPES.RUNWAY]: [],
  [AI_ADAPTER_TYPES.REPLICATE]: [],
  [AI_ADAPTER_TYPES.NOVELAI]: [],
  // 图片线路，没有任何文本能力。
  [AI_ADAPTER_TYPES.PIXAI]: [],
  [AI_ADAPTER_TYPES.IDEOGRAM]: [],
  [AI_ADAPTER_TYPES.FISH_AUDIO]: [],
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: [],
  [AI_ADAPTER_TYPES.RUNNER]: [],
  // ElevenLabs is TTS-only — no text/LLM capability.
  [AI_ADAPTER_TYPES.ELEVENLABS]: [],
}

export function getLLMCapabilityScope(
  scope: LlmCapabilityScope,
): AI_ADAPTER_TYPES[] {
  return (
    Object.entries(ADAPTER_CAPABILITIES) as Array<
      [AI_ADAPTER_TYPES, ReadonlyArray<LlmCapabilityScope>]
    >
  )
    .filter(([, caps]) => caps.includes(scope))
    .map(([adapter]) => adapter)
}

export function adapterHasCapability(
  adapter: AI_ADAPTER_TYPES,
  scope: LlmCapabilityScope,
): boolean {
  return ADAPTER_CAPABILITIES[adapter]?.includes(scope) ?? false
}
