import { GENERATION_POLL } from '@/constants/config'
import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import type { ExecutionProgressStage } from '@/constants/generation-progress'
import { TRANSPORT_ERROR_CODES } from '@/constants/transport-errors'
import { hasGenerationStatusListeners } from '@/lib/generation-status-signal'
import type {
  AsyncJobStatus,
  GenerationRecord,
  SearchGroundingResult,
} from '@/types'

/**
 * Minimal structural shape every async generation status endpoint shares
 * (image / video / audio). Declared locally so the poller stays decoupled from
 * each modality's nominal response type — `ImageStatusResponse`,
 * `VideoStatusResponse`, and `AudioStatusResponse` are all assignable here.
 */
export interface GenerationStatusProbeResponse {
  success: boolean
  data?: {
    status: AsyncJobStatus
    generation?: GenerationRecord
    /** 图片「先搜再画」：第一次读到完成时带一次。 */
    searchGrounding?: SearchGroundingResult
    previewUrl?: string
    executionStage?: ExecutionProgressStage
    error?: string
    errorCode?: string
    i18nKey?: string
    hasReferenceImage?: boolean
  }
  error?: string
  /** 信封级的码（请求本身没成）：认「问得太勤」和「没有这个任务」用。 */
  errorCode?: string
  i18nKey?: string
}

export type GenerationStatusProbe = (
  jobId: string,
) => Promise<GenerationStatusProbeResponse>

export type GenerationPollOutcome =
  | {
      status: 'completed'
      generation: GenerationRecord
      searchGrounding?: SearchGroundingResult
    }
  | {
      status: 'failed'
      error: string
      errorCode?: string
      i18nKey?: string
      hasReferenceImage?: boolean
      cancelled?: true
    }
  /**
   * Still in flight after the poll window (or after too many consecutive
   * transient status failures). The job keeps running server-side — the caller
   * must persist its jobId and reconcile later instead of resetting to idle.
   */
  | { status: 'pending' }

interface PollGenerationStatusConfig {
  /** 等待窗口 = `maxAttempts × intervalMs`（按钟算）；间隔会越拉越长，⛔ 别拿它当次数。 */
  maxAttempts: number
  intervalMs: number
  fallbackError: string
  /** 任务什么时候开始的：间隔按它已经跑了多久来定。不给 = 从现在算。 */
  startedAt?: number
  /** 刚提交完，先等一拍再问。 */
  waitFirst?: boolean
  /** 不用再问了（取消 / 离开这一页）：当场停下，结果是 `pending`，由调用方看 `aborted`。 */
  signal?: AbortSignal
  transientTolerance?: number
  /**
   * 页面在后台也照常问。只给「后面还排着活、要等这个结果才接着做」的短等待用
   * （配音台一句接一句念）；别的等待在后台停着，省下没人看的请求。
   */
  askWhileHidden?: boolean
  /** 每读到一次「还在跑」（排队阶段、预览图）。 */
  onProgress?: (
    data: NonNullable<GenerationStatusProbeResponse['data']>,
  ) => void
}

export function transientBackoffMs(consecutiveFailures: number): number {
  const exponential =
    GENERATION_POLL.BACKOFF_BASE_MS * 2 ** (consecutiveFailures - 1)
  return Math.min(exponential, GENERATION_POLL.BACKOFF_MAX_MS)
}

/** 任务跑了 `elapsedMs` 之后，隔多久再问一次。 */
export function pollIntervalMs(elapsedMs: number, baseMs: number): number {
  if (elapsedMs < GENERATION_POLL.FAST_UNTIL_MS) return baseMs
  return Math.max(
    baseMs,
    elapsedMs < GENERATION_POLL.MEDIUM_UNTIL_MS
      ? GENERATION_POLL.MEDIUM_INTERVAL_MS
      : GENERATION_POLL.SLOW_INTERVAL_MS,
  )
}

function isPageHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

/**
 * 等到下一次该问的时候。页面在后台时停着，一切回来就立刻问；开了「生成完成时通知」的人
 * 除外 —— 那条通知就靠后台这几次询问，只是问得更疏。
 */
export function waitForNextPoll(
  ms: number,
  signal?: AbortSignal,
  askWhileHidden = false,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const startedAt = Date.now()
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      resolve()
    }
    const onVisibility = () => {
      if (!isPageHidden()) finish()
    }
    const onTimer = () => {
      if (askWhileHidden || !isPageHidden()) {
        finish()
        return
      }
      if (!hasGenerationStatusListeners()) return
      const rest =
        GENERATION_POLL.UNATTENDED_INTERVAL_MS - (Date.now() - startedAt)
      if (rest > 0) timer = setTimeout(onTimer, rest)
      else finish()
    }
    let timer = setTimeout(onTimer, ms)
    signal?.addEventListener('abort', finish, { once: true })
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
  })
}

const RATE_LIMITED_CODES: readonly (string | undefined)[] = [
  'RATE_LIMIT_EXCEEDED',
  TRANSPORT_ERROR_CODES.RATE_LIMITED,
]

/** 问得太勤（429）：任务没事，是这次问话被挡了。 */
export function isRateLimitedProbe(
  response: GenerationStatusProbeResponse | null | undefined,
): boolean {
  return (
    response?.success === false &&
    RATE_LIMITED_CODES.includes(response.errorCode)
  )
}

/** 服务端说没有这个任务（换了账号、记录没了）：再问多少次也不会有结果。 */
export function isMissingJobProbe(
  response: GenerationStatusProbeResponse | null | undefined,
): boolean {
  return response?.success === false && response.errorCode === 'JOB_NOT_FOUND'
}

const followedJobs = new Set<string>()

/** 正有一圈轮询跟着的任务。画布的定时补查跳过它们，⛔ 同一个结果落两次、同一句失败弹两遍。 */
export function isJobFollowed(jobId: string): boolean {
  return followedJobs.has(jobId)
}

/**
 * Poll an async generation job to a terminal state, surviving transient
 * status-endpoint failures.
 *
 * A thrown probe or a non-success/empty envelope is treated as transient: the
 * poller backs off (exponential, capped) and retries rather than abandoning the
 * still-running job on the first network hiccup. A 429 is not a failure at all:
 * wait and ask again. Only a provider-side `FAILED` status — or a job the
 * server keeps denying — is a terminal failure. Running out of the window — or
 * exceeding the consecutive transient tolerance — yields `pending` so the
 * caller can persist the jobId and reconcile later. It only ever reads status;
 * it never re-submits, so credits are never re-charged.
 */
export async function pollGenerationStatus(
  jobId: string,
  probe: GenerationStatusProbe,
  config: PollGenerationStatusConfig,
): Promise<GenerationPollOutcome> {
  followedJobs.add(jobId)
  try {
    return await followJob(jobId, probe, config)
  } finally {
    followedJobs.delete(jobId)
  }
}

/**
 * 等待窗口用完之后接着跟：问得更疏，问不到也不放手，直到服务端给出结局。
 * 两小时还没有（服务端 1 小时就会判定）按「没有回音」算失败，⛔ 卡片不会永远转。
 */
export async function pollUnattended(
  jobId: string,
  probe: GenerationStatusProbe,
  {
    signal,
    onProgress,
  }: Pick<PollGenerationStatusConfig, 'signal' | 'onProgress'>,
): Promise<GenerationPollOutcome> {
  const outcome = await pollGenerationStatus(jobId, probe, {
    maxAttempts:
      GENERATION_POLL.UNATTENDED_WINDOW_MS /
      GENERATION_POLL.UNATTENDED_INTERVAL_MS,
    intervalMs: GENERATION_POLL.UNATTENDED_INTERVAL_MS,
    fallbackError: '',
    waitFirst: true,
    signal,
    transientTolerance: Infinity,
    onProgress,
  })
  return outcome.status === 'pending' && !signal?.aborted
    ? {
        status: 'failed',
        error: '',
        errorCode: GENERATION_ERROR_CODES.CALLBACK_TIMEOUT,
      }
    : outcome
}

async function followJob(
  jobId: string,
  probe: GenerationStatusProbe,
  {
    maxAttempts,
    intervalMs,
    fallbackError,
    startedAt,
    waitFirst = false,
    signal,
    transientTolerance = GENERATION_POLL.TRANSIENT_TOLERANCE,
    askWhileHidden = false,
    onProgress,
  }: PollGenerationStatusConfig,
): Promise<GenerationPollOutcome> {
  const followingSince = Date.now()
  let consecutiveTransient = 0
  let consecutiveMissing = 0
  let waitMs = waitFirst ? intervalMs : 0

  for (;;) {
    if (waitMs > 0) await waitForNextPoll(waitMs, signal, askWhileHidden)
    if (signal?.aborted) return { status: 'pending' }

    let response: GenerationStatusProbeResponse | null = null
    try {
      response = await probe(jobId)
    } catch {
      response = null
    }
    if (signal?.aborted) return { status: 'pending' }

    const data = response?.success ? response.data : undefined

    if (data) {
      consecutiveTransient = 0
      consecutiveMissing = 0

      if (data.status === 'COMPLETED' && data.generation) {
        return {
          status: 'completed',
          generation: data.generation,
          ...(data.searchGrounding
            ? { searchGrounding: data.searchGrounding }
            : {}),
        }
      }

      if (data.status === 'FAILED' || data.status === 'CANCELLED') {
        return {
          status: 'failed',
          error: data.error ?? fallbackError,
          errorCode: data.errorCode,
          i18nKey: data.i18nKey,
          ...(data.hasReferenceImage ? { hasReferenceImage: true } : {}),
          ...(data.status === 'CANCELLED' ? { cancelled: true as const } : {}),
        }
      }

      // IN_QUEUE / IN_PROGRESS (or a COMPLETED envelope still missing its
      // generation record) — keep waiting on the normal cadence.
      onProgress?.(data)
      waitMs = pollIntervalMs(
        Date.now() - (startedAt ?? followingSince),
        intervalMs,
      )
    } else if (isRateLimitedProbe(response)) {
      waitMs = GENERATION_POLL.RATE_LIMITED_WAIT_MS
    } else {
      // Transient: a thrown fetch or a non-success/empty envelope. Back off and
      // retry instead of giving up the in-flight job on a single hiccup.
      consecutiveTransient += 1
      consecutiveMissing = isMissingJobProbe(response)
        ? consecutiveMissing + 1
        : 0
      // 「没有这个任务」问多少次都一样：「问不到也不放手」的那一段也照这个次数认，⛔ 转满两小时。
      if (consecutiveMissing >= GENERATION_POLL.TRANSIENT_TOLERANCE) {
        return {
          status: 'failed',
          error: response?.error ?? fallbackError,
          errorCode: response?.errorCode,
          i18nKey: response?.i18nKey,
        }
      }
      if (consecutiveTransient >= transientTolerance) {
        return isMissingJobProbe(response)
          ? {
              status: 'failed',
              error: response?.error ?? fallbackError,
              errorCode: response?.errorCode,
              i18nKey: response?.i18nKey,
            }
          : { status: 'pending' }
      }
      waitMs = transientBackoffMs(consecutiveTransient)
    }

    // 窗口在问过之后才算：页面在后台停了再久，切回来也先问到一次准信。
    if (Date.now() + waitMs - followingSince >= maxAttempts * intervalMs) {
      return { status: 'pending' }
    }
  }
}
