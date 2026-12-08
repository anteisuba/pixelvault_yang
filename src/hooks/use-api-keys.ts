'use client'

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import type {
  UserApiKeyRecord,
  CreateApiKeyRequest,
  UpdateApiKeyRequest,
  ApiKeyHealthStatus,
} from '@/types'
import {
  listApiKeys,
  createApiKey,
  updateApiKey,
  deleteApiKey,
  verifyApiKey,
} from '@/lib/api-client'
import { defaultKeyGroupOf } from '@/constants/providers'
import { ApiClientError } from '@/lib/api-client/error-fields'
import { deferToIdle } from '@/lib/defer-to-idle'
import { useErrorText } from '@/hooks/use-error-text'

// ─── Health Cache (localStorage, 5-min TTL) ───────────────────────

const HEALTH_CACHE_KEY = 'pixelvault:api-key-health'
const HEALTH_CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes

interface HealthCacheEntry {
  status: ApiKeyHealthStatus
  ts: number
}

function loadHealthCache(): Record<string, ApiKeyHealthStatus> {
  try {
    const raw = localStorage.getItem(HEALTH_CACHE_KEY)
    if (!raw) return {}
    const entries = JSON.parse(raw) as Record<string, HealthCacheEntry>
    const now = Date.now()
    const result: Record<string, ApiKeyHealthStatus> = {}
    for (const [id, entry] of Object.entries(entries)) {
      if (now - entry.ts < HEALTH_CACHE_TTL_MS) {
        result[id] = entry.status
      }
    }
    return result
  } catch {
    return {}
  }
}

function saveHealthCache(map: Record<string, ApiKeyHealthStatus>) {
  try {
    const entries: Record<string, HealthCacheEntry> = {}
    const now = Date.now()
    // Merge with existing cache (keep non-expired entries for other keys)
    const existing = localStorage.getItem(HEALTH_CACHE_KEY)
    if (existing) {
      const parsed = JSON.parse(existing) as Record<string, HealthCacheEntry>
      for (const [id, entry] of Object.entries(parsed)) {
        if (now - entry.ts < HEALTH_CACHE_TTL_MS) {
          entries[id] = entry
        }
      }
    }
    // Overwrite with new values
    for (const [id, status] of Object.entries(map)) {
      entries[id] = { status, ts: now }
    }
    localStorage.setItem(HEALTH_CACHE_KEY, JSON.stringify(entries))
  } catch {
    // localStorage unavailable — silently skip
  }
}

// ─── Verified-at Stamps (localStorage, no TTL) ────────────────────
//
// ⚠ 与上面那份健康缓存**分开存**：健康缓存 5 分钟过期（过期即当作未知，该重查），
// 而「上次校验是什么时候」过了 5 分钟仍然是真话——/settings 的 key 行要拿它写
// 「健康 · 3 分钟前」。塞回上面那份会被 `saveHealthCache` 的过期裁剪一起扔掉。

const VERIFIED_AT_KEY = 'pixelvault:api-key-verified-at'

function loadVerifiedAtMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(VERIFIED_AT_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, number>
    const result: Record<string, number> = {}
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) result[id] = ts
    }
    return result
  } catch {
    return {}
  }
}

function saveVerifiedAtMap(map: Record<string, number>) {
  try {
    localStorage.setItem(VERIFIED_AT_KEY, JSON.stringify(map))
  } catch {
    // localStorage unavailable — the row just loses its "上次校验" stamp.
  }
}

/**
 * ⚠ 走 `useSyncExternalStore` 而不是「`useState` 初值里读 localStorage」：后者
 * 在服务端渲染出的是空表、客户端首帧是真表 —— 那正是 hydration mismatch。
 * 服务端快照恒为同一个空对象（引用稳定，⛔ 别每次新建 `{}`，会无限重渲染）。
 */
const EMPTY_VERIFIED_AT: Record<string, number> = {}
let verifiedAtCache: Record<string, number> | null = null
const verifiedAtListeners = new Set<() => void>()

function subscribeVerifiedAt(onStoreChange: () => void): () => void {
  verifiedAtListeners.add(onStoreChange)
  return () => {
    verifiedAtListeners.delete(onStoreChange)
  }
}

function getVerifiedAtSnapshot(): Record<string, number> {
  verifiedAtCache ??= loadVerifiedAtMap()
  return verifiedAtCache
}

function getVerifiedAtServerSnapshot(): Record<string, number> {
  return EMPTY_VERIFIED_AT
}

function writeVerifiedAt(
  updater: (prev: Record<string, number>) => Record<string, number>,
): void {
  verifiedAtCache = updater(getVerifiedAtSnapshot())
  saveVerifiedAtMap(verifiedAtCache)
  for (const listener of verifiedAtListeners) listener()
}

// ─── API Key List Cache (per user, in-memory) ─────────────────────

const API_KEYS_CACHE_TTL_MS = 60_000
interface ApiKeysSnapshot {
  userId: string
  keys: UserApiKeyRecord[]
  healthMap: Record<string, ApiKeyHealthStatus>
  isAdmin: boolean
  h3PublicEnabled: boolean
  fetchedAt: number
}

let apiKeysCache: ApiKeysSnapshot | null = null
let apiKeysRequest: {
  userId: string
  request: Promise<ApiKeysSnapshot>
} | null = null

/**
 * 「现在就要名单」：首屏照旧把 key 名单让到浏览器空闲才拉（别和首屏图片抢连接），
 * 但带着「做同款 / 使用模板」到达的那一页要靠它判型号与缺 key —— 等空闲就是
 * 几秒的旧草稿（owner 11-21 真机：页面 4.2s 到位、7.1s 才套上）。
 * 调这个 = 正在等空闲的那一次立刻发出（还没挂上的，挂上时不再等）；已拿到 / 已在飞的
 * 什么都不做（请求本身由 `loadApiKeysSnapshot` 合并）。
 */
let apiKeysUrgent = false
const apiKeysUrgentListeners = new Set<() => void>()

export function requestApiKeysNow(): void {
  apiKeysUrgent = true
  for (const listener of [...apiKeysUrgentListeners]) listener()
}

function getFreshApiKeysSnapshot(userId: string): ApiKeysSnapshot | null {
  if (!apiKeysCache || apiKeysCache.userId !== userId) return null
  if (Date.now() - apiKeysCache.fetchedAt >= API_KEYS_CACHE_TTL_MS) return null
  return apiKeysCache
}

function updateCachedApiKeys(
  userId: string,
  updater: (keys: UserApiKeyRecord[]) => UserApiKeyRecord[],
) {
  if (!apiKeysCache || apiKeysCache.userId !== userId) return
  apiKeysCache = {
    ...apiKeysCache,
    keys: updater(apiKeysCache.keys),
    fetchedAt: Date.now(),
  }
}

function updateCachedHealthMap(
  userId: string,
  updater: (
    healthMap: Record<string, ApiKeyHealthStatus>,
  ) => Record<string, ApiKeyHealthStatus>,
) {
  if (!apiKeysCache || apiKeysCache.userId !== userId) return
  apiKeysCache = {
    ...apiKeysCache,
    healthMap: updater(apiKeysCache.healthMap),
    fetchedAt: Date.now(),
  }
}

async function loadApiKeysSnapshot(
  userId: string,
  force: boolean,
): Promise<ApiKeysSnapshot> {
  if (!force) {
    const cached = getFreshApiKeysSnapshot(userId)
    if (cached) return cached
    if (apiKeysRequest?.userId === userId) return apiKeysRequest.request
  }

  const request = listApiKeys()
    .then((response) => {
      if (!response.success || !response.data) {
        // 失败结果整个带走（i18nKey / 码），显示处 errText.thrown 认得出。
        throw new ApiClientError(response)
      }

      const cached = loadHealthCache()
      const healthMap: Record<string, ApiKeyHealthStatus> = {}
      for (const key of response.data.filter((record) => record.isActive)) {
        healthMap[key.id] = cached[key.id] ?? 'unknown'
      }

      const snapshot: ApiKeysSnapshot = {
        userId,
        keys: response.data,
        healthMap,
        isAdmin: response.isAdmin === true,
        h3PublicEnabled: response.h3PublicEnabled !== false,
        fetchedAt: Date.now(),
      }
      apiKeysCache = snapshot
      return snapshot
    })
    .finally(() => {
      if (apiKeysRequest?.request === request) {
        apiKeysRequest = null
      }
    })

  apiKeysRequest = { userId, request }
  return request
}

// ─── Hook ─────────────────────────────────────────────────────────

export interface UseApiKeysReturn {
  keys: UserApiKeyRecord[]
  isLoading: boolean
  /** True when the authenticated user is a site admin (server-signaled via X-ANTEI-Admin). */
  isAdmin: boolean
  /** False when `H3_PUBLIC_ENABLED=false` for a non-exempt user (server-signaled via X-ANTEI-H3-Public). */
  h3PublicEnabled: boolean
  /**
   * 当前用户的名单已经从服务端拿到过（未登录 = 名单确定为空，也算）。
   *
   * ⚠ 名单回来之前 `keys` 是空数组，「还不知道」与「没有 key」长得一样 ——
   * 要据此说「缺 key」或跳去配 key 的地方，先看这一格。⛔ 别拿 `isLoading`
   * 顶：它初值是 false、刷新时又会变 true，两头都不对。
   */
  hasLoaded: boolean
  error: string | null
  healthMap: Record<string, ApiKeyHealthStatus>
  /** key id → 上次校验的时间戳（ms）。没校验过的 key 不在表里。 */
  verifiedAtMap: Record<string, number>
  create: (data: CreateApiKeyRequest) => Promise<boolean>
  update: (id: string, data: UpdateApiKeyRequest) => Promise<boolean>
  remove: (id: string) => Promise<boolean>
  /**
   * 把这把设成它那一组的默认（字节两站算一组）。成功不弹提示、同组旧默认就地清掉；
   * 失败返回 false，由调用方就地说（设置页那一行出红字）。
   */
  setDefault: (id: string) => Promise<boolean>
  verify: (id: string) => Promise<ApiKeyHealthStatus>
  refresh: () => Promise<void>
}

interface UseApiKeysOptions {
  autoLoad?: boolean
}

export function useApiKeys({
  autoLoad = true,
}: UseApiKeysOptions = {}): UseApiKeysReturn {
  const { isLoaded, isSignedIn, userId } = useAuth()
  const cachedSnapshot = userId ? getFreshApiKeysSnapshot(userId) : null
  const [keys, setKeys] = useState<UserApiKeyRecord[]>(
    () => cachedSnapshot?.keys ?? [],
  )
  const [isAdmin, setIsAdmin] = useState<boolean>(
    () => cachedSnapshot?.isAdmin ?? false,
  )
  const [h3PublicEnabled, setH3PublicEnabled] = useState<boolean>(
    () => cachedSnapshot?.h3PublicEnabled ?? true,
  )
  const [isLoading, setIsLoading] = useState(false)
  /** `keys` 是哪位用户的、已从服务端拿到的名单；还没拿到 = null。 */
  const [loadedUserId, setLoadedUserId] = useState<string | null>(
    () => cachedSnapshot?.userId ?? null,
  )
  const [error, setError] = useState<string | null>(null)
  const [healthMap, setHealthMap] = useState<
    Record<string, ApiKeyHealthStatus>
  >(() => cachedSnapshot?.healthMap ?? {})
  const verifiedAtMap = useSyncExternalStore(
    subscribeVerifiedAt,
    getVerifiedAtSnapshot,
    getVerifiedAtServerSnapshot,
  )
  const t = useTranslations('Toasts')
  const errText = useErrorText()

  const verifyOne = useCallback(
    async (id: string): Promise<ApiKeyHealthStatus> => {
      const response = await verifyApiKey(id)
      const status: ApiKeyHealthStatus =
        response.success && response.data ? response.data.status : 'failed'
      setHealthMap((prev) => {
        const next = { ...prev, [id]: status }
        saveHealthCache(next)
        if (userId) {
          updateCachedHealthMap(userId, () => next)
        }
        return next
      })
      writeVerifiedAt((prev) => ({ ...prev, [id]: Date.now() }))
      return status
    },
    [userId],
  )

  useEffect(() => {
    let isCancelled = false

    async function loadInitialKeys() {
      if (!userId) return
      try {
        const snapshot = await loadApiKeysSnapshot(userId, false)
        if (isCancelled) return
        setKeys(snapshot.keys)
        setHealthMap(snapshot.healthMap)
        setIsAdmin(snapshot.isAdmin)
        setH3PublicEnabled(snapshot.h3PublicEnabled)
        setLoadedUserId(snapshot.userId)
        setError(null)
      } catch (loadError) {
        if (isCancelled) return
        setError(errText.thrown(loadError, t('apiKeyLoadFailed')))
      } finally {
        if (!isCancelled) setIsLoading(false)
      }
    }

    if (!isLoaded) return

    if (!isSignedIn || !userId) {
      apiKeysCache = null
      apiKeysRequest = null
      setKeys([])
      setHealthMap({})
      setIsAdmin(false)
      setH3PublicEnabled(true)
      setLoadedUserId(null)
      setError(null)
      setIsLoading(false)
      return
    }

    const cached = getFreshApiKeysSnapshot(userId)
    if (cached) {
      setKeys(cached.keys)
      setHealthMap(cached.healthMap)
      setIsAdmin(cached.isAdmin)
      setH3PublicEnabled(cached.h3PublicEnabled)
      setLoadedUserId(cached.userId)
      setError(null)
      setIsLoading(false)
      return
    }

    if (!autoLoad) {
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    setError(null)

    // Defer to idle so gallery/assets/studio images win the connection
    // pool on first paint. Model pickers read this list on first paint
    // too, so until it lands `hasLoaded` stays false and they hold back
    // their missing-key warnings instead of guessing.
    // 有人喊「现在就要」（`requestApiKeysNow`，到达参数在场）就不等空闲。
    // 两条入口汇到同一个 `load`（`started` 守着只跑一次）：
    // · 空闲那条触发 = 句柄已经用掉了，⛔ 回头取消它 —— 它可能**同步**触发（测试夹具 / 回落实现），
    //   那时取消句柄还没拿到手（11-21 TDZ 就是这么来的）；
    // · 「现在就要」那条先取消空闲、再 load —— 它只在拿到句柄之后才登记，所以句柄一定在。
    let started = false
    const onUrgent = () => {
      cancelIdle()
      load()
    }
    const load = () => {
      if (started || isCancelled) return
      started = true
      apiKeysUrgent = false
      apiKeysUrgentListeners.delete(onUrgent)
      void loadInitialKeys()
    }
    if (apiKeysUrgent) {
      load()
      return () => {
        isCancelled = true
      }
    }
    const cancelIdle = deferToIdle(load)
    if (!started) apiKeysUrgentListeners.add(onUrgent)

    return () => {
      isCancelled = true
      cancelIdle()
      apiKeysUrgentListeners.delete(onUrgent)
    }
  }, [autoLoad, errText, isLoaded, isSignedIn, userId, t])

  const fetchKeys = useCallback(async () => {
    if (!userId) {
      setKeys([])
      setHealthMap({})
      setIsAdmin(false)
      setH3PublicEnabled(true)
      setLoadedUserId(null)
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      const snapshot = await loadApiKeysSnapshot(userId, true)
      setKeys(snapshot.keys)
      setHealthMap(snapshot.healthMap)
      setIsAdmin(snapshot.isAdmin)
      setH3PublicEnabled(snapshot.h3PublicEnabled)
      setLoadedUserId(snapshot.userId)
    } catch (loadError) {
      setError(errText.thrown(loadError, t('apiKeyLoadFailed')))
    } finally {
      setIsLoading(false)
    }
  }, [errText, userId, t])

  const create = useCallback(
    async (data: CreateApiKeyRequest): Promise<boolean> => {
      const response = await createApiKey(data)
      if (response.success && response.data) {
        setError(null)
        const newKey = response.data
        setKeys((prev) => {
          const next = [newKey, ...prev]
          if (userId) {
            updateCachedApiKeys(userId, () => next)
          }
          return next
        })
        // Auto-verify newly created key (user just entered it)
        void verifyOne(newKey.id)
        toast.success(t('apiKeyCreated'))
        return true
      }
      setError(errText.api(response, t('apiKeyCreateFailed')))
      toast.error(t('apiKeyCreateFailed'))
      return false
    },
    [errText, verifyOne, t, userId],
  )

  const update = useCallback(
    async (id: string, data: UpdateApiKeyRequest): Promise<boolean> => {
      const response = await updateApiKey(id, data)
      if (response.success && response.data) {
        setError(null)
        const updatedKey = response.data
        setKeys((prev) => prev.map((key) => (key.id === id ? updatedKey : key)))
        if (userId) {
          updateCachedApiKeys(userId, (prev) =>
            prev.map((key) => (key.id === id ? updatedKey : key)),
          )
        }
        // Auto-verify if key value changed
        if (data.keyValue) {
          void verifyOne(id)
        }
        toast.success(t('apiKeyUpdated'))
        return true
      }
      setError(errText.api(response, t('apiKeyUpdateFailed')))
      toast.error(t('apiKeyUpdateFailed'))
      return false
    },
    [errText, verifyOne, t, userId],
  )

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      const response = await deleteApiKey(id)
      if (response.success) {
        setError(null)
        setKeys((prev) => {
          const next = prev.filter((k) => k.id !== id)
          if (userId) {
            updateCachedApiKeys(userId, () => next)
          }
          return next
        })
        setHealthMap((prev) => {
          const next = { ...prev }
          delete next[id]
          saveHealthCache(next)
          if (userId) {
            updateCachedHealthMap(userId, () => next)
          }
          return next
        })
        writeVerifiedAt((prev) => {
          const next = { ...prev }
          delete next[id]
          return next
        })
        toast.success(t('apiKeyDeleted'))
        return true
      }
      setError(errText.api(response, t('apiKeyDeleteFailed')))
      toast.error(t('apiKeyDeleteFailed'))
      return false
    },
    [errText, t, userId],
  )

  const setDefault = useCallback(
    async (id: string): Promise<boolean> => {
      const response = await updateApiKey(id, { isDefault: true })
      if (!response.success || !response.data) return false
      const target = response.data
      const group = new Set(defaultKeyGroupOf(target.adapterType))
      const apply = (prev: UserApiKeyRecord[]) =>
        prev.map((key) =>
          key.id === id
            ? target
            : key.isDefault && group.has(key.adapterType)
              ? { ...key, isDefault: false }
              : key,
        )
      setKeys(apply)
      if (userId) updateCachedApiKeys(userId, apply)
      return true
    },
    [userId],
  )

  return {
    keys,
    isLoading,
    isAdmin,
    h3PublicEnabled,
    // Clerk 还没认出人 = 不知道；认出了 = 只认**这位**用户的名单（换号时旧名单不算）。
    hasLoaded: isLoaded && (!isSignedIn || loadedUserId === userId),
    error,
    healthMap,
    verifiedAtMap,
    create,
    update,
    remove,
    setDefault,
    verify: verifyOne,
    refresh: fetchKeys,
  }
}
