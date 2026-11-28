'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Check, ImageIcon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  CIVITAI_MODEL_SEARCH_URL,
  LORA_CHIP_THUMBNAIL_WIDTH,
  LORA_SAMPLE_THUMBNAIL_WIDTH,
} from '@/constants/lora'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import {
  extraLoraKey,
  extraLoraLabel,
  isExtraMountedInStack,
  isSameExtraLora,
  recipeIncludesExtraLora,
  type ExtraMountStatus,
  type OftenMountedExtra,
} from '@/features/lora/lib/lora-recipe-extra-mount'
import { toCivitaiModelSearchQuery } from '@/lib/civitai-lora-reference'
import { cn } from '@/lib/utils'
import type { CivitaiImageRecipe, CivitaiRecipeExtraLora } from '@/types'

import type { LoraSourceBandGroup } from './LoraSourceBand'

type CompanionFilter =
  | { kind: 'all' }
  | { kind: 'solo' }
  | { kind: 'extra'; key: string; extra: CivitaiRecipeExtraLora }

const ALL_FILTER: CompanionFilter = { kind: 'all' }
const SOLO_FILTER: CompanionFilter = { kind: 'solo' }
const CARD_EXTRA_PREVIEW_MAX = 2

export interface LoraSourceStagePanelProps {
  open: boolean
  onClose: () => void
  /** 样例大图查看器打开时设为 false，把 Esc 交给查看器先收。 */
  dismissible?: boolean
  groups: readonly LoraSourceBandGroup[]
  activeGroupId: string | null
  onSelectGroup: (id: string) => void
  bandKind: 'loading' | 'showcase' | 'recipes' | 'previews' | 'empty'
  assetName: string
  recipes: readonly CivitaiImageRecipe[]
  oftenMountedExtras: readonly OftenMountedExtra[]
  extraMountStatusByKey: Readonly<Record<string, ExtraMountStatus>>
  onMountExtra: (extra: CivitaiRecipeExtraLora) => void
  onOpenViewer: (index: number, trigger: HTMLElement) => void
  /** HF 样例参考或 Civitai 纯预览图兜底内容。 */
  fallbackContent?: ReactNode
}

/**
 * 方案 A 右侧全高舞台的「出过的图」面板（设计 1）：
 *
 * 1. 解决多挂载溢出：顶部已挂 LoRA 切换条采用 `flex-wrap` 自动换行（绝不 `overflow-x-auto`
 *    隐藏滚动条），PC 鼠标挂 7–10 把也能一眼看全、直接点切。
 * 2. 解决每张图挂载 LoRA 不同：左主区为多列竖向滚动大图墙，每张卡片底部直接展示该图实际叠挂的
 *    LoRA 摘要（对比当前挂载栈标 `✓` 已挂 / `+` 未挂，无额外 LoRA 标「单挂主 LoRA」）。
 * 3. 右侧「常与它同挂」栏兼作反查筛选器：点击某行只看实际叠挂了它的样例，再点或点「重置」恢复；
 *    挂载按钮独立放在右侧不误触筛选；无同挂推荐时右栏自动隐藏、图墙撑满 100%。
 */
export function LoraSourceStagePanel({
  open,
  onClose,
  dismissible = true,
  groups,
  activeGroupId,
  onSelectGroup,
  bandKind,
  assetName,
  recipes,
  oftenMountedExtras,
  extraMountStatusByKey,
  onMountExtra,
  onOpenViewer,
  fallbackContent,
}: LoraSourceStagePanelProps) {
  const t = useTranslations('LoraWorkbench.generate.band')
  const tGenerate = useTranslations('LoraWorkbench.generate')
  const tPrompt = useTranslations('LoraPromptControl.generate')
  const stack = useActiveLoraStack()

  // 切到另一把已挂 LoRA 时自动回到「全部」（按 groupId 派生，无需 effect 里 setState）。
  const [filterState, setFilterState] = useState<{
    groupId: string | null
    filter: CompanionFilter
  }>({ groupId: activeGroupId, filter: ALL_FILTER })
  const activeFilter: CompanionFilter =
    filterState.groupId === activeGroupId ? filterState.filter : ALL_FILTER
  const setFilter = (next: CompanionFilter) =>
    setFilterState({ groupId: activeGroupId, filter: next })

  useEffect(() => {
    if (!open || !dismissible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [dismissible, onClose, open])

  const indexedRecipes = useMemo(
    () => recipes.map((recipe, index) => ({ recipe, index })),
    [recipes],
  )
  const soloCount = useMemo(
    () =>
      indexedRecipes.filter(
        ({ recipe }) => (recipe.extraLoras?.length ?? 0) === 0,
      ).length,
    [indexedRecipes],
  )
  const visibleRecipes = useMemo(() => {
    if (activeFilter.kind === 'all') return indexedRecipes
    if (activeFilter.kind === 'solo') {
      return indexedRecipes.filter(
        ({ recipe }) => (recipe.extraLoras?.length ?? 0) === 0,
      )
    }
    return indexedRecipes.filter(({ recipe }) =>
      recipeIncludesExtraLora(recipe, activeFilter.extra),
    )
  }, [activeFilter, indexedRecipes])

  const showCompanionRail =
    bandKind === 'recipes' && oftenMountedExtras.length > 0
  const displayAssetName = formatLoraDisplayName(assetName)
  const totalCount = bandKind === 'recipes' ? recipes.length : null
  const isFiltered = activeFilter.kind !== 'all'

  return (
    <div
      role="dialog"
      aria-label={t('title')}
      aria-hidden={!open}
      inert={!open}
      data-testid="lora-source-band-overlay"
      className={cn(
        '@container/samples absolute inset-0 z-10 flex flex-col overflow-hidden rounded-16 border border-border/80 bg-card shadow-pop transition-[opacity,translate] duration-base ease-standard motion-reduce:transition-opacity',
        open
          ? 'translate-y-0 opacity-100'
          : 'pointer-events-none translate-y-1.5 opacity-0',
      )}
    >
      {/* 顶栏：标题 + 计数 + 收起，下方为自动换行平铺的已挂 LoRA 切换条（PC 不隐藏溢出）。 */}
      <header className="flex shrink-0 flex-col gap-2.5 border-b border-border/70 px-4 pt-3.5 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 truncate text-md font-semibold text-foreground">
            {t('title')}
          </h2>
          {totalCount !== null ? (
            <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
              {isFiltered
                ? t('filteredCount', {
                    shown: visibleRecipes.length,
                    total: totalCount,
                  })
                : t('groupCount', { count: totalCount })}
            </span>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            className="ml-auto shrink-0"
          >
            {t('close')}
          </Button>
        </div>

        {groups.length > 1 ? (
          <div
            role="group"
            aria-label={t('groupsLabel')}
            className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto py-0.5"
          >
            {groups.map((group) => {
              const active = group.id === (activeGroupId ?? groups[0]?.id)
              const displayName = formatLoraDisplayName(group.name)
              return (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={active}
                  title={displayName}
                  onClick={() => onSelectGroup(group.id)}
                  className={cn(
                    'touch-target-y inline-flex h-8 max-w-52 shrink-0 items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1 text-2sm transition-colors duration-fast focus-visible:outline-none focus-visible:shadow-focus',
                    active
                      ? 'bg-foreground font-medium text-background'
                      : 'bg-muted text-muted-foreground hover:tint-hover hover:text-foreground',
                  )}
                >
                  {group.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={civitaiDisplayImageUrl(
                        group.cover,
                        LORA_CHIP_THUMBNAIL_WIDTH,
                      )}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className={cn(
                        'size-6 shrink-0 rounded-full bg-muted object-cover transition-opacity duration-fast',
                        !active && 'opacity-80',
                      )}
                    />
                  ) : (
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-6 shrink-0 place-items-center rounded-full',
                        active
                          ? 'bg-background/20 text-background'
                          : 'bg-background text-muted-foreground',
                      )}
                    >
                      <ImageIcon className="size-3" />
                    </span>
                  )}
                  <span className="min-w-0 truncate">{displayName}</span>
                </button>
              )
            })}
          </div>
        ) : null}
      </header>

      {/* 主体：左多列竖滚样例墙（每卡带实际挂载 LoRA 摘要）+ 右「常与它同挂」筛选栏（无同挂时自动隐藏）。 */}
      <div className="flex min-h-0 flex-1 flex-col @2xl/samples:flex-row">
        <div className="@container/gallery min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {bandKind === 'loading' ? (
            <div
              className="grid grid-cols-2 gap-3 @md/gallery:grid-cols-3 @2xl/gallery:grid-cols-4"
              aria-hidden
            >
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="aspect-3/4 rounded-12 bg-muted" />
              ))}
            </div>
          ) : bandKind === 'recipes' ? (
            <div className="grid grid-cols-2 gap-3 @md/gallery:grid-cols-3 @2xl/gallery:grid-cols-4">
              {visibleRecipes.map(({ recipe, index }) => {
                const extras = recipe.extraLoras ?? []
                const previewExtras = extras.slice(0, CARD_EXTRA_PREVIEW_MAX)
                const overflowExtras = extras.slice(CARD_EXTRA_PREVIEW_MAX)
                const previewLabel = tPrompt('sourceImagePreviewLabel', {
                  name: displayAssetName,
                  n: index + 1,
                })
                return (
                  <div
                    key={recipe.imageUrl}
                    className="group/sample flex min-w-0 flex-col overflow-hidden rounded-12 border border-border/60 bg-background transition-[border-color,box-shadow] duration-fast ease-standard hover:border-foreground/25 hover:shadow-soft"
                  >
                    <button
                      type="button"
                      onClick={(event) =>
                        onOpenViewer(index, event.currentTarget)
                      }
                      data-recipe-thumb={index}
                      aria-label={previewLabel}
                      className="touch-target-y relative aspect-3/4 w-full cursor-zoom-in overflow-hidden bg-muted outline-none focus-visible:shadow-focus"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={civitaiDisplayImageUrl(
                          recipe.imageUrl,
                          LORA_SAMPLE_THUMBNAIL_WIDTH,
                        )}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="size-full object-cover transition-transform duration-base ease-standard group-hover/sample:scale-105 motion-reduce:transition-none"
                      />
                    </button>
                    <div className="flex min-h-8 flex-wrap items-center gap-1 border-t border-border/50 px-2 py-1.5">
                      {extras.length === 0 ? (
                        <span className="truncate text-2xs text-muted-foreground">
                          {t('soloSample')}
                        </span>
                      ) : (
                        <>
                          {previewExtras.map((extra) => {
                            const key = extraLoraKey(extra)
                            const mounted = isExtraMountedInStack(
                              extra,
                              stack.items,
                            )
                            const label = formatLoraDisplayName(
                              extraLoraLabel(extra),
                            )
                            const weightHint =
                              extra.weight !== undefined
                                ? `${label} (${extra.weight})`
                                : label
                            const matchesFilter =
                              activeFilter.kind === 'extra' &&
                              isSameExtraLora(extra, activeFilter.extra)
                            return (
                              <span
                                key={key}
                                title={weightHint}
                                className={cn(
                                  'inline-flex max-w-full items-center gap-0.5 truncate rounded-full px-1.5 py-0.5 text-2xs leading-tight',
                                  mounted
                                    ? 'bg-status-applied-surface font-medium text-status-applied'
                                    : 'bg-muted text-foreground/80',
                                  matchesFilter && 'ring-1 ring-foreground/40',
                                )}
                              >
                                {mounted ? (
                                  <Check
                                    className="size-2.5 shrink-0"
                                    aria-hidden
                                  />
                                ) : (
                                  <span aria-hidden>+</span>
                                )}
                                <span className="truncate">{label}</span>
                              </span>
                            )
                          })}
                          {overflowExtras.length > 0 ? (
                            <span
                              title={overflowExtras
                                .map((extra) => {
                                  const label = formatLoraDisplayName(
                                    extraLoraLabel(extra),
                                  )
                                  return extra.weight !== undefined
                                    ? `${label} (${extra.weight})`
                                    : label
                                })
                                .join(' · ')}
                              className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 font-mono text-2xs tabular-nums text-muted-foreground"
                            >
                              {t('moreExtras', {
                                count: overflowExtras.length,
                              })}
                            </span>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : bandKind === 'showcase' || bandKind === 'previews' ? (
            fallbackContent
          ) : (
            <p className="py-6 text-center text-2sm text-muted-foreground">
              {t('empty')}
            </p>
          )}
        </div>

        {showCompanionRail ? (
          <aside
            aria-label={tGenerate('oftenMountedWith')}
            className="flex shrink-0 flex-col border-t border-border/60 bg-background/40 @2xl/samples:w-64 @2xl/samples:border-t-0 @2xl/samples:border-l @4xl/samples:w-72"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3.5 py-2.5">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <h3 className="truncate text-xs font-semibold text-foreground">
                  {tGenerate('oftenMountedWith')}
                </h3>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {t('filterHint')}
                </span>
              </div>
              {isFiltered ? (
                <button
                  type="button"
                  onClick={() => setFilter(ALL_FILTER)}
                  className="touch-target-y shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:shadow-focus"
                >
                  {t('filterReset')}
                </button>
              ) : null}
            </div>

            {soloCount > 0 ? (
              <div className="flex shrink-0 items-center gap-1.5 border-b border-border/40 px-3 py-2">
                <button
                  type="button"
                  aria-pressed={activeFilter.kind === 'all'}
                  onClick={() => setFilter(ALL_FILTER)}
                  className={cn(
                    'touch-target-y rounded-full px-2.5 py-1 text-2xs transition-colors focus-visible:outline-none focus-visible:shadow-focus',
                    activeFilter.kind === 'all'
                      ? 'bg-foreground font-medium text-background'
                      : 'bg-muted text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('filterAll', { count: recipes.length })}
                </button>
                <button
                  type="button"
                  aria-pressed={activeFilter.kind === 'solo'}
                  onClick={() =>
                    setFilter(
                      activeFilter.kind === 'solo' ? ALL_FILTER : SOLO_FILTER,
                    )
                  }
                  className={cn(
                    'touch-target-y rounded-full px-2.5 py-1 text-2xs transition-colors focus-visible:outline-none focus-visible:shadow-focus',
                    activeFilter.kind === 'solo'
                      ? 'bg-foreground font-medium text-background'
                      : 'bg-muted text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('filterSolo', { count: soloCount })}
                </button>
              </div>
            ) : null}

            <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2">
              {oftenMountedExtras.map(({ extra, count }) => {
                const key = extraLoraKey(extra)
                const alreadyInStack = isExtraMountedInStack(extra, stack.items)
                const status = alreadyInStack
                  ? 'mounted'
                  : extraMountStatusByKey[key]
                const label = formatLoraDisplayName(extraLoraLabel(extra))
                const selected =
                  activeFilter.kind === 'extra' && activeFilter.key === key
                return (
                  <li
                    key={key}
                    className={cn(
                      'flex items-center gap-1.5 rounded-12 border px-2 py-1.5 transition-colors duration-fast',
                      selected
                        ? 'border-foreground/35 bg-card shadow-ring'
                        : 'border-transparent hover:bg-card/80',
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-label={t('filterByExtra', { name: label })}
                      onClick={() =>
                        setFilter(
                          selected
                            ? { kind: 'all' }
                            : { kind: 'extra', key, extra },
                        )
                      }
                      className="touch-target-y flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:shadow-focus"
                    >
                      <span
                        title={label}
                        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
                      >
                        {label}
                      </span>
                      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                        ×{count}
                      </span>
                    </button>
                    {status === 'mounted' ? (
                      <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-status-applied-surface px-2 text-2xs font-medium text-status-applied">
                        <Check className="size-3" aria-hidden />
                        {tPrompt('recipeExtraMounted')}
                      </span>
                    ) : status === 'failed' ? (
                      <a
                        href={`${CIVITAI_MODEL_SEARCH_URL}?query=${encodeURIComponent(
                          toCivitaiModelSearchQuery(label),
                        )}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="touch-target-y inline-flex h-7 shrink-0 items-center rounded-full bg-muted px-2 text-2xs font-medium text-ink-2 transition-colors hover:text-foreground"
                      >
                        {tPrompt('recipeExtraSearchLink')}
                      </a>
                    ) : status === 'incompatible' ? (
                      <span className="inline-flex h-7 shrink-0 items-center rounded-full bg-status-warning-surface px-2 text-2xs text-status-warning">
                        {tPrompt('recipeExtraIncompatible')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={status === 'loading'}
                        onClick={() => onMountExtra(extra)}
                        className="touch-target-y inline-flex h-7 shrink-0 items-center rounded-full bg-muted px-2.5 text-2xs font-semibold text-foreground transition-colors duration-fast hover:tint-hover active:bg-fill-strong focus-visible:outline-none focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {status === 'loading'
                          ? tPrompt('recipeExtraResolving')
                          : tPrompt('recipeExtraMount')}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          </aside>
        ) : null}
      </div>
    </div>
  )
}
