'use client'

import { useCallback, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  CIVITAI_LORA_SORT_OPTIONS,
  DEFAULT_LORA_CONTENT_TYPE,
  DEFAULT_LORA_NSFW_FILTER,
  LORA_CONTENT_TYPE_VALUES_BY_SOURCE,
  LORA_LIBRARY_FAMILY_VALUES_BY_SOURCE,
  LORA_LIBRARY_SOURCES,
  LORA_NSFW_FILTER_VALUES,
  LORA_TOAST_DURATION_MS,
  LORA_WORKBENCH_SEARCH_PARAM,
  LORA_WORKBENCH_SECTIONS,
  civitaiBaseModelToFamilySlug,
  familySlugToCivitaiBaseModel,
  getLoraContentTypeDefinition,
  isCivitaiBaseModelGeneratable,
  isCivitaiLoraSort,
  LORA_DETAIL_IMAGE_WIDTH,
  type CivitaiLoraBaseModel,
  type LoraLibrarySource,
  type LoraNsfwFilter,
} from '@/constants/lora'
import { ROUTES } from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'
import type { CivitaiLoraLibraryItem, LoraAssetRecord } from '@/types'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { useCivitaiDownloadGate } from '@/features/lora/hooks/use-civitai-download-gate'
import { useCivitaiLoraLibraryWithUrl } from '@/features/lora/hooks/use-civitai-lora-library-url'
import { useCivitaiMinedPrompts } from '@/features/lora/hooks/use-civitai-mined-prompts'
import { useLoraSearchHistory } from '@/features/lora/hooks/use-lora-search-history'
import { useReportLibraryItem } from '@/hooks/use-library-view'
import {
  LibraryGrid,
  LibraryNoResults,
  LibraryTileSkeletonGrid,
} from '@/components/ui/library-kit'
import { ImagePreviewDialog } from '@/components/business/ImagePreviewDialog'
import { PageLoadError } from '@/components/business/PageLoadError'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { cn } from '@/lib/utils'
import { LoraSourceRecipeModal } from '@/features/lora/components/LoraSourceRecipeModal'
import { LoraLibraryDetailDrawer } from './LoraLibraryDetailDrawer'
import { LoraLibraryMobileFilters } from './LoraLibraryMobileFilters'
import { LoraLibraryPagination } from './LoraLibraryPagination'
import { LoraLibrarySearchBox } from './LoraLibrarySearchBox'
import { LoraLibraryTile, civitaiTileFacts } from './LoraLibraryTile'
import {
  LoraLibraryRowDetail,
  type LoraLibrarySampleImage,
} from './LoraLibraryRowDetail'
import {
  LoraLibraryTypeEmptyState,
  LoraLibraryTypeSparseCard,
} from './LoraLibraryTypeStates'
import {
  LORA_CONTENT_TYPE_LABEL_KEYS,
  LORA_LIBRARY_FAMILY_LABEL_KEYS,
} from './lora-library-filter-labels'

export interface CivitaiCommunityBranchProps {
  onFavorite: (item: CivitaiLoraLibraryItem) => Promise<LoraAssetRecord | null>
  onUnfavoriteByUrl: (loraUrl: string) => Promise<boolean>
  isFavorited: (loraUrl: string) => boolean
}

// R1 顶栏槽是 LoraLibraryTabs 传入的内部实现细节（搜索/控件 portal target），
// 不进 CivitaiCommunityBranchProps——那个类型被 CommunitySourceBranchProps
// extends，混进去会逼外部调用方也要传它。
interface CivitaiCommunityBranchOwnProps extends CivitaiCommunityBranchProps {
  searchSlotNode: HTMLDivElement | null
  /** 源切换：桌面走顶栏 segmented（在 LoraLibraryTabs），手机走筛选 sheet 的
   *  「来源」分区——所以值和 setter 要下发到 pane 里来。 */
  source: LoraLibrarySource
  onSourceChange: (value: LoraLibrarySource) => void
}

const NSFW_FILTER_LABEL_KEYS: Record<LoraNsfwFilter, string> = {
  unrestricted: 'nsfwFilterUnrestricted',
  nsfwOnly: 'nsfwFilterNsfwOnly',
  safe: 'nsfwFilterSafe',
}

/**
 * 手机（<768）LoRA 台「库」页签的 Civitai：封面网格 + 底部详情抽屉 + 翻页（lora-library.md §8）。
 * 图格和库整页是同一个 `LoraLibraryTile`。
 * 桌面是库 B（`LoraLibraryBrowse`），不走这里。
 */
export function CivitaiCommunityBranch({
  onFavorite,
  onUnfavoriteByUrl,
  isFavorited,
  searchSlotNode,
  source,
  onSourceChange,
}: CivitaiCommunityBranchOwnProps) {
  const t = useTranslations('LoraWorkbench')
  const tFeedback = useTranslations('Feedback')
  const router = useRouter()
  const stack = useActiveLoraStack()
  // 挂载前的 Civitai 下载闸（与「＋添加 LoRA」库 modal 共用同一实现）。
  const { ensureMountable } = useCivitaiDownloadGate()
  // 网址里的筛选起步 + 改了写回网址：与库 B 同一个 hook。
  const library = useCivitaiLoraLibraryWithUrl()

  // Phase-2 enrichment: mine the activation prompt / source-image recipes for
  // the currently-selected LoRA — feeds the expanded detail's 样例带.
  const minedPrompts = useCivitaiMinedPrompts(library.selectedItem)
  /** 看大图：这一组图 + 先看哪一张（封面那一下 = 封面打头、接着样例图）。 */
  const [coverPreview, setCoverPreview] = useState<{
    urls: readonly string[]
    index: number
    name: string
  } | null>(null)
  // R2 共享来源配方 modal：非空 = 打开并定位到该逐图配方下标（走
  // minedPrompts.recipes）；prev/next 更新它，关闭置 null。
  const [recipeModalIndex, setRecipeModalIndex] = useState<number | null>(null)
  const searchHistory = useLoraSearchHistory()
  // 详情抽屉开着哪一个。⚠ 存它自己的 id，⛔「布尔 + library.selectedItem」：列表一变
  // （换排序 / 筛选 / 翻页 / 重拉）选中项就会换人，抽屉跟着静默换成另一把的详情。
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null)

  /** 挂上这一把：过下载闸、能出图的家族才挂。挂不上（闸拦了 / 去 Civitai 站内出图）= `false`。 */
  const mountItem = useCallback(
    async (item: CivitaiLoraLibraryItem) => {
      // ⛔ 作者在 Civitai 关掉下载的 LoRA 挂上去只是个陷阱——判据与原因写在
      // useCivitaiDownloadGate 里（与库 modal 共用同一实现，别在这里再写一份）。
      if (!(await ensureMountable(item))) return false

      // External base models: no working inference endpoint / license forbids
      // hosted generation — send to Civitai rather than a guaranteed failure.
      if (!isCivitaiBaseModelGeneratable(item.baseModelFamily)) {
        window.open(item.modelPageUrl, '_blank', 'noopener,noreferrer')
        toast.info(t('externalUseRedirect', { name: item.name }), {
          duration: LORA_TOAST_DURATION_MS,
        })
        return false
      }
      stack.push(item)
      return true
    },
    [ensureMountable, stack, t],
  )
  /** 图上那颗「＋ 挂上」留在原地（一次要挂好几把）；详情里的「使用此 LoRA」才跳去生成。 */
  const handleUse = useCallback(
    async (item: CivitaiLoraLibraryItem) => {
      const fresh = !stack.items.some((entry) => entry.asset.id === item.id)
      if (!(await mountItem(item))) return
      // 键随页面一起走了（跳去生成台），结果放进底部黑条（ui-defaults §7.1）；
      // 这一下新挂上的带一个「撤销」。
      toast.success(t('addedToStack', { name: item.name }), {
        duration: LORA_TOAST_DURATION_MS,
        ...(fresh
          ? {
              action: {
                label: tFeedback('undo'),
                onClick: () => stack.remove(item.id),
              },
            }
          : {}),
      })
      router.push(
        `${ROUTES.STUDIO_LORA}?${LORA_WORKBENCH_SEARCH_PARAM}=${LORA_WORKBENCH_SECTIONS.GENERATE}`,
      )
    },
    [mountItem, router, stack, t, tFeedback],
  )

  const handleFavoriteToggle = useCallback(
    async (item: CivitaiLoraLibraryItem) => {
      if (isFavorited(item.loraUrl)) {
        await onUnfavoriteByUrl(item.loraUrl)
      } else {
        await onFavorite(item)
      }
    },
    [isFavorited, onFavorite, onUnfavoriteByUrl],
  )

  const handleOpenItem = useCallback(
    (item: CivitaiLoraLibraryItem) => {
      library.selectItem(item)
      setExpandedItemId(item.id)
    },
    [library],
  )

  const handleSortChange = useCallback(
    (value: string) => {
      if (isCivitaiLoraSort(value)) {
        library.setSort(value)
      }
    },
    [library],
  )

  const handleBaseModelChange = useCallback(
    (value: CivitaiLoraBaseModel) => {
      library.setBaseModel(value)
    },
    [library],
  )

  // 只清筛选，⛔ 顺手清掉正在搜的词（那是另一颗「清除搜索」）。
  const handleClearFilters = useCallback(() => {
    library.setBaseModel('all')
    library.setNsfwFilter(DEFAULT_LORA_NSFW_FILTER)
    library.setContentType(DEFAULT_LORA_CONTENT_TYPE)
  }, [library])

  const isTypeOnlyFilter =
    library.contentType !== 'all' &&
    library.baseModel === 'all' &&
    library.debouncedSearch === '' &&
    library.nsfwFilter === DEFAULT_LORA_NSFW_FILTER
  const activeTypeSearchFallbackTerm =
    library.contentType !== 'all'
      ? getLoraContentTypeDefinition(library.contentType).searchFallbackTerm
      : null
  // 历史只记「真的搜过的词」，所以记在提交这个事件上（⛔ 半截词进历史）。
  const { remember: rememberSearch } = searchHistory

  const handleTypeSearchFallback = useCallback(() => {
    if (!activeTypeSearchFallbackTerm) return
    library.setSearch(activeTypeSearchFallbackTerm)
    library.commitSearchTerm(activeTypeSearchFallbackTerm)
    rememberSearch(activeTypeSearchFallbackTerm)
    library.setContentType(DEFAULT_LORA_CONTENT_TYPE)
  }, [activeTypeSearchFallbackTerm, library, rememberSearch])

  // 输入框里的字 ≠ 正在搜的词 = 还有一次没提交的检索：放大镜变黑，把「回车才
  // 生效」变成看得见的状态而不是要用户猜。
  const hasPendingSearch =
    library.search.trim() !== library.debouncedSearch.trim()

  const handleSearchSubmit = useCallback(() => {
    library.submitSearch()
    rememberSearch(library.search)
  }, [library, rememberSearch])

  // 框里还有没提交的字时 `refresh` 不动：重试就按框里那个词搜。
  const handleRetry = useCallback(() => {
    if (hasPendingSearch) handleSearchSubmit()
    else void library.refresh()
  }, [handleSearchSubmit, hasPendingSearch, library])

  const handleHistoryPick = useCallback(
    (term: string) => {
      library.setSearch(term)
      // 点历史项等于「我就要搜这个」——立刻提交，不用再按一次回车。
      library.commitSearchTerm(term)
      // 重记一次把它顶到历史最前面。
      rememberSearch(term)
    },
    [library, rememberSearch],
  )

  const typeOptions = useMemo(
    () =>
      LORA_CONTENT_TYPE_VALUES_BY_SOURCE[LORA_LIBRARY_SOURCES.CIVITAI].map(
        (value) => ({
          value,
          label: t(LORA_CONTENT_TYPE_LABEL_KEYS[value]),
        }),
      ),
    [t],
  )
  const familyOptions = useMemo(
    () =>
      LORA_LIBRARY_FAMILY_VALUES_BY_SOURCE[LORA_LIBRARY_SOURCES.CIVITAI].map(
        (value) => ({
          value,
          label: t(LORA_LIBRARY_FAMILY_LABEL_KEYS[value]),
        }),
      ),
    [t],
  )

  // 移动端 chip 行 / 筛选 sheet 的选项集（与桌面下拉、顶栏 Select 同一批值域，
  // 只是换了呈现）。
  const sortOptions = useMemo(
    () =>
      CIVITAI_LORA_SORT_OPTIONS.map((option) => ({
        value: option.value as string,
        label: t(option.labelKey),
      })),
    [t],
  )
  const nsfwOptions = useMemo(
    () =>
      LORA_NSFW_FILTER_VALUES.map((value) => ({
        value,
        label: t(NSFW_FILTER_LABEL_KEYS[value]),
      })),
    [t],
  )
  // chip 上的 ●N 只数「筛选」sheet 里那三个缩小结果集的维度（类型/底模/安全）——
  // 排序不缩小结果集，搜索有自己的输入框，都不进这个数。
  const activeFilterCount =
    (library.contentType !== DEFAULT_LORA_CONTENT_TYPE ? 1 : 0) +
    (library.baseModel !== 'all' ? 1 : 0) +
    (library.nsfwFilter !== DEFAULT_LORA_NSFW_FILTER ? 1 : 0)

  // 展开详情的样例带：优先逐图配方（带完整 recipe，R2 modal 用），其次纯
  // 预览兜底图，最后 item 自带的 previewImageUrls。
  const sampleImages = useMemo<LoraLibrarySampleImage[]>(() => {
    const label = (idx: number) => t('sampleImageAlt', { n: idx + 1 })
    if (minedPrompts.recipes.length > 0) {
      return minedPrompts.recipes.map((recipe, idx) => ({
        url: recipe.imageUrl,
        label: label(idx),
      }))
    }
    if (minedPrompts.previewImages.length > 0) {
      return minedPrompts.previewImages.map((preview, idx) => ({
        url: preview.imageUrl,
        label: label(idx),
      }))
    }
    return (library.selectedItem?.previewImageUrls ?? []).map((url, idx) => ({
      url,
      label: label(idx),
    }))
  }, [
    minedPrompts.recipes,
    minedPrompts.previewImages,
    library.selectedItem,
    t,
  ])

  const handleSampleClick = useCallback(
    (index: number) => {
      // R2：有逐图配方时，样例点击打开共享来源配方 modal（左大图 + 右侧
      // 参数库，可 prev/next）。无配方（纯预览兜底图）时退回封面大图预览。
      if (minedPrompts.recipes.length > 0) {
        setRecipeModalIndex(index)
        return
      }
      if (!sampleImages[index]) return
      setCoverPreview({
        urls: sampleImages.map((image) =>
          civitaiDisplayImageUrl(image.url, LORA_DETAIL_IMAGE_WIDTH),
        ),
        index,
        name: library.selectedItem?.name ?? '',
      })
    },
    [minedPrompts.recipes, sampleImages, library.selectedItem],
  )

  // ⚠ 用 `find` 而不是 `library.selectedItem`：hook 里那个带「回落到第一项」的
  // 兜底，列表一变（换排序/翻页/重拉）抽屉就会静默换成另一个 LoRA 的详情。
  const drawerItem =
    library.items.find((item) => item.id === expandedItemId) ?? null
  // 助手认得出「这把」（库开着时报给它，`use-library-view`）。
  useReportLibraryItem(
    drawerItem ? { kind: 'lora', name: drawerItem.name } : null,
  )

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4">
      {/* 类型 / 底模 / 安全 / 来源 / 排序收成一行药丸 + 底部 sheet：375 上原来这些要
          256px 头部，只剩 2 张卡看得全（owner 2026-09-03）。 */}
      <LoraLibraryMobileFilters
        source={source}
        onSourceChange={onSourceChange}
        sortValue={library.sort}
        sortOptions={sortOptions}
        onSortChange={handleSortChange}
        contentType={library.contentType}
        typeOptions={typeOptions}
        onContentTypeChange={library.setContentType}
        familySlug={civitaiBaseModelToFamilySlug(library.baseModel)}
        familyOptions={familyOptions}
        onFamilyChange={(slug) =>
          handleBaseModelChange(familySlugToCivitaiBaseModel(slug))
        }
        nsfwFilter={library.nsfwFilter}
        nsfwOptions={nsfwOptions}
        onNsfwFilterChange={library.setNsfwFilter}
        total={library.total}
        totalCapped={library.totalCapped}
        activeFilterCount={activeFilterCount}
        onClearFilters={handleClearFilters}
        onRefresh={handleRetry}
      />

      <div
        className={cn(
          'min-h-0 flex-1 overflow-y-auto overscroll-contain transition-opacity duration-base ease-standard',
          library.isRevalidating && library.items.length > 0 && 'opacity-42',
        )}
        aria-busy={library.isRevalidating}
      >
        {library.isLoading ? (
          <LibraryTileSkeletonGrid />
        ) : library.error ? (
          // 翻到的那一页没拿到也走这里：⛔ 留着上一页的卡冒充这一页（下面照样能翻回去）。
          <PageLoadError
            title={t('communityLoadFailed')}
            onRetry={handleRetry}
            retrying={library.isRevalidating}
          />
        ) : library.items.length === 0 && isTypeOnlyFilter ? (
          <LoraLibraryTypeEmptyState
            onSearchFallback={handleTypeSearchFallback}
            onClearType={handleClearFilters}
          />
        ) : library.items.length === 0 ? (
          <LibraryNoResults
            query={library.debouncedSearch}
            onClearSearch={() => library.setSearch('')}
            onClearFilters={
              activeFilterCount > 0 ? handleClearFilters : undefined
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            <LibraryGrid>
              {library.items.map((item) => (
                <LoraLibraryTile
                  key={item.id}
                  {...civitaiTileFacts(item)}
                  coverVideoActive={drawerItem === null}
                  mounted={stack.items.some(
                    (entry) => entry.asset.id === item.id,
                  )}
                  onOpen={() => handleOpenItem(item)}
                  onMount={() => void mountItem(item)}
                  onUnmount={() => stack.remove(item.id)}
                  favorite={{
                    saved: isFavorited(item.loraUrl),
                    onToggle: () => void handleFavoriteToggle(item),
                  }}
                />
              ))}
            </LibraryGrid>
            {library.contentType !== 'all' &&
            library.items.length <= 5 &&
            activeTypeSearchFallbackTerm ? (
              <LoraLibraryTypeSparseCard
                source={LORA_LIBRARY_SOURCES.CIVITAI}
                searchFallbackTerm={activeTypeSearchFallbackTerm}
                onSearchFallback={handleTypeSearchFallback}
              />
            ) : null}
          </div>
        )}
      </div>

      <LoraLibraryPagination
        page={library.page}
        total={library.total}
        totalCapped={library.totalCapped}
        hasNextPage={library.hasNextPage}
        isBusy={library.isRevalidating}
        onPreviousPage={library.previousPage}
        onNextPage={library.nextPage}
      />

      {/* 搜索框：portal 进 LoraWorkbench 卡内那一格（换来源时这一格不闪）。 */}
      {searchSlotNode
        ? createPortal(
            <LoraLibrarySearchBox
              value={library.search}
              onChange={library.setSearch}
              onSubmit={handleSearchSubmit}
              onPickHistory={handleHistoryPick}
              history={searchHistory.history}
              onClearHistory={searchHistory.clear}
              pending={hasPendingSearch}
              searching={
                library.debouncedSearch !== '' && library.isRevalidating
              }
              placeholder={t('communitySearch')}
            />,
            searchSlotNode,
          )
        : null}

      <LoraLibraryDetailDrawer
        open={drawerItem !== null}
        onOpenChange={(open) => {
          if (!open) setExpandedItemId(null)
        }}
        title={drawerItem?.name ?? ''}
      >
        {drawerItem ? (
          <LoraLibraryRowDetail
            source="civitai"
            item={drawerItem}
            isFavorited={isFavorited(drawerItem.loraUrl)}
            onUse={(target) => void handleUse(target)}
            onFavorite={handleFavoriteToggle}
            sampleImages={sampleImages}
            onSampleClick={handleSampleClick}
            onPreviewCover={(target) => {
              // ⚠ 放大预览也走宽度档，不用 coverImageUrlOriginal。
              // `original=true` 是唯一走 blobs-b2 原始 blob 的形态，1–8 MB
              // 且 content-type 不可靠；1024 已经盖住弹窗最大展示尺寸。
              const fullUrl =
                target.coverImageUrl ?? target.coverImageUrlOriginal
              if (fullUrl) {
                const coverUrl = civitaiDisplayImageUrl(
                  fullUrl,
                  LORA_DETAIL_IMAGE_WIDTH,
                )
                setCoverPreview({
                  urls: [
                    ...new Set([
                      coverUrl,
                      ...sampleImages.map((image) =>
                        civitaiDisplayImageUrl(
                          image.url,
                          LORA_DETAIL_IMAGE_WIDTH,
                        ),
                      ),
                    ]),
                  ],
                  index: 0,
                  name: target.name,
                })
              }
            }}
          />
        ) : null}
      </LoraLibraryDetailDrawer>

      <ImagePreviewDialog
        images={(coverPreview?.urls ?? []).map((url) => ({
          url,
          alt: coverPreview?.name ?? '',
        }))}
        openIndex={coverPreview?.index ?? null}
        onClose={() => setCoverPreview(null)}
        navigation={{
          previousLabel: t('coverPreviewPrevious'),
          nextLabel: t('coverPreviewNext'),
        }}
      />

      {/* R2 共享来源配方 modal（Library variant：查看 + 复制 + 打开来源，
          不承担「做同款」）。 */}
      <LoraSourceRecipeModal
        open={recipeModalIndex !== null}
        onOpenChange={(open) => {
          if (!open) setRecipeModalIndex(null)
        }}
        recipes={minedPrompts.recipes}
        index={recipeModalIndex ?? 0}
        onIndexChange={setRecipeModalIndex}
        variant="library"
        assetName={library.selectedItem?.name ?? ''}
        baseModelFamily={library.selectedItem?.baseModelFamily ?? ''}
        sourceUrl={library.selectedItem?.modelPageUrl ?? ''}
        tags={library.selectedItem?.tags}
      />
    </section>
  )
}
