// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GENERATION_POLL } from '@/constants/config'
import {
  SPEAK_SOURCE,
  STUDIO_OPERATOR_VOICE,
} from '@/constants/studio-operator-voice'

const mocks = vi.hoisted(() => ({
  getVoiceBenchAPI: vi.fn(),
  speakAssistantReplyAPI: vi.fn(),
  checkAudioStatusAPI: vi.fn(),
}))

const auth = vi.hoisted(() => ({ userId: 'user-0', n: 0 }))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: auth.userId }),
}))
vi.mock('@/lib/api-client', () => ({
  getVoiceBenchAPI: mocks.getVoiceBenchAPI,
  speakAssistantReplyAPI: mocks.speakAssistantReplyAPI,
  checkAudioStatusAPI: mocks.checkAudioStatusAPI,
}))

import { getOperatorVoicePrefs } from '@/features/assistant/hooks/use-operator-voice'

import { useVoiceBench, voiceBenchLines } from './use-voice-bench'

/** 浏览器放音：记下放了哪段（真 `playOperatorVoice` 用 `new Audio(url)`）。 */
const played: string[] = []
class FakeAudio {
  onended: (() => void) | null = null
  onpause: (() => void) | null = null
  constructor(url: string) {
    played.push(url)
  }
  play() {
    return Promise.resolve()
  }
  pause() {}
}

const line = (id: string, text: string) => ({
  id,
  text,
  url: `https://cdn.test/${id}.mp3`,
  duration: 2,
  createdAt: '2026-10-26T10:00:00Z',
})

beforeEach(() => {
  vi.clearAllMocks()
  // 每条用例一个账号：上一条没念完的 ⛔ 被这一条接过来。
  auth.n += 1
  auth.userId = `user-${auth.n}`
  localStorage.clear()
  played.length = 0
  vi.stubGlobal('Audio', FakeAudio)
  mocks.getVoiceBenchAPI.mockResolvedValue({
    success: true,
    data: {
      characterCardId: 'c1',
      voiceCardId: 'v1',
      lines: [line('g1', '在吗')],
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useVoiceBench（配音台 ③）', () => {
  it('一行一句，空行不算', () => {
    expect(voiceBenchLines(' 欢迎\n\n 请安静 \n')).toEqual(['欢迎', '请安静'])
  })

  it('念：先挂一行「正在念」，好了读回列表、放刚念好的那条', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValue({
      success: true,
      data: { jobId: 'job-1' },
    })
    mocks.checkAudioStatusAPI.mockResolvedValue({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: { url: 'https://cdn.test/g2.mp3' },
      },
    })
    const { result } = renderHook(() => useVoiceBench('c1|v1'))
    await waitFor(() => expect(result.current.data?.lines).toHaveLength(1))
    // 念好要轮询：只假 setTimeout，拨过去，⛔ 不真等。
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await act(async () => {
      void result.current.speak('[whispering]欢迎来到图书馆。')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.pending).toHaveLength(1)
    expect(result.current.pending[0]).toMatchObject({ status: 'pending' })
    expect(mocks.speakAssistantReplyAPI).toHaveBeenCalledWith({
      text: '[whispering]欢迎来到图书馆。',
      modelId: getOperatorVoicePrefs().modelId,
      // 配音台念的是用户作品（11-19）。
      source: SPEAK_SOURCE.VOICE_BENCH,
    })

    mocks.getVoiceBenchAPI.mockResolvedValue({
      success: true,
      data: {
        characterCardId: 'c1',
        voiceCardId: 'v1',
        lines: [line('g1', '在吗'), line('g2', '[whispering]欢迎来到图书馆。')],
      },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STUDIO_OPERATOR_VOICE.pollMs)
    })
    // ⚠ 假时钟下不用 waitFor（它收尾要等一拍真 setTimeout）。
    expect(result.current.pending).toHaveLength(0)
    expect(result.current.data?.lines).toHaveLength(2)
    expect(played).toEqual(['https://cdn.test/g2.mp3'])
  })

  it('念好了但重读的列表里没有它：⛔ 无声删掉，留成能放的一行；下次读到再换成真的', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValue({
      success: true,
      data: { jobId: 'job-1' },
    })
    mocks.checkAudioStatusAPI.mockResolvedValue({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: { url: 'https://cdn.test/g2.mp3' },
      },
    })
    const { result } = renderHook(() => useVoiceBench('c1|v1'))
    await waitFor(() => expect(result.current.data?.lines).toHaveLength(1))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await act(async () => {
      void result.current.speak('欢迎来到图书馆。', 1.2)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mocks.speakAssistantReplyAPI).toHaveBeenCalledWith({
      text: '欢迎来到图书馆。',
      modelId: getOperatorVoicePrefs().modelId,
      speed: 1.2,
      source: SPEAK_SOURCE.VOICE_BENCH,
    })
    // 列表照旧只有 g1（新的那条还没读到）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STUDIO_OPERATOR_VOICE.pollMs)
    })
    expect(result.current.pending).toHaveLength(1)
    expect(result.current.pending[0]).toMatchObject({
      status: 'unlisted',
      url: 'https://cdn.test/g2.mp3',
    })
    expect(played).toEqual(['https://cdn.test/g2.mp3'])

    vi.useRealTimers()
    mocks.getVoiceBenchAPI.mockResolvedValue({
      success: true,
      data: {
        characterCardId: 'c1',
        voiceCardId: 'v1',
        lines: [line('g1', '在吗'), line('g2', '欢迎来到图书馆。')],
      },
    })
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.pending).toHaveLength(0)
    expect(result.current.data?.lines).toHaveLength(2)
  })

  it('没嗓子 / 缺 key：那一句标出来，就地处理完再念', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValueOnce({
      success: false,
      error: 'x',
      errorCode: 'ASSISTANT_VOICE_UNBOUND',
    })
    const { result } = renderHook(() => useVoiceBench('c1|'))
    await act(async () => {
      await result.current.speak('在呢')
    })
    expect(result.current.pending[0]).toMatchObject({ status: 'unbound' })

    mocks.speakAssistantReplyAPI.mockResolvedValueOnce({
      success: false,
      error: 'x',
      errorCode: 'MISSING_API_KEY',
    })
    act(() => result.current.retry(result.current.pending[0]!.key))
    await waitFor(() =>
      expect(result.current.pending[0]).toMatchObject({ status: 'needsKey' }),
    )
  })

  const spoken = (url: string) => ({
    success: true,
    data: { status: 'COMPLETED', generation: { url } },
  })
  const running = { success: true, data: { status: 'IN_PROGRESS' } }

  it('查进度没查到 ⛔ 算没念出来：接着问，念好了照样放', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValue({
      success: true,
      data: { jobId: 'job-1' },
    })
    mocks.checkAudioStatusAPI
      .mockResolvedValueOnce({ success: false, error: 'offline' })
      .mockResolvedValue(spoken('https://cdn.test/g2.mp3'))
    const { result } = renderHook(() => useVoiceBench('c1|v1'))
    await waitFor(() => expect(result.current.data?.lines).toHaveLength(1))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await act(async () => {
      void result.current.speak('在呢')
      await vi.advanceTimersByTimeAsync(STUDIO_OPERATOR_VOICE.pollMs)
    })
    expect(result.current.pending[0]).toMatchObject({ status: 'pending' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GENERATION_POLL.BACKOFF_BASE_MS)
    })
    expect(played).toEqual(['https://cdn.test/g2.mp3'])
  })

  it('连点两下「重试」：只念一遍', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValueOnce({
      success: false,
      error: 'x',
    })
    const { result } = renderHook(() => useVoiceBench('c1|v1'))
    await act(async () => {
      await result.current.speak('在呢')
    })
    expect(result.current.pending[0]).toMatchObject({ status: 'failed' })

    mocks.speakAssistantReplyAPI.mockReturnValue(new Promise(() => {}))
    act(() => {
      result.current.retry(result.current.pending[0]!.key)
      result.current.retry(result.current.pending[0]!.key)
    })
    expect(mocks.speakAssistantReplyAPI).toHaveBeenCalledTimes(2)
  })

  it('没念完就离开再回来：那一句还在等，念好换成真的那一行，⛔ 自动放、⛔ 再念一遍', async () => {
    mocks.speakAssistantReplyAPI.mockResolvedValue({
      success: true,
      data: { jobId: 'job-1' },
    })
    mocks.checkAudioStatusAPI.mockResolvedValue(running)
    const first = renderHook(() => useVoiceBench('c1|v1'))
    await waitFor(() => expect(first.result.current.data).not.toBeNull())
    await act(async () => {
      void first.result.current.speak('在呢', 1.2)
    })
    first.unmount()

    // 换了一副嗓子的台上没有它。
    const other = renderHook(() => useVoiceBench('c1|v2'))
    await waitFor(() => expect(other.result.current.data).not.toBeNull())
    expect(other.result.current.pending).toHaveLength(0)
    other.unmount()

    let finish: (value: unknown) => void = () => {}
    mocks.checkAudioStatusAPI.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const back = renderHook(() => useVoiceBench('c1|v1'))
    await waitFor(() => expect(back.result.current.pending).toHaveLength(1))
    expect(back.result.current.pending[0]).toMatchObject({
      status: 'pending',
      text: '在呢',
      speed: 1.2,
    })

    mocks.getVoiceBenchAPI.mockResolvedValue({
      success: true,
      data: {
        characterCardId: 'c1',
        voiceCardId: 'v1',
        lines: [line('g1', '在吗'), line('g2', '在呢')],
      },
    })
    await act(async () => finish(spoken('https://cdn.test/g2.mp3')))
    await waitFor(() => expect(back.result.current.pending).toHaveLength(0))
    expect(back.result.current.data?.lines).toHaveLength(2)
    expect(played).toEqual([])
    expect(mocks.speakAssistantReplyAPI).toHaveBeenCalledTimes(1)
  })
})
