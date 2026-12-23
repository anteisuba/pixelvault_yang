import 'server-only'

import { API_KEY_MASK } from '@/constants/api-keys'
import { db } from '@/lib/db'
import type { Prisma } from '@/lib/generated/prisma/client'
import { encryptApiKey, decryptApiKey } from '@/lib/crypto'
import {
  ADAPTER_CUSTOM_MODEL_EXAMPLES,
  AI_ADAPTER_TYPES,
  BYTEDANCE_ARK_ADAPTERS,
  SAND_AI_STATION_ENDPOINTS,
  defaultKeyGroupOf,
  getDefaultProviderConfig,
  isAiAdapterType,
  isBytedanceArkAdapter,
  isSandAiOfficialEndpoint,
  type ProviderConfig,
} from '@/constants/providers'
import {
  AI_PROVIDER_ENDPOINTS,
  ANTHROPIC_API,
  HEALTH_CHECK,
  RUNWAY_API,
} from '@/constants/config'
import { REGION_NOT_SUPPORTED_ERROR } from '@/lib/key-check-reason'
import { logger } from '@/lib/logger'
import { safeFetch } from '@/lib/url-guard'
import { ProviderConfigSchema } from '@/types'
import { elevenLabsAdapter } from '@/services/providers/elevenlabs.adapter'
import { klingAdapter } from '@/services/providers/kling.adapter'
import { ideogramAdapter } from '@/services/providers/ideogram.adapter'
import { pixAiAdapter } from '@/services/providers/pixai.adapter'
import type {
  ApiKeyVerifyResult,
  UpdateApiKeyRequest,
  UserApiKeyRecord,
} from '@/types'

export interface ResolvedApiKeyValue {
  id: string
  modelId: string
  adapterType: AI_ADAPTER_TYPES
  providerConfig: ProviderConfig
  label: string
  keyValue: string
}

function normalizeAdapterType(value: string): AI_ADAPTER_TYPES {
  return isAiAdapterType(value) ? value : AI_ADAPTER_TYPES.HUGGINGFACE
}

function normalizeProviderConfig(
  adapterType: AI_ADAPTER_TYPES,
  value: unknown,
): ProviderConfig {
  const parseResult = ProviderConfigSchema.safeParse(value)
  if (parseResult.success) {
    return parseResult.data
  }

  return getDefaultProviderConfig(adapterType)
}

function toProviderConfigJson(
  providerConfig: ProviderConfig,
): Prisma.InputJsonValue {
  return {
    label: providerConfig.label,
    baseUrl: providerConfig.baseUrl,
    ...(providerConfig.anthropicWorkspaceId
      ? { anthropicWorkspaceId: providerConfig.anthropicWorkspaceId }
      : {}),
  }
}

function getErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) {
    return undefined
  }
  return typeof value.code === 'string' ? value.code : undefined
}

function getErrorLogDetails(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { errorMessage: String(error) }
  }

  const cause = error.cause
  const details: Record<string, unknown> = {
    errorName: error.name,
    errorMessage: error.message,
    errorCode: getErrorCode(error),
  }

  if (cause instanceof Error) {
    details.causeName = cause.name
    details.causeMessage = cause.message
    details.causeCode = getErrorCode(cause)
  } else if (cause !== undefined) {
    details.causeMessage = String(cause)
  }

  return details
}

// ─── Service Functions ────────────────────────────────────────────

export async function listUserApiKeys(
  userId: string,
): Promise<UserApiKeyRecord[]> {
  const records = await db.userApiKey.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
  })

  const credentialGroups = new Map<string, string>()

  return records.map((r) => {
    const adapterType = normalizeAdapterType(r.adapterType)
    const providerConfig = normalizeProviderConfig(
      adapterType,
      r.providerConfig,
    )
    let credentialGroupId = r.id
    if (adapterType === AI_ADAPTER_TYPES.FAL) {
      try {
        const identity = JSON.stringify([
          providerConfig.baseUrl,
          decryptApiKey(r.encryptedKey),
        ])
        credentialGroupId = credentialGroups.get(identity) ?? r.id
        credentialGroups.set(identity, credentialGroupId)
      } catch {
        logger.warn('API key grouping unavailable', { id: r.id })
      }
    }
    return {
      id: r.id,
      modelId: r.modelId,
      adapterType,
      providerConfig: normalizeProviderConfig(adapterType, r.providerConfig),
      label: r.label,
      maskedKey: API_KEY_MASK,
      credentialGroupId,
      isActive: r.isActive,
      isDefault: r.isDefault,
      createdAt: r.createdAt,
    }
  })
}

export async function getApiKeyValueById(
  id: string,
  userId: string,
): Promise<ResolvedApiKeyValue | null> {
  const record = await db.userApiKey.findUnique({ where: { id } })
  if (!record || record.userId !== userId || !record.isActive) return null
  try {
    const adapterType = normalizeAdapterType(record.adapterType)

    return {
      id: record.id,
      modelId: record.modelId,
      adapterType,
      providerConfig: normalizeProviderConfig(
        adapterType,
        record.providerConfig,
      ),
      label: record.label,
      keyValue: decryptApiKey(record.encryptedKey),
    }
  } catch {
    return null
  }
}

export async function findActiveKeyForAdapter(
  userId: string,
  adapterType: AI_ADAPTER_TYPES,
): Promise<ResolvedApiKeyValue | null> {
  const record = await db.userApiKey.findFirst({
    where: { userId, adapterType, isActive: true },
    orderBy: { createdAt: 'desc' },
  })
  if (!record) return null
  try {
    const normalizedAdapter = normalizeAdapterType(record.adapterType)
    return {
      id: record.id,
      modelId: record.modelId,
      adapterType: normalizedAdapter,
      providerConfig: normalizeProviderConfig(
        normalizedAdapter,
        record.providerConfig,
      ),
      label: record.label,
      keyValue: decryptApiKey(record.encryptedKey),
    }
  } catch {
    return null
  }
}

export async function createApiKey(
  userId: string,
  modelId: string,
  adapterType: AI_ADAPTER_TYPES,
  providerConfig: ProviderConfig,
  label: string,
  keyValue: string,
): Promise<UserApiKeyRecord> {
  if (isBytedanceArkAdapter(adapterType)) {
    const station = await detectBytedanceArkStation(keyValue)
    if (station && station !== adapterType) {
      adapterType = station
      providerConfig = getDefaultProviderConfig(station)
      modelId = ADAPTER_CUSTOM_MODEL_EXAMPLES[station]
    }
  } else if (
    adapterType === AI_ADAPTER_TYPES.SAND_AI &&
    isSandAiOfficialEndpoint(providerConfig.baseUrl)
  ) {
    const detectedBaseUrl = await detectSandAiBaseUrl(keyValue)
    if (detectedBaseUrl && detectedBaseUrl !== providerConfig.baseUrl) {
      providerConfig = {
        ...providerConfig,
        baseUrl: detectedBaseUrl,
      }
    }
  }
  const encryptedKey = encryptApiKey(keyValue)
  const maskedKeyValue = API_KEY_MASK
  const providerConfigJson = toProviderConfigJson(providerConfig)

  const record = await db.userApiKey.upsert({
    where: {
      userId_adapterType_modelId: {
        userId,
        adapterType,
        modelId,
      },
    },
    create: {
      userId,
      modelId,
      adapterType,
      providerConfig: providerConfigJson,
      label,
      encryptedKey,
      maskedKey: maskedKeyValue,
      isActive: true,
    },
    update: {
      providerConfig: providerConfigJson,
      label,
      encryptedKey,
      maskedKey: maskedKeyValue,
      isActive: true,
    },
  })

  const normalizedAdapterType = normalizeAdapterType(record.adapterType)

  return {
    id: record.id,
    modelId: record.modelId,
    adapterType: normalizedAdapterType,
    providerConfig: normalizeProviderConfig(
      normalizedAdapterType,
      record.providerConfig,
    ),
    label: record.label,
    maskedKey: API_KEY_MASK,
    isActive: record.isActive,
    isDefault: record.isDefault,
    createdAt: record.createdAt,
  }
}

export async function updateApiKey(
  id: string,
  userId: string,
  data: UpdateApiKeyRequest,
): Promise<UserApiKeyRecord> {
  const existing = await db.userApiKey.findUnique({ where: { id } })
  if (!existing || existing.userId !== userId) {
    throw new Error('API key not found or access denied')
  }

  const updatePayload: Record<string, unknown> = {}
  if (data.label !== undefined) updatePayload.label = data.label
  if (data.isActive !== undefined) updatePayload.isActive = data.isActive
  if (data.keyValue !== undefined) {
    updatePayload.encryptedKey = encryptApiKey(data.keyValue)
    updatePayload.maskedKey = API_KEY_MASK
    const existingAdapter = normalizeAdapterType(existing.adapterType)
    if (existingAdapter === AI_ADAPTER_TYPES.SAND_AI) {
      const existingConfig = normalizeProviderConfig(
        existingAdapter,
        existing.providerConfig,
      )
      if (isSandAiOfficialEndpoint(existingConfig.baseUrl)) {
        const detectedBaseUrl = await detectSandAiBaseUrl(data.keyValue)
        if (detectedBaseUrl && detectedBaseUrl !== existingConfig.baseUrl) {
          updatePayload.providerConfig = toProviderConfigJson({
            ...existingConfig,
            baseUrl: detectedBaseUrl,
          })
        }
      }
    }
  }

  if (data.isDefault) updatePayload.isDefault = true

  const updated = data.isDefault
    ? await db.$transaction(async (tx) => {
        await tx.userApiKey.updateMany({
          where: {
            userId,
            adapterType: {
              in: [
                ...defaultKeyGroupOf(
                  normalizeAdapterType(existing.adapterType),
                ),
              ],
            },
            isDefault: true,
            NOT: { id },
          },
          data: { isDefault: false },
        })
        return tx.userApiKey.update({ where: { id }, data: updatePayload })
      })
    : await db.userApiKey.update({ where: { id }, data: updatePayload })

  const normalizedAdapterType = normalizeAdapterType(updated.adapterType)

  return {
    id: updated.id,
    modelId: updated.modelId,
    adapterType: normalizedAdapterType,
    providerConfig: normalizeProviderConfig(
      normalizedAdapterType,
      updated.providerConfig,
    ),
    label: updated.label,
    maskedKey: API_KEY_MASK,
    isActive: updated.isActive,
    isDefault: updated.isDefault,
    createdAt: updated.createdAt,
  }
}

export async function deleteApiKey(id: string, userId: string): Promise<void> {
  const existing = await db.userApiKey.findUnique({ where: { id } })
  if (!existing || existing.userId !== userId) {
    throw new Error('API key not found or access denied')
  }
  await db.userApiKey.delete({ where: { id } })
}

/**
 * 一把字节 key 属于哪一站：按 `BYTEDANCE_ARK_ADAPTERS` 顺序打各站 `/models`，
 * 先通的那站。都不通返回 null —— 调用方照用户提交的那站存，随后的验证会显示失败。
 */
async function detectBytedanceArkStation(
  keyValue: string,
): Promise<AI_ADAPTER_TYPES | null> {
  for (const station of BYTEDANCE_ARK_ADAPTERS) {
    const result = await verifyAdapterKey(
      station,
      keyValue,
      getDefaultProviderConfig(station),
    )
    if (result.ok) return station
  }
  return null
}

/**
 * 一把 Sand AI key 属于哪一站：并发打海外站（api.sand.ai）与国内站（api.sandai.cn）
 * 的任务探活端点，返回先匹配的站点 baseUrl；两站都不通返回 null，留给随后的验证报失败。
 */
async function detectSandAiBaseUrl(keyValue: string): Promise<string | null> {
  const baseConfig = getDefaultProviderConfig(AI_ADAPTER_TYPES.SAND_AI)
  const probes = await Promise.all(
    SAND_AI_STATION_ENDPOINTS.map(async (baseUrl) => ({
      baseUrl,
      result: await verifyAdapterKey(AI_ADAPTER_TYPES.SAND_AI, keyValue, {
        ...baseConfig,
        baseUrl,
      }),
    })),
  )
  return probes.find((probe) => probe.result.ok)?.baseUrl ?? null
}

// ─── Lightweight auth verification per adapter ───────────────────

/** 地区不支持、Gemini 的 key 填错（它回 400）都只写在正文里，光看状态码认不出。 */
async function rejectionError(response: Response): Promise<string> {
  const body = await response.text().catch(() => '')
  if (/unsupported_country|location is not supported/i.test(body)) {
    return REGION_NOT_SUPPORTED_ERROR
  }
  if (body.includes('API_KEY_INVALID')) return 'HTTP 401'
  return `HTTP ${response.status}`
}

async function verifyAdapterKey(
  adapterType: AI_ADAPTER_TYPES,
  apiKey: string,
  providerConfig: ProviderConfig,
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const timeoutMs = HEALTH_CHECK.TIMEOUT_MS
  const start = Date.now()
  const { baseUrl } = providerConfig

  try {
    let response: Response

    switch (adapterType) {
      case AI_ADAPTER_TYPES.IDEOGRAM:
      case AI_ADAPTER_TYPES.ELEVENLABS:
      case AI_ADAPTER_TYPES.KLING:
      case AI_ADAPTER_TYPES.PIXAI: {
        const adapter = {
          [AI_ADAPTER_TYPES.IDEOGRAM]: ideogramAdapter,
          [AI_ADAPTER_TYPES.ELEVENLABS]: elevenLabsAdapter,
          [AI_ADAPTER_TYPES.KLING]: klingAdapter,
          [AI_ADAPTER_TYPES.PIXAI]: pixAiAdapter,
        }[adapterType]
        const health = await adapter.healthCheck?.({
          modelId: ADAPTER_CUSTOM_MODEL_EXAMPLES[adapterType],
          apiKey,
          baseUrl,
          timeoutMs,
        })
        return {
          ok: health?.status === 'available',
          latencyMs: health?.latencyMs ?? 0,
          ...(health?.error ? { error: health.error } : {}),
        }
      }
      case AI_ADAPTER_TYPES.OPENAI: {
        // GET /models — lightweight auth check
        const url = baseUrl.replace(/\/images\/?$/, '/models')
        response = await safeFetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      // Same OpenAI-compatible `GET /models` auth probe for both — xAI's docs
      // state full OpenAI REST compatibility, and `/v1/models` is part of it.
      case AI_ADAPTER_TYPES.DEEPSEEK:
      case AI_ADAPTER_TYPES.XAI: {
        const url = `${baseUrl.replace(/\/$/, '')}/models`
        response = await safeFetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.GEMINI: {
        // GET /models — list models to verify key
        const url = `${baseUrl.replace(/\/$/, '')}`
        response = await safeFetch(url, {
          method: 'GET',
          headers: { 'x-goog-api-key': apiKey },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.ANTHROPIC: {
        const url = `${baseUrl.replace(/\/$/, '')}${ANTHROPIC_API.MODELS_PATH}`
        response = await safeFetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'anthropic-version': ANTHROPIC_API.VERSION,
            ...(providerConfig.anthropicWorkspaceId
              ? {
                  'anthropic-workspace-id': providerConfig.anthropicWorkspaceId,
                }
              : {}),
            'x-api-key': apiKey,
          },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.FAL: {
        // GET queue endpoint — just auth check
        logger.info('Verifying FAL key against queue.fal.run', { timeoutMs })
        logger.info('FAL API key verification request started', {
          url: 'https://queue.fal.run',
          timeoutMs,
        })
        response = await fetch('https://queue.fal.run', {
          method: 'GET',
          headers: { Authorization: `Key ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        // fal returns 404 for root but still validates auth (401/403 = bad key)
        const latencyMs = Date.now() - start
        logger.info('FAL API key verification response received', {
          status: response.status,
          latencyMs,
          ok: response.status !== 401 && response.status !== 403,
        })
        if (response.status === 401 || response.status === 403) {
          return { ok: false, latencyMs, error: `HTTP ${response.status}` }
        }
        return { ok: true, latencyMs }
      }
      case AI_ADAPTER_TYPES.RUNWAY: {
        const url = `${baseUrl.replace(/\/$/, '')}${RUNWAY_API.TASKS_PATH}/${RUNWAY_API.PROBE_TASK_ID}`
        response = await safeFetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'X-Runway-Version': RUNWAY_API.VERSION,
          },
          signal: AbortSignal.timeout(timeoutMs),
        })
        const latencyMs = Date.now() - start
        if (response.status === 401 || response.status === 403) {
          return { ok: false, latencyMs, error: `HTTP ${response.status}` }
        }
        return { ok: true, latencyMs }
      }
      case AI_ADAPTER_TYPES.HUGGINGFACE: {
        // GET /api/whoami-v2 — verifies token
        response = await fetch('https://huggingface.co/api/whoami-v2', {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.REPLICATE: {
        // GET /v1/account — verifies token
        response = await fetch('https://api.replicate.com/v1/account', {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.NOVELAI: {
        // 2026-07: NovelAI moved /user/subscription off api.novelai.net onto
        // the image host. Hitting the old URL 401/404s a valid pst- token.
        response = await fetch(
          `${AI_PROVIDER_ENDPOINTS.NOVELAI}/user/subscription`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            signal: AbortSignal.timeout(timeoutMs),
          },
        )
        break
      }
      case AI_ADAPTER_TYPES.VOLCENGINE:
      case AI_ADAPTER_TYPES.BYTEPLUS: {
        // GET /models — lightweight auth check (same as OpenAI pattern)
        const url = `${baseUrl.replace(/\/$/, '')}/models`
        response = await safeFetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        break
      }
      case AI_ADAPTER_TYPES.MINIMAX:
      case AI_ADAPTER_TYPES.MINIMAX_CN: {
        // MiniMax has no "list models" route, so probe the task-query endpoint
        // with an id that cannot exist. Only 401/403 proves the key is bad —
        // a not-found answer means auth already succeeded, so this needs the
        // early return (the shared tail below would read that as a failure).
        const probeUrl = `${baseUrl.replace(/\/$/, '')}/query/video_generation/healthcheck-probe`
        response = await safeFetch(probeUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        const latencyMs = Date.now() - start
        if (response.status === 401 || response.status === 403) {
          return { ok: false, latencyMs, error: `HTTP ${response.status}` }
        }
        return { ok: true, latencyMs }
      }
      case AI_ADAPTER_TYPES.SAND_AI: {
        // Sand AI exposes no cheap "list models" route on its Ark-compatible
        // prefix, so probe task retrieval with an impossible id: 401/403 means
        // the key is invalid, 5xx means upstream failure (never treat as valid),
        // while a 404/400 means auth already succeeded.
        const probeUrl = `${baseUrl.replace(/\/$/, '')}/contents/generations/tasks/healthcheck-probe`
        response = await safeFetch(probeUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        const latencyMs = Date.now() - start
        if (
          response.status === 401 ||
          response.status === 403 ||
          response.status >= 500
        ) {
          return { ok: false, latencyMs, error: `HTTP ${response.status}` }
        }
        return { ok: true, latencyMs }
      }
      case AI_ADAPTER_TYPES.FISH_AUDIO: {
        // GET /wallet/self/api-credit — lightweight auth check
        response = await safeFetch(
          `${baseUrl.replace(/\/$/, '')}/wallet/self/api-credit`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(timeoutMs),
          },
        )
        break
      }
      case AI_ADAPTER_TYPES.HYPER3D_RODIN: {
        // GET /api/v2/check_balance — verifies key and subscription tier
        const checkUrl = 'https://api.hyper3d.com/api/v2/check_balance'
        response = await safeFetch(checkUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        const latencyMs = Date.now() - start
        if (response.status === 401 || response.status === 403) {
          return { ok: false, latencyMs, error: `HTTP ${response.status}` }
        }
        if (response.ok) {
          // Check for SUBSCRIPTION_PLAN_TOO_LOW — key is valid but no Business plan
          try {
            const body = await response.json()
            if (body?.error_code === 'SUBSCRIPTION_PLAN_TOO_LOW') {
              return {
                ok: false,
                latencyMs,
                error:
                  'API key is valid but requires a Hyper3D Business subscription ($120/mo) to use Rodin Gen-2.5.',
              }
            }
          } catch {
            // JSON parse failure is fine — key still verified as 200 OK
          }
          return { ok: true, latencyMs }
        }
        return { ok: false, latencyMs, error: `HTTP ${response.status}` }
      }
      default: {
        return { ok: false, latencyMs: 0, error: 'Unknown adapter' }
      }
    }

    const latencyMs = Date.now() - start
    if (response.ok) {
      return { ok: true, latencyMs }
    }
    logger.warn('API key verification rejected by provider', {
      adapterType,
      status: response.status,
      latencyMs,
    })
    return { ok: false, latencyMs, error: await rejectionError(response) }
  } catch (err) {
    const latencyMs = Date.now() - start
    logger.error('API key verification failed', {
      adapterType,
      baseUrl,
      timeoutMs,
      latencyMs,
      ...getErrorLogDetails(err),
    })
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error ? err.message : 'Unknown error',
    }
  }
}

export async function verifyApiKey(
  id: string,
  userId: string,
): Promise<ApiKeyVerifyResult> {
  const record = await db.userApiKey.findUnique({ where: { id } })
  if (!record || record.userId !== userId) {
    throw new Error('API key not found or access denied')
  }

  const adapterType = normalizeAdapterType(record.adapterType)
  const providerConfig = normalizeProviderConfig(
    adapterType,
    record.providerConfig,
  )

  let plainKey: string
  try {
    plainKey = decryptApiKey(record.encryptedKey)
  } catch {
    return { id, status: 'failed', error: 'Cannot decrypt API key' }
  }

  if (!plainKey.trim()) {
    return { id, status: 'no_key' }
  }

  const result = await verifyAdapterKey(adapterType, plainKey, providerConfig)

  return {
    id,
    status: result.ok ? 'available' : 'failed',
    latencyMs: result.latencyMs,
    error: result.error,
  }
}
