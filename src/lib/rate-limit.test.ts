import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockRedisLimit = vi.fn()
// 没配地址时限流不会去问 Redis。
vi.hoisted(() => {
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test'
})

vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class Ratelimit {
    static slidingWindow() {
      return {}
    }

    limit(key: string) {
      return mockRedisLimit(key)
    }
  },
}))

vi.mock('@upstash/redis', () => ({
  Redis: class Redis {},
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { rateLimit } from './rate-limit'
import { RATE_LIMIT_CONFIGS } from '@/constants/config'

describe('rate-limit memory fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRedisLimit.mockRejectedValue(new Error('redis unavailable'))
  })

  it('allows a 60-image batch and still blocks sustained per-account floods', async () => {
    const config = RATE_LIMIT_CONFIGS.assetUpload
    for (const stage of ['prepare', 'complete']) {
      const key = `upload-${stage}:account-a`
      for (let index = 0; index < 60; index++) {
        expect((await rateLimit(key, config)).success).toBe(true)
      }
      for (let index = 60; index < config.limit; index++)
        await rateLimit(key, config)
      expect((await rateLimit(key, config)).success).toBe(false)
      expect(
        (await rateLimit(`upload-${stage}:account-b`, config)).success,
      ).toBe(true)
    }
  })
})

describe('内存桶的容量', () => {
  const config = { limit: 1, windowSeconds: 60, perInstance: true }

  // 钟停住：桶不会自己回满，再放行只可能是被挤出去了。
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function arrive(prefix: string, count: number) {
    for (let index = 0; index < count; index += 1) {
      await rateLimit(`${prefix}-${index}`, config)
    }
  }

  it('超了上限的桶，之后来 2,000 个别的键也还是拦着', async () => {
    await rateLimit('over-limit', config)
    expect((await rateLimit('over-limit', config)).success).toBe(false)

    await arrive('other', 2_000)

    expect((await rateLimit('over-limit', config)).success).toBe(false)
  })

  it('有封顶：到 50,000 个键就先丢最久没用的', async () => {
    await rateLimit('oldest', config)
    await arrive('filler', 50_000)

    expect((await rateLimit('oldest', config)).success).toBe(true)
  })
})

describe('Redis 答得太慢', () => {
  const config = { limit: 1, windowSeconds: 60 }

  beforeEach(() => {
    vi.clearAllMocks()
    mockRedisLimit.mockResolvedValue({
      success: true,
      remaining: 0,
      reason: 'timeout',
    })
  })

  it('不算通过：退回内存桶，照样到上限就拦', async () => {
    expect((await rateLimit('slow-redis', config)).success).toBe(true)
    expect((await rateLimit('slow-redis', config)).success).toBe(false)
  })
})

describe('perInstance：只在本实例数', () => {
  it('不问 Redis，到上限照样拦', async () => {
    vi.clearAllMocks()
    const config = { limit: 2, windowSeconds: 60, perInstance: true }
    expect((await rateLimit('local-only', config)).success).toBe(true)
    expect((await rateLimit('local-only', config)).success).toBe(true)
    expect((await rateLimit('local-only', config)).success).toBe(false)
    expect(mockRedisLimit).not.toHaveBeenCalled()
  })

  it('默认上限和公开读口就是这一种', () => {
    expect(RATE_LIMIT_CONFIGS.signedInDefault.perInstance).toBe(true)
    expect(RATE_LIMIT_CONFIGS.anonymousRead.perInstance).toBe(true)
  })
})

describe('failClosed：花平台钱的动作', () => {
  const config = { limit: 5, windowSeconds: 60, failClosed: true }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('线上 Redis 不可用就拒绝', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mockRedisLimit.mockRejectedValue(new Error('redis unavailable'))
    await expect(rateLimit('paid-action', config)).resolves.toEqual({
      success: false,
      remaining: 0,
      unavailable: true,
    })
  })

  it('线上 Redis 超时也拒绝', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mockRedisLimit.mockResolvedValue({
      success: true,
      remaining: 0,
      reason: 'timeout',
    })
    expect((await rateLimit('paid-action', config)).success).toBe(false)
  })

  it('Redis 正常时按它数的来', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mockRedisLimit.mockResolvedValue({ success: true, remaining: 4 })
    await expect(rateLimit('paid-action', config)).resolves.toEqual({
      success: true,
      remaining: 4,
    })
  })

  it('本地没有 Redis 时走内存桶', async () => {
    mockRedisLimit.mockRejectedValue(new Error('redis unavailable'))
    expect((await rateLimit('paid-action-dev', config)).success).toBe(true)
  })
})
