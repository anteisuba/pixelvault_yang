'use client'

import { useCallback, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Trash2, Upload } from '@/components/icons'
import {
  DEFAULT_LORA_NSFW_FILTER,
  LORA_LIBRARY_NSFW_STORAGE_KEY,
  LORA_SAMPLE_THUMBNAIL_WIDTH,
  LORA_TOAST_DURATION_MS,
  isCivitaiBaseModelGeneratable,
  isLoraNsfwFilter,
} from '@/constants/lora'
import {
  useSendRecipeToLoraBench,
  useSendToLoraBench,
} from '@/contexts/studio-library-pick'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { useCivitaiDownloadGate } from '@/features/lora/hooks/use-civitai-download-gate'
import { useHandMentionToAssistant } from '@/features/assistant/hooks'
import { useLocalPreference } from '@/hooks/use-local-preference'
import { useBackToClose } from '@/hooks/use-back-to-close'
import { useReportLibraryItem } from '@/hooks/use-library-view'
import { useSearchExpansion } from '@/hooks/use-search-expansion'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { characterLorasToMount } from '@/features/lora/lib/character-lora-mount'
import { assetToLibraryItem } from '@/features/lora/lib/lora-asset-library-item'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import { buildLibraryFavoriteRequest } from '@/features/lora/lib/lora-source-snapshot'
import { withWordMatches } from '@/lib/search-words'
import { cn } from '@/lib/utils'
import type {
  CharacterLoraGroup,
  CivitaiImageRecipe,
  CivitaiLoraLibraryItem,
  CivitaiRecipeExtraLora,
  LoraAssetRecord,
} from '@/types'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import {
  LibraryGrid,
  LibraryNewTile,
  LibraryNoResults,
  LibraryTileSkeletonGrid,
  LibraryToolbar,
} from '@/components/ui/library-kit'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { FeedTail } from '@/components/business/FeedTail'
import { PageLoadError } from '@/components/business/PageLoadError'

import { FAMILY_LABEL_KEYS } from '../LoraMountPills'
import { LocalLoraUploadDialog } from './LocalLoraUploadDialog'
import {
  LoraLibraryDetailPage,
  type LoraLibraryDetailMenuItem,
} from './LoraLibraryDetailPage'
import { useLoraLibraryScope } from './lora-library-scope-context'
import { LoraLibraryFilterCombobox } from './LoraLibraryFilterCombobox'
import { LoraLibraryTile, loraMention } from './LoraLibraryTile'
import { useLoraPickSelection } from './lora-pick-selection'

/** 左栏「收藏 / 自训 / 角色」三行各开一格（ui-spec §9，样件 E S19）。 */
export type FavoritesSection = 'favorites' | 'trained' | 'characters'

const ALL_CHARACTERS = '\u0000all'
type FavoritesSort = 'newest' | 'oldest' | 'nameAsc'

const SORT_LABEL_KEYS: Record<FavoritesSort, string> = {
  newest: 'myLorasSortNewest',
  oldest: 'myLorasSortOldest',
  nameAsc: 'myLorasSortNameAsc',
}

interface LoraFavoritesBrowseProps {
  section: FavoritesSection
  /** 角色收的 LoRA（「角色」那一格用）。 */
  characterGroups?: readonly CharacterLoraGroup[]
  trained: readonly LoraAssetRecord[]
  favorites: readonly LoraAssetRecord[]
  isLoading: boolean
  error: string | null
  onRefresh: () => Promise<void>
  onUnfavoriteByUrl: (loraUrl: string) => Promise<boolean>
  onFavoriteCivitai: (
    item: CivitaiLoraLibraryItem,
  ) => Promise<LoraAssetRecord | null>
  onDelete: (assetId: string) => Promise<boolean>
  onVisibilityChange: (assetId: string, isPublic: boolean) => Promise<boolean>
  isFavorited: (loraUrl: string) => boolean
  onGoLibrary: () => void
  onGoTrain: () => void
  /** 本地上传 .safetensors 完成后即时写进本地列表缓存（不必等二次刷新）。 */
  onRegisterUploaded?: (asset: LoraAssetRecord) => void
  /** 内嵌在 LoRA 台且台上有挂载时，默认预筛到底模家族；收藏里没有该家族则自动回落全部。 */
  initialFamily?: string
}

/**
 * 库 B 的「收藏」（lora-library.md §6）：与库同一副外壳 —— 一行（搜索 · 收藏 N /
 * 自训 N · 底模 · 排序）→ 数量 → 网格（名字下面写触发词）→ 到底；点卡升起同一个
 * 详情页，挂载留在原地。
 *
 * ⚠ 全在本机筛：收藏与自训一次就取齐了，⛔ 为搜索再打服务端。
 * ⚠ 详情页按来源取样例：Civitai 取回版本与逐图配方，Hugging Face 取 README 里的图，
 *   自训的只有它自带的预览图；自训的 ⋯ 里多「设为公开 / 私有」与「删除」（删除要再
 *   确认一次）。
 */
export function LoraFavoritesBrowse({
  section,
  characterGroups = [],
  trained,
  favorites,
  isLoading,
  error,
  onRefresh,
  onUnfavoriteByUrl,
  onFavoriteCivitai,
  onDelete,
  onVisibilityChange,
  isFavorited,
  onGoLibrary,
  onGoTrain,
  onRegisterUploaded,
  initialFamily,
}: LoraFavoritesBrowseProps) {
  const t = useTranslations('LoraWorkbench')
  const tb = useTranslations('LoraWorkbench.browse')
  const hand = useHandMentionToAssistant()
  const stack = useActiveLoraStack()
  const sendToBench = useSendToLoraBench()
  const sendRecipe = useSendRecipeToLoraBench()
  const { ensureMountable } = useCivitaiDownloadGate()
  const [storedNsfwFilter] = useLocalPreference(LORA_LIBRARY_NSFW_STORAGE_KEY)
  const nsfwFilter =
    storedNsfwFilter && isLoraNsfwFilter(storedNsfwFilter)
      ? storedNsfwFilter
      : DEFAULT_LORA_NSFW_FILTER

  const [characterId, setCharacterId] = useState(ALL_CHARACTERS)
  const [query, setQuery] = useState('')
  // 训练入口 = 「自训」那一栏第一格虚线「训练新 LoRA」（ui-spec ㊲，owner 10-25）；挑选框里只管挑，不给。
  const picking = useLoraPickSelection() !== null
  const showTrainTile = section === 'trained' && !picking
  const [family, setFamily] = useState(initialFamily || 'all')
  const [sort, setSort] = useState<FavoritesSort>('newest')
  const [openAsset, setOpenAsset] = useState<LoraAssetRecord | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<LoraAssetRecord | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [mountingId, setMountingId] = useState<string | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)

  /**
   * 「角色」格点她的一枚 → 连同这套造型的、她通用的一起挂（与手机端同一条
   * `characterLorasToMount`）。选了某位角色就按她；「全部角色」下只有一位收了它才按那位，
   * 好几位共收的认不出是谁 → 只挂点的那一枚。
   */
  const characterMountList = useCallback(
    (asset: LoraAssetRecord): LoraAssetRecord[] => {
      if (section !== 'characters') return [asset]
      const owners = characterGroups.filter((group) =>
        group.loras.some((lora) => lora.id === asset.id),
      )
      const group =
        owners.find((item) => item.characterCardId === characterId) ??
        (owners.length === 1 ? owners[0] : undefined)
      const picked = group?.loras.find((lora) => lora.id === asset.id)
      return group && picked ? characterLorasToMount(group, picked) : [asset]
    },
    [characterGroups, characterId, section],
  )

  const activeCharacterId = characterGroups.some(
    (group) => group.characterCardId === characterId,
  )
    ? characterId
    : ALL_CHARACTERS
  // 角色那一格：同一把 LoRA 收进了好几个角色只算一张。
  const characterLoras = useMemo(() => {
    const seen = new Set<string>()
    const out: LoraAssetRecord[] = []
    for (const group of characterGroups) {
      if (
        activeCharacterId !== ALL_CHARACTERS &&
        group.characterCardId !== activeCharacterId
      )
        continue
      for (const lora of group.loras) {
        if (seen.has(lora.loraUrl)) continue
        seen.add(lora.loraUrl)
        out.push(lora)
      }
    }
    return out
  }, [activeCharacterId, characterGroups])
  const source =
    section === 'trained'
      ? trained
      : section === 'characters'
        ? characterLoras
        : favorites
  const families = useMemo(
    () =>
      [...new Set(source.map((asset) => asset.baseModelFamily))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [source],
  )
  // 换了一格（收藏 ↔ 自训）底模可能不在这一格里：落回「全部」。
  const activeFamily = families.includes(family) ? family : 'all'
  const trimmedQuery = query.trim().toLowerCase()
  // 字面没对上的，把搜索词翻成标签（水彩 → watercolor）再整词对名字和触发词，接在后面。
  const expansion = useSearchExpansion(query)
  const shown = useMemo(() => {
    const pool = source
      .filter(
        (asset) =>
          activeFamily === 'all' || asset.baseModelFamily === activeFamily,
      )
      .sort((a, b) => {
        if (sort === 'nameAsc') return a.name.localeCompare(b.name)
        const diff =
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        return sort === 'oldest' ? diff : -diff
      })
    if (!trimmedQuery) return pool
    const literal = pool.filter(
      (asset) =>
        asset.name.toLowerCase().includes(trimmedQuery) ||
        asset.triggerWord.toLowerCase().includes(trimmedQuery),
    )
    return withWordMatches(pool, literal, expansion, (asset) => [
      asset.name,
      asset.triggerWord,
    ])
  }, [activeFamily, expansion, sort, source, trimmedQuery])

  // 连版本号一起认：收藏记录与详情页取回的版本条目是同一把，但 id / 链接写法不同。
  /** 已挂着的那一条在栈里的 id（台认领按它找）；没挂 = `null`。 */
  const mountedIdOf = useCallback(
    (target: { id: string; loraUrl: string; modelVersionId?: number }) =>
      stack.items.find(
        (entry) =>
          entry.asset.id === target.id ||
          entry.asset.loraUrl === target.loraUrl ||
          (!!target.modelVersionId &&
            entry.asset.modelVersionId === target.modelVersionId),
      )?.asset.id ?? null,
    [stack.items],
  )
  const isMounted = useCallback(
    (target: { id: string; loraUrl: string; modelVersionId?: number }) =>
      mountedIdOf(target) !== null,
    [mountedIdOf],
  )
  const favoriteFor = useCallback(
    (item: CivitaiLoraLibraryItem) =>
      favorites.find(
        (asset) =>
          asset.loraUrl === item.loraUrl ||
          (item.modelVersionId > 0 &&
            asset.modelVersionId === item.modelVersionId),
      ) ?? null,
    [favorites],
  )
  /** 挂上收藏（或切到的版本）并返回栈内挂载结果，供「挂载」和「用这张的配方」共用。 */
  const mountOnly = useCallback(
    async (
      asset: LoraAssetRecord,
      target?: CivitaiLoraLibraryItem,
    ): Promise<{
      assetId: string
      newlyMounted: boolean
      asset: LoraAssetRecord
    } | null> => {
      const version =
        target && target.modelVersionId !== asset.modelVersionId ? target : null
      if (!version) {
        const already = mountedIdOf(asset)
        for (const item of characterMountList(asset)) {
          if (!isMounted(item)) stack.push(item)
        }
        return {
          assetId: already ?? asset.id,
          newlyMounted: already === null,
          asset,
        }
      }
      const already = mountedIdOf(version)
      if (already) {
        return { assetId: already, newlyMounted: false, asset: version }
      }
      if (!(await ensureMountable(version))) return null
      if (!isCivitaiBaseModelGeneratable(version.baseModelFamily)) {
        window.open(version.modelPageUrl, '_blank', 'noopener,noreferrer')
        toast.info(t('externalUseRedirect', { name: version.name }), {
          duration: LORA_TOAST_DURATION_MS,
        })
        return null
      }
      stack.push(version)
      return { assetId: version.id, newlyMounted: true, asset: version }
    },
    [characterMountList, ensureMountable, isMounted, mountedIdOf, stack, t],
  )
  const unmountTarget = useCallback(
    (target: { id: string; loraUrl: string; modelVersionId?: number }) => {
      const id = mountedIdOf(target)
      if (id) stack.remove(id)
    },
    [mountedIdOf, stack],
  )
  // 挂收藏记录本身；详情页里切到了另一版（Civitai 条目）就过一遍下载闸再挂那一版。
  const mount = useCallback(
    async (asset: LoraAssetRecord, target?: CivitaiLoraLibraryItem) => {
      if (mountingId) return
      const version =
        target && target.modelVersionId !== asset.modelVersionId ? target : null
      if (version) setMountingId(version.id)
      try {
        const mounted = await mountOnly(asset, target)
        if (mounted) sendToBench?.(mounted)
      } finally {
        if (version) setMountingId(null)
      }
    },
    [mountOnly, mountingId, sendToBench],
  )
  /** 「用这张的配方」：挂上这一把，带着配方去 LoRA 台做同款。 */
  const handleUseRecipe = useCallback(
    async (
      asset: LoraAssetRecord,
      target: CivitaiLoraLibraryItem,
      recipe: CivitaiImageRecipe,
      includeSeed: boolean,
      extraLoras: readonly CivitaiRecipeExtraLora[],
    ) => {
      if (mountingId || !sendRecipe) return
      setMountingId(target.id)
      try {
        const mounted = await mountOnly(asset, target)
        if (mounted) {
          sendRecipe({
            ...mounted,
            recipe: { recipe, includeSeed, extraLoras },
          })
        }
      } finally {
        setMountingId(null)
      }
    },
    [mountOnly, mountingId, sendRecipe],
  )

  // 格子上的书签：收着就取消（按记录自己的链接），角色里没收藏的那把就收进来。
  const toggleFavorite = useCallback(
    async (asset: LoraAssetRecord) => {
      if (isFavorited(asset.loraUrl)) {
        await onUnfavoriteByUrl(asset.loraUrl)
        return
      }
      if (asset.modelId) await onFavoriteCivitai(assetToLibraryItem(asset))
    },
    [isFavorited, onFavoriteCivitai, onUnfavoriteByUrl],
  )

  const familyOptions = useMemo(
    () => [
      { value: 'all', label: t('familyLabel.all') },
      ...families.map((value) => {
        const key = FAMILY_LABEL_KEYS[value]
        return { value, label: key ? t(`familyLabel.${key}`) : value }
      }),
    ],
    [families, t],
  )
  const sortOptions = useMemo(
    () =>
      (Object.keys(SORT_LABEL_KEYS) as FavoritesSort[]).map((value) => ({
        value,
        label: t(SORT_LABEL_KEYS[value]),
      })),
    [t],
  )

  const detailItem = openAsset ? assetToLibraryItem(openAsset) : null
  // 系统返回先关详情，⛔ 直接离开库。
  useBackToClose(openAsset !== null, () => setOpenAsset(null))
  // 助手认得出「这把」（库开着时报给它，`use-library-view`）。
  useReportLibraryItem(
    openAsset ? { kind: 'lora', name: openAsset.name } : null,
  )
  const openIsTrained = openAsset?.source === 'trained'
  const extraMenu: LoraLibraryDetailMenuItem[] =
    openAsset && openIsTrained && openAsset.isOwn
      ? [
          {
            key: 'visibility',
            label: openAsset.isPublic
              ? t('assetActionMakePrivate')
              : t('assetActionMakePublic'),
            onSelect: () =>
              void onVisibilityChange(openAsset.id, !openAsset.isPublic),
          },
          {
            key: 'delete',
            label: t('assetActionDelete'),
            danger: true,
            onSelect: () => setDeleteTarget(openAsset),
          },
        ]
      : []

  const {
    scope: libraryScope,
    note: libraryNote,
    leading,
    frameClass,
  } = useLoraLibraryScope()

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', frameClass)}>
      {/* 工具行（ui-spec §9）：（库整页）分组药丸 · （角色那一格）角色切换条 · 底模 ……… 搜索 · 排序。 */}
      <div className="flex shrink-0 flex-col gap-3 pb-3">
        <LibraryToolbar
          leading={leading}
          scope={libraryScope}
          segments={
            section === 'characters' && characterGroups.length > 1 ? (
              <LiquidSegmented
                ariaLabel={t('librarySectionCharacters')}
                value={activeCharacterId}
                items={[
                  { value: ALL_CHARACTERS, label: t('familyLabel.all') },
                  ...characterGroups.map((group) => ({
                    value: group.characterCardId,
                    label: group.name,
                  })),
                ]}
                onChange={setCharacterId}
              />
            ) : null
          }
          pills={
            <LoraLibraryFilterCombobox
              label={t('libraryFamilyFilter')}
              ariaLabel={t('baseModelFilterLabel')}
              value={activeFamily}
              options={familyOptions}
              onChange={setFamily}
              changed={activeFamily !== 'all'}
            />
          }
          search={{
            value: query,
            onChange: setQuery,
            placeholder: t('myLorasSearchPlaceholder'),
            label: t('myLorasSearchPlaceholder'),
          }}
          end={
            <>
              {libraryNote}
              <LoraLibraryFilterCombobox
                label={t('myLorasSortLabel')}
                ariaLabel={t('myLorasSortLabel')}
                value={sort}
                options={sortOptions}
                onChange={setSort}
                changed
              />
            </>
          }
        />
      </div>

      <div className="@container relative -mx-1 -mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pt-1">
        {error && source.length === 0 ? (
          <PageLoadError
            title={t('myLorasErrorTitle')}
            onRetry={() => void onRefresh()}
            retrying={isLoading}
            className="mt-10"
          />
        ) : isLoading ? (
          <LibraryTileSkeletonGrid count={6} />
        ) : source.length === 0 && showTrainTile ? (
          <LibraryGrid>
            <LibraryNewTile label={t('trainTitle')} onClick={onGoTrain} />
            <LibraryNewTile
              label={t('localUpload.tileLabel')}
              icon={<Upload className="size-4" aria-hidden />}
              onClick={() => setUploadOpen(true)}
            />
          </LibraryGrid>
        ) : source.length === 0 ? (
          // 这一格还没有东西（ui-defaults §7 空态）：一句标题 + 一句怎么来 + 一颗去处。
          <EmptyState
            className="mt-10"
            title={
              section === 'trained'
                ? t('myLorasTrainedSectionEmpty')
                : section === 'characters'
                  ? t('librarySectionCharactersEmptyTitle')
                  : t('myLorasFavoritesSectionEmpty')
            }
            description={
              section === 'trained'
                ? t('myLorasEmptyDescription')
                : section === 'characters'
                  ? t('librarySectionCharactersEmpty')
                  : t('myLorasFavoritesEmpty')
            }
            action={
              <Button
                type="button"
                onClick={section === 'trained' ? onGoTrain : onGoLibrary}
              >
                {section === 'trained'
                  ? t('myLorasEmptyCtaTrain')
                  : t('myLorasEmptyCtaBrowse')}
              </Button>
            }
          />
        ) : shown.length === 0 ? (
          <LibraryNoResults
            query={query.trim()}
            onClearSearch={() => setQuery('')}
            onClearFilters={
              activeFamily !== 'all' ? () => setFamily('all') : undefined
            }
          />
        ) : (
          <>
            <LibraryGrid>
              {showTrainTile && !trimmedQuery ? (
                <>
                  <LibraryNewTile label={t('trainTitle')} onClick={onGoTrain} />
                  <LibraryNewTile
                    label={t('localUpload.tileLabel')}
                    icon={<Upload className="size-4" aria-hidden />}
                    onClick={() => setUploadOpen(true)}
                  />
                </>
              ) : null}
              {shown.map((asset) => (
                <LoraLibraryTile
                  key={asset.id}
                  name={formatLoraDisplayName(asset.name)}
                  meta={[
                    FAMILY_LABEL_KEYS[asset.baseModelFamily]
                      ? t(
                          `familyLabel.${FAMILY_LABEL_KEYS[asset.baseModelFamily]}`,
                        )
                      : asset.baseModelFamily,
                    asset.triggerWord.trim() || tb('noTrigger'),
                  ].join(' · ')}
                  coverUrl={
                    asset.coverImageUrl
                      ? civitaiDisplayImageUrl(
                          asset.coverImageUrl,
                          LORA_SAMPLE_THUMBNAIL_WIDTH,
                        )
                      : null
                  }
                  mounted={isMounted(asset)}
                  onOpen={() => setOpenAsset(asset)}
                  onMount={() => mount(asset)}
                  onUnmount={() => unmountTarget(asset)}
                  pickId={asset.id}
                  favorite={
                    asset.source === 'trained'
                      ? undefined
                      : {
                          saved: isFavorited(asset.loraUrl),
                          onToggle: () => void toggleFavorite(asset),
                        }
                  }
                  onHandToAssistant={
                    hand ? () => hand(loraMention(asset)) : undefined
                  }
                />
              ))}
            </LibraryGrid>
            {/* 本地一次拿全：尾巴只剩「没有更多了」（与画廊 / 素材同一句）。 */}
            <FeedTail
              loading={false}
              error={null}
              ended
              onRetry={onRefresh}
              placeholder={null}
              className="pb-6"
            />
          </>
        )}
      </div>

      <AnimatePresence>
        {openAsset && detailItem ? (
          <LoraLibraryDetailPage
            key={openAsset.id}
            item={detailItem}
            isMounted={isMounted}
            mountingId={mountingId}
            onMount={(target) => void mount(openAsset, target)}
            onUnmount={(target) => unmountTarget(target)}
            isFavorited={(target) =>
              favoriteFor(target) !== null || isFavorited(target.loraUrl)
            }
            onToggleFavorite={(target) => {
              // 取消收藏按收藏记录自己的链接取消（取回的版本条目链接写法不同）。
              const favorite = favoriteFor(target)
              if (favorite) {
                void onUnfavoriteByUrl(favorite.loraUrl)
              } else if (isFavorited(target.loraUrl)) {
                void onUnfavoriteByUrl(target.loraUrl)
              } else if (target.modelId > 0) {
                void onFavoriteCivitai(target)
              }
            }}
            characterLoraFor={(target) =>
              buildLibraryFavoriteRequest(favoriteFor(target) ?? target)
            }
            nsfwFilter={nsfwFilter}
            onUseRecipe={
              sendRecipe
                ? (target, recipe, includeSeed, extraLoras) =>
                    void handleUseRecipe(
                      openAsset,
                      target,
                      recipe,
                      includeSeed,
                      extraLoras,
                    )
                : undefined
            }
            onClose={() => setOpenAsset(null)}
            origin={
              openIsTrained
                ? 'trained'
                : openAsset.provider === 'huggingface'
                  ? 'huggingface'
                  : 'civitai'
            }
            extraMenu={extraMenu}
          />
        ) : null}
      </AnimatePresence>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('assetDeleteConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('assetDeleteConfirmDescription', {
                name: deleteTarget?.name ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {t('assetDeleteConfirmCancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                // 等删完再收：失败时弹窗留着，能看见也能重试。
                event.preventDefault()
                if (!deleteTarget) return
                setDeleting(true)
                void onDelete(deleteTarget.id).then((ok) => {
                  setDeleting(false)
                  if (!ok) return
                  setDeleteTarget(null)
                  setOpenAsset(null)
                })
              }}
            >
              <Trash2 className="size-4" aria-hidden />
              {t('assetDeleteConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <LocalLoraUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onUploaded={(asset) => {
          onRegisterUploaded?.(asset)
          if (!onRegisterUploaded) void onRefresh()
        }}
        onMountNow={(asset) => void mount(asset)}
      />
    </div>
  )
}
