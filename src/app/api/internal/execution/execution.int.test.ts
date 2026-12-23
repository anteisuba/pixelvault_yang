/**
 * L2a 真库：Worker 调回来的内部接口——取 key（resolve-key）、回执（callback）——与两条定时
 * 任务：每 5 分钟对账（reconcile）、每日清理（sweep）。签名、防重放、库全真；只设测试用的密钥。
 * 核库里的任务行与发给 Worker 的东西：别人的 key / 已结束的任务一律 403，签名不对 401。
 */
import { NextRequest } from 'next/server'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

vi.mock('server-only', () => ({}))
/** 假 Upstash（边界）：只有用到「有活」标记的那一组配了地址，其余用例当没配 Redis。 */
const redis = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  down: false,
}))
vi.mock('@upstash/redis', () => ({
  Redis: class {
    async set(key: string, value: unknown) {
      if (redis.down) throw new Error('redis down')
      redis.store.set(key, value)
      return 'OK'
    }
    async exists(key: string) {
      if (redis.down) throw new Error('redis down')
      return redis.store.has(key) ? 1 : 0
    }
  },
}))

import { CRON_HEARTBEAT, CRON_JOBS } from '@/constants/cron'
import { EXECUTION_OUTBOX_KINDS } from '@/constants/execution'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { hadRecentGenerationActivity } from '@/lib/generation-activity'
import { createInternalExecutionHeaders } from '@/lib/signature-verifiers/internal-execution'
import { POST as RESOLVE_KEY } from '@/app/api/internal/execution/resolve-key/route'
import { POST as CALLBACK } from '@/app/api/internal/execution/callback/route'
import { GET as RECONCILE } from '@/app/api/internal/execution/reconcile/route'
import { GET as SWEEP } from '@/app/api/internal/execution/sweep/route'
import { db } from '@/lib/db'
import { reconcileExecutions } from '@/services/execution-sweeper.service'
import { createGenerationJob } from '@/services/usage.service'
import { createTestUser, resetDatabase, seedAssistantKey } from '@/test/int/db'

type Envelope<T> = { success: boolean; data?: T; errorCode?: string }

const SECRET = 'test-internal-secret-not-real'
const CRON = 'test-cron-secret-not-real'

beforeAll(() => {
  vi.stubEnv('INTERNAL_CALLBACK_SECRET', SECRET)
  vi.stubEnv('CRON_SECRET', CRON)
})
afterAll(() => {
  vi.unstubAllEnvs()
})

let me: Awaited<ReturnType<typeof createTestUser>>
let other: Awaited<ReturnType<typeof createTestUser>>

beforeEach(async () => {
  await resetDatabase()
  me = await createTestUser()
  other = await createTestUser()
})

function signed(
  path: string,
  body: unknown,
  opts: { secret?: string; nonce?: string } = {},
) {
  const url = `http://localhost:3000${path}`
  const raw = JSON.stringify(body)
  const headers = createInternalExecutionHeaders({
    body: raw,
    method: 'POST',
    url,
    secret: opts.secret ?? SECRET,
    ...(opts.nonce ? { nonce: opts.nonce } : {}),
  })
  return new NextRequest(url, {
    method: 'POST',
    body: raw,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function seedJob(
  userId: string,
  extra: Partial<{
    status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED'
    startedAt: Date
    updatedAt: Date
    externalRequestId: string
  }> = {},
) {
  return db.generationJob.create({
    data: {
      userId,
      adapterType: AI_ADAPTER_TYPES.OPENAI,
      provider: 'openai',
      modelId: 'gpt-image-1',
      ...extra,
    },
  })
}

async function read<T>(res: Response) {
  return { status: res.status, body: (await res.json()) as Envelope<T> }
}

describe('POST /api/internal/execution/resolve-key（真库）', () => {
  const resolve = async (
    body: unknown,
    opts?: Parameters<typeof signed>[2],
  ) => {
    const res = await RESOLVE_KEY(
      signed('/api/internal/execution/resolve-key', body, opts),
    )
    return { ...(await read<{ apiKey: string }>(res)), headers: res.headers }
  }

  it('任务主人的 key：解密后交给 Worker，不进缓存', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    const key = await seedAssistantKey(me.id, AI_ADAPTER_TYPES.OPENAI)
    const res = await resolve({ runId: job.id, apiKeyId: key.id })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ apiKey: 'sk-test-not-a-real-key' })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('别人的 key、已结束 / 不存在的任务一律 403；没给 key 400', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    const done = await seedJob(me.id, { status: 'COMPLETED' })
    const mine = await seedAssistantKey(me.id, AI_ADAPTER_TYPES.OPENAI)
    const theirs = await seedAssistantKey(other.id, AI_ADAPTER_TYPES.OPENAI)

    expect((await resolve({ runId: job.id, apiKeyId: theirs.id })).status).toBe(
      403,
    )
    expect((await resolve({ runId: done.id, apiKeyId: mine.id })).status).toBe(
      403,
    )
    expect(
      (await resolve({ runId: 'missing', apiKeyId: mine.id })).status,
    ).toBe(403)
    expect((await resolve({ runId: job.id })).status).toBe(400)
  })

  it('签名不对 401；同一个 nonce 再来一次 401（防重放）', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    const key = await seedAssistantKey(me.id, AI_ADAPTER_TYPES.OPENAI)
    const body = { runId: job.id, apiKeyId: key.id }

    const forged = await resolve(body, { secret: 'wrong-secret' })
    expect(forged.status).toBe(401)
    expect(forged.body.data).toBeUndefined()

    const nonce = `nonce-${job.id}`.replaceAll(/[^a-zA-Z0-9_-]/g, '')
    expect((await resolve(body, { nonce })).status).toBe(200)
    const replay = await resolve(body, { nonce })
    expect(replay.status).toBe(401)
    expect(replay.body.errorCode).toBe('EXECUTION_REPLAY_DETECTED')
  })
})

describe('POST /api/internal/execution/callback（真库）', () => {
  const callback = async (body: unknown, opts?: Parameters<typeof signed>[2]) =>
    read<{ action: string; jobStatus: string }>(
      await CALLBACK(signed('/api/internal/execution/callback', body, opts)),
    )
  const ts = () => new Date().toISOString()

  it('ping 只记一笔，任务不变', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    const res = await callback({ runId: job.id, kind: 'ping', ts: ts() })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      action: 'logged',
      jobStatus: 'RUNNING',
    })
    expect(
      (await db.generationJob.findUniqueOrThrow({ where: { id: job.id } }))
        .status,
    ).toBe('RUNNING')
  })

  it('result 带错：任务落成 FAILED，错误原样记下', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    const res = await callback({
      runId: job.id,
      kind: 'result',
      ts: ts(),
      data: { error: 'provider exploded', errorCode: 'PROVIDER_ERROR' },
    })
    expect(res.body.data).toMatchObject({
      action: 'failed',
      jobStatus: 'FAILED',
    })
    expect(
      await db.generationJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({
      status: 'FAILED',
      errorMessage: 'provider exploded',
      errorCode: 'PROVIDER_ERROR',
    })
  })

  it('已结束的任务：忽略，不改库', async () => {
    const job = await seedJob(me.id, { status: 'COMPLETED' })
    const res = await callback({
      runId: job.id,
      kind: 'result',
      ts: ts(),
      data: { error: 'late failure' },
    })
    expect(res.body.data).toMatchObject({ action: 'ignored-terminal' })
    expect(
      await db.generationJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({ status: 'COMPLETED', errorMessage: null })
  })

  it('没这个任务 404；不认识的 kind 400；签名不对 401 不改库', async () => {
    const job = await seedJob(me.id, { status: 'RUNNING' })
    expect(
      (await callback({ runId: 'missing', kind: 'ping', ts: ts() })).status,
    ).toBe(404)
    expect(
      (await callback({ runId: job.id, kind: 'nope', ts: ts() })).status,
    ).toBe(400)
    expect(
      (
        await callback(
          { runId: job.id, kind: 'result', ts: ts(), data: { error: 'x' } },
          { secret: 'wrong-secret' },
        )
      ).status,
    ).toBe(401)
    expect(
      (await db.generationJob.findUniqueOrThrow({ where: { id: job.id } }))
        .status,
    ).toBe('RUNNING')
  })
})

const cronRequest = (path: string, token?: string) =>
  new Request(`http://localhost:3000${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })

describe('GET /api/internal/execution/reconcile（真库）', () => {
  const reconcile = (token?: string) =>
    RECONCILE(cronRequest('/api/internal/execution/reconcile', token))

  it('跑了超过一小时还在 RUNNING 的任务收成失败；新的不动', async () => {
    const stale = await seedJob(me.id, {
      status: 'RUNNING',
      startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    })
    const fresh = await seedJob(me.id, {
      status: 'RUNNING',
      startedAt: new Date(),
    })

    const res = await read<{ staleJobsReaped: number }>(await reconcile(CRON))
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ staleJobsReaped: 1 })
    expect(
      (await db.generationJob.findUniqueOrThrow({ where: { id: stale.id } }))
        .status,
    ).toBe('FAILED')
    expect(
      (await db.generationJob.findUniqueOrThrow({ where: { id: fresh.id } }))
        .status,
    ).toBe('RUNNING')
  })

  it('token 不对 / 没给 401，不动库', async () => {
    const stale = await seedJob(me.id, {
      status: 'RUNNING',
      startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    })
    expect((await reconcile('wrong')).status).toBe(401)
    expect((await reconcile()).status).toBe(401)
    expect(
      (await db.generationJob.findUniqueOrThrow({ where: { id: stale.id } }))
        .status,
    ).toBe('RUNNING')
  })
})

describe('GET /api/internal/execution/sweep（真库）', () => {
  it('每日清理：没人取的搜索来源清掉，卡死的任务不归它管', async () => {
    const left = await seedJob(me.id, {
      status: 'COMPLETED',
      externalRequestId: JSON.stringify({
        outputType: 'IMAGE',
        searchGrounding: { status: 'empty', sources: [] },
      }),
      updatedAt: new Date(Date.now() - 60 * 60 * 1000),
    })
    const stale = await seedJob(me.id, {
      status: 'RUNNING',
      startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    })

    const res = await read<Record<string, unknown>>(
      await SWEEP(cronRequest('/api/internal/execution/sweep', CRON)),
    )

    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({
      executionWorkRemains: true,
      assistantTurnRecordsPruned: 0,
      // 没有注销过的账号：清理照跑，一个都不动。
      closedAccounts: { purged: 0, failed: 0, remaining: 0 },
      undeliveredSearchGroundingCleared: 1,
    })
    const jobOf = (id: string) =>
      db.generationJob.findUniqueOrThrow({ where: { id } })
    expect((await jobOf(left.id)).externalRequestId).toBe(
      JSON.stringify({ outputType: 'IMAGE' }),
    )
    expect((await jobOf(stale.id)).status).toBe('RUNNING')
  })

  it('token 不对 / 没给 401', async () => {
    const sweep = (token?: string) =>
      SWEEP(cronRequest('/api/internal/execution/sweep', token))
    expect((await sweep('wrong')).status).toBe(401)
    expect((await sweep()).status).toBe(401)
  })
})

describe('没有生成任务时对账不连库', () => {
  const STARTED_LONG_AGO = new Date(Date.now() - 2 * 60 * 60 * 1000)

  beforeEach(() => {
    redis.store.clear()
    redis.down = false
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
  })
  afterEach(() => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
  })

  const reconcile = async () =>
    (
      await read<Record<string, unknown>>(
        await RECONCILE(cronRequest('/api/internal/execution/reconcile', CRON)),
      )
    ).body.data
  const seedStuck = () =>
    seedJob(me.id, { status: 'RUNNING', startedAt: STARTED_LONG_AGO })
  const statusOf = async (id: string) =>
    (await db.generationJob.findUniqueOrThrow({ where: { id } })).status
  const isMarked = () => hadRecentGenerationActivity()

  it('没有标记：跳过，库里不动，心跳照记', async () => {
    const stuck = await seedStuck()

    expect(await reconcile()).toEqual({ skipped: true })

    expect(await statusOf(stuck.id)).toBe('RUNNING')
    expect(
      redis.store.get(
        `${CRON_HEARTBEAT.KEY_PREFIX}:${CRON_JOBS.EXECUTION_RECONCILE}`,
      ),
    ).toMatchObject({ ok: true })
  })

  it('建过任务就有标记：照常对账', async () => {
    await createGenerationJob({
      userId: me.id,
      adapterType: AI_ADAPTER_TYPES.OPENAI,
      provider: 'openai',
      modelId: 'any-model',
    })
    const stuck = await seedStuck()

    expect(await reconcile()).toMatchObject({ staleJobsReaped: 1 })
    expect(await statusOf(stuck.id)).toBe('FAILED')
  })

  it('Redis 读不到：照常对账', async () => {
    const stuck = await seedStuck()
    redis.down = true

    expect(await reconcile()).toMatchObject({ staleJobsReaped: 1 })
    expect(await statusOf(stuck.id)).toBe('FAILED')
  })

  it.each([
    ['还有在跑的任务', 'RUNNING', true],
    ['都收完了', 'COMPLETED', false],
    ['只剩没有哪一步会收的旧排队任务', 'QUEUED', false],
  ] as const)('对完账：%s → 续标记 %s：%s', async (_, status, renewed) => {
    await seedJob(me.id, { status, startedAt: new Date() })

    await reconcileExecutions()

    expect(await isMarked()).toBe(renewed)
  })

  it('任务完成、预览图还欠着 → 也续上标记', async () => {
    const job = await seedJob(me.id, { status: 'COMPLETED' })
    await db.executionOutbox.create({
      data: {
        generationJobId: job.id,
        kind: EXECUTION_OUTBOX_KINDS.IMAGE_PREVIEW_DERIVATIVES,
        status: 'PROCESSING',
        leaseExpiresAt: new Date(Date.now() + 60_000),
        payload: {},
      },
    })

    await reconcileExecutions()

    expect(await isMarked()).toBe(true)
  })

  it('标记丢了：每日清理发现还有活就补上，下一趟对账接手', async () => {
    const stuck = await seedStuck()

    await SWEEP(cronRequest('/api/internal/execution/sweep', CRON))

    expect(await reconcile()).toMatchObject({ staleJobsReaped: 1 })
    expect(await statusOf(stuck.id)).toBe('FAILED')
  })
})
