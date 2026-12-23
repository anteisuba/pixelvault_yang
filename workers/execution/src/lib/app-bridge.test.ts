import { afterEach, describe, expect, it, vi } from 'vitest'

import { reportRunOutcome, resolveRunApiKey } from './app-bridge'
import {
  WORKER_GENERATION_ERROR_CODES,
  WorkerProviderError,
} from './provider-error'

afterEach(() => {
  vi.unstubAllGlobals()
})

const ENV = { INTERNAL_CALLBACK_SECRET: 'secret-1' }
const EVENT = {
  payload: { runId: 'run-1', callbackUrl: 'https://cb.example.com' },
  instanceId: 'instance-1',
}

function makeStep() {
  return {
    do: vi.fn(
      async (_name: string, _config: unknown, callback: () => unknown) =>
        callback(),
    ),
    sleep: vi.fn(async () => {}),
  }
}

/** 应用那头：一律回这个状态码。交回收到的回调正文。 */
function stubApp(status: number) {
  const bodies: Array<{ kind: string; data: Record<string, unknown> }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      bodies.push(JSON.parse(String(init.body)))
      return new Response(null, { status })
    }),
  )
  return bodies
}

const run = (
  step: ReturnType<typeof makeStep>,
  generate: () => Promise<object | null>,
) => reportRunOutcome(ENV, step as never, EVENT, generate)

const stepNames = (step: ReturnType<typeof makeStep>) =>
  step.do.mock.calls.map(([name]) => name)

describe('reportRunOutcome', () => {
  it('出好了：送结果', async () => {
    const bodies = stubApp(200)
    const step = makeStep()

    await expect(
      run(step, async () => ({ imageR2Key: 'a.png' })),
    ).resolves.toEqual({ status: 'COMPLETED', runId: 'run-1' })
    expect(stepNames(step)).toEqual(['callback-result'])
    expect(bodies).toEqual([
      expect.objectContaining({
        kind: 'result',
        data: { imageR2Key: 'a.png' },
      }),
    ])
  })

  it('结果送不到：交给引擎接着送，⛔ 改报失败', async () => {
    const bodies = stubApp(503)
    const step = makeStep()

    await expect(
      run(step, async () => ({ imageR2Key: 'a.png' })),
    ).rejects.toThrow('Callback failed with status 503')
    expect(stepNames(step)).toEqual(['callback-result'])
    expect(bodies).toHaveLength(1)
  })

  it('生成失败：报失败，带上原因码', async () => {
    const bodies = stubApp(200)
    const step = makeStep()

    await expect(
      run(step, async () => {
        throw new WorkerProviderError({
          message: 'rate limited',
          provider: 'fal',
          phase: 'submit',
          errorCode: WORKER_GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT,
        })
      }),
    ).resolves.toEqual({ status: 'FAILED', runId: 'run-1' })
    expect(stepNames(step)).toEqual(['callback-failure'])
    expect(bodies[0]!.data).toMatchObject({
      error: 'rate limited',
      errorCode: 'provider_rate_limit',
      providerMetadata: { workflowInstanceId: 'instance-1' },
    })
  })

  it('已取消：什么都不报', async () => {
    const bodies = stubApp(200)
    const step = makeStep()

    await expect(run(step, async () => null)).resolves.toEqual({
      status: 'CANCELLED',
      runId: 'run-1',
    })
    expect(stepNames(step)).toEqual([])
    expect(bodies).toEqual([])
  })

  it('两种回调都慢慢重送几个小时', async () => {
    stubApp(200)
    const step = makeStep()
    await run(step, async () => ({}))
    await run(step, async () => {
      throw new Error('boom')
    })

    expect(step.do.mock.calls.map(([, config]) => config)).toEqual([
      { retries: { limit: 10, delay: '15 seconds', backoff: 'exponential' } },
      { retries: { limit: 10, delay: '15 seconds', backoff: 'exponential' } },
    ])
  })
})

describe('resolveRunApiKey', () => {
  const resolve = (useSystemKey: boolean) =>
    resolveRunApiKey(ENV, {
      runId: 'run-1',
      resolveKeyUrl: 'https://app.example.com/resolve-key',
      providerId: 'openai',
      apiKeyId: useSystemKey ? null : 'key-1',
      useSystemKey,
    })

  it.each([
    [false, WORKER_GENERATION_ERROR_CODES.INVALID_API_KEY],
    [true, WORKER_GENERATION_ERROR_CODES.MODEL_UNAVAILABLE],
  ])('应用不给 key（平台 key：%s）→ 带上原因码', async (system, errorCode) => {
    stubApp(403)

    await expect(resolve(system)).rejects.toMatchObject({
      name: 'WorkerProviderError',
      errorCode,
    })
  })

  it('应用一时出错 → 普通错误，交给引擎重试', async () => {
    stubApp(503)

    const error = await resolve(false).catch((caught: unknown) => caught)

    expect(error).not.toBeInstanceOf(WorkerProviderError)
    expect(error).toMatchObject({
      message: 'Resolve key failed with status 503',
    })
  })
})
