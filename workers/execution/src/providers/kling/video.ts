import type {
  ExecutionEnv,
  FalQueueStatusResult,
  FalQueueSubmitResult,
  WorkerRunContext,
  WorkerVideoRunContext,
} from '../../index'
import { reportProviderJobId } from '../../lib/app-bridge'
import { isRecord, readStringField } from '../../lib/fields'
import {
  WorkerProviderError,
  WORKER_GENERATION_ERROR_CODES as ERROR,
} from '../../lib/provider-error'

// Official API, https://kling.ai/document-api/api/video/4-5-preview
const BASE = 'https://api-singapore.klingai.com'
const MODEL = 'kling-4.5-preview'

export function buildKlingRequest(
  input: WorkerVideoRunContext['providerInput'],
) {
  if (input.externalModelId !== MODEL) throw new Error('Unexpected Kling model')
  if (input.klingDraftId) {
    return {
      path: '/draft-to-video/' + MODEL,
      body: { draft_id: input.klingDraftId, settings: { resolution: '1080p' } },
    }
  }
  const images = input.referenceImages?.length
    ? input.referenceImages
    : input.referenceImage
      ? [input.referenceImage]
      : []
  const resolution = input.resolution ?? '1080p'
  const duration = input.duration
  if (
    images.length > 2 ||
    !['480p', '1080p'].includes(resolution) ||
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < 3 ||
    duration > 45
  )
    throw new Error('Invalid Kling video parameters')
  const settings = {
    duration,
    resolution,
    ...(input.klingPromptMode === 'precision'
      ? { prompt_mode: 'precision' }
      : {}),
  }
  if (!images.length)
    return {
      path: '/text-to-video/' + MODEL,
      body: {
        prompt: input.prompt,
        settings: { ...settings, aspect_ratio: input.aspectRatio },
      },
    }
  return {
    path: '/image-to-video/' + MODEL,
    body: {
      contents: [
        { type: 'prompt', text: input.prompt },
        ...images.map((url, i) => ({
          type: i === 0 ? 'first_frame' : 'last_frame',
          url,
        })),
      ],
      settings,
    },
  }
}

function classify(code: number, status: number) {
  if ((code >= 1000 && code <= 1004) || status === 401)
    return ERROR.INVALID_API_KEY
  if (code === 1101 || code === 1102) return ERROR.PROVIDER_INSUFFICIENT_BALANCE
  if (code === 1103) return ERROR.KLING_PERMISSION_DENIED
  if (code === 1202 || code === 1203 || status === 403)
    return ERROR.MODEL_UNAVAILABLE
  if (code === 1300 || code === 1301) return ERROR.CONTENT_FILTERED
  if (code === 1302 || code === 1303 || status === 429)
    return ERROR.PROVIDER_RATE_LIMIT
  if (status >= 500) return ERROR.PROVIDER_OVERLOADED
  return ERROR.UNKNOWN
}

async function request(url: string, apiKey: string, body?: object) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const result: unknown = await response.json().catch(() => null)
  const code =
    isRecord(result) && typeof result.code === 'number' ? result.code : -1
  if (!response.ok || !isRecord(result) || code !== 0)
    throw new WorkerProviderError({
      message: 'Kling API rejected the request (' + code + ')',
      provider: 'kling',
      phase: body ? 'queue_submit' : 'status_poll',
      httpStatus: response.status,
      errorCode: classify(code, response.status),
      errorType: String(code),
      requestId: isRecord(result)
        ? (readStringField(result, 'request_id') ?? undefined)
        : undefined,
    })
  return result.data
}

const taskUrl = (id: string) =>
  BASE + '/tasks?task_ids=' + encodeURIComponent(id)

export async function submitKlingQueue(
  context: WorkerRunContext,
  apiKey: string,
  env: ExecutionEnv,
): Promise<FalQueueSubmitResult> {
  if (
    context.outputType !== 'VIDEO' ||
    !context.apiKeyId ||
    context.useSystemKey
  )
    throw new Error('Kling requires a user video key')
  const { path, body } = buildKlingRequest(context.providerInput)
  const data = await request(BASE + path, apiKey, body)
  const id = isRecord(data) ? readStringField(data, 'id') : null
  if (!id) throw new Error('Kling returned no task ID')
  await reportProviderJobId(env, context, id)
  return { requestId: id, statusUrl: taskUrl(id), responseUrl: taskUrl(id) }
}

function expiresAt(value: unknown) {
  const n =
    typeof value === 'string' && !/^\d+$/.test(value)
      ? Date.parse(value)
      : Number(value)
  if (!Number.isFinite(n) || n <= 0) return
  const date = new Date(n < 1e12 ? n * 1000 : n)
  if (Number.isFinite(date.getTime())) return date.toISOString()
}

export async function pollKlingQueue(
  queue: FalQueueSubmitResult,
  apiKey: string,
  context: WorkerRunContext,
): Promise<FalQueueStatusResult> {
  if (
    context.outputType !== 'VIDEO' ||
    !context.apiKeyId ||
    context.useSystemKey
  )
    throw new Error('Kling requires a user video key')
  const tasks = await request(taskUrl(queue.requestId), apiKey)
  const task =
    Array.isArray(tasks) &&
    tasks.find((t) => isRecord(t) && t.id === queue.requestId)
  if (!isRecord(task)) throw new Error('Kling task ID missing from query')
  const meta = { requestId: queue.requestId, providerStatus: task.status }
  if (task.status === 'submitted' || task.status === 'processing')
    return {
      status: task.status === 'submitted' ? 'IN_QUEUE' : 'IN_PROGRESS',
      providerMetadata: meta,
    }
  if (task.status === 'failed') {
    const policy =
      /sensitive|risk control|content (?:security|policy|moderation)|敏感|审核/i.test(
        String(task.message),
      )
    return {
      status: 'FAILED',
      error: 'Kling video task failed',
      errorCode: policy
        ? ERROR.CONTENT_FILTERED
        : classify(Number(task.code), 200),
      providerMetadata: meta,
    }
  }
  if (task.status !== 'succeeded')
    throw new Error('Unrecognized Kling task status')
  const output =
    Array.isArray(task.outputs) &&
    task.outputs.find((o) => isRecord(o) && o.type === 'video')
  const artifactUrl = isRecord(output) ? readStringField(output, 'url') : null
  if (!isRecord(output) || !artifactUrl || !artifactUrl.startsWith('https://'))
    throw new WorkerProviderError({
      message: 'Kling returned no video',
      provider: 'kling',
      phase: 'result_fetch',
      errorCode: ERROR.PROVIDER_NO_OUTPUT,
    })
  const id = readStringField(output, 'id')
  const deadline = expiresAt(output.expires_at)
  const usage = isRecord(task.usage) ? task.usage : null
  const duration = Number(usage?.output_duration ?? output.duration)
  const draft =
    context.providerInput.resolution === '480p' &&
    !context.providerInput.klingDraftId &&
    id &&
    deadline
  return {
    status: 'COMPLETED',
    artifactUrl,
    ...(duration > 0 && Number.isFinite(duration) ? { duration } : {}),
    providerMetadata: {
      ...meta,
      ...(draft
        ? {
            klingDraft: { id, expiresAt: deadline, apiKeyId: context.apiKeyId },
          }
        : {}),
    },
  }
}
