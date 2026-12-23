import 'server-only'

import { Redis } from '@upstash/redis'

import { logger } from '@/lib/logger'

/**
 * 「最近有生成任务」的标记，放在 Upstash。每 5 分钟的对账先看它，没有就不连库 ——
 * 否则没人用的时候数据库也会被一直叫醒，睡不下去。
 */
const ACTIVITY_KEY = 'pv:generation-activity'
/** 要盖住从建任务到最迟一条回调（导出 3 小时判死 + 重送）；活没完对账会续上。 */
const ACTIVITY_TTL_SECONDS = 6 * 60 * 60
/** 建任务时会等它，所以只等这么久。 */
const REDIS_TIMEOUT_MS = 1_000

function createRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  return new Redis({
    url,
    token,
    retry: false,
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
  })
}

/** 记下「有活」。⛔ 永不抛错：标记没写上不能让出图失败，每日清理会补上它。 */
export async function markGenerationActivity(): Promise<void> {
  try {
    await createRedis()?.set(ACTIVITY_KEY, '1', { ex: ACTIVITY_TTL_SECONDS })
  } catch (error) {
    logger.warn('Failed to mark generation activity', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 最近有没有活。没配 Redis 或读不到都当「有」：宁可多叫醒一次数据库，⛔ 不漏对账。 */
export async function hadRecentGenerationActivity(): Promise<boolean> {
  try {
    const redis = createRedis()
    return redis ? (await redis.exists(ACTIVITY_KEY)) !== 0 : true
  } catch (error) {
    logger.warn('Failed to read generation activity', {
      error: error instanceof Error ? error.message : String(error),
    })
    return true
  }
}
