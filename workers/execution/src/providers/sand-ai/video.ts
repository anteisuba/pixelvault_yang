import type {
  ExecutionEnv,
  FalQueueStatusResult,
  FalQueueSubmitResult,
  WorkerRunContext,
} from '../../index'
import { reportProviderJobId } from '../../lib/app-bridge'
import { isRecord, readNumberField, readStringField } from '../../lib/fields'
import { JSON_CONTENT_TYPE } from '../../lib/http'
import {
  WORKER_GENERATION_ERROR_CODES,
  createProviderNoOutputError,
  createProviderPayloadError,
  createProviderResponseError,
} from '../../lib/provider-error'
import {
  SAND_AI_DEFAULT_BASE_URL,
  buildSandAiVideoRequest,
  mapSandAiStatus,
} from './video-request-builder'

// ─── Sand AI (MAGI-2) official direct Ark-compatible video ───────
// Endpoint: https://api.sand.ai/compatible/ark/api/v3/contents/generations/tasks
// Download URLs expire in 60 minutes; the workflow ingests directly to R2 on
// completion so no expired provider URL ever reaches the app database.

const SAND_AI_CONTENT_FILTER_CODES = new Set([
  'inputtextsensitivecontentdetected',
  'inputimagesensitivecontentdetected',
  'inputvideosensitivecontentdetected',
  'outputvideosensitivecontentdetected',
  'sensitivecontentdetected',
  'content_policy_violation',
])

function classifySandAiTaskErrorCode(
  rawCode: string | null,
  rawMessage: string | null,
): string | undefined {
  const normalizedCode = rawCode?.trim().toLowerCase() ?? ''
  const joined = `${normalizedCode} ${rawMessage ?? ''}`.toLowerCase()

  if (
    SAND_AI_CONTENT_FILTER_CODES.has(normalizedCode) ||
    /sensitive|content[_\s-]?policy|safety|moderation|nsfw/.test(joined)
  ) {
    return WORKER_GENERATION_ERROR_CODES.CONTENT_FILTERED
  }
  if (/rate[_\s-]?limit|too[_\s-]?many[_\s-]?requests/.test(joined)) {
    return WORKER_GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT
  }
  if (/balance|billing|payment|insufficient|quota/.test(joined)) {
    return WORKER_GENERATION_ERROR_CODES.PROVIDER_INSUFFICIENT_BALANCE
  }
  return rawCode ?? undefined
}

export async function submitSandAiQueue(
  context: WorkerRunContext,
  apiKey: string,
  env: ExecutionEnv,
): Promise<FalQueueSubmitResult> {
  if (context.outputType !== 'VIDEO') {
    throw new Error('Sand AI video branch handles VIDEO output only.')
  }

  const baseUrl = (
    context.providerInput.providerBaseUrl ?? SAND_AI_DEFAULT_BASE_URL
  ).replace(/\/$/, '')
  const endpoint = `${baseUrl}/contents/generations/tasks`
  const body = buildSandAiVideoRequest({
    prompt: context.providerInput.prompt,
    modelId: context.providerInput.modelId,
    externalModelId: context.providerInput.externalModelId,
    aspectRatio: context.providerInput.aspectRatio,
    duration: context.providerInput.duration,
    referenceImage: context.providerInput.referenceImage,
    referenceImages: context.providerInput.referenceImages,
    videoUrls: context.providerInput.videoUrls,
    audioUrls: context.providerInput.audioUrls,
    resolution: context.providerInput.resolution,
    videoDefaults: context.providerInput.videoDefaults,
    generateAudio: context.providerInput.generateAudio,
    seed: context.providerInput.seed,
  })

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': JSON_CONTENT_TYPE,
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: context.providerId,
      phase: 'queue_submit',
      fallbackMessage: `Sand AI submit failed with status ${response.status}`,
    })
  }

  const data = (await response.json()) as Record<string, unknown>
  const submitFailure = createProviderPayloadError(data, {
    provider: context.providerId,
    phase: 'queue_submit',
    fallbackMessage: 'Sand AI submit reported failure.',
  })
  if (submitFailure) throw submitFailure

  const taskId = readStringField(data, 'id')
  if (!taskId) {
    throw new Error('Sand AI submit returned no task id.')
  }

  await reportProviderJobId(env, context, taskId)

  const taskUrl = `${baseUrl}/contents/generations/tasks/${taskId}`
  return { requestId: taskId, statusUrl: taskUrl, responseUrl: taskUrl }
}

export async function pollSandAiQueue(
  queue: FalQueueSubmitResult,
  apiKey: string,
  providerId: string,
): Promise<FalQueueStatusResult> {
  const response = await fetch(queue.statusUrl, {
    headers: { Authorization: `Bearer ${apiKey}` },
  })

  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: providerId,
      phase: 'status_poll',
      fallbackMessage: `Sand AI status poll failed with status ${response.status}`,
      requestId: queue.requestId,
    })
  }

  const data = (await response.json()) as Record<string, unknown>
  const rawStatus = readStringField(data, 'status') ?? ''
  const status = mapSandAiStatus(rawStatus)
  const providerMetadata = {
    requestId: queue.requestId,
    statusUrl: queue.statusUrl,
    providerStatus: rawStatus,
  }

  if (status === 'FAILED') {
    const error = isRecord(data.error) ? data.error : null
    const rawCode = error ? readStringField(error, 'code') : null
    const rawMessage = error ? readStringField(error, 'message') : null
    return {
      status: 'FAILED',
      error: rawMessage ?? `Sand AI task ${rawStatus}.`,
      errorCode: classifySandAiTaskErrorCode(rawCode, rawMessage),
      providerMetadata,
    }
  }

  if (status !== 'COMPLETED') {
    return { status, providerMetadata }
  }

  const content = isRecord(data.content) ? data.content : null
  const artifactUrl = content ? readStringField(content, 'video_url') : null
  if (!artifactUrl) {
    throw createProviderNoOutputError({
      provider: providerId,
      phase: 'result_fetch',
      message: 'Sand AI task succeeded but returned no video URL.',
      requestId: queue.requestId,
      providerMetadata,
    })
  }

  const seed = readNumberField(data, 'seed')
  return {
    status: 'COMPLETED',
    artifactUrl,
    ...(seed != null && seed >= 0 ? { seed } : {}),
    providerMetadata,
  }
}
