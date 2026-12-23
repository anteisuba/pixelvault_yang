import 'server-only'

import { PLATFORM_WEB_QUOTA } from '@/constants/config'
import { logger } from '@/lib/logger'
import { rateLimit } from '@/lib/rate-limit'

const DAY_SECONDS = 24 * 60 * 60
const WARNING_INTERVAL_SECONDS = 60 * 60

/**
 * 花平台那把 key 联网之前先领份额：`search` = Serper 搜索，`read` = Jina 读页。
 * 每人按最近 24 小时算，领不到就别发请求，并照实告诉用户 / 模型；⛔ 不当成「没搜到」。
 * 全站总量只报警，不拦人。
 */
export async function takePlatformWebQuota(
  userId: string,
  use: keyof typeof PLATFORM_WEB_QUOTA,
  cost = 1,
): Promise<boolean> {
  return (await claimPlatformWebQuota(userId, use, cost)) === 'granted'
}

/** `used-up` = 这个人今天的份额用完了；`unavailable` = 我们这边数不了，不是他用完了。 */
export type PlatformWebQuotaClaim = 'granted' | 'used-up' | 'unavailable'

/** 同 `takePlatformWebQuota`，领不到时带上原因：要对人说话的调用方用这个。 */
export async function claimPlatformWebQuota(
  userId: string,
  use: keyof typeof PLATFORM_WEB_QUOTA,
  cost = 1,
): Promise<PlatformWebQuotaClaim> {
  const { perUser, site, warnAt } = PLATFORM_WEB_QUOTA[use]
  const mine = await rateLimit(`platform-web:${use}:${userId}`, {
    limit: perUser,
    windowSeconds: DAY_SECONDS,
    cost,
    failClosed: true,
  })
  if (!mine.success) return mine.unavailable ? 'unavailable' : 'used-up'

  const total = await rateLimit(`platform-web:${use}:site`, {
    limit: site,
    windowSeconds: DAY_SECONDS,
    cost,
  })
  const used = site - total.remaining
  if (used >= site * warnAt) {
    const firstThisHour = await rateLimit(`platform-web:${use}:warned`, {
      limit: 1,
      windowSeconds: WARNING_INTERVAL_SECONDS,
      perInstance: true,
    })
    if (firstThisHour.success)
      logger.warn('Platform web quota is running low', { use, used, site })
  }
  return 'granted'
}
