'use client'

import { useCallback, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  DEFAULT_LORA_CONTENT_TYPE,
  HUGGINGFACE_LORA_SORT_OPTIONS,
  LORA_CONTENT_TYPE_VALUES_BY_SOURCE,
  LORA_LIBRARY_FAMILY_VALUES_BY_SOURCE,
  LORA_LIBRARY_SOURCES,
  LORA_TOAST_DURATION_MS,
  LORA_WORKBENCH_SEARCH_PARAM,
  LORA_WORKBENCH_SECTIONS,
  familySlugToHuggingFaceFamily,
  getLoraContentTypeDefinition,
  huggingFaceFamilyToFamilySlug,
  isHuggingFaceLoraSort,
  type LoraLibrarySource,
} from '@/constants/lora'
import { getCompatibleBases } from '@/features/lora/constants/lora-base-models'
import { ROUTES } from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { useHuggingFaceLoraLibraryWithUrl } from '@/features/lora/hooks/use-huggingface-lora-library-url'
import { buildHuggingFaceFavoriteRequest } from '@/features/lora/lib/lora-source-snapshot'
import { cn } from '@/lib/utils'
import type {
  FavoriteLoraRequest,
  HuggingFaceLoraFile,
  HuggingFaceLoraSearchItem,
  LoraAssetRecord,
} from '@/types'
import {
  LibraryGrid,
  LibraryNoResults,
  LibraryTileSkeletonGrid,
} from '@/components/ui/library-kit'
import { SearchField } from '@/components/ui/search-field'
import { ImagePreviewDialog } from '@/components/business/ImagePreviewDialog'
import { PageLoadError } from '@/components/business/PageLoadError'
import { HuggingFaceTile } from './LoraHuggingFaceBrowse'
import { LoraLibraryDetailDrawer } from './LoraLibraryDetailDrawer'
import { LoraLibraryMobileFilters } from './LoraLibraryMobileFilters'
import { LoraLibraryPagination } from './LoraLibraryPagination'
import { LoraLibraryRowDetail } from './LoraLibraryRowDetail'
import {
  LoraLibraryTypeEmptyState,
  LoraLibraryTypeSparseCard,
} from './LoraLibraryTypeStates'
import {
  LORA_CONTENT_TYPE_LABEL_KEYS,
  LORA_LIBRARY_FAMILY_LABEL_KEYS,
} from './lora-library-filter-labels'

interface HuggingFaceLoraLibraryProps {
  onImport: (input: FavoriteLoraRequest) => Promise<LoraAssetRecord | null>
  onUnfavoriteByUrl: (loraUrl: string) => Promise<boolean>
  isFavorited: (loraUrl: string) => boolean
  /** 手机：搜索框 portal 进 LoraWorkbench 卡内那一格。HF 无分级数据，不渲染 NSFW。 */
  searchSlotNode: HTMLDivElement | null
  /** 源切换在筛选 sheet 的「来源」分区。 */
  source: LoraLibrarySource
  onSourceChange: (value: LoraLibrarySource) => void
}

/**
 * 手机（<768）的 Hugging Face 库：封面网格 + 底部详情抽屉 + 翻页（lora-library.md §8）。
 * 桌面是库 B（`LoraHuggingFaceBrowse`），不走这里。
 */
export function HuggingFaceLoraLibrary({
  onImport,
  onUnfavoriteByUrl,
  isFavorited,
  searchSlotNode,
  source,
  onSourceChange,
}: HuggingFaceLoraLibraryProps) {
  const t = useTranslations('LoraWorkbench')
  const tFeedback = useTranslations('Feedback')
  const router = useRouter()
  const stack = useActiveLoraStack()
  const library = useHuggingFaceLoraLibraryWithUrl()

  const [selectedItem, setSelectedItem] =
    useState<HuggingFaceLoraSearchItem | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [coverPreview, setCoverPreview] = useState<{
    url: string
    name: string
  } | null>(null)

  const handleOpenItem = useCallback((item: HuggingFaceLoraSearchItem) => {
    setSelectedItem(item)
    setDetailOpen(true)
  }, [])

  /**
   * 导入载荷（含出处快照，策略 C）。
   *
   * ⚠ 这个 pane 有**两个**导入点：「使用此 LoRA」与详情里的「收藏」。只接一个的
   * 下场是同一把 LoRA 从两个按钮进来，一行有作者/许可/commit、另一行全空 ——
   * 而两行看起来完全一样。所以载荷在这里拼一次，两个 handler 都用它。
   * 构造走 `features/lora/lib/lora-source-snapshot`（与库 modal / 助手推荐卡同一份）。
   */
  const buildImportPayload = useCallback(
    (
      item: HuggingFaceLoraSearchItem,
      file: HuggingFaceLoraFile,
    ): FavoriteLoraRequest =>
      // 抓取时刻 = 这批结果回来的那一刻，不是点击时刻。
      buildHuggingFaceFavoriteRequest({
        item,
        file,
        retrievedAt: library.retrievedAt,
      }),
    [library.retrievedAt],
  )

  /** 挂上这一个文件：家族可生成时 import（幂等）+ 挂载栈 push；不可生成时去 HF repo，返回 `null`。 */
  const mountFile = useCallback(
    async (item: HuggingFaceLoraSearchItem, file: HuggingFaceLoraFile) => {
      if (
        !getCompatibleBases(file.baseModelFamily).some((base) => base.available)
      ) {
        window.open(item.modelPageUrl, '_blank', 'noopener,noreferrer')
        toast.info(t('huggingFaceUseRedirect', { name: item.name }), {
          duration: LORA_TOAST_DURATION_MS,
        })
        return null
      }
      const record = await onImport(buildImportPayload(item, file))
      if (!record) return null
      const fresh = !stack.items.some((entry) => entry.asset.id === record.id)
      stack.push(record)
      return { record, fresh }
    },
    [buildImportPayload, onImport, stack, t],
  )
  /** 图上那颗「＋ 挂上」留在原地；详情里的「使用此 LoRA」才跳去生成，与 Civitai 对齐。 */
  const handleUse = useCallback(
    async (item: HuggingFaceLoraSearchItem, file: HuggingFaceLoraFile) => {
      const mounted = await mountFile(item, file)
      if (!mounted) return
      const { record, fresh } = mounted
      // 键随页面一起走了（跳去生成台），结果放进底部黑条（ui-defaults §7.1）；
      // 这一下新挂上的带一个「撤销」。
      toast.success(t('addedToStack', { name: record.name }), {
        duration: LORA_TOAST_DURATION_MS,
        ...(fresh
          ? {
              action: {
                label: tFeedback('undo'),
                onClick: () => stack.remove(record.id),
              },
            }
          : {}),
      })
      router.push(
        `${ROUTES.STUDIO_LORA}?${LORA_WORKBENCH_SEARCH_PARAM}=${LORA_WORKBENCH_SECTIONS.GENERATE}`,
      )
    },
    [mountFile, router, stack, t, tFeedback],
  )

  const mountedEntriesOf = (item: HuggingFaceLoraSearchItem) =>
    stack.items.filter((entry) =>
      item.files.some((file) => file.downloadUrl === entry.asset.loraUrl),
    )

  // 拍板②：HF 的「导入」语义统一为「收藏」，落 LoraAssetRecord 的实现不变
  // （onImport 幂等——已收藏文件直接返回既有记录）。
  const handleFavorite = useCallback(
    (item: HuggingFaceLoraSearchItem, file: HuggingFaceLoraFile) => {
      void onImport(buildImportPayload(item, file))
    },
    [buildImportPayload, onImport],
  )

  const handleUnfavorite = useCallback(
    (file: HuggingFaceLoraFile) => {
      void onUnfavoriteByUrl(file.downloadUrl)
    },
    [onUnfavoriteByUrl],
  )

  // 只清筛选，⛔ 顺手清掉正在搜的词（那是另一颗「清除搜索」）。
  const handleClearFilters = () => {
    library.setBaseModelFamily('all')
    library.setContentType(DEFAULT_LORA_CONTENT_TYPE)
  }
  const isTypeOnlyFilter =
    library.contentType !== 'all' &&
    library.baseModelFamily === 'all' &&
    library.debouncedSearch === ''
  const activeTypeSearchFallbackTerm =
    library.contentType !== 'all'
      ? getLoraContentTypeDefinition(library.contentType).searchFallbackTerm
      : null
  const handleTypeSearchFallback = () => {
    if (!activeTypeSearchFallbackTerm) return
    library.setSearch(activeTypeSearchFallbackTerm)
    library.setContentType(DEFAULT_LORA_CONTENT_TYPE)
  }

  const typeOptions = useMemo(
    () =>
      LORA_CONTENT_TYPE_VALUES_BY_SOURCE[LORA_LIBRARY_SOURCES.HUGGINGFACE].map(
        (value) => ({
          value,
          label: t(LORA_CONTENT_TYPE_LABEL_KEYS[value]),
        }),
      ),
    [t],
  )
  const familyOptions = useMemo(
    () =>
      LORA_LIBRARY_FAMILY_VALUES_BY_SOURCE[
        LORA_LIBRARY_SOURCES.HUGGINGFACE
      ].map((value) => ({
        value,
        label: t(LORA_LIBRARY_FAMILY_LABEL_KEYS[value]),
      })),
    [t],
  )
  const sortOptions = useMemo(
    () =>
      HUGGINGFACE_LORA_SORT_OPTIONS.map((option) => ({
        value: option.value as string,
        label: t(option.labelKey),
      })),
    [t],
  )
  // HF 没有分级数据，「安全」维度不参与计数（sheet 里也不渲染那一节）。
  const activeFilterCount =
    (library.contentType !== DEFAULT_LORA_CONTENT_TYPE ? 1 : 0) +
    (library.baseModelFamily !== 'all' ? 1 : 0)

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4">
      {/* 来源/排序/类型/底模/刷新收成一行药丸 + 底部 sheet（与 Civitai pane 同一
          组件，只是没有「安全」分区）。 */}
      <LoraLibraryMobileFilters
        source={source}
        onSourceChange={onSourceChange}
        sortValue={library.sort}
        sortOptions={sortOptions}
        onSortChange={(value) => {
          if (isHuggingFaceLoraSort(value)) library.setSort(value)
        }}
        contentType={library.contentType}
        typeOptions={typeOptions}
        onContentTypeChange={library.setContentType}
        familySlug={huggingFaceFamilyToFamilySlug(library.baseModelFamily)}
        familyOptions={familyOptions}
        onFamilyChange={(slug) =>
          library.setBaseModelFamily(familySlugToHuggingFaceFamily(slug))
        }
        nsfwFilter={null}
        nsfwOptions={[]}
        onNsfwFilterChange={() => {}}
        total={library.total}
        activeFilterCount={activeFilterCount}
        onClearFilters={handleClearFilters}
        onRefresh={() => void library.refresh()}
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
          // 失败时只说失败：⛔ 同时摆「没找到」或上一次的卡。
          <PageLoadError
            title={t('huggingFaceLoadFailed')}
            onRetry={() => void library.refresh()}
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
                <HuggingFaceTile
                  key={item.repoId}
                  repo={item}
                  mounted={mountedEntriesOf(item).length > 0}
                  onOpen={() => handleOpenItem(item)}
                  // 好几个权重文件：开详情自己选，⛔ 替用户挑第一个。
                  onMount={() => {
                    const [only, ...rest] = item.files
                    if (only && rest.length === 0) void mountFile(item, only)
                    else handleOpenItem(item)
                  }}
                  onUnmount={() => {
                    for (const entry of mountedEntriesOf(item))
                      stack.remove(entry.asset.id)
                  }}
                />
              ))}
            </LibraryGrid>
            {library.contentType !== 'all' &&
            library.items.length <= 5 &&
            activeTypeSearchFallbackTerm ? (
              <LoraLibraryTypeSparseCard
                source={LORA_LIBRARY_SOURCES.HUGGINGFACE}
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
        hasNextPage={library.hasNextPage}
        isBusy={library.isRevalidating}
        onPreviousPage={library.previousPage}
        onNextPage={library.nextPage}
      />

      {/* 搜索框：portal 进 LoraWorkbench 卡内那一格。 */}
      {searchSlotNode
        ? createPortal(
            <SearchField
              value={library.search}
              onChange={library.setSearch}
              label={t('huggingFaceSearchPlaceholder')}
              placeholder={t('huggingFaceSearchPlaceholder')}
            />,
            searchSlotNode,
          )
        : null}

      <LoraLibraryDetailDrawer
        open={detailOpen && selectedItem !== null}
        onOpenChange={(open) => {
          if (!open) setDetailOpen(false)
        }}
        title={selectedItem?.name ?? ''}
      >
        {selectedItem ? (
          <LoraLibraryRowDetail
            source="huggingface"
            item={selectedItem}
            isFavorited={isFavorited}
            onUse={handleUse}
            onFavorite={handleFavorite}
            onUnfavorite={handleUnfavorite}
            onPreviewCover={(target) => {
              if (target.coverImageUrl) {
                setCoverPreview({
                  url: target.coverImageUrl,
                  name: target.name,
                })
              }
            }}
          />
        ) : null}
      </LoraLibraryDetailDrawer>

      <ImagePreviewDialog
        images={
          coverPreview
            ? [{ url: coverPreview.url, alt: coverPreview.name }]
            : []
        }
        openIndex={coverPreview ? 0 : null}
        onClose={() => setCoverPreview(null)}
      />
    </section>
  )
}
