import 'server-only'

import { CRON_JOBS } from '@/constants/cron'
import { createCronRoute } from '@/lib/cron-route'
import { logger } from '@/lib/logger'
import { pruneExpiredAssistantTurnRecords } from '@/features/assistant/server'
import { purgeClosedAccounts } from '@/services/account.service'
import {
  clearUndeliveredSearchGrounding,
  markActivityWhileWorkRemains,
} from '@/services/execution-sweeper.service'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * 每日清理。卡死的任务、没送到的派发不在这里收，每 5 分钟由 `../reconcile` 收；这里只在
 * 发现还有活时补上「有活」的标记，免得标记丢了那趟就一直跳过。
 */
export const GET = createCronRoute({
  name: CRON_JOBS.EXECUTION_SWEEP,
  maxDuration,
  run: async () => {
    const executionWorkRemains = await markActivityWhileWorkRemains()
    // 助手每轮的过程记录留 30 天（写时只删写的那个人的；不再用助手的人靠这一刀）。
    // ⛔ 它删不动不拖垮这一趟清理：只记一行警告，下一天再删。
    const assistantTurnRecordsPruned =
      await pruneExpiredAssistantTurnRecords().catch((error: unknown) => {
        logger.warn('assistant turn record prune failed', {
          error: error instanceof Error ? error.message : String(error),
        })
        return null
      })
    // 注销满一天的账号在这里删文件和记录。它失败也不拖垮这一趟，下一天接着删。
    const closedAccounts = await purgeClosedAccounts().catch(
      (error: unknown) => {
        logger.warn('closed account purge failed', {
          error: error instanceof Error ? error.message : String(error),
        })
        return null
      },
    )
    return {
      executionWorkRemains,
      assistantTurnRecordsPruned,
      closedAccounts,
      undeliveredSearchGroundingCleared:
        await clearUndeliveredSearchGrounding(),
    }
  },
})
