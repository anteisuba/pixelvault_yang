import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const redis = vi.hoisted(() => ({ set: vi.fn(), exists: vi.fn() }))
vi.mock('@upstash/redis', () => ({
  Redis: class {
    set = redis.set
    exists = redis.exists
  },
}))

import {
  hadRecentGenerationActivity,
  markGenerationActivity,
} from './generation-activity'

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('generation-activity', () => {
  it('标记留 6 小时，读写是同一个 key', async () => {
    redis.exists.mockResolvedValue(1)

    await markGenerationActivity()
    await hadRecentGenerationActivity()

    const [key, , options] = redis.set.mock.calls[0]!
    expect(options).toEqual({ ex: 6 * 60 * 60 })
    expect(redis.exists).toHaveBeenCalledWith(key)
  })

  it.each([
    [1, true],
    [0, false],
  ])('标记在不在（%s）→ %s', async (count, expected) => {
    redis.exists.mockResolvedValue(count)

    expect(await hadRecentGenerationActivity()).toBe(expected)
  })

  it('Redis 出错：写不抛错，读当作有活', async () => {
    redis.set.mockRejectedValue(new Error('redis down'))
    redis.exists.mockRejectedValue(new Error('redis down'))

    await expect(markGenerationActivity()).resolves.toBeUndefined()
    expect(await hadRecentGenerationActivity()).toBe(true)
  })

  it('没配 Redis：写什么也不做，读当作有活', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')

    await markGenerationActivity()

    expect(redis.set).not.toHaveBeenCalled()
    expect(await hadRecentGenerationActivity()).toBe(true)
  })
})
