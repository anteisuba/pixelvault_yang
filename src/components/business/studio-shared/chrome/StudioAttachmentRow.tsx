'use client'
/* eslint-disable @next/next/no-img-element -- 挂上的图是 R2 / 图库 / 本地 blob 地址 */

import { useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { motionTransition } from '@/constants/motion'
import { cn } from '@/lib/utils'
import { ChevronDown, Image as ImageIcon, X } from '@/components/icons'
import { ImagePreviewDialog } from '@/components/business/ImagePreviewDialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

interface StudioAttachmentRowProps {
  /** 图还没取到 = null，画一格占位。 */
  imageUrl: string | null
  name: string
  /** 名字底下那行灰字：强度 / 花费 / 从哪来。 */
  detail?: ReactNode
  /** 灰字后面的一句提醒（这个模型不认这一类）。 */
  warning?: string
  /** 这一次不会发出去（超出张数 / 模型不收）：整行变淡。 */
  inactive?: boolean
  /** 缩略图右下的小角标（来自角色卡）。 */
  badge?: ReactNode
  /** 给了 = 点缩略图看大图。 */
  previewLabel?: string
  /** 它自己的设置（强度 · 遮罩 · 类型）；给了 `onOpenChange` 才能点开。 */
  settings?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  removeLabel: string
  onRemove: () => void
  disabled?: boolean
  testId?: string
}

/** 台输入卡里挂着的图：一张一行（进场 / 离场都推着别的行走）。放进 `StudioAttachmentList`。 */
export function StudioAttachmentRow({
  imageUrl,
  name,
  detail,
  warning,
  inactive = false,
  badge,
  previewLabel,
  settings,
  open = false,
  onOpenChange,
  removeLabel,
  onRemove,
  disabled = false,
  testId,
}: StudioAttachmentRowProps) {
  const t = useTranslations('ImageChip')
  const reducedMotion = useReducedMotion()
  const [previewing, setPreviewing] = useState(false)
  const thumbRef = useRef<HTMLButtonElement>(null)
  const transition = motionTransition('base', reducedMotion)

  const thumb = (
    <span className="relative block size-11 shrink-0 overflow-hidden rounded-lg bg-muted ring-1 ring-border ring-inset">
      {imageUrl ? (
        <img
          src={imageUrl}
          alt=""
          className={cn('size-full object-cover', inactive && 'grayscale')}
        />
      ) : (
        <span className="grid size-full place-items-center text-muted-foreground">
          <ImageIcon className="size-4" aria-hidden />
        </span>
      )}
      {badge ? (
        <span className="absolute right-0 bottom-0 grid size-4 place-items-center rounded-tl-md bg-foreground text-background">
          {badge}
        </span>
      ) : null}
    </span>
  )
  const words = (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-2sm font-semibold text-foreground">
        {name}
      </span>
      {detail || warning ? (
        <span className="block truncate text-2xs tabular-nums text-muted-foreground">
          {detail}
          {warning ? (
            <span className="text-status-risk">
              {detail ? ' · ' : null}
              {warning}
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  )
  const separateThumb = previewLabel !== undefined && imageUrl !== null

  return (
    <motion.li
      initial={{ height: 0, opacity: 0, y: reducedMotion ? 0 : 8 }}
      animate={{ height: 'auto', opacity: 1, y: 0 }}
      exit={{ height: 0, opacity: 0 }}
      transition={transition}
      data-testid={testId}
      className="-mx-1 overflow-hidden px-1"
    >
      <div
        className={cn(
          'flex items-center gap-2.5 pb-2',
          inactive && 'opacity-55',
        )}
      >
        {separateThumb ? (
          <button
            ref={thumbRef}
            type="button"
            aria-label={previewLabel}
            onClick={() => setPreviewing(true)}
            className="touch-target-y relative shrink-0 cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:shadow-focus"
          >
            {thumb}
          </button>
        ) : null}
        {onOpenChange ? (
          <button
            type="button"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => onOpenChange(!open)}
            className="touch-target-y relative flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:shadow-focus"
          >
            {separateThumb ? null : thumb}
            {words}
            <ChevronDown
              aria-hidden
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform duration-base ease-standard',
                open && 'rotate-180',
              )}
            />
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {separateThumb ? null : thumb}
            {words}
          </div>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={removeLabel}
          onClick={onRemove}
        >
          <X aria-hidden />
        </Button>
      </div>
      {settings ? (
        // 收着也留在树里：里面的遮罩键要自己清掉对不上底图的旧遮罩。
        <motion.div
          initial={false}
          animate={
            open ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }
          }
          transition={transition}
          inert={!open}
          className="overflow-hidden"
        >
          <div className="flex flex-col gap-3 px-1 pt-1 pb-3">{settings}</div>
        </motion.div>
      ) : null}
      {separateThumb ? (
        <ImagePreviewDialog
          images={[{ url: imageUrl, alt: previewLabel }]}
          openIndex={previewing ? 0 : null}
          onClose={() => setPreviewing(false)}
          closeLabel={t('closeReferencePreview')}
          description={t('previewReferenceDescription')}
          returnFocusRef={thumbRef}
        />
      ) : null}
    </motion.li>
  )
}

/** 还在上传的那几张：占住它们要落的那一行，传完原位换成图。 */
export function StudioAttachmentPendingRow({ label }: { label: string }) {
  const reducedMotion = useReducedMotion()
  return (
    <motion.li
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={motionTransition('base', reducedMotion)}
      data-testid="attachment-pending"
      className="-mx-1 overflow-hidden px-1"
    >
      <div
        role="status"
        className="flex items-center gap-2.5 pb-2 text-2sm text-muted-foreground"
      >
        <span className="grid size-11 shrink-0 place-items-center rounded-lg border border-dashed border-border">
          <Spinner aria-hidden="true" className="size-4" />
        </span>
        {label}
      </div>
    </motion.li>
  )
}

/**
 * 一组挂着的图，直接放 `StudioAttachmentRow`，各自给 `key`。排在输入框里字的**上面**
 * （ui-spec §9「输入框」），上传的、挑的、还在传的都在这里。
 *
 * 每一行自带下方 8px；宿主那一栏是 `gap-*` 排的，用 `className` 的负下边距把自己后面那道
 * 缝吃掉 —— 空着的时候才一点地方都不占，进出也不会在最后一帧跳一下。
 */
export function StudioAttachmentList({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <ul className={cn('flex min-w-0 shrink-0 flex-col', className)}>
      <AnimatePresence initial={false}>{children}</AnimatePresence>
    </ul>
  )
}
