import 'server-only'

import { randomBytes } from 'node:crypto'

import JSZip from 'jszip'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { decryptApiKey } from '@/lib/crypto'
import { GenerationError } from '@/lib/errors'
import {
  createPresignedR2PutUrl,
  deleteFromR2,
  detectTrustedImageMime,
  getR2ObjectBuffer,
  getR2PublicUrl,
  parseOwnedStorageKey,
  uploadToR2,
} from '@/services/storage/r2'
import { ensureUser } from '@/services/user.service'
import { LORA_TRAINING } from '@/constants/config'
import {
  LORA_TRAINING_IMAGE_MAX_BYTES,
  USER_UPLOAD_DIRECT_URL_EXPIRES_SECONDS,
} from '@/constants/uploads'
import type {
  CompleteLoraTrainingUploadRequest,
  CreateLoraTrainingUploadRequest,
  LoraTrainingRecord,
  LoraTrainingSubmitErrorCode,
  LoraTrainingUploadPrepare,
  SubmitLoraTrainingRequest,
} from '@/types'

/**
 * Typed error the training flow throws so the API route can marshal a
 * structured `{code, fieldKey, messageKey}` body for the UI. Use
 * `mapLoraTrainingError` at the API boundary to derive the i18n
 * `messageKey` — services should only know `code`.
 *
 * `fieldKey` (optional) names the form field this error belongs to
 * (e.g. `'name'` for NAMING_CONFLICT) so the UI can highlight the right
 * input. Leave undefined for non-field-bound errors.
 */
export class LoraTrainingError extends GenerationError {
  readonly code: LoraTrainingSubmitErrorCode
  readonly fieldKey?: string
  readonly errorCode: string
  readonly httpStatus: number
  readonly i18nKey: string

  constructor(
    code: LoraTrainingSubmitErrorCode,
    message: string,
    fieldKey?: string,
  ) {
    super(message)
    this.code = code
    this.fieldKey = fieldKey
    this.errorCode = `LORA_TRAINING_${code}`
    this.httpStatus = LORA_TRAINING_ERROR_HTTP_STATUS[code]
    this.i18nKey = `LoraTraining.${SUBMIT_ERROR_MESSAGE_KEYS[code]}`
  }

  // The factory calls toJSON() to serialize. Inject `code` (short alias the
  // client switches on), `fieldKey` (for inline form highlight) and
  // `messageKey` (so the UI can `t('LoraTraining.<key>')` without parsing
  // the i18nKey path). Keep `error` + `errorCode` + `i18nKey` so existing
  // `getApiErrorMessage` consumers still work.
  toJSON() {
    return {
      ...super.toJSON(),
      code: this.code,
      fieldKey: this.fieldKey,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS[this.code],
    }
  }
}

const LORA_TRAINING_ERROR_HTTP_STATUS: Record<
  LoraTrainingSubmitErrorCode,
  number
> = {
  INSUFFICIENT_CREDITS: 402,
  IMAGE_TOO_LARGE: 413,
  IMAGE_INVALID: 400,
  BASE_MODEL_UNSUPPORTED: 400,
  NAMING_CONFLICT: 409,
  UPSTREAM_TIMEOUT: 504,
  RATE_LIMIT: 429,
  QUOTA_EXCEEDED: 403,
  API_KEY_INVALID: 401,
  INTERNAL: 500,
}

/**
 * Translate any `unknown` error caught at the API boundary into a stable
 * shape the client can render. Known providers errors (timeout, 429,
 * invalid key) get mapped to their respective codes; everything else
 * falls through to INTERNAL.
 *
 * Provider error matching is string-based by necessity — Replicate and
 * fal.ai don't expose typed error classes. The substrings here are
 * conservative; bias toward INTERNAL (which logs to Sentry) over guessing.
 */
export function mapLoraTrainingError(err: unknown): {
  code: LoraTrainingSubmitErrorCode
  message: string
  fieldKey?: string
  messageKey: string
} {
  if (err instanceof LoraTrainingError) {
    return {
      code: err.code,
      message: err.message,
      fieldKey: err.fieldKey,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS[err.code],
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  const lower = message.toLowerCase()
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return {
      code: 'UPSTREAM_TIMEOUT',
      message,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS.UPSTREAM_TIMEOUT,
    }
  }
  if (
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return {
      code: 'RATE_LIMIT',
      message,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS.RATE_LIMIT,
    }
  }
  if (
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid token')
  ) {
    return {
      code: 'API_KEY_INVALID',
      message,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS.API_KEY_INVALID,
    }
  }
  if (lower.includes('quota') || lower.includes('insufficient balance')) {
    return {
      code: 'QUOTA_EXCEEDED',
      message,
      messageKey: SUBMIT_ERROR_MESSAGE_KEYS.QUOTA_EXCEEDED,
    }
  }
  return {
    code: 'INTERNAL',
    message,
    messageKey: SUBMIT_ERROR_MESSAGE_KEYS.INTERNAL,
  }
}

/**
 * i18n key map — string values live under `LoraTraining.errors.*` in the
 * locale files. Each enum member must have a key; switch-coverage is
 * enforced at compile time via the `Record` type.
 */
const SUBMIT_ERROR_MESSAGE_KEYS: Record<LoraTrainingSubmitErrorCode, string> = {
  INSUFFICIENT_CREDITS: 'errorInsufficientCredits',
  IMAGE_TOO_LARGE: 'errorImageTooLarge',
  IMAGE_INVALID: 'errorImageInvalid',
  BASE_MODEL_UNSUPPORTED: 'errorBaseModelUnsupported',
  NAMING_CONFLICT: 'errorNamingConflict',
  UPSTREAM_TIMEOUT: 'errorUpstreamTimeout',
  RATE_LIMIT: 'errorRateLimit',
  QUOTA_EXCEEDED: 'errorQuotaExceeded',
  API_KEY_INVALID: 'errorApiKeyInvalid',
  INTERNAL: 'errorGeneric',
}

import {
  submitReplicateLoraTraining,
  checkReplicateLoraTrainingStatus,
} from '@/services/providers/replicate.adapter'
import {
  submitFalLoraTraining,
  checkFalLoraTrainingStatus,
} from '@/services/providers/fal.adapter'
import { withRetry } from '@/lib/with-retry'
import { ensureLoraAssetFromTrainingJob } from '@/features/lora/services/lora-asset.service'

// ─── Tar → Safetensors extraction ─────────────────────────────────

/**
 * Download a .tar URL, extract the first .safetensors file, upload to R2.
 * Replicate training outputs .tar containing e.g. flux-lora/flux-lora.safetensors.
 * fal.ai needs the raw .safetensors URL.
 */
async function transferLoraToR2(
  sourceUrl: string,
  userId: string,
  jobId: string,
): Promise<{ publicUrl: string; storageKey: string }> {
  const response = await fetch(sourceUrl)
  if (!response.ok) {
    throw new Error(`Failed to download LoRA: ${response.status}`)
  }
  const fullBuffer = Buffer.from(await response.arrayBuffer())

  // Check if it's a tar file (starts with a filename followed by null bytes in header)
  // and contains .safetensors — if so, extract it
  let loraBuffer: Buffer = fullBuffer
  let ext = 'safetensors'

  if (sourceUrl.endsWith('.tar') || sourceUrl.includes('.tar')) {
    // Simple tar extraction: find .safetensors entry
    const extracted = extractSafetensorsFromTar(fullBuffer)
    if (extracted) {
      loraBuffer = extracted
    } else {
      // No .safetensors found inside tar — upload tar as-is
      ext = 'tar'
    }
  }

  const storageKey = `lora-weights/${userId}/${jobId}.${ext}`
  const publicUrl = await uploadToR2({
    data: loraBuffer,
    key: storageKey,
    mimeType: 'application/octet-stream',
  })

  return { publicUrl, storageKey }
}

/**
 * Extract first .safetensors file from a tar archive buffer.
 * Tar format: 512-byte header blocks, filename at offset 0 (100 bytes),
 * file size at offset 124 (12 bytes, octal), followed by data blocks.
 */
function extractSafetensorsFromTar(tarBuffer: Buffer): Buffer | null {
  let offset = 0
  while (offset + 512 <= tarBuffer.length) {
    // Read filename (null-terminated string, first 100 bytes)
    const nameEnd = tarBuffer.indexOf(0, offset)
    const name = tarBuffer
      .subarray(offset, Math.min(nameEnd, offset + 100))
      .toString('utf8')

    if (!name || name.length === 0) break // End of archive

    // Read size (octal string at offset+124, 12 bytes)
    const sizeStr = tarBuffer
      .subarray(offset + 124, offset + 136)
      .toString('utf8')
      .trim()
    const size = parseInt(sizeStr, 8)

    if (isNaN(size)) break

    // Data starts after 512-byte header
    const dataStart = offset + 512
    const dataEnd = dataStart + size

    if (name.endsWith('.safetensors') && size > 0) {
      const out = Buffer.alloc(size)
      tarBuffer.copy(out, 0, dataStart, dataEnd)
      return out
    }

    // Move to next entry (data + padding to 512-byte boundary)
    offset = dataStart + Math.ceil(size / 512) * 512
  }

  return null
}

// ─── Helpers ──────────────────────────────────────────────────────

function toRecord(job: {
  id: string
  name: string
  triggerWord: string
  loraType: string
  status: string
  progress: number
  loraUrl: string | null
  errorMessage: string | null
  characterCardId: string | null
  createdAt: Date
  completedAt: Date | null
  loraAsset?: { styleCode: string } | null
}): LoraTrainingRecord {
  return {
    id: job.id,
    name: job.name,
    triggerWord: job.triggerWord,
    loraType: job.loraType,
    status: job.status,
    progress: job.progress,
    loraUrl: job.loraUrl,
    errorMessage: job.errorMessage,
    characterCardId: job.characterCardId,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    loraStyleCode: job.loraAsset?.styleCode ?? null,
  }
}

async function getDecryptedApiKey(
  userId: string,
  apiKeyId: string,
): Promise<string> {
  const record = await db.userApiKey.findUnique({ where: { id: apiKeyId } })
  if (!record || record.userId !== userId) {
    throw new Error('API key not found or access denied')
  }
  return decryptApiKey(record.encryptedKey)
}

// ─── Training Image Upload ────────────────────────────────────────

export interface UploadedTrainingImage {
  url: string
  storageKey: string
  mimeType: string
  width: number
  height: number
  sizeBytes: number
}

const MIME_TO_TRAINING_IMAGE_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

function trainingImageStorageKeyPrefix(userId: string): string {
  return `lora-training/${userId}/`
}

function assertTrainingImageStorageKeyForUser(
  storageKey: string,
  userId: string,
) {
  const hasUnsafePath =
    storageKey.includes('..') ||
    storageKey.startsWith('/') ||
    storageKey.endsWith('/')

  if (
    !storageKey.startsWith(trainingImageStorageKeyPrefix(userId)) ||
    hasUnsafePath
  ) {
    throw new LoraTrainingError(
      'IMAGE_INVALID',
      'Upload storage key is not valid for this user',
    )
  }
}

function assertTrainingImageSize(sizeBytes: number) {
  if (sizeBytes <= LORA_TRAINING_IMAGE_MAX_BYTES) return

  throw new LoraTrainingError(
    'IMAGE_TOO_LARGE',
    `Image exceeds the ${Math.round(
      LORA_TRAINING_IMAGE_MAX_BYTES / 1024 / 1024,
    )} MB limit`,
  )
}

/**
 * Stage 1 — hand the browser a short-lived presigned PUT so the image bytes
 * go straight to R2. Nothing about the file is trusted yet: the declared size
 * only gates the signature, and the real format is derived on confirm.
 */
export async function createTrainingImageDirectUpload(
  clerkId: string,
  input: CreateLoraTrainingUploadRequest,
): Promise<LoraTrainingUploadPrepare> {
  assertTrainingImageSize(input.sizeBytes)

  const dbUser = await ensureUser(clerkId)
  const ext = MIME_TO_TRAINING_IMAGE_EXTENSION[input.mimeType] ?? 'png'
  const storageKey = `${trainingImageStorageKeyPrefix(dbUser.id)}${Date.now()}-${randomBytes(
    6,
  ).toString('hex')}.${ext}`

  const uploadUrl = await createPresignedR2PutUrl({
    key: storageKey,
    mimeType: input.mimeType,
    contentLength: input.sizeBytes,
    expiresInSeconds: USER_UPLOAD_DIRECT_URL_EXPIRES_SECONDS,
  })

  return {
    uploadUrl,
    storageKey,
    headers: {
      'Content-Type': input.mimeType,
      'If-None-Match': '*',
    },
    maxBytes: LORA_TRAINING_IMAGE_MAX_BYTES,
  }
}

/**
 * Stage 3 — read the object the browser just PUT and decide whether to keep
 * it. `detectTrustedImageMime` re-derives the format from the magic bytes
 * (never trust a client-supplied MIME), and a mismatch against the prepared
 * size means the client sent something other than what it declared. Either
 * way the object is deleted so a rejected upload leaves no orphan in R2.
 */
export async function completeTrainingImageDirectUpload(
  clerkId: string,
  input: CompleteLoraTrainingUploadRequest,
): Promise<UploadedTrainingImage> {
  assertTrainingImageSize(input.sizeBytes)

  const dbUser = await ensureUser(clerkId)
  assertTrainingImageStorageKeyForUser(input.storageKey, dbUser.id)

  const cleanup = async () => {
    await deleteFromR2(input.storageKey).catch(() => undefined)
  }

  const { buffer } = await getR2ObjectBuffer({
    key: input.storageKey,
    maxBytes: LORA_TRAINING_IMAGE_MAX_BYTES,
  }).catch(async (error: unknown) => {
    await cleanup()
    throw new LoraTrainingError(
      'IMAGE_INVALID',
      error instanceof Error
        ? error.message
        : 'Failed to read the uploaded image',
    )
  })

  if (buffer.byteLength !== input.sizeBytes) {
    await cleanup()
    throw new LoraTrainingError(
      'IMAGE_INVALID',
      'Uploaded image size does not match the prepared upload',
    )
  }

  let detected: Awaited<ReturnType<typeof detectTrustedImageMime>>
  try {
    detected = await detectTrustedImageMime(buffer)
  } catch (error) {
    await cleanup()
    throw new LoraTrainingError(
      'IMAGE_INVALID',
      error instanceof Error ? error.message : 'Invalid image file',
    )
  }

  return {
    url: getR2PublicUrl(input.storageKey),
    storageKey: input.storageKey,
    mimeType: detected.mimeType,
    width: detected.width,
    height: detected.height,
    sizeBytes: buffer.byteLength,
  }
}

// ─── Submit Training ──────────────────────────────────────────────

export async function submitLoraTraining(
  clerkId: string,
  data: SubmitLoraTrainingRequest,
): Promise<LoraTrainingRecord> {
  const dbUser = await ensureUser(clerkId)

  // Service-side gate against bypass — the UI disables SDXL/Illustrious
  // dropdown items, but anyone calling the API directly would slip past
  // that. Fail fast with a clear message so we don't take money and dump
  // a guaranteed-failure job into the queue.
  if (data.baseModel !== 'flux-1-d') {
    throw new LoraTrainingError(
      'BASE_MODEL_UNSUPPORTED',
      `Base model "${data.baseModel}" is not yet supported — only flux-1-d is wired up to a trainer today.`,
      'baseModel',
    )
  }

  // Check per-user limit
  const existingCount = await db.loraTrainingJob.count({
    where: { userId: dbUser.id },
  })
  if (existingCount >= LORA_TRAINING.MAX_PER_USER) {
    throw new LoraTrainingError(
      'QUOTA_EXCEEDED',
      `Maximum ${LORA_TRAINING.MAX_PER_USER} LoRA training jobs per user`,
    )
  }

  // Naming conflict — same user + same training name = collision. The UI
  // surfaces this on the `name` field so the user can rename without
  // losing the rest of the form state.
  const existingByName = await db.loraTrainingJob.findFirst({
    where: { userId: dbUser.id, name: data.name },
    select: { id: true },
  })
  if (existingByName) {
    throw new LoraTrainingError(
      'NAMING_CONFLICT',
      `A LoRA training job named "${data.name}" already exists`,
      'name',
    )
  }

  // Decrypt user's Replicate API key
  const apiKey = await getDecryptedApiKey(dbUser.id, data.apiKeyId)

  // Package the already-uploaded training images as a ZIP. Both trainers
  // (fal `flux-lora-fast-training`, Replicate `flux-dev-lora-trainer`) take a
  // single archive URL, not a list of images — so the zip is the provider's
  // contract, not our own waste. The images already live in R2 from the
  // browser-direct upload, so read them back over the S3 API instead of
  // pulling our own bytes through the public CDN, and don't re-upload them.
  const imageKeys: string[] = []
  const zip = new JSZip()

  for (let i = 0; i < data.trainingImages.length; i++) {
    const key = parseOwnedStorageKey(data.trainingImages[i])
    if (!key || !key.startsWith(trainingImageStorageKeyPrefix(dbUser.id))) {
      throw new LoraTrainingError(
        'IMAGE_INVALID',
        'Training images must be uploaded through the training image upload endpoint',
      )
    }

    const { buffer } = await getR2ObjectBuffer({
      key,
      maxBytes: LORA_TRAINING_IMAGE_MAX_BYTES,
    })
    imageKeys.push(key)
    zip.file(`image_${i}.${key.slice(key.lastIndexOf('.') + 1)}`, buffer)
  }

  // Upload ZIP to R2
  const zipBuffer = Buffer.from(
    await zip.generateAsync({ type: 'arraybuffer' }),
  )
  const zipKey = `lora-training/${dbUser.id}/${Date.now()}-dataset.zip`
  const zipUrl = await uploadToR2({
    data: zipBuffer,
    key: zipKey,
    mimeType: 'application/zip',
  })

  // Submit to provider. Wrap so any raw provider error (fal 429, Replicate
  // 401, network timeout) gets remapped to a typed LoraTrainingError —
  // otherwise the generic factory catch-all would 500 and the UI would
  // show "unexpected error" instead of the real cause.
  let externalId: string
  let statusUrl: string | undefined

  try {
    if (data.provider === 'fal') {
      const result = await withRetry(
        () =>
          submitFalLoraTraining({
            apiKey,
            inputImagesUrl: zipUrl,
            triggerWord: data.triggerWord,
            isStyle: data.loraType === 'style',
          }),
        { maxAttempts: 3, label: 'submitFalLoraTraining' },
      )
      externalId = result.requestId
      statusUrl = result.statusUrl
      // fal returns response_url via the submit schema; store in externalTrainingId as JSON
    } else {
      const result = await withRetry(
        () =>
          submitReplicateLoraTraining({
            apiKey,
            inputImagesUrl: zipUrl,
            triggerWord: data.triggerWord,
            loraType: data.loraType,
          }),
        { maxAttempts: 3, label: 'submitReplicateLoraTraining' },
      )
      externalId = result.trainingId
    }
  } catch (err) {
    if (err instanceof LoraTrainingError) throw err
    const mapped = mapLoraTrainingError(err)
    throw new LoraTrainingError(mapped.code, mapped.message, mapped.fieldKey)
  }

  // 造型只认这个角色自己的（角色④）；认不出就当从角色整体发起。
  const lookId =
    data.characterLookId && data.characterCardId
      ? ((
          await db.characterLook.findFirst({
            where: {
              id: data.characterLookId,
              characterCardId: data.characterCardId,
              characterCard: { userId: dbUser.id },
            },
            select: { id: true },
          })
        )?.id ?? null)
      : null

  // Create DB record
  const job = await db.loraTrainingJob.create({
    data: {
      userId: dbUser.id,
      name: data.name,
      triggerWord: data.triggerWord,
      loraType: data.loraType,
      baseModel: data.provider === 'fal' ? 'flux-dev-fal' : 'flux-dev',
      trainingImageKeys: imageKeys,
      externalTrainingId: statusUrl
        ? JSON.stringify({ id: externalId, statusUrl, provider: 'fal' })
        : externalId,
      status: 'TRAINING',
      startedAt: new Date(),
      characterCardId: data.characterCardId ?? null,
      lookId: lookId ?? null,
    },
  })

  logger.info('LoRA training submitted', {
    jobId: job.id,
    userId: dbUser.id,
    externalId,
    provider: data.provider,
    imageCount: data.trainingImages.length,
  })

  return toRecord(job)
}

// ─── Check Status ─────────────────────────────────────────────────

export async function checkLoraTrainingStatus(
  clerkId: string,
  jobId: string,
): Promise<LoraTrainingRecord> {
  const dbUser = await ensureUser(clerkId)

  const job = await db.loraTrainingJob.findUnique({
    where: { id: jobId },
    include: { loraAsset: { select: { styleCode: true } } },
  })
  if (!job || job.userId !== dbUser.id) {
    throw new Error('Training job not found')
  }

  // If already terminal
  if (
    job.status === 'COMPLETED' ||
    job.status === 'FAILED' ||
    job.status === 'CANCELED'
  ) {
    // If completed but not yet transferred to R2, do it now
    if (
      job.status === 'COMPLETED' &&
      job.loraUrl &&
      (!job.loraStorageKey || job.loraStorageKey.endsWith('.tar'))
    ) {
      try {
        const { publicUrl, storageKey } = await transferLoraToR2(
          job.loraUrl,
          dbUser.id,
          jobId,
        )
        const updated = await db.loraTrainingJob.update({
          where: { id: jobId },
          data: { loraUrl: publicUrl, loraStorageKey: storageKey },
          include: { loraAsset: { select: { styleCode: true } } },
        })
        logger.info('LoRA weights retroactively transferred to R2', {
          jobId,
          storageKey,
        })
        await ensureLoraAssetFromTrainingJob(jobId)
        return toRecord(updated)
      } catch (err) {
        logger.warn('Failed to retroactively transfer LoRA to R2', {
          jobId,
          error: err instanceof Error ? err.message : 'Unknown',
        })
      }
    }
    if (job.status === 'COMPLETED') {
      await ensureLoraAssetFromTrainingJob(jobId)
    }
    return toRecord(job)
  }

  if (!job.externalTrainingId) {
    throw new Error('Training job has no external ID')
  }

  // Detect provider from externalTrainingId format
  let isFalProvider = false
  let falMeta: { id: string; statusUrl: string } | null = null
  try {
    const parsed = JSON.parse(job.externalTrainingId) as {
      provider?: string
      id?: string
      statusUrl?: string
    }
    if (parsed.provider === 'fal' && parsed.statusUrl) {
      isFalProvider = true
      falMeta = { id: parsed.id!, statusUrl: parsed.statusUrl }
    }
  } catch {
    // Not JSON → Replicate training ID
  }

  // Find the right API key
  const adapterType = isFalProvider ? 'fal' : 'replicate'
  const apiKeyRecord = await db.userApiKey.findFirst({
    where: {
      userId: dbUser.id,
      adapterType,
      isActive: true,
    },
  })
  if (!apiKeyRecord) {
    throw new Error(`No active ${adapterType} API key found`)
  }
  const apiKey = decryptApiKey(apiKeyRecord.encryptedKey)

  // Poll the right provider
  let newStatus: string = job.status
  let loraUrl: string | null = null
  let errorMsg: string | null = null

  if (isFalProvider && falMeta) {
    const result = await checkFalLoraTrainingStatus({
      apiKey,
      statusUrl: falMeta.statusUrl,
      responseUrl: falMeta.statusUrl.replace('/status', ''),
    })
    const falStatusMap: Record<string, string> = {
      IN_QUEUE: 'TRAINING',
      IN_PROGRESS: 'TRAINING',
      COMPLETED: 'COMPLETED',
      FAILED: 'FAILED',
    }
    newStatus = falStatusMap[result.status] ?? job.status
    loraUrl = result.loraUrl
  } else {
    const result = await checkReplicateLoraTrainingStatus({
      apiKey,
      trainingId: job.externalTrainingId,
    })
    const repStatusMap: Record<string, string> = {
      starting: 'TRAINING',
      processing: 'TRAINING',
      succeeded: 'COMPLETED',
      failed: 'FAILED',
      canceled: 'CANCELED',
    }
    newStatus = repStatusMap[result.status] ?? job.status
    loraUrl = result.loraUrl
    errorMsg = result.error
  }

  const updateData: Record<string, unknown> = {
    status: newStatus,
  }

  if (newStatus === 'COMPLETED' && loraUrl) {
    // Transfer LoRA weights from provider CDN to R2 (extract .safetensors from .tar)
    let persistedLoraUrl = loraUrl
    try {
      const { publicUrl, storageKey } = await transferLoraToR2(
        loraUrl,
        dbUser.id,
        jobId,
      )
      persistedLoraUrl = publicUrl
      updateData.loraStorageKey = storageKey
      logger.info('LoRA weights transferred to R2', { jobId, storageKey })
    } catch (transferErr) {
      logger.warn('Failed to transfer LoRA to R2, using provider URL', {
        jobId,
        error: transferErr instanceof Error ? transferErr.message : 'Unknown',
      })
    }
    updateData.loraUrl = persistedLoraUrl
    updateData.completedAt = new Date()
    updateData.progress = 1
    loraUrl = persistedLoraUrl
  }

  if (newStatus === 'FAILED') {
    updateData.errorMessage = errorMsg
    updateData.completedAt = new Date()
  }

  if (newStatus === 'TRAINING') {
    updateData.progress = 0.5
  }

  const updated = await db.loraTrainingJob.update({
    where: { id: jobId },
    data: updateData,
    include: { loraAsset: { select: { styleCode: true } } },
  })

  if (newStatus === 'COMPLETED') {
    await ensureLoraAssetFromTrainingJob(jobId)
  }

  return toRecord(updated)
}

// ─── List Jobs ────────────────────────────────────────────────────

export async function listLoraTrainingJobs(
  clerkId: string,
): Promise<LoraTrainingRecord[]> {
  const dbUser = await ensureUser(clerkId)

  const jobs = await db.loraTrainingJob.findMany({
    where: { userId: dbUser.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: { loraAsset: { select: { styleCode: true } } },
  })

  // Auto-transfer completed jobs that still have provider URLs (not R2)
  for (const job of jobs) {
    if (
      job.status === 'COMPLETED' &&
      job.loraUrl &&
      (!job.loraStorageKey || job.loraStorageKey.endsWith('.tar'))
    ) {
      try {
        const { publicUrl, storageKey } = await transferLoraToR2(
          job.loraUrl,
          dbUser.id,
          job.id,
        )
        await db.loraTrainingJob.update({
          where: { id: job.id },
          data: { loraUrl: publicUrl, loraStorageKey: storageKey },
        })
        job.loraUrl = publicUrl
        job.loraStorageKey = storageKey
        logger.info('LoRA weights auto-transferred to R2 on list', {
          jobId: job.id,
          storageKey,
        })
      } catch (err) {
        logger.warn('Failed to auto-transfer LoRA on list', {
          jobId: job.id,
          error: err instanceof Error ? err.message : 'Unknown',
        })
      }
    }
    if (job.status === 'COMPLETED' && job.loraUrl) {
      await ensureLoraAssetFromTrainingJob(job.id)
    }
  }

  return jobs.map(toRecord)
}

// ─── Get Single Job ───────────────────────────────────────────────

export async function getLoraTrainingJob(
  clerkId: string,
  jobId: string,
): Promise<LoraTrainingRecord> {
  const dbUser = await ensureUser(clerkId)

  const job = await db.loraTrainingJob.findUnique({
    where: { id: jobId },
    include: { loraAsset: { select: { styleCode: true } } },
  })
  if (!job || job.userId !== dbUser.id) {
    throw new Error('Training job not found')
  }

  return toRecord(job)
}
