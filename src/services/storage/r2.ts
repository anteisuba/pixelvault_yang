import 'server-only'

import { createHash, randomBytes } from 'node:crypto'
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { z } from 'zod'
import { readImageHeader } from '@/lib/image-header'
import { logger } from '@/lib/logger'
import { storableMimeType } from '@/lib/storable-mime'
import { withRetry } from '@/lib/with-retry'
import { EXECUTION_WORKER } from '@/constants/execution'
import { createInternalExecutionHeaders } from '@/lib/signature-verifiers/internal-execution'
import { assertSafeUrl, safeFetch } from '@/lib/url-guard'

// ─── R2 Client ────────────────────────────────────────────────────

const r2 = new S3Client({
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  region: 'auto',
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
})

// ─── Storage Key ──────────────────────────────────────────────────

/**
 * Generate a unique R2 storage key for a given output type, scoped to the user.
 * Format: generations/{userId}/image/YYYY-MM-DD_<24-char random>.png
 */
export function generateStorageKey(
  outputType: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'MODEL_3D',
  userId: string,
  mediaFormat?: string,
): string {
  const date = new Date().toISOString().slice(0, 10) // YYYY-MM-DD
  const random = randomBytes(12).toString('hex') // 24-char cryptographically secure

  if (outputType === 'AUDIO') {
    const supportedAudioExtensions = new Set([
      'mp3',
      'wav',
      'opus',
      'm4a',
      'flac',
      'ogg',
      'webm',
    ])
    const ext =
      mediaFormat && supportedAudioExtensions.has(mediaFormat)
        ? mediaFormat
        : 'mp3'
    return `generations/${userId}/audio/${date}_${random}.${ext}`
  }

  if (outputType === 'MODEL_3D') {
    return `generations/${userId}/model_3d/${date}_${random}.glb`
  }

  const subdir = outputType === 'VIDEO' ? 'video' : 'image'
  const ext =
    outputType === 'VIDEO'
      ? mediaFormat === 'webm'
        ? 'webm'
        : mediaFormat === 'mov'
          ? 'mov'
          : 'mp4'
      : mediaFormat === 'svg' || mediaFormat === 'gif'
        ? mediaFormat
        : 'png'
  return `generations/${userId}/${subdir}/${date}_${random}.${ext}`
}

// ─── Magic-Byte Image Validation ──────────────────────────────────

const FORMAT_TO_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

/**
 * Verify the *real* format of an image buffer via its magic bytes and
 * return a trusted MIME type. Use this on every code path that accepts an
 * image from a client — `fetchAsBuffer` only reads the claimed MIME from a
 * data URL header or HTTP `content-type`, both of which the user controls.
 *
 * Throws when the buffer is not a decodable raster image in the allowed
 * set. Defaults to `{ jpeg, png, webp, gif }` — SVG is intentionally
 * excluded because it can carry inline scripts.
 */
export async function detectTrustedImageMime(
  buffer: Buffer,
  allowedFormats: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp', 'gif']),
): Promise<{
  format: string
  mimeType: string
  width: number
  height: number
}> {
  const header = readImageHeader(buffer)
  if (!header) throw new Error('Unsupported or corrupted image file')
  const { format, width, height } = header
  if (!allowedFormats.has(format)) {
    throw new Error(
      `Unsupported image format: ${format}. Allowed: ${[...allowedFormats].join(', ')}`,
    )
  }
  return {
    format,
    mimeType: FORMAT_TO_MIME[format] ?? `image/${format}`,
    width,
    height,
  }
}

// ─── Fetch as Buffer ──────────────────────────────────────────────

/** 没写 `maxBytes` 时最多收多少：装得下任何一张供应商收的参考图。 */
const FETCH_DEFAULT_MAX_BYTES = 50 * 1024 * 1024
/** 没写 `timeoutMs` 时整次下载最多多久。 */
const FETCH_DEFAULT_TIMEOUT_MS = 30_000

export interface FetchAsBufferOptions {
  headers?: Record<string, string>
  signal?: AbortSignal
  /**
   * Hard cap on the resolved buffer size, in bytes. Applied for both
   * `data:` URLs and remote URLs (checked against `Content-Length`, then
   * counted while reading: the download stops at the cap). Callers that
   * expect larger files must say so.
   */
  maxBytes?: number
  /** Whole-download deadline, on top of `signal`. */
  timeoutMs?: number
}

const DATA_URL_PREFIX = 'data:'
const DATA_URL_BASE64_MARKER = 'base64'

function parseBase64DataUrl(url: string): {
  mimeType: string
  base64Data: string
} {
  const commaIndex = url.indexOf(',')
  if (commaIndex <= DATA_URL_PREFIX.length) throw new Error('Invalid data URL')

  const metadata = url.slice(DATA_URL_PREFIX.length, commaIndex)
  const base64Data = url.slice(commaIndex + 1)
  const metadataParts = metadata.split(';')
  const mimeType = metadataParts[0]
  const isBase64 = metadataParts
    .slice(1)
    .some((part) => part.toLowerCase() === DATA_URL_BASE64_MARKER)

  if (!mimeType || !isBase64 || !base64Data) {
    throw new Error('Invalid data URL')
  }

  return { mimeType, base64Data }
}

/** 边读边数，超过 `maxBytes` 就断开，不把整个响应体收进内存再比。 */
async function readBodyWithin(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks, received)
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error(
        `Image exceeds maximum size of ${maxBytes} bytes (stopped at ${received}).`,
      )
    }
    chunks.push(value)
  }
}

/**
 * Normalize an image URL to a Buffer + mimeType pair.
 * Handles both base64 data URLs and plain http(s) URLs.
 */
export async function fetchAsBuffer(
  url: string,
  options: FetchAsBufferOptions = {},
): Promise<{ buffer: Buffer; mimeType: string }> {
  const {
    headers,
    signal,
    maxBytes = FETCH_DEFAULT_MAX_BYTES,
    timeoutMs = FETCH_DEFAULT_TIMEOUT_MS,
  } = options
  signal?.throwIfAborted()

  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new Error('Invalid maxBytes option.')
  }

  if (url.startsWith(DATA_URL_PREFIX)) {
    const { mimeType, base64Data } = parseBase64DataUrl(url)
    const buffer = Buffer.from(base64Data, 'base64')
    if (buffer.byteLength > maxBytes) {
      throw new Error(
        `Image exceeds maximum size of ${maxBytes} bytes (got ${buffer.byteLength}).`,
      )
    }
    return { buffer, mimeType }
  }

  const deadline = AbortSignal.timeout(timeoutMs)
  const response = await safeFetch(url, {
    allowedProtocols: ['http:', 'https:'],
    ...(headers && { headers }),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  if (!response.ok) {
    throw new Error(`Failed to fetch image (${response.status}): ${url}`)
  }

  const declared = Number.parseInt(
    response.headers.get('content-length') ?? '',
    10,
  )
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(
      `Image exceeds maximum size of ${maxBytes} bytes (declared ${declared}).`,
    )
  }

  const buffer = await readBodyWithin(response, maxBytes)
  signal?.throwIfAborted()
  const mimeType = response.headers.get('content-type') ?? 'image/png'

  return { buffer, mimeType }
}

// ─── Upload to R2 ─────────────────────────────────────────────────

/**
 * Upload a Buffer to Cloudflare R2 and return the public URL.
 */
export async function uploadToR2(params: {
  data: Buffer
  key: string
  mimeType: string
}): Promise<string> {
  const mimeType = storableMimeType(params.mimeType)
  await withRetry(
    () =>
      r2.send(
        new PutObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
          Body: params.data,
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      ),
    { maxAttempts: 3, baseDelayMs: 500, label: 'r2.upload' },
  )

  logger.info('Uploaded to R2', { key: params.key, mimeType })
  return `${process.env.NEXT_PUBLIC_STORAGE_BASE_URL}/${params.key}`
}

export function getR2PublicUrl(key: string): string {
  const baseUrl = process.env.NEXT_PUBLIC_STORAGE_BASE_URL
  if (!baseUrl) {
    throw new Error('NEXT_PUBLIC_STORAGE_BASE_URL is required')
  }

  return `${baseUrl.replace(/\/$/, '')}/${key}`
}

/**
 * 直传链接。类型和大小都签进链接里：上传的一方发的跟说好的不一样，R2 回 403。
 * ⚠ SDK 默认不签 `Content-Type`（`ContentType` 只写在命令里拦不住任何人），所以要点名；
 *   `Content-Length` 给了就会签。
 */
export async function createPresignedR2PutUrl(params: {
  key: string
  mimeType: string
  expiresInSeconds: number
  cacheControl?: string
  /** 正好多少字节。⚠ 给用户用的链接必须传；只有自家 Worker 传产物、事先不知道大小时才省。 */
  contentLength?: number
}): Promise<string> {
  return await getSignedUrl(
    r2,
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: params.key,
      ContentType: storableMimeType(params.mimeType),
      ContentLength: params.contentLength,
      ...(params.cacheControl ? { CacheControl: params.cacheControl } : {}),
      IfNoneMatch: '*',
    }),
    {
      expiresIn: params.expiresInSeconds,
      signableHeaders: new Set(['content-type']),
    },
  )
}

/**
 * 预签名 GET —— 两个用途：
 * 1. v2 runner：app 为 R2 里的 LoRA 生成短时效下载链，交给 Cloudflare Worker
 *    塞进 runner job，Modal 上的 runner 据此从 R2 拉（worker 不需 R2 凭证）。
 * 2. `/api/download`：把自家资源的下载改成浏览器直连 R2 的 S3 端点，不再经
 *    Vercel 函数进出两次带宽。`contentDisposition` 走 SigV4 签名的
 *    `response-content-disposition` 查询参数——public bucket / custom domain
 *    (`cdn.anteisuba.com`) 不接受任意改头查询参数，presigned S3 端点接受。
 */
export async function createPresignedR2GetUrl(params: {
  key: string
  expiresInSeconds: number
  contentDisposition?: string
}): Promise<string> {
  return await getSignedUrl(
    r2,
    new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: params.key,
      ...(params.contentDisposition && {
        ResponseContentDisposition: params.contentDisposition,
      }),
    }),
    { expiresIn: params.expiresInSeconds },
  )
}

export async function getR2ObjectBuffer(params: {
  key: string
  maxBytes?: number
}): Promise<{ buffer: Buffer; mimeType?: string }> {
  const object = await withRetry(
    () =>
      r2.send(
        new GetObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
        }),
      ),
    { maxAttempts: 3, baseDelayMs: 500, label: 'r2.getObject' },
  )

  const declaredBytes = object.ContentLength
  if (
    params.maxBytes !== undefined &&
    declaredBytes !== undefined &&
    declaredBytes > params.maxBytes
  ) {
    throw new Error(
      `R2 object exceeds maximum size of ${params.maxBytes} bytes (declared ${declaredBytes}).`,
    )
  }

  if (!object.Body) {
    throw new Error(`R2 object body missing: ${params.key}`)
  }

  const bytes = await object.Body.transformToByteArray()
  const buffer = Buffer.from(bytes)
  if (params.maxBytes !== undefined && buffer.byteLength > params.maxBytes) {
    throw new Error(
      `R2 object exceeds maximum size of ${params.maxBytes} bytes (got ${buffer.byteLength}).`,
    )
  }

  return { buffer, mimeType: object.ContentType }
}

/** Read object facts without downloading its body. */
export async function getR2ObjectMetadata(params: {
  key: string
}): Promise<{ sizeBytes: number; mimeType?: string }> {
  const object = await withRetry(
    () =>
      r2.send(
        new HeadObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
        }),
      ),
    { maxAttempts: 3, baseDelayMs: 500, label: 'r2.headObject' },
  )

  if (object.ContentLength === undefined) {
    throw new Error(`R2 object size missing: ${params.key}`)
  }

  return { sizeBytes: object.ContentLength, mimeType: object.ContentType }
}

/** Download only a bounded byte range, used for large-file signature checks. */
export async function getR2ObjectRange(params: {
  key: string
  startByte: number
  endByteInclusive: number
}): Promise<{ buffer: Buffer; mimeType?: string }> {
  if (
    !Number.isSafeInteger(params.startByte) ||
    !Number.isSafeInteger(params.endByteInclusive) ||
    params.startByte < 0 ||
    params.endByteInclusive < params.startByte
  ) {
    throw new Error('Invalid R2 byte range')
  }

  const object = await withRetry(
    () =>
      r2.send(
        new GetObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
          Range: `bytes=${params.startByte}-${params.endByteInclusive}`,
        }),
      ),
    { maxAttempts: 3, baseDelayMs: 500, label: 'r2.getObjectRange' },
  )

  if (!object.Body) {
    throw new Error(`R2 object body missing: ${params.key}`)
  }

  const buffer = Buffer.from(await object.Body.transformToByteArray())
  const expectedMaxBytes = params.endByteInclusive - params.startByte + 1
  if (buffer.byteLength > expectedMaxBytes) {
    throw new Error(
      `R2 range response exceeds requested size of ${expectedMaxBytes} bytes.`,
    )
  }

  return { buffer, mimeType: object.ContentType }
}

// ─── Image Preview Derivatives ──────────────────────────────────

// Why these exist at all: `unoptimized: true` in next.config turned off
// on-demand `/_next/image` optimization (it made the Next server re-fetch
// large remote files and 500 during Studio browsing), so this pipeline
// pre-derives the variants on R2 instead. Both landed the same day.
// Keep that split in mind before touching sizes: raising a variant costs one
// Cloudflare Images transform at upload time (one billed unique transformation), and the bytes are then served by R2/CDN —
// nothing here ever routes back through Vercel's optimizer.
//
// `maxSize` caps the LONG edge, but grid tiles are square + `object-cover`,
// so what has to cover the tile is the SHORT edge. The old 384 had no live
// basis — it matched the largest entry in `images.imageSizes`, which the same
// `unoptimized: true` had already made inert.
//
// Live basis instead: the widest thumbnail consumer is the assets grid at
// `comfortable` density, measured at 336px per tile (1366px grid, 4 columns,
// 1920 viewport). At 768 a 16:9 source keeps a 432px short edge, so it still
// downscales into that tile instead of blowing up 1.56x like 384 did — and it
// stays cheaper than the 1280 preview this same function already encodes.
// Retina at `comfortable` remains slightly upscaled; going further would
// start to defeat the point of a thumbnail on a grid of hundreds of tiles.
const IMAGE_PREVIEW_VARIANTS = {
  thumbnail: { maxSize: 768, quality: 78 },
  preview: { maxSize: 1280, quality: 82 },
} as const

type ImagePreviewVariant = keyof typeof IMAGE_PREVIEW_VARIANTS

export interface ImagePreviewAssets {
  thumbnailUrl: string
  thumbnailStorageKey: string
  previewUrl: string
  previewStorageKey: string
  /**
   * Worker 用 Images `.info()` 解出来的源图真像素；读不出（SVG 等）/ 旧版 worker = null。
   * 作品记录里的宽高可能是按请求比例估的（Gemini 16:9 估 1792×1024、实出 1376×768）。
   */
  sourceSize: { width: number; height: number } | null
}

const ImageDerivativesResponseSchema = z.object({
  data: z
    .object({
      source: z
        .object({
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        })
        .nullish()
        .catch(null),
    })
    .nullish(),
})

function buildImageDerivativeStorageKey(
  sourceKey: string,
  variant: ImagePreviewVariant,
): string {
  return buildDerivativeStorageKey(sourceKey, variant)
}

function buildDerivativeStorageKey(sourceKey: string, suffix: string): string {
  const slashIndex = sourceKey.lastIndexOf('/')
  const directory = slashIndex >= 0 ? sourceKey.slice(0, slashIndex + 1) : ''
  const filename = slashIndex >= 0 ? sourceKey.slice(slashIndex + 1) : sourceKey
  const basename = filename.replace(/\.[^.]+$/, '') || filename
  return `${directory}${basename}.${suffix}.webp`
}

/**
 * 小图交给 execution Worker 用 Cloudflare Images 做（2026-11-03）：网站函数里 sharp
 * 解码大图再编码两次是 Vercel CPU 的最大头，也挡着网站搬去 Workers。Worker 从 R2
 * （或给定 URL）读源图，按每个尺寸缩成 WebP 写回 R2 的 `key`；这里只管定 key 和拼公网地址。
 * `fit: scale-down` = 长边封顶、⛔ 放大，和原来 sharp 的 `inside + withoutEnlargement` 一致。
 */
type ImageDerivativeSource =
  | { key: string }
  | { url: string; headers?: Record<string, string> }

async function requestImageDerivatives(
  source: ImageDerivativeSource,
  variants: Array<{ key: string; maxSize: number; quality: number }>,
): Promise<{ sourceSize: { width: number; height: number } | null }> {
  const baseUrl = process.env.EXECUTION_WORKER_BASE_URL
  const secret = process.env.INTERNAL_CALLBACK_SECRET
  if (!baseUrl || !secret) {
    throw new Error(
      'Image derivatives need EXECUTION_WORKER_BASE_URL and INTERNAL_CALLBACK_SECRET',
    )
  }
  const url = `${baseUrl.replace(/\/$/, '')}${EXECUTION_WORKER.IMAGE_DERIVATIVES_PATH}`
  const body = JSON.stringify({ source, variants })
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...createInternalExecutionHeaders({ body, method: 'POST', url, secret }),
    },
    body,
    signal: AbortSignal.timeout(EXECUTION_WORKER.IMAGE_DERIVATIVES_TIMEOUT_MS),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(
      `Image derivatives failed (${response.status}): ${detail.slice(0, 200)}`,
    )
  }
  // 小图已写好；回包读不懂只是少了真像素，⛔ 因此判失败。
  const payload: unknown = await response.json().catch(() => null)
  const parsed = ImageDerivativesResponseSchema.safeParse(payload)
  return {
    sourceSize: parsed.success ? (parsed.data.data?.source ?? null) : null,
  }
}

/**
 * Thumbnail-only derivative for user uploads. Unlike generated images (which
 * keep both a 1280px preview and a 768px thumbnail), a stored upload serves
 * its full original in the detail view, so only the grid-tile thumbnail is
 * worth deriving — it keeps a dense asset grid of hundreds of high-res
 * originals from downloading multi-MB files per tile.
 *
 * ⚠ 源图必须已经在 R2 的 `sourceStorageKey` 上（Worker 从 R2 读）。
 */
export async function createImageThumbnailAsset(params: {
  sourceStorageKey: string
}): Promise<{ thumbnailUrl: string; thumbnailStorageKey: string }> {
  const thumbnailStorageKey = buildImageDerivativeStorageKey(
    params.sourceStorageKey,
    'thumbnail',
  )
  await requestImageDerivatives({ key: params.sourceStorageKey }, [
    { key: thumbnailStorageKey, ...IMAGE_PREVIEW_VARIANTS.thumbnail },
  ])
  return {
    thumbnailUrl: getR2PublicUrl(thumbnailStorageKey),
    thumbnailStorageKey,
  }
}

/** ⚠ 源图必须已经在 R2 的 `sourceStorageKey` 上（Worker 从 R2 读）。 */
export async function createImagePreviewAssets(params: {
  sourceStorageKey: string
}): Promise<ImagePreviewAssets> {
  const thumbnailStorageKey = buildImageDerivativeStorageKey(
    params.sourceStorageKey,
    'thumbnail',
  )
  const previewStorageKey = buildImageDerivativeStorageKey(
    params.sourceStorageKey,
    'preview',
  )
  const { sourceSize } = await requestImageDerivatives(
    { key: params.sourceStorageKey },
    [
      { key: thumbnailStorageKey, ...IMAGE_PREVIEW_VARIANTS.thumbnail },
      { key: previewStorageKey, ...IMAGE_PREVIEW_VARIANTS.preview },
    ],
  )
  return {
    thumbnailUrl: getR2PublicUrl(thumbnailStorageKey),
    thumbnailStorageKey,
    previewUrl: getR2PublicUrl(previewStorageKey),
    previewStorageKey,
    sourceSize,
  }
}

// ─── Video Poster Derivative ────────────────────────────────────

const VIDEO_POSTER_MAX_SIZE = 768
const VIDEO_POSTER_QUALITY = 80

export interface VideoPosterAsset {
  thumbnailUrl: string
  thumbnailStorageKey: string
}

/** 服务商给的封面图（可能要带鉴权头）→ Worker 取图缩成 WebP 海报，存在视频 key 旁边。 */
export async function createVideoPosterAsset(params: {
  sourceUrl: string
  sourceStorageKey: string
  fetchHeaders?: Record<string, string>
}): Promise<VideoPosterAsset> {
  assertSafeUrl(params.sourceUrl)
  const posterStorageKey = buildDerivativeStorageKey(
    params.sourceStorageKey,
    'thumbnail',
  )
  await requestImageDerivatives(
    { url: params.sourceUrl, headers: params.fetchHeaders },
    [
      {
        key: posterStorageKey,
        maxSize: VIDEO_POSTER_MAX_SIZE,
        quality: VIDEO_POSTER_QUALITY,
      },
    ],
  )
  return {
    thumbnailUrl: getR2PublicUrl(posterStorageKey),
    thumbnailStorageKey: posterStorageKey,
  }
}

// ─── Same-Origin Storage URL Detection ────────────────────────────

/**
 * Hostnames whose objects already live in our R2 bucket. Used to short-circuit
 * re-uploads when a provider's reference image is already a URL we own — we
 * can reuse it directly instead of fetching + re-uploading to a fresh key.
 */
function ownedStorageHostnames(): Set<string> {
  const hosts = new Set<string>()
  const base = process.env.NEXT_PUBLIC_STORAGE_BASE_URL
  if (base) {
    try {
      hosts.add(new URL(base).hostname.toLowerCase())
    } catch {
      // ignore malformed env
    }
  }
  // Legacy r2.dev domain — existing rows in DB still reference this and it is
  // still our bucket, just a different public CDN host.
  hosts.add('pub-5346558f8dc549f9ba5217489fe5395e.r2.dev')
  return hosts
}

/**
 * Resolve a public CDN URL back into the bucket key it was served from, or
 * `null` when the URL isn't one of ours. Callers that already hold an object
 * in R2 use this to reach it through the S3 API (presign / GetObject) instead
 * of round-tripping through the public CDN.
 */
export function parseOwnedStorageKey(url: string): string | null {
  if (!isOwnedStorageUrl(url)) return null

  let key: string
  try {
    const pathname = new URL(url).pathname
    const base = process.env.NEXT_PUBLIC_STORAGE_BASE_URL
    // The public base may itself carry a path prefix; the key is what follows it.
    const basePath = base ? new URL(base).pathname.replace(/\/+$/, '') : ''
    const relative =
      basePath && pathname.startsWith(`${basePath}/`)
        ? pathname.slice(basePath.length)
        : pathname
    key = decodeURIComponent(relative.replace(/^\/+/, ''))
  } catch {
    return null
  }

  if (!key || key.includes('..')) return null
  return key
}

export function isOwnedStorageUrl(url: string): boolean {
  if (!url || url.startsWith('data:')) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return ownedStorageHostnames().has(parsed.hostname.toLowerCase())
}

// ─── Stream Upload to R2 (for large files like video) ────────────

/**
 * Stream-upload a remote URL directly to R2 using multipart upload.
 * Avoids loading the entire file into memory (prevents OOM for large videos).
 *
 * The `onProgress` callback (when provided) fires repeatedly during upload,
 * approximately once per `partSize` chunk completed. The `total` value is
 * taken from the source response's `content-length` header when present and
 * may be 0 if the provider doesn't advertise it.
 *
 * `concurrency` controls how many multipart parts are in flight at once. The
 * default of 1 preserves the previous (conservative) behaviour the video
 * pipeline was tuned against. Callers shipping large files where bandwidth
 * is the bottleneck (e.g. 100MB+ GLBs from fal) should pass 4+.
 */
export async function streamUploadToR2(params: {
  sourceUrl: string
  key: string
  mimeType: string
  fetchHeaders?: Record<string, string>
  onProgress?: (loaded: number, total: number) => void
  concurrency?: number
  partSizeBytes?: number
}): Promise<{ publicUrl: string; sizeBytes: number }> {
  assertSafeUrl(params.sourceUrl, { allowedProtocols: ['http:', 'https:'] })
  const mimeType = storableMimeType(params.mimeType)

  // Wrap entire fetch+upload in retry — stream can't be partially retried,
  // so we retry the full operation on transient failures
  return withRetry(
    async () => {
      const response = await safeFetch(params.sourceUrl, {
        allowedProtocols: ['http:', 'https:'],
        headers: params.fetchHeaders,
      })
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to fetch video for upload (${response.status}): ${params.sourceUrl}`,
        )
      }

      const contentLength = response.headers.get('content-length')
      const totalHint = contentLength ? Number.parseInt(contentLength, 10) : 0

      const upload = new Upload({
        client: r2,
        params: {
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
          Body: response.body as ReadableStream,
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        },
        queueSize: params.concurrency ?? 1,
        partSize: params.partSizeBytes ?? 5 * 1024 * 1024,
      })

      if (params.onProgress) {
        const onProgress = params.onProgress
        upload.on('httpUploadProgress', (progress) => {
          const loaded = progress.loaded ?? 0
          const total = progress.total ?? totalHint
          onProgress(loaded, total)
        })
      }

      await upload.done()

      logger.info('Stream uploaded to R2', {
        key: params.key,
        sizeBytes: totalHint,
        mimeType,
      })

      return {
        publicUrl: `${process.env.NEXT_PUBLIC_STORAGE_BASE_URL}/${params.key}`,
        sizeBytes: totalHint,
      }
    },
    { maxAttempts: 2, baseDelayMs: 2000, label: 'r2.streamUpload' },
  )
}

// ─── Fetch + Stream Upload (provider HTTP URL → R2) ──────────────

/**
 * Fetch a remote HTTP image and stream it straight into R2.
 *
 * Compared to `fetchAsBuffer` + `uploadToR2`, this pipelines the download and
 * upload (no full-image buffer sits in lambda memory between the two), and
 * returns the response's `content-type` so callers don't need to read headers
 * separately. For the image generation hot path on URL-returning providers
 * (fal / replicate / HuggingFace) this saves the cost of materialising the
 * payload in memory twice.
 *
 * Do NOT use this for `data:` URLs — base64 payloads must go through
 * `fetchAsBuffer` + `uploadToR2`.
 */
export async function uploadFromHttpToR2(params: {
  sourceUrl: string
  key: string
  fetchHeaders?: Record<string, string>
}): Promise<{ publicUrl: string; mimeType: string }> {
  assertSafeUrl(params.sourceUrl, { allowedProtocols: ['http:', 'https:'] })

  return withRetry(
    async () => {
      const response = await safeFetch(params.sourceUrl, {
        allowedProtocols: ['http:', 'https:'],
        headers: params.fetchHeaders,
      })
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to fetch image (${response.status}): ${params.sourceUrl}`,
        )
      }

      const mimeType = storableMimeType(
        response.headers.get('content-type') ?? 'image/png',
      )

      const upload = new Upload({
        client: r2,
        params: {
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
          Body: response.body as ReadableStream,
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        },
        queueSize: 1,
        partSize: 5 * 1024 * 1024,
      })

      await upload.done()

      logger.info('Uploaded HTTP source to R2', {
        key: params.key,
        mimeType,
      })

      return {
        publicUrl: `${process.env.NEXT_PUBLIC_STORAGE_BASE_URL}/${params.key}`,
        mimeType,
      }
    },
    { maxAttempts: 2, baseDelayMs: 1000, label: 'r2.uploadFromHttp' },
  )
}

// ─── Verified HTTP Upload (Runner LoRA cache) ────────────────────

/** 下载到的文件和来源公布的 SHA-256 对不上（消息里的 `SHA-256 mismatch` 是生成错误归类的判据）。 */
export class R2SourceChecksumMismatchError extends Error {
  constructor(
    readonly key: string,
    readonly actualSha256: string,
  ) {
    super(`SHA-256 mismatch for ${key}: got ${actualSha256}`)
    this.name = 'R2SourceChecksumMismatchError'
  }
}

const R2_SOURCE_ERROR_BODY_MAX_CHARS = 512

/** 远端 HTTP 拉取返回非 2xx；保留状态码与一小段响应体，供上游区分 Early Access / 403 / 401。 */
export class R2SourceHttpError extends Error {
  constructor(
    readonly status: number,
    readonly sourceUrl: string,
    readonly responseBody = '',
  ) {
    super(
      responseBody
        ? `Failed to fetch file for upload (${status}): ${sourceUrl} — ${responseBody}`
        : `Failed to fetch file for upload (${status}): ${sourceUrl}`,
    )
    this.name = 'R2SourceHttpError'
  }
}

async function readShortErrorBody(response: Response): Promise<string> {
  if (!response.body) return ''
  try {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (text.length < R2_SOURCE_ERROR_BODY_MAX_CHARS) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    await reader.cancel().catch(() => undefined)
    return text.trim().slice(0, R2_SOURCE_ERROR_BODY_MAX_CHARS)
  } catch {
    return ''
  }
}

/** 分片大小 × 并发 ≈ 这一路占的内存上限（还有一份拼片时的拷贝）。 */
const VERIFIED_UPLOAD_PART_BYTES = 8 * 1024 * 1024
const VERIFIED_UPLOAD_QUEUE_SIZE = 4

/**
 * 把远端大文件（Runner 的 LoRA 权重，几十到几百 MB）边下边传进 R2，同时数字节、算 SHA-256。
 *
 * 2026-10-21 线上两次 `/api/studio/generate` 内存不足被杀：旧做法把整个文件读进内存再一次性
 * PUT，一把几百 MB 的 LoCon 加上 Fluid 同实例的并发请求就撑爆 2 GB。现在内存只占几个分片：
 *
 * - 超过 `maxBytes` 当场中断，不等下完（来源没给 content-length 时也拦得住）；
 * - 哈希对不上时在流结束前报错，分片上传随之取消，**R2 里不会出现这个对象** ——
 *   key 同时是缓存命中的判据，坏文件一旦落地就会被当成已缓存反复使用。
 *
 * `timeoutMs` 是整次调用（含重试）的截止时间，调用方按所在路由的 `maxDuration` 留余量。
 */
export async function uploadVerifiedHttpToR2(params: {
  sourceUrl: string
  key: string
  mimeType?: string
  fetchHeaders?: Record<string, string>
  timeoutMs?: number
  /** Reject as soon as the remote file is known to exceed this size. */
  maxBytes?: number
  /**
   * 来源公布的 SHA-256（小写）；给了就在对象落地之前核对，任一个对上即可（Civitai 一个
   * 版本可能有多个模型文件）。不给 = 来源没公布，照写。
   */
  acceptedSha256s?: readonly string[]
}): Promise<{ publicUrl: string; mimeType: string; sizeBytes: number }> {
  assertSafeUrl(params.sourceUrl)
  const deadline = AbortSignal.timeout(params.timeoutMs ?? 180_000)
  const { maxBytes, acceptedSha256s } = params

  return withRetry(
    async () => {
      const response = await safeFetch(params.sourceUrl, {
        headers: params.fetchHeaders,
        signal: deadline,
      })
      if (!response.ok || !response.body) {
        const detail = await readShortErrorBody(response)
        throw new R2SourceHttpError(response.status, params.sourceUrl, detail)
      }

      if (maxBytes !== undefined) {
        const declared = Number(response.headers.get('content-length'))
        if (Number.isFinite(declared) && declared > maxBytes) {
          throw new Error(
            `Remote file exceeds maximum size of ${maxBytes} bytes (declared ${declared}).`,
          )
        }
      }

      const hash = createHash('sha256')
      let sizeBytes = 0
      const verified = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            sizeBytes += chunk.byteLength
            if (maxBytes !== undefined && sizeBytes > maxBytes) {
              throw new Error(
                `Remote file exceeds maximum size of ${maxBytes} bytes (stopped at ${sizeBytes}).`,
              )
            }
            hash.update(chunk)
            controller.enqueue(chunk)
          },
          // 抛在这里 = 读的一方拿到错误而不是「读完了」，最后一片和收尾都不会发出去。
          flush() {
            if (!acceptedSha256s || acceptedSha256s.length === 0) return
            const actualSha256 = hash.digest('hex')
            if (!acceptedSha256s.includes(actualSha256)) {
              throw new R2SourceChecksumMismatchError(params.key, actualSha256)
            }
          },
        }),
      )
      const mimeType = storableMimeType(
        params.mimeType ??
          response.headers.get('content-type') ??
          'application/octet-stream',
      )

      await new Upload({
        client: r2,
        params: {
          Bucket: process.env.R2_BUCKET_NAME!,
          Key: params.key,
          Body: verified,
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        },
        queueSize: VERIFIED_UPLOAD_QUEUE_SIZE,
        partSize: VERIFIED_UPLOAD_PART_BYTES,
      }).done()

      logger.info('Verified HTTP source uploaded to R2', {
        key: params.key,
        sizeBytes,
        mimeType,
      })

      return {
        publicUrl: `${process.env.NEXT_PUBLIC_STORAGE_BASE_URL}/${params.key}`,
        mimeType,
        sizeBytes,
      }
    },
    { maxAttempts: 3, baseDelayMs: 2000, label: 'r2.uploadVerifiedHttp' },
  )
}

// ─── Delete from R2 ──────────────────────────────────────────────

/**
 * Delete an object from Cloudflare R2 by its storage key.
 */
/**
 * v2 runner LoRA 缓存去重：R2 上是否已有该 key（HEAD，不下载对象本体）。
 * 找不到（404/403/NotFound）视为不存在；其它错误抛出，以区分「不在」与「R2 挂了」。
 */
export async function r2ObjectExists(key: string): Promise<boolean> {
  try {
    await r2.send(
      new HeadObjectCommand({ Bucket: process.env.R2_BUCKET_NAME!, Key: key }),
    )
    return true
  } catch (error) {
    const name = (error as { name?: string }).name
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode
    if (name === 'NotFound' || status === 404 || status === 403) return false
    throw error
  }
}

export async function deleteFromR2(key: string): Promise<void> {
  await r2.send(
    new DeleteObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: key,
    }),
  )
}

export async function deleteManyFromR2(keys: string[]): Promise<void> {
  const uniqueKeys = Array.from(
    new Set(keys.map((key) => key.trim()).filter(Boolean)),
  )
  if (uniqueKeys.length === 0) return

  const results = await Promise.allSettled(
    uniqueKeys.map((key) => deleteFromR2(key)),
  )

  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logger.error('R2 cleanup failed', {
        key: uniqueKeys[index],
        error:
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason),
      })
    }
  })
}

/** 清理时同时删几个对象（S3 客户端默认最多 50 条连接）。 */
const DELETE_PARALLEL = 50

/** 全部删掉，有一个删不掉就抛错（`deleteManyFromR2` 只记日志）。 */
export async function deleteAllFromR2(keys: readonly string[]): Promise<void> {
  for (let index = 0; index < keys.length; index += DELETE_PARALLEL) {
    await Promise.all(
      keys.slice(index, index + DELETE_PARALLEL).map(deleteFromR2),
    )
  }
}

/** 最后一段必须是一个 id：少写一段就成了所有人的目录。 */
const OWNED_FOLDER = /^(?:[\w-]+\/)+[a-z0-9-]{20,}\/$/i

/**
 * 把一个人（一个项目、一个任务）名下的目录整个删掉。边列边删，中断了再跑一次接着删剩下的。
 * `hasTime` 说到点了就停在这一页，回 false = 还没删完；删不掉照常抛错。
 */
export async function deleteR2Folder(
  prefix: string,
  hasTime: () => boolean,
): Promise<boolean> {
  if (!OWNED_FOLDER.test(prefix)) {
    throw new Error(`Refusing to delete the storage folder "${prefix}"`)
  }
  for (;;) {
    const listed = await r2.send(
      new ListObjectsV2Command({
        Bucket: process.env.R2_BUCKET_NAME!,
        Prefix: prefix,
      }),
    )
    const keys = (listed.Contents ?? []).flatMap(({ Key }) =>
      Key ? [Key] : [],
    )
    if (keys.length === 0) return true
    if (!hasTime()) return false
    await deleteAllFromR2(keys)
    if (!listed.IsTruncated) return true
  }
}
