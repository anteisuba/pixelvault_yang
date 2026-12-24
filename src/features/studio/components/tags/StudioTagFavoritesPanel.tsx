'use client'

import { useMemo, useRef, useState, type Ref } from 'react'
import { useLocale, useTranslations } from 'next-intl'

import { StudioStageBackButton } from '@/components/business/studio-shared/chrome/StudioStageBackButton'
import { useStagePanelEscape } from '@/components/business/studio-shared/chrome/use-stage-panel'
import { ThirdPartyImage } from '@/components/business/ThirdPartyImage'
import { Check, Search } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EdgeFadeRow } from '@/components/ui/edge-fade-row'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { SearchField } from '@/components/ui/search-field'
import { useStudioForm } from '@/contexts/studio-context'
import { useDanbooruFavorites } from '@/hooks/use-danbooru-favorites'
import {
  addLookupTags,
  displayDanbooruTag,
  hasTag,
  isStyleMediumTag,
  localDanbooruName,
  stylePromptTag,
  toggleStyleTag,
} from '@/lib/tag-lookup'
import { cn } from '@/lib/utils'
import {
  DanbooruCatalogKindSchema,
  type DanbooruCatalogKind,
  type DanbooruFavorite,
} from '@/types/danbooru-catalog'
import { LookupSay, LookupSkeletonRows } from './lookup/LookupList'
import { styleSections } from './lookup/lookup-kinds'

const ALL_FILTER = 'all'

/** 一条收藏进提示词时写成什么：画风页（画师 / 画法）走 `stylePromptTag`，别的按空格写。 */
function promptTagOf(kind: DanbooruCatalogKind, name: string): string {
  return kind === 'artist' ? stylePromptTag(name) : displayDanbooruTag(name)
}

/** 缺样图时用首字母做暖灰 Monogram 占位，保证封面卡片墙高度和对齐一致。 */
function monogramOf(text: string): string {
  const clean = text.trim()
  if (!clean) return '#'
  const match = clean.match(/[a-zA-Z0-9\u4e00-\u9fff\u3040-\u30ff]/)
  return (match?.[0] ?? clean[0] ?? '#').toUpperCase()
}

/**
 * 标签台「收藏」（图三方案 B：画册封面卡片墙）：
 * - 顶部：分类筛选胶囊（全部 + 各非空类数量）+ 中日英实时搜索框 + 收起；
 * - 正文：按类上下分段、类内横向自适应封面网格（彻底消灭 5 竖列死空白）；
 * - 画师卡支持最多 3 张样图无缝三联拼图，一眼辨认画风；缺图项自动走暖灰首字母 Monogram 对齐；
 * - 点一下加进整体正向标签、再点拿掉，已加入亮起墨黑描边与右上角「已加入 ✓」徽标。
 */
export function StudioTagFavoritesPanel({
  onClose,
  onOpenLookup,
  headingRef,
  variant = 'stage',
}: {
  onClose: () => void
  /** 空态的下一步：去查资料里收藏。 */
  onOpenLookup?: () => void
  headingRef?: Ref<HTMLHeadingElement>
  /** `sheet` = 手机底部抽屉里（标题由抽屉给读屏，这里只画可见那一行）。 */
  variant?: 'stage' | 'sheet'
}) {
  const t = useTranslations('StudioTags.favoritesPanel')
  const tLookup = useTranslations('StudioTags.lookup')
  const locale = useLocale()
  const favorites = useDanbooruFavorites()
  const { state, dispatch } = useStudioForm()
  const chips = state.tagChips
  const sheet = variant === 'sheet'
  const panelRef = useRef<HTMLElement>(null)
  // 抽屉里的 Esc 归抽屉自己。
  useStagePanelEscape(onClose, { panelRef, enabled: !sheet })

  const [activeFilter, setActiveFilter] = useState<string>(ALL_FILTER)
  const [searchQuery, setSearchQuery] = useState('')

  const isIn = (item: DanbooruFavorite) =>
    hasTag(chips, promptTagOf(item.kind, item.name))
  const toggle = (item: DanbooruFavorite) => {
    const tag = promptTagOf(item.kind, item.name)
    const next =
      item.kind === 'artist'
        ? toggleStyleTag(chips, item.name)
        : hasTag(chips, tag)
          ? chips.filter(
              (chip) => chip.text.toLowerCase() !== tag.toLowerCase(),
            )
          : addLookupTags(chips, [tag])
    dispatch({
      type: 'SET_TAG_CHIPS',
      payload: { polarity: 'positive', chips: next },
    })
  }

  const allSections = DanbooruCatalogKindSchema.options.flatMap((kind) =>
    styleSections(kind, favorites.of(kind)).map((section) => ({
      key: `${kind}:${section.key}`,
      label: tLookup(section.label),
      items: section.items,
    })),
  )
  const total = allSections.reduce(
    (sum, section) => sum + section.items.length,
    0,
  )

  const resolvedFilter =
    activeFilter === ALL_FILTER ||
    allSections.some((section) => section.key === activeFilter)
      ? activeFilter
      : ALL_FILTER

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const visibleSections = useMemo(() => {
    const scoped =
      resolvedFilter === ALL_FILTER
        ? allSections
        : allSections.filter((section) => section.key === resolvedFilter)
    if (!normalizedQuery) return scoped
    return scoped
      .map((section) => ({
        ...section,
        items: section.items.filter((item) => {
          const display = displayDanbooruTag(item.name).toLowerCase()
          const prompt = promptTagOf(item.kind, item.name).toLowerCase()
          const local = (localDanbooruName(item, locale) ?? '').toLowerCase()
          const work = item.work
            ? displayDanbooruTag(item.work).toLowerCase()
            : ''
          return (
            display.includes(normalizedQuery) ||
            prompt.includes(normalizedQuery) ||
            local.includes(normalizedQuery) ||
            work.includes(normalizedQuery)
          )
        }),
      }))
      .filter((section) => section.items.length > 0)
  }, [allSections, locale, normalizedQuery, resolvedFilter])

  const body = !favorites.loaded ? (
    <LookupSkeletonRows label={tLookup('loading')} />
  ) : favorites.failed ? (
    <LookupSay
      title={t('errorTitle')}
      text={t('errorText')}
      action={{ label: t('retry'), onClick: favorites.retry }}
    />
  ) : total === 0 ? (
    <div
      role="status"
      className="flex flex-col items-start gap-1.5 px-0.5 pt-2.5"
    >
      <b className="text-md font-semibold text-foreground">{t('emptyTitle')}</b>
      <span className="text-2sm text-muted-foreground">{t('emptyText')}</span>
      {onOpenLookup ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-1"
          onClick={onOpenLookup}
        >
          <Search aria-hidden />
          {t('goLookup')}
        </Button>
      ) : null}
    </div>
  ) : visibleSections.length === 0 ? (
    <div
      role="status"
      className="flex flex-1 items-center justify-center py-12 text-2sm text-muted-foreground"
    >
      {t('searchEmpty')}
    </div>
  ) : (
    <div className="@container studio-subtle-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto pr-1">
      <div className="flex flex-col gap-5 pb-2">
        {visibleSections.map((section) => (
          <section
            key={section.key}
            aria-label={section.label}
            className="flex min-w-0 flex-col gap-2.5"
          >
            <h3 className="flex items-center gap-2 text-2sm font-semibold">
              <span>{section.label}</span>
              <span className="font-mono text-2xs font-normal tabular-nums text-muted-foreground">
                {section.items.length}
              </span>
              <span className="h-px flex-1 bg-border/70" aria-hidden />
            </h3>

            <ul
              className={cn(
                'grid gap-2.5',
                sheet
                  ? 'grid-cols-2'
                  : 'grid-cols-2 @md:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5 @6xl:grid-cols-6',
              )}
            >
              {section.items.map((item) => {
                const added = isIn(item)
                const local = localDanbooruName(item, locale)
                const promptTag = promptTagOf(item.kind, item.name)
                const isArtistTag =
                  item.kind === 'artist' && !isStyleMediumTag(item.name)
                const cardTitle = isArtistTag
                  ? displayDanbooruTag(item.name)
                  : promptTag
                const cardSubtitle =
                  local ??
                  (item.work
                    ? displayDanbooruTag(item.work)
                    : isArtistTag
                      ? promptTag
                      : null)
                const previews = item.previews.slice(0, 3)
                const showTriptych = isArtistTag && previews.length >= 2

                return (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      aria-pressed={added}
                      aria-label={
                        added
                          ? t('removeLabel', { tag: promptTag })
                          : t('addLabel', { tag: promptTag })
                      }
                      onClick={() => toggle(item)}
                      className={cn(
                        'touch-target-y relative flex w-full flex-col overflow-hidden rounded-12 bg-card text-left transition-shadow duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus',
                        added
                          ? 'ring-2 ring-foreground'
                          : 'ring-1 ring-inset ring-border',
                      )}
                    >
                      {/* 顶部 4:3 画册封面：画师多图自动三联拼图，单图铺满，缺图统一暖灰 Monogram */}
                      <span className="relative block aspect-4/3 w-full overflow-hidden bg-muted">
                        {showTriptych ? (
                          <span
                            className={cn(
                              'grid size-full gap-0.5 bg-card',
                              previews.length >= 3
                                ? 'grid-cols-3'
                                : 'grid-cols-2',
                            )}
                          >
                            {previews.map((url, idx) => (
                              <span
                                key={`${item.id}-${idx}`}
                                className="relative block size-full overflow-hidden bg-muted"
                              >
                                <ThirdPartyImage
                                  src={url}
                                  alt=""
                                  fill
                                  sizes="96px"
                                  className="object-cover object-top"
                                />
                              </span>
                            ))}
                          </span>
                        ) : previews[0] ? (
                          <ThirdPartyImage
                            src={previews[0]}
                            alt=""
                            fill
                            sizes="220px"
                            className="object-cover object-top"
                          />
                        ) : (
                          <span
                            aria-hidden
                            className="flex size-full items-center justify-center text-xl font-semibold text-muted-foreground"
                          >
                            {monogramOf(cardTitle)}
                          </span>
                        )}

                        {added ? (
                          <span className="absolute top-1.5 right-1.5 inline-flex h-5 items-center gap-0.5 rounded-full bg-foreground px-1.5 text-2xs font-semibold text-background shadow-media-action">
                            <Check className="size-3" aria-hidden />
                            <span>{t('added')}</span>
                          </span>
                        ) : null}
                      </span>

                      {/* 底部固定双行信息区，所有卡片底部齐平 */}
                      <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
                        <span className="truncate text-2sm font-semibold text-foreground">
                          {cardTitle}
                        </span>
                        <span className="truncate text-2xs text-muted-foreground">
                          {cardSubtitle ?? '\u00a0'}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )

  return (
    <section
      ref={panelRef}
      aria-labelledby="studio-tag-favorites-title"
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-3',
        sheet ? 'px-4 pt-2 pb-4' : 'lg:gap-3.5',
      )}
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2">
        <h2
          ref={headingRef}
          id="studio-tag-favorites-title"
          tabIndex={-1}
          className="text-md font-semibold outline-none"
        >
          {t('title')}
        </h2>

        {total > 0 ? (
          <>
            <EdgeFadeRow className="max-w-full rounded-full">
              <LiquidSegmented
                ariaLabel={t('filterLabel')}
                size="row"
                value={resolvedFilter}
                onChange={setActiveFilter}
                items={[
                  { value: ALL_FILTER, label: t('allFilter'), count: total },
                  ...allSections.map((section) => ({
                    value: section.key,
                    label: section.label,
                    count: section.items.length,
                  })),
                ]}
              />
            </EdgeFadeRow>

            <SearchField
              label={t('searchPlaceholder')}
              placeholder={t('searchPlaceholder')}
              value={searchQuery}
              onChange={setSearchQuery}
              className="ml-auto h-8 w-44"
            />
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
            {t('hint')}
          </span>
        )}

        <StudioStageBackButton onClick={onClose} />
      </div>
      {body}
    </section>
  )
}
