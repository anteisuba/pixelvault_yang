import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { downloadAndUploadImageArtifactToKey, putArtifact } from './image-io'

const put = vi.fn()
const env = {
  R2_PUBLIC_URL: 'https://cdn.example.com',
  GENERATION_BUCKET: { put },
} as never

beforeEach(() => {
  vi.useFakeTimers()
  put.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function settle<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  const settled = Promise.allSettled([work])
  await vi.runAllTimersAsync()
  return (await settled)[0]
}

describe('存成品：抖一下就再来，成品不能丢', () => {
  it('R2 写入失败两次、第三次成功', async () => {
    put
      .mockRejectedValueOnce(new Error('R2 busy'))
      .mockRejectedValueOnce(new Error('R2 busy'))
      .mockResolvedValue(undefined)

    const result = await settle(
      putArtifact(env, 'image/run-1.png', new Uint8Array([1]), {
        contentType: 'image/png',
      }),
    )

    expect(result.status).toBe('fulfilled')
    expect(put).toHaveBeenCalledTimes(3)
    expect(new Set(put.mock.calls.map(([key]) => key))).toEqual(
      new Set(['image/run-1.png']),
    )
  })

  it('一直失败：第三次后照实抛出', async () => {
    put.mockRejectedValue(new Error('R2 down'))
    const result = await settle(
      putArtifact(env, 'image/run-1.png', new Uint8Array([1]), {
        contentType: 'image/png',
      }),
    )

    expect(result).toMatchObject({ reason: new Error('R2 down') })
    expect(put).toHaveBeenCalledTimes(3)
  })

  it('下载断一次再下，存盘失败不重新下载', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(
        async () =>
          new Response(new Uint8Array([1, 2]), {
            headers: { 'content-type': 'image/webp' },
          }),
      )
    vi.stubGlobal('fetch', fetchMock)
    put.mockRejectedValueOnce(new Error('R2 busy')).mockResolvedValue(undefined)

    const result = await settle(
      downloadAndUploadImageArtifactToKey(
        env,
        'https://files.example.com/a.webp',
        'image/png',
        'image/run-1.png',
      ),
    )

    expect(result).toMatchObject({
      value: {
        artifactUrl: 'https://cdn.example.com/image/run-1.png',
        mimeType: 'image/webp',
      },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(put).toHaveBeenCalledTimes(2)
  })
})
