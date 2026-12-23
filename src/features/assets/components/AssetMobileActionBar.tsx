'use client'

import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import {
  Bookmark,
  Download,
  FolderInput,
  Globe,
  Trash2,
} from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

const ACTION_CLASS =
  'flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-0.5 text-2xs text-foreground outline-none transition-[opacity,background-color,color,scale] duration-fast ease-standard focus-visible:shadow-focus active:scale-98 disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none [&>svg]:size-5'

/**
 * 手机素材页多选时底部浮出的五格动作胶囊：
 * 加入文件夹 · 下载 · 收藏 · 发布 · 删除（删除的确认框由宿主弹）。
 */
export function AssetMobileActionBar({
  open,
  count,
  pending,
  downloading,
  downloadProgress,
  favoriting,
  publishing,
  publishBlocked,
  publishBlockedNoteId,
  addToFolder,
  onDownload,
  onFavorite,
  onPublish,
  onDelete,
}: {
  open: boolean
  count: number
  /** 有批量请求在飞：五格都不接。 */
  pending: boolean
  downloading: boolean
  downloadProgress?: { done: number; total: number } | null
  favoriting: boolean
  publishing: boolean
  /** 选中的全是「先搜再画」出的图：发布置灰，原因写在栏上方。 */
  publishBlocked: boolean
  publishBlockedNoteId?: string
  /** 「加入文件夹」弹层：拿这一格的按钮当 trigger 包起来（同 PC 那颗 `AssetAddToFolderPanel`）。 */
  addToFolder: (trigger: ReactNode) => ReactNode
  onDownload: () => void
  onFavorite: () => void
  onPublish: () => void
  onDelete: () => void
}) {
  const t = useTranslations('AssetsPage')
  if (!open) return null
  const empty = count === 0
  const downloadLabel =
    downloading && downloadProgress && downloadProgress.total > 1
      ? `${downloadProgress.done}/${downloadProgress.total}`
      : t('bulkDownload')

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-safe-bottom z-40 flex justify-center md:hidden">
      <div
        role="toolbar"
        aria-label={t('selectedCount', { count })}
        data-testid="asset-mobile-action-bar"
        className="pointer-events-auto grid h-14 w-full max-w-md grid-cols-5 items-stretch rounded-full bg-popover p-1 shadow-pop"
      >
        {addToFolder(
          <button
            type="button"
            disabled={pending || empty}
            className={cn(
              'touch-target-y',
              ACTION_CLASS,
              'data-[state=open]:bg-muted',
            )}
          >
            <FolderInput />
            <span className="max-w-full truncate">{t('addToFolder')}</span>
          </button>,
        )}
        <button
          type="button"
          onClick={onDownload}
          disabled={pending || empty}
          className={cn('touch-target-y', ACTION_CLASS)}
        >
          {downloading ? <Spinner size="sm" /> : <Download />}
          <span className="max-w-full truncate tabular-nums">
            {downloadLabel}
          </span>
        </button>
        <button
          type="button"
          onClick={onFavorite}
          disabled={pending || empty}
          className={cn('touch-target-y', ACTION_CLASS)}
        >
          {favoriting ? <Spinner size="sm" /> : <Bookmark />}
          <span className="max-w-full truncate">{t('bulkFavorite')}</span>
        </button>
        <button
          type="button"
          onClick={onPublish}
          disabled={pending || empty || publishBlocked}
          aria-describedby={publishBlocked ? publishBlockedNoteId : undefined}
          className={cn('touch-target-y', ACTION_CLASS)}
        >
          {publishing ? <Spinner size="sm" /> : <Globe />}
          <span className="max-w-full truncate">{t('bulkPublishShort')}</span>
        </button>
        <button
          type="button"
          onClick={onDelete}
          disabled={pending || empty}
          className={cn('touch-target-y', ACTION_CLASS, 'text-status-risk')}
        >
          <Trash2 />
          <span className="max-w-full truncate">{t('bulkDelete')}</span>
        </button>
      </div>
    </div>
  )
}
