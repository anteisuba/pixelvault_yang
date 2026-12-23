/** 直传链接用真 SDK 签（不联网）：类型和大小有没有真的签进去，mock 掉就看不出来。 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

let createPresignedR2PutUrl: typeof import('./r2').createPresignedR2PutUrl

beforeAll(async () => {
  vi.stubEnv('R2_ACCOUNT_ID', 'test-account')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'test-key')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'test-secret')
  vi.stubEnv('R2_BUCKET_NAME', 'test-bucket')
  ;({ createPresignedR2PutUrl } = await import('./r2'))
})

const target = { key: 'generations/u/image/a.png', expiresInSeconds: 60 }

describe('createPresignedR2PutUrl', () => {
  it('signs the content type, so another type is refused by storage', async () => {
    const url = new URL(
      await createPresignedR2PutUrl({ ...target, mimeType: 'image/png' }),
    )

    expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(
      expect.arrayContaining(['content-type', 'host', 'if-none-match']),
    )
  })

  it('signs the size when it is known, so another size is refused by storage', async () => {
    const sign = async (contentLength?: number) =>
      new URL(
        await createPresignedR2PutUrl({
          ...target,
          mimeType: 'image/png',
          contentLength,
        }),
      ).searchParams

    expect((await sign(1234)).get('X-Amz-SignedHeaders')?.split(';')).toContain(
      'content-length',
    )
    expect((await sign()).get('X-Amz-SignedHeaders')?.split(';')).not.toContain(
      'content-length',
    )
    // 换一个大小就是另一个签名。
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) })
    const [small, large] = [await sign(1234), await sign(5678)]
    vi.useRealTimers()
    expect(small.get('X-Amz-Date')).toBe(large.get('X-Amz-Date'))
    expect(small.get('X-Amz-Signature')).not.toBe(large.get('X-Amz-Signature'))
  })

  it.each(['text/html', 'image/svg+xml'])('never signs %s', async (type) => {
    await expect(
      createPresignedR2PutUrl({ ...target, mimeType: type }),
    ).rejects.toThrow('Unsupported file type')
  })
})
