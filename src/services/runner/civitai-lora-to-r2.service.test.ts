/**
 * 真 Civitai 查校验和 + 真平台 token 读取；只假边界：R2 那几个函数、网络（`fetch`）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  createPresignedR2GetUrl,
  createPresignedR2PutUrl,
  getR2ObjectMetadata,
  R2SourceChecksumMismatchError,
  R2SourceHttpError,
  r2ObjectExists,
  uploadVerifiedHttpToR2,
} from '@/services/storage/r2'

import {
  RUNNER_LORA_MAX_BYTES,
  deriveOwnedRunnerLoraFilename,
  deriveRunnerLoraFilename,
  deriveRunnerHuggingFaceLoraFilename,
  ensureCivitaiLoraInR2,
  ensureHuggingFaceLoraInR2,
  ensureOwnedR2LoraInR2,
  extractCivitaiModelVersionId,
  parseHuggingFaceLoraReference,
  parseOwnedRunnerLoraReference,
  prepareRunnerLoras,
} from './civitai-lora-to-r2.service'

vi.mock('@/services/storage/r2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/storage/r2')>()),
  getR2ObjectMetadata: vi.fn(),
  r2ObjectExists: vi.fn(),
  uploadVerifiedHttpToR2: vi.fn(),
  createPresignedR2GetUrl: vi.fn(),
  createPresignedR2PutUrl: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const mockHead = vi.mocked(getR2ObjectMetadata)
const mockExists = vi.mocked(r2ObjectExists)
const mockUpload = vi.mocked(uploadVerifiedHttpToR2)
const mockPresign = vi.mocked(createPresignedR2GetUrl)
const mockPresignPut = vi.mocked(createPresignedR2PutUrl)
const mockFetch = vi.fn<typeof fetch>()
const PUBLISHED_SHA = 'ab'.repeat(32)
const CIVITAI_VERSIONS_API = 'https://civitai.com/api/v1/model-versions/'

/** Civitai 版本接口上，这一版的模型文件公布了这个 SHA-256。 */
let civitaiPublishes: Map<number, string>

const URL_3118200 = 'https://civitai.com/api/download/models/3118200'
const R2_KEY = 'runner-loras/civitai-3118200.safetensors'
const HF_URL =
  'https://huggingface.co/example/anima-style/resolve/abc123/styles/anima.safetensors'

describe('civitai-lora-to-r2.service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('CIVITAI_API_TOKEN', 'civitai-token')
    civitaiPublishes = new Map()
    mockFetch.mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith(CIVITAI_VERSIONS_API)) {
        const id = Number(url.slice(CIVITAI_VERSIONS_API.length))
        const sha = civitaiPublishes.get(id)
        return sha
          ? Response.json({
              id,
              name: 'v1',
              files: [{ type: 'Model', hashes: { SHA256: sha.toUpperCase() } }],
            })
          : new Response('not found', { status: 404 })
      }
      return new Response(null, { status: 302 })
    })
    vi.stubGlobal('fetch', mockFetch)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('derives a deterministic filename + version id', () => {
    expect(deriveRunnerLoraFilename(3118200)).toBe(
      'civitai-3118200.safetensors',
    )
    expect(extractCivitaiModelVersionId(URL_3118200)).toBe(3118200)
    expect(extractCivitaiModelVersionId('https://example.com/x')).toBeNull()
    expect(parseHuggingFaceLoraReference(HF_URL)).toEqual({
      repoId: 'example/anima-style',
      revision: 'abc123',
      filename: 'styles/anima.safetensors',
    })
    expect(
      parseHuggingFaceLoraReference(
        'https://huggingface.co/example/anima-style',
      ),
    ).toBeNull()
    expect(
      deriveRunnerHuggingFaceLoraFilename({
        repoId: 'example/anima-style',
        revision: 'abc123',
        filename: 'styles/anima.safetensors',
      }),
    ).toMatch(/^hf-[a-f0-9]{16}-anima\.safetensors$/)
  })

  it('throws INVALID_LORA_URL for a non-Civitai-download URL', async () => {
    await expect(
      ensureCivitaiLoraInR2('https://example.com/x'),
    ).rejects.toMatchObject({ code: 'INVALID_LORA_URL' })
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('skips the download when the LoRA is already in R2 (dedup)', async () => {
    mockExists.mockResolvedValue(true)

    const result = await ensureCivitaiLoraInR2(URL_3118200)

    expect(result).toEqual({
      filename: 'civitai-3118200.safetensors',
      r2Key: R2_KEY,
      downloaded: false,
    })
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('downloads Civitai→R2 with the platform token when not cached', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockResolvedValue({
      publicUrl: 'x',
      mimeType: 'application/octet-stream',
      sizeBytes: 123,
    })

    const result = await ensureCivitaiLoraInR2(URL_3118200)

    expect(result).toEqual({
      filename: 'civitai-3118200.safetensors',
      r2Key: R2_KEY,
      downloaded: true,
    })
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceUrl: URL_3118200,
        key: R2_KEY,
        fetchHeaders: {
          Authorization: 'Bearer civitai-token',
          'User-Agent': 'pixelvault-runner/1.0',
        },
        timeoutMs: 240_000,
        maxBytes: RUNNER_LORA_MAX_BYTES,
      }),
    )
  })

  it('checks the download against the SHA-256 Civitai publishes for the version', async () => {
    mockExists.mockResolvedValue(false)
    civitaiPublishes.set(3118200, PUBLISHED_SHA)
    mockUpload.mockResolvedValue({
      publicUrl: 'x',
      mimeType: 'application/octet-stream',
      sizeBytes: 123,
    })

    await ensureCivitaiLoraInR2(URL_3118200)

    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({ acceptedSha256s: [PUBLISHED_SHA] }),
    )
  })

  it('maps a published-checksum mismatch to CHECKSUM_MISMATCH without trying other tokens', async () => {
    mockExists.mockResolvedValue(false)
    civitaiPublishes.set(3118200, PUBLISHED_SHA)
    mockUpload.mockRejectedValue(
      new R2SourceChecksumMismatchError(R2_KEY, 'cd'.repeat(32)),
    )

    await expect(
      ensureCivitaiLoraInR2(URL_3118200, 'user-token'),
    ).rejects.toMatchObject({
      code: 'CHECKSUM_MISMATCH',
      message: expect.stringContaining('SHA-256 mismatch'),
    })
    expect(mockUpload).toHaveBeenCalledTimes(1)
  })

  it('falls back from an invalid user token to the platform token', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload
      .mockRejectedValueOnce(
        new Error(`Failed to fetch file for upload (401): ${URL_3118200}`),
      )
      .mockResolvedValueOnce({
        publicUrl: 'x',
        mimeType: 'application/octet-stream',
        sizeBytes: 123,
      })

    await ensureCivitaiLoraInR2(URL_3118200, 'user-civitai-token')

    expect(mockUpload).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        fetchHeaders: {
          Authorization: 'Bearer user-civitai-token',
          'User-Agent': 'pixelvault-runner/1.0',
        },
      }),
    )
    expect(mockUpload).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fetchHeaders: {
          Authorization: 'Bearer civitai-token',
          'User-Agent': 'pixelvault-runner/1.0',
        },
      }),
    )
  })

  it('omits the auth header when no platform token is configured', async () => {
    mockExists.mockResolvedValue(false)
    vi.stubEnv('CIVITAI_API_TOKEN', undefined)
    mockUpload.mockResolvedValue({
      publicUrl: 'x',
      mimeType: 'application/octet-stream',
      sizeBytes: 1,
    })

    await ensureCivitaiLoraInR2(URL_3118200)

    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        fetchHeaders: { 'User-Agent': 'pixelvault-runner/1.0' },
      }),
    )
  })

  it('wraps a download failure as DOWNLOAD_FAILED', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(new Error('boom'))

    await expect(ensureCivitaiLoraInR2(URL_3118200)).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
    })
  })

  it('classifies exhausted Civitai authentication attempts as AUTH_REQUIRED', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new Error(`Failed to fetch file for upload (401): ${URL_3118200}`),
    )

    await expect(
      ensureCivitaiLoraInR2(URL_3118200, 'expired-user-token'),
    ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
  })

  it('classifies Civitai 403 Early Access as EARLY_ACCESS with deadline instead of AUTH_REQUIRED', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new R2SourceHttpError(
        403,
        URL_3118200,
        '{"error":"Early Access","deadline":"2026-12-09T09:21:56.490Z","message":"This asset is in Early Access. You can use Buzz access it now!"}',
      ),
    )

    await expect(
      ensureCivitaiLoraInR2(URL_3118200, 'user-civitai-token'),
    ).rejects.toMatchObject({
      code: 'EARLY_ACCESS',
      message: expect.stringContaining('2026-12-09T09:21:56.490Z'),
    })
  })

  it('fails fast with DOWNLOAD_DISABLED when Civitai says the creator disabled downloads', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new R2SourceHttpError(
        401,
        URL_3118200,
        '{"message":"The creator of this asset has disabled downloads on this file"}',
      ),
    )

    await expect(
      ensureCivitaiLoraInR2(URL_3118200, 'user-civitai-token'),
    ).rejects.toMatchObject({ code: 'DOWNLOAD_DISABLED' })
    expect(mockUpload).toHaveBeenCalledTimes(1)
  })

  it('classifies plain 403 Forbidden as ACCESS_DENIED rather than expired token', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new R2SourceHttpError(403, URL_3118200, '<html>Access denied</html>'),
    )

    await expect(
      ensureCivitaiLoraInR2(URL_3118200, 'user-civitai-token'),
    ).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
      message: expect.stringContaining('403 Forbidden'),
    })
  })

  it('maps oversized remote files to TOO_LARGE (base checkpoint mis-attached as LoRA)', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new Error(
        `Remote file exceeds maximum size of ${RUNNER_LORA_MAX_BYTES} bytes (declared 4182218328).`,
      ),
    )

    await expect(ensureHuggingFaceLoraInR2(HF_URL)).rejects.toMatchObject({
      code: 'TOO_LARGE',
      message: expect.stringContaining('3988 MB, over the 2048 MB limit'),
    })
  })

  it('says only "over the limit" when the download was cut off without a declared size', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new Error(
        `Remote file exceeds maximum size of ${RUNNER_LORA_MAX_BYTES} bytes (stopped at ${RUNNER_LORA_MAX_BYTES + 65536}).`,
      ),
    )

    await expect(ensureCivitaiLoraInR2(URL_3118200)).rejects.toMatchObject({
      code: 'TOO_LARGE',
      message: expect.stringMatching(
        /^Runner LoRA is over the 2048 MB limit\./,
      ),
    })
  })

  it('caches a public Hugging Face LoRA without a provider token', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockResolvedValue({
      publicUrl: 'x',
      mimeType: 'application/octet-stream',
      sizeBytes: 123,
    })

    const result = await ensureHuggingFaceLoraInR2(HF_URL)

    expect(result.filename).toMatch(/^hf-[a-f0-9]{16}-anima\.safetensors$/)
    expect(result.r2Key).toBe(`runner-loras/${result.filename}`)
    expect(result.downloaded).toBe(true)
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceUrl: HF_URL,
        key: result.r2Key,
        maxBytes: RUNNER_LORA_MAX_BYTES,
      }),
    )
    expect(mockUpload.mock.calls[0]?.[0]).not.toHaveProperty('fetchHeaders')
    expect(mockUpload.mock.calls[0]?.[0]?.acceptedSha256s).toBeUndefined()
  })

  it('checks a Hugging Face LoRA against the SHA-256 in x-linked-etag', async () => {
    mockExists.mockResolvedValue(false)
    mockFetch.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { 'x-linked-etag': `"${PUBLISHED_SHA.toUpperCase()}"` },
      }),
    )
    mockUpload.mockResolvedValue({
      publicUrl: 'x',
      mimeType: 'application/octet-stream',
      sizeBytes: 123,
    })

    await ensureHuggingFaceLoraInR2(HF_URL)

    expect(mockFetch).toHaveBeenCalledWith(
      HF_URL,
      expect.objectContaining({ method: 'HEAD', redirect: 'manual' }),
    )
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({ acceptedSha256s: [PUBLISHED_SHA] }),
    )
  })

  it('maps a Hugging Face checksum mismatch to CHECKSUM_MISMATCH', async () => {
    mockExists.mockResolvedValue(false)
    mockUpload.mockRejectedValue(
      new R2SourceChecksumMismatchError('runner-loras/hf', 'cd'.repeat(32)),
    )

    await expect(ensureHuggingFaceLoraInR2(HF_URL)).rejects.toMatchObject({
      code: 'CHECKSUM_MISMATCH',
    })
  })

  it('rejects Hugging Face repository pages and non-SafeTensors files', async () => {
    await expect(
      ensureHuggingFaceLoraInR2('https://huggingface.co/example/anima-style'),
    ).rejects.toMatchObject({ code: 'INVALID_LORA_URL' })
    await expect(
      ensureHuggingFaceLoraInR2(
        'https://huggingface.co/example/anima-style/resolve/main/adapter.bin',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_LORA_URL' })
    expect(mockUpload).not.toHaveBeenCalled()
  })

  describe('owned R2 LoRA weights', () => {
    const OWN_BASE = 'https://cdn.anteisuba.com'
    const OWN_KEY = 'lora-weights/user-1/local-anima.safetensors'
    const OWN_URL = `${OWN_BASE}/${OWN_KEY}`

    beforeEach(() => {
      vi.stubEnv('NEXT_PUBLIC_STORAGE_BASE_URL', OWN_BASE)
    })

    it('parses only lora-weights/<userId>/<file>.safetensors on our bucket', () => {
      expect(parseOwnedRunnerLoraReference(OWN_URL)).toEqual({
        key: OWN_KEY,
        ownerUserId: 'user-1',
        basename: 'local-anima.safetensors',
      })
      expect(
        parseOwnedRunnerLoraReference(`${OWN_BASE}/generations/user-1/a.png`),
      ).toBeNull()
      expect(
        parseOwnedRunnerLoraReference(`${OWN_BASE}/lora-weights/user-1/a.bin`),
      ).toBeNull()
      expect(
        parseOwnedRunnerLoraReference(
          'https://evil.example/lora-weights/user-1/a.safetensors',
        ),
      ).toBeNull()
      expect(deriveOwnedRunnerLoraFilename(OWN_KEY)).toMatch(
        /^pv-lora-[a-f0-9]{16}\.safetensors$/,
      )
    })

    it('allows the owner to reuse their R2 weight without re-uploading', async () => {
      mockHead.mockResolvedValue({
        sizeBytes: 120 * 1024 * 1024,
        mimeType: 'application/octet-stream',
      })

      const result = await ensureOwnedR2LoraInR2(OWN_URL, {
        requesterUserId: 'user-1',
      })

      expect(result).toEqual({
        filename: deriveOwnedRunnerLoraFilename(OWN_KEY),
        r2Key: OWN_KEY,
        downloaded: false,
      })
      expect(mockUpload).not.toHaveBeenCalled()
    })

    it('allows another user only when the stored LoRA is marked public', async () => {
      mockHead.mockResolvedValue({
        sizeBytes: 80 * 1024 * 1024,
        mimeType: 'application/octet-stream',
      })

      const publicResult = await ensureOwnedR2LoraInR2(OWN_URL, {
        requesterUserId: 'user-2',
        isPublicStorageKey: async () => true,
      })
      expect(publicResult.r2Key).toBe(OWN_KEY)

      await expect(
        ensureOwnedR2LoraInR2(OWN_URL, {
          requesterUserId: 'user-2',
          isPublicStorageKey: async () => false,
        }),
      ).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
    })

    it('rejects missing or oversized owned R2 weights', async () => {
      mockHead.mockRejectedValueOnce(new Error('NotFound'))
      await expect(
        ensureOwnedR2LoraInR2(OWN_URL, { requesterUserId: 'user-1' }),
      ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })

      mockHead.mockResolvedValueOnce({
        sizeBytes: RUNNER_LORA_MAX_BYTES + 1,
        mimeType: 'application/octet-stream',
      })
      await expect(
        ensureOwnedR2LoraInR2(OWN_URL, { requesterUserId: 'user-1' }),
      ).rejects.toMatchObject({ code: 'TOO_LARGE' })
    })

    it('presigns Civitai, Hugging Face, and own-R2 LoRAs together in order', async () => {
      mockExists.mockResolvedValue(true)
      mockHead.mockResolvedValue({
        sizeBytes: 50 * 1024 * 1024,
        mimeType: 'application/octet-stream',
      })
      mockPresign.mockImplementation(async ({ key }) => `https://r2/${key}?sig`)

      const specs = await prepareRunnerLoras(
        [
          { url: URL_3118200, scale: 0.7 },
          { url: OWN_URL, scale: 0.9 },
          { url: HF_URL, scale: null },
        ],
        null,
        { requesterUserId: 'user-1' },
      )

      expect(specs).toHaveLength(3)
      expect(specs[0]?.filename).toBe('civitai-3118200.safetensors')
      expect(specs[1]).toEqual({
        filename: deriveOwnedRunnerLoraFilename(OWN_KEY),
        downloadUrl: `https://r2/${OWN_KEY}?sig`,
        scale: 0.9,
      })
      expect(specs[2]?.filename).toMatch(/^hf-[a-f0-9]{16}-anima\.safetensors$/)
    })
  })

  describe('prepareRunnerLoras', () => {
    it('ensures each LoRA in R2 and returns filename + presigned URL + scale, in order', async () => {
      mockExists.mockResolvedValue(true) // both cached
      mockPresign.mockImplementation(async ({ key }) => `https://r2/${key}?sig`)

      const specs = await prepareRunnerLoras([
        { url: 'https://civitai.com/api/download/models/111', scale: 0.9 },
        { url: HF_URL, scale: null },
      ])

      expect(specs).toHaveLength(2)
      expect(specs[0]).toEqual({
        filename: 'civitai-111.safetensors',
        downloadUrl: 'https://r2/runner-loras/civitai-111.safetensors?sig',
        scale: 0.9,
      })
      expect(specs[1]).toMatchObject({
        filename: expect.stringMatching(/^hf-[a-f0-9]{16}-anima\.safetensors$/),
        downloadUrl: expect.stringMatching(/^https:\/\/r2\/runner-loras\/hf-/),
        scale: 1,
      })
    })

    it('offloads uncached public Civitai and Hugging Face LoRAs to Modal direct fetch with R2 backfill PUT', async () => {
      mockExists.mockResolvedValue(false)
      mockPresignPut.mockImplementation(
        async ({ key }) => `https://r2/${key}?put-sig`,
      )
      mockFetch.mockImplementation(async (input) => {
        const url = String(input)
        if (url.startsWith(CIVITAI_VERSIONS_API)) {
          const id = Number(url.slice(CIVITAI_VERSIONS_API.length))
          return Response.json({
            id,
            name: 'v1',
            files: [
              {
                type: 'Model',
                hashes: { SHA256: PUBLISHED_SHA.toUpperCase() },
              },
            ],
          })
        }
        return new Response(null, {
          status: 302,
          headers: { 'x-linked-etag': `"${PUBLISHED_SHA}"` },
        })
      })

      const specs = await prepareRunnerLoras([
        { url: 'https://civitai.com/api/download/models/111', scale: 0.9 },
        { url: HF_URL, scale: 0.5 },
      ])

      expect(mockUpload).not.toHaveBeenCalled()
      expect(specs[0]).toEqual({
        filename: 'civitai-111.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/111',
        scale: 0.9,
        source: 'civitai',
        sha256: PUBLISHED_SHA,
        r2CachePutUrl:
          'https://r2/runner-loras/civitai-111.safetensors?put-sig',
      })
      expect(specs[1]).toMatchObject({
        filename: expect.stringMatching(/^hf-[a-f0-9]{16}-anima\.safetensors$/),
        downloadUrl: HF_URL,
        scale: 0.5,
        source: 'huggingface',
        sha256: PUBLISHED_SHA,
        r2CachePutUrl: expect.stringMatching(
          /^https:\/\/r2\/runner-loras\/hf-.*\?put-sig$/,
        ),
      })
    })

    // 带用户个人 Civitai token 时留在服务端并行进 R2（不把用户密钥发给 Worker/Modal）。
    it('downloads uncached user-token Civitai LoRAs in parallel and keeps their order', async () => {
      mockExists.mockResolvedValue(false)
      mockPresign.mockImplementation(async ({ key }) => `https://r2/${key}?sig`)
      const started: string[] = []
      const release: Array<() => void> = []
      mockUpload.mockImplementation(({ key }) => {
        started.push(key)
        return new Promise((resolve) =>
          release.push(() =>
            resolve({ publicUrl: key, mimeType: 'x', sizeBytes: 1 }),
          ),
        )
      })

      const pending = prepareRunnerLoras(
        [
          { url: 'https://civitai.com/api/download/models/111', scale: 0.9 },
          { url: 'https://civitai.com/api/download/models/222', scale: 0.5 },
        ],
        'user-private-token',
      )
      await vi.waitFor(() => expect(started).toHaveLength(2))
      release[1]!()
      release[0]!()

      expect((await pending).map((spec) => spec.filename)).toEqual([
        'civitai-111.safetensors',
        'civitai-222.safetensors',
      ])
    })

    it('propagates a per-LoRA failure', async () => {
      mockExists.mockResolvedValue(false)
      mockUpload.mockRejectedValue(new Error('boom'))

      await expect(
        prepareRunnerLoras([{ url: URL_3118200, scale: 1 }], 'user-token'),
      ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
    })

    it('preserves optional SDXL clipScale on both cached and offloaded Runner LoRA specs', async () => {
      mockExists.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      mockPresign.mockResolvedValue(
        'https://r2/runner-loras/civitai-111.safetensors?sig',
      )
      mockPresignPut.mockResolvedValue('https://r2/runner-loras/hf-put?sig')
      mockFetch.mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { 'x-linked-etag': `"${PUBLISHED_SHA}"` },
        }),
      )

      const specs = await prepareRunnerLoras([
        {
          url: 'https://civitai.com/api/download/models/111',
          scale: 0.9,
          clipScale: 0.4,
        },
        { url: HF_URL, scale: 0.8, clipScale: 0 },
      ])

      expect(specs[0]).toMatchObject({ scale: 0.9, clipScale: 0.4 })
      expect(specs[1]).toMatchObject({ scale: 0.8, clipScale: 0 })
    })
  })
})
