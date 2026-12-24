import type { WorkflowStep } from 'cloudflare:workers'

import type { ExecutionProgressStage } from '../../../../src/constants/generation-progress'
import type { ExecutionEnv } from '../index'
// ⚠ 带 `.ts`：端到端的假 Worker 用 node 直接跑这个文件（e2e/fake-worker/server.ts），不经打包。
import {
  buildWorkerFailureCallbackData,
  WORKER_GENERATION_ERROR_CODES,
  WorkerProviderError,
} from './provider-error.ts'

/**
 * Worker ↔ 应用的那座桥（o-worker 第 2 步，2026-11-01；docs/design/worker.md）：
 * 签名、取 key、回调各只剩一份。此前取 key 抄了 3 份、结果回调 3 份，修一处漏一处。
 *
 * ⚠ 签名口径与应用侧 `src/lib/signature-verifiers/internal-execution.ts` 一字不差
 *   （版本 · 时间戳 · nonce · 方法 · 路径 · body SHA-256），改一边必须改另一边。
 */

const EXECUTION_SIGNATURE_VERSION = 'v1'
const EXECUTION_SIGNATURE_HEADER = 'X-Execution-Signature'
const EXECUTION_SIGNATURE_VERSION_HEADER = 'X-Execution-Signature-Version'
const EXECUTION_TIMESTAMP_HEADER = 'X-Execution-Timestamp'
const EXECUTION_NONCE_HEADER = 'X-Execution-Nonce'
const EXECUTION_SIGNATURE_ALGORITHM = 'HMAC'
const EXECUTION_SIGNATURE_HASH = 'SHA-256'
const EXECUTION_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const JSON_CONTENT_TYPE = 'application/json'
/** 应用不回话时最多等这么久；没有它，一步会一直挂到引擎的步骤超时。 */
const APP_REQUEST_TIMEOUT_MS = 120_000

/** 桥只需要这一把密钥；不 import Worker 的整个 env 类型，免得和 index.ts 互相引用。 */
interface BridgeEnv {
  INTERNAL_CALLBACK_SECRET?: string
}

/** 一次运行在桥上要用到的字段（图 / 视频 / 音频 / 3D 的上下文都有）。 */
interface BridgeRunContext {
  runId: string
  callbackUrl: string
  resolveKeyUrl: string
  apiKeyId?: string | null
  providerId: string
  useSystemKey?: boolean
}

export async function readText(request: Request): Promise<string | null> {
  try {
    return await request.text()
  } catch {
    return null
  }
}

export function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export function hexToBytes(value: string): Uint8Array | null {
  const normalized = value.trim().toLowerCase()
  if (normalized.length % 2 !== 0 || !/^[0-9a-f]+$/.test(normalized)) {
    return null
  }

  const bytes = new Uint8Array(normalized.length / 2)
  for (let index = 0; index < normalized.length; index += 2) {
    bytes[index / 2] = Number.parseInt(normalized.slice(index, index + 2), 16)
  }
  return bytes
}

export function timingSafeEqualHex(left: string, right: string): boolean {
  const leftBytes = hexToBytes(left)
  const rightBytes = hexToBytes(right)

  if (!leftBytes || !rightBytes || leftBytes.length !== rightBytes.length) {
    return false
  }

  let diff = 0
  for (let index = 0; index < leftBytes.length; index += 1) {
    diff |= leftBytes[index] ^ rightBytes[index]
  }
  return diff === 0
}

export async function signBody(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: EXECUTION_SIGNATURE_ALGORITHM, hash: EXECUTION_SIGNATURE_HASH },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    EXECUTION_SIGNATURE_ALGORITHM,
    key,
    encoder.encode(body),
  )

  return toHex(signature)
}

async function hashBody(body: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(body),
  )
  return toHex(digest)
}

async function buildCanonicalSignedRequest(input: {
  body: string
  method: string
  pathname: string
  timestamp: string
  nonce: string
}): Promise<string> {
  return [
    EXECUTION_SIGNATURE_VERSION,
    input.timestamp,
    input.nonce,
    input.method.toUpperCase(),
    input.pathname,
    await hashBody(input.body),
  ].join('\n')
}

export async function createSignedRequestHeaders(input: {
  secret: string
  body: string
  url: string
  method?: string
  timestamp?: number
  nonce?: string
}): Promise<Record<string, string>> {
  const method = input.method ?? 'POST'
  const timestamp = String(input.timestamp ?? Date.now())
  const nonce = input.nonce ?? crypto.randomUUID()
  const canonical = await buildCanonicalSignedRequest({
    body: input.body,
    method,
    pathname: new URL(input.url).pathname,
    timestamp,
    nonce,
  })

  return {
    [EXECUTION_SIGNATURE_VERSION_HEADER]: EXECUTION_SIGNATURE_VERSION,
    [EXECUTION_TIMESTAMP_HEADER]: timestamp,
    [EXECUTION_NONCE_HEADER]: nonce,
    [EXECUTION_SIGNATURE_HEADER]: await signBody(input.secret, canonical),
  }
}

export async function verifySignedBody(
  request: Request,
  secret: string,
): Promise<string | null> {
  const rawBody = await readText(request)
  const signature = request.headers.get(EXECUTION_SIGNATURE_HEADER)
  const version = request.headers.get(EXECUTION_SIGNATURE_VERSION_HEADER)
  const timestamp = request.headers.get(EXECUTION_TIMESTAMP_HEADER)
  const nonce = request.headers.get(EXECUTION_NONCE_HEADER)

  if (
    !rawBody ||
    !signature ||
    version !== EXECUTION_SIGNATURE_VERSION ||
    !timestamp ||
    !/^\d{13}$/.test(timestamp) ||
    !nonce ||
    !/^[a-zA-Z0-9_-]{16,128}$/.test(nonce)
  ) {
    return null
  }

  const timestampMs = Number(timestamp)
  if (
    !Number.isSafeInteger(timestampMs) ||
    Math.abs(Date.now() - timestampMs) > EXECUTION_MAX_CLOCK_SKEW_MS
  ) {
    return null
  }

  const canonical = await buildCanonicalSignedRequest({
    body: rawBody,
    method: request.method,
    pathname: new URL(request.url).pathname,
    timestamp,
    nonce,
  })
  const expectedSignature = await signBody(secret, canonical)
  return timingSafeEqualHex(signature, expectedSignature) ? rawBody : null
}

export async function postSignedJson(
  url: string,
  secret: string,
  payload: unknown,
): Promise<Response> {
  const body = JSON.stringify(payload)
  const signatureHeaders = await createSignedRequestHeaders({
    secret,
    body,
    url,
  })

  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': JSON_CONTENT_TYPE,
      ...signatureHeaders,
    },
    body,
    signal: AbortSignal.timeout(APP_REQUEST_TIMEOUT_MS),
  })
}

function requireSecret(env: BridgeEnv): string {
  if (!env.INTERNAL_CALLBACK_SECRET) {
    throw new Error('Internal callback secret is not configured.')
  }
  return env.INTERNAL_CALLBACK_SECRET
}

/** 向应用要这次运行的供应商 key（应用侧按 runId 核对任务、归属与状态）。 */
export async function resolveRunApiKey(
  env: BridgeEnv,
  context: Pick<
    BridgeRunContext,
    'resolveKeyUrl' | 'runId' | 'apiKeyId' | 'providerId' | 'useSystemKey'
  >,
): Promise<string> {
  const response = await postSignedJson(
    context.resolveKeyUrl,
    requireSecret(env),
    {
      runId: context.runId,
      apiKeyId: context.apiKeyId,
      adapterType: context.providerId,
      useSystemKey: context.useSystemKey,
    },
  )

  // 应用明确不给：这把 key 已经删了 / 停了，再问也一样，直接把原因报回去。
  if (response.status === 403) {
    throw new WorkerProviderError({
      message: 'The API key for this run is no longer available.',
      provider: context.providerId,
      phase: 'resolve-key',
      httpStatus: response.status,
      // 平台自己的 key 没配好，⛔ 不说成用户的 key 无效。
      errorCode: context.useSystemKey
        ? WORKER_GENERATION_ERROR_CODES.MODEL_UNAVAILABLE
        : WORKER_GENERATION_ERROR_CODES.INVALID_API_KEY,
    })
  }
  if (!response.ok) {
    throw new Error(`Resolve key failed with status ${response.status}`)
  }

  const payload = (await response.json()) as {
    success?: boolean
    data?: { apiKey?: unknown }
  }

  if (payload.success !== true || typeof payload.data?.apiKey !== 'string') {
    throw new Error('Resolve key returned an invalid response.')
  }

  return payload.data.apiKey
}

/** 用户自己存的 Civitai 下载 token；没存回 null（有的 LoRA 不需要）。 */
export async function resolveRunCivitaiToken(
  env: BridgeEnv,
  context: Pick<BridgeRunContext, 'resolveKeyUrl' | 'runId'>,
): Promise<string | null> {
  const response = await postSignedJson(
    context.resolveKeyUrl,
    requireSecret(env),
    {
      runId: context.runId,
      keyKind: 'civitai',
    },
  )

  if (!response.ok) return null

  const payload = (await response.json()) as {
    success?: boolean
    data?: { apiKey?: unknown }
  }

  return payload.success === true && typeof payload.data?.apiKey === 'string'
    ? payload.data.apiKey
    : null
}

/** 结果回调（成功 / 失败都走它），应用侧写库。 */
export async function emitRunResultCallback(
  env: BridgeEnv,
  context: Pick<BridgeRunContext, 'callbackUrl' | 'runId'>,
  data: unknown,
): Promise<void> {
  const callbackResponse = await postSignedJson(
    context.callbackUrl,
    requireSecret(env),
    {
      runId: context.runId,
      kind: 'result',
      ts: new Date().toISOString(),
      data,
    },
  )

  if (!callbackResponse.ok) {
    throw new Error(`Callback failed with status ${callbackResponse.status}`)
  }
}

/**
 * 送不到就接着送：15 秒起、每次翻倍、共 10 次，合计约 4.3 小时。这时服务商已经收了钱，
 * 应用或数据库短时连不上，慢慢等它恢复。
 */
const CALLBACK_STEP_CONFIG = {
  retries: { limit: 10, delay: '15 seconds', backoff: 'exponential' },
} as const

/**
 * 一次运行的收尾：`generate` 出了结果就送结果，抛错才报失败；交回 null = 已取消，什么都不报。
 *
 * ⚠ 送结果在 try 外面：送不到 ≠ 生成失败，⛔ 改发失败回调 —— 成品已经存好，应用恢复后
 *   先收到「失败」就会把它作废。
 */
export async function reportRunOutcome(
  env: BridgeEnv,
  step: WorkflowStep,
  event: {
    payload: Pick<BridgeRunContext, 'callbackUrl' | 'runId'>
    instanceId: string
  },
  generate: () => Promise<object | null>,
): Promise<{ status: 'COMPLETED' | 'FAILED' | 'CANCELLED'; runId: string }> {
  const context = event.payload
  const { runId } = context

  let result: object | null
  try {
    result = await generate()
  } catch (error) {
    const failureData = buildWorkerFailureCallbackData(error, {
      message: 'Workflow execution failed.',
      providerMetadata: { workflowInstanceId: event.instanceId },
    })
    await step.do('callback-failure', CALLBACK_STEP_CONFIG, () =>
      emitRunResultCallback(env, context, failureData),
    )
    return { status: 'FAILED', runId }
  }
  if (!result) return { status: 'CANCELLED', runId }

  await step.do('callback-result', CALLBACK_STEP_CONFIG, () =>
    emitRunResultCallback(env, context, result),
  )
  return { status: 'COMPLETED', runId }
}

/**
 * Best-effort upstream-id report: fired right after a provider submit
 * returns an id, before the workflow starts polling, so the app can persist
 * `GenerationJob.providerJobId` in time for a user-initiated cancel to find
 * it. Mirrors `cancelRunnerImageJob`'s best-effort shape — swallow every
 * failure (missing secret, network error, non-2xx) and just log a warning.
 * Never throw: a failed report must not take down the provider submission
 * that already succeeded.
 */
export async function reportProviderJobId(
  env: ExecutionEnv,
  context: { runId: string; callbackUrl: string },
  providerJobId: string,
): Promise<void> {
  if (!env.INTERNAL_CALLBACK_SECRET) return

  try {
    const response = await postSignedJson(
      context.callbackUrl,
      env.INTERNAL_CALLBACK_SECRET,
      {
        runId: context.runId,
        kind: 'status',
        ts: new Date().toISOString(),
        data: { providerJobId },
      },
    )
    if (!response.ok) {
      console.warn('reportProviderJobId: callback responded non-2xx', {
        runId: context.runId,
        status: response.status,
      })
    }
  } catch (error) {
    console.warn('reportProviderJobId: callback request failed', {
      runId: context.runId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/**
 * Best-effort progress report: tells the app which execution stage a run is
 * in, so the UI can tell "queued behind a cold GPU" apart from "the GPU is
 * drawing". Runner-only today — every other image provider leaves the stage
 * unset and the UI keeps its elapsed-time estimate.
 *
 * Reporting only. It never changes polling or timeouts, and
 * — like `reportProviderJobId` — swallows every failure so a lost progress
 * ping can never take down a healthy generation.
 */
export async function reportExecutionStage(
  env: ExecutionEnv,
  context: { runId: string; callbackUrl: string },
  executionStage: ExecutionProgressStage,
): Promise<void> {
  if (!env.INTERNAL_CALLBACK_SECRET) return

  try {
    const response = await postSignedJson(
      context.callbackUrl,
      env.INTERNAL_CALLBACK_SECRET,
      {
        runId: context.runId,
        kind: 'status',
        ts: new Date().toISOString(),
        data: { executionStage },
      },
    )
    if (!response.ok) {
      console.warn('reportExecutionStage: callback responded non-2xx', {
        runId: context.runId,
        executionStage,
        status: response.status,
      })
    }
  } catch (error) {
    console.warn('reportExecutionStage: callback request failed', {
      runId: context.runId,
      executionStage,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
