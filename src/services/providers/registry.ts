import 'server-only'

import { AI_ADAPTER_TYPES } from '@/constants/providers'

import { elevenLabsAdapter } from '@/services/providers/elevenlabs.adapter'
import { falAdapter } from '@/services/providers/fal.adapter'
import { fishAudioAdapter } from '@/services/providers/fish-audio.adapter'
import { geminiAdapter } from '@/services/providers/gemini.adapter'
import { huggingFaceAdapter } from '@/services/providers/huggingface.adapter'
import { ideogramAdapter } from '@/services/providers/ideogram.adapter'
import {
  minimaxAdapter,
  minimaxCnAdapter,
} from '@/services/providers/minimax.adapter'
import { novelAiAdapter } from '@/services/providers/novelai.adapter'
import { openAiAdapter } from '@/services/providers/openai.adapter'
import { pixAiAdapter } from '@/services/providers/pixai.adapter'
import { replicateAdapter } from '@/services/providers/replicate.adapter'
import { runnerAdapter } from '@/services/providers/runner.adapter'
import { klingAdapter } from '@/services/providers/kling.adapter'
import { sandAiAdapter } from '@/services/providers/sand-ai.adapter'
import {
  byteplusAdapter,
  volcengineAdapter,
} from '@/services/providers/volcengine.adapter'
import type { ProviderAdapter } from '@/services/providers/types'

const PROVIDER_ADAPTERS: Partial<Record<AI_ADAPTER_TYPES, ProviderAdapter>> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: huggingFaceAdapter,
  [AI_ADAPTER_TYPES.GEMINI]: geminiAdapter,
  [AI_ADAPTER_TYPES.OPENAI]: openAiAdapter,
  [AI_ADAPTER_TYPES.IDEOGRAM]: ideogramAdapter,
  [AI_ADAPTER_TYPES.FAL]: falAdapter,
  [AI_ADAPTER_TYPES.REPLICATE]: replicateAdapter,
  [AI_ADAPTER_TYPES.NOVELAI]: novelAiAdapter,
  [AI_ADAPTER_TYPES.PIXAI]: pixAiAdapter,
  [AI_ADAPTER_TYPES.VOLCENGINE]: volcengineAdapter,
  [AI_ADAPTER_TYPES.BYTEPLUS]: byteplusAdapter,
  [AI_ADAPTER_TYPES.FISH_AUDIO]: fishAudioAdapter,
  [AI_ADAPTER_TYPES.ELEVENLABS]: elevenLabsAdapter,
  // Two entries, one implementation — the stations differ only by base URL and
  // key slot (see minimax.adapter.ts).
  [AI_ADAPTER_TYPES.MINIMAX]: minimaxAdapter,
  [AI_ADAPTER_TYPES.MINIMAX_CN]: minimaxCnAdapter,
  [AI_ADAPTER_TYPES.KLING]: klingAdapter,
  [AI_ADAPTER_TYPES.SAND_AI]: sandAiAdapter,
  [AI_ADAPTER_TYPES.RUNNER]: runnerAdapter,
  // HYPER3D_RODIN intentionally absent — dispatched to Cloudflare Worker
  // directly via generate-3d.service.ts → submitWorker3DGeneration.
}

export function getProviderAdapter(
  adapterType: AI_ADAPTER_TYPES,
): ProviderAdapter {
  const adapter = PROVIDER_ADAPTERS[adapterType]
  if (!adapter) {
    throw new Error(`Provider adapter not available for ${adapterType}`)
  }

  return adapter
}
