import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExecutionEnv, WorkerVideoRunContext } from '../../index'
import { buildQueueMediaDriver, getQueueDriver } from '../queue-drivers'
import fixtures from './contract-fixtures.json'
import { pollSandAiQueue, submitSandAiQueue } from './video'
import {
  SAND_AI_MIN_POLL_INTERVAL_MS,
  mapSandAiStatus,
} from './video-request-builder'

const queue = {
  requestId: fixtures.submit.id,
  statusUrl: `https://api.sand.ai/compatible/ark/api/v3/contents/generations/tasks/${fixtures.submit.id}`,
  responseUrl: `https://api.sand.ai/compatible/ark/api/v3/contents/generations/tasks/${fixtures.submit.id}`,
}

function makeContext(
  overrides: Partial<WorkerVideoRunContext> = {},
): WorkerVideoRunContext {
  return {
    runId: 'run-magi2-1',
    workflowId: 'FAL_QUEUE',
    outputType: 'VIDEO',
    providerId: 'sand_ai',
    apiKeyId: 'key-sand-1',
    callbackUrl: 'https://app.example.com/api/internal/execution/callback',
    resolveKeyUrl: 'https://app.example.com/api/internal/execution/resolve-key',
    timeoutMs: 900_000,
    maxAttempts: 90,
    pollIntervalMs: 10_000,
    providerInput: {
      prompt:
        'A quiet rainstorm over neon streets. Audio: rain and soft thunder.',
      modelId: 'magi-2',
      externalModelId: 'magi-2',
      aspectRatio: '16:9',
      duration: 5,
      resolution: '1080p',
      generateAudio: true,
      width: 1920,
      height: 1080,
    },
    ...overrides,
  }
}

function makeEnv(): ExecutionEnv {
  return {
    INTERNAL_CALLBACK_SECRET: 'test-secret',
    R2_PUBLIC_URL: 'https://cdn.example.com',
  } as unknown as ExecutionEnv
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Sand AI (MAGI-2) worker contract', () => {
  it('maps all documented Ark-compatible task statuses', () => {
    expect(fixtures.taskStatuses.map(mapSandAiStatus)).toEqual([
      'IN_QUEUE',
      'IN_PROGRESS',
      'COMPLETED',
      'FAILED',
      'FAILED',
      'FAILED',
    ])
  })

  it('submits without watermark, reports providerJobId, and returns task URLs', async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        void _init
        const url = String(input)
        if (url.endsWith('/contents/generations/tasks')) {
          return Response.json(fixtures.submit)
        }
        return Response.json({ ok: true })
      },
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await submitSandAiQueue(makeContext(), 'sand-key', makeEnv())

    expect(result).toEqual(queue)
    const submitCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/contents/generations/tasks'),
    )
    expect(submitCall).toBeDefined()
    const sentBody = JSON.parse(String(submitCall?.[1]?.body)) as Record<
      string,
      unknown
    >
    expect(sentBody.model).toBe('magi-2')
    expect(sentBody.resolution).toBe('1080p')
    expect('watermark' in sentBody).toBe(false)
    expect('return_last_frame' in sentBody).toBe(false)
  })

  it('surfaces HTTP 402 as provider_insufficient_balance and 429 as provider_rate_limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'insufficient_balance',
                message: 'Top up balance',
              },
            }),
            { status: 402 },
          ),
      ),
    )

    await expect(
      submitSandAiQueue(makeContext(), 'sand-key', makeEnv()),
    ).rejects.toMatchObject({
      errorCode: 'provider_insufficient_balance',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'RateLimitExceeded',
                message: 'Too many requests',
              },
            }),
            { status: 429 },
          ),
      ),
    )

    await expect(
      pollSandAiQueue(queue, 'sand-key', 'sand_ai'),
    ).rejects.toMatchObject({
      errorCode: 'provider_rate_limit',
    })
  })

  it('reads video_url and seed on succeeded poll', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(fixtures.pollSucceeded)),
    )

    expect(await pollSandAiQueue(queue, 'sand-key', 'sand_ai')).toMatchObject({
      status: 'COMPLETED',
      artifactUrl: fixtures.pollSucceeded.content.video_url,
      seed: 123456789,
    })
  })

  it('maps sensitive-content failures to content_filtered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(fixtures.pollFailedSensitive)),
    )

    expect(await pollSandAiQueue(queue, 'sand-key', 'sand_ai')).toMatchObject({
      status: 'FAILED',
      error: fixtures.pollFailedSensitive.error.message,
      errorCode: 'content_filtered',
    })
  })

  it('enforces >=10s poll spacing in buildQueueMediaDriver and wires queued cancel', () => {
    const driver = getQueueDriver('sand_ai')
    expect(driver.cancel).toBeDefined()

    // Even if a caller passes 3000ms, readPoll floors nextDelayMs to 10_000ms.
    const multiStep = buildQueueMediaDriver(
      makeContext({ pollIntervalMs: 3_000 }),
    )
    expect(
      multiStep.readPoll(
        { status: 'IN_PROGRESS' },
        queue,
        makeContext({ pollIntervalMs: 3_000 }),
      ),
    ).toEqual({
      state: 'pending',
      nextDelayMs: SAND_AI_MIN_POLL_INTERVAL_MS,
    })
  })
})
