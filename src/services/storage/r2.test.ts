/**
 * WP-Storage-01 · R2 wrapper unit tests
 *
 * 5 exports fully covered, no real R2 calls.
 */

import { createHash } from 'node:crypto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ─── Mocks (must precede imports) ───────────────────────────────

const { mockSend, mockUploadDone } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockUploadDone: vi.fn(),
}))

vi.mock('@aws-sdk/client-s3', () => {
  // Must use `function` keyword for `new` — arrow functions are not constructors
  function MockS3Client() {
    return { send: mockSend }
  }
  function MockPutObjectCommand(params: unknown) {
    return { _type: 'put', params }
  }
  function MockDeleteObjectCommand(params: unknown) {
    return { _type: 'delete', params }
  }
  function MockGetObjectCommand(params: unknown) {
    return { _type: 'get', params }
  }
  function MockHeadObjectCommand(params: unknown) {
    return { _type: 'head', params }
  }
  function MockListObjectsV2Command(params: unknown) {
    return { _type: 'list', params }
  }
  return {
    S3Client: MockS3Client,
    PutObjectCommand: MockPutObjectCommand,
    DeleteObjectCommand: MockDeleteObjectCommand,
    GetObjectCommand: MockGetObjectCommand,
    HeadObjectCommand: MockHeadObjectCommand,
    ListObjectsV2Command: MockListObjectsV2Command,
  }
})

vi.mock('@aws-sdk/lib-storage', () => {
  function MockUpload(options: { params: unknown }) {
    return { done: async () => mockUploadDone(options.params) }
  }
  return { Upload: MockUpload }
})

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// Stub env
vi.stubEnv('R2_ACCOUNT_ID', 'test-account')
vi.stubEnv('R2_ACCESS_KEY_ID', 'test-key')
vi.stubEnv('R2_SECRET_ACCESS_KEY', 'test-secret')
vi.stubEnv('R2_BUCKET_NAME', 'test-bucket')
vi.stubEnv('NEXT_PUBLIC_STORAGE_BASE_URL', 'https://cdn.test.com')

// ─── Now import (after mocks) ───────────────────────────────────

import {
  generateStorageKey,
  createImagePreviewAssets,
  createImageThumbnailAsset,
  createVideoPosterAsset,
  fetchAsBuffer,
  uploadToR2,
  streamUploadToR2,
  uploadVerifiedHttpToR2,
  R2SourceChecksumMismatchError,
  R2SourceHttpError,
  deleteFromR2,
  deleteR2Folder,
  isOwnedStorageUrl,
  uploadFromHttpToR2,
  getR2ObjectMetadata,
  getR2ObjectRange,
} from './r2'

// ─── Tests ──────────────────────────────────────────────────────

describe('generateStorageKey', () => {
  it('generates image key with correct format', () => {
    const key = generateStorageKey('IMAGE', 'user-123')
    expect(key).toMatch(
      /^generations\/user-123\/image\/\d{4}-\d{2}-\d{2}_[a-f0-9]{24}\.png$/,
    )
  })

  it('uses the requested vector / animated image extension', () => {
    expect(generateStorageKey('IMAGE', 'user-123', 'svg')).toMatch(/\.svg$/)
    expect(generateStorageKey('IMAGE', 'user-123', 'gif')).toMatch(/\.gif$/)
    expect(generateStorageKey('IMAGE', 'user-123', 'webp')).toMatch(/\.png$/)
  })

  it('generates video key with .mp4 extension', () => {
    const key = generateStorageKey('VIDEO', 'user-456')
    expect(key).toMatch(/\/video\/.*\.mp4$/)
  })

  it('preserves supported uploaded video container extensions', () => {
    expect(generateStorageKey('VIDEO', 'user-456', 'webm')).toMatch(/\.webm$/)
    expect(generateStorageKey('VIDEO', 'user-456', 'mov')).toMatch(/\.mov$/)
  })

  it('generates audio key with default .mp3 extension', () => {
    const key = generateStorageKey('AUDIO', 'user-789')
    expect(key).toMatch(/\/audio\/.*\.mp3$/)
  })

  it('generates audio key with .wav extension', () => {
    const key = generateStorageKey('AUDIO', 'user-789', 'wav')
    expect(key).toMatch(/\/audio\/.*\.wav$/)
  })

  it('generates audio key with .opus extension', () => {
    const key = generateStorageKey('AUDIO', 'user-789', 'opus')
    expect(key).toMatch(/\/audio\/.*\.opus$/)
  })

  it('preserves supported uploaded audio container extensions', () => {
    expect(generateStorageKey('AUDIO', 'user-789', 'm4a')).toMatch(/\.m4a$/)
    expect(generateStorageKey('AUDIO', 'user-789', 'flac')).toMatch(/\.flac$/)
    expect(generateStorageKey('AUDIO', 'user-789', 'ogg')).toMatch(/\.ogg$/)
    expect(generateStorageKey('AUDIO', 'user-789', 'webm')).toMatch(/\.webm$/)
  })

  it('generates unique keys on successive calls', () => {
    const k1 = generateStorageKey('IMAGE', 'u')
    const k2 = generateStorageKey('IMAGE', 'u')
    expect(k1).not.toBe(k2)
  })
})

/** 一直往外吐、每片 3 字节的响应体：数得出读了几片、有没有被断开。 */
function endlessBody(headers: Record<string, string> = {}) {
  let chunks = 0
  let stopped = false
  const response = new Response(
    new ReadableStream({
      pull(body) {
        chunks += 1
        body.enqueue(new Uint8Array(3))
      },
      cancel() {
        stopped = true
      },
    }),
    { headers: { 'content-type': 'image/webp', ...headers } },
  )
  return { response, sent: () => chunks, cancelled: () => stopped }
}

describe('fetchAsBuffer', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects pre-cancelled remote and inline media without fetching', async () => {
    const controller = new AbortController()
    const reason = new DOMException('stopped', 'AbortError')
    controller.abort(reason)
    const fetchMock = vi.fn()
    global.fetch = fetchMock
    for (const url of [
      'https://1.1.1.1/image.png',
      'data:image/png;base64,aGVsbG8=',
    ]) {
      await expect(
        fetchAsBuffer(url, { signal: controller.signal }),
      ).rejects.toBe(reason)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('hands the caller signal to the guarded media request', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('image', {
        headers: { 'content-type': 'image/png' },
      }),
    )
    global.fetch = fetchMock
    const result = await fetchAsBuffer('https://1.1.1.1/image.png', {
      signal: controller.signal,
    })
    expect(result.buffer.toString()).toBe('image')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://1.1.1.1/image.png')
    expect(init.signal?.aborted).toBe(false)
    controller.abort()
    expect(init.signal?.aborted).toBe(true)
  })

  it('has a deadline even when the caller passes no signal', async () => {
    global.fetch = vi.fn((_url, init?: RequestInit) => {
      const { signal } = init!
      return new Promise<Response>((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), {
          once: true,
        })
      })
    })
    await expect(
      fetchAsBuffer('https://1.1.1.1/image.png', { timeoutMs: 1 }),
    ).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('propagates a cancelled media body without starting another request', async () => {
    const controller = new AbortController()
    const reason = new DOMException('stopped', 'AbortError')
    const fetchMock = vi.fn().mockImplementationOnce(
      async (_url, init: RequestInit) =>
        new Response(
          new ReadableStream({
            start(body) {
              init.signal?.addEventListener(
                'abort',
                () => body.error(init.signal?.reason),
                { once: true },
              )
            },
            pull: () => controller.abort(reason),
          }),
          { headers: { 'content-type': 'image/png' } },
        ),
    )
    global.fetch = fetchMock
    await expect(
      fetchAsBuffer('https://1.1.1.1/image.png', {
        signal: controller.signal,
      }),
    ).rejects.toBe(reason)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('parses data: URLs into buffer + mimeType', async () => {
    const b64 = Buffer.from('hello').toString('base64')
    const result = await fetchAsBuffer(`data:image/jpeg;base64,${b64}`)

    expect(result.mimeType).toBe('image/jpeg')
    expect(result.buffer.toString()).toBe('hello')
  })

  it('parses large data: URLs without recursive regexp matching', async () => {
    const source = Buffer.alloc(8 * 1024 * 1024, 7)
    const result = await fetchAsBuffer(
      `data:image/png;base64,${source.toString('base64')}`,
    )

    expect(result.mimeType).toBe('image/png')
    expect(result.buffer.byteLength).toBe(source.byteLength)
    expect(result.buffer[0]).toBe(7)
  })

  it('enforces maxBytes for data: URLs', async () => {
    const b64 = Buffer.from('hello').toString('base64')

    await expect(
      fetchAsBuffer(`data:image/jpeg;base64,${b64}`, { maxBytes: 4 }),
    ).rejects.toThrow('Image exceeds maximum size of 4 bytes')
  })

  it('fetches https URL and returns buffer', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'image/webp' },
      }),
    )

    const result = await fetchAsBuffer('https://example.com/img.webp')

    expect(result.mimeType).toBe('image/webp')
    expect(result.buffer.length).toBe(3)
  })

  it('allows plain http URLs while still using URL guard checks', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'image/png' },
      }),
    )

    const result = await fetchAsBuffer('http://example.com/img.png')

    expect(result.mimeType).toBe('image/png')
    expect(result.buffer.length).toBe(1)
  })

  it('enforces maxBytes from content-length before downloading', async () => {
    const { response, sent, cancelled } = endlessBody({ 'content-length': '5' })
    global.fetch = vi.fn().mockResolvedValue(response)

    await expect(
      fetchAsBuffer('https://example.com/img.webp', { maxBytes: 4 }),
    ).rejects.toThrow('Image exceeds maximum size of 4 bytes (declared 5)')
    expect(sent()).toBeLessThanOrEqual(1)
    expect(cancelled()).toBe(true)
  })

  it('stops reading as soon as the body passes maxBytes', async () => {
    const { response, sent, cancelled } = endlessBody()
    global.fetch = vi.fn().mockResolvedValue(response)

    await expect(
      fetchAsBuffer('https://example.com/img.webp', { maxBytes: 4 }),
    ).rejects.toThrow('Image exceeds maximum size of 4 bytes (stopped at 6)')
    expect(sent()).toBeLessThanOrEqual(4)
    expect(cancelled()).toBe(true)
  })

  it('has a size limit even when the caller names none', async () => {
    const { response } = endlessBody({
      'content-length': String(50 * 1024 * 1024 + 1),
    })
    global.fetch = vi.fn().mockResolvedValue(response)

    await expect(fetchAsBuffer('https://example.com/img.webp')).rejects.toThrow(
      'Image exceeds maximum size of 52428800 bytes',
    )
  })

  it('defaults mimeType to image/png if header missing', async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response(new ArrayBuffer(1)))

    const result = await fetchAsBuffer('https://example.com/img')
    expect(result.mimeType).toBe('image/png')
  })

  it('throws on non-OK response', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 })

    await expect(fetchAsBuffer('https://example.com/nope')).rejects.toThrow(
      'Failed to fetch image (404)',
    )
  })
})

describe('uploadToR2', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSend.mockResolvedValue({})
  })

  it('returns public URL on success', async () => {
    const url = await uploadToR2({
      data: Buffer.from('test'),
      key: 'test/key.png',
      mimeType: 'image/png',
    })

    expect(url).toBe('https://cdn.test.com/test/key.png')
    expect(mockSend).toHaveBeenCalledOnce()
  })
})

describe('bounded R2 object inspection', () => {
  beforeEach(() => vi.clearAllMocks())

  it('reads object size with HEAD and no body download', async () => {
    mockSend.mockResolvedValue({
      ContentLength: 80 * 1024 * 1024,
      ContentType: 'video/mp4',
    })

    await expect(
      getR2ObjectMetadata({ key: 'generations/user/video/clip.mp4' }),
    ).resolves.toEqual({
      sizeBytes: 80 * 1024 * 1024,
      mimeType: 'video/mp4',
    })
    expect(mockSend).toHaveBeenCalledWith({
      _type: 'head',
      params: {
        Bucket: 'test-bucket',
        Key: 'generations/user/video/clip.mp4',
      },
    })
  })

  it('requests and returns only the declared signature range', async () => {
    mockSend.mockResolvedValue({
      Body: {
        transformToByteArray: () =>
          Promise.resolve(Uint8Array.from([0, 0, 0, 24])),
      },
      ContentType: 'video/mp4',
    })

    await expect(
      getR2ObjectRange({
        key: 'generations/user/video/clip.mp4',
        startByte: 0,
        endByteInclusive: 4095,
      }),
    ).resolves.toMatchObject({
      buffer: Buffer.from([0, 0, 0, 24]),
      mimeType: 'video/mp4',
    })
    expect(mockSend).toHaveBeenCalledWith({
      _type: 'get',
      params: {
        Bucket: 'test-bucket',
        Key: 'generations/user/video/clip.mp4',
        Range: 'bytes=0-4095',
      },
    })
  })
})

// ─── 小图：交给 execution Worker（Cloudflare Images）────────────────
// 网络是边界：只假 fetch，看发给 Worker 的请求和拼出来的地址。

function mockWorkerOk() {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
  global.fetch = fetchMock
  return fetchMock
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>) {
  const [url, init] = fetchMock.mock.calls[0]
  return { url, init, body: JSON.parse(init.body as string) }
}

describe('createImagePreviewAssets', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('EXECUTION_WORKER_BASE_URL', 'https://worker.test.com/')
    vi.stubEnv('INTERNAL_CALLBACK_SECRET', 'secret')
  })

  it('asks the worker for thumbnail + preview next to the source key, signed', async () => {
    const fetchMock = mockWorkerOk()

    const result = await createImagePreviewAssets({
      sourceStorageKey: 'generations/user-1/image/source.png',
    })

    expect(result).toEqual({
      thumbnailUrl:
        'https://cdn.test.com/generations/user-1/image/source.thumbnail.webp',
      thumbnailStorageKey: 'generations/user-1/image/source.thumbnail.webp',
      previewUrl:
        'https://cdn.test.com/generations/user-1/image/source.preview.webp',
      previewStorageKey: 'generations/user-1/image/source.preview.webp',
      sourceSize: null,
    })
    const { url, init, body } = sentBody(fetchMock)
    expect(url).toBe('https://worker.test.com/image-derivatives')
    expect(init.method).toBe('POST')
    expect(init.headers['X-Execution-Signature']).toMatch(/^[0-9a-f]{64}$/)
    // 768 长边：16:9 源图短边仍有 432，盖得住网格 336px 的方块（见 IMAGE_PREVIEW_VARIANTS）。
    expect(body).toEqual({
      source: { key: 'generations/user-1/image/source.png' },
      variants: [
        {
          key: 'generations/user-1/image/source.thumbnail.webp',
          maxSize: 768,
          quality: 78,
        },
        {
          key: 'generations/user-1/image/source.preview.webp',
          maxSize: 1280,
          quality: 82,
        },
      ],
    })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('带回 worker 解出的源图真像素；回包不认识只是没有，⛔ 判失败', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        ok: true,
        data: { variants: [], source: { width: 1376, height: 768 } },
      }),
    )
    const result = await createImagePreviewAssets({
      sourceStorageKey: 'generations/u/image/a.png',
    })
    expect(result.sourceSize).toEqual({ width: 1376, height: 768 })

    global.fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ ok: true, data: { source: { width: 'x' } } }),
      )
    const odd = await createImagePreviewAssets({
      sourceStorageKey: 'generations/u/image/a.png',
    })
    expect(odd.sourceSize).toBeNull()
  })

  it("throws with the worker's reason when it fails", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(new Response('Source too large', { status: 413 }))

    await expect(
      createImagePreviewAssets({
        sourceStorageKey: 'generations/u/image/a.png',
      }),
    ).rejects.toThrow('Image derivatives failed (413): Source too large')
  })

  it('refuses to run without the worker configured', async () => {
    vi.stubEnv('EXECUTION_WORKER_BASE_URL', '')
    global.fetch = vi.fn()

    await expect(
      createImagePreviewAssets({
        sourceStorageKey: 'generations/u/image/a.png',
      }),
    ).rejects.toThrow('EXECUTION_WORKER_BASE_URL')
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('createImageThumbnailAsset', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('EXECUTION_WORKER_BASE_URL', 'https://worker.test.com')
    vi.stubEnv('INTERNAL_CALLBACK_SECRET', 'secret')
  })

  it('asks the worker for the grid thumbnail only', async () => {
    const fetchMock = mockWorkerOk()

    const result = await createImageThumbnailAsset({
      sourceStorageKey: 'generations/user-1/image/source.png',
    })

    expect(result).toEqual({
      thumbnailUrl:
        'https://cdn.test.com/generations/user-1/image/source.thumbnail.webp',
      thumbnailStorageKey: 'generations/user-1/image/source.thumbnail.webp',
    })
    expect(sentBody(fetchMock).body.variants).toEqual([
      {
        key: 'generations/user-1/image/source.thumbnail.webp',
        maxSize: 768,
        quality: 78,
      },
    ])
  })
})

describe('createVideoPosterAsset', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('EXECUTION_WORKER_BASE_URL', 'https://worker.test.com')
    vi.stubEnv('INTERNAL_CALLBACK_SECRET', 'secret')
  })

  it('passes the provider poster URL and its auth headers to the worker', async () => {
    const fetchMock = mockWorkerOk()

    const result = await createVideoPosterAsset({
      sourceUrl: 'https://provider.example.com/thumb.jpg',
      sourceStorageKey: 'generations/user-1/video/source.mp4',
      fetchHeaders: { Authorization: 'Bearer token' },
    })

    expect(result).toEqual({
      thumbnailUrl:
        'https://cdn.test.com/generations/user-1/video/source.thumbnail.webp',
      thumbnailStorageKey: 'generations/user-1/video/source.thumbnail.webp',
    })
    expect(sentBody(fetchMock).body).toEqual({
      source: {
        url: 'https://provider.example.com/thumb.jpg',
        headers: { Authorization: 'Bearer token' },
      },
      variants: [
        {
          key: 'generations/user-1/video/source.thumbnail.webp',
          maxSize: 768,
          quality: 80,
        },
      ],
    })
  })

  it('rejects unsafe poster URLs before calling the worker', async () => {
    global.fetch = vi.fn()

    await expect(
      createVideoPosterAsset({
        sourceUrl: 'http://169.254.169.254/latest',
        sourceStorageKey: 'generations/user-1/video/source.mp4',
      }),
    ).rejects.toThrow()
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('streamUploadToR2', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns public URL and sizeBytes', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream(),
      headers: new Headers({ 'content-length': '12345' }),
    })

    const result = await streamUploadToR2({
      sourceUrl: 'https://example.com/video.mp4',
      key: 'test/video.mp4',
      mimeType: 'video/mp4',
    })

    expect(result.publicUrl).toBe('https://cdn.test.com/test/video.mp4')
    expect(result.sizeBytes).toBe(12345)
  })

  it('returns sizeBytes 0 if content-length missing', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream(),
      headers: new Headers(),
    })

    const result = await streamUploadToR2({
      sourceUrl: 'https://example.com/file',
      key: 'test/file.mp4',
      mimeType: 'video/mp4',
    })

    expect(result.sizeBytes).toBe(0)
  })

  it('throws when source fetch fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 403 })

    await expect(
      streamUploadToR2({
        sourceUrl: 'https://example.com/nope',
        key: 'test/nope.mp4',
        mimeType: 'video/mp4',
      }),
    ).rejects.toThrow('Failed to fetch video for upload (403)')
  })
})

describe('uploadVerifiedHttpToR2', () => {
  /** 像 lib-storage 一样把 Body 读到底；读的时候出错 = 没有对象落地。 */
  const stored = new Map<string, Buffer>()

  beforeEach(() => {
    vi.clearAllMocks()
    stored.clear()
    mockUploadDone.mockImplementation(
      async (params: { Key: string; Body: ReadableStream<Uint8Array> }) => {
        const reader = params.Body.getReader()
        const chunks: Uint8Array[] = []
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
        }
        stored.set(params.Key, Buffer.concat(chunks))
      },
    )
  })

  afterEach(() => {
    mockUploadDone.mockReset()
  })

  function respondWith(
    chunks: number[][],
    headers: Record<string, string> = {},
    onCancel?: () => void,
  ) {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(headers),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk))
          controller.close()
        },
        cancel: onCancel,
      }),
    })
  }

  it('streams a remote file into R2 and reports its size', async () => {
    respondWith(
      [
        [1, 2],
        [3, 4],
      ],
      { 'content-type': 'model/gltf-binary' },
    )

    const result = await uploadVerifiedHttpToR2({
      sourceUrl: 'https://example.com/model.glb',
      key: 'test/model.glb',
    })

    expect(result.publicUrl).toBe('https://cdn.test.com/test/model.glb')
    expect(result.mimeType).toBe('model/gltf-binary')
    expect(result.sizeBytes).toBe(4)
    expect(stored.get('test/model.glb')).toEqual(Buffer.from([1, 2, 3, 4]))
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('refuses a declared size over the limit before reading the body', async () => {
    respondWith([[1]], { 'content-length': '100' })

    await expect(
      uploadVerifiedHttpToR2({
        sourceUrl: 'https://example.com/lora.safetensors',
        key: 'runner-loras/x.safetensors',
        maxBytes: 10,
      }),
    ).rejects.toThrow(
      'Remote file exceeds maximum size of 10 bytes (declared 100).',
    )
    expect(mockUploadDone).not.toHaveBeenCalled()
  })

  // 来源不报大小时，旧做法要整个读进内存才知道超了（2026-10-21 内存不足被杀）。
  it('stops the download once an undeclared file passes the limit', async () => {
    const cancel = vi.fn()
    respondWith(
      [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
        [9, 10, 11, 12],
      ],
      {},
      cancel,
    )

    await expect(
      uploadVerifiedHttpToR2({
        sourceUrl: 'https://example.com/lora.safetensors',
        key: 'runner-loras/x.safetensors',
        maxBytes: 6,
      }),
    ).rejects.toThrow(
      'Remote file exceeds maximum size of 6 bytes (stopped at 8).',
    )
    expect(stored.size).toBe(0)
    expect(cancel).toHaveBeenCalled()
  })

  it('leaves no object behind when the SHA-256 differs from the published one', async () => {
    respondWith([
      [1, 2],
      [3, 4],
    ])

    await expect(
      uploadVerifiedHttpToR2({
        sourceUrl: 'https://example.com/lora.safetensors',
        key: 'runner-loras/x.safetensors',
        acceptedSha256s: ['ab'.repeat(32)],
      }),
    ).rejects.toBeInstanceOf(R2SourceChecksumMismatchError)
    expect(global.fetch).toHaveBeenCalledOnce()
    expect(stored.size).toBe(0)
  })

  it('stores the file when it matches one of the published SHA-256 values', async () => {
    respondWith([
      [1, 2],
      [3, 4],
    ])
    const actual = createHash('sha256')
      .update(new Uint8Array([1, 2, 3, 4]))
      .digest('hex')

    await uploadVerifiedHttpToR2({
      sourceUrl: 'https://example.com/lora.safetensors',
      key: 'runner-loras/x.safetensors',
      acceptedSha256s: ['ab'.repeat(32), actual],
    })

    expect(stored.get('runner-loras/x.safetensors')).toEqual(
      Buffer.from([1, 2, 3, 4]),
    )
  })

  it('prefers explicit mimeType when provided', async () => {
    respondWith([[1]], { 'content-type': 'application/octet-stream' })

    const result = await uploadVerifiedHttpToR2({
      sourceUrl: 'https://example.com/model.glb',
      key: 'test/model.glb',
      mimeType: 'model/gltf-binary',
    })

    expect(result.mimeType).toBe('model/gltf-binary')
  })

  it('throws when source fetch fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 403 })

    await expect(
      uploadVerifiedHttpToR2({
        sourceUrl: 'https://example.com/nope.glb',
        key: 'test/nope.glb',
      }),
    ).rejects.toThrow('Failed to fetch file for upload (403)')
  })

  it('preserves status and response body excerpt on R2SourceHttpError', async () => {
    const bodyText =
      '{"error":"Early Access","deadline":"2026-12-09T09:21:56.490Z","message":"This asset is in Early Access."}'
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(bodyText))
          controller.close()
        },
      }),
    })

    await expect(
      uploadVerifiedHttpToR2({
        sourceUrl: 'https://civitai.com/api/download/models/3497136',
        key: 'runner-loras/civitai-3497136.safetensors',
      }),
    ).rejects.toMatchObject({
      name: 'R2SourceHttpError',
      status: 403,
      responseBody: bodyText,
    })
    expect(R2SourceHttpError).toBeDefined()
  })
})

describe('deleteFromR2', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSend.mockResolvedValue({})
  })

  it('sends DeleteObjectCommand', async () => {
    await deleteFromR2('test/key.png')
    expect(mockSend).toHaveBeenCalledOnce()
  })
})

describe('deleteR2Folder', () => {
  const MINE = '0b1f6f0e-7a55-4a35-9a57-0f7f5f0c2a11'
  const OTHER = '9c2d8e4b-1f3a-4c6d-8e9f-a1b2c3d4e5f6'
  /** 假桶：一页最多列 2 个，删了的下次就列不到。 */
  const bucket = new Set<string>()

  beforeEach(() => {
    vi.clearAllMocks()
    bucket.clear()
    for (const id of [MINE, OTHER]) {
      for (const name of ['a', 'b', 'c']) {
        bucket.add(`generations/${id}/image/${name}.png`)
      }
    }
    mockSend.mockImplementation(
      async (command: {
        _type: string
        params: { Key: string; Prefix: string }
      }) => {
        if (command._type === 'delete') {
          bucket.delete(command.params.Key)
          return {}
        }
        const found = [...bucket].filter((key) =>
          key.startsWith(command.params.Prefix),
        )
        return {
          Contents: found.slice(0, 2).map((Key) => ({ Key })),
          IsTruncated: found.length > 2,
        }
      },
    )
  })

  const left = (id: string) =>
    [...bucket].filter((key) => key.startsWith(`generations/${id}/`)).length

  it('empties one person’s folder page by page and nobody else’s', async () => {
    expect(await deleteR2Folder(`generations/${MINE}/`, () => true)).toBe(true)
    expect(left(MINE)).toBe(0)
    expect(left(OTHER)).toBe(3)
  })

  it('stops when time is up and says there is more', async () => {
    const answers = [true, false]
    const hasTime = () => answers.shift() ?? false
    expect(await deleteR2Folder(`generations/${MINE}/`, hasTime)).toBe(false)
    expect(left(MINE)).toBe(1)
    expect(await deleteR2Folder(`generations/${MINE}/`, () => true)).toBe(true)
    expect(left(MINE)).toBe(0)
  })

  it.each(['', '/', 'generations/', 'generations/image/', `${MINE}/`])(
    'refuses %j: it is not one person’s folder',
    async (prefix) => {
      await expect(deleteR2Folder(prefix, () => true)).rejects.toThrow(
        /Refusing/,
      )
      expect(bucket.size).toBe(6)
    },
  )

  it('fails when an object cannot be deleted', async () => {
    mockSend.mockImplementation(async (command: { _type: string }) => {
      if (command._type === 'delete') throw new Error('R2 is down')
      return { Contents: [{ Key: `generations/${MINE}/image/a.png` }] }
    })
    await expect(
      deleteR2Folder(`generations/${MINE}/`, () => true),
    ).rejects.toThrow('R2 is down')
  })
})

describe('isOwnedStorageUrl', () => {
  it('returns true for the configured storage base URL host', () => {
    expect(isOwnedStorageUrl('https://cdn.test.com/foo/bar.png')).toBe(true)
  })

  it('returns true for the legacy r2.dev public domain', () => {
    expect(
      isOwnedStorageUrl(
        'https://pub-5346558f8dc549f9ba5217489fe5395e.r2.dev/x.png',
      ),
    ).toBe(true)
  })

  it('returns false for external hosts', () => {
    expect(isOwnedStorageUrl('https://fal.media/files/abc.png')).toBe(false)
    expect(isOwnedStorageUrl('https://replicate.delivery/x.png')).toBe(false)
  })

  it('returns false for data: URLs and malformed input', () => {
    expect(isOwnedStorageUrl('data:image/png;base64,AAAA')).toBe(false)
    expect(isOwnedStorageUrl('not a url')).toBe(false)
    expect(isOwnedStorageUrl('')).toBe(false)
  })
})

describe('uploadFromHttpToR2', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('fetches the source and pipes the body into the multipart upload', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response('payload', {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      }),
    )

    const result = await uploadFromHttpToR2({
      sourceUrl: 'https://fal.media/files/img.webp',
      key: 'generations/u1/image/x.png',
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://fal.media/files/img.webp',
      expect.any(Object),
    )
    expect(result).toEqual({
      publicUrl: 'https://cdn.test.com/generations/u1/image/x.png',
      mimeType: 'image/webp',
    })
    fetchSpy.mockRestore()
  })

  it('falls back to image/png when the response omits content-type', async () => {
    // `new Response()` always sets content-type by default. Construct a
    // mock response with an empty Headers map to simulate an upstream that
    // strips the header.
    const headersWithout = new Headers()
    headersWithout.delete('content-type')
    const mockResponse = {
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('payload'))
          controller.close()
        },
      }),
      headers: headersWithout,
    } as unknown as Response

    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse)

    const result = await uploadFromHttpToR2({
      sourceUrl: 'https://fal.media/files/img.bin',
      key: 'k.png',
    })

    expect(result.mimeType).toBe('image/png')
    fetchSpy.mockRestore()
  })

  it('throws when the upstream fetch is not OK', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('nope', { status: 404 }))

    await expect(
      uploadFromHttpToR2({
        sourceUrl: 'https://fal.media/missing.png',
        key: 'k.png',
      }),
    ).rejects.toThrow(/404/)
    fetchSpy.mockRestore()
  })

  it('rejects private http URLs via the url-guard', async () => {
    await expect(
      uploadFromHttpToR2({
        sourceUrl: 'http://127.0.0.1/secret.png',
        key: 'k.png',
      }),
    ).rejects.toThrow(/Blocked private IPv4/)
  })
})
