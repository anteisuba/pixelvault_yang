// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { generateAudioAPI, studioGenerateAPI } from '@/lib/api-client'

const IMAGE = {
  modelId: 'gpt-image-2',
  freePrompt: 'a red fox',
  aspectRatio: '1:1' as const,
}
const accepted = () =>
  Response.json({ success: true, data: { jobId: 'job-1', requestId: 'r-1' } })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

let fetchFake: ReturnType<typeof vi.fn>
/** 每次提交带出去的编号，按先后。 */
const sentIds = () =>
  fetchFake.mock.calls.map(
    ([, init]) =>
      JSON.parse((init as RequestInit).body as string).clientRequestId,
  )

beforeEach(() => {
  sessionStorage.clear()
  fetchFake = vi.fn(async () => accepted())
  vi.stubGlobal('fetch', fetchFake)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('提交编号：同一次点击只算一次', () => {
  it('断网没等到答复，同样内容再点：还是同一个编号', async () => {
    fetchFake.mockImplementationOnce(offline)
    expect(await studioGenerateAPI(IMAGE)).toMatchObject({ success: false })
    expect(await studioGenerateAPI(IMAGE)).toMatchObject({ success: true })
    const [first, again] = sentIds()
    expect(first).toEqual(expect.any(String))
    expect(again).toBe(first)
  })

  it('批次号每次都是新的，不影响认出「同样内容」', async () => {
    fetchFake.mockImplementationOnce(offline)
    await studioGenerateAPI({ ...IMAGE, runGroupId: 'run-1' })
    await studioGenerateAPI({ ...IMAGE, runGroupId: 'run-2' })
    const [first, again] = sentIds()
    expect(again).toBe(first)
  })

  it.each([
    ['提交成功', () => accepted()],
    [
      '服务端明说不收（提示词太长）',
      () =>
        Response.json(
          { success: false, error: 'too long', errorCode: 'VALIDATION_ERROR' },
          { status: 400 },
        ),
    ],
  ])('%s之后再点：是新的一次', async (_name, reply) => {
    fetchFake.mockImplementationOnce(async () => reply())
    await studioGenerateAPI(IMAGE)
    await studioGenerateAPI(IMAGE)
    const [first, next] = sentIds()
    expect(next).not.toBe(first)
  })

  it('换了内容：是新的一次', async () => {
    fetchFake.mockImplementationOnce(offline)
    await studioGenerateAPI(IMAGE)
    await studioGenerateAPI({ ...IMAGE, freePrompt: 'a blue fox' })
    const [first, next] = sentIds()
    expect(next).not.toBe(first)
  })

  it('同一段话一次念三遍：三份各算各的，全断网后再来还是那三份', async () => {
    const line = { modelId: 'fish-audio-s2-pro', prompt: '你好' }
    const three = () =>
      Promise.all([1, 2, 3].map(() => generateAudioAPI(line as never)))
    fetchFake.mockImplementation(offline)
    await three()
    await three()
    const ids = sentIds()
    expect(new Set(ids.slice(0, 3)).size).toBe(3)
    expect(new Set(ids.slice(3))).toEqual(new Set(ids.slice(0, 3)))
  })

  it('十分钟后再点：当成想再来一张', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    fetchFake.mockImplementationOnce(offline)
    await studioGenerateAPI(IMAGE)
    vi.advanceTimersByTime(11 * 60 * 1000)
    await studioGenerateAPI(IMAGE)
    const [first, next] = sentIds()
    expect(next).not.toBe(first)
  })

  it('服务商返回的意外错误（说不准有没有收下）：沿用编号', async () => {
    fetchFake.mockImplementationOnce(async () =>
      Response.json(
        { success: false, error: 'boom', errorCode: 'INTERNAL_ERROR' },
        { status: 500 },
      ),
    )
    await studioGenerateAPI(IMAGE)
    await studioGenerateAPI(IMAGE)
    const [first, again] = sentIds()
    expect(again).toBe(first)
  })
})
