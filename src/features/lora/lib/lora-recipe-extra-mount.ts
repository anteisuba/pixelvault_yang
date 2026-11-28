import {
  LORA_OFTEN_MOUNTED_MAX_RESULTS,
  LORA_OFTEN_MOUNTED_MIN_COUNT,
} from '@/constants/lora'
import {
  LoraSchema,
  type CivitaiImageRecipe,
  type CivitaiRecipeExtraLora,
  type LoraAssetRecord,
} from '@/types'
import { repairUtf8Mojibake } from '@/lib/text-encoding-repair'

export type ExtraMountStatus = 'loading' | 'mounted' | 'failed' | 'incompatible'

export interface RecipeExtraMountResult {
  newlyMounted: number
  /** Not locatable at all (unresolvable locator, or the resolve call failed). */
  missing: number
  /**
   * Resolve answered "not in the local library nor on Civitai" — almost always
   * the uploader's private local LoRA. Split from `missing` so the toast can
   * say so instead of a vague "还原度受限" (nothing the user can fix there).
   */
  notFound: number
  /**
   * Resolve found several authors' LoRAs with this name and refused to guess.
   * Not "not on Civitai" — the remedy is picking the right one in the library.
   */
  ambiguous: number
  /** Resolved but rejected for base-model architecture mismatch. */
  incompatible: number
  /**
   * Resolved and compatible, but there was no slot left (`maxStack` reached).
   * Kept apart from `missing` because the user's remedy is completely
   * different — "卸掉一个再试" vs "这个 LoRA 定位不到". Lumping them together is
   * what made 做同款 look like it silently broke multi-mount.
   */
  overCapacity: number
}

interface RecipeExtraStackEntry {
  asset: LoraAssetRecord
  enabled?: boolean
}

interface ResolveRecipeExtraLoraParams {
  hash?: string
  modelVersionId?: number
  name?: string
  baseModelFamily?: string
}

interface ResolveRecipeExtraLoraResponse {
  success: boolean
  data?: LoraAssetRecord
  notFound?: boolean
  ambiguous?: boolean
}

interface MountRecipeExtraLorasOptions {
  extras: readonly CivitaiRecipeExtraLora[]
  stackItems: readonly RecipeExtraStackEntry[]
  /**
   * Optional cap on the resulting stack size. Omit for no limit — which is what
   * the LoRA workbench does (owner 2026-08-07: 挂载不设上限；fal / Replicate /
   * runner 三个后端都不限数量)。Pass a number only if a surface wants its own
   * soft cap; extras blocked by it come back as `overCapacity`.
   */
  maxStack?: number
  baseModelFamily?: string | null
  resolveLora: (
    params: ResolveRecipeExtraLoraParams,
  ) => Promise<ResolveRecipeExtraLoraResponse>
  pushLora: (asset: LoraAssetRecord, scale?: number) => void
  setLoraScale: (assetId: string, scale: number) => void
  setLoraEnabled: (assetId: string, enabled: boolean) => void
  setStatus?: (key: string, status: ExtraMountStatus, assetId?: string) => void
  /**
   * Base-model architecture guard. Given a resolved LoRA's baseModelFamily,
   * returns whether it can mount onto the selected base without corrupting the
   * checkpoint (see isLoraBaseModelMountCompatible). When omitted, no guard is
   * applied (mounts anything that resolves). Injected so this module stays free
   * of the base-model constants.
   */
  isBaseCompatible?: (assetBaseModelFamily: string) => boolean
}

function normalizedExtraName(
  extra: CivitaiRecipeExtraLora,
): string | undefined {
  const trimmed = extra.name?.trim()
  const repaired = trimmed ? repairUtf8Mojibake(trimmed).trim() : undefined
  return repaired || undefined
}

export function extraLoraKey(extra: CivitaiRecipeExtraLora): string {
  return (
    extra.hash?.toLowerCase() ??
    (extra.modelVersionId !== undefined ? `v${extra.modelVersionId}` : null) ??
    `n:${normalizedExtraName(extra)?.toLowerCase() ?? 'unknown'}`
  )
}

export function extraLoraLabel(extra: CivitaiRecipeExtraLora): string {
  return (
    normalizedExtraName(extra) ??
    (extra.modelVersionId !== undefined
      ? `#${extra.modelVersionId}`
      : (extra.hash?.slice(0, 12) ?? 'LoRA'))
  )
}

export function isRecipeExtraResolvable(
  extra: CivitaiRecipeExtraLora,
): boolean {
  return (
    extra.hash !== undefined ||
    extra.modelVersionId !== undefined ||
    normalizedExtraName(extra) !== undefined
  )
}

function resolveExtraScale(extra: CivitaiRecipeExtraLora): number | undefined {
  return LoraSchema.shape.scale.safeParse(extra.weight).success
    ? extra.weight
    : undefined
}

function findMountedExtra(
  extra: CivitaiRecipeExtraLora,
  stackItems: readonly RecipeExtraStackEntry[],
): LoraAssetRecord | null {
  const hash = extra.hash?.toLowerCase()
  const name = normalizedExtraName(extra)?.toLowerCase()

  for (const entry of stackItems) {
    const asset = entry.asset
    if (hash && asset.fileHashAutoV3?.toLowerCase() === hash) return asset
    if (
      extra.modelVersionId !== undefined &&
      asset.modelVersionId === extra.modelVersionId
    ) {
      return asset
    }
    if (
      !hash &&
      extra.modelVersionId === undefined &&
      name &&
      asset.name.trim().toLowerCase() === name
    )
      return asset
  }

  return null
}

/** 收集一组配方里已经在挂载栈中的额外 LoRA 键（供查看器标「已挂载」）。 */
export function collectMountedExtraKeys(
  recipes: readonly Pick<CivitaiImageRecipe, 'extraLoras'>[],
  stackItems: readonly RecipeExtraStackEntry[],
): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const recipe of recipes) {
    for (const extra of recipe.extraLoras ?? []) {
      if (findMountedExtra(extra, stackItems)) {
        keys.add(extraLoraKey(extra))
      }
    }
  }
  return keys
}

export function isExtraMountedInStack(
  extra: CivitaiRecipeExtraLora,
  stackItems: readonly RecipeExtraStackEntry[],
): boolean {
  return findMountedExtra(extra, stackItems) !== null
}

/** 配方额外 LoRA 解析并发度：避免 5+ 把额外 LoRA 逐个串行卡死数十秒。 */
const EXTRA_LORA_RESOLVE_CONCURRENCY = 4

export async function mountRecipeExtraLoras({
  extras,
  stackItems,
  maxStack = Number.POSITIVE_INFINITY,
  baseModelFamily,
  resolveLora,
  pushLora,
  setLoraScale,
  setLoraEnabled,
  setStatus,
  isBaseCompatible,
}: MountRecipeExtraLorasOptions): Promise<RecipeExtraMountResult> {
  let newlyMounted = 0
  let missing = 0
  let notFound = 0
  let ambiguous = 0
  let incompatible = 0
  let overCapacity = 0
  const projectedIds = new Set(stackItems.map((entry) => entry.asset.id))
  let projectedCount = stackItems.length
  const seenKeys = new Set<string>()

  interface PendingExtra {
    extra: CivitaiRecipeExtraLora
    key: string
    scale: number | undefined
  }
  const toResolve: PendingExtra[] = []

  for (const extra of extras) {
    const key = extraLoraKey(extra)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    if (!isRecipeExtraResolvable(extra)) {
      setStatus?.(key, 'failed')
      missing += 1
      continue
    }

    const scale = resolveExtraScale(extra)
    const mounted = findMountedExtra(extra, stackItems)
    if (mounted) {
      if (isBaseCompatible && !isBaseCompatible(mounted.baseModelFamily)) {
        setStatus?.(key, 'incompatible')
        incompatible += 1
        continue
      }
      if (scale !== undefined) setLoraScale(mounted.id, scale)
      setLoraEnabled(mounted.id, true)
      projectedIds.add(mounted.id)
      setStatus?.(key, 'mounted', mounted.id)
      continue
    }

    setStatus?.(key, 'loading')
    toResolve.push({ extra, key, scale })
  }

  // 有界并发解析远端额外 LoRA，解析完成后按原顺序依次入栈，保证挂载顺序与上限计数确定。
  const resolvedResults: Array<ResolveRecipeExtraLoraResponse | null> =
    new Array(toResolve.length).fill(null)
  let nextIndex = 0
  const workerCount = Math.min(EXTRA_LORA_RESOLVE_CONCURRENCY, toResolve.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < toResolve.length) {
        const index = nextIndex
        nextIndex += 1
        const item = toResolve[index]!
        try {
          resolvedResults[index] = await resolveLora({
            hash: item.extra.hash,
            modelVersionId: item.extra.modelVersionId,
            name: normalizedExtraName(item.extra),
            baseModelFamily: baseModelFamily?.trim() || undefined,
          })
        } catch {
          resolvedResults[index] = null
        }
      }
    }),
  )

  for (let index = 0; index < toResolve.length; index += 1) {
    const { key, scale } = toResolve[index]!
    const result = resolvedResults[index]
    if (!result) {
      setStatus?.(key, 'failed')
      missing += 1
      continue
    }

    if (!result.success || !result.data) {
      setStatus?.(key, 'failed')
      if (result.ambiguous) ambiguous += 1
      else if (result.notFound) notFound += 1
      else missing += 1
      continue
    }

    const item = result.data
    // Base-model architecture guard: mounting a LoRA trained on a different
    // architecture (e.g. an SD1.5/Flux LoRA on an SDXL base) corrupts the
    // checkpoint → melted/garbage output. Reject loudly instead of mounting.
    if (
      isBaseCompatible !== undefined &&
      !isBaseCompatible(item.baseModelFamily)
    ) {
      setStatus?.(key, 'incompatible')
      incompatible += 1
      continue
    }

    if (projectedIds.has(item.id)) {
      if (scale !== undefined) setLoraScale(item.id, scale)
      setLoraEnabled(item.id, true)
      setStatus?.(key, 'mounted', item.id)
      continue
    }

    if (projectedCount >= maxStack) {
      setStatus?.(key, 'failed')
      overCapacity += 1
      continue
    }

    pushLora(item, scale)
    projectedIds.add(item.id)
    projectedCount += 1
    newlyMounted += 1
    setStatus?.(key, 'mounted', item.id)
  }

  return {
    newlyMounted,
    missing,
    notFound,
    ambiguous,
    incompatible,
    overCapacity,
  }
}

// ── §4.2「常与它同挂」聚合（lora-workbench.md §4.2）──────────────────────
// 当前分组 LoRA 的全部来源图配方(mined.recipes)里，配方作者实际共挂的其他
// LoRA 是最真实的搭配信号——零新后端，直接在已经拉到的 extraLoras 上按
// modelId/hash/name 去重计数。

export interface OftenMountedExtra {
  extra: CivitaiRecipeExtraLora
  /** 出现在几张不同来源图配方里（同一张图内重复的 extra 只计一次）。 */
  count: number
}

/**
 * 聚合 recipes[].extraLoras 的共现计数，取 Top N 且计数 ≥ 最小阈值——单例
 * 噪音（只在一张图里出现过）不进结果。无法定位（既无 hash/modelVersionId
 * 也无名字）的 extra 直接跳过，避免推荐一个点了也挂不上的东西。
 *
 * 同一把 LoRA 在不同图里可能一张带 hash+versionId、另一张只带 versionId 或名字：
 * 按 versionId / hash / 归一名字合并归桶并保留最全的定位字段，避免计数被劈成两半
 * 掉到阈值以下。
 */
export function aggregateOftenMountedExtras(
  recipes: readonly Pick<CivitaiImageRecipe, 'extraLoras'>[],
): OftenMountedExtra[] {
  const buckets: OftenMountedExtra[] = []
  const byVersionId = new Map<number, OftenMountedExtra>()
  const byHash = new Map<string, OftenMountedExtra>()
  const byName = new Map<string, OftenMountedExtra>()

  const findBucket = (
    extra: CivitaiRecipeExtraLora,
  ): OftenMountedExtra | undefined => {
    if (extra.modelVersionId !== undefined) {
      const hit = byVersionId.get(extra.modelVersionId)
      if (hit) return hit
    }
    const hash = extra.hash?.toLowerCase()
    if (hash) {
      const hit = byHash.get(hash)
      if (hit) return hit
    }
    const name = normalizedExtraName(extra)?.toLowerCase()
    if (name) {
      const hit = byName.get(name)
      if (hit) return hit
    }
    return undefined
  }

  const indexBucket = (bucket: OftenMountedExtra) => {
    const { extra } = bucket
    if (extra.modelVersionId !== undefined) {
      byVersionId.set(extra.modelVersionId, bucket)
    }
    const hash = extra.hash?.toLowerCase()
    if (hash) byHash.set(hash, bucket)
    const name = normalizedExtraName(extra)?.toLowerCase()
    if (name) byName.set(name, bucket)
  }

  for (const recipe of recipes) {
    // 同一张图里重复出现的 extra（理论上不该有，防御性去重）不重复计数。
    const seenInRecipe = new Set<OftenMountedExtra>()
    for (const extra of recipe.extraLoras ?? []) {
      if (!isRecipeExtraResolvable(extra)) continue
      const existing = findBucket(extra)
      if (existing) {
        if (seenInRecipe.has(existing)) continue
        seenInRecipe.add(existing)
        existing.count += 1
        // 合并更完整的定位信息（modelVersionId / hash / name），确保一键挂载成功率最高。
        existing.extra = {
          ...existing.extra,
          ...(existing.extra.modelVersionId === undefined &&
          extra.modelVersionId !== undefined
            ? { modelVersionId: extra.modelVersionId }
            : {}),
          ...(existing.extra.hash === undefined && extra.hash !== undefined
            ? { hash: extra.hash }
            : {}),
          ...(existing.extra.name === undefined && extra.name !== undefined
            ? { name: extra.name }
            : {}),
          ...(existing.extra.weight === undefined && extra.weight !== undefined
            ? { weight: extra.weight }
            : {}),
        }
        indexBucket(existing)
      } else {
        const bucket: OftenMountedExtra = { extra: { ...extra }, count: 1 }
        buckets.push(bucket)
        seenInRecipe.add(bucket)
        indexBucket(bucket)
      }
    }
  }

  return buckets
    .filter((entry) => entry.count >= LORA_OFTEN_MOUNTED_MIN_COUNT)
    .sort((a, b) => b.count - a.count)
    .slice(0, LORA_OFTEN_MOUNTED_MAX_RESULTS)
}

/** 两条 extra LoRA 指向同一把（与 `aggregateOftenMountedExtras` 归桶口径一致）。 */
export function isSameExtraLora(
  a: CivitaiRecipeExtraLora,
  b: CivitaiRecipeExtraLora,
): boolean {
  if (
    a.modelVersionId !== undefined &&
    b.modelVersionId !== undefined &&
    a.modelVersionId === b.modelVersionId
  ) {
    return true
  }
  const hashA = a.hash?.toLowerCase()
  const hashB = b.hash?.toLowerCase()
  if (hashA && hashB && hashA === hashB) return true
  const nameA = normalizedExtraName(a)?.toLowerCase()
  const nameB = normalizedExtraName(b)?.toLowerCase()
  if (nameA && nameB && nameA === nameB) return true
  return false
}

/** 判断一张来源图配方是否叠加了指定的额外 LoRA（供「常与它同挂」反查筛选使用）。 */
export function recipeIncludesExtraLora(
  recipe: Pick<CivitaiImageRecipe, 'extraLoras'>,
  target: CivitaiRecipeExtraLora,
): boolean {
  return (recipe.extraLoras ?? []).some((extra) =>
    isSameExtraLora(extra, target),
  )
}
