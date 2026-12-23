import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CRON_HEARTBEAT, CRON_JOBS } from '@/constants/cron'

const redisSet = vi.hoisted(() => vi.fn())
vi.mock('@upstash/redis', () => ({
  Redis: class {
    set = redisSet
  },
}))

import { createCronRoute } from './cron-route'

const run = vi.fn(async (): Promise<unknown> => ({ done: 3 }))
const GET = createCronRoute({
  name: CRON_JOBS.EXECUTION_SWEEP,
  maxDuration: 60,
  run,
})

const HEARTBEAT_KEY = `${CRON_HEARTBEAT.KEY_PREFIX}:${CRON_JOBS.EXECUTION_SWEEP}`
/** 写进 Redis 的心跳，按先后：[key, 内容]。 */
const heartbeats = () =>
  redisSet.mock.calls.map(([key, payload]) => [key, payload])

const request = (token?: string) =>
  new Request('http://localhost:3000/api/internal/any-cron', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })

beforeEach(() => {
  vi.clearAllMocks()
  run.mockResolvedValue({ done: 3 })
  vi.stubEnv('CRON_SECRET', 'cron-secret')
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('createCronRoute', () => {
  it('没配密钥 503、口令不对 / 没给 401：活不干，也不算跑过', async () => {
    expect((await GET(request('wrong'))).status).toBe(401)
    expect((await GET(request())).status).toBe(401)
    vi.stubEnv('CRON_SECRET', '')
    expect((await GET(request('cron-secret'))).status).toBe(503)

    expect(run).not.toHaveBeenCalled()
    expect(heartbeats()).toEqual([])
  })

  it('先记开跑再干活，跑完记成功与耗时，结果放进响应', async () => {
    const response = await GET(request('cron-secret'))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, data: { done: 3 } })
    expect(redisSet.mock.invocationCallOrder[0]).toBeLessThan(
      run.mock.invocationCallOrder[0]!,
    )
    expect(heartbeats()).toEqual([
      [`${HEARTBEAT_KEY}:started`, { startedAt: expect.any(String) }],
      [
        HEARTBEAT_KEY,
        expect.objectContaining({
          ok: true,
          detail: null,
          durationMs: expect.any(Number),
        }),
      ],
    ])
  })

  it('干活时抛错：500，心跳带上原因', async () => {
    run.mockRejectedValue(new Error('database unreachable'))

    const response = await GET(request('cron-secret'))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      success: false,
      error: 'database unreachable',
    })
    expect(heartbeats().at(-1)).toEqual([
      HEARTBEAT_KEY,
      expect.objectContaining({ ok: false, detail: 'database unreachable' }),
    ])
  })
})
