// @vitest-environment jsdom
import { AI_MODELS } from '@/constants/models/enum'
import { createElement, type ComponentProps, type ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

import {
  AUDIO_GENERATION,
  GENERATION_POLL,
  IMAGE_GENERATION,
  PLATFORM_GENERATION_GUARD,
  VIDEO_GENERATION,
} from '@/constants/config'
import { FAKE_GENERATION } from '@/test/api-helpers'
import type { GenerationRecord } from '@/types'

// ─── Mock dependencies ───────────────────────────────────────────

const mockSearchParams = new URLSearchParams()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}))

// The hook routes "view in gallery" toast actions through the locale-aware
// router; next-intl's createNavigation can't resolve in jsdom, so stub it.
const router = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('@/i18n/navigation', () => ({ useRouter: () => router }))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/api-client', () => ({
  studioGenerateAPI: vi.fn(),
  checkImageGenerationStatusAPI: vi.fn(),
  submitVideoAPI: vi.fn(),
  checkVideoStatusAPI: vi.fn(),
  generateAudioAPI: vi.fn(),
  checkAudioStatusAPI: vi.fn(),
  studioSelectWinnerAPI: vi.fn(),
  cancelGenerationsAPI: vi.fn(),
}))

// LoraStackProvider now calls useAuth() to scope its localStorage slot
// per signed-in user. The test wrapper doesn't mount ClerkProvider, so
// stub useAuth into a stable signed-in state for these tests.
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, userId: 'user_test_unified_generate' }),
}))

import { AppProviders, message } from '@/test/app-harness'
import {
  useUnifiedGenerate,
  type UnifiedGenerateInput,
} from '@/hooks/use-unified-generate'
import {
  toOperatorResultRun,
  toOperatorRunResults,
} from '@/lib/studio-operator-result-run'
import { generationMemoryKey } from '@/lib/generation-run-memory'
import { subscribeStudioResultDetail } from '@/lib/studio-result-detail'
import { LoraStackProvider } from '@/features/lora/hooks'
import {
  checkImageGenerationStatusAPI,
  studioGenerateAPI,
  generateAudioAPI,
  checkAudioStatusAPI,
  submitVideoAPI,
  checkVideoStatusAPI,
  cancelGenerationsAPI,
} from '@/lib/api-client'
import { toast } from 'sonner'

const mockStudioGenerate = vi.mocked(studioGenerateAPI)
const mockCheckImageStatus = vi.mocked(checkImageGenerationStatusAPI)
const mockGenerateAudio = vi.mocked(generateAudioAPI)
const mockCheckAudioStatus = vi.mocked(checkAudioStatusAPI)
const mockSubmitVideo = vi.mocked(submitVideoAPI)
const mockCheckVideoStatus = vi.mocked(checkVideoStatusAPI)
const mockCancelGenerations = vi.mocked(cancelGenerationsAPI)

// 真 next-intl + 整份英文文案：错误怎么翻译走真 `api-error-message`。
function wrapper({ children }: { children: ReactNode }) {
  const props = { locale: 'en' } as ComponentProps<typeof AppProviders>
  return createElement(
    AppProviders,
    props,
    createElement(LoraStackProvider, null, children),
  )
}

// 真错误词表认出的那几句（服务商原话认得出就给对应那句；认不出的转述原话）。
const OVERLOADED = message('Errors.generation.provider_overloaded', 'en')
const UNKNOWN_FAILURE = message('Errors.generation.unknown', 'en')
const PROVIDER_SAID_UNSAFE = message(
  'Errors.generation.unknownWithDetail',
  'en',
).replace('{detail}', 'Provider reported unsafe input')

// ─── Fixtures ─────────────────────────────────────────────────────

const IMAGE_INPUT = {
  modelId: 'gemini-3.1-flash-image',
  freePrompt: 'a red circle',
  aspectRatio: '1:1' as const,
}

const AUDIO_INPUT = {
  modelId: 'fish-audio-s2-pro',
  freePrompt: 'Hello world',
}

const VIDEO_INPUT = {
  modelId: 'seedance-2.0-fast',
  prompt: 'a cat leaps off the sill',
  aspectRatio: '16:9' as const,
  duration: 5,
}

const SUCCESS_IMAGE_SUBMIT_RESPONSE = {
  success: true as const,
  data: { jobId: 'job-image-123', requestId: 'request-image-123' },
}

const ERROR_RESPONSE = {
  success: false as const,
  error: 'Provider unavailable',
  data: undefined,
}

// ─── Tests ────────────────────────────────────────────────────────

describe('useUnifiedGenerate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    window.localStorage.clear()
    mockSearchParams.forEach((_, key) => mockSearchParams.delete(key))
    // Stub crypto.randomUUID for deterministic test runs
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(
      '00000000-0000-0000-0000-000000000000',
    )
    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-image-123',
        status: 'COMPLETED',
        generation: FAKE_GENERATION,
      },
    })
    mockCancelGenerations.mockResolvedValue({
      success: true,
      data: { cancelled: [], alreadyFinished: [], notFound: [] },
    })
  })

  it.each<{ name: string; input: UnifiedGenerateInput; total: number }>([
    { name: 'image', input: { mode: 'image', image: IMAGE_INPUT }, total: 1 },
    {
      name: 'image variants',
      input: { mode: 'image', image: IMAGE_INPUT, variantCount: 2 },
      total: 2,
    },
    {
      name: 'image matrix',
      input: {
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 2,
        compareModels: [
          { modelId: IMAGE_INPUT.modelId },
          { modelId: 'gpt-image-2' },
        ],
      },
      total: 4,
    },
    { name: 'audio', input: { mode: 'audio', audio: AUDIO_INPUT }, total: 1 },
    {
      name: 'audio variants',
      input: { mode: 'audio', audio: { ...AUDIO_INPUT, variantCount: 2 } },
      total: 2,
    },
  ])('$name 提交失败仍保留每个结果项的原对话身份', async ({ input, total }) => {
    mockStudioGenerate.mockResolvedValue(ERROR_RESPONSE)
    mockGenerateAudio.mockResolvedValue(ERROR_RESPONSE)
    const owner = {
      threadScope: `user-a:${input.mode}`,
      localThreadId: 'thread-submitting',
      pendingResultId: 'pending-submitting',
    }
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      await result.current.generate({ ...input, operatorResultOwner: owner })
    })
    const items = result.current.activeRun?.items ?? []
    expect(items).toHaveLength(total)
    expect(
      items.every(
        (item) =>
          item.status === 'failed' && item.operatorResultOwner === owner,
      ),
    ).toBe(true)
    const calls =
      input.mode === 'image'
        ? mockStudioGenerate.mock.calls
        : mockGenerateAudio.mock.calls
    expect(calls).toHaveLength(total)
    expect(
      calls.every(([payload]) => !('operatorResultOwner' in payload)),
    ).toBe(true)
  })

  it('starts in idle state', () => {
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    expect(result.current.isGenerating).toBe(false)
    expect(result.current.stage).toBe('idle')
    expect(result.current.error).toBeNull()
    expect(result.current.lastGeneration).toBeNull()
    expect(result.current.activeRun).toBeNull()
  })

  it('generates image in single mode and returns generation', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })

    const gen = await generationPromise!
    expect(gen).toEqual(expect.objectContaining({ id: FAKE_GENERATION.id }))
    expect(result.current.lastGeneration?.id).toBe(FAKE_GENERATION.id)
    expect(result.current.isGenerating).toBe(false)
    expect(result.current.error).toBeNull()
    expect(mockStudioGenerate).toHaveBeenCalledWith(IMAGE_INPUT)
    // 出图就是结果原地出现（加载态 A，owner 2026-09-27 取代审查 D1 的完成提示）：
    // ⛔ 再弹一条成功 toast。
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('融合走了助手：⛔ 不弹这句', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 2,
      })
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!

    expect(toast.info).not.toHaveBeenCalledWith(
      'recipeFusionNoAssistantKey',
      expect.anything(),
    )
  })

  it('routes variantCount > 1 to N independent seeded requests', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 4,
      })
      await Promise.resolve()
    })

    // There is no "N images per request" path at any provider we call, so the
    // count must fan out into N submissions, each carrying its own seed.
    expect(mockStudioGenerate).toHaveBeenCalledTimes(4)
    const seeds = mockStudioGenerate.mock.calls.map(([arg]) => arg.seed)
    expect(new Set(seeds).size).toBe(4)
    for (const [arg] of mockStudioGenerate.mock.calls) {
      expect(arg).toEqual(
        expect.objectContaining({ ...IMAGE_INPUT, runGroupType: 'variant' }),
      )
    }
    expect(result.current.activeRun?.mode).toBe('variant')
    expect(result.current.activeRun?.items).toHaveLength(4)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!
  })

  /**
   * 加载态 A「失败就地说」：图墙里失败的那一格原地再来一次，用**它自己**当初那份
   * 请求重放（同一个 seed、同一个批次位置），别的格子不动，也 ⛔ 把整轮拉回生成中。
   */
  it('图墙失败的一格原地重试：原样重放它那份请求，成了长在原处，别的格子不动', async () => {
    vi.useFakeTimers()
    let uuid = 0
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () =>
        `00000000-0000-0000-0000-${String(++uuid).padStart(12, '0')}` as ReturnType<
          typeof crypto.randomUUID
        >,
    )
    mockStudioGenerate
      .mockResolvedValueOnce(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      .mockResolvedValueOnce(ERROR_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 2,
      })
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await act(async () => {
      await generationPromise!
    })

    const [done, failed] = result.current.activeRun!.items
    expect(done.status).toBe('completed')
    expect(failed.status).toBe('failed')
    const originalRequest = mockStudioGenerate.mock.calls[1][0]

    mockStudioGenerate.mockResolvedValueOnce({
      success: true,
      data: { jobId: 'job-image-retry', requestId: 'request-image-retry' },
    })
    let retryPromise: Promise<void>
    await act(async () => {
      retryPromise = result.current.retryRunItem(failed.id)
      await Promise.resolve()
    })
    expect(mockStudioGenerate).toHaveBeenCalledTimes(3)
    expect(mockStudioGenerate.mock.calls[2][0]).toEqual(originalRequest)
    const retrying = result.current.activeRun!.items[1]
    expect(retrying.status).toBe('generating')
    expect(retrying.startedAt).toEqual(expect.any(Number))
    expect(result.current.isGenerating).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await act(async () => {
      await retryPromise!
    })
    const [still, retried] = result.current.activeRun!.items
    expect(still).toEqual(done)
    expect(retried.status).toBe('completed')
  })

  it('only sends character layout to V5 in a mixed-model run', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
    const novelAiLayout = {
      positioning: 'manual' as const,
      characters: [
        { prompt: 'girl', negativePrompt: 'hat', position: { x: 0.2, y: 0.5 } },
      ],
    }
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: { ...IMAGE_INPUT, advancedParams: { novelAiLayout } },
        compareModels: [
          { modelId: 'model-a' },
          { modelId: AI_MODELS.NOVELAI_V5_FULL },
        ],
      })
      await Promise.resolve()
    })
    const calls = mockStudioGenerate.mock.calls.map(([arg]) => arg)
    expect(calls[0].advancedParams?.novelAiLayout).toBeUndefined()
    expect(calls[1].advancedParams?.novelAiLayout).toEqual(novelAiLayout)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!
  })

  it('多模型 × 多张 = 矩阵：每个模型各发 N 次，同模型的 seed 互不相同', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 2,
        compareModels: [
          { modelId: 'model-a', apiKeyId: 'key-a' },
          { modelId: 'model-b' },
        ],
      })
      await Promise.resolve()
    })

    // 2 模型 × 2 张 = 4 次请求。这正是拆掉 mode 二选一之前表达不了的那种组合。
    expect(mockStudioGenerate).toHaveBeenCalledTimes(4)
    const calls = mockStudioGenerate.mock.calls.map(([arg]) => arg)
    expect(calls.filter((c) => c.modelId === 'model-a')).toHaveLength(2)
    expect(calls.filter((c) => c.modelId === 'model-b')).toHaveLength(2)
    expect(new Set(calls.map((c) => c.seed)).size).toBe(4)
    expect(result.current.activeRun?.items).toHaveLength(4)
    expect(result.current.activeRun?.mode).toBe('compare')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!
  })

  it('多模型各一张时不发 seed —— 与单模型单张的请求保持同构', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 1,
        compareModels: [{ modelId: 'model-a' }, { modelId: 'model-b' }],
      })
      await Promise.resolve()
    })

    expect(mockStudioGenerate).toHaveBeenCalledTimes(2)
    for (const [arg] of mockStudioGenerate.mock.calls) {
      expect(arg).not.toHaveProperty('seed')
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!
  })

  it('keeps variantCount 1 on the plain single-image path', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
        variantCount: 1,
      })
      await Promise.resolve()
    })

    // ×1 must stay byte-identical to a no-count call — no seed, no run group
    // metadata — and keep the plain single-run tracking, not a variant grid.
    expect(mockStudioGenerate).toHaveBeenCalledTimes(1)
    expect(mockStudioGenerate).toHaveBeenCalledWith(IMAGE_INPUT)
    expect(result.current.activeRun?.mode).toBe('single')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!
  })

  it('dedupes concurrent single image generate calls', async () => {
    vi.useFakeTimers()
    let resolveGeneration!: (
      value: typeof SUCCESS_IMAGE_SUBMIT_RESPONSE,
    ) => void
    mockStudioGenerate.mockReturnValue(
      new Promise((resolve) => {
        resolveGeneration = resolve
      }),
    )

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let first!: Promise<GenerationRecord | null>
    let second!: Promise<GenerationRecord | null>

    await act(async () => {
      first = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      second = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      await Promise.resolve()
    })

    expect(mockStudioGenerate).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveGeneration(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
      await expect(first).resolves.toEqual(
        expect.objectContaining({ id: FAKE_GENERATION.id }),
      )
      await expect(second).resolves.toBeNull()
    })
  })

  it('sets error state when image generation fails', async () => {
    mockStudioGenerate.mockResolvedValue(ERROR_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let gen: unknown
    await act(async () => {
      gen = await result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
    })

    expect(gen).toBeNull()
    expect(result.current.error).toBe(OVERLOADED)
    expect(result.current.lastGeneration).toBeNull()
    expect(result.current.isGenerating).toBe(false)
  })

  it('creates activeRun with correct mode for single image', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!

    expect(result.current.activeRun).not.toBeNull()
    expect(result.current.activeRun?.mode).toBe('single')
    expect(result.current.activeRun?.items).toHaveLength(1)
    expect(result.current.activeRun?.items[0].status).toBe('completed')
  })

  it('超过等待窗口：先放开台面说「还在后台」，之后真出来了仍放回台上', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: { jobId: 'job-image-123', status: 'IN_PROGRESS' },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      void result.current.generate({ mode: 'image', image: IMAGE_INPUT })
      await vi.advanceTimersByTimeAsync(
        IMAGE_GENERATION.POLL_INTERVAL_MS * IMAGE_GENERATION.MAX_POLL_ATTEMPTS,
      )
    })
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(result.current.isGenerating).toBe(false)
    expect(result.current.activeRun?.items[0].status).toBe('generating')

    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-image-123',
        status: 'COMPLETED',
        generation: FAKE_GENERATION,
      },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GENERATION_POLL.UNATTENDED_INTERVAL_MS)
    })
    expect(result.current.activeRun?.items[0].status).toBe('completed')
    expect(result.current.lastGeneration?.id).toBe(FAKE_GENERATION.id)
    expect(result.current.error).toBeNull()
  })

  it('服务端一直不给结局：那一格最后落成失败，⛔ 不永远转', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: { jobId: 'job-image-123', status: 'IN_PROGRESS' },
    })
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      void result.current.generate({ mode: 'image', image: IMAGE_INPUT })
      await vi.advanceTimersByTimeAsync(
        IMAGE_GENERATION.POLL_INTERVAL_MS * IMAGE_GENERATION.MAX_POLL_ATTEMPTS +
          GENERATION_POLL.UNATTENDED_WINDOW_MS,
      )
    })
    expect(result.current.activeRun?.items[0].status).toBe('failed')
    expect(result.current.error).toBe(
      message('Errors.generation.callback_timeout', 'en'),
    )
  })

  it('单张出图轮询把服务端的阶段写进那一格：排队中 → 排上号后消掉', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-image-123',
        status: 'IN_QUEUE',
        executionStage: 'runnerQueued',
      },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      void result.current.generate({ mode: 'image', image: IMAGE_INPUT })
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    expect(result.current.activeRun?.items[0]).toMatchObject({
      status: 'generating',
      executionStage: 'runnerQueued',
    })

    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-image-123',
        status: 'IN_PROGRESS',
        executionStage: 'runnerRunning',
      },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    expect(result.current.activeRun?.items[0]).toMatchObject({
      executionStage: 'runnerRunning',
    })
  })

  it('does not report failure when polling times out but the job is still running', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
    // Job never reaches a terminal state within the poll window and the
    // authoritative check still sees it running — the worker may yet finish,
    // so this must NOT be surfaced as a failure.
    mockCheckImageStatus.mockResolvedValue({
      success: true,
      data: { jobId: 'job-image-123', status: 'IN_PROGRESS' },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null> | undefined
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        IMAGE_GENERATION.POLL_INTERVAL_MS *
          (IMAGE_GENERATION.MAX_POLL_ATTEMPTS + 1),
      )
    })

    await expect(generationPromise).resolves.toBeNull()
    expect(result.current.error).toBeNull()
    expect(result.current.activeRun?.items[0].status).not.toBe('failed')
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalled()
  })

  it('generates audio and returns generation', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-123',
      },
    })
    mockCheckAudioStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-123',
        status: 'COMPLETED',
        generation: FAKE_GENERATION,
      },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    const gen = await generationPromise!
    expect(gen).toEqual(expect.objectContaining({ id: FAKE_GENERATION.id }))
    expect(mockGenerateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'Hello world',
        modelId: 'fish-audio-s2-pro',
      }),
    )
  })

  it('forwards the voice cover by reference to generateAudioAPI', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: { jobId: 'job-audio-cover' },
    })
    mockCheckAudioStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-cover',
        status: 'COMPLETED',
        generation: FAKE_GENERATION,
      },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: {
          ...AUDIO_INPUT,
          coverImageUrl: 'https://cdn.example.com/voice-cover.png',
        },
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    await generationPromise!
    expect(mockGenerateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        coverImageUrl: 'https://cdn.example.com/voice-cover.png',
      }),
    )
  })

  it('polls async audio submit until generation is available', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-123',
      },
    })
    mockCheckAudioStatus
      .mockResolvedValueOnce({
        success: true,
        data: {
          jobId: 'job-audio-123',
          status: 'IN_QUEUE',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          jobId: 'job-audio-123',
          status: 'COMPLETED',
          generation: FAKE_GENERATION,
        },
      })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<unknown> | undefined

    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
      await Promise.resolve()
    })

    expect(result.current.activeRun?.items[0].status).toBe('generating')
    expect(result.current.stage).toBe('queued')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })
    expect(mockCheckAudioStatus).toHaveBeenCalledWith('job-audio-123')
    expect(result.current.stage).toBe('queued')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    const generation = await generationPromise
    expect(generation).toEqual(
      expect.objectContaining({ id: FAKE_GENERATION.id }),
    )
    expect(result.current.lastGeneration?.id).toBe(FAKE_GENERATION.id)
    expect(result.current.activeRun?.items[0].status).toBe('completed')
    expect(result.current.activeRun?.items[0].generation?.id).toBe(
      FAKE_GENERATION.id,
    )
  })

  it('switches audio stage to processing when provider reports IN_PROGRESS', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-456',
      },
    })
    mockCheckAudioStatus
      .mockResolvedValueOnce({
        success: true,
        data: {
          jobId: 'job-audio-456',
          status: 'IN_PROGRESS',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          jobId: 'job-audio-456',
          status: 'COMPLETED',
          generation: FAKE_GENERATION,
        },
      })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<unknown> | undefined

    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    expect(result.current.stage).toBe('processing')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    await expect(generationPromise).resolves.toEqual(
      expect.objectContaining({ id: FAKE_GENERATION.id }),
    )
  })

  it('marks audio run failed when provider returns FAILED status', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-failed',
      },
    })
    mockCheckAudioStatus.mockResolvedValueOnce({
      success: true,
      data: {
        jobId: 'job-audio-failed',
        status: 'FAILED',
        error: 'Provider reported unsafe input',
      },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<unknown> | undefined

    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUDIO_GENERATION.POLL_INTERVAL_MS)
    })

    await expect(generationPromise).resolves.toBeNull()
    expect(result.current.stage).toBe('idle')
    expect(result.current.error).toBe(PROVIDER_SAID_UNSAFE)
    expect(result.current.activeRun?.items[0].status).toBe('failed')
    expect(result.current.activeRun?.items[0].error).toBe(PROVIDER_SAID_UNSAFE)
  })

  it('audio poll window exhausted while the job still runs: says still processing, never provider_timeout', async () => {
    vi.useFakeTimers()
    mockGenerateAudio.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-timeout',
      },
    })
    mockCheckAudioStatus.mockResolvedValue({
      success: true,
      data: {
        jobId: 'job-audio-timeout',
        status: 'IN_QUEUE',
      },
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<unknown> | undefined

    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        AUDIO_GENERATION.POLL_INTERVAL_MS *
          (AUDIO_GENERATION.MAX_POLL_ATTEMPTS + 1),
      )
    })

    await expect(generationPromise).resolves.toBeNull()
    expect(result.current.stage).toBe('idle')
    // 窗口是我们自己的上限：任务还在跑 = 不是失败，也绝不说成「服务商超时」。
    expect(result.current.error).toBeNull()
    expect(result.current.errorCode).toBeNull()
    expect(result.current.activeRun?.items[0].status).not.toBe('failed')
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalled()
  })

  it('fails audio run when submit succeeds without generation or jobId', async () => {
    mockGenerateAudio.mockResolvedValue({
      success: true,
    })

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generation: unknown
    await act(async () => {
      generation = await result.current.generate({
        mode: 'audio',
        audio: AUDIO_INPUT,
      })
    })

    expect(generation).toBeNull()
    expect(result.current.stage).toBe('idle')
    expect(result.current.error).toBe(UNKNOWN_FAILURE)
    expect(result.current.activeRun?.items[0].status).toBe('failed')
    expect(result.current.activeRun?.items[0].error).toBe(UNKNOWN_FAILURE)
  })

  it('returns null when mode has no matching input', async () => {
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let gen: unknown
    await act(async () => {
      gen = await result.current.generate({ mode: 'image' })
    })

    expect(gen).toBeNull()
  })

  it('retry re-sends the last request', async () => {
    vi.useFakeTimers()
    mockStudioGenerate
      .mockResolvedValueOnce(ERROR_RESPONSE)
      .mockResolvedValueOnce(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    await act(async () => {
      await result.current.generate({ mode: 'image', image: IMAGE_INPUT })
    })

    expect(result.current.error).toBe(OVERLOADED)

    let retryPromise: Promise<GenerationRecord | null>
    await act(async () => {
      retryPromise = result.current.retry()
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await retryPromise!

    expect(result.current.lastGeneration?.id).toBe(FAKE_GENERATION.id)
    expect(result.current.error).toBeNull()
    expect(mockStudioGenerate).toHaveBeenCalledTimes(2)
  })

  // ── 视频队列（切片 C）─────────────────────────────────────────
  //
  // 这一组盯的是「能不能同时跑几条」。旧版做不到，原因不是产品决定而是实现：
  // 轮询挂在整个 hook 共用的一个 `pollRef` 上，排第二条会把第一条的定时器覆盖掉。
  describe('视频队列', () => {
    const queueVideo = async (
      result: { current: ReturnType<typeof useUnifiedGenerate> },
      overrides: Partial<typeof VIDEO_INPUT> = {},
    ) => {
      await act(async () => {
        await result.current.generate({
          mode: 'video',
          video: { ...VIDEO_INPUT, ...overrides },
        })
      })
    }

    beforeEach(() => {
      // 队列里每条要有自己的 id —— 外层 beforeEach 把 randomUUID 钉成常量，
      // 那会让四条 item 共用一个 id。
      let seq = 0
      vi.spyOn(crypto, 'randomUUID').mockImplementation(
        () =>
          `00000000-0000-0000-0000-${String(seq++).padStart(12, '0')}` as ReturnType<
            typeof crypto.randomUUID
          >,
      )
      mockSubmitVideo.mockResolvedValue({
        success: true,
        data: { jobId: 'job-video-1', requestId: 'request-video-1' },
      })
      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: { jobId: 'job-video-1', status: 'IN_QUEUE' },
      })
    })

    it('⭐ 再排一条是 append 不是替换 —— 两条同时在跑', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      await queueVideo(result)
      await queueVideo(result, { prompt: 'a second take' })

      expect(result.current.activeRun?.items).toHaveLength(2)
      expect(
        result.current.activeRun?.items.every(
          (item) => item.status === 'generating',
        ),
      ).toBe(true)
      expect(result.current.activeVideoJobCount).toBe(2)
    })

    it('视频队列逐条保存提交来源，结果卡只统计自己的这一枪', async () => {
      const firstOwner = {
        threadScope: 'user-a:video',
        localThreadId: 'thread-old',
        pendingResultId: 'pending-old',
      }
      const nextOwner = {
        threadScope: 'user-a:video',
        localThreadId: 'thread-new',
        pendingResultId: 'pending-new',
      }
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
      for (const operatorResultOwner of [firstOwner, nextOwner, undefined]) {
        await act(async () => {
          await result.current.generate({
            mode: 'video',
            video: VIDEO_INPUT,
            operatorResultOwner,
          })
        })
      }
      const items = result.current.activeRun?.items ?? []
      expect(items.map((item) => item.operatorResultOwner)).toEqual([
        firstOwner,
        nextOwner,
        undefined,
      ])
      expect(
        toOperatorResultRun(items, toOperatorRunResults(items), nextOwner),
      ).toMatchObject({
        owner: nextOwner,
        total: 1,
        settled: false,
        completed: 0,
      })
      expect(mockSubmitVideo).toHaveBeenNthCalledWith(2, VIDEO_INPUT)
    })

    it('⭐ 提交完成后 isGenerating 立刻回落 —— 等待期间还能再排一条', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      await queueVideo(result)

      expect(result.current.isGenerating).toBe(false)
      expect(result.current.canQueueMoreVideo).toBe(true)
    })

    it('⭐ 排满 4 条后关闸 —— 与服务端并发闸同一个数', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      for (
        let i = 0;
        i < PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER;
        i += 1
      ) {
        await queueVideo(result, { prompt: `take ${i}` })
      }

      expect(result.current.activeVideoJobCount).toBe(
        PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER,
      )
      expect(result.current.canQueueMoreVideo).toBe(false)
    })

    it('⭐ 提交失败只失败它自己，不把还在跑的那条一起判死', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      await queueVideo(result)
      mockSubmitVideo.mockResolvedValueOnce(ERROR_RESPONSE)
      await queueVideo(result, { prompt: 'doomed take' })

      const items = result.current.activeRun?.items ?? []
      expect(items).toHaveLength(2)
      expect(items[0].status).toBe('generating')
      expect(items[1].status).toBe('failed')
      // 还有一条在跑，闸不能因为另一条失败就关上
      expect(result.current.canQueueMoreVideo).toBe(true)
    })

    it('⭐ 提交时抛异常：那一条落成失败态、给的是本地化的一句', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockSubmitVideo.mockRejectedValueOnce(
        new TypeError('Failed to fetch at submitVideoAPI (chunk-4.js:12)'),
      )
      await queueVideo(result, { prompt: 'doomed take' })

      const failed = result.current.activeRun?.items.find(
        (item) => item.status === 'failed',
      )
      expect(failed).toBeDefined()
      expect(failed!.error).not.toBe(
        'Failed to fetch at submitVideoAPI (chunk-4.js:12)',
      )
    })

    it('⭐ 提交时抛异常：⛔ 不把异常原文写给用户', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockSubmitVideo.mockRejectedValueOnce(
        new TypeError('Failed to fetch at submitVideoAPI (chunk-4.js:12)'),
      )
      await queueVideo(result, { prompt: 'doomed take' })

      const failed = result.current.activeRun?.items.find(
        (item) => item.status === 'failed',
      )
      expect(failed!.error).not.toContain('Failed to fetch')
    })

    it('⭐ 重试用**那一条**自己的参数重放，不是最后一次提交的参数', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockSubmitVideo.mockResolvedValueOnce(ERROR_RESPONSE)
      await queueVideo(result, { prompt: 'the failed one' })
      await queueVideo(result, { prompt: 'a later take' })

      const failed = result.current.activeRun?.items.find(
        (item) => item.status === 'failed',
      )
      expect(failed).toBeDefined()

      mockSubmitVideo.mockClear()
      await act(async () => {
        await result.current.retryVideoQueueItem(failed!.id)
      })

      expect(mockSubmitVideo).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'the failed one' }),
      )
      // 失败那条被换掉，不留一条同义的残骸
      expect(
        result.current.activeRun?.items.some((item) => item.id === failed!.id),
      ).toBe(false)
    })

    it('轮询失败只标那一格，不弹全局错误对话框', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: {
          jobId: 'job-video-1',
          status: 'FAILED',
          error: 'provider blew up',
        },
      })

      await queueVideo(result)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(VIDEO_GENERATION.POLL_INTERVAL_MS)
      })

      expect(result.current.activeRun?.items[0].status).toBe('failed')
      // `error` 是全局错误对话框的开关 —— 队列里单条失败不该弹它
      expect(result.current.error).toBeNull()
    })

    it('⭐ 轮询窗口用完而任务还在跑：复查一次，说「仍在后台」，不判超时失败（重试会重复扣费）', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: { jobId: 'job-video-1', status: 'IN_PROGRESS' },
      })

      await queueVideo(result)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          VIDEO_GENERATION.POLL_INTERVAL_MS *
            (VIDEO_GENERATION.MAX_POLL_ATTEMPTS + 1),
        )
      })

      expect(result.current.activeRun?.items[0].status).not.toBe('failed')
      expect(result.current.error).toBeNull()
      expect(toast.info).toHaveBeenCalled()
    })

    it('状态接口持续不通：不判失败，收尾复查后同样说「仍在后台」', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockCheckVideoStatus.mockResolvedValue({
        success: false,
        error: 'upstream blip',
      })

      await queueVideo(result)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000)
      })

      expect(result.current.activeRun?.items[0].status).not.toBe('failed')
      expect(toast.info).toHaveBeenCalled()
    })

    it('⭐ 取消这一条会真调服务端 cancelGenerationsAPI，传的是它的 jobId 不是本地 item.id', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      await queueVideo(result)
      const itemId = result.current.activeRun!.items[0].id

      await act(async () => {
        result.current.cancelRunItem(itemId)
        await Promise.resolve()
      })

      // 本地立刻反馈：视频队列摘条（保留既有 UX）。
      expect(
        result.current.activeRun?.items.some((item) => item.id === itemId),
      ).toBe(false)
      // 真取消：服务端 jobId（`job-video-1`，来自 mockSubmitVideo），不是
      // 前端自己生成的 itemId。
      expect(mockCancelGenerations).toHaveBeenCalledWith(['job-video-1'])
      expect(itemId).not.toBe('job-video-1')
    })

    it('⭐ alreadyFinished 竞态：服务端说任务已经跑完了，本地不能停在 cancelled——回滚成 generating 并把最终结果接回来', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      await queueVideo(result)
      const itemId = result.current.activeRun!.items[0].id

      // 竞态：本地已经乐观地把它摘出队列，但服务端 CAS 判定这个 job
      // 早就到了终态——取消请求打了个空。
      mockCancelGenerations.mockResolvedValueOnce({
        success: true,
        data: { cancelled: [], alreadyFinished: ['job-video-1'], notFound: [] },
      })

      await act(async () => {
        result.current.cancelRunItem(itemId)
        await Promise.resolve()
        await Promise.resolve()
      })

      // 回滚：条目被塞回队列，状态是 generating——不是消失、也不是停在 cancelled。
      const restored = result.current.activeRun?.items.find(
        (item) => item.id === itemId,
      )
      expect(restored).toBeDefined()
      expect(restored?.status).toBe('generating')

      // 重新拉起的轮询最终真的拿到了结果。
      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: {
          jobId: 'job-video-1',
          status: 'COMPLETED',
          generation: FAKE_GENERATION,
        },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(VIDEO_GENERATION.POLL_INTERVAL_MS)
      })

      const finalItem = result.current.activeRun?.items.find(
        (item) => item.id === itemId,
      )
      expect(finalItem?.status).toBe('completed')
      expect(finalItem?.generation?.id).toBe(FAKE_GENERATION.id)
    })

    it('取消失败时给 toast 提示，不静默', async () => {
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
      mockCancelGenerations.mockResolvedValueOnce({
        success: false,
        error: 'cancel blew up',
      })

      await queueVideo(result)
      const itemId = result.current.activeRun!.items[0].id

      await act(async () => {
        result.current.cancelRunItem(itemId)
        await Promise.resolve()
      })

      expect(toast.error).toHaveBeenCalledWith(
        message('GenerationCancel.cancelFailed', 'en'),
      )
    })

    it('轮询收到 CANCELLED 时干净收尾：不落进失败态、不弹全局错误', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: { jobId: 'job-video-1', status: 'CANCELLED' },
      })

      await queueVideo(result)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(VIDEO_GENERATION.POLL_INTERVAL_MS)
      })

      // 服务端在本地取消标记生效前就已经把状态吐成 CANCELLED —— 这一条
      // 被标成 cancelled，不是 failed，也不弹全局错误。
      expect(result.current.activeRun?.items[0]?.status).not.toBe('failed')
      expect(result.current.error).toBeNull()
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  describe('停止之后', () => {
    const STATUS_RUNNING = {
      success: true as const,
      data: { jobId: 'job-image-123', status: 'IN_PROGRESS' as const },
    }

    it('取消后再点生成，第二次真的发出请求', async () => {
      vi.useFakeTimers()
      mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      mockCheckImageStatus.mockResolvedValue(STATUS_RUNNING)
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

      let first!: Promise<GenerationRecord | null>
      await act(async () => {
        first = result.current.generate({ mode: 'image', image: IMAGE_INPUT })
        await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
      })
      let second!: Promise<GenerationRecord | null>
      await act(async () => {
        // 同一下里停止并再点：不用等上一轮慢慢退场。
        result.current.cancelAllRunItems()
        second = result.current.generate({ mode: 'image', image: IMAGE_INPUT })
        await Promise.resolve()
      })
      await expect(first).resolves.toBeNull()
      expect(mockCancelGenerations).toHaveBeenCalledWith(['job-image-123'])
      expect(mockStudioGenerate).toHaveBeenCalledTimes(2)
      expect(result.current.isGenerating).toBe(true)

      mockCheckImageStatus.mockResolvedValue({
        success: true,
        data: {
          jobId: 'job-image-123',
          status: 'COMPLETED',
          generation: FAKE_GENERATION,
        },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
      })
      await expect(second).resolves.toMatchObject({ id: FAKE_GENERATION.id })
      expect(result.current.isGenerating).toBe(false)
    })

    it('清空台面也不留一个永远等不到的结果', async () => {
      vi.useFakeTimers()
      mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      mockCheckImageStatus.mockResolvedValue(STATUS_RUNNING)
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
      let first!: Promise<GenerationRecord | null>
      await act(async () => {
        first = result.current.generate({ mode: 'image', image: IMAGE_INPUT })
        await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
      })
      act(() => result.current.reset())
      await expect(first).resolves.toBeNull()
      expect(result.current.activeRun).toBeNull()
      expect(mockCancelGenerations).not.toHaveBeenCalled()
    })

    it.each<{ name: string; input: UnifiedGenerateInput }>([
      { name: 'image', input: { mode: 'image', image: IMAGE_INPUT } },
      { name: 'video', input: { mode: 'video', video: VIDEO_INPUT } },
      { name: 'audio', input: { mode: 'audio', audio: AUDIO_INPUT } },
    ])(
      '$name 任务号还没回来就停止：台面立刻放开，号一到就真去取消',
      async ({ input }) => {
        let answer!: (value: typeof SUCCESS_IMAGE_SUBMIT_RESPONSE) => void
        const submit = vi.fn(
          () =>
            new Promise<typeof SUCCESS_IMAGE_SUBMIT_RESPONSE>((resolve) => {
              answer = resolve
            }),
        )
        mockStudioGenerate.mockImplementation(submit)
        mockSubmitVideo.mockImplementation(submit)
        mockGenerateAudio.mockImplementation(submit)
        const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

        let pending!: Promise<GenerationRecord | null>
        await act(async () => {
          pending = result.current.generate(input)
          await Promise.resolve()
        })
        act(() => result.current.cancelAllRunItems())
        await expect(pending).resolves.toBeNull()
        expect(result.current.isGenerating).toBe(false)
        expect(mockCancelGenerations).not.toHaveBeenCalled()

        await act(async () => answer(SUCCESS_IMAGE_SUBMIT_RESPONSE))
        expect(mockCancelGenerations).toHaveBeenCalledWith(['job-image-123'])
        expect(
          result.current.activeRun?.items.some(
            (item) => item.status === 'failed' || item.status === 'generating',
          ),
        ).toBe(false)
        expect(result.current.error).toBeNull()
      },
    )

    it('取消请求没成功：那一条还在跑，放回去接着看', async () => {
      vi.useFakeTimers()
      mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      mockCheckImageStatus.mockResolvedValue(STATUS_RUNNING)
      mockCancelGenerations.mockResolvedValue({
        success: false,
        error: 'cancel blew up',
      })
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
      await act(async () => {
        void result.current.generate({ mode: 'image', image: IMAGE_INPUT })
        await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
      })
      await act(async () => {
        result.current.cancelAllRunItems()
        await Promise.resolve()
      })
      expect(result.current.activeRun?.items[0].status).toBe('generating')
    })
  })

  it.each<{
    name: string
    input: UnifiedGenerateInput
    submits: () => number
  }>([
    {
      name: 'video',
      input: { mode: 'video', video: VIDEO_INPUT },
      submits: () => mockSubmitVideo.mock.calls.length,
    },
    {
      name: 'audio',
      input: { mode: 'audio', audio: AUDIO_INPUT },
      submits: () => mockGenerateAudio.mock.calls.length,
    },
  ])('$name 连点两下只提交一次', async ({ input, submits }) => {
    mockSubmitVideo.mockReturnValue(new Promise(() => undefined))
    mockGenerateAudio.mockReturnValue(new Promise(() => undefined))
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      void result.current.generate(input)
      await expect(result.current.generate(input)).resolves.toBeNull()
    })
    expect(submits()).toBe(1)
  })

  it('视频提交失败只在那一格上说一遍，⛔ 不再弹一条', async () => {
    mockSubmitVideo.mockResolvedValue(ERROR_RESPONSE)
    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
    await act(async () => {
      await result.current.generate({ mode: 'video', video: VIDEO_INPUT })
    })
    expect(result.current.activeRun?.items[0].error).toBe(OVERLOADED)
    expect(toast.error).not.toHaveBeenCalled()
  })

  describe('完成提示里的「查看」', () => {
    async function clickView() {
      vi.useFakeTimers()
      mockSubmitVideo.mockResolvedValue({
        success: true,
        data: { jobId: 'job-video-1', requestId: 'request-video-1' },
      })
      mockCheckVideoStatus.mockResolvedValue({
        success: true,
        data: {
          jobId: 'job-video-1',
          status: 'COMPLETED',
          generation: FAKE_GENERATION,
        },
      })
      const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })
      await act(async () => {
        await result.current.generate({ mode: 'video', video: VIDEO_INPUT })
        await vi.advanceTimersByTimeAsync(VIDEO_GENERATION.POLL_INTERVAL_MS)
      })
      const options = vi.mocked(toast.success).mock.calls[0]![1]
      const action = options!.action as unknown as { onClick: () => void }
      action.onClick()
    }

    it('这一件正在台上：就地打开，不离开工作台', async () => {
      const unsubscribe = subscribeStudioResultDetail(
        (id) => id === FAKE_GENERATION.id,
      )
      await clickView()
      unsubscribe()
      expect(router.push).not.toHaveBeenCalled()
    })

    it('不在台上：去素材库打开它', async () => {
      await clickView()
      expect(router.push).toHaveBeenCalledWith(
        `/library/assets?generationId=${FAKE_GENERATION.id}`,
      )
    })
  })

  describe('刷新或离开后回来', () => {
    const MEMORY_KEY = generationMemoryKey('workspace', 'user-a')!
    const open = (key = MEMORY_KEY) =>
      renderHook(() => useUnifiedGenerate(key), { wrapper })
    const imageStatus = (status: 'IN_PROGRESS' | 'COMPLETED') =>
      mockCheckImageStatus.mockResolvedValue({
        success: true,
        data:
          status === 'COMPLETED'
            ? { jobId: 'job-image-123', status, generation: FAKE_GENERATION }
            : { jobId: 'job-image-123', status },
      })

    beforeEach(() => {
      vi.useFakeTimers()
      let seq = 0
      vi.spyOn(crypto, 'randomUUID').mockImplementation(
        () =>
          `00000000-0000-0000-0000-${String(++seq).padStart(12, '0')}` as ReturnType<
            typeof crypto.randomUUID
          >,
      )
      mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)
      imageStatus('IN_PROGRESS')
    })

    it('图片：接着看同一个任务，用时从真的起点算，不重新提交', async () => {
      const before = open()
      await act(async () => {
        void before.result.current.generate({
          mode: 'image',
          image: IMAGE_INPUT,
        })
        await vi.advanceTimersByTimeAsync(30_000)
      })
      before.unmount()

      const { result } = open()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(result.current.isGenerating).toBe(true)
      expect(result.current.elapsedSeconds).toBeGreaterThanOrEqual(30)
      expect(result.current.activeRun).toMatchObject({
        mode: 'single',
        outputType: 'IMAGE',
        prompt: IMAGE_INPUT.freePrompt,
      })

      imageStatus('COMPLETED')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(GENERATION_POLL.MEDIUM_INTERVAL_MS)
      })
      expect(result.current.lastGeneration?.id).toBe(FAKE_GENERATION.id)
      expect(result.current.isGenerating).toBe(false)
      expect(mockStudioGenerate).toHaveBeenCalledTimes(1)
      expect(window.localStorage.getItem(MEMORY_KEY)).toBeNull()
    })

    it('图片：回来后失败了，重试发的是原来那一份', async () => {
      const before = open()
      await act(async () => {
        void before.result.current.generate({
          mode: 'image',
          image: IMAGE_INPUT,
        })
        await vi.advanceTimersByTimeAsync(0)
      })
      before.unmount()
      mockCheckImageStatus.mockResolvedValue({
        success: true,
        data: {
          jobId: 'job-image-123',
          status: 'FAILED',
          error: 'Provider unavailable',
        },
      })
      const { result } = open()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(result.current.error).toBe(OVERLOADED)
      await act(async () => {
        void result.current.retry()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mockStudioGenerate).toHaveBeenCalledTimes(2)
      expect(mockStudioGenerate.mock.calls[1][0]).toEqual(IMAGE_INPUT)
    })

    it('视频：队列里还在跑的几条都回来，台面不锁', async () => {
      mockSubmitVideo
        .mockResolvedValueOnce({
          success: true,
          data: { jobId: 'job-video-1', requestId: 'request-video-1' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: { jobId: 'job-video-2', requestId: 'request-video-2' },
        })
      mockCheckVideoStatus.mockImplementation(async (jobId) => ({
        success: true,
        data: { jobId, status: 'IN_PROGRESS' },
      }))
      const before = open()
      for (const prompt of ['first', 'second']) {
        await act(async () => {
          await before.result.current.generate({
            mode: 'video',
            video: { ...VIDEO_INPUT, prompt },
          })
        })
      }
      before.unmount()
      mockCheckVideoStatus.mockClear()

      const { result } = open()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(result.current.activeVideoJobCount).toBe(2)
      expect(result.current.isGenerating).toBe(false)
      expect(mockCheckVideoStatus.mock.calls.map(([jobId]) => jobId)).toEqual([
        'job-video-1',
        'job-video-2',
      ])
    })

    it('取消过的、别的账号的都不回来', async () => {
      const before = open()
      await act(async () => {
        void before.result.current.generate({
          mode: 'image',
          image: IMAGE_INPUT,
        })
        await vi.advanceTimersByTimeAsync(0)
      })
      const other = open(generationMemoryKey('workspace', 'user-b')!)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(other.result.current.activeRun).toBeNull()

      await act(async () => before.result.current.cancelAllRunItems())
      before.unmount()
      const { result } = open()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(result.current.activeRun).toBeNull()
    })
  })

  it('reset clears all state', async () => {
    vi.useFakeTimers()
    mockStudioGenerate.mockResolvedValue(SUCCESS_IMAGE_SUBMIT_RESPONSE)

    const { result } = renderHook(() => useUnifiedGenerate(), { wrapper })

    let generationPromise: Promise<GenerationRecord | null>
    await act(async () => {
      generationPromise = result.current.generate({
        mode: 'image',
        image: IMAGE_INPUT,
      })
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMAGE_GENERATION.POLL_INTERVAL_MS)
    })
    await generationPromise!

    expect(result.current.lastGeneration).not.toBeNull()

    act(() => {
      result.current.reset()
    })

    expect(result.current.isGenerating).toBe(false)
    expect(result.current.stage).toBe('idle')
    expect(result.current.error).toBeNull()
    expect(result.current.lastGeneration).toBeNull()
    expect(result.current.activeRun).toBeNull()
  })
})
