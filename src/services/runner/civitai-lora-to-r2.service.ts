import 'server-only'

import { createHash } from 'node:crypto'

import {
  HUGGINGFACE_LORA_ALLOWED_EXTENSION,
  LORA_WEIGHT_MAX_BYTES,
} from '@/constants/lora'
import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { getSystemCivitaiToken } from '@/lib/platform-keys'
import { fetchCivitaiModelFileSha256s } from '@/features/lora/server'
import {
  createPresignedR2GetUrl,
  createPresignedR2PutUrl,
  getR2ObjectMetadata,
  parseOwnedStorageKey,
  R2SourceChecksumMismatchError,
  R2SourceHttpError,
  r2ObjectExists,
  uploadVerifiedHttpToR2,
} from '@/services/storage/r2'
import type { RunnerLoraSpec } from '@/types'

// 把任意 Civitai/Hugging Face
// LoRA 缓存进 R2 权威仓库，供 fork worker 每次从 R2 拉。R2 前缀 + 确定性文件名——**文件名派生规则
// 必须与 fork worker（②a）侧一致**（契约见设计包 §3）。
const RUNNER_LORA_R2_PREFIX = 'runner-loras/'
/** 自训 / 本地上传的 LoRA 落在 `lora-weights/<userId>/<file>.safetensors`，直接复用对象免二次搬运。 */
const OWNED_LORA_R2_PREFIX = 'lora-weights/'
const CIVITAI_DOWNLOAD_VERSION_PATTERN =
  /civitai\.com\/api\/download\/models\/(\d+)/
// Civitai 前面是 Cloudflare，不带 UA 容易被 403（与 workers/runner-modal/app.py 保持一致）。
const CIVITAI_DOWNLOAD_USER_AGENT = 'pixelvault-runner/1.0'

/**
 * Hard cap for a single LoRA weight served through the Runner path (2 GiB).
 * Aligned with `LORA_WEIGHT_MAX_BYTES` / HF library discovery so high-rank DiT
 * LoRAs that pass library/upload checks never get rejected at generation time,
 * while 4 GB+ base checkpoints mis-attached as LoRAs are still blocked.
 */
export const RUNNER_LORA_MAX_BYTES = LORA_WEIGHT_MAX_BYTES

/**
 * 每把 LoRA 下载 + 写入 R2 的截止时间。它跑在出图请求里（`/api/studio/generate`、
 * `/api/generate` 的 `maxDuration` 都是 300 s），留出建任务、checkpoint 与派发的余量。
 */
const RUNNER_LORA_DOWNLOAD_TIMEOUT_MS = 240_000

export interface EnsuredRunnerLora {
  /** ComfyUI 挂载用文件名（fork worker 下到 models/loras/ 后按此名挂）。 */
  filename: string
  /** R2 object key（Cloudflare Worker 据此生成预签名 GET 发给 fork worker）。 */
  r2Key: string
  /** true = 本次实拉了 Civitai；false = R2 缓存命中，跳过下载。 */
  downloaded: boolean
}

export class RunnerLoraR2Error extends Error {
  constructor(
    message: string,
    readonly code:
      | 'INVALID_LORA_URL'
      | 'AUTH_REQUIRED'
      | 'EARLY_ACCESS'
      | 'DOWNLOAD_DISABLED'
      | 'ACCESS_DENIED'
      | 'DOWNLOAD_FAILED'
      | 'TOO_LARGE'
      | 'CHECKSUM_MISMATCH',
  ) {
    super(message)
    this.name = 'RunnerLoraR2Error'
  }
}

/** 来源报了大小就带上；没报、下到一半超限被掐断的，只说超了。 */
function toRunnerLoraTooLargeError(error: Error): RunnerLoraR2Error {
  const declared = error.message.match(/declared (\d+)/)
  const maxMb = Math.round(RUNNER_LORA_MAX_BYTES / (1024 * 1024))
  const size = declared
    ? `${Math.round(Number(declared[1]) / (1024 * 1024))} MB, over`
    : 'over'
  return new RunnerLoraR2Error(
    `Runner LoRA is ${size} the ${maxMb} MB limit. Base checkpoints belong in the checkpoint path, not as LoRA attachments.`,
    'TOO_LARGE',
  )
}

/** 消息里的 `SHA-256 mismatch` 是生成错误归类（RUNNER_DOWNLOAD_MISMATCH）的判据。 */
function toRunnerLoraChecksumError(source: string): RunnerLoraR2Error {
  return new RunnerLoraR2Error(
    `SHA-256 mismatch: the LoRA downloaded from ${source} does not match the checksum its source publishes.`,
    'CHECKSUM_MISMATCH',
  )
}

/**
 * HF LFS 文件的 SHA-256 在 resolve 跳转响应的 `x-linked-etag` 上（2026-09-28 实测）；
 * 非 LFS 小文件或查询失败返回 undefined——当「来源没公布」，照写不拦。
 */
async function fetchHuggingFaceFileSha256s(
  fileUrl: string,
): Promise<string[] | undefined> {
  try {
    const response = await fetch(fileUrl, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    const etag = response.headers
      .get('x-linked-etag')
      ?.replace(/"/g, '')
      .trim()
      .toLowerCase()
    return etag && /^[a-f0-9]{64}$/.test(etag) ? [etag] : undefined
  } catch (error) {
    logger.warn('Hugging Face LoRA SHA-256 lookup failed', {
      error: error instanceof Error ? error.message : 'Unknown',
    })
    return undefined
  }
}

function isRemoteFileTooLargeError(error: unknown): error is Error {
  return (
    error instanceof Error && error.message.includes('exceeds maximum size of')
  )
}

type CivitaiHttpFailure =
  | { kind: 'early_access'; deadline: string | null; status: number }
  | { kind: 'download_disabled'; status: number }
  | { kind: 'unauthorized'; status: 401 }
  | { kind: 'forbidden'; status: 403 }

function parseEarlyAccessDeadline(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { deadline?: unknown }
    return typeof parsed.deadline === 'string' && parsed.deadline.trim()
      ? parsed.deadline.trim()
      : null
  } catch {
    const match = body.match(/"deadline"\s*:\s*"([^"]+)"/)
    return match?.[1] ?? null
  }
}

function classifyCivitaiHttpFailure(error: unknown): CivitaiHttpFailure | null {
  if (!(error instanceof Error)) return null
  let status: number | null = null
  let body = ''
  if (error instanceof R2SourceHttpError) {
    status = error.status
    body = error.responseBody
  } else {
    const match = error.message.match(/file for upload \((\d{3})\)/)
    if (match) {
      status = Number(match[1])
      body = error.message
    }
  }
  if (status !== 401 && status !== 403) return null

  if (/early\s*access/i.test(body)) {
    return {
      kind: 'early_access',
      deadline: parseEarlyAccessDeadline(body),
      status,
    }
  }
  if (/disabled\s+downloads/i.test(body)) {
    return { kind: 'download_disabled', status }
  }
  if (status === 401) {
    return { kind: 'unauthorized', status: 401 }
  }
  return { kind: 'forbidden', status: 403 }
}

function buildCivitaiDownloadHeaders(
  token: string | null,
): Record<string, string> {
  return token
    ? {
        Authorization: `Bearer ${token}`,
        'User-Agent': CIVITAI_DOWNLOAD_USER_AGENT,
      }
    : {
        'User-Agent': CIVITAI_DOWNLOAD_USER_AGENT,
      }
}

function getCivitaiTokenCandidates(
  preferredToken?: string | null,
): Array<string | null> {
  const candidates: Array<string | null> = []
  for (const candidate of [
    preferredToken || undefined,
    getSystemCivitaiToken() || undefined,
    null,
  ]) {
    if (candidate === undefined) continue
    if (!candidates.includes(candidate)) candidates.push(candidate)
  }
  return candidates
}

export interface HuggingFaceLoraReference {
  repoId: string
  revision: string
  filename: string
}

/** `civitai-<modelVersionId>.safetensors` —— 与 fork worker 侧同规则。 */
export function deriveRunnerLoraFilename(versionId: number): string {
  return `civitai-${versionId}.safetensors`
}

export function extractCivitaiModelVersionId(url: string): number | null {
  const match = url.match(CIVITAI_DOWNLOAD_VERSION_PATTERN)
  if (!match) return null
  const id = Number(match[1])
  return Number.isFinite(id) ? id : null
}

/**
 * Parse the canonical HF model-file URL emitted by the LoRA browser. `blob`
 * URLs are accepted as an import convenience and resolve to the same file;
 * arbitrary HF repo pages are intentionally rejected because they do not
 * identify a concrete weight file.
 */
export function parseHuggingFaceLoraReference(
  input: string,
): HuggingFaceLoraReference | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname.toLowerCase() !== 'huggingface.co'
  ) {
    return null
  }

  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 5) return null

  const markerIndex =
    segments.indexOf('resolve') >= 0
      ? segments.indexOf('resolve')
      : segments.indexOf('blob')
  if (markerIndex !== 2) return null

  const repoId = `${segments[0]}/${segments[1]}`
  const revision = decodeURIComponent(segments[markerIndex + 1] ?? '')
  const filename = segments
    .slice(markerIndex + 2)
    .map((segment) => decodeURIComponent(segment))
    .join('/')

  if (
    !revision ||
    !filename ||
    filename
      .split('/')
      .some((segment) => segment === '.' || segment === '..') ||
    !filename.toLowerCase().endsWith(HUGGINGFACE_LORA_ALLOWED_EXTENSION)
  ) {
    return null
  }

  return { repoId, revision, filename }
}

function deriveHuggingFaceLoraFilename(
  reference: HuggingFaceLoraReference,
): string {
  const basename = reference.filename.split('/').at(-1) ?? 'lora.safetensors'
  const safeBasename = basename.replace(/[^a-zA-Z0-9._-]/g, '-')
  const sourceKey = `${reference.repoId}\0${reference.revision}\0${reference.filename}`
  const digest = createHash('sha256')
    .update(sourceKey)
    .digest('hex')
    .slice(0, 16)
  return `hf-${digest}-${safeBasename}`
}

export function deriveRunnerHuggingFaceLoraFilename(
  reference: HuggingFaceLoraReference,
): string {
  return deriveHuggingFaceLoraFilename(reference)
}

/**
 * 确保某把 Civitai LoRA 已在 R2（权威缓存）。R2 命中 → 跳过下载；否则用平台 Civitai
 * token 从 Civitai 拉到 R2（去重键 = modelVersionId）。返回文件名 + R2 key，供
 * Cloudflare Worker 组「LoRA 下载规格」发给 fork worker（②a）。
 */
export async function ensureCivitaiLoraInR2(
  loraDownloadUrl: string,
  preferredToken?: string | null,
): Promise<EnsuredRunnerLora> {
  const versionId = extractCivitaiModelVersionId(loraDownloadUrl)
  if (versionId == null) {
    throw new RunnerLoraR2Error(
      `Not a Civitai model-download URL: ${loraDownloadUrl}`,
      'INVALID_LORA_URL',
    )
  }

  const filename = deriveRunnerLoraFilename(versionId)
  const r2Key = `${RUNNER_LORA_R2_PREFIX}${filename}`

  // 去重：R2 里已有就直接复用（一次下载、永久缓存、全站/全 worker 共享）。
  if (await r2ObjectExists(r2Key)) {
    return { filename, r2Key, downloaded: false }
  }

  const acceptedSha256s =
    (await fetchCivitaiModelFileSha256s(versionId)) ?? undefined
  let lastAuthenticationError: Error | null = null
  let sawEarlyAccess = false
  let earlyAccessDeadline: string | null = null
  let sawUnauthorized = false
  let sawForbidden = false
  for (const token of getCivitaiTokenCandidates(preferredToken)) {
    try {
      await uploadVerifiedHttpToR2({
        sourceUrl: loraDownloadUrl,
        key: r2Key,
        mimeType: 'application/octet-stream',
        fetchHeaders: buildCivitaiDownloadHeaders(token),
        timeoutMs: RUNNER_LORA_DOWNLOAD_TIMEOUT_MS,
        maxBytes: RUNNER_LORA_MAX_BYTES,
        acceptedSha256s,
      })
      logger.info('Cached Civitai LoRA to R2', { versionId, r2Key })
      return { filename, r2Key, downloaded: true }
    } catch (error) {
      if (error instanceof R2SourceChecksumMismatchError) {
        logger.warn('Civitai LoRA failed its published SHA-256 check', {
          versionId,
          actualSha256: error.actualSha256,
        })
        throw toRunnerLoraChecksumError(`Civitai version ${versionId}`)
      }
      const httpFailure = classifyCivitaiHttpFailure(error)
      if (httpFailure) {
        if (httpFailure.kind === 'download_disabled') {
          logger.warn('Civitai LoRA downloads disabled by creator', {
            versionId,
            status: httpFailure.status,
          })
          throw new RunnerLoraR2Error(
            `The creator disabled downloads for this LoRA on Civitai (#${versionId}).`,
            'DOWNLOAD_DISABLED',
          )
        }
        lastAuthenticationError = error as Error
        if (httpFailure.kind === 'early_access') {
          sawEarlyAccess = true
          if (!earlyAccessDeadline && httpFailure.deadline) {
            earlyAccessDeadline = httpFailure.deadline
          }
        } else if (httpFailure.kind === 'unauthorized') {
          sawUnauthorized = true
        } else {
          sawForbidden = true
        }
        continue
      }
      logger.warn('Failed to cache Civitai LoRA to R2', {
        versionId,
        error: error instanceof Error ? error.message : 'Unknown',
      })
      if (isRemoteFileTooLargeError(error)) {
        throw toRunnerLoraTooLargeError(error)
      }
      throw new RunnerLoraR2Error(
        `Failed to download Civitai LoRA ${versionId} to R2`,
        'DOWNLOAD_FAILED',
      )
    }
  }

  if (sawEarlyAccess) {
    logger.warn('Civitai LoRA is in Early Access', {
      versionId,
      deadline: earlyAccessDeadline,
    })
    throw new RunnerLoraR2Error(
      earlyAccessDeadline
        ? `This LoRA is in Early Access on Civitai until ${earlyAccessDeadline}. Unlock it with Buzz or choose another LoRA.`
        : 'This LoRA is in Early Access on Civitai. Unlock it with Buzz or choose another LoRA.',
      'EARLY_ACCESS',
    )
  }

  if (sawUnauthorized) {
    logger.warn('Civitai authentication failed while caching LoRA to R2', {
      versionId,
      error: lastAuthenticationError?.message ?? 'Unauthorized',
    })
    throw new RunnerLoraR2Error(
      'Civitai API token is invalid or expired.',
      'AUTH_REQUIRED',
    )
  }

  logger.warn('Civitai rejected LoRA download with 403 Forbidden', {
    versionId,
    sawForbidden,
    error: lastAuthenticationError?.message ?? 'Forbidden',
  })
  throw new RunnerLoraR2Error(
    `Civitai rejected download for LoRA ${versionId} (403 Forbidden).`,
    'ACCESS_DENIED',
  )
}

/** Ensure a public Hugging Face SafeTensors LoRA is cached in R2. */
export async function ensureHuggingFaceLoraInR2(
  loraDownloadUrl: string,
): Promise<EnsuredRunnerLora> {
  const reference = parseHuggingFaceLoraReference(loraDownloadUrl)
  if (!reference) {
    throw new RunnerLoraR2Error(
      `Not a supported Hugging Face LoRA file URL: ${loraDownloadUrl}`,
      'INVALID_LORA_URL',
    )
  }

  const filename = deriveHuggingFaceLoraFilename(reference)
  const r2Key = `${RUNNER_LORA_R2_PREFIX}${filename}`

  if (await r2ObjectExists(r2Key)) {
    return { filename, r2Key, downloaded: false }
  }

  const acceptedSha256s = await fetchHuggingFaceFileSha256s(loraDownloadUrl)
  try {
    // Public HF model files do not need a token. Keeping the worker contract
    // R2-only also prevents user-supplied URLs from becoming a worker SSRF
    // surface and makes cache reuse independent of HF availability.
    await uploadVerifiedHttpToR2({
      sourceUrl: loraDownloadUrl,
      key: r2Key,
      mimeType: 'application/octet-stream',
      timeoutMs: RUNNER_LORA_DOWNLOAD_TIMEOUT_MS,
      maxBytes: RUNNER_LORA_MAX_BYTES,
      acceptedSha256s,
    })
  } catch (error) {
    if (error instanceof R2SourceChecksumMismatchError) {
      logger.warn('Hugging Face LoRA failed its published SHA-256 check', {
        repoId: reference.repoId,
        filename: reference.filename,
        actualSha256: error.actualSha256,
      })
      throw toRunnerLoraChecksumError(`Hugging Face ${reference.repoId}`)
    }
    logger.warn('Failed to cache Hugging Face LoRA to R2', {
      repoId: reference.repoId,
      revision: reference.revision,
      filename: reference.filename,
      error: error instanceof Error ? error.message : 'Unknown',
    })
    if (isRemoteFileTooLargeError(error)) {
      throw toRunnerLoraTooLargeError(error)
    }
    throw new RunnerLoraR2Error(
      `Failed to download Hugging Face LoRA ${reference.repoId}/${reference.filename} to R2`,
      'DOWNLOAD_FAILED',
    )
  }

  logger.info('Cached Hugging Face LoRA to R2', {
    repoId: reference.repoId,
    r2Key,
  })
  return { filename, r2Key, downloaded: true }
}

export interface OwnedRunnerLoraReference {
  key: string
  ownerUserId: string
  basename: string
}

export interface RunnerLoraAccessOptions {
  /** Authenticated caller's internal DB user ID (required to mount private own-R2 LoRAs). */
  requesterUserId?: string | null
  /** Injectable visibility lookup for tests; defaults to querying public LoraAsset rows. */
  isPublicStorageKey?: (storageKey: string) => Promise<boolean>
}

/**
 * Parse a self-hosted ANTEI R2 LoRA URL (`lora-weights/<ownerUserId>/<file>.safetensors`).
 * Other bucket prefixes (`generations/`, `lora-training/`, etc.) are rejected so users
 * cannot turn Runner LoRA loading into an arbitrary-bucket presign oracle.
 */
export function parseOwnedRunnerLoraReference(
  input: string,
): OwnedRunnerLoraReference | null {
  const key = parseOwnedStorageKey(input)
  if (!key || !key.startsWith(OWNED_LORA_R2_PREFIX)) return null

  const segments = key.split('/')
  if (segments.length !== 3) return null
  const [, ownerUserId, basename] = segments
  if (
    !ownerUserId ||
    !basename ||
    basename === '.' ||
    basename === '..' ||
    !basename.toLowerCase().endsWith(HUGGINGFACE_LORA_ALLOWED_EXTENSION)
  ) {
    return null
  }
  return { key, ownerUserId, basename }
}

/** `pv-lora-<sha256(key).slice(0,16)>.safetensors` —— 与 fork `cache_policy.py` 白名单一致。 */
export function deriveOwnedRunnerLoraFilename(storageKey: string): string {
  const digest = createHash('sha256')
    .update(storageKey)
    .digest('hex')
    .slice(0, 16)
  return `pv-lora-${digest}.safetensors`
}

async function defaultIsPublicLoraStorageKey(
  storageKey: string,
): Promise<boolean> {
  const row = await db.loraAsset.findFirst({
    where: { storageKey, isPublic: true },
    select: { id: true },
  })
  return row !== null
}

/**
 * Validate and resolve an ANTEI-owned R2 LoRA weight (self-trained or locally
 * uploaded) without copying bytes. Enforces owner-or-public authorization plus
 * R2 object existence and size bounds before handing the key to presign.
 */
export async function ensureOwnedR2LoraInR2(
  loraDownloadUrl: string,
  options?: RunnerLoraAccessOptions,
): Promise<EnsuredRunnerLora> {
  const reference = parseOwnedRunnerLoraReference(loraDownloadUrl)
  if (!reference) {
    throw new RunnerLoraR2Error(
      `Unsupported ANTEI LoRA storage URL: ${loraDownloadUrl}`,
      'INVALID_LORA_URL',
    )
  }

  const isOwner =
    Boolean(options?.requesterUserId) &&
    reference.ownerUserId === options?.requesterUserId
  if (!isOwner) {
    const checkPublic =
      options?.isPublicStorageKey ?? defaultIsPublicLoraStorageKey
    const isPublic = await checkPublic(reference.key)
    if (!isPublic) {
      throw new RunnerLoraR2Error(
        'Not authorized to use this private LoRA weight.',
        'ACCESS_DENIED',
      )
    }
  }

  let sizeBytes: number
  try {
    const metadata = await getR2ObjectMetadata({ key: reference.key })
    sizeBytes = metadata.sizeBytes
  } catch (error) {
    logger.warn('Owned R2 LoRA weight missing or unreadable', {
      key: reference.key,
      error: error instanceof Error ? error.message : 'Unknown',
    })
    throw new RunnerLoraR2Error(
      'Stored LoRA weight could not be found in storage.',
      'DOWNLOAD_FAILED',
    )
  }

  if (sizeBytes > RUNNER_LORA_MAX_BYTES) {
    const maxMb = Math.round(RUNNER_LORA_MAX_BYTES / (1024 * 1024))
    const actualMb = Math.round(sizeBytes / (1024 * 1024))
    throw new RunnerLoraR2Error(
      `Runner LoRA is ${actualMb} MB, over the ${maxMb} MB limit. Base checkpoints belong in the checkpoint path, not as LoRA attachments.`,
      'TOO_LARGE',
    )
  }

  return {
    filename: deriveOwnedRunnerLoraFilename(reference.key),
    r2Key: reference.key,
    downloaded: false,
  }
}

/** Resolve a Civitai, Hugging Face, or owned ANTEI R2 LoRA into a presignable R2 key. */
export async function ensureRunnerLoraInR2(
  loraDownloadUrl: string,
  preferredCivitaiToken?: string | null,
  options?: RunnerLoraAccessOptions,
): Promise<EnsuredRunnerLora> {
  if (extractCivitaiModelVersionId(loraDownloadUrl) !== null) {
    return ensureCivitaiLoraInR2(loraDownloadUrl, preferredCivitaiToken)
  }
  if (parseHuggingFaceLoraReference(loraDownloadUrl)) {
    return ensureHuggingFaceLoraInR2(loraDownloadUrl)
  }
  if (parseOwnedRunnerLoraReference(loraDownloadUrl)) {
    return ensureOwnedR2LoraInR2(loraDownloadUrl, options)
  }
  throw new RunnerLoraR2Error(
    `Unsupported Runner LoRA source URL: ${loraDownloadUrl}`,
    'INVALID_LORA_URL',
  )
}

// R2 预签名 GET 时效：要覆盖冷启动 + 逐个 LoRA 下载窗口（设计包 §5）。
const RUNNER_LORA_PRESIGN_TTL_SECONDS = 900
// Modal 直拉公开 LoRA 后回填 R2 的预签名 PUT 时效（30 分钟，覆盖冷启动 + 下载）。
const RUNNER_LORA_BACKFILL_PUT_TTL_SECONDS = 1800

/**
 * 为单把 LoRA 准备 Modal Runner 下载规格：
 * - 自有 R2 权重（`lora-weights/<userId>/...`）：鉴权 + 查大小，直接发 R2 预签名 GET；
 * - R2 缓存已命中（`runner-loras/...`）：直接发 R2 预签名 GET，零下载；
 * - 公开 Civitai（无用户个人 token）或公开 Hugging Face 缓存未命中：
 *   不再在 Vercel 同步 HTTP 路由里代拉几百 MB–2 GiB 权重，改为下发源地址 + 可选 SHA-256 +
 *   预签名 PUT（`r2CachePutUrl`），由 Modal GPU 容器直接下载、校验、缓存进 Volume 并异步回填 R2；
 * - 带用户个人 Civitai token 的未命中 LoRA：仍留在 Vercel 侧流式进 R2，不把用户密钥放进 Worker/Modal。
 */
async function prepareSingleRunnerLora(
  lora: { url: string; scale?: number | null; clipScale?: number | null },
  preferredCivitaiToken?: string | null,
  options?: RunnerLoraAccessOptions,
): Promise<RunnerLoraSpec> {
  const scale = lora.scale ?? 1
  const clipScaleField =
    typeof lora.clipScale === 'number' && Number.isFinite(lora.clipScale)
      ? { clipScale: lora.clipScale }
      : {}
  const civitaiVersionId = extractCivitaiModelVersionId(lora.url)
  if (civitaiVersionId !== null) {
    const filename = deriveRunnerLoraFilename(civitaiVersionId)
    const r2Key = `${RUNNER_LORA_R2_PREFIX}${filename}`
    if (await r2ObjectExists(r2Key)) {
      const downloadUrl = await createPresignedR2GetUrl({
        key: r2Key,
        expiresInSeconds: RUNNER_LORA_PRESIGN_TTL_SECONDS,
      })
      return { filename, downloadUrl, scale, ...clipScaleField }
    }
    if (!preferredCivitaiToken?.trim()) {
      const [acceptedSha256s, r2CachePutUrl] = await Promise.all([
        fetchCivitaiModelFileSha256s(civitaiVersionId),
        createPresignedR2PutUrl({
          key: r2Key,
          mimeType: 'application/octet-stream',
          expiresInSeconds: RUNNER_LORA_BACKFILL_PUT_TTL_SECONDS,
        }),
      ])
      const sha256 =
        acceptedSha256s && acceptedSha256s.length === 1
          ? acceptedSha256s[0]
          : undefined
      return {
        filename,
        downloadUrl: lora.url,
        scale,
        ...clipScaleField,
        source: 'civitai',
        ...(sha256 ? { sha256 } : {}),
        r2CachePutUrl,
      }
    }
    const ensured = await ensureCivitaiLoraInR2(lora.url, preferredCivitaiToken)
    const downloadUrl = await createPresignedR2GetUrl({
      key: ensured.r2Key,
      expiresInSeconds: RUNNER_LORA_PRESIGN_TTL_SECONDS,
    })
    return { filename: ensured.filename, downloadUrl, scale, ...clipScaleField }
  }

  const hfRef = parseHuggingFaceLoraReference(lora.url)
  if (hfRef) {
    const filename = deriveHuggingFaceLoraFilename(hfRef)
    const r2Key = `${RUNNER_LORA_R2_PREFIX}${filename}`
    if (await r2ObjectExists(r2Key)) {
      const downloadUrl = await createPresignedR2GetUrl({
        key: r2Key,
        expiresInSeconds: RUNNER_LORA_PRESIGN_TTL_SECONDS,
      })
      return { filename, downloadUrl, scale, ...clipScaleField }
    }
    const [acceptedSha256s, r2CachePutUrl] = await Promise.all([
      fetchHuggingFaceFileSha256s(lora.url),
      createPresignedR2PutUrl({
        key: r2Key,
        mimeType: 'application/octet-stream',
        expiresInSeconds: RUNNER_LORA_BACKFILL_PUT_TTL_SECONDS,
      }),
    ])
    const sha256 = acceptedSha256s?.[0]
    return {
      filename,
      downloadUrl: lora.url,
      scale,
      ...clipScaleField,
      source: 'huggingface',
      ...(sha256 ? { sha256 } : {}),
      r2CachePutUrl,
    }
  }

  if (parseOwnedRunnerLoraReference(lora.url)) {
    const ensured = await ensureOwnedR2LoraInR2(lora.url, options)
    const downloadUrl = await createPresignedR2GetUrl({
      key: ensured.r2Key,
      expiresInSeconds: RUNNER_LORA_PRESIGN_TTL_SECONDS,
    })
    return { filename: ensured.filename, downloadUrl, scale, ...clipScaleField }
  }

  throw new RunnerLoraR2Error(
    `Unsupported Runner LoRA source URL: ${lora.url}`,
    'INVALID_LORA_URL',
  )
}

/**
 * v2 ①a 收口：把一组 LoRA（主 + 挂载）解析成 `RunnerLoraSpec[]` 交给 Cloudflare Worker →
 * Modal runner。全部并行准备并保留原始叠挂顺序；任一把失败即抛（RunnerLoraR2Error）。
 */
export async function prepareRunnerLoras(
  loras: readonly {
    url: string
    scale?: number | null
    clipScale?: number | null
  }[],
  preferredCivitaiToken?: string | null,
  options?: RunnerLoraAccessOptions,
): Promise<RunnerLoraSpec[]> {
  return Promise.all(
    loras.map((lora) =>
      prepareSingleRunnerLora(lora, preferredCivitaiToken, options),
    ),
  )
}
