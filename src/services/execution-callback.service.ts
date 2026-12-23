import 'server-only'

import { z } from 'zod'

import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import { EXECUTION_PROGRESS_STAGE_VALUES } from '@/constants/generation-progress'
import {
  CharacterImagePickSchema,
  CharacterLookIdsSchema,
  type ExecutionCallbackPayload,
} from '@/types'
import {
  executionCallbackStatusDataSchema,
  ExecutionCallbackErrorDataSchema,
  ExecutionCallbackResultDataSchema,
  GenerationSourceSurfaceSchema,
  SearchGroundingResultSchema,
} from '@/types'
import {
  AudioVoiceMetaSchema,
  audioVoiceGenerationFields,
} from '@/lib/audio-voice-meta'
import {
  db,
  isPermanentDatabaseError,
  isTransientDatabaseError,
} from '@/lib/db'
import type { Prisma } from '@/lib/generated/prisma/client'
import { ApiRequestError, GenerationValidationError } from '@/lib/errors'
import { parseH3LatentsMetadata } from '@/lib/h3-latents'
import { logger } from '@/lib/logger'
import {
  GENERATION_STAGE,
  GenerationStageTimer,
  withGenerationObservability,
} from '@/lib/generation-observability'
import { createGeneration } from '@/services/generation.service'
import { buildRecipeSnapshotForUser } from '@/features/prompts/server'
import { storableMimeTypeOr } from '@/lib/storable-mime'
import { isSvgMimeType } from '@/lib/svg-image'
import {
  buildImageRecipeDraft,
  finalizeGenerationRecipe,
} from '@/services/generation-recipe.service'
import {
  enqueueImagePreviewDerivatives,
  processImagePreviewDerivativeOutbox,
} from '@/services/image/image-preview-derivative.service'
import {
  createVideoPosterAsset,
  generateStorageKey,
  getR2PublicUrl,
  streamUploadToR2,
} from '@/services/storage/r2'
import {
  completeGenerationJob,
  createApiUsageEntry,
  failActiveGenerationJob,
} from '@/services/usage.service'

const GENERATION_JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const

const TERMINAL_GENERATION_JOB_STATUSES = [
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const

export type ExecutionCallbackJobStatus =
  (typeof GENERATION_JOB_STATUSES)[number]

export type ExecutionCallbackAction =
  | 'logged'
  | 'completed'
  | 'failed'
  | 'ignored-terminal'
  | 'ignored-concurrent'
  | 'not-found'

export interface CallbackResult {
  runId: string
  jobStatus: ExecutionCallbackJobStatus
  action: ExecutionCallbackAction
}

export interface ExecutionCallbackOptions {
  /**
   * 把不必挡住回调响应的活挂到响应之后跑——路由传 next/server 的 `after`。
   * 不传 = 就地 await。目前只有图片的缩略图 / 预览图走这里。
   */
  defer?: (task: () => Promise<void>) => void
}

/**
 * 「判死」而不是「真死」的失败码：我们这边没等到结果就先判了失败，服务商那边的任务
 * 可能还在跑、事后成功并且已经计费。
 *
 *  - `callback_timeout`：sweeper（1 小时）/ 3D reaper（20 分钟）没听到 worker 回音就判死；
 *    worker 其实可能还在轮询，之后照样发回 result。
 *  - `generation_wait_limit`：worker 等满自己的预算先停手，providerJobId 留在任务行上，
 *    之后认领到的结果从这里进来。
 *  - `execution_worker_unavailable`：派发一直没等到 worker 应答就放弃了；请求其实可能送到了，
 *    只是应答丢在路上，worker 那边照样跑完。
 *
 * 这几类任务收到**成功**的 result 仍要落库，并把状态从 FAILED 纠正回 COMPLETED；
 * 迟到的失败回执照旧忽略（已经是失败了）。计费只在 finalize 写一次 ApiUsageLedger，
 * 失败路径从不写，所以复活不会重复记账；`claimRunningJobForFinalize` 的 CAS 保证
 * 同一任务只能被认领落库一次。⛔ CANCELLED（用户主动取消）和其它失败码永不复活。
 */
const REVIVABLE_FAILURE_CODES: readonly string[] = [
  GENERATION_ERROR_CODES.CALLBACK_TIMEOUT,
  GENERATION_ERROR_CODES.GENERATION_WAIT_LIMIT,
  GENERATION_ERROR_CODES.EXECUTION_WORKER_UNAVAILABLE,
]

function isRevivableFailedJob(job: {
  status: string
  errorCode: string | null
}): boolean {
  return (
    job.status === 'FAILED' &&
    job.errorCode !== null &&
    REVIVABLE_FAILURE_CODES.includes(job.errorCode)
  )
}

function isTerminalGenerationJobStatus(
  status: ExecutionCallbackJobStatus,
): boolean {
  return TERMINAL_GENERATION_JOB_STATUSES.some(
    (terminalStatus) => terminalStatus === status,
  )
}

function toExecutionCallbackJobStatus(
  status: string,
): ExecutionCallbackJobStatus {
  const parsedStatus = GENERATION_JOB_STATUSES.find((item) => item === status)

  if (!parsedStatus) {
    throw new ApiRequestError(
      'EXECUTION_RUN_STATUS_INVALID',
      500,
      'errors.common.unexpected',
      'Execution run has an invalid job status.',
    )
  }

  return parsedStatus
}

/**
 * 服务商这次实际用的种子：视频走 `resultData.seed`，图片走 `providerMetadata.seed`
 * （Ideogram 回传、NovelAI 由 Worker 随机挑后带回）。只认非负安全整数。
 */
function readProviderSeed(resultData: {
  seed?: number
  providerMetadata?: Record<string, unknown>
}): number | undefined {
  const candidate = resultData.seed ?? resultData.providerMetadata?.seed
  return typeof candidate === 'number' &&
    Number.isSafeInteger(candidate) &&
    candidate >= 0
    ? candidate
    : undefined
}

const WorkerJobMetadataSchema = ExecutionCallbackResultDataSchema.pick({
  providerMetadata: true,
})
  .partial()
  .extend({
    outputType: z.enum(['VIDEO', 'AUDIO', 'MODEL_3D', 'IMAGE']).optional(),
    previewUrl: z.string().url().optional(),
    executionStage: z.enum(EXECUTION_PROGRESS_STAGE_VALUES).optional(),
    referenceImageUrl: z.string().url().optional(),
    referenceImages: z.array(z.string().url()).optional(),
    characterCardIds: z.array(z.string().min(1)).optional(),
    characterLookIds: CharacterLookIdsSchema.optional(),
    projectId: z.string().min(1).optional(),
    isFreeGeneration: z.boolean().optional(),
    audioFormat: z.string().min(1).optional(),
    // IMAGE async metadata — mirrors ImageQueueMetadata in submit-image.service
    aspectRatio: z.string().min(1).optional(),
    creditCost: z.number().int().positive().optional(),
    apiKeyId: z.string().min(1).optional(),
    originalModelId: z.string().min(1).optional(),
    advancedParams: z.unknown().optional(),
    /** 派发前替用户定的种子（Runner / fal / Replicate 出图），见 `assignDispatchSeed`。 */
    assignedSeed: z.number().int().nonnegative().optional(),
    recipeUsage: z.unknown().optional(),
    /** 视频提交时起草的生成配方（p-auto-recipe），回调定稿后写进 Generation.recipe。 */
    recipe: z.unknown().optional(),
    runGroupId: z.string().min(1).optional(),
    runGroupType: z.enum(['single', 'compare', 'variant']).optional(),
    runGroupIndex: z.number().int().min(0).optional(),
    multiViewBatchId: z.string().min(1).optional(),
    multiViewAngle: z.enum(['back', 'left', 'right']).optional(),
    sourceGenerationId: z.string().min(1).optional(),
    imageOperation: z.literal('precise-edit').optional(),
    imageEditSourcePrompt: z.string().optional(),
    sourceSurface: GenerationSourceSurfaceSchema.optional(),
    /**
     * 助手给这一枪起的名（切片 Y）—— 提交时随队列元数据存进
     * `GenerationJob.externalRequestId`，落库这一跳交给
     * `createGeneration({ displayLabel })` 当产物名的摘要段。
     * ⚠ 上限与 `StudioGenerateSchema.displayLabel` / `GenerateVideoRequestSchema`
     * 同源（160）：两处分家的表现是名字在队列里被静默截一刀。
     */
    displayLabel: z.string().min(1).max(160).optional(),
    studioSnapshot: z
      .object({
        /** 用户原话（编译前），落进 `snapshot.freePrompt`。 */
        freePrompt: z.string().optional(),
        characterCards: z
          .array(
            z.object({
              id: z.string(),
              version: z.number().int(),
              lookId: z.string().optional(),
              /** 当时勾的那几张（重混原样挂回，⛔ 全选这套造型）。 */
              imagePicks: z.array(CharacterImagePickSchema).optional(),
            }),
          )
          .optional(),
      })
      .optional(),
    /**
     * Hyper3D Rodin mesh-first: true on the first-pass mesh-only Generation.
     * Mirrored from the job's queue meta — see `submitWorker3DGeneration` in
     * generate-3d.service.ts. The UI uses it to surface "Continue with
     * textures" / "Keep as final" affordances on the resulting Generation.
     */
    rodinMeshFirst: z.boolean().optional(),
    /**
     * Hyper3D Rodin mesh-first: lineage pointer from a textured continuation
     * back to its mesh-only parent Generation. Lets the gallery hide the
     * mesh-only preview once its textured continuation lands.
     */
    parentGenerationId: z.string().min(1).optional(),
    /**
     * 「先搜再画」来源的暂放位：worker 出图那一步用 status 回调写进来，
     * `checkImageGenerationStatus` 第一次读到「完成」时交给发起者并当场清掉，
     * 没人取的由每日清理清掉（⛔ 不进 Generation）。坏数据只丢这一格，
     * 不能拖垮整份元数据 —— finalize 还要靠它落库。
     */
    searchGrounding: SearchGroundingResultSchema.optional().catch(undefined),
  })
  // 音频「谁念的」（voiceId / voiceName / 封面）：⛔ 漏掉 = 配音台认不出这一句（11-17 真机）。
  .extend(AudioVoiceMetaSchema.shape)

/**
 * The worker's queue metadata (including `referenceImages`) is stored in
 * `GenerationJob.externalRequestId` — a JSON blob reusing a column named for
 * something else, not an actual external request id. Exported so the
 * status-check services can derive `hasReferenceImage` for
 * `buildGenerationFailureResponseFields` without duplicating this parsing.
 */
export function parseWorkerJobMetadata(value: string | null) {
  if (!value) return {}

  try {
    const parsed = JSON.parse(value)
    const result = WorkerJobMetadataSchema.safeParse(parsed)
    return result.success ? result.data : {}
  } catch {
    return {}
  }
}

export function getImageInputCount(metadata: {
  referenceImageUrl?: string
  referenceImages?: string[]
}): number {
  return (
    metadata.referenceImages?.length ?? (metadata.referenceImageUrl ? 1 : 0)
  )
}

/** SVG 只有 worker 清洗后自己存的那一种，照记；其余按能存的名单收。 */
function resultMimeType(reported: string | undefined, fallback: string) {
  return isSvgMimeType(reported) && reported
    ? reported
    : storableMimeTypeOr(reported, fallback)
}

function getDefaultMimeType(outputType: 'VIDEO' | 'AUDIO'): string {
  return outputType === 'AUDIO' ? 'audio/wav' : 'video/mp4'
}

function inferAudioFormat(mimeType: string, configuredFormat?: string): string {
  if (configuredFormat) return configuredFormat

  const normalized = mimeType.toLowerCase()
  if (normalized.includes('wav')) return 'wav'
  if (normalized.includes('opus')) return 'opus'
  return 'mp3'
}

function parseResultData(payload: ExecutionCallbackPayload) {
  const result = ExecutionCallbackResultDataSchema.safeParse(payload.data)

  if (!result.success) {
    throw new GenerationValidationError(
      result.error.issues.map((issue) => ({
        field: String(issue.path?.join('.') ?? ''),
        message: issue.message,
      })),
    )
  }

  return result.data
}

/**
 * Worker 说「文件已经在我们的 R2 里」时，那把 key 必须是这个任务的：Worker 拼的每一种路径都带
 * 任务主人的用户 id 或任务 id（图层、H3 latents 也是）。对不上就拒收，任务原样留着等真正的结果。
 */
function assertStorageKeysBelongToJob(
  job: { id: string; userId: string },
  resultData: ReturnType<typeof parseResultData>,
): void {
  const latents = parseH3LatentsMetadata(resultData.providerMetadata?.h3Latents)
  const foreignKey = [
    resultData.imageR2Key,
    resultData.videoR2Key,
    resultData.audioR2Key,
    resultData.glbR2Key,
    latents?.pass1Key,
    latents?.pass2Key,
    ...(resultData.layers ?? []).map((layer) => layer.imageR2Key),
  ].find(
    (key) =>
      key !== undefined &&
      (key.split('/').includes('..') ||
        !(
          key.startsWith(`generations/${job.userId}/`) || key.includes(job.id)
        )),
  )
  if (foreignKey === undefined) return

  logger.error('Execution callback refused: storage key is not this run’s', {
    runId: job.id,
    storageKey: foreignKey,
  })
  throw new GenerationValidationError([
    { field: 'data', message: 'Storage key does not belong to this run.' },
  ])
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
}

function buildProviderFailureJson(params: {
  job: {
    provider: string
    modelId: string
    adapterType: string
  }
  error: string
  errorCode?: string
  providerMetadata?: Record<string, unknown>
}): Prisma.InputJsonValue {
  return toPrismaJson({
    provider: params.job.provider,
    modelId: params.job.modelId,
    adapterType: params.job.adapterType,
    error: params.error,
    errorCode: params.errorCode,
    providerMetadata: params.providerMetadata,
  })
}

/**
 * Best-effort persist of the upstream provider job id reported by a worker
 * `status` callback. Uses `updateMany` with a non-terminal status filter as a
 * CAS guard so a late/duplicate status callback can never clobber a job a
 * concurrent finalize/cancel has already moved past QUEUED/RUNNING. Parse
 * failures and missing `providerJobId` are silent no-ops — a status callback
 * must never fail the generation's main path.
 */
async function persistProviderJobIdFromStatusCallback(
  jobId: string,
  data: unknown,
): Promise<void> {
  const result = executionCallbackStatusDataSchema.safeParse(data)

  if (!result.success || !result.data.providerJobId) return

  await db.generationJob.updateMany({
    where: { id: jobId, status: { in: ['QUEUED', 'RUNNING'] } },
    data: { providerJobId: result.data.providerJobId },
  })
}

/**
 * Best-effort persist of the progress fields a worker `status` callback can
 * carry for an IMAGE job — the streamed `previewUrl`, the worker-reported
 * `executionStage` (runner queued / running) and the 「先搜再画」 sources
 * waiting to be handed to the requester once. Same CAS guard as
 * `persistProviderJobIdFromStatusCallback`, plus an `externalRequestId` match
 * so two concurrent status callbacks cannot lose each other's field.
 */
async function persistImageStatusMetadata(
  job: { id: string; externalRequestId: string | null },
  data: unknown,
): Promise<void> {
  const statusData = executionCallbackStatusDataSchema.safeParse(data)
  if (!statusData.success) return

  const { previewUrl, executionStage, searchGrounding } = statusData.data
  if (!previewUrl && !executionStage && !searchGrounding) return

  const metadata = parseWorkerJobMetadata(job.externalRequestId)
  if (metadata?.outputType !== 'IMAGE') return

  await db.generationJob.updateMany({
    where: {
      id: job.id,
      status: { in: ['QUEUED', 'RUNNING'] },
      externalRequestId: job.externalRequestId,
    },
    data: {
      externalRequestId: JSON.stringify({
        ...JSON.parse(job.externalRequestId ?? '{}'),
        ...(previewUrl ? { previewUrl } : {}),
        ...(executionStage ? { executionStage } : {}),
        ...(searchGrounding ? { searchGrounding } : {}),
      }),
    },
  })
}

export async function handleExecutionCallback(
  payload: ExecutionCallbackPayload,
  options: ExecutionCallbackOptions = {},
): Promise<CallbackResult> {
  const job = await db.generationJob.findUnique({
    where: { id: payload.runId },
    select: {
      id: true,
      userId: true,
      status: true,
      errorCode: true,
      adapterType: true,
      provider: true,
      modelId: true,
      prompt: true,
      externalRequestId: true,
      createdAt: true,
    },
  })

  if (!job) {
    logger.warn('Execution callback run not found', {
      runId: payload.runId,
      kind: payload.kind,
    })

    throw new ApiRequestError(
      'EXECUTION_RUN_NOT_FOUND',
      404,
      'errors.execution.runNotFound',
      'Execution run not found.',
    )
  }

  const jobStatus = toExecutionCallbackJobStatus(job.status)

  // 被判死的任务等来了迟到的成功结果：照常落库，状态由 finalize 的 CAS 纠正回 COMPLETED。
  if (
    payload.kind === 'result' &&
    isRevivableFailedJob(job) &&
    !ExecutionCallbackErrorDataSchema.safeParse(payload.data).success
  ) {
    logger.warn('Late execution result arrived for a reaped job; finalizing', {
      runId: job.id,
      previousErrorCode: job.errorCode,
    })
    return finalizeExecutionResult(payload, job, jobStatus, options)
  }

  if (isTerminalGenerationJobStatus(jobStatus)) {
    logger.info('Execution callback ignored for terminal run', {
      runId: job.id,
      kind: payload.kind,
      jobStatus,
    })

    return {
      runId: job.id,
      jobStatus,
      action: 'ignored-terminal',
    }
  }

  switch (payload.kind) {
    case 'ping':
      logger.info('Execution callback ping logged', {
        runId: job.id,
        jobStatus,
        ts: payload.ts,
      })
      break
    case 'status':
      logger.info('Execution callback status logged', {
        runId: job.id,
        jobStatus,
        ts: payload.ts,
      })
      await persistProviderJobIdFromStatusCallback(job.id, payload.data)
      await persistImageStatusMetadata(job, payload.data)
      break
    case 'result':
      return finalizeExecutionResult(payload, job, jobStatus, options)
  }

  return {
    runId: job.id,
    jobStatus,
    action: 'logged',
  }
}

class ConcurrentCallbackError extends Error {
  constructor(readonly runId: string) {
    super(`Concurrent execution callback for already-finalized run ${runId}`)
    this.name = 'ConcurrentCallbackError'
  }
}

/**
 * 落库没成、但成品没丢（文件已在我们的 R2，或只是数据库一时不可用）：原样抛出，路由回 5xx，
 * Worker 会重发这条回执；事务已回滚，重来不会落两份。⛔ 在这里判失败 = 付过钱的成品没人认领。
 * 重发也不会成的那几种不抛：让调用方当场判失败，⛔ 让人对着转圈等几小时重试。
 */
function rethrowForCallbackRetry(
  error: unknown,
  runId: string,
  workerUploadedKey: string | undefined,
): void {
  if (isPermanentDatabaseError(error)) return
  if (!workerUploadedKey && !isTransientDatabaseError(error)) return
  logger.error('Execution result not saved; waiting for the callback retry', {
    runId,
    storageKey: workerUploadedKey,
    error: error instanceof Error ? error.message : String(error),
  })
  throw error
}

async function getConcurrentCallbackResult(
  runId: string,
): Promise<CallbackResult> {
  const persisted = await db.generationJob.findUnique({
    where: { id: runId },
    select: { status: true },
  })

  if (!persisted) {
    throw new ApiRequestError(
      'EXECUTION_RUN_NOT_FOUND',
      404,
      'errors.execution.runNotFound',
      'Execution run not found.',
    )
  }

  return {
    runId,
    jobStatus: toExecutionCallbackJobStatus(persisted.status),
    action: 'ignored-concurrent',
  }
}

async function failCallbackJob(
  runId: string,
  input: Parameters<typeof failActiveGenerationJob>[1],
): Promise<CallbackResult> {
  const failure = await failActiveGenerationJob(runId, input)

  if (failure.transitioned) {
    return { runId, jobStatus: 'FAILED', action: 'failed' }
  }

  if (!failure.status) {
    throw new ApiRequestError(
      'EXECUTION_RUN_NOT_FOUND',
      404,
      'errors.execution.runNotFound',
      'Execution run not found.',
    )
  }

  return {
    runId,
    jobStatus: toExecutionCallbackJobStatus(failure.status),
    action: 'ignored-concurrent',
  }
}

/**
 * CAS guard used inside finalize transactions. Atomically flips the job
 * RUNNING → COMPLETED; a concurrent duplicate `result` callback that loses the
 * race sees count === 0 and must abort, preventing a double Generation + double
 * ApiUsageLedger (neither row has a unique constraint to catch the duplicate).
 *
 * A job that was only *judged* dead (`REVIVABLE_FAILURE_CODES`) is claimable
 * too: its late success lands once and the status is corrected back. That also
 * covers a reaper flipping RUNNING → FAILED while this result was uploading.
 */
async function claimRunningJobForFinalize(
  tx: Pick<typeof db, 'generationJob'>,
  jobId: string,
): Promise<boolean> {
  const claim = await tx.generationJob.updateMany({
    where: {
      id: jobId,
      OR: [
        { status: 'RUNNING' },
        { status: 'FAILED', errorCode: { in: [...REVIVABLE_FAILURE_CODES] } },
      ],
    },
    data: { status: 'COMPLETED' },
  })
  return claim.count === 1
}

/**
 * 服务商审核拦截的**阶段与类别**（OpenAI 的 `moderation_details`）前置到错误原话上。
 *
 * 🔬 2026-10-08 马尔福画布：哈利、赫敏两张都是「出图后（output）· other」被拦 —— 多半是
 * 3D 化后像真人演员；而存下来的只有一句「被安全系统拒绝」，助手只能按性相关去改，
 * 写了一堆「穿戴整齐」也没用。带上阶段和类别，它才分得清该改哪一句。
 * ⚠ 摘录可能被截断，⛔ 不整段 JSON.parse，只抠这两个字段。
 */
function moderationNote(
  providerMetadata: Record<string, unknown> | undefined,
): string | null {
  const excerpt = providerMetadata?.bodyExcerpt
  if (typeof excerpt !== 'string') return null
  const stage = /"moderation_stage"\s*:\s*"([\w-]+)"/.exec(excerpt)?.[1]
  const categories = /"categories"\s*:\s*\[([^\]]*)\]/
    .exec(excerpt)?.[1]
    ?.match(/[\w-]+/g)
  const parts = [stage, categories?.join(', ')].filter(Boolean)
  return parts.length ? `[moderation: ${parts.join(' · ')}]` : null
}

async function finalizeExecutionResult(
  payload: ExecutionCallbackPayload,
  job: {
    id: string
    userId: string
    status: string
    adapterType: string
    provider: string
    modelId: string
    prompt: string | null
    externalRequestId: string | null
    createdAt: Date
  },
  jobStatus: ExecutionCallbackJobStatus,
  options: ExecutionCallbackOptions,
): Promise<CallbackResult> {
  const errorResult = ExecutionCallbackErrorDataSchema.safeParse(payload.data)

  if (errorResult.success) {
    const moderation = moderationNote(errorResult.data.providerMetadata)
    const failure = await failActiveGenerationJob(job.id, {
      requestCount: errorResult.data.requestCount,
      errorMessage: moderation
        ? `${moderation} ${errorResult.data.error}`
        : errorResult.data.error,
      errorCode: errorResult.data.errorCode,
      providerFailure: buildProviderFailureJson({
        job,
        error: errorResult.data.error,
        errorCode: errorResult.data.errorCode,
        providerMetadata: errorResult.data.providerMetadata,
      }),
    })

    if (!failure.transitioned) {
      if (!failure.status) {
        throw new ApiRequestError(
          'EXECUTION_RUN_NOT_FOUND',
          404,
          'errors.execution.runNotFound',
          'Execution run not found.',
        )
      }

      const persistedStatus = toExecutionCallbackJobStatus(failure.status)
      logger.info(
        'Late provider failure callback ignored after status changed',
        {
          runId: job.id,
          previousJobStatus: jobStatus,
          persistedJobStatus: persistedStatus,
        },
      )
      return {
        runId: job.id,
        jobStatus: persistedStatus,
        action: 'ignored-concurrent',
      }
    }

    logger.error('Execution callback result reported provider failure', {
      runId: job.id,
      previousJobStatus: jobStatus,
      failureKind: 'provider',
      error: errorResult.data.error,
      errorCode: errorResult.data.errorCode,
      requestCount: errorResult.data.requestCount,
      providerMetadata: errorResult.data.providerMetadata,
    })

    return {
      runId: job.id,
      jobStatus: 'FAILED',
      action: 'failed',
    }
  }

  const resultData = parseResultData(payload)
  assertStorageKeysBelongToJob(job, resultData)
  const metadata = parseWorkerJobMetadata(job.externalRequestId)
  const outputType = metadata.outputType ?? 'VIDEO'

  if (outputType === 'MODEL_3D') {
    return finalizeModel3DResult(payload, resultData, job, metadata)
  }

  if (outputType === 'IMAGE') {
    return finalizeImageResult(payload, resultData, job, metadata, options)
  }

  const workerUploadedKey =
    outputType === 'AUDIO'
      ? resultData.audioR2Key
      : outputType === 'VIDEO'
        ? resultData.videoR2Key
        : undefined

  try {
    const timer = new GenerationStageTimer({
      outputType,
      jobId: job.id,
      modelId: job.modelId,
      adapterType: job.adapterType,
      provider: job.provider,
    })
    timer.setDuration(
      GENERATION_STAGE.PROVIDER_WAIT_POLL,
      Date.now() - job.createdAt.getTime(),
    )
    const mimeType = resultMimeType(
      resultData.mimeType,
      getDefaultMimeType(outputType),
    )
    const storageKey =
      workerUploadedKey ??
      generateStorageKey(
        outputType,
        job.userId,
        outputType === 'AUDIO'
          ? inferAudioFormat(mimeType, metadata.audioFormat)
          : undefined,
      )

    async function tryCreateVideoPosterAsset() {
      if (outputType !== 'VIDEO') return undefined
      if (!resultData.thumbnailUrl) {
        timer.addNote('video_poster_unavailable')
        return undefined
      }

      try {
        return await createVideoPosterAsset({
          sourceUrl: resultData.thumbnailUrl,
          sourceStorageKey: storageKey,
          fetchHeaders: resultData.fetchHeaders,
        })
      } catch (error) {
        logger.warn('Execution video poster derivative creation failed', {
          runId: job.id,
          storageKey,
          thumbnailUrl: resultData.thumbnailUrl,
          error: error instanceof Error ? error.message : String(error),
        })
        timer.addNote('video_poster_generation_failed')
        return undefined
      }
    }

    const uploadResult = workerUploadedKey
      ? { publicUrl: getR2PublicUrl(workerUploadedKey) }
      : await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
          streamUploadToR2({
            sourceUrl: resultData.artifactUrl,
            key: storageKey,
            mimeType,
            fetchHeaders: resultData.fetchHeaders,
          }),
        )
    timer.addNote(
      workerUploadedKey
        ? 'result_uploaded_by_worker'
        : 'result_download_streamed_with_r2_upload',
    )
    const posterAsset =
      outputType === 'VIDEO'
        ? await timer.measure(
            GENERATION_STAGE.THUMBNAIL_GENERATION,
            tryCreateVideoPosterAsset,
          )
        : undefined

    const audioVoice =
      outputType === 'AUDIO' ? audioVoiceGenerationFields(metadata) : null

    const generation = await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
      db.$transaction(async (tx) => {
        if (!(await claimRunningJobForFinalize(tx, job.id))) {
          throw new ConcurrentCallbackError(job.id)
        }
        const createdGeneration = await createGeneration(
          {
            url: uploadResult.publicUrl,
            storageKey,
            mimeType,
            previewUrl: audioVoice?.previewUrl,
            thumbnailUrl: posterAsset?.thumbnailUrl,
            thumbnailStorageKey: posterAsset?.thumbnailStorageKey,
            width: outputType === 'VIDEO' ? (resultData.width ?? 0) : 0,
            height: outputType === 'VIDEO' ? (resultData.height ?? 0) : 0,
            duration: resultData.duration,
            referenceImageUrl:
              outputType === 'VIDEO' ? metadata.referenceImageUrl : undefined,
            prompt: job.prompt ?? '',
            model: job.modelId,
            provider: job.provider,
            requestCount: resultData.requestCount ?? 1,
            seed: resultData.seed != null ? BigInt(resultData.seed) : undefined,
            recipe:
              outputType === 'VIDEO'
                ? finalizeGenerationRecipe(
                    metadata.recipe,
                    readProviderSeed(resultData),
                  )
                : undefined,
            outputType,
            userId: job.userId,
            characterCardIds:
              outputType === 'VIDEO' ? metadata.characterCardIds : undefined,
            characterLookIds:
              outputType === 'VIDEO' ? metadata.characterLookIds : undefined,
            projectId: metadata.projectId,
            isFreeGeneration: metadata.isFreeGeneration,
            displayLabel: metadata.displayLabel,
            snapshot: withGenerationObservability(
              {
                ...audioVoice?.snapshot,
                executionCallback: {
                  runId: payload.runId,
                  ts: payload.ts,
                  artifactUrl: resultData.artifactUrl,
                  thumbnailUrl: resultData.thumbnailUrl,
                  providerMetadata: resultData.providerMetadata,
                  cost: resultData.cost,
                },
              },
              timer,
            ),
          },
          tx,
        )

        await completeGenerationJob(
          job.id,
          {
            generationId: createdGeneration.id,
            requestCount: resultData.requestCount ?? 1,
          },
          tx,
        )

        await createApiUsageEntry(
          {
            userId: job.userId,
            generationId: createdGeneration.id,
            generationJobId: job.id,
            adapterType: job.adapterType,
            provider: job.provider,
            modelId: job.modelId,
            requestCount: resultData.requestCount ?? 1,
            inputImageCount:
              outputType === 'VIDEO' && metadata.referenceImageUrl ? 1 : 0,
            outputImageCount: 0,
            width: outputType === 'VIDEO' ? resultData.width : undefined,
            height: outputType === 'VIDEO' ? resultData.height : undefined,
            durationMs: Date.now() - job.createdAt.getTime(),
            wasSuccessful: true,
          },
          tx,
        )

        return createdGeneration
      }),
    )

    logger.info('Execution callback result finalized', {
      runId: job.id,
      generationId: generation.id,
    })
    timer.setContext({ generationId: generation.id })
    timer.log({ runId: job.id })

    return {
      runId: job.id,
      jobStatus: 'COMPLETED',
      action: 'completed',
    }
  } catch (error) {
    if (error instanceof ConcurrentCallbackError) {
      logger.info('Concurrent execution callback ignored (already finalized)', {
        runId: job.id,
      })
      return getConcurrentCallbackResult(job.id)
    }

    rethrowForCallbackRetry(error, job.id, workerUploadedKey)

    const message =
      error instanceof Error
        ? error.message
        : 'Execution result finalization failed'

    const failureResult = await failCallbackJob(job.id, {
      requestCount: resultData.requestCount,
      errorMessage: message,
      errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
      providerFailure: buildProviderFailureJson({
        job,
        error: message,
        errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
        providerMetadata: resultData.providerMetadata,
      }),
    })

    logger.error('Execution callback result finalization failed', {
      runId: job.id,
      previousJobStatus: jobStatus,
      failureKind: 'finalization',
      error: message,
    })

    return failureResult
  }
}

async function finalizeModel3DResult(
  payload: ExecutionCallbackPayload,
  resultData: ReturnType<typeof parseResultData>,
  job: {
    id: string
    userId: string
    status: string
    adapterType: string
    provider: string
    modelId: string
    prompt: string | null
    externalRequestId: string | null
    createdAt: Date
  },
  metadata: ReturnType<typeof parseWorkerJobMetadata>,
): Promise<CallbackResult> {
  const glbR2Key = resultData.glbR2Key
  if (!glbR2Key) {
    const message = 'MODEL_3D callback missing glbR2Key'
    const failureResult = await failCallbackJob(job.id, {
      errorMessage: message,
      errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
      providerFailure: buildProviderFailureJson({
        job,
        error: message,
        errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
        providerMetadata: resultData.providerMetadata,
      }),
    })
    logger.error(
      'Execution callback MODEL_3D finalization failed: missing glbR2Key',
      {
        runId: job.id,
        failureKind: 'finalization',
        error: message,
      },
    )
    return failureResult
  }

  const timer = new GenerationStageTimer({
    outputType: 'MODEL_3D',
    jobId: job.id,
    modelId: job.modelId,
    adapterType: job.adapterType,
    provider: job.provider,
  })
  timer.setDuration(
    GENERATION_STAGE.PROVIDER_WAIT_POLL,
    Date.now() - job.createdAt.getTime(),
  )

  try {
    const modelUrl = getR2PublicUrl(glbR2Key)
    const generation = await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
      db.$transaction(async (tx) => {
        if (!(await claimRunningJobForFinalize(tx, job.id))) {
          throw new ConcurrentCallbackError(job.id)
        }
        const createdGeneration = await createGeneration(
          {
            url: modelUrl,
            storageKey: glbR2Key,
            mimeType: 'model/gltf-binary',
            modelUrl,
            modelStorageKey: glbR2Key,
            width: 0,
            height: 0,
            referenceImageUrl: metadata.referenceImageUrl,
            prompt: job.prompt ?? '',
            model: job.modelId,
            provider: job.provider,
            requestCount: resultData.requestCount ?? 1,
            outputType: 'MODEL_3D',
            userId: job.userId,
            projectId: metadata.projectId,
            isFreeGeneration: metadata.isFreeGeneration,
            snapshot: withGenerationObservability(
              {
                executionCallback: {
                  runId: payload.runId,
                  ts: payload.ts,
                  artifactUrl: resultData.artifactUrl,
                  providerMetadata: resultData.providerMetadata,
                  cost: resultData.cost,
                },
                // Rodin mesh-first lineage. `rodinMeshFirst=true` marks this
                // Generation as a mesh-only preview that the UI can offer to
                // continue with textures or keep as final. `parentGenerationId`
                // links a textured continuation back to its mesh-only parent.
                ...(metadata.rodinMeshFirst && { rodinMeshFirst: true }),
                ...(metadata.parentGenerationId && {
                  parentGenerationId: metadata.parentGenerationId,
                }),
              },
              timer,
            ),
          },
          tx,
        )

        await completeGenerationJob(
          job.id,
          {
            generationId: createdGeneration.id,
            requestCount: resultData.requestCount ?? 1,
          },
          tx,
        )

        await createApiUsageEntry(
          {
            userId: job.userId,
            generationId: createdGeneration.id,
            generationJobId: job.id,
            adapterType: job.adapterType,
            provider: job.provider,
            modelId: job.modelId,
            requestCount: resultData.requestCount ?? 1,
            inputImageCount: metadata.referenceImageUrl ? 1 : 0,
            outputImageCount: 0,
            durationMs: Date.now() - job.createdAt.getTime(),
            wasSuccessful: true,
          },
          tx,
        )

        return createdGeneration
      }),
    )

    logger.info('Execution callback MODEL_3D result finalized', {
      runId: job.id,
      generationId: generation.id,
      ...(metadata.rodinMeshFirst && { rodinMeshFirst: true }),
      ...(metadata.parentGenerationId && {
        parentGenerationId: metadata.parentGenerationId,
      }),
    })
    timer.setContext({ generationId: generation.id })
    timer.log({ runId: job.id })

    return { runId: job.id, jobStatus: 'COMPLETED', action: 'completed' }
  } catch (error) {
    if (error instanceof ConcurrentCallbackError) {
      logger.info('Concurrent execution callback ignored (already finalized)', {
        runId: job.id,
      })
      return getConcurrentCallbackResult(job.id)
    }

    // GLB 一定已经在我们的 R2 里：等重发，只有重发也不会成的才判失败。
    rethrowForCallbackRetry(error, job.id, glbR2Key)

    const message =
      error instanceof Error
        ? error.message
        : 'Execution result finalization failed'
    logger.error('Execution callback result finalization failed', {
      runId: job.id,
      failureKind: 'finalization',
      error: message,
    })
    return failCallbackJob(job.id, {
      requestCount: resultData.requestCount,
      errorMessage: message,
      errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
      providerFailure: buildProviderFailureJson({
        job,
        error: message,
        errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
        providerMetadata: resultData.providerMetadata,
      }),
    })
  }
}

async function finalizeImageResult(
  payload: ExecutionCallbackPayload,
  resultData: ReturnType<typeof parseResultData>,
  job: {
    id: string
    userId: string
    status: string
    adapterType: string
    provider: string
    modelId: string
    prompt: string | null
    externalRequestId: string | null
    createdAt: Date
  },
  metadata: ReturnType<typeof parseWorkerJobMetadata>,
  options: ExecutionCallbackOptions,
): Promise<CallbackResult> {
  const timer = new GenerationStageTimer({
    outputType: 'IMAGE',
    jobId: job.id,
    modelId: job.modelId,
    adapterType: job.adapterType,
    provider: job.provider,
  })
  timer.setDuration(
    GENERATION_STAGE.PROVIDER_WAIT_POLL,
    Date.now() - job.createdAt.getTime(),
  )

  const mimeType = resultMimeType(resultData.mimeType, 'image/png')
  const workerUploadedKey = resultData.imageR2Key
  const storageKey =
    workerUploadedKey ?? generateStorageKey('IMAGE', job.userId)
  // Billing units are sealed by the server before dispatch. The worker's
  // requestCount describes provider attempts and must not override pricing.
  const requestCount = metadata.creditCost ?? resultData.requestCount ?? 1
  // 服务商回传的真实种子（Ideogram、NovelAI 随机挑的那颗）或派发前替用户定的那颗优先；都没有就记用户填的。
  const providerSeed = readProviderSeed(resultData) ?? metadata.assignedSeed
  const seedValue =
    providerSeed ??
    (metadata.advancedParams as { seed?: number } | undefined)?.seed

  try {
    const uploadResult = workerUploadedKey
      ? { publicUrl: getR2PublicUrl(workerUploadedKey) }
      : await timer.measure(GENERATION_STAGE.R2_UPLOAD, () =>
          streamUploadToR2({
            sourceUrl: resultData.artifactUrl,
            key: storageKey,
            mimeType,
            fetchHeaders: resultData.fetchHeaders,
          }),
        )
    timer.addNote(
      workerUploadedKey
        ? 'image_result_uploaded_by_worker'
        : 'image_result_download_streamed_with_r2_upload',
    )

    const recipe = finalizeGenerationRecipe(
      await buildImageRecipeDraft({
        userId: job.userId,
        modelId: job.modelId,
        prompt: job.prompt ?? '',
        aspectRatio: metadata.aspectRatio,
        advancedParams: metadata.advancedParams,
        referenceImages: metadata.referenceImages,
        characterCardIds: metadata.characterCardIds,
        imageOperation: metadata.imageOperation,
      }),
      providerSeed,
    )

    const recipeSnapshot = metadata.recipeUsage
      ? await buildRecipeSnapshotForUser(
          job.userId,
          metadata.recipeUsage as Parameters<
            typeof buildRecipeSnapshotForUser
          >[1],
        )
      : undefined

    const generation = await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
      db.$transaction(async (tx) => {
        if (!(await claimRunningJobForFinalize(tx, job.id))) {
          throw new ConcurrentCallbackError(job.id)
        }
        const createdGeneration = await createGeneration(
          {
            url: uploadResult.publicUrl,
            storageKey,
            mimeType,
            width: resultData.width ?? 0,
            height: resultData.height ?? 0,
            referenceImageUrl: metadata.referenceImageUrl,
            prompt:
              metadata.imageOperation === 'precise-edit'
                ? (metadata.imageEditSourcePrompt ?? '')
                : (job.prompt ?? ''),
            model: job.modelId,
            provider: job.provider,
            requestCount,
            isFreeGeneration: metadata.isFreeGeneration,
            outputType: 'IMAGE',
            searchGrounded:
              (metadata.advancedParams as { searchGrounding?: unknown })
                ?.searchGrounding === true,
            userId: job.userId,
            characterCardIds: metadata.characterCardIds,
            characterLookIds: metadata.characterLookIds,
            projectId: metadata.projectId,
            recipeSnapshot,
            recipe,
            seed: seedValue != null ? BigInt(seedValue) : undefined,
            runGroupId: metadata.runGroupId,
            runGroupType: metadata.runGroupType,
            runGroupIndex: metadata.runGroupIndex,
            sourceSurface: metadata.sourceSurface,
            displayLabel: metadata.displayLabel,
            // 图层拆分（进度表 62）：底图就是这条 Generation，图层作为子行在
            // 同一个事务里落库 —— provider 侧「任一图层失败整体报错，不支持
            // 部分成功」，落库这一跳没有理由比它松。⚠ worker 已经把每个图层
            // 传进 R2 了，这里存的是我们自己的 URL，不是 Ark 那条 24 小时链接。
            layers: resultData.layers?.map((layer) => ({
              zIndex: layer.zIndex,
              url: getR2PublicUrl(layer.imageR2Key),
              storageKey: layer.imageR2Key,
              mimeType: layer.mimeType,
              width: layer.width,
              height: layer.height,
              name: layer.name,
              description: layer.description,
              boundingBox: layer.boundingBox,
            })),
            snapshot: withGenerationObservability(
              {
                ...metadata.studioSnapshot,
                compiledPrompt:
                  metadata.imageOperation === 'precise-edit'
                    ? (metadata.imageEditSourcePrompt ?? '')
                    : (job.prompt ?? ''),
                modelId: job.modelId,
                aspectRatio:
                  metadata.imageOperation === 'precise-edit'
                    ? undefined
                    : metadata.aspectRatio,
                advancedParams: metadata.advancedParams,
                referenceImages: metadata.referenceImages,
                isFreeGeneration: metadata.isFreeGeneration,
                creditCost: metadata.creditCost,
                seed: seedValue,
                apiKeyId: metadata.apiKeyId,
                multiViewBatchId: metadata.multiViewBatchId,
                multiViewAngle: metadata.multiViewAngle,
                sourceGenerationId: metadata.sourceGenerationId,
                imageOperation: metadata.imageOperation,
                ...(metadata.imageOperation === 'precise-edit'
                  ? {
                      imageEditSourcePrompt: metadata.imageEditSourcePrompt,
                      imageEditPrompt: job.prompt ?? '',
                    }
                  : {}),
                executionCallback: {
                  runId: payload.runId,
                  ts: payload.ts,
                  artifactUrl: resultData.artifactUrl,
                  providerMetadata: resultData.providerMetadata,
                  providerRequestCount: resultData.requestCount,
                  cost: resultData.cost,
                },
              },
              timer,
            ),
          },
          tx,
        )

        await completeGenerationJob(
          job.id,
          { generationId: createdGeneration.id, requestCount },
          tx,
        )

        await createApiUsageEntry(
          {
            userId: job.userId,
            generationId: createdGeneration.id,
            generationJobId: job.id,
            adapterType: job.adapterType,
            provider: job.provider,
            modelId: job.modelId,
            requestCount,
            inputImageCount: getImageInputCount(metadata),
            // 图层也是 provider 真的产出的图（usage.generated_images 把它们算
            // 进去），所以用量按底图 + 图层数记，⛔ 不是恒 1。计费单位另算：
            // requestCount 上面已经被服务端封死，不受这里影响。
            outputImageCount: 1 + (resultData.layers?.length ?? 0),
            width: resultData.width,
            height: resultData.height,
            durationMs: Date.now() - job.createdAt.getTime(),
            wasSuccessful: true,
          },
          tx,
        )

        return createdGeneration
      }),
    )

    // Thumbnail/preview derivatives — best effort, never block finalization.
    // The outbox row is the durable record; it is processed right after the
    // callback responds, and an attempt that fails or gets cut short stays in
    // the outbox for the five-minute reconcile cron.
    // SVG 不做衍生图：缩略图管线只吃位图，列表直接用矢量原件（<img> 显示安全）。
    const previewOutbox = isSvgMimeType(mimeType)
      ? null
      : await enqueueImagePreviewDerivatives({
          generationJobId: job.id,
          generationId: generation.id,
          sourceStorageKey: storageKey,
        }).catch((error: unknown) => {
          logger.warn('Image preview derivative enqueue failed (callback)', {
            runId: job.id,
            error: error instanceof Error ? error.message : String(error),
          })
          return null
        })

    if (previewOutbox) {
      const outboxId = previewOutbox.id
      const derivePreviews = async () => {
        await processImagePreviewDerivativeOutbox(outboxId).catch(
          (error: unknown) => {
            logger.warn(
              'Image preview derivative processing failed (callback)',
              {
                runId: job.id,
                outboxId,
                error: error instanceof Error ? error.message : String(error),
              },
            )
          },
        )
      }
      if (options.defer) {
        options.defer(derivePreviews)
      } else {
        await derivePreviews()
      }
    }

    logger.info('Execution callback IMAGE result finalized', {
      runId: job.id,
      generationId: generation.id,
    })
    timer.setContext({ generationId: generation.id })
    timer.log({ runId: job.id })

    return { runId: job.id, jobStatus: 'COMPLETED', action: 'completed' }
  } catch (error) {
    if (error instanceof ConcurrentCallbackError) {
      logger.info('Concurrent execution callback ignored (already finalized)', {
        runId: job.id,
      })
      return getConcurrentCallbackResult(job.id)
    }

    rethrowForCallbackRetry(error, job.id, workerUploadedKey)

    const message =
      error instanceof Error
        ? error.message
        : 'IMAGE result finalization failed'

    const failureResult = await failCallbackJob(job.id, {
      requestCount: resultData.requestCount,
      errorMessage: message,
      errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
      providerFailure: buildProviderFailureJson({
        job,
        error: message,
        errorCode: GENERATION_ERROR_CODES.STORAGE_UPLOAD_FAILED,
        providerMetadata: resultData.providerMetadata,
      }),
    })

    logger.error('Execution callback IMAGE result finalization failed', {
      runId: job.id,
      failureKind: 'finalization',
      error: message,
    })

    return failureResult
  }
}
