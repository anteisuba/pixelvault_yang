import 'server-only'

import { AI_ADAPTER_TYPES } from '@/constants/providers'

/**
 * Get the platform-level API key for a given adapter type.
 * These keys are used for free tier generations and model health checks.
 */
export function getSystemApiKey(adapterType: string): string | null {
  switch (adapterType) {
    case AI_ADAPTER_TYPES.HUGGINGFACE:
      return process.env.HF_API_TOKEN ?? null
    case AI_ADAPTER_TYPES.GEMINI:
      return process.env.GEMINI_API_KEY ?? null
    case AI_ADAPTER_TYPES.OPENAI:
      return process.env.OPENAI_API_KEY ?? null
    case AI_ADAPTER_TYPES.DEEPSEEK:
      return process.env.DEEPSEEK_API_KEY ?? null
    case AI_ADAPTER_TYPES.FAL:
      return process.env.FAL_API_KEY ?? null
    case AI_ADAPTER_TYPES.RUNWAY:
      return (
        process.env.RUNWAYML_API_SECRET ?? process.env.RUNWAY_API_KEY ?? null
      )
    case AI_ADAPTER_TYPES.REPLICATE:
      return process.env.REPLICATE_API_TOKEN ?? null
    case AI_ADAPTER_TYPES.NOVELAI:
      // BYOK-only (owner 2026-08-24). V5 is metered on Opus; the platform
      // must not spend a shared NovelAI subscription on user gens.
      return null
    case AI_ADAPTER_TYPES.VOLCENGINE:
      return process.env.VOLCENGINE_API_KEY ?? null
    case AI_ADAPTER_TYPES.BYTEPLUS:
      return process.env.BYTEPLUS_API_KEY ?? null
    // Separate env vars, not one with a region flag: the two MiniMax stations
    // issue keys that are rejected by the other host.
    case AI_ADAPTER_TYPES.MINIMAX:
      return process.env.MINIMAX_API_KEY ?? null
    case AI_ADAPTER_TYPES.MINIMAX_CN:
      return process.env.MINIMAX_CN_API_KEY ?? null
    default:
      return null
  }
}

export function getFishAudioVoiceLibraryApiKey(): string | null {
  return process.env.FISH_AUDIO_VOICE_LIBRARY_API_KEY ?? null
}

/**
 * Platform-level Civitai token. Only for downloads this server makes itself
 * (caching a LoRA into R2, `civitai-lora-to-r2.service`); the user's own token
 * is tried first. ⛔ Never hand it to a provider that runs on the user's own
 * account.
 */
export function getSystemCivitaiToken(): string | null {
  return process.env.CIVITAI_API_TOKEN ?? null
}
