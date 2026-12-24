'use client'

import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Sparkles } from '@/components/icons'
import { useWindowVirtualizer } from '@tanstack/react-virtual'

import {
  GALLERY_GRID_COLUMN_BREAKPOINTS,
  GALLERY_GRID_PHONE_COLUMN_BREAKPOINTS,
  GALLERY_GRID_GAP_X,
  GALLERY_GRID_GAP_Y,
  GALLERY_GRID_OVERSCAN,
  GALLERY_GRID_SSR_ITEM_COUNT,
} from '@/features/gallery/constants'

import { ImageCard } from '@/components/business/ImageCard'
import { EmptyState } from '@/components/ui/empty-state'
import { revealStep, useRevealBatchStart } from '@/components/ui/load-reveal'
import {
  generationScreenAbout,
  screenItemProps,
} from '@/lib/assistant-screen-scan'
import {
  getGenerationThumbnailUrl,
  isAudioGenerationCard,
} from '@/lib/generation-media'
import { useIsMobile } from '@/hooks/use-mobile'
import type { GenerationRecord } from '@/types'

interface GalleryGridProps {
  generations: GenerationRecord[]
  emptyTitle: string
  emptyDescription: string
  /** §7「一句说明 + 一个可点动作」—— 空态的出口是必给的，⛔ 不留白板。 */
  emptyAction: ReactNode
  /** 不给 = ✦；搜索 / 筛选没结果时 `GalleryFeed` 给放大镜。 */
  emptyIcon?: ReactNode
  feedLabel: string
  itemFallbackLabel: string
  /** 桌面 / 平板点开交给就地查看器；不给 = 手机，卡自己开全屏详情。 */
  onOpen?: (generation: GenerationRecord) => void
  onToggleLike: (generation: GenerationRecord) => void
}

const SPATIAL_CROSS_AXIS_WEIGHT = 4

function getRectCenter(rect: DOMRect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  }
}

function getSpatialNavigationTarget(
  items: HTMLElement[],
  current: HTMLElement,
  key: string,
): HTMLElement | null {
  if (!['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'].includes(key)) {
    return null
  }

  const currentRect = current.getBoundingClientRect()
  const currentCenter = getRectCenter(currentRect)
  let bestItem: HTMLElement | null = null
  let bestScore = Number.POSITIVE_INFINITY

  for (const item of items) {
    if (item === current) continue

    const rect = item.getBoundingClientRect()
    const center = getRectCenter(rect)
    let primaryDistance = 0
    let crossDistance = 0

    if (key === 'ArrowRight') {
      if (center.x <= currentCenter.x) continue
      primaryDistance = center.x - currentCenter.x
      crossDistance = Math.abs(center.y - currentCenter.y)
    } else if (key === 'ArrowLeft') {
      if (center.x >= currentCenter.x) continue
      primaryDistance = currentCenter.x - center.x
      crossDistance = Math.abs(center.y - currentCenter.y)
    } else if (key === 'ArrowDown') {
      if (center.y <= currentCenter.y) continue
      primaryDistance = center.y - currentCenter.y
      crossDistance = Math.abs(center.x - currentCenter.x)
    } else {
      if (center.y >= currentCenter.y) continue
      primaryDistance = currentCenter.y - center.y
      crossDistance = Math.abs(center.x - currentCenter.x)
    }

    const score = crossDistance * SPATIAL_CROSS_AXIS_WEIGHT + primaryDistance
    if (score < bestScore) {
      bestScore = score
      bestItem = item
    }
  }

  return bestItem
}

/** 取最后一个满足 `containerWidth >= minWidth` 的档（量图墙自己，⛔ 量视口）。 */
function getColumnCount(containerWidth: number, isPhone: boolean): number {
  const steps = isPhone
    ? GALLERY_GRID_PHONE_COLUMN_BREAKPOINTS
    : GALLERY_GRID_COLUMN_BREAKPOINTS
  let columns: number = steps[0].columns
  for (const step of steps) {
    if (containerWidth >= step.minWidth) columns = step.columns
  }
  return columns
}

/**
 * 画廊图墙（2026-09-03 起窗口化）。
 *
 * 退役的实现是「分批挂载 + 逐卡量高写 grid-row-end」：卡只增不减，滚到底就是
 * 全量卡都挂在 DOM 里。实测 300 张卡挂载阶段约 5.3–5.9s 脚本时间（每张约 20ms）、
 * 约 13900 个 DOM 节点 —— 瓶颈在挂载而不是布局，所以只有真正把不可见的卡
 * **卸载**才有意义。
 *
 * 高度直接算（卡没有页脚、描边与外框，高度就是 `列宽 ÷ 宽高比`，音频是方卡），
 * ⛔ 挂 `measureElement` 逐格实测：那会给每一格挂一个 ResizeObserver，拖窗口 /
 * 叫出收起助手时每帧每格回调一次、再整墙重排（11-20 实测拖宽 400px 来回 2 个
 * 70–100ms 长任务 → 0 个）。卡的高度规则改了，`estimateSize` 必须跟着改。
 *
 * ⚠ 首帧（含 SSR）走非窗口化的静态网格渲染前 `GALLERY_GRID_SSR_ITEM_COUNT` 张：
 * `/gallery` 是公开可索引路由，窗口化会把内容从 SSR HTML 里拿掉。等客户端量到
 * 容器宽度后再切窗口化，两条路径的列宽与间距同源，切换时位置对得上。
 */
export function GalleryGrid({
  generations,
  emptyTitle,
  emptyDescription,
  emptyAction,
  emptyIcon,
  feedLabel,
  itemFallbackLabel,
  onOpen,
  onToggleLike,
}: GalleryGridProps) {
  const feedRef = useRef<HTMLElement>(null)
  const [metrics, setMetrics] = useState({
    containerWidth: 0,
    scrollMargin: 0,
  })

  useEffect(() => {
    const element = feedRef.current
    if (!element) return

    const readMetrics = (defer: boolean) => {
      // 取整：亚像素抖动（缩放、助手推挤的过渡帧）不算宽度变化，⛔ 为 0.3px 整墙重排。
      const containerWidth = Math.floor(element.getBoundingClientRect().width)
      // 列表在切换排序/筛选时会被父级藏起来（display:none），此时量到的是 0 宽、
      // 0 offsetTop。照单全收就会退回首帧的静态网格，而 ResizeObserver 之后
      // 不一定再补一次回调 —— 于是整页永远卡在 12 张。0 宽一律当作「没量到」。
      if (containerWidth <= 0) return
      const scrollMargin = element.offsetTop
      const apply = () =>
        setMetrics((previous) =>
          previous.containerWidth === containerWidth &&
          previous.scrollMargin === scrollMargin
            ? previous
            : { containerWidth, scrollMargin },
        )
      // 拖窗口 / 叫出收起助手时的宽度变化走 transition（与素材页 `useContainerWidth`
      // 同一条）：连续变宽时 React 可以丢掉过时的那一版整墙重排，⛔ 每帧同步重渲。
      if (defer) startTransition(apply)
      else apply()
    }

    // 首次量宽同步（⛔ 先画一帧静态网格再跳）。
    readMetrics(false)

    // ResizeObserver 与 window resize 同一帧里都会到：合成每帧最多量一次。
    let frame = 0
    const scheduleRead = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        readMetrics(true)
      })
    }

    const observer = new ResizeObserver(scheduleRead)
    observer.observe(element)
    window.addEventListener('resize', scheduleRead)

    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', scheduleRead)
    }
  }, [])

  const isPhone = useIsMobile()
  const isVirtualized = metrics.containerWidth > 0
  const columnCount = getColumnCount(metrics.containerWidth, isPhone)
  const gapX = GALLERY_GRID_GAP_X
  const columnWidth = isVirtualized
    ? (metrics.containerWidth - gapX * (columnCount - 1)) / columnCount
    : 0

  const estimateSize = useCallback(
    (index: number) => {
      const generation = generations[index]
      if (!generation || columnWidth <= 0) return 1
      // 卡没有描边、外框与页脚（卡片与详情 A），高度就是媒体的高：音频是方卡，其余按
      // 作品宽高比（与 `ImageCard` 的 `aspect-ratio` 同一条），⛔ 取整（缝会差半像素）。
      if (isAudioGenerationCard(generation)) return columnWidth
      const width = Math.max(generation.width, 1)
      const height = Math.max(generation.height, 1)
      return (columnWidth * height) / width
    },
    [generations, columnWidth],
  )

  /**
   * ⚠ virtual-core 的排版缓存只认 count / gap / lanes / scrollMargin / getItemKey 这些选项，
   * **不认 `estimateSize`**：列宽变了就换一个 `getItemKey` 引用（键照旧是作品 id，格子不重挂），
   * 同一次渲染里按新列宽重排（与素材页 `KreaAssetBrowser` 的 `getGridRowKey` 同一招）。
   * 也因此引用要稳：内联箭头 = 每次滚动渲染都把整墙位置从头再算一遍。
   */
  const getItemKey = useCallback(
    (index: number) => generations[index]?.id ?? index,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 故意按列宽换引用，见上
    [generations, columnWidth],
  )

  const virtualizer = useWindowVirtualizer({
    count: isVirtualized ? generations.length : 0,
    estimateSize,
    lanes: columnCount,
    gap: GALLERY_GRID_GAP_Y,
    overscan: GALLERY_GRID_OVERSCAN,
    scrollMargin: metrics.scrollMargin,
    getItemKey,
  })

  // Spatial keyboard navigation follows the visible grid positions.
  const handleGalleryKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const items = e.currentTarget.querySelectorAll<HTMLElement>(
        '[data-gallery-index]',
      )
      const current = document.activeElement as HTMLElement
      if (!current.matches('[data-gallery-index]')) return

      const nextItem = getSpatialNavigationTarget(
        Array.from(items),
        current,
        e.key,
      )

      if (nextItem) {
        e.preventDefault()
        nextItem.focus()
      }
    },
    [],
  )

  // 数据到了每张图在自己格里由糊变清：一批之内按「第几列 + 第几行」从左上往右下错开
  // （加载中 2026-10-08）。往下滚接上的那一批从它自己的第一行重新数。
  const batchStartOf = useRevealBatchStart(generations.length)

  const ssrGenerations = useMemo(
    () => generations.slice(0, GALLERY_GRID_SSR_ITEM_COUNT),
    [generations],
  )

  if (generations.length === 0) {
    return (
      <EmptyState
        icon={emptyIcon ?? <Sparkles aria-hidden />}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    )
  }

  if (!isVirtualized) {
    // 首帧 / SSR：静态网格。列数与间距要和上面那组常量逐档对齐（同样量图墙自己：
    // section 当容器、里面一层排格子；⚠ 根节点必须仍是同一个 section，切窗口化时
    // DOM 复用，上面的 ResizeObserver 才一直量在活节点上）。
    return (
      <section
        ref={feedRef}
        role="feed"
        aria-label={feedLabel}
        className="@container"
        onKeyDown={handleGalleryKeyDown}
      >
        <div className="grid grid-cols-2 items-start gap-2 max-md:@xl:grid-cols-3 @2xl:grid-cols-3 @4xl:grid-cols-4 2xl:@7xl:grid-cols-5 3xl:@7xl:grid-cols-6">
          {ssrGenerations.map((generation, index) => (
            <GalleryGridItem
              key={generation.id}
              generation={generation}
              index={index}
              total={generations.length}
              itemFallbackLabel={itemFallbackLabel}
              onOpen={onOpen}
              onToggleLike={onToggleLike}
              priority={index < 2}
              revealStep={revealStep(
                index % columnCount,
                Math.floor(index / columnCount),
              )}
            />
          ))}
        </div>
      </section>
    )
  }

  return (
    <section
      ref={feedRef}
      role="feed"
      aria-label={feedLabel}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
      onKeyDown={handleGalleryKeyDown}
    >
      {virtualizer.getVirtualItems().map((virtualItem) => {
        const generation = generations[virtualItem.index]
        if (!generation) return null
        const inBatch = virtualItem.index - batchStartOf(virtualItem.index)
        return (
          <div
            key={virtualItem.key}
            data-index={virtualItem.index}
            className="absolute top-0"
            style={{
              width: columnWidth,
              left: virtualItem.lane * (columnWidth + gapX),
              transform: `translateY(${virtualItem.start - metrics.scrollMargin}px)`,
            }}
          >
            <GalleryGridItem
              generation={generation}
              index={virtualItem.index}
              total={generations.length}
              itemFallbackLabel={itemFallbackLabel}
              onOpen={onOpen}
              onToggleLike={onToggleLike}
              priority={virtualItem.index < columnCount}
              revealStep={revealStep(
                virtualItem.lane,
                Math.floor(inBatch / columnCount),
              )}
            />
          </div>
        )
      })}
    </section>
  )
}

interface GalleryGridItemProps {
  generation: GenerationRecord
  index: number
  total: number
  itemFallbackLabel: string
  onOpen?: (generation: GenerationRecord) => void
  onToggleLike: (generation: GenerationRecord) => void
  priority: boolean
  revealStep: number
}

/**
 * 一格。⛔ 进场淡入：卡片一上来就占位、铺浅灰，图自己由糊变清（卡片与详情 A）——
 * 以前包的 BlurFade 让服务端渲染出来的卡是透明的，要等水合才看得见。
 */
const GalleryGridItem = memo(function GalleryGridItem({
  generation,
  index,
  total,
  itemFallbackLabel,
  onOpen,
  onToggleLike,
  priority,
  revealStep,
}: GalleryGridItemProps) {
  return (
    <div
      role="article"
      tabIndex={0}
      aria-posinset={index + 1}
      aria-setsize={total}
      aria-label={generation.prompt?.slice(0, 80) || itemFallbackLabel}
      data-gallery-index={index}
      // 助手「看屏」认得出这一格（画廊开着时报给它，`assistant-screen-scan`）。
      {...screenItemProps(
        'gallery',
        generation.id,
        getGenerationThumbnailUrl(generation),
        generationScreenAbout(generation),
      )}
      className="rounded-xl focus-visible:outline-none focus-visible:shadow-focus"
    >
      <ImageCard
        generation={generation}
        priority={priority}
        revealStep={revealStep}
        onOpen={onOpen}
        onToggleLike={onToggleLike}
      />
    </div>
  )
})
