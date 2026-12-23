'use client'

import {
  AlertCircle,
  Check,
  FolderInput,
  Music2,
  RotateCcw,
  X,
} from '@/components/icons'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'
import type { UploadQueueItem } from '@/features/assets/hooks/use-asset-upload-queue'
import { flattenFolderTree, folderIndentPx } from '@/lib/folder-tree'
import { cn } from '@/lib/utils'
import type { ProjectRecord } from '@/types'

/**
 * 上传队列面板 —— `docs/references/pages/assets.md` §7「上传队列」。
 *
 * 右下常驻（手机贴底通栏）：标题 + `N 项 · N 完成 · N 失败` + **落夹目标可改**
 * + 逐项（缩略图 / 文件名 / 进度条 / 结果）+ 失败项行内「重试」+ 底部
 * 「全部重试 / 清除已完成」。⛔ 不再只用一个全局 `isUploading` + toast。
 */

interface AssetUploadQueuePanelProps {
  items: UploadQueueItem[]
  doneCount: number
  errorCount: number
  projects: ProjectRecord[]
  /** 队列当前的落夹目标（取第一项未完成的）。 */
  targetProjectId: string | null
  onChangeTarget: (projectId: string | null) => void
  onRetry: (id: string) => void
  onRetryAll: () => void
  onRemove: (id: string) => void
  onClearCompleted: () => void
  /** 完成项点「查看」—— 跳到它所在的范围。 */
  onReveal: (item: UploadQueueItem) => void
  className?: string
}

export function AssetUploadQueuePanel({
  items,
  doneCount,
  errorCount,
  projects,
  targetProjectId,
  onChangeTarget,
  onRetry,
  onRetryAll,
  onRemove,
  onClearCompleted,
  onReveal,
  className,
}: AssetUploadQueuePanelProps) {
  const t = useTranslations('AssetsPage')
  if (items.length === 0) return null

  const targetName =
    projects.find((project) => project.id === targetProjectId)?.name ??
    t('sidebarUnassigned')
  const hasPending = items.some((item) => item.status !== 'done')

  return (
    <section
      aria-label={t('uploadQueueTitle')}
      // 手机贴在底部安全区上沿（`bottom-safe-bottom`），桌面回到右下角。
      className={cn(
        'fixed bottom-safe-bottom right-0 z-40 w-full rounded-t-12 bg-popover shadow-pop sm:right-4 sm:mb-4 sm:w-80 sm:rounded-12 lg:bottom-4 lg:mb-0',
        className,
      )}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-2sm font-semibold text-foreground">
          {t('uploadQueueTitle')}
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {t('uploadQueueSummary', {
            total: items.length,
            done: doneCount,
            failed: errorCount,
          })}
        </span>
      </header>

      {/* 落夹目标可改 —— 只影响还没开传的项（传完的那是「移动」，不是这里的事）。 */}
      {hasPending && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="touch-target-y flex h-8 w-full items-center gap-1.5 border-b border-border px-3 text-2xs text-ink-2 transition-colors duration-fast ease-standard hover:tint-hover hover:text-foreground"
            >
              <FolderInput className="size-3 shrink-0" />
              <span className="min-w-0 truncate">
                {t('uploadQueueTarget', { folder: targetName })}
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-64 overflow-y-auto"
          >
            <DropdownMenuItem onClick={() => onChangeTarget(null)}>
              {t('sidebarUnassigned')}
            </DropdownMenuItem>
            {projects.length > 0 && <DropdownMenuSeparator />}
            {/* 与左栏同一棵树、同一个顺序，照层缩进（层数不限）。 */}
            {flattenFolderTree(projects).map(({ folder: project, depth }) => (
              <DropdownMenuItem
                key={project.id}
                onClick={() => onChangeTarget(project.id)}
                // 层深是算出来的数，只能走行内样式（见 FOLDER_TREE_INDENT）。
                style={{ paddingLeft: folderIndentPx('menu', depth) }}
              >
                <span className="truncate">{project.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <ul className="studio-scrollbar max-h-56 overflow-y-auto">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 px-3 py-1.5 text-2xs"
          >
            {item.mimeType.startsWith('audio/') ? (
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
                <Music2 className="size-3.5 text-muted-foreground" />
              </span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- local object URL
              <img
                src={item.previewUrl}
                alt=""
                className="size-7 shrink-0 rounded-md border border-border object-cover"
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-foreground">
                {item.fileName}
              </span>
              {item.status === 'uploading' && (
                <Progress
                  value={item.progress}
                  aria-label={item.fileName}
                  className="mt-0.5 h-1 bg-muted"
                />
              )}
              {item.status === 'error' && (
                <span className="block truncate text-status-risk">
                  {item.error ?? t('uploadFailed')}
                </span>
              )}
            </span>
            {item.status === 'uploading' && (
              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                {item.progress}%
              </span>
            )}
            {item.status === 'done' && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => onReveal(item)}
              >
                <Check />
                {t('uploadQueueReveal')}
              </Button>
            )}
            {item.status === 'error' && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => onRetry(item.id)}
                aria-label={t('uploadQueueRetry')}
              >
                <RotateCcw />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => onRemove(item.id)}
              aria-label={t('uploadQueueRemove')}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>

      <footer className="flex items-center gap-2 border-t border-border px-3 py-1.5">
        {errorCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onRetryAll}
            className="-ml-2 text-status-risk hover:text-status-risk"
          >
            <AlertCircle />
            {t('uploadQueueRetryAll')}
          </Button>
        )}
        {doneCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClearCompleted}
            className="-mr-2.5 ml-auto"
          >
            {t('uploadQueueClearDone')}
          </Button>
        )}
      </footer>
    </section>
  )
}
