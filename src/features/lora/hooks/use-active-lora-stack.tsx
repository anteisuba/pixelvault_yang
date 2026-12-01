'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useAuth } from '@clerk/nextjs'
import { useSearchParams } from 'next/navigation'

import { getLoraAssetByCodeAPI } from '@/lib/api-client/lora-assets'
import { logger } from '@/lib/logger'
import type { ActiveLora, LoraAssetRecord } from '@/types'

// Storage layout is now per-user:
//   pv.active-lora-stack.v2.<clerkId>  →  { ownerClerkId, items }
// The pre-v2 key `pv.active-lora-stack.v1` was a single global slot — A's
// LoRA picks would render under B on the same browser. We wipe that
// legacy key once on mount and ignore any snapshot whose ownerClerkId
// doesn't match the active session.
const STORAGE_KEY_PREFIX = 'pv.active-lora-stack.v2'
const LEGACY_GLOBAL_STORAGE_KEY = 'pv.active-lora-stack.v1'
// 挂载数量不设上限（owner 2026-08-07）。三个后端都不限：fal 官方文档写「You can
// use any number of LoRAs」、Replicate `delta-lock/noobai-xl` 的 `loras` 是不限长度
// 的列表、runner 是我们自己的 ComfyUI（workflow-builder 一个 LoRA 串一个
// LoraLoader，想串几个串几个）。旧的 MAX_STACK=3 纯粹是「界面清爽」拍的数，却又
// 只有它真的做闸、能力表里的 maxLoras 从不做闸——两把尺子对不上就是 H 那个
// 「做同款后多挂载失效」的根因。现在一把尺子也不要了。

function getStorageKey(clerkId: string): string {
  return `${STORAGE_KEY_PREFIX}.${clerkId}`
}

const STYLE_PARAM = 'style'

interface ParsedStyleToken {
  code: string
  scale?: number
}

/**
 * Parse the `?style=` query into an ordered list of LoRA codes + optional
 * scale overrides. Accepts:
 *   ?style=code              — single code, default scale
 *   ?style=code:0.8          — single code, explicit scale
 *   ?style=a,b               — comma-separated multi (order preserved)
 *   ?style=a:0.8,b:1.2       — multi with per-LoRA scale
 *   ?style=a&style=b         — repeated query is also a valid multi form
 *
 * Invalid scales (NaN, negative) are dropped silently — the LoRA still
 * loads at its asset default. We do not throw on malformed input because
 * style links are user-shareable and need to degrade gracefully.
 */
export function parseStyleParams(
  styleValues: readonly string[],
): ParsedStyleToken[] {
  const out: ParsedStyleToken[] = []
  for (const raw of styleValues) {
    for (const token of raw.split(',')) {
      const trimmed = token.trim()
      if (!trimmed) continue
      const [code, scaleStr] = trimmed.split(':')
      if (!code) continue
      const parsedScale = scaleStr != null ? Number(scaleStr) : NaN
      const validScale =
        Number.isFinite(parsedScale) && parsedScale >= 0
          ? parsedScale
          : undefined
      out.push(
        validScale !== undefined ? { code, scale: validScale } : { code },
      )
    }
  }
  return out
}

/**
 * Serialize stack entries into a single `?style=` query value. Order
 * matches stack order. Omits the `:scale` suffix when the entry uses
 * its asset's default scale, keeping the URL terse for the common case.
 */
export function serializeStackForUrl(
  items: readonly { asset: LoraAssetRecord; scale?: number }[],
): string {
  return items
    .map((entry) => {
      const scale = entry.scale
      if (scale == null || scale === entry.asset.defaultScale) {
        return entry.asset.styleCode
      }
      return `${entry.asset.styleCode}:${roundScale(scale)}`
    })
    .join(',')
}

function roundScale(n: number): string {
  // Strip trailing zeros for compact URLs: 1.0 → "1", 0.8 → "0.8"
  return Number(n.toFixed(2)).toString()
}

interface StoredEntry {
  asset: LoraAssetRecord
  scale?: number
  /** SDXL-only CLIP encoder weight override; undefined = follow `scale`. */
  clipScale?: number
  /**
   * Whether this mounted LoRA is applied at generation time. Absent
   * (legacy snapshots + freshly pushed entries) counts as enabled — the
   * assembly-console toggle only writes `false` to park a LoRA without
   * removing it, so `enabled !== false` is the single source of truth.
   */
  enabled?: boolean
}

/**
 * On-disk envelope. The ownerClerkId is required so a snapshot that
 * ends up under the wrong key (browser sync, manual import, dev tools
 * tinkering) is rejected on read instead of being rendered as the
 * current user's stack.
 */
interface StoredEnvelope {
  ownerClerkId: string
  items: StoredEntry[]
}

/**
 * 最近一次"新 LoRA 进入挂载栈"事件（workbench push 或 ?style= 分享链接
 * 解析）。
 *
 * 消费方：LoRA 台输入框里的药丸（`LoraMountPills`）——在挑 LoRA 框里挂上时，
 * 只让这一颗弹出来；刷新时读回的挂载栈不写这个事件，所以不会跟着演。药丸只读不清
 * （不调 `acknowledgeMountEvent`），靠自己记下「在场之后才发生的」那一次。Provider 只包 /studio/lora（见 studio/lora/layout.tsx）。
 */
export interface LoraMountEvent {
  assetId: string
  assetName: string
  at: number
}

interface ActiveLoraStackValue {
  items: StoredEntry[]
  /** Plain shape for snapshots / URL persistence */
  toActiveLoras(): ActiveLora[]
  push(asset: LoraAssetRecord, scale?: number): void
  setScale(assetId: string, scale: number): void
  /** Set independent SDXL CLIP weight (`undefined` resets to follow model weight). */
  setClipScale(assetId: string, clipScale: number | undefined): void
  /** Toggle whether a mounted LoRA is applied at generation time. */
  setEnabled(assetId: string, enabled: boolean): void
  /** Drag-and-drop reorder: move sourceId into targetId's slot. */
  reorder(sourceId: string, targetId: string): void
  remove(assetId: string): void
  clear(): void
  /** True while resolving a `?style=` query param on mount */
  isResolvingFromUrl: boolean
  /** 待消费的挂载事件；无则 null。 */
  mountEvent: LoraMountEvent | null
  /** 消费（清除）当前挂载事件 — 反馈只展示一次。 */
  acknowledgeMountEvent(): void
  /**
   * Build a shareable URL that reproduces this stack in the LoRA workbench.
   * Always points at /<locale>/studio/lora with a `?style=` value encoding
   * code + (non-default) scale per LoRA, in stack order. Returns `null`
   * when the stack is empty.
   */
  getShareUrl(): string | null
}

const ActiveLoraStackContext = createContext<ActiveLoraStackValue | null>(null)

function isValidEntry(entry: unknown): entry is StoredEntry {
  return (
    !!entry &&
    typeof entry === 'object' &&
    'asset' in entry &&
    !!(entry as { asset: unknown }).asset
  )
}

function readFromStorage(clerkId: string): StoredEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(getStorageKey(clerkId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    // v2 envelope is the new format — only honor it when ownerClerkId
    // matches. Mismatch means storage was written by a different
    // account (or tampered with).
    if (
      parsed &&
      typeof parsed === 'object' &&
      'ownerClerkId' in parsed &&
      'items' in parsed &&
      Array.isArray((parsed as { items: unknown }).items)
    ) {
      const envelope = parsed as { ownerClerkId: unknown; items: unknown[] }
      if (envelope.ownerClerkId !== clerkId) return []
      return envelope.items.filter(isValidEntry)
    }
    // Legacy v1 raw arrays. They lived under a global key so we never
    // know who wrote them — discard on first read. The legacy global
    // key gets wiped separately on mount.
    return []
  } catch {
    return []
  }
}

function writeToStorage(items: StoredEntry[], clerkId: string): void {
  if (typeof window === 'undefined') return
  try {
    const envelope: StoredEnvelope = { ownerClerkId: clerkId, items }
    window.localStorage.setItem(
      getStorageKey(clerkId),
      JSON.stringify(envelope),
    )
  } catch {
    // Quota or disabled storage — silently no-op; the stack still
    // works in-memory for the rest of the session.
  }
}

/**
 * One-shot wipe of the pre-v2 global key. Safe to call repeatedly;
 * removeItem on a missing key is a no-op.
 */
function purgeLegacyGlobalStorage(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(LEGACY_GLOBAL_STORAGE_KEY)
  } catch {
    // ignore
  }
}

const LoraStackStyleResolveContext = createContext<
  ((styleValues: readonly string[]) => () => void) | null
>(null)

export function LoraStackProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<StoredEntry[]>([])
  const [isResolvingFromUrl, setIsResolvingFromUrl] = useState(false)
  const [mountEvent, setMountEvent] = useState<LoraMountEvent | null>(null)
  // Mirror of `items` for event-side dup/capacity checks in callbacks —
  // the setItems updater stays the single source of truth for mutations.
  const itemsRef = useRef<StoredEntry[]>([])
  const loadedForClerkId = useRef<string | null>(null)
  const skipNextPersistenceForClerkId = useRef<string | null>(null)
  // Clerk scopes every read and write. Until isLoaded === true we treat
  // the user as unknown — same parked-state contract as the Node
  // Workflow hook. activeClerkId is null while parked.
  const { isLoaded, userId } = useAuth()
  const activeClerkId: string | null = isLoaded ? userId : null

  // One-shot legacy wipe — independent of whoever is signed in.
  useEffect(() => {
    purgeLegacyGlobalStorage()
  }, [])

  // Hydrate from the per-user slot whenever clerkId changes. When
  // parked (null), clear in-memory state so the previous user's stack
  // doesn't render against the new session.
  useEffect(() => {
    if (activeClerkId === null) {
      loadedForClerkId.current = null
      skipNextPersistenceForClerkId.current = null
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setItems([])
      return
    }

    loadedForClerkId.current = activeClerkId
    // The persistence effect in this same commit still sees the previous
    // render's items. Skip that one write; the state update below triggers
    // the first safe write with the hydrated snapshot.
    skipNextPersistenceForClerkId.current = activeClerkId
    setItems(readFromStorage(activeClerkId))
  }, [activeClerkId])

  // Resolve `?style=` tokens → fetch + push. Accepts the legacy
  // single-code form, comma-separated multi, and `code:scale` per-token
  // overrides. Resolution order matches URL order, so a shared link
  // reproduces the sender's stack layering.
  // ⚠ 读网址的是 `LoraStackStyleParamSync`（挂在 LoRA 台那一层）：栈本身挂在外壳上
  //   （库叠层也要挂 LoRA），外壳里 ⛔ 直接 `useSearchParams` —— 静态页会整段退回客户端画。
  const resolveStyleValues = useCallback((styleValues: readonly string[]) => {
    const tokens = parseStyleParams(styleValues)
    if (tokens.length === 0) return () => {}

    let cancelled = false
    void (async () => {
      setIsResolvingFromUrl(true)
      const resolved: StoredEntry[] = []
      for (const { code, scale } of tokens) {
        const result = await getLoraAssetByCodeAPI(code)
        if (result.success && result.data) {
          resolved.push(
            scale !== undefined
              ? { asset: result.data, scale }
              : { asset: result.data },
          )
        } else {
          logger.warn('Failed to resolve ?style= code', {
            code,
            error: result.error,
          })
        }
      }
      if (cancelled) return
      if (resolved.length > 0) {
        // Predict which entries will actually land (dedup only — no capacity
        // cap) against the latest snapshot so the mount event matches the
        // merge below.
        const currentIds = new Set(
          itemsRef.current.map((entry) => entry.asset.id),
        )
        const added = resolved.filter(
          (entry) => !currentIds.has(entry.asset.id),
        )
        setItems((prev) => {
          const seen = new Set(prev.map((entry) => entry.asset.id))
          const merged = [...prev]
          for (const entry of resolved) {
            if (!seen.has(entry.asset.id)) {
              merged.push(entry)
              seen.add(entry.asset.id)
            }
          }
          return merged
        })
        const lastAdded = added[added.length - 1]
        if (lastAdded) {
          setMountEvent({
            assetId: lastAdded.asset.id,
            assetName: lastAdded.asset.name,
            at: Date.now(),
          })
        }
      }
      setIsResolvingFromUrl(false)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Persist after hydration — only when we know who owns the snapshot.
  // While parked, mutations stay in memory (won't survive reload, but
  // that's intentional: don't leak unsigned-in edits into anyone's slot).
  useEffect(() => {
    itemsRef.current = items
    if (activeClerkId === null) return
    if (loadedForClerkId.current !== activeClerkId) return
    if (skipNextPersistenceForClerkId.current === activeClerkId) {
      skipNextPersistenceForClerkId.current = null
      return
    }
    writeToStorage(items, activeClerkId)
  }, [activeClerkId, items])

  const push = useCallback((asset: LoraAssetRecord, scale?: number) => {
    // willAdd reads the post-render mirror: exact for real interactions
    // (one push per click/tick). Same-tick batched pushes may evaluate
    // against a stale mirror and over-fire the mount event — items
    // themselves stay correct via the dedup guard below.
    const current = itemsRef.current
    const willAdd = !current.some((entry) => isSameLora(entry.asset, asset))
    setItems((prev) => {
      if (prev.some((entry) => isSameLora(entry.asset, asset))) return prev
      return [...prev, { asset, scale }]
    })
    if (willAdd) {
      setMountEvent({
        assetId: asset.id,
        assetName: asset.name,
        at: Date.now(),
      })
    }
  }, [])

  const setScale = useCallback((assetId: string, scale: number) => {
    setItems((prev) =>
      prev.map((entry) =>
        entry.asset.id === assetId ? { ...entry, scale } : entry,
      ),
    )
  }, [])

  const setClipScale = useCallback(
    (assetId: string, clipScale: number | undefined) => {
      setItems((prev) =>
        prev.map((entry) =>
          entry.asset.id === assetId ? { ...entry, clipScale } : entry,
        ),
      )
    },
    [],
  )

  const setEnabled = useCallback((assetId: string, enabled: boolean) => {
    setItems((prev) =>
      prev.map((entry) =>
        entry.asset.id === assetId ? { ...entry, enabled } : entry,
      ),
    )
  }, [])

  // Move sourceId into targetId's position, shifting the rest. Order is the
  // LoRA layering order the compiler reads, so reordering is meaningful, not
  // cosmetic. No-op when either id is missing or they're the same.
  const reorder = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return
    setItems((prev) => {
      const from = prev.findIndex((entry) => entry.asset.id === sourceId)
      const to = prev.findIndex((entry) => entry.asset.id === targetId)
      if (from === -1 || to === -1) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }, [])

  const remove = useCallback((assetId: string) => {
    setItems((prev) => prev.filter((entry) => entry.asset.id !== assetId))
  }, [])

  const clear = useCallback(() => {
    setItems([])
  }, [])

  const acknowledgeMountEvent = useCallback(() => {
    setMountEvent(null)
  }, [])

  const toActiveLoras = useCallback(
    (): ActiveLora[] =>
      items.map((entry) => ({
        assetId: entry.asset.id,
        styleCode: entry.asset.styleCode,
        scale: entry.scale ?? entry.asset.defaultScale,
      })),
    [items],
  )

  const getShareUrl = useCallback((): string | null => {
    if (items.length === 0) return null
    if (typeof window === 'undefined') return null
    const encoded = serializeStackForUrl(items)
    if (!encoded) return null
    // Extract the locale prefix from the current path so the share link
    // lands the recipient on the same language they're already using.
    // Routes look like `/{locale}/studio/lora`.
    const segments = window.location.pathname.split('/').filter(Boolean)
    const locale = segments[0] ?? 'en'
    return `${window.location.origin}/${locale}/studio/lora?${STYLE_PARAM}=${encodeURIComponent(encoded)}`
  }, [items])

  const value = useMemo<ActiveLoraStackValue>(
    () => ({
      items,
      toActiveLoras,
      push,
      setScale,
      setClipScale,
      setEnabled,
      reorder,
      remove,
      clear,
      isResolvingFromUrl,
      mountEvent,
      acknowledgeMountEvent,
      getShareUrl,
    }),
    [
      items,
      toActiveLoras,
      push,
      setScale,
      setClipScale,
      setEnabled,
      reorder,
      remove,
      clear,
      isResolvingFromUrl,
      mountEvent,
      acknowledgeMountEvent,
      getShareUrl,
    ],
  )

  return (
    <ActiveLoraStackContext.Provider value={value}>
      <LoraStackStyleResolveContext.Provider value={resolveStyleValues}>
        {children}
      </LoraStackStyleResolveContext.Provider>
    </ActiveLoraStackContext.Provider>
  )
}

/**
 * 把 `?style=` 交给外壳上那份栈去解析。挂在用得到分享链接的那一层（LoRA 台），
 * 外面要包 `<Suspense>`（`useSearchParams`）。
 */
export function LoraStackStyleParamSync() {
  const resolve = useContext(LoraStackStyleResolveContext)
  const searchParams = useSearchParams()
  useEffect(() => {
    if (!resolve) return
    return resolve(searchParams.getAll(STYLE_PARAM))
  }, [resolve, searchParams])
  return null
}

/**
 * 换一份「挂上」的去向（她页「添加 LoRA」，角色大项目第 ⑧ 步）：框里的格子照旧往栈里 push，
 * 这里收下交给宿主；`mounted` 当成已挂（她已经有的那几把，格子标「已挂」）。其余照外面那份。
 */
export function LoraStackCollector({
  mounted,
  onPush,
  children,
}: {
  mounted: readonly LoraAssetRecord[]
  onPush: (asset: LoraAssetRecord) => void
  children: ReactNode
}) {
  const outer = useActiveLoraStack()
  const value = useMemo<ActiveLoraStackValue>(
    () => ({
      ...outer,
      items: mounted.map((asset) => ({ asset })),
      push: (asset) => onPush(asset),
      mountEvent: null,
    }),
    [mounted, onPush, outer],
  )
  return (
    <ActiveLoraStackContext.Provider value={value}>
      {children}
    </ActiveLoraStackContext.Provider>
  )
}

/**
 * 同一把 LoRA：同一条记录，或同一个下载地址 / 同一个 Civitai 版本（11-03 线上：同一版本存出了两条
 * 收藏记录，两条都挂上了台）。与库页「已挂」的判据同口径（`LoraFavoritesBrowse.isMounted`）。
 */
function isSameLora(a: LoraAssetRecord, b: LoraAssetRecord): boolean {
  return (
    a.id === b.id ||
    a.loraUrl === b.loraUrl ||
    (!!a.modelVersionId && a.modelVersionId === b.modelVersionId)
  )
}

export function useActiveLoraStack(): ActiveLoraStackValue {
  const ctx = useContext(ActiveLoraStackContext)
  if (!ctx) {
    throw new Error(
      'useActiveLoraStack must be used inside a <LoraStackProvider>',
    )
  }
  return ctx
}

/**
 * 拿不到挂载栈就返回 `null`，**不抛**。
 *
 * ⚠ 给「有栈就用、没栈就降级」的调用方用（助手的 LoRA 推荐卡就是：`/studio/lora`
 * 里能挂，图片/视频工作台只能导入 + 填触发词）。用会抛的那个去表达「可选能力」，
 * 结果是缺 Provider 时**整块 UI 崩掉**而不是少一个按钮 —— 2026-08-21 `LoraAssistantDock`
 * 就这么把自己的测试全打红了，而线上没炸只是因为 Provider 恰好包着它。
 *
 * 需要栈才能工作的地方继续用 `useActiveLoraStack`：那种场景下缺 Provider 是装配
 * 错误，就该响亮地炸。
 */
export function useOptionalActiveLoraStack(): ActiveLoraStackValue | null {
  return useContext(ActiveLoraStackContext) ?? null
}
