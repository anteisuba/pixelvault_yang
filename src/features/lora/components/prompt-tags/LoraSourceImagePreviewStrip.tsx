'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import {
  LORA_CARD_SOURCE_IMAGE_WIDTH,
  LORA_DETAIL_IMAGE_WIDTH,
} from '@/constants/lora'
import { civitaiDisplayImageUrl } from '@/features/lora/core'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { MEDIA_TILE_CLASS } from '@/components/ui/media-tile'
import { ImagePreviewDialog } from '@/components/business/ImagePreviewDialog'
import type { CivitaiPreviewImage } from '@/types'

interface LoraSourceImagePreviewStripProps {
  assetName: string
  previewImages: readonly CivitaiPreviewImage[]
  /**
   * 方案 B：作者 model.description 的纯文本。无配方兜底时原样展示 + 复制，
   * 不做任何解析/猜测（用户明确要零误判）。
   */
  descriptionText?: string | null
  disabled?: boolean
  /** `band` = 桌面生成台 B 的来源图带（提示在带子头上，缩略图放大一档）。 */
  size?: 'strip' | 'band'
}

/**
 * 无配方兜底：当某把 LoRA 的作者示例图没带 prompt 元数据（无法「一键同款」）时，
 * 把作者写的东西尽量摆出来 —— (1) 静态示例图当**纯预览图**（点开看大图），
 * (2) 作者描述**原样文本 + 复制按钮**（推荐词常写在描述里，用户自己挑着复制）。
 * 都不涉及生成/配方解析。区别于 LoraSourceRecipeStrip（后者的图都带可复刻 prompt）。
 */
export function LoraSourceImagePreviewStrip({
  assetName,
  previewImages,
  descriptionText,
  disabled,
  size = 'strip',
}: LoraSourceImagePreviewStripProps) {
  const band = size === 'band'
  const t = useTranslations('LoraPromptControl.generate')
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  // 来源图带里作者描述默认收成一行（次要信息收起，⛔ 整段 markdown 铺在舞台上）。
  const [descriptionOpen, setDescriptionOpen] = useState(false)
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null)

  const trimmedDescription = descriptionText?.trim() || ''
  const hasPreviews = previewImages.length > 0
  const hasDescription = trimmedDescription.length > 0

  if (!hasPreviews && !hasDescription) return null

  return (
    <div className={cn('space-y-2.5', !band && 'mt-2.5')}>
      {hasPreviews ? (
        <div>
          {band ? null : (
            <p className="text-2xs leading-relaxed text-muted-foreground">
              {t('previewOnlyHint')}
            </p>
          )}
          <div
            className={cn(
              'lora-scrollbar-hide flex overflow-x-auto',
              band ? '-m-0.5 gap-2.5 p-0.5' : 'mt-1 gap-1.5 pb-1',
            )}
          >
            {previewImages.map((image, idx) => {
              return (
                <button
                  key={image.imageUrl}
                  type="button"
                  disabled={disabled}
                  onClick={(event) => {
                    previewTriggerRef.current = event.currentTarget
                    setPreviewIndex(idx)
                  }}
                  aria-label={t('sourceImagePreviewLabel', {
                    name: assetName,
                    n: idx + 1,
                  })}
                  className={cn(
                    MEDIA_TILE_CLASS,
                    'touch-target shrink-0 cursor-zoom-in focus-visible:outline-none focus-visible:shadow-focus',
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={civitaiDisplayImageUrl(
                      image.imageUrl,
                      LORA_CARD_SOURCE_IMAGE_WIDTH,
                    )}
                    alt=""
                    loading="lazy"
                    className={cn(
                      'object-cover',
                      band ? 'h-22 w-16.5' : 'h-24 w-20',
                    )}
                  />
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {hasDescription && band ? (
        <div className="flex min-w-0 items-start gap-2 text-2sm">
          <span className="shrink-0 pt-1.5 text-muted-foreground">
            {t('descriptionShort')}
          </span>
          <p
            className={cn(
              'min-w-0 flex-1 break-words pt-1.5 text-ink-2',
              descriptionOpen
                ? 'max-h-40 overflow-y-auto overscroll-contain whitespace-pre-wrap'
                : 'truncate',
            )}
          >
            {descriptionOpen
              ? trimmedDescription
              : trimmedDescription.replace(/\s+/g, ' ')}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDescriptionOpen((open) => !open)}
            aria-expanded={descriptionOpen}
          >
            {descriptionOpen
              ? t('descriptionCollapse')
              : t('descriptionExpand')}
          </Button>
          <CopyButton
            text={trimmedDescription}
            label={t('descriptionCopy')}
            variant="ghost"
          />
        </div>
      ) : hasDescription ? (
        <div className="rounded-12 bg-muted p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-2xs text-muted-foreground">
              {t('descriptionLabel')}
            </p>
            <CopyButton
              text={trimmedDescription}
              label={t('descriptionCopy')}
              variant="ghost"
              className="-my-1.5 -mr-1.5"
            />
          </div>
          <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-2sm leading-normal text-ink-2">
            {trimmedDescription}
          </p>
        </div>
      ) : null}

      <ImagePreviewDialog
        images={previewImages.map((image, idx) => ({
          url: civitaiDisplayImageUrl(image.imageUrl, LORA_DETAIL_IMAGE_WIDTH),
          alt: t('sourceImageAlt', { name: assetName, n: idx + 1 }),
        }))}
        openIndex={previewIndex}
        onClose={() => setPreviewIndex(null)}
        closeLabel={t('sourceImagePreviewClose')}
        description={t('sourceImagePreviewDescription')}
        returnFocusRef={previewTriggerRef}
      />
    </div>
  )
}
