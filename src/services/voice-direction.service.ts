import 'server-only'

import { resolveAssistantFastModelId } from '@/constants/assistant'
import { ASSISTANT_REASONING_EFFORT_IDS } from '@/constants/assistant-persona'
import { AI_MODELS } from '@/constants/models'
import { normalizeVoiceCues } from '@/lib/chat-voice'
import { logger } from '@/lib/logger'
import {
  applyBaselineVoiceCue,
  buildBaselineVoiceCue,
  buildDramaDirectorUserPrompt,
  DRAMA_VOICE_DIRECTOR_SYSTEM_PROMPT,
  hasExplicitVoiceCues,
  isValidDirectedSpeech,
  VOICE_DIRECTOR_LIMITS,
  type VoiceEmotionMode,
} from '@/lib/voice-direction'
import { resolveAssistantRoute } from '@/services/kernel/assistant-route.service'
import { llmTextCompletion } from '@/services/llm-text.service'
import type { ChatMoodState } from '@/types/chat-mood'

export interface DirectAssistantSpeechInput {
  userId: string
  /** 已经过 `spokenVoiceText` 清洗的纯口语正文。 */
  text: string
  modelId: string
  mood: ChatMoodState | null
  characterName?: string | null
  speech?: string | null
  emotionMode?: VoiceEmotionMode
  now?: Date
}

export interface DirectedAssistantSpeech {
  text: string
  temperature: number
}

/**
 * 语音情绪导演（2026-12-02 方案 A）：
 * - `plain`：纯平实朗读（0 标记、temperature 0.7）；
 * - `免费` / `Pro`（`s2.1-pro`）：零额外延迟、零 LLM 费用，直接用前哨已算好的 `ChatMoodState` 贴 1 条克制自然基调（平静时不贴）；
 * - `Drama 3`：走同厂商快档轻量导演（1.8s 硬超时 + 逐字不变校验），允许加 1–2 处细腻语气与至多 1 对词级标签；任何异常/超时/改字均瞬间回落前哨基调，绝不卡语音。
 */
export async function directAssistantReplySpeech(
  input: DirectAssistantSpeechInput,
): Promise<DirectedAssistantSpeech> {
  const { text, modelId, mood, emotionMode = 'auto' } = input
  if (emotionMode === 'plain') {
    return { text, temperature: VOICE_DIRECTOR_LIMITS.calmTemperature }
  }

  const baseline = buildBaselineVoiceCue({
    mood,
    ...(input.now ? { now: input.now } : {}),
  })

  if (hasExplicitVoiceCues(text)) {
    return {
      text,
      temperature: VOICE_DIRECTOR_LIMITS.expressiveTemperature,
    }
  }

  const fallback = (): DirectedAssistantSpeech => ({
    text: applyBaselineVoiceCue(text, baseline.cue),
    temperature: baseline.temperature,
  })

  const isDrama = modelId === AI_MODELS.FISH_AUDIO_DRAMA_3
  if (!isDrama || text.length > VOICE_DIRECTOR_LIMITS.maxCharsForDirector) {
    return fallback()
  }

  try {
    const assistant = await resolveAssistantRoute(input.userId)
    const fastModelId = resolveAssistantFastModelId(
      assistant.route.adapterType,
      assistant.modelId,
    )
    const raw = await llmTextCompletion({
      purpose: 'drama-voice-director',
      systemPrompt: DRAMA_VOICE_DIRECTOR_SYSTEM_PROMPT,
      userPrompt: buildDramaDirectorUserPrompt({
        text,
        characterName: input.characterName,
        speech: input.speech,
        mood,
        ...(input.now ? { now: input.now } : {}),
      }),
      reasoningEffort: ASSISTANT_REASONING_EFFORT_IDS.low,
      adapterType: assistant.route.adapterType,
      apiKey: assistant.route.apiKey,
      providerConfig: assistant.route.providerConfig,
      modelId: fastModelId,
      signal: AbortSignal.timeout(VOICE_DIRECTOR_LIMITS.timeoutMs),
    })
    const normalized = normalizeVoiceCues(raw.trim(), true)
    if (!isValidDirectedSpeech(text, normalized)) {
      logger.warn('Drama voice director output failed invariant check', {
        originalLen: text.length,
        directedLen: normalized.length,
      })
      return fallback()
    }
    return {
      text: normalized,
      temperature: hasExplicitVoiceCues(normalized)
        ? VOICE_DIRECTOR_LIMITS.expressiveTemperature
        : baseline.temperature,
    }
  } catch (error) {
    logger.warn('Drama voice director fell back to baseline cue', {
      error: error instanceof Error ? error.message : String(error),
    })
    return fallback()
  }
}
