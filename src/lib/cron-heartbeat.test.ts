import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CRON_HEARTBEAT,
  CRON_JOB_NAMES,
  CRON_JOBS,
  type CronJobName,
} from '@/constants/cron'

const mockSet = vi.fn()
const mockMget = vi.fn()

vi.mock('@upstash/redis', () => ({
  Redis: class {
    set = (...args: unknown[]) => mockSet(...args)
    mget = (...args: unknown[]) => mockMget(...args)
  },
}))

const mockLoggerError = vi.fn()
vi.mock('@/lib/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

import {
  readCronHeartbeats,
  recordCronRun,
  recordCronStart,
} from './cron-heartbeat'

const NOW = Date.parse('2026-08-25T12:00:00.000Z')

/** 让 mget 按 key 作答：`finished` / `started` 都是「任务名 → 存着的值」。 */
function stored(
  finished: Partial<Record<CronJobName, unknown>>,
  started: Partial<Record<CronJobName, unknown>> = {},
) {
  mockMget.mockImplementation(async (...keys: string[]) =>
    keys.map((key) => {
      const [name, suffix] = key
        .slice(CRON_HEARTBEAT.KEY_PREFIX.length + 1)
        .split(':') as [CronJobName, string | undefined]
      return (suffix === 'started' ? started : finished)[name] ?? null
    }),
  )
}

async function readOne(name: CronJobName) {
  const entry = (await readCronHeartbeats(NOW)).find((row) => row.name === name)
  if (!entry) throw new Error(`${name} is not monitored`)
  return entry
}

function configureUpstash() {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'test-token')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  mockSet.mockResolvedValue('OK')
  stored({})
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('recordCronRun', () => {
  it('writes a TTL-bounded heartbeat under the shared key prefix', async () => {
    configureUpstash()

    await recordCronRun(CRON_JOBS.EXECUTION_SWEEP, {
      ok: true,
      durationMs: 1_200,
    })

    expect(mockSet).toHaveBeenCalledTimes(1)
    const [key, payload, options] = mockSet.mock.calls[0]
    expect(key).toBe(
      `${CRON_HEARTBEAT.KEY_PREFIX}:${CRON_JOBS.EXECUTION_SWEEP}`,
    )
    expect(payload).toMatchObject({ ok: true, detail: null, durationMs: 1_200 })
    expect(typeof payload.finishedAt).toBe('string')
    expect(options).toEqual({ ex: CRON_HEARTBEAT.TTL_SECONDS })
  })

  it('records the start under its own key so the last result survives', async () => {
    configureUpstash()

    await recordCronStart(CRON_JOBS.EXECUTION_SWEEP)

    expect(mockSet).toHaveBeenCalledTimes(1)
    const [key, payload, options] = mockSet.mock.calls[0]
    expect(key).toBe(
      `${CRON_HEARTBEAT.KEY_PREFIX}:${CRON_JOBS.EXECUTION_SWEEP}:started`,
    )
    expect(typeof payload.startedAt).toBe('string')
    expect(options).toEqual({ ex: CRON_HEARTBEAT.TTL_SECONDS })
  })

  it('carries the failure detail through', async () => {
    configureUpstash()

    await recordCronRun(CRON_JOBS.EXECUTION_SWEEP, {
      ok: false,
      detail: 'Sweep failed: database unreachable',
      durationMs: 1,
    })

    expect(mockSet.mock.calls[0][1]).toMatchObject({
      ok: false,
      detail: 'Sweep failed: database unreachable',
    })
  })

  it('is a no-op when Upstash is not configured', async () => {
    await recordCronStart(CRON_JOBS.EXECUTION_SWEEP)
    await recordCronRun(CRON_JOBS.EXECUTION_SWEEP, { ok: true, durationMs: 1 })

    expect(mockSet).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  it('never throws when the write fails — the cron already did its work', async () => {
    configureUpstash()
    mockSet.mockRejectedValue(new Error('Upstash unreachable'))

    await expect(
      recordCronStart(CRON_JOBS.EXECUTION_SWEEP),
    ).resolves.toBeUndefined()
    await expect(
      recordCronRun(CRON_JOBS.EXECUTION_SWEEP, { ok: true, durationMs: 1 }),
    ).resolves.toBeUndefined()
    expect(mockLoggerError).toHaveBeenCalledTimes(2)
  })
})

describe('readCronHeartbeats', () => {
  it('throws when Upstash is unconfigured instead of reporting all-clear', async () => {
    await expect(readCronHeartbeats(NOW)).rejects.toThrow(/not configured/i)
  })

  it('throws when the read fails — a blind monitor must not look healthy', async () => {
    configureUpstash()
    mockMget.mockRejectedValue(new Error('Upstash unreachable'))

    await expect(readCronHeartbeats(NOW)).rejects.toThrow('Upstash unreachable')
  })

  it('reports every configured cron, marking never-reported ones stale', async () => {
    configureUpstash()

    const entries = await readCronHeartbeats(NOW)

    expect(entries.map((entry) => entry.name)).toEqual(CRON_JOB_NAMES)
    for (const entry of entries) {
      expect(entry.lastRun).toBeNull()
      expect(entry.lastStartedAt).toBeNull()
      expect(entry.ageMs).toBeNull()
      expect(entry.stale).toBe(true)
      expect(entry.healthy).toBe(false)
    }
  })

  it('treats a fresh successful run as healthy', async () => {
    configureUpstash()
    stored({
      [CRON_JOBS.EXECUTION_SWEEP]: {
        ok: true,
        detail: null,
        finishedAt: '2026-08-25T00:30:00.000Z',
      },
    })

    const sweep = await readOne(CRON_JOBS.EXECUTION_SWEEP)

    expect(sweep.healthy).toBe(true)
    expect(sweep.stale).toBe(false)
    expect(sweep.ageMs).toBe(11.5 * 60 * 60 * 1000)
  })

  it('accepts a JSON string as well as an object from the SDK', async () => {
    configureUpstash()
    stored({
      [CRON_JOBS.EXECUTION_SWEEP]: JSON.stringify({
        ok: true,
        detail: null,
        finishedAt: '2026-08-25T00:30:00.000Z',
      }),
    })

    expect((await readOne(CRON_JOBS.EXECUTION_SWEEP)).healthy).toBe(true)
  })

  it.each([
    // 每日任务：25h 仍是正常间隔，27h 已经漏掉一次。
    [CRON_JOBS.EXECUTION_SWEEP, 25 * 60, 27 * 60],
    // 每 5 分钟一次的：按每日的线看，停了一整天才会报。
    [CRON_JOBS.EXECUTION_RECONCILE, 10, 30],
  ])(
    'flags %s once it is older than its own max age',
    async (name, onTimeMinutes, lateMinutes) => {
      configureUpstash()
      const finished = (minutes: number) => ({
        [name]: {
          ok: true,
          detail: null,
          finishedAt: new Date(NOW - minutes * 60_000).toISOString(),
        },
      })

      stored(finished(onTimeMinutes))
      expect(await readOne(name)).toMatchObject({ stale: false, healthy: true })

      stored(finished(lateMinutes))
      expect(await readOne(name)).toMatchObject({ stale: true, healthy: false })
    },
  )

  it('shows a run that started but never finished', async () => {
    configureUpstash()
    stored(
      {
        [CRON_JOBS.EXECUTION_SWEEP]: {
          ok: true,
          detail: null,
          finishedAt: '2026-08-24T12:00:05.000Z',
        },
      },
      {
        [CRON_JOBS.EXECUTION_SWEEP]: { startedAt: '2026-08-25T12:00:00.000Z' },
      },
    )

    expect(await readOne(CRON_JOBS.EXECUTION_SWEEP)).toMatchObject({
      lastStartedAt: '2026-08-25T12:00:00.000Z',
      lastRun: { finishedAt: '2026-08-24T12:00:05.000Z' },
    })
  })

  it('flags a fresh run that reported failure', async () => {
    configureUpstash()
    stored({
      [CRON_JOBS.EXECUTION_SWEEP]: {
        ok: false,
        detail: 'Sweep failed: database unreachable',
        finishedAt: '2026-08-25T04:10:00.000Z',
      },
    })

    const sweep = await readOne(CRON_JOBS.EXECUTION_SWEEP)

    expect(sweep.stale).toBe(false)
    expect(sweep.healthy).toBe(false)
    expect(sweep.lastRun?.detail).toBe('Sweep failed: database unreachable')
  })

  it('treats a corrupted stored value as never-reported', async () => {
    configureUpstash()
    for (const corrupted of [{ ok: 'yes' }, 'not json at all']) {
      stored({ [CRON_JOBS.EXECUTION_SWEEP]: corrupted })

      const entry = await readOne(CRON_JOBS.EXECUTION_SWEEP)

      expect(entry.lastRun).toBeNull()
      expect(entry.stale).toBe(true)
    }
  })
})
