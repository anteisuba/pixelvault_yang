'use client'

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  AUDIO_GENERATION,
  GENERATION_POLL,
  IMAGE_GENERATION,
  PLATFORM_GENERATION_GUARD,
  VIDEO_GENERATION,
} from '@/constants/config'
import type { AudioFormat, AudioLatency } from '@/constants/audio-options'
import { isAudioExpressiveness } from '@/constants/audio-options'
import {
  AUDIO_EMOTIONS,
  AUDIO_PAUSE_MARKERS,
  AUDIO_PACES,
  type AudioEmotion,
  type AudioPace,
} from '@/constants/voice-cards'
import { VARIANT_MAX_SEED } from '@/constants/studio'
import {
  GENERATION_ERROR_CODES,
  type GenerationErrorCode,
  normalizeErrorCode,
  parseGenerationErrorCode,
} from '@/constants/generation-errors'
import { getGenerationErrorMessage } from '@/lib/api-error-message'
import {
  claimRememberedRuns,
  rememberRunItem,
  settleRunItem,
  type RememberedRun,
  type RememberedRunItem,
} from '@/lib/generation-run-memory'
import {
  pollGenerationStatus,
  pollUnattended,
  type GenerationPollOutcome,
} from '@/lib/poll-generation-status'
import { requestStudioResultDetail } from '@/lib/studio-result-detail'
import { GENERATION_CANCEL_MAX_BATCH } from '@/constants/generation-cancel'
import type {
  ActiveRun,
  AsyncJobStatus,
  GenerateAudioRequest,
  GenerationRecord,
  RunItem,
  SearchGroundingResult,
  StudioGenerateRequest,
  GenerateVideoRequest,
} from '@/types'
import {
  DEFAULT_PROMPT_DIALECT,
  type PromptDialect,
} from '@/constants/prompt-dialects'
import { tailorImageRequestToModel } from '@/lib/studio/tailor-image-request'
import { listPromptLoraNames } from '@/lib/prompt-weight-syntax'
import { searchGroundingForRunItem } from '@/lib/search-grounding'
import type { StudioOperatorResultOwner } from '@/types/studio-assistant-operator'
import {
  checkAudioStatusAPI,
  checkImageGenerationStatusAPI,
  studioGenerateAPI,
  studioSelectWinnerAPI,
  submitVideoAPI,
  checkVideoStatusAPI,
  generateAudioAPI,
  cancelGenerationsAPI,
} from '@/lib/api-client'
import { useErrorText } from '@/hooks/use-error-text'
import { ROUTES } from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'

// ─── Types ───────────────────────────────────────────────────────

export type GenerationStage =
  | 'idle'
  | 'generating'
  | 'queued'
  | 'processing'
  | 'uploading'

export type GenerationMode = 'image' | 'video' | 'audio'

export interface AudioGenerateInput {
  modelId: string
  apiKeyId?: string
  freePrompt?: string
  voiceId?: string
  /** Audio cover image (by reference) → the generation's previewUrl, so the
   *  clip carries the voice's avatar into 素材库. No R2 copy. */
  coverImageUrl?: string
  referenceAudioUrl?: string
  referenceText?: string
  emotion?: string
  expressiveness?: string
  durationSeconds?: number
  loop?: boolean
  promptInfluence?: number
  /** >1 issues N independent generations shown as an A/B variant grid. */
  variantCount?: number
  pace?: string
  pauseMarkers?: string[]
  pronunciationDictionary?: Record<string, string>
  speed?: number
  volume?: number
  normalizeLoudness?: boolean
  normalizeText?: boolean
  withTimestamps?: boolean
  format?: AudioFormat
  sampleRate?: number
  mp3Bitrate?: number
  opusBitrate?: number
  latency?: AudioLatency
  temperature?: number
  topP?: number
  chunkLength?: number
  repetitionPenalty?: number
  speakerVoiceIds?: string[]
}

export interface CompareModelSelection {
  modelId: string
  apiKeyId?: string
}

export interface UnifiedGenerateInput {
  mode: GenerationMode
  operatorResultOwner?: StudioOperatorResultOwner
  image?: StudioGenerateRequest
  /**
   * 5B-3：标签台启用动态语法（`{a|b}` / `{>a|b}`）或可视化积木且多张出图时，
   * 每张图各自解析好的请求体（缺省时全部复用 `image`，保持逐字节不变）。
   */
  imageVariants?: StudioGenerateRequest[]
  video?: GenerateVideoRequest
  audio?: AudioGenerateInput
  /**
   * B5: >1 issues N independent generations (one random seed each) shown as a
   * variant grid — same shape as `audio.variantCount`. There is no
   * "N images per request" path at any provider we call, so N images is
   * always N requests.
   */
  variantCount?: number
  /** B4: Models to compare — non-empty routes the run to compare mode. */
  compareModels?: CompareModelSelection[]
  /**
   * 这一枪出自哪一台（D10 ⑤）。`tags` 时 `freePrompt` / 负向 / 角色标签都是
   * **统一串**，发出去之前按各模型的 provider 翻成它自己的语法。
   * ⚠ 客户端字段，⛔ 不上线到请求体 —— 翻译在这里做完，服务端收到的就是
   * provider 认得的那一份。
   */
  promptDialect?: PromptDialect
}

export interface UseUnifiedGenerateReturn {
  isGenerating: boolean
  stage: GenerationStage
  elapsedSeconds: number
  error: string | null
  errorCode: GenerationErrorCode | null
  lastGeneration: GenerationRecord | null
  generate: (input: UnifiedGenerateInput) => Promise<GenerationRecord | null>
  retry: () => Promise<GenerationRecord | null>
  reset: () => void
  /** B0: Active generation run with per-item tracking */
  activeRun: ActiveRun | null
  /** B5: Select a variant as winner */
  selectWinner: (generationId: string) => Promise<void>
  /** 视频队列里还在跑的条数（只数当前批次且 outputType 为 VIDEO 的）。 */
  activeVideoJobCount: number
  /** 还能不能再排一条视频 —— 上限取平台并发闸的 4，判据见实现处注释。 */
  canQueueMoreVideo: boolean
  /** 用某一条自己的参数重放它；原地把失败那条换成新排的一条。 */
  retryVideoQueueItem: (itemId: string) => Promise<void>
  /**
   * 图墙（矩阵 / 多张）里失败的那一格原地再来一次：用它自己当初那份请求重放，
   * 别的格子不动。
   */
  retryRunItem: (itemId: string) => Promise<void>
  /**
   * 真取消这一条：调服务端 `cancelGenerationsAPI` + 本地立刻反馈（视频摘条 /
   * 图片&音频原地标 cancelled）。
   */
  cancelRunItem: (itemId: string) => void
  /** 取消当前这一轮里所有还没结束的条目（pending / generating），按 16 条一批发。 */
  cancelAllRunItems: () => void
}

function isAudioEmotion(value: string | undefined): value is AudioEmotion {
  return AUDIO_EMOTIONS.includes(value as AudioEmotion)
}

function isAudioPace(value: string | undefined): value is AudioPace {
  return AUDIO_PACES.includes(value as AudioPace)
}

function isAudioPauseMarker(
  value: string,
): value is (typeof AUDIO_PAUSE_MARKERS)[number] {
  return AUDIO_PAUSE_MARKERS.includes(
    value as (typeof AUDIO_PAUSE_MARKERS)[number],
  )
}

/** 同一轮多格只弹一次（sonner 按 id 去重）。 */
/**
 * 正文里写着 `<lora:…>`：这几台没有能挂 LoRA 的模型（LoRA 只在 LoRA 台挂），服务端
 * 发之前会拿掉它 —— 先照实说一句是哪几把没带上，⛔ 不悄悄丢。
 */
function announceDroppedLoras(
  prompt: string | undefined,
  message: (names: string) => string,
): void {
  const names = listPromptLoraNames(prompt)
  if (names.length === 0) return
  toast.info(message(names.join('、')), { id: DROPPED_LORA_TOAST_ID })
}

const DROPPED_LORA_TOAST_ID = 'studio-dropped-lora-note'

/** Compile an audio-mode input into the API request (shared by single + variants). */
function buildAudioRequestPayload(
  input: AudioGenerateInput,
): GenerateAudioRequest {
  return {
    prompt: input.freePrompt ?? '',
    modelId: input.modelId,
    apiKeyId: input.apiKeyId,
    voiceId: input.voiceId,
    coverImageUrl: input.coverImageUrl,
    referenceAudioUrl: input.referenceAudioUrl,
    referenceText: input.referenceText,
    emotion: isAudioEmotion(input.emotion) ? input.emotion : undefined,
    durationSeconds: input.durationSeconds,
    loop: input.loop,
    promptInfluence: input.promptInfluence,
    expressiveness:
      input.expressiveness && isAudioExpressiveness(input.expressiveness)
        ? input.expressiveness
        : undefined,
    pace: isAudioPace(input.pace) ? input.pace : undefined,
    pauseMarkers: input.pauseMarkers?.filter(isAudioPauseMarker),
    pronunciationDictionary: input.pronunciationDictionary,
    speed: input.speed,
    volume: input.volume,
    normalizeLoudness: input.normalizeLoudness,
    normalizeText: input.normalizeText,
    withTimestamps: input.withTimestamps,
    format: input.format,
    sampleRate: input.sampleRate,
    mp3Bitrate: input.mp3Bitrate,
    opusBitrate: input.opusBitrate,
    latency: input.latency,
    temperature: input.temperature,
    topP: input.topP,
    chunkLength: input.chunkLength,
    repetitionPenalty: input.repetitionPenalty,
    speakerVoiceIds: input.speakerVoiceIds,
  }
}

function toCompletedRunItem<T extends RunItem>(
  item: T,
  generation: GenerationRecord,
  searchGrounding?: SearchGroundingResult,
) {
  return {
    ...item,
    // 「先搜再画」的来源只在这一格开着搜索时才接（出图当下交回一次）。
    ...(item.searchGrounding && searchGrounding
      ? { searchGrounding: { result: searchGrounding } }
      : {}),
    status: 'completed' as const,
    generation,
    error: null,
  }
}

function toFailedRunItem<T extends RunItem>(item: T, error: string) {
  return {
    ...item,
    status: 'failed' as const,
    generation: null,
    error,
  }
}

function toCancelledRunItem<T extends RunItem>(item: T) {
  return {
    ...item,
    status: 'cancelled' as const,
    generation: null,
    error: null,
  }
}

/** 回到「还在等结果」：重试那一格，或取消没赶上、要接着看它。 */
function toGeneratingRunItem<T extends RunItem>(item: T) {
  return {
    ...item,
    status: 'generating' as const,
    generation: null,
    error: null,
  }
}

function newRunItem(
  modelId: string | undefined,
  operatorResultOwner: StudioOperatorResultOwner | undefined,
  imageRequest?: Pick<StudioGenerateRequest, 'advancedParams'>,
): RunItem {
  return {
    id: crypto.randomUUID(),
    modelId: modelId ?? 'unknown',
    operatorResultOwner,
    ...(imageRequest
      ? searchGroundingForRunItem(modelId ?? '', imageRequest.advancedParams)
      : {}),
    status: 'generating',
    generation: null,
    error: null,
  }
}

/** 一格的结局。`running` = 超过等待窗口、服务端还在跑：⛔ 不是失败（重试会重复扣费）。 */
type RunItemOutcome =
  | { status: 'completed'; generation: GenerationRecord }
  | { status: 'failed'; message: string; code: GenerationErrorCode }
  | { status: 'running' }
  | { status: 'cancelled' }

/** 提交口的回应（各模态同形）：给了 `jobId` 才算交出去了。 */
interface JobSubmission {
  success: boolean
  data?: { jobId?: string }
  error?: string
  errorCode?: string
  i18nKey?: string
}

type SubmittedJob =
  | { status: 'submitted'; jobId: string; signal: AbortSignal }
  | Extract<RunItemOutcome, { status: 'failed' | 'cancelled' }>

/**
 * 台面上正等着的那一轮（图 / 音频是整轮，视频只有提交那一下）。`busy` 就是锁：同一张台
 * 同时只有一轮，⛔ 连点两下发两单。`waiting` = 还没结局的格子。
 */
interface BenchRun {
  waiting: Set<string>
  busy: boolean
}

/** 每一格当初发出去的那份请求（失败后原样再来一次，刷新后也认它）。 */
type RunItemRequest = Pick<RememberedRunItem, 'imageRequest' | 'videoRequest'>

/** 为什么不再看着这一条：用户取消（任务也要停），还是人离开了（任务照跑）。 */
const STOP_REASONS = { cancel: 'cancel', leave: 'leave' } as const

const JOB_POLLING = {
  IMAGE: {
    ...IMAGE_GENERATION,
    probe: (jobId: string) => checkImageGenerationStatusAPI(jobId),
  },
  VIDEO: {
    ...VIDEO_GENERATION,
    probe: (jobId: string) => checkVideoStatusAPI(jobId),
  },
  AUDIO: {
    ...AUDIO_GENERATION,
    probe: (jobId: string) => checkAudioStatusAPI(jobId),
  },
} as const

/** 3D 台有自己的一份 hook，这里不会收到它。 */
function jobPolling(outputType: ActiveRun['outputType']) {
  return JOB_POLLING[outputType === 'MODEL_3D' ? 'IMAGE' : outputType]
}

function submittedJobId(response: JobSubmission | null): string | undefined {
  return response?.success ? response.data?.jobId || undefined : undefined
}

function isUnfinished(item: RunItem): boolean {
  return item.status === 'pending' || item.status === 'generating'
}

/** 中止就回 null；不拒绝，也不等原来那件事。 */
function whenAborted(signal: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
}

// ─── Hook ────────────────────────────────────────────────────────

/** `memoryKey` = 这张台记在跑任务的地方（见 `generation-run-memory.ts`）；不给就不记。 */
export function useUnifiedGenerate(
  memoryKey: string | null = null,
): UseUnifiedGenerateReturn {
  const [isGenerating, setIsGenerating] = useState(false)
  const [stage, setStage] = useState<GenerationStage>('idle')
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<GenerationErrorCode | null>(null)
  const [lastGeneration, setLastGeneration] = useState<GenerationRecord | null>(
    null,
  )
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)

  const router = useRouter()
  const lastRequestRef = useRef<UnifiedGenerateInput | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  /** `activeRun` 的同步镜像：轮询和取消跑在闭包里，读 state 永远是旧的那一份。 */
  const activeRunRef = useRef<ActiveRun | null>(null)
  const benchRunRef = useRef<BenchRun | null>(null)
  /**
   * ⚠ 不能靠 `lastRequestRef` 重试某一格：它只存最后一次提交。队列里排了三条、想重试
   * 第 1 条时，拿到的会是第 3 条的参数。
   */
  const itemRequestsRef = useRef(new Map<string, RunItemRequest>())
  /** run item id → 正看着它的那一圈。只停这一条，同批的其它条照跑。 */
  const followersRef = useRef(new Map<string, AbortController>())
  /**
   * run item id → 服务端 `GenerationJob.id`。取消要传给 `cancelGenerationsAPI` 的就是
   * 这个，不是 `item.id`（那是纯前端生成的，服务端不认）。有了结局就删。
   */
  const jobIdsRef = useRef(new Map<string, string>())

  const tStudio = useTranslations('StudioV2')
  const tVideo = useTranslations('VideoGenerate')
  const tErrors = useTranslations('Errors')
  const tCancel = useTranslations('GenerationCancel')
  const errText = useErrorText()

  // 审查 D1：完成提示必须给"去向"。以 generation.id 作 toast id，多次完成时去重。
  // ⚠ 只剩视频 / 音频在用：图片出图就是结果原地出现（加载态 A，owner 2026-09-27），
  //   ⛔ 再弹这条。
  // 「查看」先就地开详情（工作区一个字都不动，理由见 `lib/studio-result-detail.ts`）；
  // 台上不是这一张时才去素材库打开它（浮在外壳里，台不卸载），⛔ 点了没反应。
  const notifySaved = useCallback(
    (generation: GenerationRecord, message: string) => {
      toast.success(message, {
        id: `generation-saved-${generation.id}`,
        action: {
          label: tStudio('viewInGallery'),
          onClick: () => {
            if (!requestStudioResultDetail(generation.id)) {
              router.push(
                `${ROUTES.ASSETS}?generationId=${encodeURIComponent(generation.id)}`,
              )
            }
          },
        },
      })
    },
    [router, tStudio],
  )

  // ── 台面：锁、计时、收尾 ────────────────────────────────────────

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const startTimer = useCallback(
    (startedAt: number) => {
      stopTimer()
      // 按钟算，不数拍子：后台标签页的定时器会漏，刷新后接着看的也从真的起点算。
      const tick = () =>
        setElapsedSeconds(
          Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        )
      tick()
      timerRef.current = setInterval(tick, 1000)
    },
    [stopTimer],
  )

  const beginBenchRun = useCallback(
    (items: readonly RunItem[], initialStage: GenerationStage): BenchRun => {
      const bench: BenchRun = {
        waiting: new Set(items.map((item) => item.id)),
        busy: true,
      }
      benchRunRef.current = bench
      setIsGenerating(true)
      setStage(initialStage)
      setError(null)
      setErrorCode(null)
      return bench
    },
    [],
  )

  /** 放开台面。取消时当场就放，所以这一轮自己收尾时可能已经放过、甚至又开了新的一轮。 */
  const endBenchRun = useCallback(
    (bench: BenchRun) => {
      if (!bench.busy) return
      bench.busy = false
      stopTimer()
      setIsGenerating(false)
      setStage('idle')
    },
    [stopTimer],
  )

  // ⛔ toast：失败在舞台（与 LoRA 出图卡 / 它的输入框）上就地说（加载态 A，
  //   owner 2026-09-27），再弹一条就是同一句话说两遍。
  const showFailure = useCallback(
    (failure: { message: string; code: GenerationErrorCode }) => {
      setError(failure.message)
      setErrorCode(failure.code)
    },
    [],
  )

  const updateActiveRun = useCallback(
    (update: (run: ActiveRun | null) => ActiveRun | null) => {
      activeRunRef.current = update(activeRunRef.current)
      setActiveRun(activeRunRef.current)
    },
    [],
  )

  const updateActiveRunItem = useCallback(
    (itemId: string, update: (item: RunItem) => RunItem) => {
      updateActiveRun((run) => {
        if (!run) return run
        const items = run.items.map((item) =>
          item.id === itemId ? update(item) : item,
        )
        return items.some((item, index) => item !== run.items[index])
          ? { ...run, items }
          : run
      })
    },
    [updateActiveRun],
  )

  // Resolve an API error payload into both a localized message (said in place
  // on the stage) and a classification code (exposed as `errorCode`).
  const resolveGenerationError = useCallback(
    (
      payload: {
        error?: string
        errorCode?: string
        i18nKey?: string
        hasReferenceImage?: boolean
      },
      outputType: ActiveRun['outputType'],
    ): { message: string; code: GenerationErrorCode } => ({
      message: getGenerationErrorMessage(
        tErrors,
        payload,
        outputType === 'VIDEO'
          ? tVideo('errorFallback')
          : tStudio('generateFailed'),
      ),
      code:
        normalizeErrorCode(payload.errorCode) ??
        parseGenerationErrorCode(payload.error ?? '', {
          hasReferenceImage: payload.hasReferenceImage,
        }),
    }),
    [tErrors, tStudio, tVideo],
  )

  // ── 一条任务从提交到有结局 ─────────────────────────────────────

  const rememberJob = useCallback(
    (run: ActiveRun, item: RunItem, jobId: string) => {
      if (!memoryKey || run.outputType === 'MODEL_3D') return
      rememberRunItem(
        memoryKey,
        {
          id: run.id,
          mode: run.mode,
          outputType: run.outputType,
          prompt: run.prompt,
          startedAt: run.startedAt,
        },
        {
          id: item.id,
          jobId,
          modelId: item.modelId,
          startedAt: item.startedAt ?? run.startedAt,
          index: run.items.findIndex((other) => other.id === item.id),
          operatorResultOwner: item.operatorResultOwner,
          ...itemRequestsRef.current.get(item.id),
        },
      )
    },
    [memoryKey],
  )

  /** 这一条有了结局：任务号、看着它的那一圈、这台设备上的记录都放掉。 */
  const releaseJob = useCallback(
    (run: ActiveRun, itemId: string) => {
      jobIdsRef.current.delete(itemId)
      followersRef.current.delete(itemId)
      if (memoryKey) settleRunItem(memoryKey, run.id, itemId)
    },
    [memoryKey],
  )

  const failItem = useCallback(
    (
      run: ActiveRun,
      itemId: string,
      failure: { message: string; code: GenerationErrorCode },
    ): Extract<RunItemOutcome, { status: 'failed' }> => {
      updateActiveRunItem(itemId, (item) =>
        toFailedRunItem(item, failure.message),
      )
      releaseJob(run, itemId)
      return { status: 'failed', ...failure }
    },
    [releaseJob, updateActiveRunItem],
  )

  /** 轮询的结局落到那一格上。 */
  const settleItem = useCallback(
    (
      run: ActiveRun,
      itemId: string,
      poll: GenerationPollOutcome,
    ): RunItemOutcome => {
      if (poll.status === 'pending') return { status: 'running' }
      if (poll.status === 'completed') {
        updateActiveRunItem(itemId, (item) =>
          toCompletedRunItem(item, poll.generation, poll.searchGrounding),
        )
        releaseJob(run, itemId)
        return { status: 'completed', generation: poll.generation }
      }
      if (poll.cancelled) {
        updateActiveRunItem(itemId, toCancelledRunItem)
        releaseJob(run, itemId)
        return { status: 'cancelled' }
      }
      return failItem(run, itemId, resolveGenerationError(poll, run.outputType))
    },
    [failItem, releaseJob, resolveGenerationError, updateActiveRunItem],
  )

  /**
   * 台面没在等的那一条有了结局（排着的视频、超过等待窗口的、取消没赶上的、别的台捡
   * 回来的）：还在台上就放上去；视频 / 音频说一声，图片原地出现就够了。
   */
  const presentLate = useCallback(
    (run: ActiveRun, outcome: RunItemOutcome) => {
      const onStage = activeRunRef.current?.id === run.id
      if (outcome.status === 'running') {
        toast.info(tStudio('stillProcessingHint'))
      } else if (outcome.status === 'completed') {
        if (onStage || run.outputType === 'VIDEO') {
          setLastGeneration(outcome.generation)
        }
        if (run.outputType !== 'IMAGE') {
          notifySaved(
            outcome.generation,
            run.outputType === 'VIDEO'
              ? tVideo('toastSuccess')
              : tStudio('generateSuccess'),
          )
        }
      } else if (
        // ⚠ 视频和图墙的失败长在那一格上，⛔ 不替还在跑的别的条宣布整轮失败。
        outcome.status === 'failed' &&
        onStage &&
        run.mode === 'single' &&
        run.outputType !== 'VIDEO' &&
        !benchRunRef.current?.busy
      ) {
        showFailure(outcome)
      }
    },
    [notifySaved, showFailure, tStudio, tVideo],
  )

  /**
   * 看着一条任务直到有结局。服务端才是准信：问不到、窗口用完都不判失败 —— 先把台面放开、
   * 说「还在后台」，再隔得更久接着跟，直到服务端给出结局，⛔ 那一格不会永远转。
   */
  const followJob = useCallback(
    async (
      run: ActiveRun,
      item: RunItem,
      {
        jobId,
        signal,
        waitFirst = false,
        onStatus,
      }: {
        jobId: string
        signal: AbortSignal
        waitFirst?: boolean
        onStatus?: (status: AsyncJobStatus) => void
      },
    ): Promise<RunItemOutcome> => {
      const { probe, MAX_POLL_ATTEMPTS, POLL_INTERVAL_MS } = jobPolling(
        run.outputType,
      )
      const onProgress: Parameters<
        typeof pollGenerationStatus
      >[2]['onProgress'] = (data) => {
        // 阶段每次照服务端的写：排上号后「排队中」要能消掉。
        updateActiveRunItem(item.id, (current) =>
          current.status === 'generating' &&
          (data.previewUrl || data.executionStage !== current.executionStage)
            ? {
                ...current,
                ...(data.previewUrl ? { previewUrl: data.previewUrl } : {}),
                executionStage: data.executionStage,
              }
            : current,
        )
        onStatus?.(data.status)
      }
      const poll = await pollGenerationStatus(jobId, probe, {
        maxAttempts: MAX_POLL_ATTEMPTS,
        intervalMs: POLL_INTERVAL_MS,
        fallbackError: '',
        startedAt: item.startedAt ?? run.startedAt,
        waitFirst,
        signal,
        transientTolerance: GENERATION_POLL.BENCH_TRANSIENT_TOLERANCE,
        onProgress,
      })
      if (signal.aborted) return { status: 'cancelled' }
      if (poll.status === 'pending') {
        void pollUnattended(jobId, probe, { signal, onProgress }).then(
          (late) => {
            if (!signal.aborted) {
              presentLate(run, settleItem(run, item.id, late))
            }
          },
        )
      }
      return settleItem(run, item.id, poll)
    },
    [presentLate, settleItem, updateActiveRunItem],
  )

  /**
   * 真取消服务端那几条。没取消成的（请求没到，或服务端说早就跑完了）放回去接着看到
   * 有结局：⛔ 停在「已取消」就是让用户以为没花钱，其实图出来了、额度也扣了。
   */
  const cancelJobs = useCallback(
    async (
      run: ActiveRun,
      targets: readonly { item: RunItem; jobId: string }[],
    ): Promise<void> => {
      const restore = ({ item, jobId }: (typeof targets)[number]) => {
        const restored = toGeneratingRunItem(item)
        // 视频取消时整条被摘掉了，要塞回队列；图片 / 音频原地翻回来，栅格不塌。
        updateActiveRun((current) => {
          if (current?.id !== run.id) return current
          return {
            ...current,
            items: current.items.some((other) => other.id === item.id)
              ? current.items.map((other) =>
                  other.id === item.id ? restored : other,
                )
              : [...current.items, restored],
          }
        })
        const controller = new AbortController()
        followersRef.current.set(item.id, controller)
        jobIdsRef.current.set(item.id, jobId)
        rememberJob(run, item, jobId)
        void followJob(run, restored, {
          jobId,
          signal: controller.signal,
          waitFirst: true,
        }).then((outcome) => presentLate(run, outcome))
      }

      for (let i = 0; i < targets.length; i += GENERATION_CANCEL_MAX_BATCH) {
        const chunk = targets.slice(i, i + GENERATION_CANCEL_MAX_BATCH)
        const res = await cancelGenerationsAPI(chunk.map(({ jobId }) => jobId))
        if (!res.success || !res.data) {
          toast.error(errText.api(res, tCancel('cancelFailed')))
          chunk.forEach(restore)
          continue
        }
        const { alreadyFinished, notFound } = res.data
        chunk
          .filter(({ jobId }) => alreadyFinished.includes(jobId))
          .forEach(restore)
        // notFound：既不属于这个用户也没有这一行——同样不是「真取消掉了」。
        if (notFound.length > 0) toast.error(tCancel('cancelFailed'))
      }
    },
    [errText, followJob, presentLate, rememberJob, tCancel, updateActiveRun],
  )

  const submitJob = useCallback(
    async (
      run: ActiveRun,
      item: RunItem,
      submit: () => Promise<JobSubmission>,
    ): Promise<SubmittedJob> => {
      const controller = new AbortController()
      followersRef.current.set(item.id, controller)
      const { signal } = controller
      const answer = submit().catch(() => null)
      const response = await Promise.race([answer, whenAborted(signal)])

      if (signal.aborted) {
        // 任务号还没回来就按了停止：台面已经放开，等号一到再真去停它。
        void answer.then((late) => {
          const jobId = submittedJobId(late)
          if (!jobId) return
          if (signal.reason === STOP_REASONS.cancel) {
            void cancelJobs(run, [{ item, jobId }])
          } else {
            rememberJob(run, item, jobId)
          }
        })
        return { status: 'cancelled' }
      }

      const jobId = submittedJobId(response)
      if (jobId) {
        jobIdsRef.current.set(item.id, jobId)
        rememberJob(run, item, jobId)
        return { status: 'submitted', jobId, signal }
      }
      return failItem(
        run,
        item.id,
        response
          ? resolveGenerationError(response, run.outputType)
          : // 前端自己抛的异常（"Failed to fetch"、堆栈里的那句）⛔ 不给用户看。
            {
              message:
                run.outputType === 'VIDEO'
                  ? tVideo('errorUnexpected')
                  : tStudio('generateFailed'),
              code: GENERATION_ERROR_CODES.UNKNOWN,
            },
      )
    },
    [
      cancelJobs,
      failItem,
      rememberJob,
      resolveGenerationError,
      tStudio,
      tVideo,
    ],
  )

  // ── 一轮（图片 / 音频：单条、多张、多模型都走这里）──────────────

  /**
   * 台面等着这一轮：每一格各自落定、各自更新，⛔ 不等最慢的那格。`success` 是最先出来的
   * 那一张。有一张成了就不报整轮失败；一张都没成才说第一条原因。
   */
  const awaitBenchRun = useCallback(
    async (
      run: ActiveRun,
      bench: BenchRun,
      runItem: (item: RunItem, index: number) => Promise<RunItemOutcome>,
    ): Promise<GenerationRecord | null> => {
      startTimer(run.startedAt)
      const outcomes: RunItemOutcome[] = []
      await Promise.all(
        run.items.map(async (item, index) => {
          outcomes.push(await runItem(item, index))
          bench.waiting.delete(item.id)
        }),
      )
      endBenchRun(bench)
      const success = outcomes.find((outcome) => outcome.status === 'completed')
      // 取消后又开了新的一轮：台上已经是别人的了。
      if (benchRunRef.current !== bench) return success?.generation ?? null

      const failure = outcomes.find((outcome) => outcome.status === 'failed')
      if (success) {
        setLastGeneration(success.generation)
        if (run.outputType === 'AUDIO') {
          notifySaved(success.generation, tStudio('generateSuccess'))
        }
      } else if (failure) {
        showFailure(failure)
      } else if (outcomes.some((outcome) => outcome.status === 'running')) {
        toast.info(tStudio('stillProcessingHint'))
      }
      return success?.generation ?? null
    },
    [endBenchRun, notifySaved, showFailure, startTimer, tStudio],
  )

  /** 单条时把服务端的排队 / 出图写到台面上（多格时各格自己说）。 */
  const benchStatusWriter = useCallback(
    (run: ActiveRun, bench: BenchRun) =>
      run.mode === 'single'
        ? (status: AsyncJobStatus) => {
            if (bench.busy) {
              setStage(status === 'IN_QUEUE' ? 'queued' : 'processing')
            }
          }
        : undefined,
    [],
  )

  const startRun = useCallback(
    (
      run: ActiveRun,
      submittedStage: GenerationStage,
      submit: (index: number) => Promise<JobSubmission>,
    ): Promise<GenerationRecord | null> => {
      const bench = beginBenchRun(run.items, 'generating')
      updateActiveRun(() => run)
      return awaitBenchRun(run, bench, async (item, index) => {
        const job = await submitJob(run, item, () => submit(index))
        if (job.status !== 'submitted') return job
        if (bench.busy) setStage(submittedStage)
        return followJob(run, item, {
          jobId: job.jobId,
          signal: job.signal,
          waitFirst: true,
          onStatus: benchStatusWriter(run, bench),
        })
      })
    },
    [
      awaitBenchRun,
      beginBenchRun,
      benchStatusWriter,
      followJob,
      submitJob,
      updateActiveRun,
    ],
  )

  /** 图片的一轮：`requests` 与格子一一对应。 */
  const startImageRun = useCallback(
    (
      run: Omit<ActiveRun, 'items' | 'startedAt' | 'outputType'>,
      requests: readonly StudioGenerateRequest[],
      items: readonly RunItem[],
    ): Promise<GenerationRecord | null> => {
      itemRequestsRef.current.clear()
      items.forEach((item, index) =>
        itemRequestsRef.current.set(item.id, { imageRequest: requests[index] }),
      )
      return startRun(
        {
          ...run,
          items: [...items],
          startedAt: Date.now(),
          outputType: 'IMAGE',
        },
        'processing',
        (index) => studioGenerateAPI(requests[index]),
      )
    },
    [startRun],
  )

  const generateImage = useCallback(
    (
      input: StudioGenerateRequest,
      operatorResultOwner?: StudioOperatorResultOwner,
    ): Promise<GenerationRecord | null> => {
      const item = newRunItem(input.modelId, operatorResultOwner, input)
      return startImageRun(
        {
          id: crypto.randomUUID(),
          mode: 'single',
          selectedItemId: item.id,
          prompt: input.freePrompt ?? '',
        },
        [input],
        [item],
      )
    },
    [startImageRun],
  )

  // ── B5: Variant generation (parallel seeds) ───────────────────

  const generateVariants = useCallback(
    (
      input: StudioGenerateRequest,
      count: number,
      operatorResultOwner?: StudioOperatorResultOwner,
      variantRequests?: readonly StudioGenerateRequest[],
    ): Promise<GenerationRecord | null> => {
      const runGroupId = crypto.randomUUID()
      const requests = Array.from({ length: count }, (_, index) => {
        const perTakeInput = variantRequests?.[index] ?? input
        return {
          ...perTakeInput,
          seed:
            perTakeInput.seed ?? Math.floor(Math.random() * VARIANT_MAX_SEED),
          runGroupId,
          runGroupType: 'variant' as const,
          runGroupIndex: index,
        }
      })
      return startImageRun(
        {
          id: runGroupId,
          mode: 'variant',
          selectedItemId: null,
          prompt: input.freePrompt ?? '',
        },
        requests,
        requests.map(() =>
          newRunItem(input.modelId, operatorResultOwner, input),
        ),
      )
    },
    [startImageRun],
  )

  // ── B5: Select variant winner ─────────────────────────────────

  const selectWinner = useCallback(
    async (generationId: string): Promise<void> => {
      const run = activeRunRef.current
      if (!run || (run.mode !== 'variant' && run.mode !== 'compare')) return

      // Optimistic update
      updateActiveRun(() => ({ ...run, selectedItemId: generationId }))

      const selectedGen = run.items.find(
        (item) => item.generation?.id === generationId,
      )?.generation
      if (selectedGen) {
        setLastGeneration(selectedGen)
      }

      const result = await studioSelectWinnerAPI({
        runGroupId: run.id,
        generationId,
      })
      if (!result.success) {
        toast.error(errText.generation(result, tStudio('generateFailed')))
      }
    },
    [errText, tStudio, updateActiveRun],
  )

  // ── B4: Compare generation (parallel models) ──────────────────

  const generateCompare = useCallback(
    (
      input: StudioGenerateRequest,
      models: CompareModelSelection[],
      perModelCount = 1,
      dialect: PromptDialect = DEFAULT_PROMPT_DIALECT,
      operatorResultOwner?: StudioOperatorResultOwner,
      variantRequests?: readonly StudioGenerateRequest[],
    ): Promise<GenerationRecord | null> => {
      const runGroupId = crypto.randomUUID()
      // 矩阵：模型 × 每模型张数。两个轴同时展开，而不是二选一 ——
      // 「一次多张」和「多模型各一张」本来就是同一个控件的两个轴，
      // 分成两条路径就永远表达不了「4 个模型各 2 张」。
      // 同模型的多张各配一个随机 seed（张数=1 时不发 seed，保持与
      // 单模型单张的请求逐字节一致）。
      const requests = models.flatMap((model, modelIdx) =>
        Array.from({ length: perModelCount }, (_, takeIdx) => ({
          // ⭐ 一条名单跑 N 个模型 —— **逐个裁剪**（D10 ② Q3）：不认识的
          // 专属键删掉、角色构图截到这家的上限、标签串翻成它自己的语法。
          ...tailorImageRequestToModel(
            {
              ...(variantRequests?.[takeIdx] ?? input),
              modelId: model.modelId,
            },
            dialect,
          ),
          apiKeyId: model.apiKeyId,
          ...(perModelCount > 1
            ? { seed: Math.floor(Math.random() * VARIANT_MAX_SEED) }
            : {}),
          runGroupId,
          runGroupType: 'compare' as const,
          runGroupIndex: modelIdx * perModelCount + takeIdx,
        })),
      )
      return startImageRun(
        {
          id: runGroupId,
          // 两种 mode 都渲染同一片图墙（CompareGrid）；mode 只用来区分
          // 「这一轮是不是矩阵」，与渲染选择无关。
          mode: models.length > 1 ? 'compare' : 'variant',
          selectedItemId: null,
          prompt: input.freePrompt ?? '',
        },
        requests,
        requests.map((request) =>
          newRunItem(request.modelId, operatorResultOwner, input),
        ),
      )
    },
    [startImageRun],
  )

  // ── Audio（单条与多条）────────────────────────────────────────

  const generateAudio = useCallback(
    (
      input: AudioGenerateInput,
      count: number,
      operatorResultOwner?: StudioOperatorResultOwner,
    ): Promise<GenerationRecord | null> => {
      const payload = buildAudioRequestPayload(input)
      const items = Array.from({ length: count }, () =>
        newRunItem(input.modelId, operatorResultOwner),
      )
      return startRun(
        {
          id: crypto.randomUUID(),
          mode: count > 1 ? 'variant' : 'single',
          items,
          selectedItemId: count > 1 ? null : items[0].id,
          prompt: input.freePrompt ?? '',
          startedAt: Date.now(),
          outputType: 'AUDIO',
        },
        'queued',
        () => generateAudioAPI(payload),
      )
    },
    [startRun],
  )

  // ── Video generation (queue + per-item polling) ───────────────

  /**
   * 提交一条视频任务并**立刻返回** —— 轮询在后台跑，结果落到它自己那个 item 上。
   * `isGenerating`（和台面的锁）只覆盖**提交**那几百毫秒，好让用户边等边再排一条；
   * 「有几条在跑」由 run items 自己表达，队列条渲染它们。
   *
   * 失败长在那一格上，可单条重试；提交就失败的另外记进 `error`（那是这一次动作的回应）。
   */
  const generateVideo = useCallback(
    async (
      params: GenerateVideoRequest,
      operatorResultOwner?: StudioOperatorResultOwner,
    ): Promise<null> => {
      const startedAt = Date.now()
      const item: RunItem = {
        ...newRunItem(params.modelId, operatorResultOwner),
        startedAt,
      }
      itemRequestsRef.current.set(item.id, { videoRequest: params })
      const bench = beginBenchRun([item], 'queued')
      // 同一批就接在现有队列后面；上一批是别的模态（或还没有批次）就新起一批。
      const queue = activeRunRef.current
      const run: ActiveRun =
        queue?.outputType === 'VIDEO'
          ? { ...queue, items: [...queue.items, item], prompt: params.prompt }
          : {
              id: crypto.randomUUID(),
              mode: 'single',
              items: [item],
              selectedItemId: null,
              prompt: params.prompt,
              startedAt,
              outputType: 'VIDEO',
            }
      updateActiveRun(() => run)

      const job = await submitJob(run, item, () => submitVideoAPI(params))
      endBenchRun(bench)
      if (job.status === 'submitted') {
        // 不 await：让按钮立刻可用，轮询自己把结果写回那一格。
        void followJob(run, item, {
          jobId: job.jobId,
          signal: job.signal,
          waitFirst: true,
        }).then((outcome) => presentLate(run, outcome))
      } else if (job.status === 'failed' && benchRunRef.current === bench) {
        showFailure(job)
      }
      return null
    },
    [
      beginBenchRun,
      endBenchRun,
      followJob,
      presentLate,
      showFailure,
      submitJob,
      updateActiveRun,
    ],
  )

  // ── Unified entry point ───────────────────────────────────────

  const generate = useCallback(
    async (input: UnifiedGenerateInput): Promise<GenerationRecord | null> => {
      if (benchRunRef.current?.busy) return null
      lastRequestRef.current = input
      if (input.mode === 'image' && input.image) {
        // Image Studio no longer consumes LoRA — the LoRA domain owns its own
        // generation surface and injects loras there (see lora-domain-split).
        const dialect = input.promptDialect ?? DEFAULT_PROMPT_DIALECT
        const count = input.variantCount ?? 1
        announceDroppedLoras(input.image.freePrompt, (names) =>
          tStudio('loraDroppedNote', { names }),
        )
        // 有额外模型 → 走矩阵（模型 × 张数）。单模型多张仍走 generateVariants，
        // 两者的 item 形状一致，图墙那一片会把它们合成同一个渲染。
        // ⚠ 矩阵那条**不在这里裁剪** —— 每一格的型号不同，裁剪逐格发生。
        if (input.compareModels?.length) {
          return generateCompare(
            input.image,
            input.compareModels,
            count,
            dialect,
            input.operatorResultOwner,
            input.imageVariants,
          )
        }
        // 单模型：型号就是 `input.image.modelId`，在这里裁一次就够了。
        const image = tailorImageRequestToModel(input.image, dialect)
        if (count > 1) {
          const tailoredVariants = input.imageVariants?.map((variant) =>
            tailorImageRequestToModel(variant, dialect),
          )
          return generateVariants(
            image,
            count,
            input.operatorResultOwner,
            tailoredVariants,
          )
        }
        return generateImage(image, input.operatorResultOwner)
      }
      if (input.mode === 'video' && input.video) {
        return generateVideo(input.video, input.operatorResultOwner)
      }
      if (input.mode === 'audio' && input.audio) {
        return generateAudio(
          input.audio,
          input.audio.variantCount ?? 1,
          input.operatorResultOwner,
        )
      }
      return null
    },
    [
      generateImage,
      generateVariants,
      generateCompare,
      generateVideo,
      generateAudio,
      tStudio,
    ],
  )

  const retry = useCallback(
    async (): Promise<GenerationRecord | null> =>
      lastRequestRef.current ? generate(lastRequestRef.current) : null,
    [generate],
  )

  /**
   * 队列里还在跑的条数 —— 队列闸与「再排一条」的按钮态都读它。
   *
   * ⚠ 只数**当前批次且是视频**的：三个模态共用一个 `activeRun` 槽，不加模态守卫
   * 会把上一批图片也数进来。
   */
  const activeVideoJobCount =
    activeRun?.outputType === 'VIDEO'
      ? activeRun.items.filter((item) => item.status === 'generating').length
      : 0

  /**
   * 还能不能再排一条。
   *
   * ⚠ 判据取 `MAX_ACTIVE_JOBS_PER_USER`（4）—— 它服务端只管**平台出资**的请求，
   * BYOK 不受限，所以前端这道闸对自带 key 的用户偏严。宁可偏严：多拦一条比让
   * 第 5 条吃 429、在队列里显示成一个没人看得懂的失败要好。真要放开，得先让
   * 前端拿得到出资方（`isPlatformFunded` 今天只在服务端读）。
   */
  const canQueueMoreVideo =
    activeVideoJobCount < PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER

  /**
   * 重试队列里的某一条 —— 用**它自己**当初的参数重放，原地换成新的一条。
   */
  const retryVideoQueueItem = useCallback(
    async (itemId: string): Promise<void> => {
      const params = itemRequestsRef.current.get(itemId)?.videoRequest
      if (!params || benchRunRef.current?.busy) return
      // 先把失败那条摘掉，再排一条新的：留着旧的会让队列里出现两条同义项，
      // 而它们的 jobId 不同、状态各自演进，读起来像「重试了两次」。
      updateActiveRun((run) =>
        run
          ? { ...run, items: run.items.filter((item) => item.id !== itemId) }
          : run,
      )
      itemRequestsRef.current.delete(itemId)
      await generateVideo(params)
    },
    [generateVideo, updateActiveRun],
  )

  /**
   * 图墙里失败的那一格原地再来一次（加载态 A「失败就地说」，owner 2026-09-27）：用
   * **它自己**当初发出去的那份请求重放（同一个模型、同一个 seed、同一个批次位置），
   * 格子回到生成中、线从 0 重新走（计时锚点换成这一格自己的 `startedAt`），成了就
   * 长在原处，别的格子不动。
   * ⚠ 这一轮早已收尾：⛔ 碰全局 isGenerating / 计时 —— 输入框照样能发下一轮。
   */
  const retryRunItem = useCallback(
    async (itemId: string): Promise<void> => {
      const run = activeRunRef.current
      const failed = run?.items.find((item) => item.id === itemId)
      const request = itemRequestsRef.current.get(itemId)?.imageRequest
      if (!run || failed?.status !== 'failed' || !request) return
      const item = toGeneratingRunItem({ ...failed, startedAt: Date.now() })
      updateActiveRunItem(itemId, () => item)

      const job = await submitJob(run, item, () => studioGenerateAPI(request))
      if (job.status !== 'submitted') return
      const outcome = await followJob(run, item, {
        jobId: job.jobId,
        signal: job.signal,
        waitFirst: true,
      })
      if (outcome.status === 'completed') {
        // 整轮都失败时挂过的那句原因不再成立（这一轮有图了）。
        setError(null)
        setErrorCode(null)
      } else if (outcome.status === 'running') {
        toast.info(tStudio('stillProcessingHint'))
      }
    },
    [followJob, submitJob, tStudio, updateActiveRunItem],
  )

  /**
   * 取消几条：本地当场有反应，服务端那几条真停掉。
   *
   * 视频队列是横滑/纵列条目，摘掉一条不影响版面；图片/音频的图墙是**固定格数**，摘掉
   * 一格会塌陷、错位到看不出「取消了第几张」，所以原地标成 `cancelled`。
   * 台面等着的都取消了就当场放开，马上能再点生成（⛔ 不说成失败）。
   */
  const cancelRunItems = useCallback(
    (itemIds: readonly string[]): void => {
      const run = activeRunRef.current
      if (!run || itemIds.length === 0) return
      const targets = run.items.filter((item) => itemIds.includes(item.id))

      updateActiveRun(() => ({
        ...run,
        items:
          run.outputType === 'VIDEO'
            ? run.items.filter((item) => !targets.includes(item))
            : run.items.map((item) =>
                targets.includes(item) && isUnfinished(item)
                  ? toCancelledRunItem(item)
                  : item,
              ),
      }))

      const submitted = targets.flatMap((item) => {
        const jobId = jobIdsRef.current.get(item.id)
        return jobId ? [{ item, jobId }] : []
      })
      const bench = benchRunRef.current
      for (const { id } of targets) {
        followersRef.current.get(id)?.abort(STOP_REASONS.cancel)
        releaseJob(run, id)
        bench?.waiting.delete(id)
      }
      if (bench?.waiting.size === 0) endBenchRun(bench)
      if (submitted.length > 0) void cancelJobs(run, submitted)
    },
    [cancelJobs, endBenchRun, releaseJob, updateActiveRun],
  )

  const cancelRunItem = useCallback(
    (itemId: string): void => cancelRunItems([itemId]),
    [cancelRunItems],
  )

  /** 取消整轮里**还没结束**的条目。已完成 / 已失败 / 已取消的原地不动。 */
  const cancelAllRunItems = useCallback((): void => {
    cancelRunItems(
      (activeRunRef.current?.items ?? [])
        .filter(isUnfinished)
        .map((item) => item.id),
    )
  }, [cancelRunItems])

  /** 清空台面。在跑的只是不再看着（任务照跑，结果进素材库）。 */
  const reset = useCallback(() => {
    for (const follower of followersRef.current.values()) {
      follower.abort(STOP_REASONS.leave)
    }
    followersRef.current.clear()
    jobIdsRef.current.clear()
    benchRunRef.current = null
    lastRequestRef.current = null
    stopTimer()
    updateActiveRun(() => null)
    setIsGenerating(false)
    setStage('idle')
    setElapsedSeconds(0)
    setError(null)
    setErrorCode(null)
    setLastGeneration(null)
  }, [stopTimer, updateActiveRun])

  // ── 刷新、离开再回来：接着看 ───────────────────────────────────

  const adoptRuns = useEffectEvent((remembered: readonly RememberedRun[]) => {
    remembered.forEach((stored, position) => {
      const items = [...stored.items].sort(
        (a, b) => (a.index ?? 0) - (b.index ?? 0),
      )
      const run: ActiveRun = {
        id: stored.id,
        mode: stored.mode,
        items: items.map((item) => ({
          ...newRunItem(
            item.modelId,
            item.operatorResultOwner,
            item.imageRequest,
          ),
          id: item.id,
          startedAt: item.startedAt,
        })),
        selectedItemId:
          stored.mode === 'single' && stored.outputType !== 'VIDEO'
            ? items[0].id
            : null,
        prompt: stored.prompt,
        startedAt: stored.startedAt,
        outputType: stored.outputType,
      }
      for (const { id, jobId, imageRequest, videoRequest } of items) {
        itemRequestsRef.current.set(id, { imageRequest, videoRequest })
        jobIdsRef.current.set(id, jobId)
      }
      const follow = (
        item: RunItem,
        index: number,
        onStatus?: (status: AsyncJobStatus) => void,
      ) => {
        const controller = new AbortController()
        followersRef.current.set(item.id, controller)
        return followJob(run, item, {
          jobId: items[index].jobId,
          signal: controller.signal,
          onStatus,
        })
      }

      // 台上放最近的那一轮；更早的只在后台跟到有结局。
      const onStage = position === 0 && !activeRunRef.current
      if (onStage) updateActiveRun(() => run)
      const { MAX_POLL_ATTEMPTS, POLL_INTERVAL_MS } = jobPolling(run.outputType)
      const awaited =
        onStage &&
        run.outputType !== 'VIDEO' &&
        Date.now() - run.startedAt < MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS
      if (!awaited) {
        run.items.forEach((item, index) => {
          void follow(item, index).then((outcome) => presentLate(run, outcome))
        })
        return
      }
      const [{ imageRequest, operatorResultOwner }] = items
      if (run.mode === 'single' && imageRequest) {
        lastRequestRef.current = {
          mode: 'image',
          image: imageRequest,
          operatorResultOwner,
        }
      }
      const bench = beginBenchRun(run.items, 'processing')
      const onStatus = benchStatusWriter(run, bench)
      void awaitBenchRun(run, bench, (item, index) =>
        follow(item, index, onStatus),
      )
    })
  })

  // 离开这一页：手上的都放下（在跑的已经记着）。
  useEffect(() => reset, [reset])

  useEffect(() => {
    // 登录状态还没读到时先不动：⛔ 把这一会儿里点的那一次清掉。
    if (!memoryKey) return
    let left = false
    void claimRememberedRuns(memoryKey).then((runs) => {
      if (!left) adoptRuns(runs)
    })
    return () => {
      left = true
      // 换了账号：台面清空，⛔ 上一个人的结果留给下一个人看。
      reset()
    }
  }, [memoryKey, reset])

  return {
    isGenerating,
    stage,
    elapsedSeconds,
    error,
    errorCode,
    lastGeneration,
    generate,
    retry,
    reset,
    activeRun,
    selectWinner,
    activeVideoJobCount,
    canQueueMoreVideo,
    retryVideoQueueItem,
    retryRunItem,
    cancelRunItem,
    cancelAllRunItems,
  }
}
