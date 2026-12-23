import 'server-only'

import { z } from 'zod'

import {
  EXECUTION_OUTBOX_KINDS,
  EXECUTION_SWEEPER,
  RENDER_JOB_ADAPTER,
} from '@/constants/execution'
import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import { db } from '@/lib/db'
import { markGenerationActivity } from '@/lib/generation-activity'
import { logger } from '@/lib/logger'
import { withoutSearchGrounding } from '@/lib/search-grounding'
import { processPendingImagePreviewDerivativeOutboxes } from '@/services/image/image-preview-derivative.service'
import {
  reconcileWorkerDispatch,
  sweepWorkerDispatchOutboxes,
} from '@/services/worker-dispatch-outbox.service'

export const STALE_EXECUTION_FAILURE_MESSAGE =
  'Reaped by execution sweeper: no worker callback within the stale threshold'

const staleFailureData = (now: Date) => ({
  status: 'FAILED' as const,
  completedAt: now,
  errorMessage: STALE_EXECUTION_FAILURE_MESSAGE,
  errorCode: GENERATION_ERROR_CODES.CALLBACK_TIMEOUT,
})

export interface SweepResult {
  staleJobsReaped: number
  expiredOutboxesReaped: number
  dispatchOutboxes: { redelivered: number; failed: number; closed: number }
}

export interface ReconcileExecutionsResult extends SweepResult {
  previewOutboxes: { attempted: number; completed: number }
}

export interface ReconcileGenerationJobInput {
  id: string
  status: string
  startedAt: Date | null
  /** 任务行上的元数据：记着 Worker 回执的就不用再查派发 outbox（每次轮询少一趟库）。 */
  externalRequestId?: string | null
}

const DispatchReceiptSchema = z.object({
  workflowInstanceId: z.string().min(1),
})

function hasDispatchReceipt(job: ReconcileGenerationJobInput): boolean {
  if (!job.externalRequestId) return false
  try {
    return DispatchReceiptSchema.safeParse(JSON.parse(job.externalRequestId))
      .success
  } catch {
    return false
  }
}

export interface ReconciledFailure {
  error: string
  errorCode: string
}

/**
 * 状态轮询的统一兜底：先看派发 outbox（没送到就补发，补不通 / 准备中断就尽快判失败），
 * 再看 1 小时 stale。返回非空 = 这次把任务判成了 FAILED，调用方直接按失败回给前端。
 */
export async function reconcileActiveGenerationJob(
  job: ReconcileGenerationJobInput,
  now = new Date(),
): Promise<ReconciledFailure | null> {
  const dispatchFailure = hasDispatchReceipt(job)
    ? null
    : await reconcileWorkerDispatch(job, now)
  if (dispatchFailure) {
    return {
      error: dispatchFailure.errorMessage,
      errorCode: dispatchFailure.errorCode,
    }
  }
  if (await reconcileStaleGenerationJob(job, now)) {
    return {
      error: STALE_EXECUTION_FAILURE_MESSAGE,
      errorCode: GENERATION_ERROR_CODES.CALLBACK_TIMEOUT,
    }
  }
  return null
}

/**
 * Authenticated status endpoints call this as a lazy backstop, so a user who is
 * actively polling sees the terminal state at the threshold instead of waiting
 * for the next reconcile run.
 */
export async function reconcileStaleGenerationJob(
  job: ReconcileGenerationJobInput,
  now = new Date(),
): Promise<boolean> {
  const cutoff = new Date(
    now.getTime() - EXECUTION_SWEEPER.STALE_JOB_THRESHOLD_MS,
  )
  if (
    job.status !== 'RUNNING' ||
    !job.startedAt ||
    job.startedAt.getTime() >= cutoff.getTime()
  ) {
    return false
  }

  const reaped = await db.generationJob.updateMany({
    where: {
      id: job.id,
      status: 'RUNNING',
      startedAt: { lt: cutoff },
    },
    data: staleFailureData(now),
  })

  if (reaped.count > 0) {
    logger.warn('Execution status poll reaped orphaned job', {
      jobId: job.id,
    })
  }

  return reaped.count > 0
}

/**
 * 每 5 分钟一趟的对账（`/api/internal/execution/reconcile`）：判死 → 补发派发 → 补预览图。
 * 前面是纯写库的快活，后两样要等外部，跑满预算就不再开新的一条，剩下的下一趟接着做。
 */
export async function reconcileExecutions(): Promise<ReconcileExecutionsResult> {
  const deadlineAt = Date.now() + EXECUTION_SWEEPER.RECONCILE_BUDGET_MS
  const result = {
    ...(await sweepStaleExecutions(deadlineAt)),
    previewOutboxes: await processPreviewBacklog(deadlineAt),
  }
  await markActivityWhileWorkRemains()
  return result
}

/**
 * 还有对账收得了的活，就把「有活」的标记续上，让每 5 分钟那趟接着跑。
 *
 * ⚠ 只看对账真会收尾的几种。QUEUED 不算：没有哪一步会收它，留下一条旧的就会让数据库
 * 永远睡不下去。
 */
export async function markActivityWhileWorkRemains(): Promise<boolean> {
  const [job, outbox] = await Promise.all([
    db.generationJob.findFirst({
      where: { status: 'RUNNING' },
      select: { id: true },
    }),
    db.executionOutbox.findFirst({
      where: {
        kind: {
          in: [
            EXECUTION_OUTBOX_KINDS.WORKER_DISPATCH,
            EXECUTION_OUTBOX_KINDS.IMAGE_PREVIEW_DERIVATIVES,
          ],
        },
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      select: { id: true },
    }),
  ])
  if (!job && !outbox) return false
  await markGenerationActivity()
  return true
}

async function processPreviewBacklog(
  deadlineAt: number,
): Promise<ReconcileExecutionsResult['previewOutboxes']> {
  let attempted = 0
  let completed = 0
  while (Date.now() < deadlineAt) {
    const batch = await processPendingImagePreviewDerivativeOutboxes({
      limit: EXECUTION_SWEEPER.PREVIEW_BATCH_SIZE,
    })
    attempted += batch.length
    completed += batch.filter((row) => row.status === 'completed').length
    // 有一张要重试就收手：它仍排在最前面，马上再取还是它，几秒就把重试次数用光。
    if (
      batch.length < EXECUTION_SWEEPER.PREVIEW_BATCH_SIZE ||
      batch.some((row) => row.status === 'retrying')
    ) {
      break
    }
  }
  return { attempted, completed }
}

/**
 * Periodic safety net for orphaned executions. Independent CAS sweeps:
 *
 *  - RUNNING GenerationJobs whose `startedAt` is older than the stale threshold
 *    — a worker crashed before ever calling /internal/execution/callback. The
 *    `status: 'RUNNING'` filter makes the update a CAS: a late callback that
 *    wins the race (RUNNING→COMPLETED) is left untouched, and vice-versa.
 *    剪辑台导出不看 `startedAt`：正常就能跑过 1 小时，改看多久没有新进度。
 *  - PROCESSING ExecutionOutbox rows whose lease already expired — normally
 *    reclaimed lazily on the next audio status poll, swept here as a backstop
 *    for callers that never poll again.
 *
 * Billing is not refunded: ApiUsageLedger is only written at finalize, so a
 * stale RUNNING job was never charged. Free-tier slots are intentionally left
 * to expire naturally (per product decision) rather than released here.
 */
export async function sweepStaleExecutions(
  deadlineAt = Number.POSITIVE_INFINITY,
): Promise<SweepResult> {
  const now = new Date()
  const jobCutoff = new Date(
    now.getTime() - EXECUTION_SWEEPER.STALE_JOB_THRESHOLD_MS,
  )
  const renderCutoff = new Date(
    now.getTime() - EXECUTION_SWEEPER.STALE_RENDER_JOB_THRESHOLD_MS,
  )

  const reapedJobs = await db.generationJob.updateMany({
    where: {
      status: 'RUNNING',
      OR: [
        {
          adapterType: { not: RENDER_JOB_ADAPTER },
          startedAt: { lt: jobCutoff },
        },
        { adapterType: RENDER_JOB_ADAPTER, updatedAt: { lt: renderCutoff } },
      ],
    },
    data: staleFailureData(now),
  })

  // Preview generation is idempotent (the processor first checks whether both
  // derivative URLs already exist), so an expired lease is safe to requeue.
  // Provider-submit outboxes are not retried here: a lost provider response is
  // ambiguous and blindly resubmitting could double-charge the user.
  const requeuedPreviewOutboxes = await db.executionOutbox.updateMany({
    where: {
      kind: EXECUTION_OUTBOX_KINDS.IMAGE_PREVIEW_DERIVATIVES,
      status: 'PROCESSING',
      leaseExpiresAt: { lt: now },
    },
    data: {
      status: 'PENDING',
      lastError: STALE_EXECUTION_FAILURE_MESSAGE,
      leaseExpiresAt: null,
      processedAt: null,
    },
  })

  // Worker 派发可以放心补发（Worker 按任务 id 去重），单独走 sweepWorkerDispatchOutboxes。
  const failedAmbiguousOutboxes = await db.executionOutbox.updateMany({
    where: {
      kind: {
        notIn: [
          EXECUTION_OUTBOX_KINDS.IMAGE_PREVIEW_DERIVATIVES,
          EXECUTION_OUTBOX_KINDS.WORKER_DISPATCH,
        ],
      },
      status: 'PROCESSING',
      leaseExpiresAt: { lt: now },
    },
    data: {
      status: 'FAILED',
      lastError: STALE_EXECUTION_FAILURE_MESSAGE,
      leaseExpiresAt: null,
      processedAt: now,
    },
  })

  const dispatchOutboxes = await sweepWorkerDispatchOutboxes(now, deadlineAt)

  const result: SweepResult = {
    staleJobsReaped: reapedJobs.count,
    dispatchOutboxes,
    expiredOutboxesReaped:
      requeuedPreviewOutboxes.count + failedAmbiguousOutboxes.count,
  }

  if (
    result.staleJobsReaped > 0 ||
    result.expiredOutboxesReaped > 0 ||
    dispatchOutboxes.failed > 0
  ) {
    logger.warn('Execution sweeper reaped orphaned executions', {
      staleJobsReaped: result.staleJobsReaped,
      expiredOutboxesReaped: result.expiredOutboxesReaped,
      dispatchOutboxes,
    })
  }

  return result
}

/**
 * 「先搜再画」来源只该在出图当下交给发起者一次（Gemini API 条款不许缓存）。
 * 发起者关了页面、没人来取的，过了交接窗口就从任务行上清掉。逐行按原值 CAS，
 * 与正在交付的那次轮询互不覆盖。
 *
 * ⚠ 终态 + 建的时间两个条件不能省：来源那一格只能全文匹配，没有它们就是全表扫。
 */
export async function clearUndeliveredSearchGrounding(
  now = new Date(),
): Promise<number> {
  const rows = await db.generationJob.findMany({
    where: {
      status: { in: ['COMPLETED', 'FAILED', 'CANCELLED'] },
      createdAt: {
        gte: new Date(
          now.getTime() - EXECUTION_SWEEPER.SEARCH_GROUNDING_LOOKBACK_MS,
        ),
      },
      updatedAt: {
        lt: new Date(
          now.getTime() - EXECUTION_SWEEPER.SEARCH_GROUNDING_HANDOFF_MS,
        ),
      },
      externalRequestId: { contains: '"searchGrounding"' },
    },
    select: { id: true, externalRequestId: true },
    take: EXECUTION_SWEEPER.SEARCH_GROUNDING_SWEEP_LIMIT,
  })

  let cleared = 0
  for (const row of rows) {
    if (!row.externalRequestId) continue
    const result = await db.generationJob.updateMany({
      where: { id: row.id, externalRequestId: row.externalRequestId },
      data: {
        externalRequestId: withoutSearchGrounding(row.externalRequestId),
      },
    })
    cleared += result.count
  }
  return cleared
}
