'use client'

import { Download } from '@/components/icons'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import {
  MEDIA_TILE_PILL_CLASS,
  MEDIA_TILE_ROUND_CLASS,
} from '@/components/ui/media-tile'
import { RollingNumber } from '@/components/ui/rolling-number'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

interface ImageCardActionsProps {
  liked: boolean
  likeCount: number
  isLikePending: boolean
  isDownloading: boolean
  onLike: (e: React.MouseEvent) => void
  onDownload: (e: React.MouseEvent) => void
  likeLabel: string
  unlikeLabel: string
  downloadLabel: string
  /**
   * 触屏没有 hover：这一排在 `pointer: coarse` 上整条不渲染，操作改走详情弹窗
   * （ui-defaults §5「hover 态改为按压态 / 省略」）。⛔ 不退化成常驻图标。
   */
  hiddenOnCoarse?: boolean
}

/**
 * 画廊卡右上角的 ♥ · 下载（卡片与详情 A）：图上那一家 28 的白键（`ui/media-tile`），
 * 悬停 / 键盘进到这一格才出；命中区跟着透明度一起开关，看不见的东西点不到。
 */
export function ImageCardActions({
  liked,
  likeCount,
  isLikePending,
  isDownloading,
  onLike,
  onDownload,
  likeLabel,
  unlikeLabel,
  downloadLabel,
  hiddenOnCoarse = false,
}: ImageCardActionsProps) {
  return (
    <div
      className={cn(
        'card-actions absolute right-2.5 top-2.5 z-10 flex gap-1.5 opacity-0 max-sm:right-1.5 max-sm:top-1.5 max-sm:gap-1',
        'pointer-events-none transition-opacity duration-fast ease-linear group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100',
        hiddenOnCoarse && 'coarse:hidden',
      )}
    >
      <button
        type="button"
        onClick={onLike}
        disabled={isLikePending}
        aria-pressed={liked}
        className={cn(
          MEDIA_TILE_PILL_CLASS,
          'touch-target-y min-w-7 justify-center gap-1 px-2',
        )}
        aria-label={liked ? unlikeLabel : likeLabel}
      >
        <FavoriteBookmark saved={liked} />
        {likeCount > 0 && <LikeCount count={likeCount} />}
      </button>
      <button
        type="button"
        onClick={onDownload}
        disabled={isDownloading}
        // 下载中这颗键不变淡：里面那三个点就是状态。
        className={cn(
          MEDIA_TILE_ROUND_CLASS,
          'touch-target disabled:opacity-100',
        )}
        aria-label={downloadLabel}
      >
        {isDownloading ? <Spinner size="sm" /> : <Download aria-hidden />}
      </button>
    </div>
  )
}

/**
 * ♥ 旁的数：变了就滚到新值，只滚变了的那几位（`RollingNumber`，动效样片 K）；
 * 第一次画出来不滚。卡片与查看器共用这一颗。
 */
export function LikeCount({ count }: { count: number }) {
  return <RollingNumber value={count} className="font-mono" />
}
