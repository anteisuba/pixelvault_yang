// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GENERATION_POLL } from '@/constants/config'
import { pollGenerationStatus } from '@/lib/poll-generation-status'

const mockCheckImage = vi.fn()
const mockCheckVideo = vi.fn()
const mockCheckAudio = vi.fn()

vi.mock('@/lib/api-client', () => ({
  checkImageGenerationStatusAPI: (...args: unknown[]) =>
    mockCheckImage(...args),
  checkVideoStatusAPI: (...args: unknown[]) => mockCheckVideo(...args),
  checkAudioStatusAPI: (...args: unknown[]) => mockCheckAudio(...args),
}))

import type { NodeV4, NodeV4Data } from '@/types/node-workflow'

import { useNodeGenerationReconcileV4 } from './use-node-generation-reconcile-v4'

const NOW = '2026-09-08T00:00:00.000Z'

function node(id: string, data: Partial<NodeV4Data> = {}): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'image',
      subtype: 'result',
      name: id,
      status: 'running',
      createdAt: NOW,
      ...data,
    } as NodeV4Data,
  }
}

function mount(nodes: NodeV4[]) {
  const setMedia = vi.fn()
  const setRunState = vi.fn()
  const reportFailure = vi.fn()
  const view = renderHook(() =>
    useNodeGenerationReconcileV4({
      nodes,
      setMedia,
      setRunState,
      reportFailure,
    }),
  )
  return { setMedia, setRunState, reportFailure, view }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useNodeGenerationReconcileV4', () => {
  it('没有在飞的 job 就一个探针都不发', async () => {
    mount([node('a', { mediaJobId: undefined })])
    await Promise.resolve()
    expect(mockCheckImage).not.toHaveBeenCalled()
  })

  it('COMPLETED → 回填 url 与 generationId、清掉 job id、状态转 done', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: { id: 'gen-1', url: 'https://cdn/a.png' },
      },
    })
    const { setMedia, setRunState } = mount([
      node('a', { mediaJobId: 'job-1' }),
    ])

    await waitFor(() => expect(setMedia).toHaveBeenCalled())
    expect(mockCheckImage).toHaveBeenCalledWith('job-1')
    expect(setMedia).toHaveBeenCalledWith('a', {
      url: 'https://cdn/a.png',
      generationId: 'gen-1',
      mediaJobId: undefined,
      imageSource: 'generated',
    })
    expect(setRunState).toHaveBeenCalledWith('a', 'done')
  })

  it('视频走视频探针，并把 poster 一起回填', async () => {
    mockCheckVideo.mockResolvedValue({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: {
          id: 'gen-2',
          url: 'https://cdn/a.mp4',
          thumbnailUrl: 'https://cdn/a.jpg',
        },
      },
    })
    const { setMedia } = mount([
      node('v', { kind: 'video', subtype: 'shot', mediaJobId: 'job-2' }),
    ])

    await waitFor(() => expect(setMedia).toHaveBeenCalled())
    expect(mockCheckImage).not.toHaveBeenCalled()
    expect(setMedia.mock.calls[0]?.[1]).toMatchObject({
      url: 'https://cdn/a.mp4',
      videoThumbnailUrl: 'https://cdn/a.jpg',
    })
  })

  // ⚠ 还在跑的绝不能被清成失败 —— 那会让一单明明在跑的生成显示成「失败」。
  it('IN_PROGRESS → 什么都不动，留着下一轮再问', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'IN_PROGRESS' },
    })
    const { setMedia, setRunState, reportFailure } = mount([
      node('a', { mediaJobId: 'job-1' }),
    ])

    await waitFor(() => expect(mockCheckImage).toHaveBeenCalled())
    expect(setMedia).not.toHaveBeenCalled()
    expect(setRunState).not.toHaveBeenCalled()
    expect(reportFailure).not.toHaveBeenCalled()
  })

  it('网络抛错 → 同样留着 pending，不当成失败', async () => {
    mockCheckImage.mockRejectedValue(new Error('offline'))
    const { setMedia, setRunState, reportFailure } = mount([
      node('a', { mediaJobId: 'job-1' }),
    ])

    await waitFor(() => expect(mockCheckImage).toHaveBeenCalled())
    expect(setMedia).not.toHaveBeenCalled()
    expect(setRunState).not.toHaveBeenCalled()
    expect(reportFailure).not.toHaveBeenCalled()
  })

  it('FAILED → 清 job id、状态转 failed、把原因交给调用方去说', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'FAILED', error: 'provider said no', errorCode: 'X' },
    })
    const { setMedia, setRunState, reportFailure } = mount([
      node('a', { mediaJobId: 'job-1' }),
    ])

    await waitFor(() => expect(reportFailure).toHaveBeenCalled())
    expect(reportFailure).toHaveBeenCalledWith('a', {
      error: 'provider said no',
      errorCode: 'X',
    })
    expect(setMedia).toHaveBeenCalledWith('a', {
      mediaJobId: undefined,
      generationFailure: { error: 'provider said no', errorCode: 'X' },
    })
    expect(setRunState).toHaveBeenCalledWith('a', 'failed')
  })

  it('多个在飞的 job 一轮全问一遍', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'IN_QUEUE' },
    })
    mount([node('a', { mediaJobId: 'j1' }), node('b', { mediaJobId: 'j2' })])

    await waitFor(() => expect(mockCheckImage).toHaveBeenCalledTimes(2))
    expect(mockCheckImage.mock.calls.map((call) => call[0]).sort()).toEqual([
      'j1',
      'j2',
    ])
  })
})

it('CANCELLED 清任务并恢复 idle，不报告生成失败', async () => {
  mockCheckVideo.mockResolvedValue({
    success: true,
    data: { status: 'CANCELLED' },
  })
  const { setMedia, setRunState, reportFailure } = mount([
    node('v', { kind: 'video', mediaJobId: 'job' }),
  ])
  await waitFor(() =>
    expect(setMedia).toHaveBeenCalledWith('v', { mediaJobId: undefined }),
  )
  expect(setRunState).toHaveBeenCalledWith('v', 'idle')
  expect(reportFailure).not.toHaveBeenCalled()
})

it('旧任务迟到的失败回包不清除新任务', async () => {
  let resolve!: (value: unknown) => void
  mockCheckVideo.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  const setMedia = vi.fn()
  const setRunState = vi.fn()
  const reportFailure = vi.fn()
  const view = renderHook(
    ({ jobId }) =>
      useNodeGenerationReconcileV4({
        nodes: [node('v', { kind: 'video', mediaJobId: jobId })],
        setMedia,
        setRunState,
        reportFailure,
      }),
    { initialProps: { jobId: 'old' } },
  )
  view.rerender({ jobId: 'new' })
  resolve({ success: true, data: { status: 'FAILED' } })
  await waitFor(() => expect(mockCheckVideo).toHaveBeenCalledWith('old'))
  await Promise.resolve()
  expect(setMedia).not.toHaveBeenCalled()
  expect(setRunState).not.toHaveBeenCalled()
})

describe('一批并行在飞（mediaBatchJobIds）', () => {
  it('每一单各问一次；落地的只摘自己那一格，别的单还在飞时不改运行态', async () => {
    mockCheckImage.mockImplementation(async (jobId: string) =>
      jobId === 'job-1'
        ? {
            success: true,
            data: {
              status: 'COMPLETED',
              generation: { id: 'gen-1', url: 'https://cdn/1.png' },
            },
          }
        : { success: true, data: { status: 'IN_PROGRESS' } },
    )
    const { setMedia, setRunState } = mount([
      node('a', { mediaBatchJobIds: ['job-1', 'job-2'] }),
    ])

    await waitFor(() => expect(setMedia).toHaveBeenCalled())
    expect(mockCheckImage).toHaveBeenCalledWith('job-1')
    expect(mockCheckImage).toHaveBeenCalledWith('job-2')
    expect(setMedia).toHaveBeenCalledTimes(1)
    expect(setMedia).toHaveBeenCalledWith('a', {
      url: 'https://cdn/1.png',
      generationId: 'gen-1',
      settleBatchJob: 'job-1',
      imageSource: 'generated',
    })
    expect(setRunState).not.toHaveBeenCalled()
  })

  it('一批里只剩最后一单：失败照样摘它那一格，运行态转 failed', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'FAILED', error: 'boom' },
    })
    const { setMedia, setRunState } = mount([
      node('a', { mediaBatchJobIds: ['job-9'] }),
    ])
    await waitFor(() => expect(setMedia).toHaveBeenCalled())
    expect(setMedia).toHaveBeenCalledWith('a', {
      settleBatchJob: 'job-9',
      generationFailure: { error: 'boom' },
    })
    expect(setRunState).toHaveBeenCalledWith('a', 'failed')
  })
})

describe('还有单在飞时的定时补查', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  const tick = () =>
    vi.advanceTimersByTimeAsync(GENERATION_POLL.UNATTENDED_INTERVAL_MS)

  it('盯着画布不动也会等到结果：每 15 秒问一次', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'IN_PROGRESS' },
    })
    const { setMedia } = mount([node('a', { mediaJobId: 'job-1' })])
    await tick()
    expect(mockCheckImage).toHaveBeenCalledTimes(2)

    mockCheckImage.mockResolvedValue({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: { id: 'gen-1', url: 'https://cdn/a.png' },
      },
    })
    await tick()
    expect(setMedia).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ generationId: 'gen-1' }),
    )
  })

  it('页面在后台时不问', async () => {
    mockCheckImage.mockResolvedValue({
      success: true,
      data: { status: 'IN_PROGRESS' },
    })
    mount([node('a', { mediaJobId: 'job-1' })])
    await vi.advanceTimersByTimeAsync(0)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await tick()
    expect(mockCheckImage).toHaveBeenCalledTimes(1)
  })

  it('前台正跟着的那一单不问', async () => {
    const controller = new AbortController()
    void pollGenerationStatus('job-1', () => new Promise(() => undefined), {
      maxAttempts: 10,
      intervalMs: 1_000,
      fallbackError: '',
      signal: controller.signal,
    })
    mount([node('a', { mediaJobId: 'job-1' })])
    await tick()
    expect(mockCheckImage).not.toHaveBeenCalled()
    controller.abort()
  })

  it('服务端说没有这个任务：转失败，⛔ 一直转', async () => {
    mockCheckImage.mockResolvedValue({
      success: false,
      error: 'Image generation job not found',
      errorCode: 'JOB_NOT_FOUND',
    })
    const { setMedia, setRunState } = mount([
      node('a', { mediaJobId: 'job-gone' }),
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(setMedia).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ mediaJobId: undefined }),
    )
    expect(setRunState).toHaveBeenCalledWith('a', 'failed')
  })
})
