import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExecutionEnv } from '../index'
import { downloadAndUploadVideoArtifactToKey } from './media-io'

afterEach(() => {
  vi.unstubAllGlobals()
})

async function upload(headers: Record<string, string>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('video', { headers })),
  )
  const put = vi.fn()
  await downloadAndUploadVideoArtifactToKey(
    {
      GENERATION_BUCKET: { put },
      R2_PUBLIC_URL: 'https://cdn.example.com',
    } as unknown as ExecutionEnv,
    'https://provider.example.com/v.mp4',
    'video/mp4',
    'generations/v.mp4',
  )
  return put.mock.calls[0]![1]
}

describe('把成片存进 R2', () => {
  it('知道长度 → 直接流过去，不整个读进内存', async () => {
    expect(await upload({ 'content-length': '5' })).toBeInstanceOf(
      ReadableStream,
    )
  })

  it.each<Record<string, string>>([
    {},
    { 'content-length': '5', 'content-encoding': 'gzip' },
  ])('长度不知道或不可信 → 先读完再存（%j）', async (headers) => {
    expect(await upload(headers)).toBeInstanceOf(ArrayBuffer)
  })
})
