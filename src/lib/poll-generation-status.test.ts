// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GENERATION_POLL } from '@/constants/config'
import { subscribeGenerationStatus } from '@/lib/generation-status-signal'
import {
  pollGenerationStatus,
  pollUnattended,
  type GenerationStatusProbeResponse,
} from '@/lib/poll-generation-status'
import type { GenerationRecord } from '@/types'

const GENERATION: GenerationRecord = {
  id: 'generation-1',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  outputType: 'IMAGE',
  status: 'COMPLETED',
  url: 'https://cdn.test/result.png',
  storageKey: 'generations/result.png',
  mimeType: 'image/png',
  width: 1024,
  height: 1024,
  prompt: 'a prompt',
  model: 'gemini-3.1-flash-image-preview',
  provider: 'Gemini',
  requestCount: 1,
  isPublic: false,
  isPromptPublic: false,
}

const CONFIG = {
  maxAttempts: 5,
  intervalMs: 2000,
  fallbackError: 'fallback error',
}

function completed(): GenerationStatusProbeResponse {
  return {
    success: true,
    data: { status: 'COMPLETED', generation: GENERATION },
  }
}

function inProgress(): GenerationStatusProbeResponse {
  return { success: true, data: { status: 'IN_PROGRESS' } }
}

/** 切到后台 / 切回来。 */
function setPageHidden(hidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('pollGenerationStatus', () => {
  it('returns completed with the generation on COMPLETED', async () => {
    const probe = vi.fn().mockResolvedValue(completed())

    const outcome = await pollGenerationStatus('job-1', probe, CONFIG)

    expect(outcome).toEqual({ status: 'completed', generation: GENERATION })
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('先搜再画：完成时把交回的来源一起带出来', async () => {
    const searchGrounding = {
      status: 'empty' as const,
      sources: [],
      suggestionsHtml: '<a>s</a>',
    }
    const probe = vi.fn(async () => ({
      success: true,
      data: {
        status: 'COMPLETED' as const,
        generation: GENERATION,
        searchGrounding,
      },
    }))

    await expect(pollGenerationStatus('job-1', probe, CONFIG)).resolves.toEqual(
      { status: 'completed', generation: GENERATION, searchGrounding },
    )
  })

  it('surfaces FAILED error fields, falling back when the message is absent', async () => {
    const probe = vi.fn().mockResolvedValue({
      success: true,
      data: {
        status: 'FAILED',
        error: 'provider blocked the prompt',
        errorCode: 'content_filtered',
        i18nKey: 'errors.provider.contentFiltered',
      },
    } satisfies GenerationStatusProbeResponse)

    const outcome = await pollGenerationStatus('job-1', probe, CONFIG)

    expect(outcome).toEqual({
      status: 'failed',
      error: 'provider blocked the prompt',
      errorCode: 'content_filtered',
      i18nKey: 'errors.provider.contentFiltered',
    })
  })

  it('returns pending after the attempt budget is exhausted while still running', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue(inProgress())

    const promise = pollGenerationStatus('job-1', probe, CONFIG)
    await vi.runAllTimersAsync()
    const outcome = await promise

    expect(outcome).toEqual({ status: 'pending' })
    expect(probe).toHaveBeenCalledTimes(CONFIG.maxAttempts)
  })

  it('retries transient failures and resolves once a later probe succeeds', async () => {
    vi.useFakeTimers()
    const probe = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({
        success: false,
      } as GenerationStatusProbeResponse)
      .mockResolvedValueOnce(completed())

    const promise = pollGenerationStatus('job-1', probe, CONFIG)
    await vi.runAllTimersAsync()
    const outcome = await promise

    expect(outcome).toEqual({ status: 'completed', generation: GENERATION })
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it('gives up to pending after too many consecutive transient failures', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockRejectedValue(new Error('status endpoint down'))

    const promise = pollGenerationStatus('job-1', probe, {
      ...CONFIG,
      // Budget well above the tolerance so the tolerance is what bails us out.
      maxAttempts: 100,
    })
    await vi.runAllTimersAsync()
    const outcome = await promise

    expect(outcome).toEqual({ status: 'pending' })
    expect(probe).toHaveBeenCalledTimes(GENERATION_POLL.TRANSIENT_TOLERANCE)
  })

  it('resets the transient counter after a successful read', async () => {
    vi.useFakeTimers()
    // transient, transient, IN_PROGRESS (resets), transient, transient, done —
    // never hits TRANSIENT_TOLERANCE consecutive, so it must NOT bail early.
    const probe = vi
      .fn()
      .mockRejectedValueOnce(new Error('blip'))
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(inProgress())
      .mockRejectedValueOnce(new Error('blip'))
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(completed())

    const promise = pollGenerationStatus('job-1', probe, {
      ...CONFIG,
      maxAttempts: 100,
    })
    await vi.runAllTimersAsync()
    const outcome = await promise

    expect(outcome).toEqual({ status: 'completed', generation: GENERATION })
    expect(probe).toHaveBeenCalledTimes(6)
  })
})

it('stops polling immediately when the server confirms cancellation', async () => {
  const probe = vi
    .fn()
    .mockResolvedValue({ success: true, data: { status: 'CANCELLED' } })
  expect(await pollGenerationStatus('job', probe, CONFIG)).toMatchObject({
    status: 'failed',
    cancelled: true,
  })
  expect(probe).toHaveBeenCalledTimes(1)
})

describe('问得太勤、问不到、没人在看', () => {
  const LONG = { ...CONFIG, maxAttempts: 330 }

  it('429 只是晚点再问：不算失败，也不会把在跑的任务交出去', async () => {
    vi.useFakeTimers()
    const limited: GenerationStatusProbeResponse = {
      success: false,
      error: 'Too many requests. Please wait a moment.',
      errorCode: 'RATE_LIMIT_EXCEEDED',
    }
    const probe = vi.fn().mockResolvedValue(limited)
    const promise = pollGenerationStatus('job-1', probe, LONG)

    const rounds = GENERATION_POLL.TRANSIENT_TOLERANCE + 2
    await vi.advanceTimersByTimeAsync(
      GENERATION_POLL.RATE_LIMITED_WAIT_MS * rounds,
    )
    expect(probe).toHaveBeenCalledTimes(rounds + 1)

    probe.mockResolvedValue(completed())
    await vi.advanceTimersByTimeAsync(GENERATION_POLL.RATE_LIMITED_WAIT_MS)
    await expect(promise).resolves.toMatchObject({ status: 'completed' })
  })

  it('任务跑得越久问得越疏', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const askedAt: number[] = []
    const probe = vi.fn(async () => {
      askedAt.push(Date.now() - start)
      return inProgress()
    })
    void pollGenerationStatus('job-1', probe, LONG)
    await vi.advanceTimersByTimeAsync(100_000)

    const gapsBetween = (from: number, to: number) =>
      new Set(
        askedAt.flatMap((at, index) =>
          index > 0 && askedAt[index - 1] >= from && at <= to
            ? [at - askedAt[index - 1]]
            : [],
        ),
      )
    expect(gapsBetween(0, 20_000)).toEqual(new Set([2_000]))
    expect(gapsBetween(20_000, 60_000)).toEqual(new Set([4_000]))
    expect(gapsBetween(60_000, 100_000)).toEqual(new Set([8_000]))
  })

  it('接着问一个跑了很久的任务：第一下马上问，之后直接按慢的来', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue(inProgress())
    void pollGenerationStatus('job-1', probe, {
      ...LONG,
      startedAt: Date.now() - 5 * 60_000,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(GENERATION_POLL.SLOW_INTERVAL_MS - 1)
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('切到后台就不问了，切回来立刻问', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue(inProgress())
    const promise = pollGenerationStatus('job-1', probe, CONFIG)
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)

    setPageHidden(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(probe).toHaveBeenCalledTimes(1)

    probe.mockResolvedValue(completed())
    setPageHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    // 等待窗口早过了，仍要先问到准信再说。
    await expect(promise).resolves.toMatchObject({ status: 'completed' })
  })

  it('后面还排着活的等待：切到后台照常问', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue(inProgress())
    void pollGenerationStatus('job-1', probe, {
      ...CONFIG,
      askWhileHidden: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)

    setPageHidden(true)
    await vi.advanceTimersByTimeAsync(CONFIG.intervalMs)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('开着「完成时通知」的人切走后照样问，只是更疏', async () => {
    vi.useFakeTimers()
    const unsubscribe = subscribeGenerationStatus(() => undefined)
    const probe = vi.fn().mockResolvedValue(inProgress())
    void pollGenerationStatus('job-1', probe, LONG)
    await vi.advanceTimersByTimeAsync(0)

    setPageHidden(true)
    await vi.advanceTimersByTimeAsync(
      GENERATION_POLL.UNATTENDED_INTERVAL_MS - 1,
    )
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(probe).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('服务端一直说没有这个任务：是失败，⛔ 不让卡片永远转', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue({
      success: false,
      error: 'Image generation job not found',
      errorCode: 'JOB_NOT_FOUND',
    } satisfies GenerationStatusProbeResponse)
    const promise = pollGenerationStatus('job-1', probe, LONG)
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toMatchObject({
      status: 'failed',
      errorCode: 'JOB_NOT_FOUND',
    })
  })

  it('没人看的那一段也一样：服务端说没有这个任务，问几次就认', async () => {
    vi.useFakeTimers()
    const probe = vi.fn().mockResolvedValue({
      success: false,
      error: 'Image generation job not found',
      errorCode: 'JOB_NOT_FOUND',
    } satisfies GenerationStatusProbeResponse)
    const promise = pollUnattended('job-1', probe, {})
    await vi.advanceTimersByTimeAsync(
      GENERATION_POLL.UNATTENDED_INTERVAL_MS +
        GENERATION_POLL.TRANSIENT_TOLERANCE * GENERATION_POLL.BACKOFF_MAX_MS,
    )
    await expect(promise).resolves.toMatchObject({
      status: 'failed',
      errorCode: 'JOB_NOT_FOUND',
    })
    expect(probe).toHaveBeenCalledTimes(GENERATION_POLL.TRANSIENT_TOLERANCE)
  })

  it('中止后马上停，不再问', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const probe = vi.fn().mockResolvedValue(inProgress())
    const promise = pollGenerationStatus('job-1', probe, {
      ...LONG,
      signal: controller.signal,
    })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await expect(promise).resolves.toEqual({ status: 'pending' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probe).toHaveBeenCalledTimes(1)
  })
})
