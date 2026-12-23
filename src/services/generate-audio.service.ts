import 'server-only'

import { z } from 'zod'

import { VERCEL_FUNCTION } from '@/constants/config'
import {
  EXECUTION_INTERNAL,
  EXECUTION_OUTBOX_KINDS,
  EXECUTION_WORKER,
  EXECUTION_WORKFLOW_IDS,
} from '@/constants/execution'
import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import type { SpeakSource } from '@/constants/studio-operator-voice'
import { getExecutionModelId, getModelById } from '@/constants/models'
import {
  AUDIO_EMOTION_PROMPTS,
  AUDIO_PACE_SPEED,
  AUDIO_STYLE,
} from '@/constants/voice-cards'
import {
  AUDIO_EXPRESSIVENESS,
  AUDIO_EXPRESSIVENESS_VALUES,
  AUDIO_KIND,
  EXPRESSIVENESS_TO_FISH_TEMPERATURE,
  TTS_REFERENCE_TEXT_MAX_CHARS,
  type AudioExpressivenessTier,
} from '@/constants/audio-options'
import {
  FISH_AUDIO_SPEECH_MODEL_IDS,
  resolveAudioKind,
  resolveAudioTextLimit,
} from '@/constants/models/audio'
import {
  AI_ADAPTER_TYPES,
  getProviderLabel,
  type ProviderConfig,
} from '@/constants/providers'
import { GENERATED_RESULT_DOWNLOAD } from '@/constants/uploads'
import type {
  AudioStatusResponseData,
  AudioSubmitResponseData,
  GenerateAudioRequest,
  GenerationRecord,
  WorkerRunContext,
} from '@/types'
import { AudioVoiceMetaSchema } from '@/lib/audio-voice-meta'
import { getProviderAdapter } from '@/services/providers/registry'
import {
  ProviderError,
  type ProviderAudioResult,
} from '@/services/providers/types'
import {
  fetchAsBuffer,
  generateStorageKey,
  uploadToR2,
} from '@/services/storage/r2'
import {
  completeGenerationJob,
  createApiUsageEntry,
  createGenerationJob,
  failGenerationJob,
} from '@/services/usage.service'
import { createGeneration } from '@/services/generation.service'
import { buildGenerationFailureResponseFields } from '@/services/generation-failure-response.service'
import {
  getImageInputCount,
  parseWorkerJobMetadata,
} from '@/services/execution-callback.service'
import {
  resolveGenerationRoute,
  GenerateImageServiceError,
  type ResolvedGenerationRoute,
} from '@/services/image/generate-image.service'
import {
  buildInternalUrl,
  shouldUseInlineExecutionFallback,
} from '@/services/execution-worker.service'
import {
  annotateExecutionOutbox,
  completeExecutionOutbox,
  createExecutionOutbox,
  failExecutionOutbox,
  failExpiredExecutionOutbox,
  tryClaimExecutionOutbox,
} from '@/services/execution-outbox.service'
import {
  createWorkerGenerationJob,
  dispatchWorkerRunDurably,
} from '@/services/worker-dispatch-outbox.service'
import { getApiKeyValueById } from '@/services/apiKey.service'
import { ensureUser } from '@/services/user.service'
import { reconcileActiveGenerationJob } from '@/services/execution-sweeper.service'
import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { getRequestTimeLeftMs } from '@/lib/request-deadline'
import { withRetry } from '@/lib/with-retry'
import { getCircuitBreaker } from '@/lib/circuit-breaker'
import { getSystemApiKey } from '@/lib/platform-keys'
import {
  GENERATION_STAGE,
  GenerationStageTimer,
  withGenerationObservability,
} from '@/lib/generation-observability'

const AI_ADAPTER_TYPE_VALUES = Object.values(AI_ADAPTER_TYPES) as [
  AI_ADAPTER_TYPES,
  ...AI_ADAPTER_TYPES[],
]

const AudioRouteIdentitySchema = z.object({
  modelId: z.string().min(1),
  adapterType: z.enum(AI_ADAPTER_TYPE_VALUES),
  provider: z.string().min(1),
  providerConfig: z
    .object({
      label: z.string().min(1),
      baseUrl: z.string().url(),
    })
    .optional(),
  apiKeyId: z.string().min(1).nullable().optional(),
  isFreeGeneration: z.boolean().optional(),
  /** 库里配的执行端点 id；老任务没存就按内置目录推。 */
  externalModelId: z.string().min(1).optional(),
})

type AudioRouteIdentity = z.infer<typeof AudioRouteIdentitySchema>

const AudioQueueRequestSchema = z.object({
  requestId: z.string().min(1),
  statusUrl: z.string().url(),
  responseUrl: z.string().url(),
})

type AudioQueueRequest = z.infer<typeof AudioQueueRequestSchema>

const AudioQueueMetadataSchema = z
  .object({
    requestId: z.string().min(1).optional(),
    statusUrl: z.string().url().optional(),
    responseUrl: z.string().url().optional(),
    route: AudioRouteIdentitySchema,
    workerManaged: z.boolean().optional(),
    outputType: z.literal('AUDIO').optional(),
    workflowInstanceId: z.string().min(1).optional(),
    audioFormat: z.string().min(1).optional(),
  })
  .extend(AudioVoiceMetaSchema.shape)

type AudioQueueMetadata = z.infer<typeof AudioQueueMetadataSchema>

/**
 * 只有服务端内部调用方给的附加信息（⛔ 进 `GenerateAudioRequestSchema`：
 * 音频工作台的公开接口不该能自称「助手念的」）。
 */
export interface AudioGenerationOptions {
  /**
   * 谁要念的 → `snapshot.speakSource`。只穿同步路与 Worker 路：`/api/assistant/speak`
   * 只用 Fish 语音档，走不到 fal 的 outbox 队列路。
   */
  speakSource?: SpeakSource
  /** 提交去重给的任务 id（`submitOnce`）。 */
  jobId?: string
}

const AudioSubmitOutboxPayloadSchema = z.object({
  prompt: z.string().min(1),
  voiceId: z.string().min(1).max(200).optional(),
  emotion: z.string().min(1).optional(),
  expressiveness: z.enum(AUDIO_EXPRESSIVENESS_VALUES).optional(),
  pace: z.string().min(1).optional(),
  pauseMarkers: z.array(z.string().min(1)).optional(),
  pronunciationDictionary: z.record(z.string(), z.string()).optional(),
  speed: z.number().min(0.5).max(2.0).optional(),
  volume: z.number().min(-20).max(20).optional(),
  normalizeLoudness: z.boolean().optional(),
  normalizeText: z.boolean().optional(),
  withTimestamps: z.boolean().optional(),
  format: z.string().min(1).optional(),
  sampleRate: z.number().int().min(8000).max(48000).optional(),
  mp3Bitrate: z.number().optional(),
  opusBitrate: z.number().optional(),
  latency: z.string().min(1).optional(),
  temperature: z.number().min(0).max(1).optional(),
  topP: z.number().min(0).max(1).optional(),
  chunkLength: z.number().int().min(100).max(300).optional(),
  repetitionPenalty: z.number().min(1).max(2).optional(),
  speakerVoiceIds: z.array(z.string().min(1).max(200)).optional(),
  referenceAudioUrl: z.string().url().optional(),
  referenceText: z.string().trim().max(TTS_REFERENCE_TEXT_MAX_CHARS).optional(),
})

type AudioSubmitOutboxPayload = z.infer<typeof AudioSubmitOutboxPayloadSchema>

interface AudioExecutionOutboxState {
  id: string
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'
  payload: unknown
  result: unknown
  leaseExpiresAt: Date | null
  lastError: string | null
}

interface AudioJobState {
  id: string
  userId: string
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
  modelId: string
  adapterType: string
  provider: string
  prompt: string | null
  externalRequestId: string | null
  createdAt: Date
  generation: {
    id: string
    createdAt: Date
    outputType: string
    status: string
    url: string
    storageKey: string
    mimeType: string
    width: number
    height: number
    duration?: number | null
    prompt: string
    negativePrompt?: string | null
    model: string
    provider: string
    requestCount: number
    isPublic: boolean
    isPromptPublic: boolean
    userId?: string | null
  } | null
  executionOutbox: AudioExecutionOutboxState | null
}

type ReadyAudioQueueMetadata = AudioQueueMetadata & AudioQueueRequest

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasCjkCharacters(value: string): boolean {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(value)
}

function buildPronunciationRegex(word: string): RegExp {
  const escaped = escapeRegExp(word)
  if (hasCjkCharacters(word)) {
    return new RegExp(escaped, 'g')
  }

  return new RegExp(`\\b${escaped}\\b`, 'gi')
}

function applyPronunciationDictionary(
  prompt: string,
  dictionary?: Record<string, string>,
): string {
  if (!dictionary) {
    return prompt
  }

  return Object.entries(dictionary).reduce((currentPrompt, [word, spoken]) => {
    const normalizedWord = word.trim()
    const normalizedSpoken = spoken.trim()
    if (!normalizedWord || !normalizedSpoken) {
      return currentPrompt
    }

    return currentPrompt.replace(
      buildPronunciationRegex(normalizedWord),
      normalizedSpoken,
    )
  }, prompt)
}

/**
 * Fish 的短停标记。文档 Pause & Break Markers 一节只有两个：`[break]`（brief pause）
 * 与 `[long-break]`（extended pause）。
 */
const FISH_PAUSE_MARKER = '[break]'

function getPauseSentenceIndex(marker: string): number | null {
  const match = /^after_sentence_(\d+)$/.exec(marker)
  if (!match) {
    return null
  }

  const value = Number(match[1])
  return Number.isInteger(value) && value > 0 ? value - 1 : null
}

function applyPauseMarkers(prompt: string, markers?: string[]): string {
  if (!markers || markers.length === 0) {
    return prompt
  }

  const pauseIndexes = new Set(
    markers
      .map(getPauseSentenceIndex)
      .filter((index): index is number => index !== null),
  )
  if (pauseIndexes.size === 0) {
    return prompt
  }

  const sentenceParts = prompt.match(/[^.!?。！？]+[.!?。！？]?/g)
  if (!sentenceParts || sentenceParts.length < 2) {
    return prompt
  }

  /*
   * ⚠ 停顿用 Fish 的 `[break]` 标记，**不是换行符**。
   *
   * 原先这里插的是 `\n\n`，那是我们自己发明的——Fish 文档的 Pause & Break Markers
   * 一节里只有 `[break]`（短停）与 `[long-break]`（长停），换行符不在任何一类标记
   * 里，也没有任何一处说它会产生停顿。
   *
   * 用短停而不是长停：这个功能在界面上叫「停顿位置」（第 1/2/3 句后），是句间的
   * 换气，不是段落级的静默。
   */
  /*
   * ⚠ 每段**原样保留**、用空串拼回去，不要 `trim()` 再 `join(' ')`。
   *
   * 那样写在英文里看不出问题（句间本来就有空格），中文里却会凭空插进一堆空格：
   * 「第一句。第二句。」变成「第一句。 第二句。」。同 `applyAudioStylePrompt` 的
   * 那条原则——**别往用户的字里塞他没打的字符**。
   *
   * 正则把整段文本切完不丢字符，所以空串拼接 = 原文 + 插进去的标记。
   */
  return sentenceParts
    .map((part, index) =>
      pauseIndexes.has(index) ? `${part}${FISH_PAUSE_MARKER}` : part,
    )
    .join('')
}

/**
 * 首字属于**没有词间空格的书写系统**（中日文假名与汉字）。
 *
 * Fish 文档的示例全是英文（`[happy] What a wonderful day!`），那个空格本来就是英文的
 * 词间分隔；中日文里它是凭空多出来的一个字符。
 */
const CJK_FIRST_CHAR = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/**
 * 把情感编成 Fish S2 的 `[bracket]` 提示词，**只在开头插一次**。
 *
 * ⚠⚠ **别拿音频长度去证这两条。** 2026-08-30 我先用单样本的 mp3 字节数得出过
 * 「逐句 +21%、空格 +7%」的结论，**是错的**：同一段文本、同一音色、同样不带标记
 * 连跑五次是 68544 / 72306 / 78157 / 71052 / 73977——`temperature 0.7` 是采样，
 * **噪声底就有 ±7%**。补足重复样本后三组区间几乎完全重叠。
 *
 * 所以下面两条的依据**只是 Fish 文档 + 取舍判断**，不是实测：
 *
 * ① **只插一次，不逐句。** 文档自相拉扯：Do 说「repeat the marker for each new
 *    sentence if you want to maintain that emotion」，Don't 又说「Don't overuse
 *    emotion tags in short text」。一条台词就是一句短文本，所以选了后者。
 *    ⚠ 代价是很长的多句台词情感可能在后半段淡掉。**这条是可逆的取舍**，
 *    要改回逐句就把 `/g` 加回去、并把 `^` 换成句边界。
 *
 * ② **中日文不加那个空格。** 理由不是「更快」，而是**别往用户的字里塞他没打的
 *    字符**：文档示例里那个空格是英文的词间分隔，中文里它是一个可见的多余字符。
 *    英文保留空格（文档示例如此）。
 */
export function applyAudioStylePrompt(
  prompt: string,
  emotion?: string,
): string {
  if (!emotion) {
    return prompt
  }

  const stylePrompt =
    AUDIO_EMOTION_PROMPTS[emotion as keyof typeof AUDIO_EMOTION_PROMPTS]
  if (!stylePrompt) {
    return prompt
  }

  // 无 `/g`：只替换第一处，也就是全文的第一个非空白字符。
  return prompt.replace(/^(\s*)(\S)/, (_match, lead: string, first: string) => {
    const gap = CJK_FIRST_CHAR.test(first) ? '' : ' '
    return `${lead}[${stylePrompt}]${gap}${first}`
  })
}

/**
 * Resolve the concrete expressiveness tier that adapters compile into
 * provider params. An explicit tier from the UI wins; otherwise `auto` (or
 * absent) resolves from emotion intent — emotion present → dramatic (Creative),
 * no emotion → natural. See EXPRESSIVENESS_TO_* maps in audio-options.
 */
function resolveExpressivenessTier(request: {
  emotion?: string
  expressiveness?: string
}): AudioExpressivenessTier {
  const explicit = request.expressiveness
  if (
    explicit === AUDIO_EXPRESSIVENESS.RESTRAINED ||
    explicit === AUDIO_EXPRESSIVENESS.NATURAL ||
    explicit === AUDIO_EXPRESSIVENESS.DRAMATIC
  ) {
    return explicit
  }

  const hasEmotion =
    Boolean(request.emotion) && request.emotion !== AUDIO_STYLE.NONE
  return hasEmotion
    ? AUDIO_EXPRESSIVENESS.DRAMATIC
    : AUDIO_EXPRESSIVENESS.NATURAL
}

function buildProviderPrompt(request: {
  prompt: string
  emotion?: string
  pronunciationDictionary?: Record<string, string>
  pauseMarkers?: string[]
}): string {
  return applyAudioStylePrompt(
    applyPauseMarkers(
      applyPronunciationDictionary(
        request.prompt,
        request.pronunciationDictionary,
      ),
      request.pauseMarkers,
    ),
    request.emotion,
  )
}

/**
 * 表现力折算成 Fish 的 `temperature`。
 *
 * ⚠ **必须在服务端折算，不能把 `expressiveness` 透传下去。**
 *
 * 同步路径（`adapter.generateAudio`）里 adapter 自己会折算，但 worker 那条路的
 * `providerInput` 只认 `temperature`——2026-08-30 审计发现：worker 从来就没收到过
 * `expressiveness`，也不做映射，于是**配音间参数面板里那四档表现力点了等于没点**，
 * temperature 一直落在 Fish 默认 0.7。而 `canSubmitAudioViaExecutionWorker()` 只要
 * 有可解析的 key 就走 worker，也就是绝大多数请求。
 *
 * 在这里折算 = 两条路语义一次对齐，且不用给 worker 契约加新字段。
 * 用户在高级设置里手填的 `temperature` 永远优先。
 */
function resolveFishTemperature(request: {
  emotion?: string
  expressiveness?: string
  temperature?: number
}): number | undefined {
  if (request.temperature !== undefined) return request.temperature
  return EXPRESSIVENESS_TO_FISH_TEMPERATURE[resolveExpressivenessTier(request)]
}

function resolveAudioSpeed(request: {
  pace?: string
  speed?: number
}): number | undefined {
  if (request.speed !== undefined) {
    return request.speed
  }

  if (request.pace && request.pace in AUDIO_PACE_SPEED) {
    return AUDIO_PACE_SPEED[request.pace as keyof typeof AUDIO_PACE_SPEED]
  }

  return undefined
}

function canSubmitAudioViaExecutionWorker(route: {
  modelId: string
  adapterType: AI_ADAPTER_TYPES
  resolvedApiKeyId?: string | null
  isFreeGeneration?: boolean
}): boolean {
  const hasWorkerResolvableKey =
    Boolean(route.resolvedApiKeyId) || route.isFreeGeneration === true
  if (!hasWorkerResolvableKey) return false

  return (
    route.adapterType === AI_ADAPTER_TYPES.FISH_AUDIO &&
    FISH_AUDIO_SPEECH_MODEL_IDS.includes(route.modelId)
  )
}

function assertFishAudioVoiceInput(request: GenerateAudioRequest): void {
  const hasVoiceId = typeof request.voiceId === 'string'
  const hasSpeakerVoiceIds =
    Array.isArray(request.speakerVoiceIds) && request.speakerVoiceIds.length > 0
  const hasReferencePair =
    typeof request.referenceAudioUrl === 'string' &&
    typeof request.referenceText === 'string' &&
    request.referenceText.trim().length > 0

  if (hasVoiceId || hasSpeakerVoiceIds || hasReferencePair) return

  throw new GenerateImageServiceError(
    'VALIDATION_ERROR',
    'Fish Audio requires a voice ID or a reference audio/transcript pair',
    400,
  )
}

/** 音频出好之后，存 R2 和写库要留的时间。 */
const SYNC_AUDIO_FINALIZE_MARGIN_MS = 20_000

/**
 * 当场等音频出完的那几条路共用（语音 / 音效 / 配乐）：
 * - 总时限按函数还剩多少时间算，到点我们先停、任务如实判失败，⛔ 等平台把函数杀掉
 *   （那样任务一直停在 RUNNING）。
 * - 只重试 429 / 503（对方明说没接，和 Worker 同一条规矩）。断线、超时的那次可能已经在出、
 *   已经计费，再投就是再付一次钱。
 */
async function requestSyncAudio(
  provider: string,
  label: string,
  request: (signal: AbortSignal) => Promise<ProviderAudioResult>,
): Promise<ProviderAudioResult> {
  const timeLeftMs =
    getRequestTimeLeftMs() ?? VERCEL_FUNCTION.DEFAULT_MAX_DURATION_S * 1000
  const signal = AbortSignal.timeout(
    Math.max(timeLeftMs - SYNC_AUDIO_FINALIZE_MARGIN_MS, 0),
  )
  try {
    return await withRetry(() => request(signal), {
      label: `${provider}/${label}`,
      isRetryable: (error) =>
        error instanceof ProviderError &&
        (error.status === 429 || error.status === 503),
    })
  } catch (error) {
    if (!(error instanceof Error && error.name === 'TimeoutError')) throw error
    // 固定英文：`generation-errors.ts` 靠它认成「我们先停止等待」，⛔ 说成服务商超时。
    throw new ProviderError(provider, 504, error.message, {
      message: `Generation wait limit reached: ANTEI stopped waiting for ${provider}; the provider may still be processing this job.`,
    })
  }
}

/**
 * Generate speech synchronously (ElevenLabs v3, or Fish Audio without a
 * worker-resolvable key — returns audio bytes immediately) and persist it as an
 * already-COMPLETED job, so the poll-based client resolves it on the first
 * status check. Flow: validate → resolve route → adapter.generateAudio() →
 * upload R2 → create + complete job.
 */
export async function generateAudioForUser(
  clerkId: string,
  request: GenerateAudioRequest,
  options: AudioGenerationOptions = {},
): Promise<AudioSubmitResponseData> {
  const timer = new GenerationStageTimer({
    outputType: 'AUDIO',
    modelId: request.modelId,
  })

  const { userId, route, adapter, providerLabel } = await timer.measure(
    GENERATION_STAGE.AUTH_ROUTE_RESOLVE,
    async () => {
      const ensuredUser = await ensureUser(clerkId)
      const ensuredUserId = ensuredUser.id

      const resolvedRoute = await resolveGenerationRoute(ensuredUserId, {
        modelId: request.modelId,
        apiKeyId: request.apiKeyId,
      })

      const providerAdapter = getProviderAdapter(resolvedRoute.adapterType)
      if (!providerAdapter?.generateAudio) {
        throw new GenerateImageServiceError(
          'UNSUPPORTED_MODEL',
          'This model does not support audio generation',
          400,
        )
      }

      return {
        dbUser: ensuredUser,
        userId: ensuredUserId,
        route: resolvedRoute,
        adapter: providerAdapter,
        providerLabel: getProviderLabel(resolvedRoute.providerConfig),
      }
    },
  )

  timer.setContext({
    modelId: route.modelId,
    adapterType: route.adapterType,
    provider: providerLabel,
    routeKind: route.isFreeGeneration ? 'free-tier' : 'user-key',
  })

  const job = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    createGenerationJob({
      id: options.jobId,
      userId,
      adapterType: route.adapterType,
      provider: providerLabel,
      modelId: route.modelId,
      outputType: 'AUDIO',
      // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
      isPlatformFunded: !route.resolvedApiKeyId,
    }),
  )
  timer.setContext({ jobId: job.id })

  try {
    const providerPrompt = buildProviderPrompt(request)
    const speed = resolveAudioSpeed(request)
    const breaker = getCircuitBreaker(route.adapterType)
    const result = await timer.measure(GENERATION_STAGE.PROVIDER_SUBMIT, () =>
      breaker.call(() =>
        requestSyncAudio(providerLabel, 'audio', (signal) =>
          adapter.generateAudio!({
            prompt: providerPrompt,
            // Fish (and others) need the provider execution id (e.g. s2.1-pro),
            // not the stable catalog key (fish-audio-s2-pro).
            modelId: getExecutionModelId(route.modelId),
            providerConfig: route.providerConfig,
            apiKey: route.apiKey,
            voiceId: request.voiceId,
            speakerVoiceIds: request.speakerVoiceIds,
            referenceAudioUrl: request.referenceAudioUrl,
            referenceText: request.referenceText,
            speed,
            volume: request.volume,
            normalizeLoudness: request.normalizeLoudness,
            normalizeText: request.normalizeText,
            withTimestamps: request.withTimestamps,
            format: request.format,
            sampleRate: request.sampleRate,
            mp3Bitrate: request.mp3Bitrate,
            opusBitrate: request.opusBitrate,
            latency: request.latency,
            temperature: request.temperature,
            topP: request.topP,
            chunkLength: request.chunkLength,
            repetitionPenalty: request.repetitionPenalty,
            expressiveness: resolveExpressivenessTier(request),
            signal,
          }),
        ),
      ),
    )

    // Upload audio to R2
    const { buffer, mimeType } = await timer.measure(
      GENERATION_STAGE.RESULT_DOWNLOAD,
      () => fetchAsBuffer(result.audioUrl, GENERATED_RESULT_DOWNLOAD),
    )
    const storageKey = generateStorageKey('AUDIO', userId, result.format)
    const permanentUrl = await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
      uploadToR2({
        data: buffer,
        key: storageKey,
        mimeType,
      }),
    )

    const generation = await timer.measure(
      GENERATION_STAGE.DB_FINALIZE,
      async () => {
        const createdGeneration = await createGeneration({
          userId,
          outputType: 'AUDIO',
          url: permanentUrl,
          storageKey,
          mimeType,
          // Cover follows BY REFERENCE — store the URL on previewUrl with no
          // storage key (no R2 copy). The asset browser reads previewUrl as the
          // audio cover; an absent cover stays editable in the asset library.
          previewUrl: request.coverImageUrl,
          width: 0,
          height: 0,
          duration: result.duration,
          prompt: request.prompt,
          model: route.modelId,
          provider: providerLabel,
          requestCount: result.requestCount,
          isFreeGeneration: route.isFreeGeneration,
          snapshot: withGenerationObservability(
            {
              audioFormat: result.format,
              providerPrompt,
              voiceId: request.voiceId,
              // 说话人的**名字**。素材库一直能拿到音色的脸（previewUrl）和 id，
              // 却没有名字可印——`voiceId` 是给 provider 看的句柄，不是给人看的。
              // ⚠ Fish 带用户 key 时走 Worker（`submitAudioWorkerRun`），那条路由
              // 回调落库，同形字段经 `audio-voice-meta.ts` 穿过去；outbox 那条异步
              // 队列路只带 voiceId。
              voiceName: request.voiceName,
              // 谁要念的（助手念回复 / 配音台）—— 和 Worker 那条路同形，见 `audio-voice-meta.ts`。
              ...(options.speakSource
                ? { speakSource: options.speakSource }
                : {}),
              timestamps: result.timestamps,
            },
            timer,
          ),
        })

        await completeGenerationJob(job.id, {
          generationId: createdGeneration.id,
          requestCount: result.requestCount,
        })

        await createApiUsageEntry({
          userId,
          generationId: createdGeneration.id,
          generationJobId: job.id,
          adapterType: route.adapterType,
          provider: providerLabel,
          modelId: route.modelId,
          requestCount: result.requestCount,
          durationMs: timer.elapsedMs(),
          wasSuccessful: true,
        })

        return createdGeneration
      },
    )

    logger.info('Audio generation completed', {
      generationId: generation.id,
      model: route.modelId,
      duration: result.duration,
    })
    timer.setContext({ generationId: generation.id })
    timer.log()

    return { jobId: job.id }
  } catch (error) {
    await failGenerationJob(job.id, {
      errorMessage: error instanceof Error ? error.message : 'Unknown error',
    })

    if (error instanceof ProviderError) {
      throw new GenerateImageServiceError(
        'PROVIDER_ERROR',
        error.message,
        error.status,
      )
    }
    throw error
  }
}

/**
 * Generate a sound effect synchronously (ElevenLabs SFX — returns bytes
 * immediately) and persist it as an already-COMPLETED job, so the poll-based
 * client resolves it on the first status check. No voice / emotion; carries
 * duration / loop / promptInfluence instead.
 */
export async function generateSoundEffectForUser(
  clerkId: string,
  request: GenerateAudioRequest,
  options: AudioGenerationOptions = {},
): Promise<AudioSubmitResponseData> {
  const timer = new GenerationStageTimer({
    outputType: 'AUDIO',
    modelId: request.modelId,
  })

  const { userId, route, adapter, providerLabel } = await timer.measure(
    GENERATION_STAGE.AUTH_ROUTE_RESOLVE,
    async () => {
      const ensuredUser = await ensureUser(clerkId)
      const resolvedRoute = await resolveGenerationRoute(ensuredUser.id, {
        modelId: request.modelId,
        apiKeyId: request.apiKeyId,
      })

      const providerAdapter = getProviderAdapter(resolvedRoute.adapterType)
      if (!providerAdapter?.generateSoundEffect) {
        throw new GenerateImageServiceError(
          'UNSUPPORTED_MODEL',
          'This model does not support sound-effect generation',
          400,
        )
      }

      return {
        userId: ensuredUser.id,
        route: resolvedRoute,
        adapter: providerAdapter,
        providerLabel: getProviderLabel(resolvedRoute.providerConfig),
      }
    },
  )

  timer.setContext({
    modelId: route.modelId,
    adapterType: route.adapterType,
    provider: providerLabel,
    routeKind: route.isFreeGeneration ? 'free-tier' : 'user-key',
  })

  const job = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    createGenerationJob({
      id: options.jobId,
      userId,
      adapterType: route.adapterType,
      provider: providerLabel,
      modelId: route.modelId,
      outputType: 'AUDIO',
      // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
      isPlatformFunded: !route.resolvedApiKeyId,
    }),
  )
  timer.setContext({ jobId: job.id })

  try {
    const breaker = getCircuitBreaker(route.adapterType)
    const result = await timer.measure(GENERATION_STAGE.PROVIDER_SUBMIT, () =>
      breaker.call(() =>
        requestSyncAudio(providerLabel, 'sfx', (signal) =>
          adapter.generateSoundEffect!({
            prompt: request.prompt,
            modelId: getExecutionModelId(route.modelId),
            providerConfig: route.providerConfig,
            apiKey: route.apiKey,
            durationSeconds: request.durationSeconds,
            loop: request.loop,
            promptInfluence: request.promptInfluence,
            format: request.format,
            sampleRate: request.sampleRate,
            signal,
          }),
        ),
      ),
    )

    const { buffer, mimeType } = await timer.measure(
      GENERATION_STAGE.RESULT_DOWNLOAD,
      () => fetchAsBuffer(result.audioUrl, GENERATED_RESULT_DOWNLOAD),
    )
    const storageKey = generateStorageKey('AUDIO', userId, result.format)
    const permanentUrl = await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
      uploadToR2({ data: buffer, key: storageKey, mimeType }),
    )

    await timer.measure(GENERATION_STAGE.DB_FINALIZE, async () => {
      const createdGeneration = await createGeneration({
        userId,
        outputType: 'AUDIO',
        url: permanentUrl,
        storageKey,
        mimeType,
        previewUrl: request.coverImageUrl,
        width: 0,
        height: 0,
        duration: result.duration,
        prompt: request.prompt,
        model: route.modelId,
        provider: providerLabel,
        requestCount: result.requestCount,
        isFreeGeneration: route.isFreeGeneration,
        snapshot: withGenerationObservability(
          { audioFormat: result.format, audioKind: AUDIO_KIND.SFX },
          timer,
        ),
      })

      await completeGenerationJob(job.id, {
        generationId: createdGeneration.id,
        requestCount: result.requestCount,
      })

      await createApiUsageEntry({
        userId,
        generationId: createdGeneration.id,
        generationJobId: job.id,
        adapterType: route.adapterType,
        provider: providerLabel,
        modelId: route.modelId,
        requestCount: result.requestCount,
        durationMs: timer.elapsedMs(),
        wasSuccessful: true,
      })
    })

    logger.info('Sound effect generation completed', {
      jobId: job.id,
      model: route.modelId,
      duration: result.duration,
    })
    timer.log()

    return { jobId: job.id }
  } catch (error) {
    await failGenerationJob(job.id, {
      errorMessage: error instanceof Error ? error.message : 'Unknown error',
    })

    if (error instanceof ProviderError) {
      throw new GenerateImageServiceError(
        'PROVIDER_ERROR',
        error.message,
        error.status,
      )
    }
    throw error
  }
}

/**
 * Generate music synchronously (ElevenLabs Music compose — returns bytes)
 * and persist as COMPLETED, same poll pattern as SFX.
 */
export async function generateMusicForUser(
  clerkId: string,
  request: GenerateAudioRequest,
  options: AudioGenerationOptions = {},
): Promise<AudioSubmitResponseData> {
  const timer = new GenerationStageTimer({
    outputType: 'AUDIO',
    modelId: request.modelId,
  })

  const { userId, route, adapter, providerLabel } = await timer.measure(
    GENERATION_STAGE.AUTH_ROUTE_RESOLVE,
    async () => {
      const ensuredUser = await ensureUser(clerkId)
      const resolvedRoute = await resolveGenerationRoute(ensuredUser.id, {
        modelId: request.modelId,
        apiKeyId: request.apiKeyId,
      })

      const providerAdapter = getProviderAdapter(resolvedRoute.adapterType)
      if (!providerAdapter?.generateMusic) {
        throw new GenerateImageServiceError(
          'UNSUPPORTED_MODEL',
          'This model does not support music generation',
          400,
        )
      }

      return {
        userId: ensuredUser.id,
        route: resolvedRoute,
        adapter: providerAdapter,
        providerLabel: getProviderLabel(resolvedRoute.providerConfig),
      }
    },
  )

  timer.setContext({
    modelId: route.modelId,
    adapterType: route.adapterType,
    provider: providerLabel,
    routeKind: route.isFreeGeneration ? 'free-tier' : 'user-key',
  })

  const job = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    createGenerationJob({
      id: options.jobId,
      userId,
      adapterType: route.adapterType,
      provider: providerLabel,
      modelId: route.modelId,
      outputType: 'AUDIO',
      isPlatformFunded: !route.resolvedApiKeyId,
    }),
  )
  timer.setContext({ jobId: job.id })

  try {
    const breaker = getCircuitBreaker(route.adapterType)
    const result = await timer.measure(GENERATION_STAGE.PROVIDER_SUBMIT, () =>
      breaker.call(() =>
        requestSyncAudio(providerLabel, 'music', (signal) =>
          adapter.generateMusic!({
            prompt: request.prompt,
            modelId: getExecutionModelId(route.modelId),
            providerConfig: route.providerConfig,
            apiKey: route.apiKey,
            durationSeconds: request.durationSeconds,
            format: request.format,
            sampleRate: request.sampleRate,
            signal,
          }),
        ),
      ),
    )

    const { buffer, mimeType } = await timer.measure(
      GENERATION_STAGE.RESULT_DOWNLOAD,
      () => fetchAsBuffer(result.audioUrl, GENERATED_RESULT_DOWNLOAD),
    )
    const storageKey = generateStorageKey('AUDIO', userId, result.format)
    const permanentUrl = await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
      uploadToR2({ data: buffer, key: storageKey, mimeType }),
    )

    await timer.measure(GENERATION_STAGE.DB_FINALIZE, async () => {
      const createdGeneration = await createGeneration({
        userId,
        outputType: 'AUDIO',
        url: permanentUrl,
        storageKey,
        mimeType,
        previewUrl: request.coverImageUrl,
        width: 0,
        height: 0,
        duration: result.duration,
        prompt: request.prompt,
        model: route.modelId,
        provider: providerLabel,
        requestCount: result.requestCount,
        isFreeGeneration: route.isFreeGeneration,
        snapshot: withGenerationObservability(
          { audioFormat: result.format, audioKind: AUDIO_KIND.MUSIC },
          timer,
        ),
      })

      await completeGenerationJob(job.id, {
        generationId: createdGeneration.id,
        requestCount: result.requestCount,
      })

      await createApiUsageEntry({
        userId,
        generationId: createdGeneration.id,
        generationJobId: job.id,
        adapterType: route.adapterType,
        provider: providerLabel,
        modelId: route.modelId,
        requestCount: result.requestCount,
        durationMs: timer.elapsedMs(),
        wasSuccessful: true,
      })
    })

    logger.info('Music generation completed', {
      jobId: job.id,
      model: route.modelId,
      duration: result.duration,
    })
    timer.log()

    return { jobId: job.id }
  } catch (error) {
    await failGenerationJob(job.id, {
      errorMessage: error instanceof Error ? error.message : 'Unknown error',
    })

    if (error instanceof ProviderError) {
      throw new GenerateImageServiceError(
        'PROVIDER_ERROR',
        error.message,
        error.status,
      )
    }
    throw error
  }
}

/**
 * Submit async audio generation (FAL F5-TTS — queue-based).
 * Persists a server-owned job + execution outbox and returns the durable job ID.
 */
export async function submitAudioGeneration(
  clerkId: string,
  request: GenerateAudioRequest,
  /** 服务端内部才给（`voice-speak.service`），⛔ 进公开请求 schema。 */
  options: AudioGenerationOptions = {},
): Promise<AudioSubmitResponseData> {
  const timer = new GenerationStageTimer({
    outputType: 'AUDIO',
    modelId: request.modelId,
  })

  const { userId, route, providerLabel, modelConfig, adapter } =
    await timer.measure(GENERATION_STAGE.AUTH_ROUTE_RESOLVE, async () => {
      const dbUser = await ensureUser(clerkId)
      const resolvedRoute = await resolveGenerationRoute(dbUser.id, {
        modelId: request.modelId,
        apiKeyId: request.apiKeyId,
      })

      const adapter = getProviderAdapter(resolvedRoute.adapterType)

      return {
        userId: dbUser.id,
        route: resolvedRoute,
        providerLabel: getProviderLabel(resolvedRoute.providerConfig),
        modelConfig:
          resolvedRoute.modelConfig ?? getModelById(resolvedRoute.modelId),
        adapter,
      }
    })

  timer.setContext({
    modelId: route.modelId,
    adapterType: route.adapterType,
    provider: providerLabel,
    routeKind: route.isFreeGeneration ? 'free-tier' : 'user-key',
  })

  // Per-model text ceiling. Runs before the kind dispatch so speech, SFX and
  // music are all measured against **their own** model's documented limit —
  // `modelConfig` here is the resolved (DB-first) config, so a catalog override
  // carries its own maxPromptChars. Models whose vendor documents no limit
  // declare none and are bounded only by the payload guard already applied by
  // GenerateAudioRequestSchema. See resolveAudioTextLimit().
  //
  // ⚠ Measures the user's text, not the compiled provider prompt —
  // buildProviderPrompt() injects emotion tags per sentence and can push the
  // payload a few percent over. Unchanged from the pre-split behaviour, and
  // only material for a model that declares a cap; if that ever matters, gate
  // the compiled string and make the Studio counter show the same number.
  const textLimit = resolveAudioTextLimit(modelConfig)
  if (textLimit.declared !== undefined) {
    const promptLength = request.prompt.trim().length
    if (promptLength > textLimit.declared) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        `Text is too long for ${route.modelId} (${promptLength} characters, max ${textLimit.declared})`,
        400,
      )
    }
  }

  // SFX / music generate synchronously (ElevenLabs): run now and hand back an
  // already-COMPLETED job the client resolves on first poll.
  if (modelConfig && resolveAudioKind(modelConfig) === AUDIO_KIND.SFX) {
    return generateSoundEffectForUser(clerkId, request, options)
  }
  if (modelConfig && resolveAudioKind(modelConfig) === AUDIO_KIND.MUSIC) {
    return generateMusicForUser(clerkId, request, options)
  }

  if (modelConfig && canSubmitAudioViaExecutionWorker(route)) {
    if (shouldUseInlineExecutionFallback()) {
      logger.warn(
        'Execution worker unavailable in development; using inline audio generation',
        {
          model: route.modelId,
          adapterType: route.adapterType,
        },
      )
      return generateAudioForUser(clerkId, request, options)
    }

    return submitAudioWorkerRun({
      request,
      speakSource: options.speakSource,
      jobId: options.jobId,
      userId,
      route,
      providerLabel,
      apiKeyId: route.resolvedApiKeyId ?? request.apiKeyId,
      useSystemKey: route.isFreeGeneration === true && !route.resolvedApiKeyId,
      modelConfig,
      timer,
    })
  }

  // Synchronous speech models (ElevenLabs v3, or Fish without a worker-
  // resolvable key): generate now and return an already-COMPLETED job the
  // client resolves on the first poll — same pattern as SFX.
  if (adapter?.generateAudio && !adapter.submitAudioToQueue) {
    return generateAudioForUser(clerkId, request, options)
  }

  if (!adapter?.submitAudioToQueue) {
    throw new GenerateImageServiceError(
      'UNSUPPORTED_MODEL',
      'This model does not support async audio generation',
      400,
    )
  }

  const routeIdentity = buildAudioRouteIdentity(route, providerLabel)
  const outboxPayload = buildAudioSubmitOutboxPayload(request)

  const job = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    db.$transaction(async (tx) => {
      const createdJob = await createGenerationJob(
        {
          id: options.jobId,
          userId,
          adapterType: route.adapterType,
          provider: providerLabel,
          modelId: route.modelId,
          outputType: 'AUDIO',
          prompt: request.prompt,
          externalRequestId: serializeAudioQueueMetadata({
            route: routeIdentity,
            voiceId: request.voiceId,
          }),
          // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
          isPlatformFunded: !route.resolvedApiKeyId,
        },
        tx,
      )

      await createExecutionOutbox(
        {
          generationJobId: createdJob.id,
          kind: EXECUTION_OUTBOX_KINDS.AUDIO_QUEUE_SUBMIT,
          payload: outboxPayload,
        },
        tx,
      )

      return createdJob
    }),
  )
  timer.setContext({ jobId: job.id })

  logger.info('Audio generation enqueued in execution outbox', {
    jobId: job.id,
    model: route.modelId,
  })
  timer.log()

  return {
    jobId: job.id,
  }
}

async function submitAudioWorkerRun(params: {
  request: GenerateAudioRequest
  speakSource?: SpeakSource
  jobId?: string
  userId: string
  route: {
    modelId: string
    adapterType: AI_ADAPTER_TYPES
    providerConfig: ProviderConfig
    externalModelId?: string
    resolvedApiKeyId?: string | null
    isFreeGeneration?: boolean
  }
  providerLabel: string
  apiKeyId?: string | null
  useSystemKey: boolean
  modelConfig: NonNullable<ResolvedGenerationRoute['modelConfig']>
  timer: GenerationStageTimer
}): Promise<AudioSubmitResponseData> {
  const {
    request,
    userId,
    route,
    providerLabel,
    apiKeyId,
    useSystemKey,
    modelConfig,
    timer,
  } = params
  if (route.adapterType === AI_ADAPTER_TYPES.FISH_AUDIO) {
    assertFishAudioVoiceInput(request)
  }

  if (!apiKeyId && !useSystemKey) {
    throw new GenerateImageServiceError(
      'MISSING_API_KEY',
      'Execution worker runs require a saved API key or platform key',
      400,
    )
  }

  const routeIdentity = buildAudioRouteIdentity(route, providerLabel)
  const metadata: AudioQueueMetadata = {
    route: routeIdentity,
    workerManaged: true,
    outputType: 'AUDIO',
    audioFormat: request.format,
    // 回调落库靠这三样把「谁念的」写回去（配音台按 voiceId 认台词）—— 见 `audio-voice-meta.ts`。
    voiceId: request.voiceId,
    voiceName: request.voiceName,
    audioCoverUrl: request.coverImageUrl,
    ...(params.speakSource ? { speakSource: params.speakSource } : {}),
  }
  const outputStorageKey = generateStorageKey(
    'AUDIO',
    userId,
    request.format ?? 'mp3',
  )

  const job = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    createWorkerGenerationJob({
      id: params.jobId,
      userId,
      adapterType: route.adapterType,
      provider: providerLabel,
      modelId: route.modelId,
      outputType: 'AUDIO',
      prompt: request.prompt,
      externalRequestId: serializeAudioQueueMetadata(metadata),
      // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
      isPlatformFunded: !route.resolvedApiKeyId,
    }),
  )
  timer.setContext({ jobId: job.id })

  const providerPrompt = buildProviderPrompt(request)
  const runContext: WorkerRunContext = {
    runId: job.id,
    workflowId: EXECUTION_WORKFLOW_IDS.FAL_QUEUE,
    outputType: 'AUDIO',
    providerId: route.adapterType,
    apiKeyId: apiKeyId ?? undefined,
    useSystemKey: useSystemKey || undefined,
    callbackUrl: buildInternalUrl(EXECUTION_INTERNAL.CALLBACK_PATH),
    resolveKeyUrl: buildInternalUrl(EXECUTION_INTERNAL.RESOLVE_KEY_PATH),
    timeoutMs: modelConfig.timeoutMs ?? EXECUTION_WORKER.DEFAULT_TIMEOUT_MS,
    maxAttempts: EXECUTION_WORKER.DEFAULT_MAX_ATTEMPTS,
    pollIntervalMs: EXECUTION_WORKER.DEFAULT_POLL_INTERVAL_MS,
    providerInput: {
      prompt: providerPrompt,
      modelId: route.modelId,
      externalModelId:
        route.externalModelId ?? getExecutionModelId(route.modelId),
      referenceAudioUrl: request.referenceAudioUrl,
      referenceText: request.referenceText,
      voiceId: request.voiceId,
      speakerVoiceIds: request.speakerVoiceIds,
      speed: resolveAudioSpeed(request),
      volume: request.volume,
      normalizeLoudness: request.normalizeLoudness,
      normalizeText: request.normalizeText,
      withTimestamps: request.withTimestamps,
      format: request.format,
      sampleRate: request.sampleRate,
      mp3Bitrate: request.mp3Bitrate,
      opusBitrate: request.opusBitrate,
      latency: request.latency,
      // ⚠ 折算过的值，不是 `request.temperature`——见 `resolveFishTemperature`。
      // 直接透传原值会让表现力那四档在这条路上完全失效。
      temperature: resolveFishTemperature(request),
      topP: request.topP,
      chunkLength: request.chunkLength,
      repetitionPenalty: request.repetitionPenalty,
      providerBaseUrl: route.providerConfig.baseUrl,
      outputStorageKey,
    },
  }

  try {
    const dispatch = await timer.measure(GENERATION_STAGE.WORKER_DISPATCH, () =>
      dispatchWorkerRunDurably(runContext),
    )
    if (!dispatch.delivered) {
      /*
       * 送到了没有不知道：**照常把 jobId 交回去**（配音间收到失败就不记这条台词，2026-10-23 线上）。
       * outbox 留着，状态轮询隔 20 秒补发；Worker 按 job.id 幂等建实例，送到过的不会跑第二遍。
       * 补几轮都不通，轮询会把任务判成「执行服务连不上」，界面照常给重试。
       */
      timer.log({ workflowInstanceId: job.id })
      return { jobId: job.id, requestId: job.id }
    }

    try {
      await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
        db.generationJob.update({
          where: { id: job.id },
          data: {
            externalRequestId: serializeAudioQueueMetadata({
              ...metadata,
              workflowInstanceId: dispatch.workflowInstanceId,
            }),
          },
        }),
      )
    } catch (error) {
      logger.warn(
        'Audio workflow accepted but workflow metadata persistence failed',
        {
          jobId: job.id,
          workflowInstanceId: dispatch.workflowInstanceId,
          error: error instanceof Error ? error.message : String(error),
        },
      )
    }

    logger.info('Audio dispatched to execution worker', {
      jobId: job.id,
      workflowInstanceId: dispatch.workflowInstanceId,
      model: route.modelId,
      adapterType: route.adapterType,
    })
    timer.log({ workflowInstanceId: dispatch.workflowInstanceId })

    return {
      jobId: job.id,
      requestId: dispatch.workflowInstanceId,
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to dispatch execution worker'

    await failGenerationJob(job.id, {
      errorMessage: message,
    })

    throw error
  }
}

/**
 * Check the status of an async audio generation job.
 * When queue metadata is not ready yet, this will opportunistically claim/dispatch
 * the submit outbox before polling provider status.
 */
export async function checkAudioGenerationStatus(
  clerkId: string,
  jobId: string,
): Promise<AudioStatusResponseData> {
  const job = await db.generationJob.findFirst({
    where: { id: jobId, user: { clerkId } },
  })

  if (!job) {
    throw new GenerateImageServiceError(
      'JOB_NOT_FOUND',
      'Audio generation job not found',
      404,
    )
  }

  const reconciled = await reconcileActiveGenerationJob(job)
  if (reconciled) {
    return { jobId: job.id, status: 'FAILED', ...reconciled }
  }

  if (job.status === 'COMPLETED') {
    const generation = job.generationId
      ? await db.generation.findUnique({ where: { id: job.generationId } })
      : null
    // 出完又被删掉了：没有东西可交，⛔ 说成「还在跑」让卡一直转。
    if (!generation) {
      throw new GenerateImageServiceError(
        'JOB_NOT_FOUND',
        'Audio generation result no longer exists',
        404,
      )
    }
    return {
      jobId: job.id,
      status: 'COMPLETED',
      generation: mapGenerationToRecord(generation),
    }
  }

  if (job.status === 'FAILED') {
    const metadata = parseWorkerJobMetadata(job.externalRequestId)
    return {
      jobId: job.id,
      status: 'FAILED',
      ...buildGenerationFailureResponseFields({
        ...job,
        hasReferenceImage: getImageInputCount(metadata) > 0,
      }),
    }
  }

  if (job.status === 'CANCELLED') {
    return { jobId: job.id, status: 'CANCELLED' }
  }

  // 当场出声的那几条路不记元数据：断线重发后来查的就是它，那边还在出。
  if (!job.externalRequestId) {
    return { jobId: job.id, status: 'IN_PROGRESS' }
  }

  const timer = new GenerationStageTimer({
    outputType: 'AUDIO',
    jobId: job.id,
    modelId: job.modelId,
    adapterType: job.adapterType,
    provider: job.provider,
  })

  const baseQueueMeta = parseAudioQueueMetadata(job.externalRequestId)
  if (baseQueueMeta.workerManaged) {
    return { jobId: job.id, status: 'IN_PROGRESS' }
  }

  // 只有这条老队列路才用得上自己的 submit outbox；派发 outbox（WORKER_DISPATCH）另有 reconcile 管。
  const executionOutboxes = await db.executionOutbox.findMany({
    where: {
      generationJobId: job.id,
      kind: EXECUTION_OUTBOX_KINDS.AUDIO_QUEUE_SUBMIT,
    },
    take: 1,
  })
  const queueMeta = await getReadyAudioQueueMetadata(
    toAudioJobState({ ...job, generation: null, executionOutboxes }),
    baseQueueMeta,
  )

  if (!queueMeta) {
    const freshJob = await db.generationJob.findUnique({
      where: { id: jobId },
      include: { generation: true },
    })

    if (freshJob?.status === 'FAILED') {
      const metadata = parseWorkerJobMetadata(freshJob.externalRequestId)
      return {
        jobId: job.id,
        status: 'FAILED',
        ...buildGenerationFailureResponseFields({
          ...freshJob,
          hasReferenceImage: getImageInputCount(metadata) > 0,
        }),
      }
    }

    if (freshJob?.status === 'CANCELLED') {
      return { jobId: job.id, status: 'CANCELLED' }
    }

    return { jobId: job.id, status: 'IN_QUEUE' }
  }

  const executionRoute = await resolveStoredAudioRoute(
    job.userId,
    queueMeta.route,
  )
  const adapter = getProviderAdapter(executionRoute.adapterType)
  const checkAudioQueueStatus = adapter?.checkAudioQueueStatus
  if (!checkAudioQueueStatus) {
    throw new GenerateImageServiceError(
      'UNSUPPORTED_MODEL',
      'This adapter does not support audio queue status checks',
      400,
    )
  }

  let pollResult: Awaited<ReturnType<typeof checkAudioQueueStatus>>
  try {
    pollResult = await timer.measure(GENERATION_STAGE.PROVIDER_WAIT_POLL, () =>
      checkAudioQueueStatus({
        statusUrl: queueMeta.statusUrl,
        responseUrl: queueMeta.responseUrl,
        apiKey: executionRoute.apiKey,
      }),
    )
  } catch (error) {
    if (error instanceof GenerateImageServiceError) throw error
    const message =
      error instanceof Error ? error.message : 'Audio status check failed'
    const status = error instanceof ProviderError ? error.status : 502
    throw new GenerateImageServiceError('PROVIDER_ERROR', message, status)
  }

  if (pollResult.status === 'IN_QUEUE' || pollResult.status === 'IN_PROGRESS') {
    return { jobId: job.id, status: pollResult.status }
  }

  if (pollResult.status === 'FAILED') {
    const errorMessage =
      pollResult.error ?? 'Audio generation failed on provider side'
    const errorCode = pollResult.errorCode ?? GENERATION_ERROR_CODES.UNKNOWN
    await failGenerationJob(job.id, {
      errorMessage,
      errorCode,
    })
    return {
      jobId: job.id,
      status: 'FAILED',
      error: errorMessage,
      errorCode,
    }
  }

  if (!pollResult.result) {
    const errorMessage = 'Provider returned completed but no result'
    await failGenerationJob(job.id, {
      errorMessage,
      errorCode: GENERATION_ERROR_CODES.PROVIDER_NO_OUTPUT,
    })
    return {
      jobId: job.id,
      status: 'FAILED',
      error: errorMessage,
      errorCode: GENERATION_ERROR_CODES.PROVIDER_NO_OUTPUT,
    }
  }

  const claimed = await db.generationJob.updateMany({
    where: { id: jobId, status: 'RUNNING' },
    data: { status: 'QUEUED' },
  })

  if (claimed.count === 0) {
    const freshJob = await db.generationJob.findUnique({
      where: { id: jobId },
      include: { generation: true },
    })

    if (freshJob?.status === 'COMPLETED' && freshJob.generation) {
      return {
        jobId: freshJob.id,
        status: 'COMPLETED',
        generation: mapGenerationToRecord(freshJob.generation),
      }
    }

    if (freshJob?.status === 'FAILED') {
      const metadata = parseWorkerJobMetadata(freshJob.externalRequestId)
      return {
        jobId: freshJob.id,
        status: 'FAILED',
        ...buildGenerationFailureResponseFields({
          ...freshJob,
          hasReferenceImage: getImageInputCount(metadata) > 0,
        }),
      }
    }

    if (freshJob?.status === 'CANCELLED') {
      return { jobId: job.id, status: 'CANCELLED' }
    }

    return { jobId: job.id, status: 'IN_PROGRESS' }
  }

  const result = pollResult.result
  const providerLabel = executionRoute.provider
  timer.setDuration(
    GENERATION_STAGE.PROVIDER_WAIT_POLL,
    Date.now() - job.createdAt.getTime(),
  )

  try {
    const { buffer, mimeType } = await timer.measure(
      GENERATION_STAGE.RESULT_DOWNLOAD,
      () => fetchAsBuffer(result.audioUrl, GENERATED_RESULT_DOWNLOAD),
    )
    const storageKey = generateStorageKey('AUDIO', job.userId, result.format)
    const permanentUrl = await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
      uploadToR2({
        data: buffer,
        key: storageKey,
        mimeType,
      }),
    )

    const generation = await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
      db.$transaction(async (tx) => {
        const persistedGeneration = await createGeneration(
          {
            userId: job.userId,
            outputType: 'AUDIO',
            url: permanentUrl,
            storageKey,
            mimeType,
            width: 0,
            height: 0,
            duration: result.duration,
            prompt: job.prompt ?? '',
            model: job.modelId,
            provider: providerLabel,
            requestCount: result.requestCount,
            isFreeGeneration: executionRoute.isFreeGeneration,
            snapshot: withGenerationObservability(
              {
                requestId: queueMeta.requestId,
                audioFormat: result.format,
                voiceId: queueMeta.voiceId,
              },
              timer,
            ),
          },
          tx,
        )

        await completeGenerationJob(
          job.id,
          {
            generationId: persistedGeneration.id,
            requestCount: result.requestCount,
          },
          tx,
        )

        await createApiUsageEntry(
          {
            userId: job.userId,
            generationId: persistedGeneration.id,
            generationJobId: job.id,
            adapterType: executionRoute.adapterType,
            provider: providerLabel,
            modelId: job.modelId,
            requestCount: result.requestCount,
            inputImageCount: 0,
            outputImageCount: 0,
            durationMs: Date.now() - job.createdAt.getTime(),
            wasSuccessful: true,
          },
          tx,
        )

        return persistedGeneration
      }),
    )

    timer.setContext({ generationId: generation.id })
    timer.log({ requestId: queueMeta.requestId })

    return {
      jobId: job.id,
      status: 'COMPLETED',
      generation,
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to persist audio'

    await failGenerationJob(job.id, {
      requestCount: result.requestCount,
      errorMessage: message,
    })

    throw error
  }
}

function buildAudioSubmitOutboxPayload(
  request: GenerateAudioRequest,
): AudioSubmitOutboxPayload {
  return AudioSubmitOutboxPayloadSchema.parse({
    prompt: request.prompt,
    voiceId: request.voiceId,
    emotion: request.emotion,
    expressiveness: request.expressiveness,
    pace: request.pace,
    pauseMarkers: request.pauseMarkers,
    pronunciationDictionary: request.pronunciationDictionary,
    speed: request.speed,
    volume: request.volume,
    normalizeLoudness: request.normalizeLoudness,
    normalizeText: request.normalizeText,
    withTimestamps: request.withTimestamps,
    format: request.format,
    sampleRate: request.sampleRate,
    mp3Bitrate: request.mp3Bitrate,
    opusBitrate: request.opusBitrate,
    latency: request.latency,
    temperature: request.temperature,
    topP: request.topP,
    chunkLength: request.chunkLength,
    repetitionPenalty: request.repetitionPenalty,
    speakerVoiceIds: request.speakerVoiceIds,
    referenceAudioUrl: request.referenceAudioUrl,
    referenceText: request.referenceText,
  })
}

function toAudioJobState(job: {
  id: string
  userId: string
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
  modelId: string
  adapterType: string
  provider: string
  prompt: string | null
  externalRequestId: string | null
  createdAt: Date
  generation: AudioJobState['generation']
  executionOutboxes: AudioExecutionOutboxState[]
}): AudioJobState {
  return {
    id: job.id,
    userId: job.userId,
    status: job.status,
    modelId: job.modelId,
    adapterType: job.adapterType,
    provider: job.provider,
    prompt: job.prompt,
    externalRequestId: job.externalRequestId,
    createdAt: job.createdAt,
    generation: job.generation,
    executionOutbox: job.executionOutboxes[0] ?? null,
  }
}

function parseAudioQueueMetadata(serialized: string): AudioQueueMetadata {
  let raw: unknown
  try {
    raw = JSON.parse(serialized)
  } catch {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Job has invalid queue metadata',
      400,
    )
  }

  const parsed = AudioQueueMetadataSchema.safeParse(raw)
  if (!parsed.success) {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Job has invalid queue metadata',
      400,
    )
  }

  return parsed.data
}

function parseAudioQueueRequest(value: unknown): AudioQueueRequest | null {
  const parsed = AudioQueueRequestSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

function buildAudioQueueMetadata(
  route: AudioRouteIdentity,
  queueRequest: AudioQueueRequest,
  voiceId?: string,
): ReadyAudioQueueMetadata {
  return {
    ...queueRequest,
    route,
    voiceId,
  }
}

async function persistAudioQueueMetadata(
  jobId: string,
  queueMeta: ReadyAudioQueueMetadata,
): Promise<void> {
  await withRetry(
    () =>
      db.generationJob.update({
        where: { id: jobId },
        data: {
          externalRequestId: serializeAudioQueueMetadata(queueMeta),
        },
      }),
    {
      maxAttempts: 3,
      baseDelayMs: 250,
      label: 'audio.persistQueueMetadata',
      isRetryable: () => true,
    },
  )
}

async function repairAudioQueueMetadataFromOutbox(
  jobId: string,
  outboxId: string,
  queueMeta: ReadyAudioQueueMetadata,
): Promise<void> {
  try {
    await persistAudioQueueMetadata(jobId, queueMeta)
  } catch (error) {
    const message = `Audio queue metadata repair pending (requestId: ${queueMeta.requestId})`
    try {
      await annotateExecutionOutbox(outboxId, {
        result: queueMeta,
        lastError: message,
      })
    } catch (annotationError) {
      logger.error('Audio execution outbox annotation failed', {
        jobId,
        outboxId,
        requestId: queueMeta.requestId,
        error:
          annotationError instanceof Error
            ? annotationError.message
            : String(annotationError),
      })
    }
    logger.error('Audio queue metadata repair failed', {
      jobId,
      outboxId,
      requestId: queueMeta.requestId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function dispatchAudioSubmitOutbox(
  job: AudioJobState,
  route: AudioRouteIdentity,
  outbox: AudioExecutionOutboxState,
): Promise<ReadyAudioQueueMetadata | null> {
  if (outbox.status === 'FAILED') {
    await failAudioJobIfPossible(
      job.id,
      outbox.lastError ?? 'Audio execution outbox failed',
    )
    return null
  }

  if (outbox.status === 'PROCESSING') {
    const leaseExpired =
      outbox.leaseExpiresAt != null &&
      outbox.leaseExpiresAt.getTime() < Date.now()

    if (!leaseExpired) {
      return null
    }

    const expiredMessage =
      'Audio execution lease expired before queue metadata was persisted'
    await failExpiredExecutionOutbox(outbox.id, expiredMessage)
    await failAudioJobIfPossible(job.id, expiredMessage)
    return null
  }

  if (outbox.status === 'COMPLETED') {
    const completedResult = parseAudioQueueRequest(outbox.result)
    const completedPayload = AudioSubmitOutboxPayloadSchema.safeParse(
      outbox.payload,
    )
    if (!completedResult) {
      await failExecutionOutbox(outbox.id, {
        lastError: 'Audio execution outbox completed without queue metadata',
      })
      await failAudioJobIfPossible(
        job.id,
        'Audio execution outbox completed without queue metadata',
      )
      return null
    }

    const queueMeta = buildAudioQueueMetadata(
      route,
      completedResult,
      completedPayload.success ? completedPayload.data.voiceId : undefined,
    )
    await repairAudioQueueMetadataFromOutbox(job.id, outbox.id, queueMeta)
    return queueMeta
  }

  const claimed = await tryClaimExecutionOutbox(outbox.id)
  if (!claimed) {
    return null
  }

  const payload = AudioSubmitOutboxPayloadSchema.safeParse(outbox.payload)
  if (!payload.success) {
    const message = 'Audio execution outbox payload is invalid'
    await failExecutionOutbox(outbox.id, { lastError: message })
    await failAudioJobIfPossible(job.id, message)
    return null
  }

  const executionRoute = await resolveStoredAudioRoute(job.userId, route)
  const providerConfig = executionRoute.providerConfig
  if (!providerConfig) {
    const message = 'Stored route provider configuration is unavailable'
    await failExecutionOutbox(outbox.id, { lastError: message })
    await failAudioJobIfPossible(job.id, message)
    return null
  }

  const adapter = getProviderAdapter(executionRoute.adapterType)
  if (!adapter.submitAudioToQueue) {
    const message = 'This model does not support async audio generation'
    await failExecutionOutbox(outbox.id, { lastError: message })
    await failAudioJobIfPossible(job.id, message)
    return null
  }

  const breaker = getCircuitBreaker(executionRoute.adapterType)
  let queueRequest: AudioQueueRequest

  try {
    const providerPrompt = buildProviderPrompt(payload.data)
    const speed = resolveAudioSpeed(payload.data)
    const queueResult = await breaker.call(() =>
      withRetry(
        () =>
          adapter.submitAudioToQueue!({
            prompt: providerPrompt,
            modelId: executionRoute.modelId,
            externalModelId: executionRoute.externalModelId,
            providerConfig,
            apiKey: executionRoute.apiKey,
            voiceId: payload.data.voiceId,
            speakerVoiceIds: payload.data.speakerVoiceIds,
            referenceAudioUrl: payload.data.referenceAudioUrl,
            referenceText: payload.data.referenceText,
            speed,
            volume: payload.data.volume,
            normalizeLoudness: payload.data.normalizeLoudness,
            normalizeText: payload.data.normalizeText,
            withTimestamps: payload.data.withTimestamps,
            format: payload.data.format,
            sampleRate: payload.data.sampleRate,
            mp3Bitrate: payload.data.mp3Bitrate,
            opusBitrate: payload.data.opusBitrate,
            latency: payload.data.latency,
            temperature: payload.data.temperature,
            topP: payload.data.topP,
            chunkLength: payload.data.chunkLength,
            repetitionPenalty: payload.data.repetitionPenalty,
            expressiveness: resolveExpressivenessTier(payload.data),
          }),
        {
          maxAttempts: 3,
          label: `${executionRoute.provider}/audio-queue`,
        },
      ),
    )

    queueRequest = AudioQueueRequestSchema.parse(queueResult)
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Audio generation failed'
    await failExecutionOutbox(outbox.id, { lastError: message })
    await failAudioJobIfPossible(job.id, message)
    return null
  }

  await completeExecutionOutbox(outbox.id, {
    result: queueRequest,
  })

  const queueMeta = buildAudioQueueMetadata(
    route,
    queueRequest,
    payload.data.voiceId,
  )
  await repairAudioQueueMetadataFromOutbox(job.id, outbox.id, queueMeta)

  logger.info('Audio generation submitted from execution outbox', {
    jobId: job.id,
    outboxId: outbox.id,
    requestId: queueRequest.requestId,
    model: job.modelId,
  })

  return queueMeta
}

async function getReadyAudioQueueMetadata(
  job: AudioJobState,
  queueMeta: AudioQueueMetadata,
): Promise<ReadyAudioQueueMetadata | null> {
  if (hasPersistedAudioQueueRequest(queueMeta)) {
    return queueMeta
  }

  if (!job.executionOutbox) {
    await failAudioJobIfPossible(
      job.id,
      'Audio queue request metadata is unavailable',
    )
    return null
  }

  return dispatchAudioSubmitOutbox(job, queueMeta.route, job.executionOutbox)
}

async function resolveStoredAudioRoute(
  userId: string,
  route: AudioRouteIdentity | undefined,
): Promise<{
  modelId: string
  externalModelId: string
  adapterType: AI_ADAPTER_TYPES
  provider: string
  providerConfig?: ProviderConfig
  apiKey: string
  isFreeGeneration: boolean
}> {
  if (!route) {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Job has no stored route identity',
      400,
    )
  }

  const externalModelId =
    route.externalModelId ?? getExecutionModelId(route.modelId)

  if (route.isFreeGeneration) {
    const apiKey = getSystemApiKey(route.adapterType)
    if (!apiKey) {
      throw new GenerateImageServiceError(
        'PLATFORM_KEY_MISSING',
        'Stored route API key is unavailable',
        503,
      )
    }

    return {
      modelId: route.modelId,
      externalModelId,
      adapterType: route.adapterType,
      provider: route.provider,
      providerConfig: route.providerConfig,
      apiKey,
      isFreeGeneration: true,
    }
  }

  if (!route.apiKeyId) {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Stored route API key is missing',
      400,
    )
  }

  const apiKeyRecord = await getApiKeyValueById(route.apiKeyId, userId)
  if (!apiKeyRecord || apiKeyRecord.adapterType !== route.adapterType) {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Stored route API key is unavailable',
      400,
    )
  }

  return {
    modelId: route.modelId,
    externalModelId,
    adapterType: route.adapterType,
    provider: route.provider,
    providerConfig: route.providerConfig,
    apiKey: apiKeyRecord.keyValue,
    isFreeGeneration: false,
  }
}

function buildAudioRouteIdentity(
  route: {
    modelId: string
    adapterType: AI_ADAPTER_TYPES
    providerConfig: ProviderConfig
    externalModelId?: string
    resolvedApiKeyId?: string | null
    isFreeGeneration?: boolean
  },
  provider: string,
): AudioRouteIdentity {
  return {
    modelId: route.modelId,
    adapterType: route.adapterType,
    provider,
    providerConfig: route.providerConfig,
    apiKeyId: route.resolvedApiKeyId ?? null,
    isFreeGeneration: route.isFreeGeneration ?? false,
    ...(route.externalModelId
      ? { externalModelId: route.externalModelId }
      : {}),
  }
}

function serializeAudioQueueMetadata(queueMeta: AudioQueueMetadata): string {
  return JSON.stringify(queueMeta)
}

function hasPersistedAudioQueueRequest(
  queueMeta: AudioQueueMetadata,
): queueMeta is AudioQueueMetadata & {
  requestId: string
  statusUrl: string
  responseUrl: string
} {
  return (
    typeof queueMeta.requestId === 'string' &&
    queueMeta.requestId.length > 0 &&
    typeof queueMeta.statusUrl === 'string' &&
    queueMeta.statusUrl.length > 0 &&
    typeof queueMeta.responseUrl === 'string' &&
    queueMeta.responseUrl.length > 0
  )
}

async function failAudioJobIfPossible(
  jobId: string,
  errorMessage: string,
): Promise<void> {
  try {
    await failGenerationJob(jobId, { errorMessage })
  } catch (error) {
    logger.error('Failed to persist audio job failure state', {
      jobId,
      errorMessage,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function mapGenerationToRecord(gen: {
  id: string
  createdAt: Date
  outputType: string
  status: string
  url: string
  storageKey: string
  mimeType: string
  width: number
  height: number
  duration?: number | null
  prompt: string
  negativePrompt?: string | null
  model: string
  provider: string
  requestCount: number
  isPublic: boolean
  isPromptPublic: boolean
  userId?: string | null
}): GenerationRecord {
  return {
    id: gen.id,
    createdAt: gen.createdAt,
    outputType: gen.outputType as GenerationRecord['outputType'],
    status: gen.status as GenerationRecord['status'],
    url: gen.url,
    storageKey: gen.storageKey,
    mimeType: gen.mimeType,
    width: gen.width,
    height: gen.height,
    duration: gen.duration,
    prompt: gen.prompt,
    negativePrompt: gen.negativePrompt,
    model: gen.model,
    provider: gen.provider,
    requestCount: gen.requestCount,
    isPublic: gen.isPublic,
    isPromptPublic: gen.isPromptPublic,
    userId: gen.userId,
  }
}
