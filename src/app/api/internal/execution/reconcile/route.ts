import 'server-only'

import { CRON_JOBS } from '@/constants/cron'
import { createCronRoute } from '@/lib/cron-route'
import { hadRecentGenerationActivity } from '@/lib/generation-activity'
import { reconcileExecutions } from '@/services/execution-sweeper.service'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * 每 5 分钟对一次账：卡死的任务判失败、没送到的派发补发、欠下的预览图补做。
 * 最近没有生成任务就不连库，让数据库睡着；漏标的由每日清理补上标记。
 */
export const GET = createCronRoute({
  name: CRON_JOBS.EXECUTION_RECONCILE,
  maxDuration,
  run: async () =>
    (await hadRecentGenerationActivity())
      ? reconcileExecutions()
      : { skipped: true as const },
})
