'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  type Transition,
} from 'motion/react'
import { useFormatter, useTranslations } from 'next-intl'

import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  Copy,
  MoreHorizontal,
  Plus,
} from '@/components/icons'
import {
  LORA_CARD_SOURCE_IMAGE_WIDTH,
  LORA_CHIP_THUMBNAIL_WIDTH,
  isCivitaiLoraCommerciallyUsable,
  type LoraNsfwFilter,
} from '@/constants/lora'
import { COPIED_ACK_MS, DURATION, EASE_STANDARD } from '@/constants/motion'
import {
  LoraRecipeViewer,
  type LoraRecipeViewerOrigin,
} from '@/features/lora/components/LoraRecipeViewer'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import { useLoraStage } from '@/features/lora/components/lora-stage-context'
import { useLoraBenchHandoff } from '@/contexts/studio-library-pick'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { useHuggingFaceLoraShowcase } from '@/features/lora/hooks/use-huggingface-lora-showcase'
import { useCivitaiModelDetail } from '@/features/lora/hooks/use-civitai-model-description'
import { useCivitaiMinedPrompts } from '@/features/lora/hooks/use-civitai-mined-prompts'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { formatCompactNumber } from '@/lib/format-compact-number'
import { parseHuggingFaceLoraSourceUrl } from '@/features/lora/lib/huggingface-lora-source'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import {
  aggregateOftenMountedExtras,
  extraLoraKey,
} from '@/features/lora/lib/lora-recipe-extra-mount'
import { buildLibraryFavoriteRequest } from '@/features/lora/lib/lora-source-snapshot'
import { isLoraBaseModelMountCompatible } from '@/features/lora/lib/lora-model-compatibility'
import {
  isLoraSampleVisible,
  loraSampleRating,
} from '@/features/lora/lib/lora-sample-rating'
import { cn } from '@/lib/utils'
import type {
  CivitaiImageRecipe,
  CivitaiLoraLibraryItem,
  CivitaiRecipeExtraLora,
  FavoriteLoraRequest,
  LoraCandidateLicense,
} from '@/types'

import { LoraOftenMountedWithList } from '../LoraOftenMountedWithList'
import { LoraCharactersSection } from './LoraCharactersSection'
import { LoraSampleVideo } from './LoraSampleVideo'

/** ⋯ 菜单里宿主自己加的项（收藏里的自训：公开 / 私有、删除）。 */
export interface LoraLibraryDetailMenuItem {
  readonly key: string
  readonly label: string
  readonly danger?: boolean
  readonly onSelect: () => void
}

/**
 * 这一页讲的是哪一种 LoRA —— 决定样例从哪取、许可怎么写、作者主页指向哪：
 * Civitai（版本 + 逐图配方）/ Hugging Face（仓库里的文件 + README 图 + 许可名）/
 * 自训（自带预览图，没有来源、许可与收藏）。
 */
export type LoraLibraryDetailOrigin = 'civitai' | 'huggingface' | 'trained'

/** 版本的身份：Civitai 按版本号认（收藏记录与取回的条目 id 不是一套），其余按 id。 */
function versionKey(version: CivitaiLoraLibraryItem): string {
  return version.modelVersionId > 0
    ? `version:${version.modelVersionId}`
    : version.id
}

const UNKNOWN_LICENSE: LoraCandidateLicense = {
  label: null,
  commercialUse: null,
  allowDerivatives: null,
  allowNoCredit: null,
  known: false,
}

/**
 * 许可如实写：有出处快照就用快照；Civitai 列表条目用作者勾的权限位；收藏记录没快照
 * 的写「许可未知」—— ⛔ 从空数组推成「仅限个人使用」。自训的不画这一格。
 */
function licenseFacts(
  item: CivitaiLoraLibraryItem,
  origin: LoraLibraryDetailOrigin,
): LoraCandidateLicense | null {
  if (origin === 'trained') return null
  if (item.sourceSnapshot) return item.sourceSnapshot.license
  if (origin === 'civitai' && !item.isOwn) {
    return {
      label: null,
      commercialUse: item.allowCommercialUse,
      allowDerivatives: item.allowDerivatives,
      allowNoCredit: item.allowNoCredit ?? null,
      known: true,
    }
  }
  return UNKNOWN_LICENSE
}

interface LoraLibraryDetailPageProps {
  /**
   * 点开的那一项（一个版本）。收藏里的 Civitai LoRA 由收藏记录拼成，等模型详情
   * 取回后换成那一版的完整条目（按版本号认，⛔ 按 id —— 两边的 id 不是一套）。
   */
  item: CivitaiLoraLibraryItem
  isMounted: (item: CivitaiLoraLibraryItem) => boolean
  mountingId: string | null
  onMount: (item: CivitaiLoraLibraryItem) => void
  /** 已挂载时允许从详情头直接卸下。 */
  onUnmount?: (item: CivitaiLoraLibraryItem) => void
  /** 按条目认（收藏记录与取回的版本条目下载链接写法不同，宿主会连版本号一起比）。 */
  isFavorited: (item: CivitaiLoraLibraryItem) => boolean
  onToggleFavorite: (item: CivitaiLoraLibraryItem) => void
  /** 各版本封面按这一档分级限定（与列表同一档）。 */
  nsfwFilter: LoraNsfwFilter
  onClose: () => void
  /**
   * 样例查看器里的「用这张的配方」：挂上当前这一版、带着这张的配方去 LoRA 台做同款。
   * 不给 = 只能复制配方（框里、外壳外面）。
   */
  onUseRecipe?: (
    item: CivitaiLoraLibraryItem,
    recipe: CivitaiImageRecipe,
    includeSeed: boolean,
    extraLoras: readonly CivitaiRecipeExtraLora[],
  ) => void
  /** 缺省 Civitai。 */
  origin?: LoraLibraryDetailOrigin
  /**
   * 宿主已经有的可挂条目（Hugging Face 仓库里的每个文件）。不给 = Civitai 从模型
   * 详情取版本。
   */
  versions?: readonly CivitaiLoraLibraryItem[]
  extraMenu?: readonly LoraLibraryDetailMenuItem[]
  /**
   * 「加到角色…」带的那一份描述（与收藏同一份）。缺省按条目本身拼；Hugging Face
   * 要带出处快照、收藏里要用收藏记录自己的下载链接，由宿主给。
   */
  characterLoraFor?: (item: CivitaiLoraLibraryItem) => FavoriteLoraRequest
}

interface Sample {
  readonly url: string
  /** 视频样例的片段（`url` 是它的静帧）。视频样例都没有配方。 */
  readonly videoUrl?: string
  /** 这张带不带可复用的配方（没配方的只看图）。 */
  readonly hasRecipe: boolean
  readonly ratio: number | null
}

/**
 * 库 B 的详情页（lora-library.md §4）：从下面升上来盖住库（竖条留着），整页往下滚；
 * ‹ 或 Esc 回到库里原来滚到的位置（列表从没动过）。
 *
 * ⭐ 左边样例当主角（三列瀑布），右边 300 窄栏补齐判断信息；⛔ 底部通栏黑条。
 * ⭐ 版本来自同一次模型请求（`useCivitaiModelDetail`），切到哪个版本、挂的就是哪个。
 * ⚠ 复制成功只在那颗键上写「已复制」1.2 秒，⛔ toast。
 */
export function LoraLibraryDetailPage({
  item,
  isMounted,
  mountingId,
  onMount,
  onUnmount,
  isFavorited,
  onToggleFavorite,
  nsfwFilter,
  onClose,
  onUseRecipe,
  origin = 'civitai',
  versions: givenVersions,
  extraMenu = [],
  characterLoraFor = buildLibraryFavoriteRequest,
}: LoraLibraryDetailPageProps) {
  const t = useTranslations('LoraWorkbench')
  const tb = useTranslations('LoraWorkbench.browse')
  const format = useFormatter()
  const reducedMotion = useReducedMotion()
  const stage = useLoraStage()
  const stack = useActiveLoraStack()
  const isCivitai = origin === 'civitai'
  const detail = useCivitaiModelDetail(
    isCivitai ? item.modelId : null,
    nsfwFilter,
  )
  const huggingFaceSource = useMemo(
    () =>
      origin === 'huggingface'
        ? parseHuggingFaceLoraSourceUrl(item.loraUrl)
        : null,
    [item.loraUrl, origin],
  )
  const showcase = useHuggingFaceLoraShowcase(huggingFaceSource)
  const versions =
    givenVersions ?? (detail.versions.length > 0 ? detail.versions : [item])
  const [selectedKey, setSelectedKey] = useState(() => versionKey(item))
  const current =
    versions.find((version) => versionKey(version) === selectedKey) ?? item
  const currentKey = versionKey(current)
  const mined = useCivitaiMinedPrompts(isCivitai ? current : null)
  const mounted = isMounted(current)
  // LoRA 台没开（从左栏进的库）：主键写「去 LoRA 台用」，挂上就跳；已挂的点了直接跳。
  const handoff = useLoraBenchHandoff() !== null
  const favorited = isFavorited(current)
  const canFavorite = origin !== 'trained'
  const license = licenseFacts(current, origin)

  const pageRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [viewer, setViewer] = useState<{
    open: boolean
    index: number
    origin: LoraRecipeViewerOrigin
  }>({ open: false, index: 0, origin: { x: 0, y: 0 } })

  useEffect(() => {
    return () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
    }
  }, [])

  // 标签页标题带上这个 LoRA 的名字（「名字 · 库页标题」），关上还原。外壳换页时会重写
  // `<title>`，盯着它：被改回库页标题就再写一次。
  const titleName = current.name
  useEffect(() => {
    const baseTitle = document.title
    document.title = baseTitle ? `${titleName} · ${baseTitle}` : titleName
    // 读回来比（浏览器会折叠空白）。
    const wanted = document.title
    const observer = new MutationObserver(() => {
      if (document.title === baseTitle) document.title = wanted
    })
    observer.observe(document.head, {
      subtree: true,
      childList: true,
      characterData: true,
    })
    return () => {
      observer.disconnect()
      if (document.title === wanted) document.title = baseTitle
    }
  }, [titleName])

  // Esc：大图 / 菜单开着时它们自己收，这里只在最外层时关整页。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (viewer.open) return
      if (menuOpen) {
        setMenuOpen(false)
        return
      }
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menuOpen, onClose, viewer.open])

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return
    }
    setCopied(key)
    if (copiedTimer.current) clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopied(null), COPIED_ACK_MS)
  }

  // 样例：带配方的逐图配方在前，作者没带配方的示例图在后（作者的图必放）；
  // 都没有时退回作者示例图（Hugging Face 是 README 里的图），只看图。
  // 高于浏览档位的样例一律不进样例墙与查看器（缩略条吃的也是这一份）。
  const visibleRecipes = useMemo(
    () =>
      mined.recipes.filter((recipe) =>
        isLoraSampleVisible(recipe.nsfwLevel, nsfwFilter),
      ),
    [mined.recipes, nsfwFilter],
  )
  const oftenMountedExtras = useMemo(
    () => aggregateOftenMountedExtras(visibleRecipes),
    [visibleRecipes],
  )
  const displayName = formatLoraDisplayName(current.name)
  const visiblePreviewImages = useMemo(
    () =>
      mined.previewImages.filter((image) =>
        isLoraSampleVisible(image.nsfwLevel, nsfwFilter),
      ),
    [mined.previewImages, nsfwFilter],
  )
  // 分级如实写：按全部样例（含藏掉的）的最高档，⛔ 只信模型级标记。
  const rating = isCivitai
    ? loraSampleRating({
        modelNsfw: typeof current.isNsfw === 'boolean' ? current.isNsfw : null,
        sampleLevels: [
          ...mined.recipes.map((recipe) => recipe.nsfwLevel),
          ...mined.previewImages.map((image) => image.nsfwLevel),
        ],
        settled: mined.hasFetched && !mined.isLoading && !mined.error,
      })
    : null
  const samples = useMemo<readonly Sample[]>(() => {
    const withRecipe = visibleRecipes.map((recipe) => ({
      url: recipe.imageUrl,
      hasRecipe: true,
      ratio:
        recipe.width && recipe.height ? recipe.width / recipe.height : null,
    }))
    const recipeUrls = new Set(withRecipe.map((sample) => sample.url))
    const previews =
      mined.previewImages.length > 0
        ? visiblePreviewImages.map((image) => ({
            url: image.imageUrl,
            videoUrl: image.videoUrl,
            hasRecipe: false,
            ratio:
              image.width && image.height ? image.width / image.height : null,
          }))
        : withRecipe.length > 0
          ? []
          : (showcase.images.length > 0
              ? showcase.images
              : current.previewImageUrls
            ).map((url) => ({ url, hasRecipe: false, ratio: null }))
    return [
      ...withRecipe,
      ...previews.filter((sample) => !recipeUrls.has(sample.url)),
    ]
  }, [
    current.previewImageUrls,
    mined.previewImages.length,
    showcase.images,
    visiblePreviewImages,
    visibleRecipes,
  ])
  const samplesLoading = mined.isLoading || showcase.isLoading
  // 查看器吃的是「配方」：没配方的样例补成只有图的一条（右栏写「这张没有公开配方」）。
  const viewerRecipes = useMemo<readonly CivitaiImageRecipe[]>(
    () => [
      ...visibleRecipes,
      ...samples
        .filter((sample) => !sample.hasRecipe)
        .map((sample) => ({
          imageUrl: sample.url,
          videoUrl: sample.videoUrl,
          source: 'model_version_image' as const,
          prompt: '',
        })),
    ],
    [samples, visibleRecipes],
  )
  const recipeCount = visibleRecipes.length

  // 查看器「这张还叠了」：挂载栈里已经有的（按 hash / 版本号认）写「已挂载」。
  const mountedExtraKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const recipe of mined.recipes) {
      for (const extra of recipe.extraLoras ?? []) {
        const hit = stack.items.some(
          (entry) =>
            (extra.hash &&
              entry.asset.fileHashAutoV3?.toLowerCase() ===
                extra.hash.toLowerCase()) ||
            (extra.modelVersionId !== undefined &&
              entry.asset.modelVersionId === extra.modelVersionId),
        )
        if (hit) keys.add(extraLoraKey(extra))
      }
    }
    return keys
  }, [mined.recipes, stack.items])

  const baseLabel = stage.baseLabel
  const compatible = stage.base
    ? isLoraBaseModelMountCompatible(current.baseModelFamily, stage.base.family)
    : null
  // 这一版装不上时，同一个模型里能装上的那一版（有就给「换到那一版 ›」）。
  const compatibleVersion =
    compatible === false && stage.base
      ? versions.find(
          (version) =>
            versionKey(version) !== currentKey &&
            isLoraBaseModelMountCompatible(
              version.baseModelFamily,
              stage.base?.family ?? '',
            ),
        )
      : undefined
  const triggers = [current.triggerWord, ...current.triggerAlternates].filter(
    (word, index, all) => word.trim() && all.indexOf(word) === index,
  )
  const publishedAt = current.createdAt ? new Date(current.createdAt) : null
  const fileSize =
    typeof current.fileSizeBytes === 'number'
      ? format.number(current.fileSizeBytes / (1024 * 1024), {
          maximumFractionDigits: 0,
        })
      : null

  const openViewer = (index: number, trigger: HTMLElement) => {
    const page = pageRef.current
    const rect = trigger.getBoundingClientRect()
    const box = page?.getBoundingClientRect()
    setViewer({
      open: true,
      index,
      origin: box
        ? {
            x: rect.left + rect.width / 2 - box.left,
            y: rect.top + rect.height / 2 - box.top,
          }
        : { x: 0, y: 0 },
    })
  }

  const enter: Transition = reducedMotion
    ? { duration: DURATION.fast, ease: 'linear' }
    : { duration: DURATION.slow, ease: EASE_STANDARD }
  const leave: Transition = reducedMotion
    ? { duration: DURATION.fast, ease: 'linear' }
    : { duration: DURATION.base, ease: EASE_STANDARD }

  const ghost =
    'inline-flex h-8.5 items-center coarse:h-11 gap-1.5 rounded-full border border-border px-3.5 text-2sm text-foreground transition-colors duration-fast ease-linear hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  const blockTitle = 'text-xs font-semibold text-muted-foreground'
  const chip = 'rounded-full bg-muted px-2 py-0.5 text-foreground/80'
  const menuItem =
    'flex h-8.5 items-center coarse:h-11 gap-2 rounded-lg px-2.5 text-left text-2sm text-foreground transition-colors duration-fast ease-linear hover:bg-muted focus-visible:bg-muted focus-visible:outline-none'

  return (
    <motion.div
      ref={pageRef}
      role="region"
      aria-label={current.name}
      data-testid="lora-library-detail"
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 32 }}
      animate={{ opacity: 1, y: 0, transition: enter }}
      exit={
        reducedMotion
          ? { opacity: 0, transition: leave }
          : { opacity: 0, y: 32, transition: leave }
      }
      className="absolute inset-0 z-20 flex flex-col bg-card"
    >
      {/* 手机上一行放不下：名字一行，动作换到下面一整行（主钮撑满），⛔ 挤出屏幕右边（2026-11-12）。 */}
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border/70 py-3 pl-3 pr-5 max-md:gap-y-2.5 max-md:pr-3">
        <button
          type="button"
          autoFocus
          onClick={onClose}
          aria-label={tb('back')}
          className="grid size-8.5 shrink-0 coarse:size-11 place-items-center rounded-full text-foreground/75 transition-colors duration-fast ease-linear hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <div className="flex min-w-0 flex-col gap-1 max-md:flex-1">
          <h2 className="truncate text-lg font-semibold leading-5.5 text-foreground">
            {displayName}
          </h2>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-foreground/80">
              {current.baseModelFamily}
            </span>
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-foreground/80">
              {origin === 'huggingface'
                ? t('librarySourceHuggingFace')
                : origin === 'trained'
                  ? t('myLorasTrainedSection')
                  : t('librarySourceCivitai')}
            </span>
            <span className="truncate font-mono">
              {[
                // 收藏记录没有热度（取回模型详情后才有）：没有就不写，⛔ 写个 0。
                current.downloadCount > 0 || current.thumbsUpCount > 0
                  ? `↓ ${formatCompactNumber(current.downloadCount)} · ♥ ${formatCompactNumber(current.thumbsUpCount)}`
                  : null,
                publishedAt
                  ? tb('updatedOn', {
                      date: format.dateTime(publishedAt, {
                        month: 'short',
                        day: 'numeric',
                      }),
                    })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </div>
        <div className="relative ml-auto flex shrink-0 items-center gap-2 max-md:ml-0 max-md:w-full">
          {mounted && !handoff ? (
            onUnmount ? (
              <button
                type="button"
                onClick={() => onUnmount(current)}
                aria-label={t('benchLibrary.quickUnmount', {
                  name: displayName,
                })}
                title={t('benchLibrary.unmount')}
                className={cn(
                  ghost,
                  'touch-target-y bg-muted text-foreground hover:bg-fill-strong',
                )}
              >
                <Check className="size-3.5 text-status-applied" aria-hidden />
                {tb('mounted')}
              </button>
            ) : (
              <span
                aria-disabled="true"
                className={cn(ghost, 'cursor-default bg-muted text-foreground')}
              >
                <Check className="size-3.5" aria-hidden />
                {tb('mounted')}
              </span>
            )
          ) : (
            <button
              type="button"
              onClick={() => onMount(current)}
              aria-busy={mountingId === current.id || undefined}
              className={cn(
                'inline-flex h-8.5 items-center justify-center coarse:h-11 gap-1.5 whitespace-nowrap rounded-full bg-foreground px-4 text-2sm font-semibold text-background max-md:flex-1 transition-opacity duration-fast ease-linear hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                mountingId === current.id && 'opacity-70',
              )}
            >
              {handoff ? (
                <ArrowUpRight className="size-3.5" aria-hidden />
              ) : (
                <Plus className="size-3.5" aria-hidden />
              )}
              {handoff ? tb('useOnBench') : tb('mount')}
            </button>
          )}
          {canFavorite ? (
            <button
              type="button"
              aria-pressed={favorited}
              onClick={() => onToggleFavorite(current)}
              className={cn(
                ghost,
                // 手机只留书签（名字给读屏）：日文「お気に入り」会把主钮挤成两行（2026-11-12）。
                'max-md:w-11 max-md:justify-center max-md:px-0',
                favorited && 'border-transparent bg-muted',
              )}
            >
              {/* 收藏一律是书签（ui-spec §9 ⑳），⛔ 心。 */}
              <FavoriteBookmark saved={favorited} className="size-3.5" />
              <span className="max-md:sr-only">
                {favorited ? t('favorited') : t('favorite')}
              </span>
            </button>
          ) : null}
          {current.modelPageUrl ? (
            <a
              href={current.modelPageUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={tb('openSource')}
              title={tb('openSource')}
              className="grid size-8.5 place-items-center coarse:size-11 rounded-full border border-border text-foreground/75 transition-colors duration-fast ease-linear hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          ) : null}
          <button
            type="button"
            aria-label={tb('more')}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className="grid size-8.5 place-items-center coarse:size-11 rounded-full border border-border text-foreground/75 transition-colors duration-fast ease-linear hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
          <AnimatePresence>
            {menuOpen ? (
              <motion.div
                role="menu"
                initial={
                  reducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.72, filter: 'blur(4px)' }
                }
                animate={{
                  opacity: 1,
                  scale: 1,
                  filter: 'blur(0px)',
                  transition: reducedMotion
                    ? { duration: DURATION.fast }
                    : { duration: DURATION.base, ease: EASE_STANDARD },
                }}
                exit={
                  reducedMotion
                    ? { opacity: 0, transition: { duration: DURATION.fast } }
                    : {
                        opacity: 0,
                        scale: 0.72,
                        filter: 'blur(4px)',
                        transition: { duration: DURATION.fast, ease: 'linear' },
                      }
                }
                style={{ transformOrigin: 'calc(100% - 17px) 0' }}
                className="absolute right-0 top-11 z-30 coarse:top-13.5 flex w-47 flex-col rounded-12 bg-popover p-1.5 shadow-pop"
              >
                {/* 风格码是收进来以后才有的（Hugging Face 列表条目还没有）。 */}
                {current.styleCode ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void copy('styleCode', current.styleCode)}
                    className={menuItem}
                  >
                    <Copy
                      className="size-3.5 text-muted-foreground"
                      aria-hidden
                    />
                    {copied === 'styleCode'
                      ? tb('copied')
                      : tb('copyStyleCode')}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void copy('downloadLink', current.loraUrl)}
                  className={menuItem}
                >
                  <Copy
                    className="size-3.5 text-muted-foreground"
                    aria-hidden
                  />
                  {copied === 'downloadLink'
                    ? tb('copied')
                    : tb('copyDownloadLink')}
                </button>
                {extraMenu.length > 0 ? (
                  <>
                    <hr className="mx-1.5 my-1 border-0 border-t border-border" />
                    {extraMenu.map((entry) => (
                      <button
                        key={entry.key}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false)
                          entry.onSelect()
                        }}
                        className={cn(
                          menuItem,
                          entry.danger && 'text-status-risk',
                        )}
                      >
                        {entry.label}
                      </button>
                    ))}
                  </>
                ) : null}
                {favorited ? (
                  <>
                    <hr className="mx-1.5 my-1 border-0 border-t border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        onToggleFavorite(current)
                      }}
                      className="flex h-8.5 items-center coarse:h-11 rounded-lg px-2.5 text-left text-2sm text-status-risk transition-colors duration-fast ease-linear hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    >
                      {t('unfavorite')}
                    </button>
                  </>
                ) : null}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </header>

      {/* 整页往下滚：样例与右栏一起走；切版本时两边先淡出再淡入这一版的。 */}
      <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-4.5 max-md:px-3">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={currentKey}
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              transition: { duration: DURATION.base, ease: 'linear' },
            }}
            exit={{
              opacity: 0,
              transition: { duration: DURATION.fast, ease: 'linear' },
            }}
            className="flex flex-col gap-6 pb-5 @2xl:flex-row"
          >
            <div className="min-w-0 flex-1">
              {samplesLoading && samples.length === 0 ? (
                <div className="columns-2 gap-3 @xl:columns-3" aria-hidden>
                  {[3 / 4, 2 / 3, 1, 4 / 5, 2 / 3, 3 / 4].map(
                    (ratio, index) => (
                      <span
                        key={index}
                        style={{ aspectRatio: ratio }}
                        className="mb-3 block w-full break-inside-avoid rounded-xl bg-muted"
                      />
                    ),
                  )}
                </div>
              ) : samples.length === 0 ? (
                <p className="py-10 text-center text-2sm text-muted-foreground">
                  {tb('samplesEmpty')}
                </p>
              ) : (
                <div className="columns-2 gap-3 @xl:columns-3">
                  {samples.map((sample, index) => (
                    <button
                      key={sample.url}
                      type="button"
                      onClick={(event) =>
                        openViewer(index, event.currentTarget)
                      }
                      aria-label={t('viewer.imageAlt', {
                        name: current.name,
                        n: index + 1,
                      })}
                      style={
                        sample.ratio ? { aspectRatio: sample.ratio } : undefined
                      }
                      className="group/sample relative mb-3 block w-full cursor-zoom-in break-inside-avoid overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={civitaiDisplayImageUrl(
                          sample.url,
                          LORA_CARD_SOURCE_IMAGE_WIDTH,
                        )}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="block size-full object-cover"
                      />
                      {/* 视频样例都没有配方：只留 ▶ 角标，⛔ 再叠「没有配方」。 */}
                      {sample.videoUrl ? (
                        <LoraSampleVideo src={sample.videoUrl} />
                      ) : (
                        <span className="absolute bottom-2 left-2 h-5 rounded-md bg-black/55 px-1.75 font-mono text-2xs leading-5 text-white opacity-0 transition-opacity duration-fast ease-linear group-hover/sample:opacity-100 group-focus-visible/sample:opacity-100">
                          {sample.hasRecipe
                            ? tb('sampleHasRecipe')
                            : tb('sampleNoRecipe')}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <aside
              aria-label={tb('sideLabel')}
              className="flex w-full shrink-0 flex-col gap-4.5 @2xl:w-75"
            >
              <section className="flex flex-col gap-2">
                <h5 className={blockTitle}>
                  {origin === 'huggingface' ? tb('files') : tb('versions')}
                </h5>
                <div className="flex flex-col gap-0.5">
                  {versions.map((version) => {
                    const fits = stage.base
                      ? isLoraBaseModelMountCompatible(
                          version.baseModelFamily,
                          stage.base.family,
                        )
                      : null
                    const size =
                      typeof version.fileSizeBytes === 'number'
                        ? `${format.number(
                            version.fileSizeBytes / (1024 * 1024),
                            { maximumFractionDigits: 0 },
                          )} MB`
                        : null
                    const key = versionKey(version)
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={key === currentKey}
                        onClick={() => setSelectedKey(key)}
                        className={cn(
                          'flex h-9 coarse:h-11 items-center gap-2 rounded-lg px-2.5 text-left text-2sm transition-colors duration-fast ease-linear focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          key === currentKey ? 'bg-muted' : 'hover:bg-muted/50',
                        )}
                      >
                        {fits !== null ? (
                          <span
                            aria-hidden
                            className={cn(
                              'size-1.75 shrink-0 rounded-full',
                              fits
                                ? 'bg-status-applied/60'
                                : 'bg-status-warning',
                            )}
                          />
                        ) : null}
                        <b
                          title={version.versionName}
                          className="min-w-0 truncate font-semibold text-foreground"
                        >
                          {version.versionName}
                        </b>
                        <span className="shrink-0 text-muted-foreground">
                          {version.baseModelFamily}
                        </span>
                        {size ? (
                          <small className="ml-auto shrink-0 font-mono text-2xs text-muted-foreground">
                            {size}
                          </small>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
                {compatible !== null && baseLabel ? (
                  <p
                    className={cn(
                      'flex items-start gap-2 text-2sm leading-4.5',
                      compatible ? 'text-foreground' : 'text-status-warning',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'mt-1.5 size-1.75 shrink-0 rounded-full',
                        compatible
                          ? 'bg-status-applied/60'
                          : 'bg-status-warning',
                      )}
                    />
                    <span>
                      {compatible
                        ? tb('compatOk', { base: baseLabel })
                        : tb('compatWarn', {
                            family: current.baseModelFamily,
                            base: baseLabel,
                          })}{' '}
                      {compatibleVersion ? (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedKey(versionKey(compatibleVersion))
                          }
                          className="whitespace-nowrap font-semibold hover:underline"
                        >
                          {tb('switchVersion', {
                            version: `${compatibleVersion.versionName} · ${compatibleVersion.baseModelFamily}`,
                          })}
                        </button>
                      ) : null}
                    </span>
                  </p>
                ) : null}
              </section>

              <section className="flex flex-col gap-2">
                <h5 className={blockTitle}>{tb('triggers')}</h5>
                {triggers.length > 0 ? (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {triggers.map((word) => (
                        <button
                          key={word}
                          type="button"
                          onClick={() => void copy(`trigger:${word}`, word)}
                          className="touch-target-y inline-flex h-7 max-w-full cursor-copy items-center gap-1.5 rounded-full bg-muted px-2.5 font-mono text-xs text-foreground transition-colors duration-fast ease-linear hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="truncate">
                            {copied === `trigger:${word}` ? tb('copied') : word}
                          </span>
                          <Copy
                            className="size-3 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                        </button>
                      ))}
                    </div>
                    {triggers.length > 1 ? (
                      <button
                        type="button"
                        onClick={() =>
                          void copy('triggers', triggers.join(', '))
                        }
                        className="touch-target-y self-start text-xs text-muted-foreground transition-colors duration-fast ease-linear hover:text-foreground"
                      >
                        {copied === 'triggers' ? tb('copied') : tb('copyAll')}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <p className="text-2sm text-muted-foreground">
                    {tb('noTrigger')}
                  </p>
                )}
              </section>

              <LoraCharactersSection
                lora={characterLoraFor(current)}
                titleClassName={blockTitle}
              />

              <LoraOftenMountedWithList
                extras={oftenMountedExtras}
                baseModelFamily={current.baseModelFamily}
                stageBaseFamily={stage.base?.family ?? null}
                titleClassName={blockTitle}
                className="border-t-0 pt-0"
              />

              {rating !== null || license ? (
                <section className="flex flex-col gap-2">
                  <h5 className={blockTitle}>
                    {rating !== null ? tb('ratingLicense') : tb('license')}
                  </h5>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {rating !== null ? (
                      <span className={chip}>
                        {rating === 'mature'
                          ? tb('ratingMature')
                          : tb('ratingSafe')}
                      </span>
                    ) : null}
                    {license && !license.known ? (
                      <span className={chip}>{tb('licenseUnknown')}</span>
                    ) : null}
                    {license?.label ? (
                      <span className={cn(chip, 'font-mono')}>
                        {license.label}
                      </span>
                    ) : null}
                    {license?.commercialUse ? (
                      <span className={chip}>
                        {isCivitaiLoraCommerciallyUsable(license.commercialUse)
                          ? t('licenseCommercial')
                          : t('licensePersonalUse')}
                      </span>
                    ) : null}
                    {license?.allowNoCredit === false ? (
                      <span className={chip}>
                        {t('licenseAttributionRequired')}
                      </span>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {current.creatorName ? (
                <section className="flex flex-col gap-2">
                  <h5 className={blockTitle}>{tb('author')}</h5>
                  <div className="flex items-center gap-2.5 text-2sm">
                    {current.creatorAvatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={civitaiDisplayImageUrl(
                          current.creatorAvatarUrl,
                          LORA_CHIP_THUMBNAIL_WIDTH,
                        )}
                        alt=""
                        className="size-7 shrink-0 rounded-full bg-muted object-cover"
                      />
                    ) : (
                      <span
                        aria-hidden
                        className="size-7 shrink-0 rounded-full bg-muted"
                      />
                    )}
                    <b className="min-w-0 truncate font-semibold text-foreground">
                      {current.creatorName}
                    </b>
                    <a
                      href={
                        origin === 'huggingface'
                          ? `https://huggingface.co/${encodeURIComponent(current.creatorName)}`
                          : `https://civitai.com/user/${encodeURIComponent(current.creatorName)}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="touch-target-y ml-auto shrink-0 text-xs text-muted-foreground transition-colors duration-fast ease-linear hover:text-foreground"
                    >
                      {tb('authorHome')}
                    </a>
                  </div>
                </section>
              ) : null}

              {detail.descriptionText ? (
                <section className="flex flex-col gap-2">
                  <h5 className={blockTitle}>{tb('about')}</h5>
                  <p
                    className={cn(
                      'whitespace-pre-wrap break-words text-2sm leading-5 text-foreground/85',
                      !aboutOpen && 'line-clamp-4',
                    )}
                  >
                    {detail.descriptionText}
                  </p>
                  <button
                    type="button"
                    aria-expanded={aboutOpen}
                    onClick={() => setAboutOpen((open) => !open)}
                    className="touch-target-y self-start text-xs text-muted-foreground transition-colors duration-fast ease-linear hover:text-foreground"
                  >
                    {aboutOpen ? tb('collapse') : tb('expandAll')}
                  </button>
                </section>
              ) : null}

              <dl className="flex flex-col gap-1.5 text-xs">
                {fileSize ? (
                  <div className="flex gap-2.5">
                    <dt className="w-16 shrink-0 text-muted-foreground">
                      {tb('statFile')}
                    </dt>
                    <dd className="font-mono text-foreground">
                      {tb('statFileValue', { size: fileSize })}
                    </dd>
                  </div>
                ) : null}
                {publishedAt ? (
                  <div className="flex gap-2.5">
                    <dt className="w-16 shrink-0 text-muted-foreground">
                      {tb('statPublished')}
                    </dt>
                    <dd className="font-mono text-foreground">
                      {format.dateTime(publishedAt, { dateStyle: 'medium' })}
                    </dd>
                  </div>
                ) : null}
                {samples.length > 0 ? (
                  <div className="flex gap-2.5">
                    <dt className="w-16 shrink-0 text-muted-foreground">
                      {tb('statSamples')}
                    </dt>
                    <dd className="font-mono text-foreground">
                      {recipeCount === 0
                        ? tb('samplesCount', { count: samples.length })
                        : recipeCount < samples.length
                          ? tb('samplesSomeWithRecipe', {
                              count: samples.length,
                              recipes: recipeCount,
                            })
                          : tb('samplesWithRecipe', { count: samples.length })}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </aside>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* 样例大图：与生成台同一个查看器；库里的「做同款」= 带着配方去 LoRA 台。 */}
      <LoraRecipeViewer
        open={viewer.open}
        origin={viewer.origin}
        recipes={viewerRecipes}
        index={Math.min(viewer.index, Math.max(0, viewerRecipes.length - 1))}
        onIndexChange={(index) =>
          setViewer((previous) => ({ ...previous, index }))
        }
        onClose={() => setViewer((previous) => ({ ...previous, open: false }))}
        assetName={current.name}
        sourceUrl={current.modelPageUrl}
        mountedExtraKeys={mountedExtraKeys}
        applyLabel={tb('useRecipe')}
        applyHint={tb('useRecipeHint')}
        onApplyRecipe={
          onUseRecipe
            ? (recipe, includeSeed, extraLoras) =>
                onUseRecipe(current, recipe, includeSeed, extraLoras)
            : undefined
        }
      />
    </motion.div>
  )
}
