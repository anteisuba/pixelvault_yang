'use client'

import { useCallback, useState } from 'react'

import {
  AUDIO_GENERATION,
  DEFAULT_ASPECT_RATIO,
  IMAGE_GENERATION,
  VIDEO_GENERATION,
  type AspectRatio,
} from '@/constants/config'
import type { VideoResolution } from '@/constants/video-options'
import type { VideoLora } from '@/types/video-lora'
import {
  checkAudioStatusAPI,
  checkImageGenerationStatusAPI,
  checkVideoStatusAPI,
  generateAudioAPI,
  studioGenerateAPI,
  submitVideoAPI,
} from '@/lib/api-client'
import {
  pollGenerationStatus,
  type GenerationPollOutcome,
} from '@/lib/poll-generation-status'
import type { AudioEmotion } from '@/constants/voice-cards'
import type {
  AdvancedParams,
  CharacterImagePick,
  GenerationRecord,
  SearchGroundingResult,
} from '@/types'
import type { NodeWorkflowMediaKind } from '@/types/node-workflow'

const NODE_MEDIA_GENERATION_FALLBACK_ERROR = 'Node media generation failed'

interface NodeMediaGenerationInput {
  kind: Exclude<NodeWorkflowMediaKind, 'text'>
  modelId: string
  prompt: string
  apiKeyId?: string
  /**
   * 产物名的摘要段（`createGeneration({ displayLabel })`）—— 画布传卡名，素材库里就叫
   * 「图_1232·分镜5 · 开启…」。⛔ 缺席时服务端从提示词摘，而画布提示词开头是
   * 参考图图例，摘出来全是「Referenc」（owner 2026-10-16 看不出是哪张）。
   */
  displayLabel?: string
  aspectRatio?: AspectRatio
  /**
   * Video duration in seconds, or the literal 'auto' to let the model decide.
   * Only consumed by video kind; other kinds ignore.
   *
   * ⚠ 可接受的秒数**按模型走**（Seedance 2.0 是 4-15，2.5 到 30），这里不再复述
   * 任何窗口 —— 调用方用 `resolveNodeVideoDuration` 定值，服务端按
   * `supportedDurations` 逐档校验。曾在这条注释里写死的 4-15 正是发送端那道把
   * 2.5 的 30 秒静默吞掉的墙的出处。
   */
  duration?: number | 'auto'
  /**
   * Video output resolution. Only consumed by video kind. When omitted the
   * provider builder falls back to its per-model default (720p for Seedance).
   */
  resolution?: VideoResolution
  referenceImages?: string[]
  /** Reference audio clips for voice cloning (Seedance reference-to-video). */
  audioUrls?: string[]
  /**
   * Voice-to-character bindings, when the Workbench can attribute each
   * audio clip to a named character (voice node wired through a character
   * node). Seedance Reference labels its @AudioN prompt tokens with the
   * binding's characterName when present.
   */
  audioBindings?: Array<{
    url: string
    characterName?: string
  }>
  /** Reference video clips (Seedance reference-to-video). */
  videoUrls?: string[]
  voiceId?: string
  referenceAudioUrl?: string
  referenceText?: string
  /** Fish TTS prosody — only consumed by audio kind. */
  speed?: number
  volume?: number
  /** Reading emotion → prompt prefix — only consumed by audio kind. */
  emotion?: AudioEmotion
  /** Audio cover image (by reference) — only consumed by audio kind; lands on
   *  the generation's previewUrl so the clip carries a cover into 素材库. */
  coverImageUrl?: string
  /** Negative prompt — only consumed by video kind. */
  negativePrompt?: string
  /** Per-node generate_audio override — only consumed by video kind. */
  generateAudio?: boolean
  /** Reproducibility seed — only consumed by video kind (seed-capable endpoints). */
  seed?: number
  /** Optional LoRAs for LoRA-capable video models (e.g. MiniMax H3 Runner). */
  loras?: VideoLora[]
  /** Optional parent Pass 1 H3 generation ID for one-click Pass 2 1080p refine. */
  h3RefineParentGenerationId?: string
  klingDraftGenerationId?: string
  klingPromptMode?: 'director' | 'precision'
  h3ContinueParentGenerationId?: string
  advancedParams?: AdvancedParams
  /**
   * 提示词里 @ 了的角色（画布用角色 ④ 第 2 片）与每位带哪几张。图片走卡片总线的
   * 图片出口、视频走视频出口，都在服务端按本人校验。
   */
  characterCardIds?: string[]
  characterImagePicks?: Record<string, CharacterImagePick[]>
  /** 每位用哪套造型（缺 = 默认造型）。 */
  characterLookIds?: Record<string, string>
  /** NovelAI 型号下是否允许 `@角色卡` 造型图注入精确参考（默认关）。 */
  characterNovelAiPreciseReference?: boolean
}

type NodeMediaGenerationResult =
  | {
      success: true
      generation: GenerationRecord
      mediaUrl: string
      /** Poster frame for video generations (§9.1) — undefined for image/audio. */
      thumbnailUrl?: string
      /** 图片「先搜再画」交回的来源与搜索建议（只这一次，⛔ 不存）。 */
      searchGrounding?: SearchGroundingResult
    }
  | {
      success: false
      error: string
      errorCode?: string
      i18nKey?: string
      cancelled?: true
      pending?: true
      /**
       * The submitted job's id, present when `pending` — the poll window closed
       * but the job is still running server-side. The caller persists this so a
       * later reconcile pass can backfill the result by jobId.
       */
      jobId?: string
    }

interface NodeMediaGenerationOptions {
  /**
   * Fired once the async job is created (jobId known), before polling begins.
   * The caller persists this id so a reload or poll-window timeout mid-flight
   * stays reconcilable instead of silently dropping the in-flight result.
   */
  onJobCreated?(jobId: string): void
}

interface UseNodeMediaGenerationValue {
  generate(
    input: NodeMediaGenerationInput,
    options?: NodeMediaGenerationOptions,
  ): Promise<NodeMediaGenerationResult>
  isLoading: boolean
  error: string | null
  reset(): void
}

function hasAudioJobId(
  data: { jobId?: string } | undefined,
): data is { jobId: string } {
  return Boolean(data && 'jobId' in data && data.jobId)
}

export function useNodeMediaGeneration(): UseNodeMediaGenerationValue {
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setError(null)
  }, [])

  const generate = useCallback(
    async (
      input: NodeMediaGenerationInput,
      options?: NodeMediaGenerationOptions,
    ): Promise<NodeMediaGenerationResult> => {
      setIsLoading(true)
      setError(null)

      try {
        let generation: GenerationRecord | null = null
        let pollOutcome: GenerationPollOutcome | null = null
        // Captured so a poll-window timeout can hand the still-running job's id
        // back to the caller, which persists it for later reconciliation.
        let pendingJobId: string | null = null

        if (input.kind === 'image') {
          const response = await studioGenerateAPI({
            modelId: input.modelId,
            apiKeyId: input.apiKeyId,
            freePrompt: input.prompt,
            ...(input.displayLabel ? { displayLabel: input.displayLabel } : {}),
            aspectRatio: input.aspectRatio ?? DEFAULT_ASPECT_RATIO,
            referenceImages: input.referenceImages,
            advancedParams: input.advancedParams,
            ...(input.characterCardIds?.length
              ? { characterCardIds: input.characterCardIds }
              : {}),
            ...(input.characterImagePicks
              ? { characterImagePicks: input.characterImagePicks }
              : {}),
            ...(input.characterLookIds
              ? { characterLookIds: input.characterLookIds }
              : {}),
            ...(input.characterNovelAiPreciseReference
              ? { characterNovelAiPreciseReference: true }
              : {}),
          })

          if (!response.success || !response.data) {
            // 原话只往下传给 errText.generation 分类，⛔ 不拿英文兜底句冒充原话。
            const message = response.error ?? ''
            setError(message)
            return {
              success: false,
              error: message,
              errorCode: response.errorCode,
              i18nKey: response.i18nKey,
            }
          }

          pendingJobId = response.data.jobId
          options?.onJobCreated?.(response.data.jobId)
          pollOutcome = await pollGenerationStatus(
            response.data.jobId,
            checkImageGenerationStatusAPI,
            {
              maxAttempts: IMAGE_GENERATION.MAX_POLL_ATTEMPTS,
              intervalMs: IMAGE_GENERATION.POLL_INTERVAL_MS,
              fallbackError: NODE_MEDIA_GENERATION_FALLBACK_ERROR,
            },
          )
        }

        if (input.kind === 'video') {
          const response = await submitVideoAPI({
            modelId: input.modelId,
            apiKeyId: input.apiKeyId,
            prompt: input.prompt,
            ...(input.displayLabel ? { displayLabel: input.displayLabel } : {}),
            aspectRatio:
              input.aspectRatio ?? VIDEO_GENERATION.DEFAULT_ASPECT_RATIO,
            duration: input.duration ?? VIDEO_GENERATION.DEFAULT_DURATION,
            resolution: input.resolution,
            referenceImages: input.referenceImages,
            audioUrls: input.audioUrls,
            audioBindings: input.audioBindings,
            videoUrls: input.videoUrls,
            negativePrompt: input.negativePrompt,
            generateAudio: input.generateAudio,
            seed: input.seed,
            ...(input.loras?.length ? { loras: input.loras } : {}),
            ...(input.klingDraftGenerationId
              ? { klingDraftGenerationId: input.klingDraftGenerationId }
              : {}),
            ...(input.klingPromptMode
              ? { klingPromptMode: input.klingPromptMode }
              : {}),
            ...(input.h3RefineParentGenerationId
              ? { h3RefineParentGenerationId: input.h3RefineParentGenerationId }
              : input.h3ContinueParentGenerationId
                ? {
                    h3ContinueParentGenerationId:
                      input.h3ContinueParentGenerationId,
                  }
                : {}),
            ...(input.characterCardIds?.length
              ? { characterCardIds: input.characterCardIds }
              : {}),
            ...(input.characterImagePicks
              ? { characterImagePicks: input.characterImagePicks }
              : {}),
            ...(input.characterLookIds
              ? { characterLookIds: input.characterLookIds }
              : {}),
          })

          if (!response.success || !response.data) {
            // 原话只往下传给 errText.generation 分类，⛔ 不拿英文兜底句冒充原话。
            const message = response.error ?? ''
            setError(message)
            return {
              success: false,
              error: message,
              errorCode: response.errorCode,
              i18nKey: response.i18nKey,
            }
          }

          pendingJobId = response.data.jobId
          options?.onJobCreated?.(response.data.jobId)
          pollOutcome = await pollGenerationStatus(
            response.data.jobId,
            checkVideoStatusAPI,
            {
              maxAttempts: VIDEO_GENERATION.MAX_POLL_ATTEMPTS,
              intervalMs: VIDEO_GENERATION.POLL_INTERVAL_MS,
              fallbackError: NODE_MEDIA_GENERATION_FALLBACK_ERROR,
            },
          )
        }

        if (input.kind === 'audio') {
          const response = await generateAudioAPI({
            modelId: input.modelId,
            apiKeyId: input.apiKeyId,
            prompt: input.prompt,
            voiceId: input.voiceId,
            referenceAudioUrl: input.referenceAudioUrl,
            referenceText: input.referenceText,
            speed: input.speed,
            volume: input.volume,
            emotion: input.emotion,
            coverImageUrl: input.coverImageUrl,
          })

          if (!response.success || !response.data) {
            // 原话只往下传给 errText.generation 分类，⛔ 不拿英文兜底句冒充原话。
            const message = response.error ?? ''
            setError(message)
            return {
              success: false,
              error: message,
              errorCode: response.errorCode,
              i18nKey: response.i18nKey,
            }
          }

          if (hasAudioJobId(response.data)) {
            pendingJobId = response.data.jobId
            options?.onJobCreated?.(response.data.jobId)
            pollOutcome = await pollGenerationStatus(
              response.data.jobId,
              checkAudioStatusAPI,
              {
                maxAttempts: AUDIO_GENERATION.MAX_POLL_ATTEMPTS,
                intervalMs: AUDIO_GENERATION.POLL_INTERVAL_MS,
                fallbackError: NODE_MEDIA_GENERATION_FALLBACK_ERROR,
              },
            )
          }
        }

        let searchGrounding: SearchGroundingResult | undefined
        if (pollOutcome?.status === 'completed') {
          generation = pollOutcome.generation
          searchGrounding = pollOutcome.searchGrounding
        }

        if (pollOutcome?.status === 'failed') {
          setError(pollOutcome.error)
          return {
            success: false,
            error: pollOutcome.error,
            errorCode: pollOutcome.errorCode,
            i18nKey: pollOutcome.i18nKey,
            ...(pollOutcome.cancelled ? { cancelled: true as const } : {}),
          }
        }

        if (pollOutcome?.status === 'pending') {
          setError(NODE_MEDIA_GENERATION_FALLBACK_ERROR)
          return {
            success: false,
            error: NODE_MEDIA_GENERATION_FALLBACK_ERROR,
            pending: true,
            jobId: pendingJobId ?? undefined,
          }
        }

        if (!generation) {
          setError(NODE_MEDIA_GENERATION_FALLBACK_ERROR)
          return {
            success: false,
            error: NODE_MEDIA_GENERATION_FALLBACK_ERROR,
          }
        }

        return {
          success: true,
          generation,
          mediaUrl: generation.url,
          thumbnailUrl: generation.thumbnailUrl ?? undefined,
          ...(searchGrounding ? { searchGrounding } : {}),
        }
      } catch (caughtError) {
        const message =
          caughtError instanceof Error
            ? caughtError.message
            : NODE_MEDIA_GENERATION_FALLBACK_ERROR
        setError(message)
        return {
          success: false,
          error: message,
        }
      } finally {
        setIsLoading(false)
      }
    },
    [],
  )

  return {
    generate,
    isLoading,
    error,
    reset,
  }
}
