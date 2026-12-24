'use client'
/* eslint-disable @next/next/no-img-element -- recent-asset thumbnails are remote URLs */

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Library, UploadCloud, X } from '@/components/icons'

import { GENERATION_REVIEW_STATE_IDS } from '@/constants/assistant-operator'
import { STUDIO_ASSISTANT_RECENT_ASSETS } from '@/constants/studio'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { fetchGalleryImages } from '@/lib/api-client'
import { getImageFileFromDataTransfer } from '@/lib/image-input'
import { cn } from '@/lib/utils'
import type { GenerationRecord } from '@/types'

interface ImagePickerPopoverBodyProps {
  /** 鼠标上那一句（能拖、能粘贴）；触屏上换成本组件自己的「上传图片」。 */
  dropHint: string
  recentLabel: string
  recentEmptyLabel: string
  openLibraryLabel: string
  onPickFile: () => void
  onDropFile: (file: File) => void
  onPickAsset: (generation: GenerationRecord) => void
  onOpenLibrary: () => void
  /** Disables every add source while keeping existing previews removable. */
  disabledReason?: string
  /** Rendered above the dropzone — e.g. a multi-image preview strip. */
  headerSlot?: ReactNode
  /** Rendered below the "open library" row — e.g. the assistant's video slot. */
  footerSlot?: ReactNode
  className?: string
}

/**
 * ImagePickerPopoverBody — shared image-source popover: drag/paste/click
 * dropzone + recent-assets grid + "open library" fallback. Originally the
 * assistant dock's picker body (2026-07-07 D4); promoted to studio-shared
 * so every image-input chip converges on one UI (docs/references/pages/assistant-shell.md
 * Slice C). All paths only ever call back into the host — this component
 * never triggers generation itself.
 */
export function ImagePickerPopoverBody({
  dropHint,
  recentLabel,
  recentEmptyLabel,
  openLibraryLabel,
  onPickFile,
  onDropFile,
  onPickAsset,
  onOpenLibrary,
  disabledReason,
  headerSlot,
  footerSlot,
  className,
}: ImagePickerPopoverBodyProps) {
  const t = useTranslations('ImageChip')
  const [assets, setAssets] = useState<GenerationRecord[] | null>(null)
  /** 审核态住操作员 store（切片 Y）—— 这里只读，⛔ 不在选择器里改它。 */
  const reviewStates = useStudioOperatorSelector((state) => state.reviewStates)
  const [isDragOver, setIsDragOver] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchGalleryImages(1, STUDIO_ASSISTANT_RECENT_ASSETS, {
      mine: true,
      type: ['image'],
      sort: 'newest',
    }).then((result) => {
      if (cancelled) return
      setAssets(result.success ? (result.data?.generations ?? []) : [])
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (disabledReason) return
    const file = getImageFileFromDataTransfer(event.clipboardData)
    if (!file) return
    event.preventDefault()
    onDropFile(file)
  }

  return (
    <div
      tabIndex={0}
      onPaste={handlePaste}
      onClick={(event) => event.stopPropagation()}
      className={cn('space-y-3 focus:outline-none', className)}
    >
      {headerSlot}

      <div
        aria-disabled={Boolean(disabledReason) || undefined}
        className="space-y-3"
      >
        {disabledReason ? (
          <p role="status" className="text-2xs text-muted-foreground">
            {disabledReason}
          </p>
        ) : null}

        <button
          type="button"
          disabled={Boolean(disabledReason)}
          onClick={onPickFile}
          onDragOver={(event) => {
            if (disabledReason) return
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            setIsDragOver(true)
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(event) => {
            if (disabledReason) return
            event.preventDefault()
            setIsDragOver(false)
            const file = getImageFileFromDataTransfer(event.dataTransfer)
            if (file) onDropFile(file)
          }}
          className={cn(
            'touch-target-y flex min-h-16 w-full flex-col items-center justify-center gap-1 rounded-12 border border-dashed border-border px-3 py-3 text-2xs text-muted-foreground transition-colors hover:tint-hover hover:text-foreground',
            isDragOver &&
              'border-2 border-foreground bg-muted font-semibold text-foreground',
          )}
        >
          <UploadCloud className="size-4" />
          <span className="coarse:hidden">{dropHint}</span>
          <span className="hidden coarse:inline">{t('dropHintTouch')}</span>
        </button>

        <div className="space-y-1.5">
          <p className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
            {recentLabel}
          </p>
          {assets === null ? (
            /* 加载中 = 与真格子同形的灰块（11-19 真机走查：这一段空着约 3 秒，像坏了）。
               格数 = 要取的张数，到了原位换成真图，⛔ 布局跳。 */
            <div
              aria-busy
              data-testid="image-picker-recent-skeleton"
              className="grid grid-cols-4 gap-1.5"
            >
              {Array.from(
                { length: STUDIO_ASSISTANT_RECENT_ASSETS },
                (_, i) => (
                  <Skeleton key={i} className="aspect-square rounded-lg" />
                ),
              )}
            </div>
          ) : assets.length === 0 ? (
            <p className="py-3 text-center text-2xs text-muted-foreground">
              {recentEmptyLabel}
            </p>
          ) : (
            <div className="grid grid-cols-4 gap-1.5">
              {assets.map((generation) => {
                /**
                 * ⭐ 用户判过「已否」的那几张**看得出来**（切片 Y）：降灰 + 一个叉。
                 * ⛔ 不禁用、也不从格子里摘掉 —— 它照旧能当普通参考图，被拒的只有
                 * 首帧 / 尾帧两个角色（见 `StudioVideoAssetRail`）。
                 */
                const blocked =
                  reviewStates[generation.id] ===
                  GENERATION_REVIEW_STATE_IDS.blocked
                return (
                  <button
                    key={generation.id}
                    type="button"
                    data-blocked={blocked}
                    disabled={Boolean(disabledReason)}
                    onClick={() => onPickAsset(generation)}
                    className="group touch-target relative aspect-square overflow-hidden rounded-lg border border-border/60 bg-muted focus-visible:outline-none focus-visible:shadow-focus"
                  >
                    <img
                      src={generation.url}
                      alt=""
                      loading="lazy"
                      className={cn(
                        'size-full object-cover transition-transform duration-base group-hover:scale-105',
                        blocked && 'opacity-45 grayscale',
                      )}
                    />
                    {blocked ? (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-0 grid place-items-center"
                      >
                        {/* 🔬 contrast-check（2026-09-07）：`status-risk` 对卡背
                         **6.54 / 5.55**（浅 / 深）——信息性图形 3:1，两档都过。 */}
                        <X
                          className="size-5 text-status-risk"
                          strokeWidth={1.5}
                        />
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onOpenLibrary}
          disabled={Boolean(disabledReason)}
          className="w-full"
        >
          <Library className="size-3.5" />
          {openLibraryLabel}
        </Button>
      </div>

      {footerSlot}
    </div>
  )
}
