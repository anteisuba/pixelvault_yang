import 'server-only'

import { getTranslations } from 'next-intl/server'
import { z } from 'zod'

import {
  EDIT_ASPECTS,
  EDIT_RESOLUTIONS,
  EDIT_TEXT_ANCHORS_TUPLE,
  EDIT_TRANSITIONS_TUPLE,
  EDIT_TRANSITION_SEC_MAX,
  EDIT_TEXT_FADE_MAX_SEC,
  EDIT_TEXT_MAX_LENGTH,
  EDIT_TEXT_TONES_TUPLE,
} from '@/constants/edit-desk'
import { RENDER_JOB_ADAPTER } from '@/constants/execution'
import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import {
  RENDER_DRAFT_R2_PREFIX,
  RENDER_DRAFT_RESOLUTION,
  RENDER_DRAFT_SHORT_SIDE,
  RENDER_LANDING_POSITION_LIMIT,
  RENDER_MAX_DURATION_SEC,
  RENDER_MAX_SEGMENTS,
  RENDER_PLAN_VERSION,
  RENDER_R2_PREFIX,
  RENDER_STEPS,
  RENDER_STEP_IDS,
  RENDER_WORKER,
  type RenderJobStatusId,
  type RenderStepId,
} from '@/constants/render-video'
import { DEFAULT_LOCALE, LOCALES, type AppLocale } from '@/i18n/routing'
import { db } from '@/lib/db'
import { ApiRequestError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { createInternalExecutionHeaders } from '@/lib/signature-verifiers/internal-execution'
import { createGeneration } from '@/services/generation.service'
import { isOwnedStorageUrl } from '@/services/storage/r2'
import { getUserByClerkId } from '@/services/user.service'
import { landRenderOnCanvas } from '@/services/video/render-landing.service'
import {
  completeGenerationJob,
  createGenerationJob,
  failActiveGenerationJob,
} from '@/services/usage.service'

/**
 * 剪辑台渲染层的服务面（S9 · spec §6）。
 *
 * 三件事：**入队**（建 `GenerationJob` → 签名派发给 `render-video` worker）、
 * **查状态**、**取消**；外加 worker 回调时的**回写**。
 *
 * ⛔ 这一层不算时间线：`RenderPlan` 由调用方用同一个纯函数 `toRenderPlan()` 算好
 * 交上来（剪辑台在浏览器里算，MCP `render` 在服务端算），这里只 Zod 校验 + 入队。
 * 理由是那份算术要被单测逐条钉住，而服务层跑不了纯函数测试的那种密度。⚠ 但**校验
 * 不能省** —— 浏览器来的载荷是不可信输入，服务端算的也过同一道。
 *
 * ⛔ 渲染一期**不扣积分**（owner 定）：成本 ≈ $0.007 / 2 分钟成片（CF Container
 * standard-3，调研 `video-edit-models.md` §1.3），量级上不值得为它做一套计费。
 * 护栏改用「时长上限 + 段数上限 + 每用户在飞任务数」——见下面三处。
 */

/* ─── Zod（与 `src/constants/render-video.ts` 的类型一一对应）──────────── */

/**
 * 素材地址。⚠ 必须是自己存储里的 http(s) 地址：容器会真的去下载它，而时间线上的
 * 素材本来就都在素材库里。⛔ `z.string().url()` 单独不够 —— 它放行任何 scheme。
 */
const AssetUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (value) =>
      (value.startsWith('https://') || value.startsWith('http://')) &&
      isOwnedStorageUrl(value),
    { message: 'Asset must be a file saved in the library.' },
  )

const RenderVideoSegmentSchema = z.object({
  id: z.string().trim().min(1).max(160),
  src: AssetUrlSchema,
  in: z.number().min(0).max(36_000),
  out: z.number().min(0).max(36_000),
  speed: z.number().min(0.25).max(4),
  muted: z.boolean(),
  transitionOut: z.enum(EDIT_TRANSITIONS_TUPLE),
  /** 这一接缝重叠多久（5a，已按两边段长夹过）。 */
  transitionSec: z.number().min(0).max(EDIT_TRANSITION_SEC_MAX),
  durationSec: z.number().min(0).max(RENDER_MAX_DURATION_SEC),
  sourceNodeId: z.string().trim().min(1).max(160),
  sourceVersionId: z.string().trim().min(1).max(160).optional(),
})

const RenderAudioSegmentSchema = z.object({
  id: z.string().trim().min(1).max(160),
  src: AssetUrlSchema,
  in: z.number().min(0).max(36_000),
  out: z.number().min(0).max(36_000),
  speed: z.number().min(0.25).max(4),
  gain: z.number().min(0).max(2),
  startSec: z.number().min(0).max(RENDER_MAX_DURATION_SEC),
  durationSec: z.number().min(0).max(RENDER_MAX_DURATION_SEC),
  sourceNodeId: z.string().trim().min(1).max(160),
})

/**
 * 一段字幕（S8d）。⚠ 与画面 / 声音段不同，它**没有 `src`** —— 内容就在载荷里，
 * 所以这里守的是长度与区间，⛔ 不必过 `AssetUrlSchema`。
 */
const RenderTextSegmentSchema = z.object({
  id: z.string().trim().min(1).max(160),
  text: z.string().min(1).max(EDIT_TEXT_MAX_LENGTH),
  startSec: z.number().min(0).max(RENDER_MAX_DURATION_SEC),
  durationSec: z.number().min(0).max(RENDER_MAX_DURATION_SEC),
  anchor: z.enum(EDIT_TEXT_ANCHORS_TUPLE),
  fontSizePx: z.number().int().min(1).max(2048),
  marginPx: z.number().int().min(0).max(2048),
  tone: z.enum(EDIT_TEXT_TONES_TUPLE),
  fadeSec: z.number().min(0).max(EDIT_TEXT_FADE_MAX_SEC),
})

export const RenderPlanSchema = z.object({
  version: z.literal(RENDER_PLAN_VERSION),
  name: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  output: z.object({
    aspect: z.enum(EDIT_ASPECTS),
    // 小样的 480p 只由服务端（MCP `render` draft）算出来，剪辑台的下拉里没有它。
    resolution: z.enum([...EDIT_RESOLUTIONS, RENDER_DRAFT_RESOLUTION]),
    width: z.number().int().min(16).max(7680),
    height: z.number().int().min(16).max(7680),
    fps: z.number().int().min(1).max(60),
  }),
  video: z.array(RenderVideoSegmentSchema).min(1).max(RENDER_MAX_SEGMENTS),
  audio: z.array(RenderAudioSegmentSchema).max(RENDER_MAX_SEGMENTS),
  music: z.array(RenderAudioSegmentSchema).max(RENDER_MAX_SEGMENTS),
  /**
   * 字幕（S8d）。⚠ `.default([])`：S8d 之前的客户端发不出这一项，而一条**在飞**的
   * 断点续传会把当时那份载荷原样再交一次 —— 少了默认值它会在服务端被判成脏载荷。
   */
  texts: z.array(RenderTextSegmentSchema).max(RENDER_MAX_SEGMENTS).default([]),
  totalDurationSec: z.number().min(0.1).max(RENDER_MAX_DURATION_SEC),
})

export type RenderPlanInput = z.infer<typeof RenderPlanSchema>

/**
 * 成片计划 → 480p 小样计划（docs/references/mcp.md §7）：画面按短边缩到 480，字幕
 * 字号与边距同比缩；段、入出点、转场、声音一字不动 —— 小样与成片剪点完全一致。
 */
export function toDraftRenderPlan(plan: RenderPlanInput): RenderPlanInput {
  const { width, height } = plan.output
  const scale = Math.min(1, RENDER_DRAFT_SHORT_SIDE / Math.min(width, height))
  // ⚠ 偶数化：H.264 的 4:2:0 采样要求两边都是偶数（与 `renderOutputDimensions` 同理）。
  const even = (value: number): number => {
    const rounded = Math.round(value * scale)
    return rounded - (rounded % 2)
  }
  return {
    ...plan,
    output: {
      ...plan.output,
      resolution: RENDER_DRAFT_RESOLUTION,
      width: even(width),
      height: even(height),
    },
    texts: plan.texts.map((text) => ({
      ...text,
      fontSizePx: Math.max(1, Math.round(text.fontSizePx * scale)),
      marginPx: Math.round(text.marginPx * scale),
    })),
  }
}

/** 视频卡「裁剪」的落卡方式（形状见 `RenderTrimLanding`）。 */
const RenderTrimLandingSchema = z.object({
  sourceName: z.string().trim().min(1).max(160),
  position: z
    .object({
      x: z
        .number()
        .finite()
        .min(-RENDER_LANDING_POSITION_LIMIT)
        .max(RENDER_LANDING_POSITION_LIMIT),
      y: z
        .number()
        .finite()
        .min(-RENDER_LANDING_POSITION_LIMIT)
        .max(RENDER_LANDING_POSITION_LIMIT),
    })
    .optional(),
})

export const RenderSubmitSchema = z.object({
  plan: RenderPlanSchema,
  /** 完成后要不要在画布上落一张成片卡（服务端在成片回调里落，docs/references/mcp.md §7）。 */
  toCanvas: z.boolean().default(true),
  /** 发起导出时的界面语言 —— 成片卡上那行「来源」按它拼。缺席 = 默认语言。 */
  locale: z.enum(LOCALES).optional(),
  /** 视频卡「裁剪」：成片落成 `video.clip`（缺席 = 剪辑台导出，落 `video.shot`）。 */
  trim: RenderTrimLandingSchema.optional(),
})

/**
 * 落卡上下文。⚠ 任务表里没有地方放它：派任务时交给 worker，worker 完成时原样放进
 * 结果回调带回来（回调有签名，可信）。
 */
export const RenderLandingSchema = z.object({
  /** 小样：不建 Generation、不落画布，文件在 `RENDER_DRAFT_R2_PREFIX` 下。 */
  draft: z.boolean(),
  toCanvas: z.boolean(),
  canvasProjectId: z.string().trim().min(1).max(160),
  sourceNodeIds: z
    .array(z.string().trim().min(1).max(160))
    .max(RENDER_MAX_SEGMENTS),
  sourceLabel: z.string().max(400),
  /** 视频卡「裁剪」。⚠ 可缺席：老任务的回调里没有这一格，照剪辑台导出落。 */
  trim: RenderTrimLandingSchema.optional(),
})

export type RenderLanding = z.infer<typeof RenderLandingSchema>

export type RenderSubmitInput = z.infer<typeof RenderSubmitSchema>

/** worker 回调的载荷。⚠ 与 `workers/render-video/src/index.ts` 的 `postCallback` 同源。 */
export const RenderCallbackSchema = z.object({
  runId: z.string().trim().min(1).max(160),
  jobId: z.string().trim().min(1).max(160),
  kind: z.enum(['status', 'result']),
  ts: z.string().optional(),
  step: z
    .enum(RENDER_STEPS as unknown as [RenderStepId, ...RenderStepId[]])
    .optional(),
  progress: z.number().min(0).max(1).optional(),
  status: z.literal('failed').optional(),
  error: z.string().max(2000).optional(),
  url: z.string().url().max(2048).optional(),
  storageKey: z.string().max(1024).optional(),
  thumbnailUrl: z.string().url().max(2048).optional(),
  thumbnailStorageKey: z.string().max(1024).optional(),
  mimeType: z.string().max(160).optional(),
  duration: z.number().min(0).max(RENDER_MAX_DURATION_SEC).optional(),
  width: z.number().int().min(16).max(7680).optional(),
  height: z.number().int().min(16).max(7680).optional(),
  outputType: z.literal('VIDEO').optional(),
  landing: RenderLandingSchema.optional(),
})

export type RenderCallbackInput = z.infer<typeof RenderCallbackSchema>

/* ─── 出口形状 ─────────────────────────────────────────────────────────── */

export interface RenderJobView {
  readonly jobId: string
  readonly status: RenderJobStatusId
  /** 0..1。⚠ `undefined` = 还没有任何一步报过数（「不知道」不是 0）。 */
  readonly progress?: number
  readonly step?: RenderStepId
  readonly name: string
  readonly url?: string
  readonly thumbnailUrl?: string
  readonly durationSec?: number
  readonly generationId?: string
  readonly error?: string
  /** 小样（不进素材库、不落画布）。 */
  readonly draft?: true
}

/** 渲染任务在 `GenerationJob` 里的标记 —— ⛔ 别和真的模型生成混在一起统计。 */
export { RENDER_JOB_ADAPTER }
export const RENDER_JOB_PROVIDER = 'cloudflare'
export const RENDER_JOB_MODEL = 'ffmpeg-container'
/**
 * 小样任务的标记。⚠ 小样不建 Generation，它的地址靠这个标记 + `externalRequestId`
 * 里存的输出路径推出来（⛔ 不为一个地址加字段，与进度借 `providerJobId` 同一条论据）。
 */
export const RENDER_DRAFT_JOB_MODEL = 'ffmpeg-container:draft'

/** 成片卡上 ⋯ 那一行只读的「来源」，按发起导出时的界面语言拼。 */
async function renderSourceLabel(
  locale: AppLocale,
  name: string,
): Promise<string> {
  const t = await getTranslations({
    locale,
    namespace: 'StudioNode.editDesk.render',
  })
  return t('sourceLabel', { name })
}

/** 每用户同时在飞的渲染任务上限 —— 一期不扣积分，这就是那道闸。 */
export const RENDER_MAX_ACTIVE_JOBS_PER_USER = 2

const ACTIVE_STATUSES = ['QUEUED', 'RUNNING'] as const

const RENDER_DISPATCH_FAILED = 'RENDER_DISPATCH_FAILED'

/**
 * 只是「我们以为没渲成」的失败：等太久被判死的，和派发没等到应答的（worker 可能其实
 * 收到了）。成片真送来时照收。⛔ 取消的和真失败的不收。
 */
const REVIVABLE_FAILURE_CODES: readonly string[] = [
  GENERATION_ERROR_CODES.CALLBACK_TIMEOUT,
  RENDER_DISPATCH_FAILED,
]

function toStatus(status: string): RenderJobStatusId {
  switch (status) {
    case 'COMPLETED':
      return 'completed'
    case 'FAILED':
      return 'failed'
    case 'CANCELLED':
      return 'cancelled'
    case 'RUNNING':
      return 'running'
    default:
      return 'queued'
  }
}

/**
 * 进度存在哪。
 *
 * ⚠ 借 `GenerationJob.providerJobId` 存 `<step>:<progress>` —— ⛔ 不为一条进度加
 * 一张表 / 一个字段（prisma 本片不动）。字段本来存的是「外部任务 id」，而渲染任务
 * 的外部 id 就是 jobId 自己，这一格空着。
 */
function encodeProgress(step: RenderStepId, progress: number): string {
  return `${step}:${progress}`
}

export function decodeProgress(value: string | null | undefined): {
  step?: RenderStepId
  progress?: number
} {
  if (!value) return {}
  const [step, progress] = value.split(':')
  const known = RENDER_STEPS.find((candidate) => candidate === step)
  const ratio = Number.parseFloat(progress ?? '')
  return {
    ...(known ? { step: known } : {}),
    ...(Number.isFinite(ratio) ? { progress: ratio } : {}),
  }
}

function workerBaseUrl(): string {
  const base = process.env.RENDER_WORKER_BASE_URL
  if (!base) {
    throw new ApiRequestError(
      'RENDER_WORKER_NOT_CONFIGURED',
      503,
      'errors.render.workerUnavailable',
      'RENDER_WORKER_BASE_URL is not set — the render worker is not deployed.',
    )
  }
  return base.replace(/\/$/, '')
}

function callbackSecret(): string {
  const secret = process.env.INTERNAL_CALLBACK_SECRET
  if (!secret) {
    throw new ApiRequestError(
      'RENDER_WORKER_NOT_CONFIGURED',
      503,
      'errors.render.workerUnavailable',
      'INTERNAL_CALLBACK_SECRET is not set.',
    )
  }
  return secret
}

/* ─── 入队 ─────────────────────────────────────────────────────────────── */

export async function submitRenderJob(
  clerkId: string,
  input: RenderSubmitInput,
  options: { readonly draft?: boolean } = {},
): Promise<RenderJobView> {
  const draft = options.draft === true
  const user = await getUserByClerkId(clerkId)
  if (!user) {
    throw new ApiRequestError(
      'USER_NOT_FOUND',
      404,
      'errors.common.unexpected',
      'User not found.',
    )
  }

  // 小样的输出路径在建任务之前就定下来（记进 `externalRequestId`，查状态时据此推
  // 地址）；成片沿用老路径（`renders/<projectId>/<jobId>`）。
  const draftKeyBase = draft
    ? `${RENDER_DRAFT_R2_PREFIX}/${input.plan.projectId}/${globalThis.crypto.randomUUID()}`
    : null

  const job = await db.$transaction(async (tx) => {
    // 数和建在同一把锁里：同时发起两次时不会都数到「还有空位」。
    const lockKey = `active-render-jobs:${user.id}`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
    const active = await tx.generationJob.count({
      where: {
        userId: user.id,
        adapterType: RENDER_JOB_ADAPTER,
        status: { in: [...ACTIVE_STATUSES] },
      },
    })
    if (active >= RENDER_MAX_ACTIVE_JOBS_PER_USER) {
      throw new ApiRequestError(
        'RENDER_TOO_MANY_ACTIVE',
        429,
        'errors.render.tooManyActive',
        'Too many renders already running.',
      )
    }
    return createGenerationJob(
      {
        userId: user.id,
        adapterType: RENDER_JOB_ADAPTER,
        provider: RENDER_JOB_PROVIDER,
        modelId: draft ? RENDER_DRAFT_JOB_MODEL : RENDER_JOB_MODEL,
        prompt: input.plan.name,
        externalRequestId: draftKeyBase ?? input.plan.name.slice(0, 160),
        // 导出有自己的上限（上面那道），不占平台出图的并发位。
        isPlatformFunded: false,
      },
      tx,
    )
  })

  const landing: RenderLanding = {
    draft,
    toCanvas: !draft && input.toCanvas,
    canvasProjectId: input.plan.projectId,
    sourceNodeIds: [
      ...new Set(input.plan.video.map((segment) => segment.sourceNodeId)),
    ],
    sourceLabel: await renderSourceLabel(
      input.locale ?? DEFAULT_LOCALE,
      input.plan.name,
    ),
    ...(input.trim && !draft ? { trim: input.trim } : {}),
  }

  try {
    await dispatchRenderRun({
      runId: job.id,
      jobId: job.id,
      userId: user.id,
      outputKeyBase:
        draftKeyBase ?? `${RENDER_R2_PREFIX}/${input.plan.projectId}/${job.id}`,
      landing,
      plan: input.plan,
    })
  } catch (error) {
    // ⚠ 入队失败要**大声**：把 job 标 FAILED 再抛，否则它会永远挂在 QUEUED 上，
    // 用户看到的是「一直在渲」而不是「没渲成」。
    await failActiveGenerationJob(job.id, {
      errorMessage: error instanceof Error ? error.message : String(error),
      errorCode: RENDER_DISPATCH_FAILED,
    }).catch(() => undefined)
    throw error
  }

  logger.info('render.submitted', {
    userId: user.id,
    jobId: job.id,
    segments: input.plan.video.length,
    durationSec: input.plan.totalDurationSec,
  })

  return {
    jobId: job.id,
    status: 'queued',
    name: input.plan.name,
    ...(draft ? { draft: true as const } : {}),
  }
}

async function dispatchRenderRun(payload: {
  runId: string
  jobId: string
  userId: string
  outputKeyBase: string
  landing: RenderLanding
  plan: RenderPlanInput
}): Promise<void> {
  const url = `${workerBaseUrl()}${RENDER_WORKER.SUBMIT_PATH}`
  const body = JSON.stringify(payload)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...createInternalExecutionHeaders({
          body,
          method: 'POST',
          url,
          secret: callbackSecret(),
        }),
      },
      body,
      signal: AbortSignal.timeout(RENDER_WORKER.DISPATCH_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ApiRequestError(
      RENDER_DISPATCH_FAILED,
      502,
      'errors.render.dispatchFailed',
      `Render worker unreachable: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new ApiRequestError(
      RENDER_DISPATCH_FAILED,
      502,
      'errors.render.dispatchFailed',
      `Render worker rejected the job (${response.status}): ${detail.slice(0, 200)}`,
    )
  }
}

/* ─── 查状态 ───────────────────────────────────────────────────────────── */

export async function getRenderJob(
  clerkId: string,
  jobId: string,
): Promise<RenderJobView | null> {
  const user = await getUserByClerkId(clerkId)
  if (!user) return null

  const job = await db.generationJob.findUnique({
    where: { id: jobId },
    include: { generation: true },
  })
  // ⚠ 归属校验在服务端：不是自己的任务一律当成「没有」，⛔ 不回 403（那等于确认
  // 这个 id 存在）。同一张表里还有生成任务 —— 不是渲染任务也当成没有。
  if (!job || job.userId !== user.id || job.adapterType !== RENDER_JOB_ADAPTER)
    return null

  const { step, progress } = decodeProgress(job.providerJobId)
  const generation = job.generation
  const draft = job.modelId === RENDER_DRAFT_JOB_MODEL
  // 小样没有 Generation：跑完之后地址由建任务时定下的输出路径推出来。
  const draftBase =
    draft && job.status === 'COMPLETED' && job.externalRequestId
      ? `${process.env.NEXT_PUBLIC_STORAGE_BASE_URL}/${job.externalRequestId}`
      : null
  return {
    jobId: job.id,
    status: toStatus(job.status),
    name: job.prompt ?? '',
    ...(step ? { step } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(generation?.url ? { url: generation.url } : {}),
    ...(generation?.thumbnailUrl
      ? { thumbnailUrl: generation.thumbnailUrl }
      : {}),
    ...(draftBase
      ? { url: `${draftBase}.mp4`, thumbnailUrl: `${draftBase}.jpg` }
      : {}),
    ...(generation?.duration ? { durationSec: generation.duration } : {}),
    ...(generation?.id ? { generationId: generation.id } : {}),
    ...(job.errorMessage ? { error: job.errorMessage } : {}),
    ...(draft ? { draft: true as const } : {}),
  }
}

/** 这个用户最近一条**没跑完**的渲染 —— 「上次导出未完成 · 继续 / 重来」读它。 */
export async function getLatestUnfinishedRenderJob(
  clerkId: string,
): Promise<RenderJobView | null> {
  const user = await getUserByClerkId(clerkId)
  if (!user) return null
  const job = await db.generationJob.findFirst({
    where: {
      userId: user.id,
      adapterType: RENDER_JOB_ADAPTER,
      status: { in: [...ACTIVE_STATUSES] },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (!job) return null
  return getRenderJob(clerkId, job.id)
}

/* ─── 取消 ─────────────────────────────────────────────────────────────── */

export async function cancelRenderJob(
  clerkId: string,
  jobId: string,
): Promise<RenderJobView | null> {
  const user = await getUserByClerkId(clerkId)
  if (!user) return null

  const job = await db.generationJob.findUnique({ where: { id: jobId } })
  // ⚠ 只取消渲染任务：同一张表里的生成任务不归这条路管。
  if (!job || job.userId !== user.id || job.adapterType !== RENDER_JOB_ADAPTER)
    return null

  // 先落库再通知 worker：DB 是真理，worker 那一刀是 best-effort。
  const updated = await db.generationJob.updateMany({
    where: { id: jobId, status: { in: [...ACTIVE_STATUSES] } },
    data: { status: 'CANCELLED', completedAt: new Date() },
  })

  if (updated.count > 0) {
    const url = `${workerBaseUrl()}${RENDER_WORKER.CANCEL_PATH}`
    const body = JSON.stringify({ jobId })
    await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...createInternalExecutionHeaders({
          body,
          method: 'POST',
          url,
          secret: callbackSecret(),
        }),
      },
      body,
      signal: AbortSignal.timeout(RENDER_WORKER.DISPATCH_TIMEOUT_MS),
    }).catch((error: unknown) => {
      logger.warn('render.cancel.notify_failed', {
        jobId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  return getRenderJob(clerkId, jobId)
}

/* ─── 回写 ─────────────────────────────────────────────────────────────── */

/**
 * 认领一条成片。更新同时锁住这一行：同一条结果重发或并发送到时，后到的等前一个
 * 提交完再看。返回 false = 这条任务不收成片了（已完成 / 已取消 / 真失败）。
 */
async function claimRenderResult(
  tx: Pick<typeof db, 'generationJob'>,
  jobId: string,
): Promise<boolean> {
  const claim = await tx.generationJob.updateMany({
    where: {
      id: jobId,
      OR: [
        { status: { in: [...ACTIVE_STATUSES] } },
        { status: 'FAILED', errorCode: { in: [...REVIVABLE_FAILURE_CODES] } },
      ],
    },
    data: { status: 'RUNNING' },
  })
  return claim.count === 1
}

/** 成片已经在这张画布上了（上一次回调落完卡、还没来得及收尾就断了）。 */
async function isRenderOnCanvas(
  userId: string,
  canvasProjectId: string,
  generationId: string,
): Promise<boolean> {
  const project = await db.nodeWorkflowProject.findFirst({
    where: { id: canvasProjectId, userId },
    select: { state: true },
  })
  return JSON.stringify(project?.state ?? null).includes(generationId)
}

/**
 * worker 回调 → 落库。
 *
 * `status` 帧只更新进度；`result` 帧建 `Generation` 并把 job 收尾。
 * ⚠ 可重入：worker 送不到会重发，断在哪一步都从那一步接着做，⛔ 不建第二件作品、
 * 不落第二张卡。取消之后迟到的完成帧不能把任务复活。
 */
export async function handleRenderCallback(
  payload: RenderCallbackInput,
): Promise<{ readonly jobId: string; readonly action: string }> {
  const job = await db.generationJob.findUnique({
    where: { id: payload.runId },
  })
  if (!job) return { jobId: payload.runId, action: 'not-found' }
  const ignored = { jobId: job.id, action: 'ignored-terminal' }

  if (payload.kind === 'status') {
    const moved = await db.generationJob.updateMany({
      where: { id: job.id, status: { in: [...ACTIVE_STATUSES] } },
      data: {
        status: 'RUNNING',
        startedAt: job.startedAt ?? new Date(),
        providerJobId: encodeProgress(
          payload.step ?? RENDER_STEP_IDS.download,
          payload.progress ?? 0,
        ),
      },
    })
    return moved.count === 1 ? { jobId: job.id, action: 'progress' } : ignored
  }

  const { url, storageKey, landing } = payload

  if (payload.status === 'failed' || !url || !storageKey) {
    const failure = await failActiveGenerationJob(job.id, {
      errorMessage: payload.error ?? 'Render failed without a result.',
      errorCode: 'RENDER_FAILED',
    })
    return failure.transitioned ? { jobId: job.id, action: 'failed' } : ignored
  }

  // 小样：不建 Generation、不进素材库、不落画布 —— 地址由输出路径推（`getRenderJob`）。
  if (landing?.draft) {
    const completed = await db.$transaction(async (tx) => {
      if (!(await claimRenderResult(tx, job.id))) return false
      await completeGenerationJob(job.id, { requestCount: 1 }, tx)
      return true
    })
    if (!completed) return ignored
    logger.info('render.draft_completed', { jobId: job.id })
    return { jobId: job.id, action: 'completed-draft' }
  }

  // 认领、建作品、记下作品号在同一个事务里：断了重来时看作品号就知道建没建过。
  const claimed = await db.$transaction(async (tx) => {
    if (!(await claimRenderResult(tx, job.id))) return null
    const { generationId } = await tx.generationJob.findUniqueOrThrow({
      where: { id: job.id },
      select: { generationId: true },
    })
    if (generationId) return { generationId, resumed: true }

    const generation = await createGeneration(
      {
        url,
        storageKey,
        mimeType: payload.mimeType ?? 'video/mp4',
        ...(payload.thumbnailUrl ? { thumbnailUrl: payload.thumbnailUrl } : {}),
        ...(payload.thumbnailStorageKey
          ? { thumbnailStorageKey: payload.thumbnailStorageKey }
          : {}),
        width: payload.width ?? 0,
        height: payload.height ?? 0,
        ...(payload.duration ? { duration: payload.duration } : {}),
        prompt: job.prompt ?? '',
        model: RENDER_JOB_MODEL,
        provider: RENDER_JOB_PROVIDER,
        requestCount: 1,
        outputType: 'VIDEO',
        // ⚠ 渲染不花钱（自建容器），所以标 free —— ⛔ 不写成一次「平台掏钱的生成」，
        // 那会让成本报表把 $0.007 记成一次模型调用。
        isFreeGeneration: true,
        userId: job.userId,
        displayLabel: job.prompt ?? undefined,
        sourceSurface: 'EDIT',
      },
      tx,
    )
    await tx.generationJob.update({
      where: { id: job.id },
      data: { generationId: generation.id },
    })
    return { generationId: generation.id, resumed: false }
  })
  if (!claimed) return ignored
  const { generationId } = claimed

  // ⚠ 先落卡、再把任务标完成：浏览器 / Claude 看到「完成」时卡已经在画布上了。
  // 落不下来（项目删了 / 连撞版本号）只少一张卡 —— 成片已经进了素材库，⛔ 不让
  // 整个回调失败。
  let landedNodeId: string | null = null
  if (
    landing?.toCanvas &&
    !(
      claimed.resumed &&
      (await isRenderOnCanvas(
        job.userId,
        landing.canvasProjectId,
        generationId,
      ))
    )
  ) {
    try {
      landedNodeId = await landRenderOnCanvas({
        userId: job.userId,
        canvasProjectId: landing.canvasProjectId,
        sourceNodeIds: landing.sourceNodeIds,
        name: job.prompt ?? '',
        sourceLabel: landing.sourceLabel,
        ...(landing.trim ? { trim: landing.trim } : {}),
        generation: {
          id: generationId,
          url,
          ...(payload.thumbnailUrl
            ? { thumbnailUrl: payload.thumbnailUrl }
            : {}),
        },
      })
    } catch (error) {
      logger.error('render.land.failed', {
        jobId: job.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  await completeGenerationJob(job.id, { generationId, requestCount: 1 })

  logger.info('render.completed', {
    jobId: job.id,
    generationId,
    ...(landedNodeId ? { landedNodeId } : {}),
  })
  return { jobId: job.id, action: 'completed' }
}
