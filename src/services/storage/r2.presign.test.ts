/** 直传链接用真 SDK 签（不联网）：类型有没有真的签进去，mock 掉就看不出来。 */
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

  it.each(['text/html', 'image/svg+xml'])('never signs %s', async (type) => {
    await expect(
      createPresignedR2PutUrl({ ...target, mimeType: type }),
    ).rejects.toThrow('Unsupported file type')
  })
})
