import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { PLATFORM_WEB_QUOTA } from '@/constants/config'
import { logger } from '@/lib/logger'
import {
  claimPlatformWebQuota,
  takePlatformWebQuota,
} from '@/services/web-search-quota.service'

const { search, read } = PLATFORM_WEB_QUOTA

function siteWarnings() {
  return vi
    .mocked(logger.warn)
    .mock.calls.filter(([message]) => /running low/.test(message))
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('takePlatformWebQuota', () => {
  it('每人到上限就领不到；别人、读页那份不受影响', async () => {
    expect(await takePlatformWebQuota('ann', 'search', search.perUser)).toBe(
      true,
    )
    expect(await takePlatformWebQuota('ann', 'search')).toBe(false)
    expect(await takePlatformWebQuota('ben', 'search')).toBe(true)
    expect(await takePlatformWebQuota('ann', 'read')).toBe(true)
  })

  it('剩下的不够这一次用：不领，也不扣', async () => {
    await takePlatformWebQuota('cat', 'read', read.perUser - 1)
    expect(await takePlatformWebQuota('cat', 'read', 2)).toBe(false)
    expect(await takePlatformWebQuota('cat', 'read', 1)).toBe(true)
  })

  it('线上 Redis 不可用：领不到，原因是「数不了」而不是「用完了」', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(await takePlatformWebQuota('dan', 'search')).toBe(false)
    expect(await claimPlatformWebQuota('dan', 'search')).toBe('unavailable')
  })

  it('份额用完：原因是「用完了」', async () => {
    await claimPlatformWebQuota('eve', 'search', search.perUser)
    expect(await claimPlatformWebQuota('eve', 'search')).toBe('used-up')
  })

  it('全站用到八成：写一条告警，不拦人，也不刷屏', async () => {
    const people = Math.ceil(read.site / read.perUser / 2)
    for (let index = 0; index < people; index++) {
      await takePlatformWebQuota(`early-${index}`, 'read', read.perUser)
    }
    expect(siteWarnings()).toHaveLength(0)

    // 这一批之后全站超过总量：人照样放行。
    for (let index = 0; index < people; index++) {
      expect(
        await takePlatformWebQuota(`late-${index}`, 'read', read.perUser),
      ).toBe(true)
    }
    expect(siteWarnings()).toHaveLength(1)
  })
})
