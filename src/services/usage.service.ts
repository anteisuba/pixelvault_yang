import 'server-only'

import {
  API_USAGE,
  getH3VideoQuotaConfig,
  getVideoGenerationLimitConfig,
  PLATFORM_GENERATION_GUARD,
  RUNAWAY_GENERATION_GUARD,
  RUNNER_MONTHLY_LIMIT,
  type H3VideoQuotaConfig,
  type VideoGenerationLimitConfig,
} from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { getH3ExemptClerkIds, isAdmin, isH3QuotaExempt } from '@/lib/admin'
import { db } from '@/lib/db'
import { ApiRequestError } from '@/lib/errors'
import { Prisma } from '@/lib/generated/prisma/client'
import type {
  ApiUsageLedger,
  GenerationJob,
  GenerationJobStatus,
  OutputType,
} from '@/lib/generated/prisma/client'
import type { RunnerUsageResult } from '@/types'
import type { MonthlyUsageSummary } from '@/types/usage'

type UsageMutationClient = Pick<typeof db, 'generationJob' | 'apiUsageLedger'>
type GenerationJobCreateClient = Pick<
  typeof db,
  'generationJob' | 'user' | '$executeRaw'
>
type RunnerQuotaClient = Pick<typeof db, 'generationJob' | 'user'>

export interface CreateGenerationJobInput {
  userId: string
  adapterType: string
  provider: string
  modelId: string
  /** Output modality (defaults to 'IMAGE'). Isolates video vs image quota buckets. */
  outputType?: OutputType
  /** Immutable cost-weight units locked at submit time (defaults to 1). */
  quotaUnits?: number
  prompt?: string
  externalRequestId?: string
  /**
   * 这条生成是不是平台掏钱（平台自己的 API key），而非调用方自带 key
   * (BYOK)。只有 `true` 时才会过 `PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER`
   * 并发闸——BYOK 不占平台资源，不该被这道闸拦。
   *
   * 默认 `true`：调用方漏传时按「平台掏钱」处理，宁可多挡一道也不能把闸门当成
   * 「不限」的默认方向（2026-07-28 owner 定）。判定方式见各 service 里
   * `resolveGenerationRoute(...)` 返回的 `resolvedApiKeyId`——非空即 BYOK。
   */
  isPlatformFunded?: boolean
  /**
   * 在哪段助手对话里出的（第 9f 步 9f-3）。客户端给的，落库前核对是不是本人的对话 ——
   * 不是（或已删）就当没给，⛔ 让出图失败。
   */
  conversationId?: string
}

export interface UpdateGenerationJobInput {
  generationId?: string
  requestCount?: number
  errorMessage?: string
  errorCode?: string
  providerFailure?: Prisma.InputJsonValue
}

export interface CreateApiUsageEntryInput {
  userId: string
  generationId?: string
  generationJobId?: string
  adapterType: string
  provider: string
  modelId: string
  requestCount?: number
  inputImageCount?: number
  outputImageCount?: number
  width?: number
  height?: number
  durationMs?: number
  wasSuccessful: boolean
  errorMessage?: string
}

export interface UserUsageSummary {
  totalRequests: number
  successfulRequests: number
  failedRequests: number
  last30DaysRequests: number
  lastRequestAt: Date | null
}

/**
 * 平台总闸关着时抛出。
 *
 * ⚠ i18nKey 曾经是 `errors.provider.failed`（「AI 提供商错误，请重试。」），那是
 * 两处说谎：既不是 provider 的错，重试也永远不会成功——这是个部署配置状态，不翻
 * `PLATFORM_GENERATION_ENABLED` 就一直是这样。2026-07-31 生产上 LoRA 全域出图失败
 * 查了半天，就是因为用户和日志看到的都是「提供商错误」，指向完全错误的方向（runner
 * 是唯一没有 BYOK 通道的路径，天然「平台掏钱」，总闸一关它就是第一个全死的）。
 * 换成专属文案，把「这是开关不是故障、重试无效」直接说出来。
 */
export class PlatformGenerationDisabledError extends ApiRequestError {
  readonly code = 'PLATFORM_GENERATION_DISABLED' as const

  constructor() {
    super(
      'PLATFORM_GENERATION_DISABLED',
      503,
      'errors.platformGenerationDisabled',
      'Platform-funded generation is switched off (PLATFORM_GENERATION_ENABLED).',
    )
    this.name = 'PlatformGenerationDisabledError'
  }
}

export class ActiveGenerationLimitExceededError extends ApiRequestError {
  readonly code = 'ACTIVE_GENERATION_LIMIT_EXCEEDED' as const

  constructor(limit: number) {
    super(
      'ACTIVE_GENERATION_LIMIT_EXCEEDED',
      429,
      'errors.rateLimit',
      `You already have ${limit} active generation jobs. Wait for one to finish before starting another.`,
    )
    this.name = 'ActiveGenerationLimitExceededError'
  }
}

/**
 * 失控速率闸触发时抛出——不同于 `ActiveGenerationLimitExceededError`（「你同时
 * 开太多了」），这条是「有东西在反复自动发起生成，已暂停」，语气上不是在怪用户，
 * 是在提示大概率撞上了 bug（重试循环 / 卡住的自动化）。见 `errors.runawayGeneration`
 * 的三语文案，以及常量处 `RUNAWAY_GENERATION_GUARD` 的说明。
 */
export class RunawayGenerationLimitExceededError extends ApiRequestError {
  readonly code = 'RUNAWAY_GENERATION_LIMIT_EXCEEDED' as const

  constructor(limit: number, windowMs: number) {
    const windowLabel =
      windowMs % (60 * 60 * 1000) === 0
        ? `${windowMs / (60 * 60 * 1000)}h`
        : `${Math.round(windowMs / 1000)}s`
    super(
      'RUNAWAY_GENERATION_LIMIT_EXCEEDED',
      429,
      'errors.runawayGeneration',
      `This account fired more than ${limit} generation requests within ${windowLabel} — new requests are paused as a runaway-loop guard. This usually means a stuck retry loop or automation bug, not intentional heavy use.`,
    )
    this.name = 'RunawayGenerationLimitExceededError'
  }
}

export function isPlatformGenerationEnabled(): boolean {
  const configured = process.env.PLATFORM_GENERATION_ENABLED
  if (configured === 'true') return true
  if (configured === 'false' || configured === '') return false
  return process.env.NODE_ENV !== 'production'
}

export function assertPlatformGenerationEnabled(): void {
  if (!isPlatformGenerationEnabled()) {
    throw new PlatformGenerationDisabledError()
  }
}

// ─── Comfy Runner monthly budget guardrail ───────────────────────
//
// Modal can't cap "N generations per month" — that lives here. Two monthly
// caps, no daily one (owner 2026-10-07): a per-user cap so one account can't
// drain the budget, and a site cap that protects the budget itself. ADMIN
// accounts are never blocked, but their jobs still count toward the site
// total. Counts `GenerationJob` rows (created at submit time, before the
// async worker even runs) rather than `ApiUsageLedger` (only written on
// success) so failed/in-flight runner dispatches — which still cost GPU
// time — count against the budget.

export class RunnerMonthlyLimitExceededError extends Error {
  readonly code = 'RUNNER_MONTHLY_LIMIT_EXCEEDED' as const

  constructor(scope: 'user' | 'site', limit: number) {
    super(
      scope === 'user'
        ? `You have used your ${limit} Runner generations for this month. Try again next month, or use a hosted model instead.`
        : `Runner's site-wide monthly budget (${limit}) is used up. Try again next month, or use a hosted model instead.`,
    )
    this.name = 'RunnerMonthlyLimitExceededError'
  }
}

function startOfMonthUTC(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

function startOfDayUTC(): Date {
  const now = new Date()
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  )
}

function normalizeQuotaUnits(units?: number): number {
  if (typeof units !== 'number' || !Number.isFinite(units)) return 1
  return Math.max(1, Math.trunc(units))
}

// ─── MiniMax H3 video Runner quota & concurrency errors ────────

export class H3PublicDisabledError extends ApiRequestError {
  readonly code = 'FORBIDDEN' as const

  constructor() {
    super(
      'FORBIDDEN',
      403,
      'errors.provider.modelUnavailable',
      'MiniMax H3 video Runner is currently restricted to administrators.',
    )
    this.name = 'H3PublicDisabledError'
  }
}

export type H3VideoQuotaScope = 'user' | 'site_daily' | 'site_monthly'

export class H3VideoQuotaExceededError extends ApiRequestError {
  readonly scope: H3VideoQuotaScope
  readonly limit: number
  readonly used: number
  readonly requestedUnits: number

  constructor(
    scope: H3VideoQuotaScope,
    limit: number,
    used: number,
    requestedUnits: number,
  ) {
    const code =
      scope === 'user'
        ? 'H3_VIDEO_USER_QUOTA_EXCEEDED'
        : scope === 'site_daily'
          ? 'H3_VIDEO_SITE_DAILY_EXCEEDED'
          : 'H3_VIDEO_SITE_MONTHLY_EXCEEDED'
    const i18nKey =
      scope === 'user'
        ? 'errors.provider.h3VideoUserQuotaExceeded'
        : scope === 'site_daily'
          ? 'errors.provider.h3VideoSiteDailyExceeded'
          : 'errors.provider.h3VideoSiteMonthlyExceeded'
    const message =
      scope === 'user'
        ? `Monthly H3 video quota exceeded (${used}/${limit} units used, needs ${requestedUnits}). Try 480p draft or wait until next month.`
        : scope === 'site_daily'
          ? `Site-wide daily H3 video pool (${limit} units) is full for today. Try again tomorrow or use a BYOK video model.`
          : `Site-wide monthly H3 video pool (${limit} units) is used up. Try again next month or use a BYOK video model.`
    super(code, 429, i18nKey, message)
    this.name = 'H3VideoQuotaExceededError'
    this.scope = scope
    this.limit = limit
    this.used = used
    this.requestedUnits = requestedUnits
  }
}

export class H3VideoConcurrencyLimitExceededError extends ApiRequestError {
  readonly scope: 'user' | 'site'
  readonly limit: number

  constructor(scope: 'user' | 'site', limit: number) {
    const code =
      scope === 'user' ? 'H3_VIDEO_CONCURRENCY_EXCEEDED' : 'H3_VIDEO_QUEUE_BUSY'
    const i18nKey =
      scope === 'user'
        ? 'errors.provider.h3VideoConcurrencyExceeded'
        : 'errors.provider.h3VideoQueueBusy'
    const message =
      scope === 'user'
        ? `You already have ${limit} active H3 video generation running. Wait for it to finish before starting another.`
        : `H3 video queue is currently busy (${limit} active jobs). Please retry in a minute.`
    super(code, 429, i18nKey, message)
    this.name = 'H3VideoConcurrencyLimitExceededError'
    this.scope = scope
    this.limit = limit
  }
}

export class VideoGenerationLimitExceededError extends ApiRequestError {
  readonly scope: 'daily' | 'monthly'
  readonly limit: number

  constructor(scope: 'daily' | 'monthly', limit: number) {
    const code =
      scope === 'daily'
        ? 'VIDEO_DAILY_LIMIT_EXCEEDED'
        : 'VIDEO_MONTHLY_LIMIT_EXCEEDED'
    const i18nKey =
      scope === 'daily'
        ? 'errors.provider.videoDailyLimitExceeded'
        : 'errors.provider.videoMonthlyLimitExceeded'
    const message =
      scope === 'daily'
        ? `You have reached the daily video generation limit (${limit}/day). Try again tomorrow.`
        : `You have reached the monthly video generation limit (${limit}/month). Try again next month.`
    super(code, 429, i18nKey, message)
    this.name = 'VideoGenerationLimitExceededError'
    this.scope = scope
    this.limit = limit
  }
}

interface RunnerMonthlyQuota {
  siteUsed: number
  userUsed: number
  exempt: boolean
}

/** Image RUNNER jobs created since the start of the current UTC month (excludes H3 video). */
async function readRunnerMonthlyQuota(
  userId: string,
  client: RunnerQuotaClient,
): Promise<RunnerMonthlyQuota> {
  const monthStart = startOfMonthUTC()
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { clerkId: true },
  })
  const imageRunnerWhere = {
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    outputType: { not: 'VIDEO' as const },
    createdAt: { gte: monthStart },
  }
  const siteUsed = await client.generationJob.count({
    where: imageRunnerWhere,
  })
  const userUsed = await client.generationJob.count({
    where: {
      userId,
      ...imageRunnerWhere,
    },
  })
  return { siteUsed, userUsed, exempt: user ? isAdmin(user.clerkId) : false }
}

interface H3VideoQuotaSnapshot {
  userMonthlyUsed: number
  siteMonthlyUsed: number
  siteDailyUsed: number
  userActiveJobs: number
  siteActiveJobs: number
  exempt: boolean
}

async function readH3VideoQuota(
  userId: string,
  client: RunnerQuotaClient,
): Promise<H3VideoQuotaSnapshot> {
  const monthStart = startOfMonthUTC()
  const dayStart = startOfDayUTC()
  const activeSince = new Date(
    Date.now() - PLATFORM_GENERATION_GUARD.ACTIVE_JOB_MAX_AGE_MS,
  )
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { clerkId: true },
  })
  const exempt = user ? isH3QuotaExempt(user.clerkId) : false
  const exemptClerkIds = getH3ExemptClerkIds()
  const h3UserBaseWhere: Prisma.GenerationJobWhereInput = {
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    outputType: 'VIDEO',
    userId,
  }
  const h3SiteBaseWhere: Prisma.GenerationJobWhereInput =
    exemptClerkIds.length > 0
      ? {
          adapterType: AI_ADAPTER_TYPES.RUNNER,
          outputType: 'VIDEO',
          user: { clerkId: { notIn: exemptClerkIds } },
        }
      : {
          adapterType: AI_ADAPTER_TYPES.RUNNER,
          outputType: 'VIDEO',
        }

  const [
    userMonthlyAgg,
    siteMonthlyAgg,
    siteDailyAgg,
    userActiveJobs,
    siteActiveJobs,
  ] = await Promise.all([
    client.generationJob.aggregate({
      where: {
        ...h3UserBaseWhere,
        createdAt: { gte: monthStart },
      },
      _sum: { quotaUnits: true },
    }),
    client.generationJob.aggregate({
      where: {
        ...h3SiteBaseWhere,
        createdAt: { gte: monthStart },
      },
      _sum: { quotaUnits: true },
    }),
    client.generationJob.aggregate({
      where: {
        ...h3SiteBaseWhere,
        createdAt: { gte: dayStart },
      },
      _sum: { quotaUnits: true },
    }),
    client.generationJob.count({
      where: {
        ...h3UserBaseWhere,
        status: { in: [...PLATFORM_GENERATION_GUARD.ACTIVE_JOB_STATUSES] },
        createdAt: { gte: activeSince },
      },
    }),
    client.generationJob.count({
      where: {
        ...h3SiteBaseWhere,
        status: { in: [...PLATFORM_GENERATION_GUARD.ACTIVE_JOB_STATUSES] },
        createdAt: { gte: activeSince },
      },
    }),
  ])

  return {
    userMonthlyUsed: userMonthlyAgg._sum.quotaUnits ?? 0,
    siteMonthlyUsed: siteMonthlyAgg._sum.quotaUnits ?? 0,
    siteDailyUsed: siteDailyAgg._sum.quotaUnits ?? 0,
    userActiveJobs,
    siteActiveJobs,
    exempt,
  }
}

function assertH3VideoQuotaLeft(
  quota: H3VideoQuotaSnapshot,
  requestedUnits: number,
  config: H3VideoQuotaConfig,
): void {
  if (quota.exempt) return
  if (!config.publicEnabled) {
    throw new H3PublicDisabledError()
  }
  if (quota.userActiveJobs >= config.perUserMaxActiveJobs) {
    throw new H3VideoConcurrencyLimitExceededError(
      'user',
      config.perUserMaxActiveJobs,
    )
  }
  if (quota.siteActiveJobs >= config.siteMaxActiveJobs) {
    throw new H3VideoConcurrencyLimitExceededError(
      'site',
      config.siteMaxActiveJobs,
    )
  }
  if (quota.userMonthlyUsed + requestedUnits > config.perUserMonthlyUnits) {
    throw new H3VideoQuotaExceededError(
      'user',
      config.perUserMonthlyUnits,
      quota.userMonthlyUsed,
      requestedUnits,
    )
  }
  if (quota.siteDailyUsed + requestedUnits > config.siteDailyUnits) {
    throw new H3VideoQuotaExceededError(
      'site_daily',
      config.siteDailyUnits,
      quota.siteDailyUsed,
      requestedUnits,
    )
  }
  if (quota.siteMonthlyUsed + requestedUnits > config.siteMonthlyUnits) {
    throw new H3VideoQuotaExceededError(
      'site_monthly',
      config.siteMonthlyUnits,
      quota.siteMonthlyUsed,
      requestedUnits,
    )
  }
}

/**
 * Pre-flight H3 video quota & concurrency check before uploading reference
 * images or presigning R2 uploads. `createGenerationJob` re-checks atomically
 * under a transaction advisory lock.
 */
export async function assertH3VideoQuotaNotExceeded(
  userId: string,
  requestedUnits: number,
): Promise<void> {
  const config = getH3VideoQuotaConfig()
  if (!config.enabled) return
  assertPlatformGenerationEnabled()
  assertH3VideoQuotaLeft(
    await readH3VideoQuota(userId, db),
    normalizeQuotaUnits(requestedUnits),
    config,
  )
}

interface VideoGenerationUsageSnapshot {
  dayUsed: number
  monthUsed: number
  exempt: boolean
}

async function readVideoGenerationUsage(
  userId: string,
  client: RunnerQuotaClient,
): Promise<VideoGenerationUsageSnapshot> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { clerkId: true },
  })
  const exempt = user ? isAdmin(user.clerkId) : false
  if (exempt) {
    return { dayUsed: 0, monthUsed: 0, exempt: true }
  }
  const dayStart = startOfDayUTC()
  const monthStart = startOfMonthUTC()
  const [dayUsed, monthUsed] = await Promise.all([
    client.generationJob.count({
      where: {
        userId,
        outputType: 'VIDEO',
        createdAt: { gte: dayStart },
      },
    }),
    client.generationJob.count({
      where: {
        userId,
        outputType: 'VIDEO',
        createdAt: { gte: monthStart },
      },
    }),
  ])
  return { dayUsed, monthUsed, exempt: false }
}

function assertVideoGenerationLimitsLeft(
  usage: VideoGenerationUsageSnapshot,
  config: VideoGenerationLimitConfig,
): void {
  if (usage.exempt) return
  if (usage.dayUsed >= config.perUserDailyJobs) {
    throw new VideoGenerationLimitExceededError(
      'daily',
      config.perUserDailyJobs,
    )
  }
  if (usage.monthUsed >= config.perUserMonthlyJobs) {
    throw new VideoGenerationLimitExceededError(
      'monthly',
      config.perUserMonthlyJobs,
    )
  }
}

/**
 * Pre-flight daily/monthly anti-abuse cap across ALL AI video models (incl.
 * BYOK, protecting R2 storage & Worker dispatch). Admins are exempt.
 */
export async function assertVideoGenerationLimitNotExceeded(
  userId: string,
): Promise<void> {
  assertVideoGenerationLimitsLeft(
    await readVideoGenerationUsage(userId, db),
    getVideoGenerationLimitConfig(),
  )
}

function assertRunnerQuotaLeft(quota: RunnerMonthlyQuota): void {
  if (quota.exempt) return
  if (quota.userUsed >= RUNNER_MONTHLY_LIMIT.PER_USER_LIMIT) {
    throw new RunnerMonthlyLimitExceededError(
      'user',
      RUNNER_MONTHLY_LIMIT.PER_USER_LIMIT,
    )
  }
  if (quota.siteUsed >= RUNNER_MONTHLY_LIMIT.SITE_LIMIT) {
    throw new RunnerMonthlyLimitExceededError(
      'site',
      RUNNER_MONTHLY_LIMIT.SITE_LIMIT,
    )
  }
}

/**
 * Throws `RunnerMonthlyLimitExceededError` if this user's or the site's
 * monthly RUNNER cap has been reached. Call before dispatching a RUNNER
 * generation; `createGenerationJob` re-checks under a lock.
 */
export async function assertRunnerMonthlyLimitNotExceeded(
  userId: string,
): Promise<void> {
  if (!RUNNER_MONTHLY_LIMIT.ENABLED) return
  assertPlatformGenerationEnabled()

  assertRunnerQuotaLeft(await readRunnerMonthlyQuota(userId, db))
}

/**
 * 这个人的 runner 月度额度快照，给 LoRA 工作台「本月剩余 N/100」与设置页用量用。
 * `remaining` 取个人余量与全站余量的较小者——全站先见底时个人余量花不出去。
 * ADMIN（`exempt`）不受任何一道限制：`limit` / `remaining` 报的是全站预算，
 * 让 owner 看得到别人还能用多少，但前端不能把它说成「你的额度用完了」。
 * ENABLED=false 时 used/limit=0、remaining=0，前端据此不显示。
 *
 * `platformEnabled` 必须跟着一起报：额度和总闸是两道独立的闸，只报额度会让工作台
 * 承诺一个根本花不出去的余额。2026-07-31 生产上就是这么演的——面板写着「本月
 * Runner 剩余 231/300」，而 `createGenerationJob` 里的 `assertPlatformGenerationEnabled()`
 * 把每一次出图都在派发前拒了。派发路径查这个开关（见上面 assertRunnerMonthlyLimitNotExceeded
 * 和 createGenerationJobWithinLimits），快照就也得查，否则两边说的不是一回事。
 */
export async function getRunnerUsage(
  userId: string,
): Promise<RunnerUsageResult> {
  const platformEnabled = isPlatformGenerationEnabled()
  const h3Config = getH3VideoQuotaConfig()
  if (!RUNNER_MONTHLY_LIMIT.ENABLED) {
    return {
      enabled: false,
      used: 0,
      limit: 0,
      remaining: 0,
      exempt: false,
      platformEnabled,
      video: {
        enabled: false,
        publicEnabled: h3Config.publicEnabled,
        used: 0,
        limit: 0,
        remaining: 0,
        siteDailyRemaining: 0,
        siteMonthlyRemaining: 0,
        exempt: false,
      },
    }
  }
  const [{ siteUsed, userUsed, exempt }, h3Quota] = await Promise.all([
    readRunnerMonthlyQuota(userId, db),
    readH3VideoQuota(userId, db),
  ])
  const siteRemaining = Math.max(0, RUNNER_MONTHLY_LIMIT.SITE_LIMIT - siteUsed)
  const h3SiteDailyRemaining = Math.max(
    0,
    h3Config.siteDailyUnits - h3Quota.siteDailyUsed,
  )
  const h3SiteMonthlyRemaining = Math.max(
    0,
    h3Config.siteMonthlyUnits - h3Quota.siteMonthlyUsed,
  )
  const video: NonNullable<RunnerUsageResult['video']> = h3Quota.exempt
    ? {
        enabled: true,
        publicEnabled: h3Config.publicEnabled,
        used: h3Quota.userMonthlyUsed,
        limit: h3Config.siteMonthlyUnits,
        remaining: h3SiteMonthlyRemaining,
        siteDailyRemaining: h3SiteDailyRemaining,
        siteMonthlyRemaining: h3SiteMonthlyRemaining,
        exempt: true,
      }
    : {
        enabled: true,
        publicEnabled: h3Config.publicEnabled,
        used: h3Quota.userMonthlyUsed,
        limit: h3Config.perUserMonthlyUnits,
        remaining: Math.min(
          Math.max(0, h3Config.perUserMonthlyUnits - h3Quota.userMonthlyUsed),
          h3SiteDailyRemaining,
          h3SiteMonthlyRemaining,
        ),
        siteDailyRemaining: h3SiteDailyRemaining,
        siteMonthlyRemaining: h3SiteMonthlyRemaining,
        exempt: false,
      }

  if (exempt) {
    return {
      enabled: true,
      used: userUsed,
      limit: RUNNER_MONTHLY_LIMIT.SITE_LIMIT,
      remaining: siteRemaining,
      exempt: true,
      platformEnabled,
      video,
    }
  }
  return {
    enabled: true,
    used: userUsed,
    limit: RUNNER_MONTHLY_LIMIT.PER_USER_LIMIT,
    remaining: Math.min(
      Math.max(0, RUNNER_MONTHLY_LIMIT.PER_USER_LIMIT - userUsed),
      siteRemaining,
    ),
    exempt: false,
    platformEnabled,
    video,
  }
}

export async function createGenerationJob(
  rawInput: CreateGenerationJobInput,
  client?: GenerationJobCreateClient,
): Promise<GenerationJob> {
  const input = {
    ...rawInput,
    conversationId: await ownConversationId(
      rawInput.userId,
      rawInput.conversationId,
    ),
  }
  if (client) {
    return createGenerationJobWithinLimits(input, client)
  }

  return db.$transaction((tx) => createGenerationJobWithinLimits(input, tx))
}

/** 这段对话是本人的才记下；别人的 / 删了的 / 没给 = undefined。 */
async function ownConversationId(
  userId: string,
  conversationId: string | undefined,
): Promise<string | undefined> {
  if (!conversationId) return undefined
  const owned = await db.assistantConversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true },
  })
  return owned?.id
}

/**
 * 失控速率闸：拦「反复自动发起生成」的死循环/bug，对所有生成路径生效（不分平台
 * 掏钱还是 BYOK、不分 adapter），按账户（userId）计数。
 *
 * **两档：小时档拦「快速失控」，日档拦「通宵慢速长跑」。** 不设分钟档——那一级已经
 * 由 `RATE_LIMIT_CONFIGS` 的 per-route 限流管了。为什么是两道闸、为什么按账户不按
 * 全站、两个数字怎么推出来的，见 RUNAWAY_GENERATION_GUARD 常量处的完整说明。
 *
 * ⚠ 日档不是小时档的冗余：小时档管不住「每小时单看都合规、但连跑一整夜」的循环，
 * 而那正是 BYOK 解除并发限制之后最贵的失控形态。
 */
async function assertRunawayGenerationRateNotExceeded(
  userId: string,
  client: GenerationJobCreateClient,
): Promise<void> {
  const lockKey = `runaway-generation-rate:${userId}`
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`

  const now = Date.now()

  // 小时档在前、日档在后：快速循环撞小时档，通宵慢速长跑撞日档，谁先命中都对。
  // 顺序不影响正确性（两个都会查），只是让最常见的快速失控少查一次。
  const hourCount = await client.generationJob.count({
    where: {
      userId,
      createdAt: {
        gte: new Date(now - RUNAWAY_GENERATION_GUARD.HOUR_WINDOW_MS),
      },
    },
  })

  if (hourCount >= RUNAWAY_GENERATION_GUARD.HOUR_LIMIT) {
    throw new RunawayGenerationLimitExceededError(
      RUNAWAY_GENERATION_GUARD.HOUR_LIMIT,
      RUNAWAY_GENERATION_GUARD.HOUR_WINDOW_MS,
    )
  }

  const dayCount = await client.generationJob.count({
    where: {
      userId,
      createdAt: {
        gte: new Date(now - RUNAWAY_GENERATION_GUARD.DAY_WINDOW_MS),
      },
    },
  })

  if (dayCount >= RUNAWAY_GENERATION_GUARD.DAY_LIMIT) {
    throw new RunawayGenerationLimitExceededError(
      RUNAWAY_GENERATION_GUARD.DAY_LIMIT,
      RUNAWAY_GENERATION_GUARD.DAY_WINDOW_MS,
    )
  }
}

async function createGenerationJobWithinLimits(
  input: CreateGenerationJobInput,
  client: GenerationJobCreateClient,
): Promise<GenerationJob> {
  const outputType: OutputType = input.outputType ?? 'IMAGE'
  const quotaUnits = normalizeQuotaUnits(input.quotaUnits)
  const isH3Video =
    input.adapterType === AI_ADAPTER_TYPES.RUNNER && outputType === 'VIDEO'

  // 失控优先拦：在成本闸（RUNNER 月度额度 / 并发上限）之前跑，不分平台掏钱还是
  // BYOK、不分 adapter，全路径都过。见 RUNAWAY_GENERATION_GUARD 常量处的说明。
  await assertRunawayGenerationRateNotExceeded(input.userId, client)

  // Gate 1: Image Runner monthly cap (isolated from H3 video Runner).
  if (
    RUNNER_MONTHLY_LIMIT.ENABLED &&
    input.adapterType === AI_ADAPTER_TYPES.RUNNER &&
    !isH3Video
  ) {
    assertPlatformGenerationEnabled()
    const monthStart = startOfMonthUTC()
    const monthKey = monthStart.toISOString().slice(0, 7)
    const lockKey = `runner-monthly-budget:${monthKey}`

    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`

    assertRunnerQuotaLeft(await readRunnerMonthlyQuota(input.userId, client))
  }

  // Gate 2: MiniMax H3 video Runner independent compute-unit & concurrency cap.
  if (isH3Video) {
    const h3Config = getH3VideoQuotaConfig()
    if (h3Config.enabled) {
      assertPlatformGenerationEnabled()
      const monthKey = startOfMonthUTC().toISOString().slice(0, 7)
      const lockKey = `h3-video-quota:${monthKey}`

      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`

      assertH3VideoQuotaLeft(
        await readH3VideoQuota(input.userId, client),
        quotaUnits,
        h3Config,
      )
    }
  }

  // Gate 3: All AI video generation daily/monthly anti-abuse cap (incl. BYOK,
  // protecting R2 storage & Worker dispatch). Admins are exempt.
  if (outputType === 'VIDEO') {
    const videoLockKey = `video-generation-limit:${input.userId}`
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${videoLockKey}, 0))`

    assertVideoGenerationLimitsLeft(
      await readVideoGenerationUsage(input.userId, client),
      getVideoGenerationLimitConfig(),
    )
  }

  // Gate 4: 并发闸只管平台掏钱的那条路（platform key / 免费额度）。H3 视频由 Gate 2
  // 的更严 1/人 + 3/全站并发闸独立管控，不再叠判 4 并发。调用方自带 key 时平台不出钱，
  // 这道闸不该拦——见 CreateGenerationJobInput.isPlatformFunded。
  if ((input.isPlatformFunded ?? true) && !isH3Video) {
    const activeLockKey = `active-generation-jobs:${input.userId}`
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${activeLockKey}, 0))`

    // 只数「还可能真在跑」的 job：超过 ACTIVE_JOB_MAX_AGE_MS 仍未落终态的，几乎
    // 一定是回调丢了的僵尸，不能让它永久扣住并发位（见常量处的事故记录）。
    const activeSince = new Date(
      Date.now() - PLATFORM_GENERATION_GUARD.ACTIVE_JOB_MAX_AGE_MS,
    )
    const activeCount = await client.generationJob.count({
      where: {
        userId: input.userId,
        status: { in: [...PLATFORM_GENERATION_GUARD.ACTIVE_JOB_STATUSES] },
        createdAt: { gte: activeSince },
      },
    })

    if (activeCount >= PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER) {
      throw new ActiveGenerationLimitExceededError(
        PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER,
      )
    }
  }

  return createGenerationJobRecord({ ...input, outputType, quotaUnits }, client)
}

function createGenerationJobRecord(
  input: CreateGenerationJobInput & {
    outputType: OutputType
    quotaUnits: number
  },
  client: Pick<typeof db, 'generationJob'>,
): Promise<GenerationJob> {
  return client.generationJob.create({
    data: {
      userId: input.userId,
      adapterType: input.adapterType,
      provider: input.provider,
      modelId: input.modelId,
      outputType: input.outputType,
      quotaUnits: input.quotaUnits,
      status: 'RUNNING',
      prompt: input.prompt,
      externalRequestId: input.externalRequestId,
      conversationId: input.conversationId,
      startedAt: new Date(),
    },
  })
}

export async function completeGenerationJob(
  id: string,
  input: UpdateGenerationJobInput,
  client: UsageMutationClient = db,
): Promise<GenerationJob> {
  return client.generationJob.update({
    where: { id },
    data: {
      generationId: input.generationId,
      requestCount: input.requestCount,
      status: 'COMPLETED',
      completedAt: new Date(),
      errorMessage: null,
      errorCode: null,
      providerFailure: Prisma.DbNull,
    },
  })
}

export async function failGenerationJob(
  id: string,
  input: UpdateGenerationJobInput,
  client: UsageMutationClient = db,
): Promise<GenerationJob> {
  return client.generationJob.update({
    where: { id },
    data: {
      requestCount: input.requestCount,
      status: 'FAILED',
      completedAt: new Date(),
      errorMessage: input.errorMessage,
      errorCode: input.errorCode,
      providerFailure: input.providerFailure,
    },
  })
}

export interface FailActiveGenerationJobResult {
  transitioned: boolean
  status: GenerationJobStatus | null
}

/**
 * Mark only an active job as failed. Callback and reconciliation paths must use
 * this CAS transition so a late failure cannot overwrite a terminal success.
 * When the CAS loses, return the persisted status for an honest callback ack.
 */
export async function failActiveGenerationJob(
  id: string,
  input: UpdateGenerationJobInput,
  client: UsageMutationClient = db,
): Promise<FailActiveGenerationJobResult> {
  const result = await client.generationJob.updateMany({
    where: {
      id,
      status: { in: ['QUEUED', 'RUNNING'] },
    },
    data: {
      requestCount: input.requestCount,
      status: 'FAILED',
      completedAt: new Date(),
      errorMessage: input.errorMessage,
      errorCode: input.errorCode,
      providerFailure: input.providerFailure,
    },
  })

  if (result.count === 1) {
    return { transitioned: true, status: 'FAILED' }
  }

  const existing = await client.generationJob.findUnique({
    where: { id },
    select: { status: true },
  })

  return { transitioned: false, status: existing?.status ?? null }
}

export async function createApiUsageEntry(
  input: CreateApiUsageEntryInput,
  client: UsageMutationClient = db,
): Promise<ApiUsageLedger> {
  return client.apiUsageLedger.create({
    data: {
      userId: input.userId,
      generationId: input.generationId,
      generationJobId: input.generationJobId,
      adapterType: input.adapterType,
      provider: input.provider,
      modelId: input.modelId,
      requestCount:
        input.requestCount ?? API_USAGE.DEFAULT_REQUESTS_PER_GENERATION,
      inputImageCount: input.inputImageCount ?? 0,
      outputImageCount: input.outputImageCount ?? 1,
      width: input.width,
      height: input.height,
      durationMs: input.durationMs,
      wasSuccessful: input.wasSuccessful,
      errorMessage: input.errorMessage,
    },
  })
}

export async function attachUsageEntryToGeneration(
  usageEntryId: string,
  generationId: string,
): Promise<ApiUsageLedger> {
  return db.apiUsageLedger.update({
    where: { id: usageEntryId },
    data: {
      generationId,
    },
  })
}

/**
 * 本月（UTC 自然月）**按模型**的请求次数 —— `/settings/usage` 那张表的数据源。
 *
 * ⚠ 只数次数，⛔ 不在这里算钱：单价住 `constants/models/unit-prices.ts`，页面
 * 拿「次数 × 单价」自己累加，没有单价的模型只显次数。服务端算一遍等于给单价开
 * 第二个家，而这两个家一定会漂。
 * ⚠ 月界与 runner 额度共用 `startOfMonthUTC()`，两张表说的必须是同一个「本月」。
 */
export async function getUserMonthlyUsageByModel(
  userId: string,
): Promise<MonthlyUsageSummary> {
  const monthStart = startOfMonthUTC()
  const where = { userId, createdAt: { gte: monthStart } }
  // 成功的那部分单数一遍：key 行据此判「这把 key 本月真跑通过」（没在本浏览器校验过也算可用）。
  const [grouped, succeeded] = await Promise.all([
    db.apiUsageLedger.groupBy({
      by: ['adapterType', 'modelId'],
      where,
      _sum: { requestCount: true },
    }),
    db.apiUsageLedger.groupBy({
      by: ['adapterType', 'modelId'],
      where: { ...where, wasSuccessful: true },
      _sum: { requestCount: true },
    }),
  ])
  const succeededByModel = new Map(
    succeeded.map((row) => [
      `${row.adapterType}\u0000${row.modelId}`,
      row._sum.requestCount ?? 0,
    ]),
  )

  return {
    month: `${monthStart.getUTCFullYear()}-${String(monthStart.getUTCMonth() + 1).padStart(2, '0')}`,
    rows: grouped.map((row) => ({
      adapterType: row.adapterType,
      modelId: row.modelId,
      requests: row._sum.requestCount ?? 0,
      successfulRequests:
        succeededByModel.get(`${row.adapterType}\u0000${row.modelId}`) ?? 0,
    })),
  }
}

export async function getUserUsageSummary(
  userId: string,
): Promise<UserUsageSummary> {
  const lookbackStart = new Date()
  lookbackStart.setDate(
    lookbackStart.getDate() - API_USAGE.SUMMARY_LOOKBACK_DAYS,
  )

  type Row = {
    total: bigint | null
    successful: bigint | null
    failed: bigint | null
    last30days: bigint | null
    last_request_at: Date | null
  }

  const rows = await db.$queryRaw<Row[]>`
    SELECT
      SUM("requestCount")                                                      AS total,
      SUM(CASE WHEN "wasSuccessful" THEN "requestCount" ELSE 0 END)           AS successful,
      SUM(CASE WHEN NOT "wasSuccessful" THEN "requestCount" ELSE 0 END)       AS failed,
      SUM(CASE WHEN "createdAt" >= ${lookbackStart} THEN "requestCount" ELSE 0 END) AS last30days,
      MAX("createdAt")                                                         AS last_request_at
    FROM "ApiUsageLedger"
    WHERE "userId" = ${userId}
  `

  const row = rows[0]
  return {
    totalRequests: Number(row?.total ?? 0),
    successfulRequests: Number(row?.successful ?? 0),
    failedRequests: Number(row?.failed ?? 0),
    last30DaysRequests: Number(row?.last30days ?? 0),
    lastRequestAt: row?.last_request_at ?? null,
  }
}
