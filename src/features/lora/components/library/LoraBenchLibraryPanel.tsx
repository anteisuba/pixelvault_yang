'use client'

import { useCallback, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { ArrowUpRight, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import {
  DEFAULT_LORA_NSFW_FILTER,
  LORA_LIBRARY_FAMILY_PARAM,
  LORA_LIBRARY_NSFW_STORAGE_KEY,
  LORA_TOAST_DURATION_MS,
  civitaiBaseModelToFamilySlug,
  isCivitaiBaseModelGeneratable,
  isLoraNsfwFilter,
  type CivitaiLoraBaseModel,
} from '@/constants/lora'
import {
  LoraBenchHandoffOff,
  LoraRecipeApplyProvider,
  type LoraBenchArrival,
} from '@/contexts/studio-library-pick'
import type { LoraBaseFamily } from '@/features/lora/constants/lora-base-models'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { useCivitaiDownloadGate } from '@/features/lora/hooks/use-civitai-download-gate'
import { useLoraAssets } from '@/features/lora/hooks/use-lora-assets'
import { assetToLibraryItem } from '@/features/lora/lib/lora-asset-library-item'
import { buildLibraryFavoriteRequest } from '@/features/lora/lib/lora-source-snapshot'
import { LibraryQueryScope } from '@/hooks/use-library-query'
import { useLocalPreference } from '@/hooks/use-local-preference'
import { cn } from '@/lib/utils'
import type {
  CivitaiImageRecipe,
  CivitaiLoraLibraryItem,
  CivitaiRecipeExtraLora,
  LoraAssetRecord,
} from '@/types'

import { CharacterLorasProvider } from '../character-loras-context'
import {
  LoraStageProvider,
  type LoraStageContextValue,
} from '../lora-stage-context'
import { LoraLibraryDetailPage } from './LoraLibraryDetailPage'
import {
  useLoraLibrarySections,
  type LoraLibraryView,
} from './LoraLibraryOverlayView'
import { LoraLibraryScopeProvider } from './lora-library-scope-context'

export type LoraBenchLibraryTab =
  | 'favorites'
  | 'library'
  | 'characters'
  | 'trained'

const BASE_FAMILY_TO_CIVITAI_MODEL: Record<
  LoraBaseFamily,
  CivitaiLoraBaseModel
> = {
  illustrious: 'Illustrious',
  'anima-dit': 'Anima',
  krea2: 'Krea 2',
  'moss-image': 'MOSS Image',
  'z-image': 'Z-Image',
  pony: 'Pony',
  sdxl: 'SDXL 1.0',
  anima: 'SDXL 1.0',
  flux: 'Flux.1 D',
  sd15: 'SD 1.5',
}

/**
 * LoRA 台「+ LoRA」（统一复用完整 LoRA 库）：
 * 直接把 `/library/lora` 同一套完整库（`LibraryToolbar` + `LoraLibraryStage` Civitai/HF 双源 +
 * `LoraFavoritesBrowse` + `LoraLibraryTile` + 全宽上浮 `LoraLibraryDetailPage` + `LoraRecipeViewer`）
 * 原地嵌进舞台上方，底部输入框与已挂药丸栈始终可见。
 *
 * - 默认打开「收藏」，顶栏直接露出「收藏 · 全部 LoRA · 角色 · 自训」一击直达（不藏进下拉）。
 * - 台上已有挂载时，底模下拉默认预筛到当前家族（可随时切回全部或其他家族；收藏无命中自动回落全部）。
 * - 筛选状态由 `LibraryQueryScope` 留在内存，不污染 `/studio/lora` 网址。
 * - 详情 / 查看器里点「用这张的配方」通过 `LoraRecipeApplyProvider` 就地落台并收起面板。
 */
export function LoraBenchLibraryPanel({
  stage,
  initialAsset = null,
  onClose,
  onOpenFullLibrary,
  onMakeSame,
  variant = 'stage',
}: {
  stage: LoraStageContextValue
  /** 从输入框药丸「看详情」进来：直接打开这一把的完整详情页。 */
  initialAsset?: LoraAssetRecord | null
  onClose: () => void
  /** 跳去整屏 `/library/lora`。 */
  onOpenFullLibrary?: () => void
  /** 详情 / 样例查看器点「用这张的配方」：先挂上再就地回填工作台。 */
  onMakeSame: (
    asset: LoraAssetRecord,
    recipe: CivitaiImageRecipe,
    options?: {
      includeSeed: boolean
      extraLoras: readonly CivitaiRecipeExtraLora[]
    },
  ) => void
  variant?: 'stage' | 'sheet'
}) {
  const stack = useActiveLoraStack()
  // 仅取打开面板那一刻的舞台家族作为初始预筛，不锁死用户后续在底模下拉里的切换。
  const [initialPrefilter] = useState(() => {
    if (stack.items.length === 0 || !stage.base) {
      return { query: undefined, favoritesFamily: undefined }
    }
    const model = BASE_FAMILY_TO_CIVITAI_MODEL[stage.base.family]
    const slug = civitaiBaseModelToFamilySlug(model)
    return {
      query:
        slug !== 'all' ? `${LORA_LIBRARY_FAMILY_PARAM}=${slug}` : undefined,
      favoritesFamily: model,
    }
  })

  return (
    <LoraBenchHandoffOff>
      <LibraryQueryScope initial={initialPrefilter.query}>
        <LoraBenchLibraryBody
          stage={stage}
          initialAsset={initialAsset}
          initialFavoritesFamily={initialPrefilter.favoritesFamily}
          onClose={onClose}
          onOpenFullLibrary={onOpenFullLibrary}
          onMakeSame={onMakeSame}
          variant={variant}
        />
      </LibraryQueryScope>
    </LoraBenchHandoffOff>
  )
}

function LoraBenchLibraryBody({
  stage,
  initialAsset,
  initialFavoritesFamily,
  onClose,
  onOpenFullLibrary,
  onMakeSame,
  variant,
}: {
  stage: LoraStageContextValue
  initialAsset: LoraAssetRecord | null
  initialFavoritesFamily?: string
  onClose: () => void
  onOpenFullLibrary?: () => void
  onMakeSame: (
    asset: LoraAssetRecord,
    recipe: CivitaiImageRecipe,
    options?: {
      includeSeed: boolean
      extraLoras: readonly CivitaiRecipeExtraLora[]
    },
  ) => void
  variant: 'stage' | 'sheet'
}) {
  const t = useTranslations('LoraWorkbench.benchLibrary')
  const tw = useTranslations('LoraWorkbench')
  const sheet = variant === 'sheet'
  const stack = useActiveLoraStack()
  const assets = useLoraAssets()
  const { ensureMountable } = useCivitaiDownloadGate()
  const [storedNsfwFilter] = useLocalPreference(LORA_LIBRARY_NSFW_STORAGE_KEY)
  const nsfwFilter =
    storedNsfwFilter && isLoraNsfwFilter(storedNsfwFilter)
      ? storedNsfwFilter
      : DEFAULT_LORA_NSFW_FILTER

  const [view, setView] = useState<LoraLibraryView>('favorites')
  const [focusedAsset, setFocusedAsset] = useState<LoraAssetRecord | null>(
    initialAsset,
  )
  const [focusedMountingId, setFocusedMountingId] = useState<string | null>(
    null,
  )

  const { content, characterLoras, counts } = useLoraLibrarySections(
    view,
    setView,
    { initialFavoritesFamily },
  )

  const handleRecipeApply = useCallback(
    (arrival: LoraBenchArrival) => {
      if (!arrival.recipe) return
      const mountedAsset =
        arrival.asset ??
        stack.items.find((entry) => entry.asset.id === arrival.assetId)?.asset
      if (!mountedAsset) return
      setFocusedAsset(null)
      onMakeSame(mountedAsset, arrival.recipe.recipe, {
        includeSeed: arrival.recipe.includeSeed,
        extraLoras: arrival.recipe.extraLoras,
      })
      onClose()
    },
    [onClose, onMakeSame, stack.items],
  )

  const mountedEntryOf = useCallback(
    (target: { id: string; loraUrl: string; modelVersionId?: number }) =>
      stack.items.find(
        (entry) =>
          entry.asset.id === target.id ||
          entry.asset.loraUrl === target.loraUrl ||
          (!!target.modelVersionId &&
            entry.asset.modelVersionId === target.modelVersionId),
      ) ?? null,
    [stack.items],
  )

  const mountFocusedTarget = useCallback(
    async (
      source: LoraAssetRecord,
      target: CivitaiLoraLibraryItem,
    ): Promise<LoraAssetRecord | null> => {
      const version =
        target.modelVersionId !== source.modelVersionId ? target : null
      if (!version) {
        if (!mountedEntryOf(source)) stack.push(source)
        return source
      }
      const existing = mountedEntryOf(version)
      if (existing) return existing.asset
      if (focusedMountingId) return null
      setFocusedMountingId(version.id)
      try {
        if (!(await ensureMountable(version))) return null
        if (!isCivitaiBaseModelGeneratable(version.baseModelFamily)) {
          window.open(version.modelPageUrl, '_blank', 'noopener,noreferrer')
          toast.info(tw('externalUseRedirect', { name: version.name }), {
            duration: LORA_TOAST_DURATION_MS,
          })
          return null
        }
        stack.push(version)
        return version
      } finally {
        setFocusedMountingId(null)
      }
    },
    [ensureMountable, focusedMountingId, mountedEntryOf, stack, tw],
  )

  const focusedFavoriteFor = useCallback(
    (item: CivitaiLoraLibraryItem) =>
      assets.favoriteAssets.find(
        (fav) =>
          fav.loraUrl === item.loraUrl ||
          (item.modelVersionId > 0 &&
            fav.modelVersionId === item.modelVersionId),
      ) ?? null,
    [assets.favoriteAssets],
  )

  const focusedDetailItem = useMemo(
    () => (focusedAsset ? assetToLibraryItem(focusedAsset) : null),
    [focusedAsset],
  )

  const viewTabs: { value: LoraLibraryView; label: string }[] = [
    {
      value: 'favorites',
      label:
        counts.favorites > 0
          ? `${t('tabFavorites')} ${counts.favorites}`
          : t('tabFavorites'),
    },
    { value: 'library', label: tw('librarySectionAllLoras') },
    {
      value: 'characters',
      label:
        counts.characters > 0
          ? `${t('tabCharacters')} ${counts.characters}`
          : t('tabCharacters'),
    },
    {
      value: 'trained',
      label:
        counts.trained > 0
          ? `${t('tabTrained')} ${counts.trained}`
          : t('tabTrained'),
    },
  ]

  const scopeValue = useMemo(() => ({ scope: null, note: null }), [])

  return (
    <LoraRecipeApplyProvider onApply={handleRecipeApply}>
      <CharacterLorasProvider value={characterLoras}>
        <LoraStageProvider value={stage}>
          <LoraLibraryScopeProvider value={scopeValue}>
            <section
              aria-labelledby="lora-bench-library-title"
              className={cn(
                'domain-lora lora-library relative flex min-h-0 flex-1 flex-col gap-2.5',
                sheet ? 'px-3 pt-1.5 pb-4' : 'px-4 pt-3 pb-0 lg:px-5',
              )}
              onKeyDown={(event) => {
                if (event.defaultPrevented || event.key !== 'Escape') return
                if (
                  event.currentTarget.querySelector(
                    '[data-testid="lora-library-detail"]',
                  )
                ) {
                  return
                }
                event.stopPropagation()
                onClose()
              }}
            >
              <header className="flex min-h-9 shrink-0 flex-wrap items-center gap-2.5">
                <h2
                  id="lora-bench-library-title"
                  tabIndex={-1}
                  className="shrink-0 text-base font-semibold outline-none lg:text-md"
                >
                  {t('title')}
                </h2>
                <LiquidSegmented
                  items={viewTabs}
                  value={view}
                  onChange={(next) => {
                    setFocusedAsset(null)
                    setView(next)
                  }}
                  ariaLabel={t('tabsLabel')}
                  fill={sheet}
                />
                <span className="flex-1 max-md:hidden" aria-hidden />
                {onOpenFullLibrary ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onOpenFullLibrary}
                    className="shrink-0 gap-1 text-muted-foreground hover:text-foreground max-md:ml-auto"
                  >
                    {t('openFullLibrary')}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </Button>
                ) : null}
                {sheet ? (
                  <button
                    type="button"
                    aria-label={t('close')}
                    onClick={onClose}
                    className="touch-target grid size-8 shrink-0 place-items-center rounded-full bg-muted text-foreground/80 transition-colors duration-fast active:bg-fill-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onClose}
                  >
                    {t('close')}
                  </Button>
                )}
              </header>

              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {content}
                <AnimatePresence>
                  {focusedAsset && focusedDetailItem ? (
                    <LoraLibraryDetailPage
                      key={focusedAsset.id}
                      item={focusedDetailItem}
                      isMounted={(target) => mountedEntryOf(target) !== null}
                      mountingId={focusedMountingId}
                      onMount={(target) =>
                        void mountFocusedTarget(focusedAsset, target)
                      }
                      onUnmount={(target) => {
                        const entry = mountedEntryOf(target)
                        if (entry) stack.remove(entry.asset.id)
                      }}
                      isFavorited={(target) =>
                        focusedFavoriteFor(target) !== null ||
                        assets.isFavorited(target.loraUrl)
                      }
                      onToggleFavorite={(target) => {
                        const fav = focusedFavoriteFor(target)
                        if (fav) void assets.unfavoriteByUrl(fav.loraUrl)
                        else if (assets.isFavorited(target.loraUrl))
                          void assets.unfavoriteByUrl(target.loraUrl)
                        else if (target.modelId > 0)
                          void assets.favoriteCivitaiLora(target)
                      }}
                      characterLoraFor={(target) =>
                        buildLibraryFavoriteRequest(
                          focusedFavoriteFor(target) ?? target,
                        )
                      }
                      nsfwFilter={nsfwFilter}
                      onUseRecipe={(
                        target,
                        recipe,
                        includeSeed,
                        extraLoras,
                      ) => {
                        void mountFocusedTarget(focusedAsset, target).then(
                          (mounted) => {
                            if (!mounted) return
                            setFocusedAsset(null)
                            onMakeSame(mounted, recipe, {
                              includeSeed,
                              extraLoras,
                            })
                            onClose()
                          },
                        )
                      }}
                      onClose={() => setFocusedAsset(null)}
                      origin={
                        focusedAsset.source === 'trained'
                          ? 'trained'
                          : focusedAsset.provider === 'huggingface'
                            ? 'huggingface'
                            : 'civitai'
                      }
                    />
                  ) : null}
                </AnimatePresence>
              </div>
            </section>
          </LoraLibraryScopeProvider>
        </LoraStageProvider>
      </CharacterLorasProvider>
    </LoraRecipeApplyProvider>
  )
}
