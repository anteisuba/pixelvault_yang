'use client'
/* eslint-disable @next/next/no-img-element -- 最近的图是 R2 上的缩略图地址 */

import {
  useRef,
  type ChangeEvent,
  type ClipboardEvent,
  type ReactNode,
} from 'react'
import { useTranslations } from 'next-intl'

import { GENERATION_REVIEW_STATE_IDS } from '@/constants/assistant-operator'
import { useRecentImages } from '@/hooks/use-recent-images'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { getImageFileFromDataTransfer } from '@/lib/image-input'
import { cn } from '@/lib/utils'
import type { GenerationRecord } from '@/types'
import { Images, Paperclip, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  StudioAddMenuDivider,
  StudioAddMenuItem,
} from '@/components/business/studio-shared/StudioAddMenuRows'

/** 最近那一排摆几张（256 宽的菜单正好一行）。 */
const RECENT_IMAGE_COUNT = 5

const RECENT_SLOTS = Array.from(
  { length: RECENT_IMAGE_COUNT },
  (_, index) => index,
)

/** 「＋」菜单顶上：最近的图 +「全部」（去素材库）。 */
export function RecentImagesRow({
  bench,
  disabled = false,
  onPick,
  onOpenLibrary,
}: {
  bench: boolean
  disabled?: boolean
  onPick: (generation: GenerationRecord) => void
  onOpenLibrary: () => void
}) {
  const t = useTranslations('ImageChip.menu')
  const { images, failed } = useRecentImages()
  /** 审核态住操作员 store —— 这里只读：「已否」的那几张看得出来，⛔ 不禁用、不摘掉。 */
  const reviewStates = useStudioOperatorSelector((state) => state.reviewStates)
  const cellClass = bench
    ? 'size-10 shrink-0 rounded-md'
    : 'aspect-square min-w-0 flex-1 rounded-12'

  return (
    <div>
      <div
        className={cn(
          'flex items-center justify-between',
          bench ? 'px-2.5 pt-0.5 pb-1' : 'min-h-8.5 px-1.5',
        )}
      >
        <span
          className={cn(
            'text-muted-foreground',
            bench ? 'text-2xs' : 'text-xs',
          )}
        >
          {t('recent')}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          data-testid="image-source-all"
          onClick={onOpenLibrary}
          className="-mr-2"
        >
          {t('all')}
        </Button>
      </div>
      <div
        data-testid="image-source-recent"
        aria-busy={images === null && !failed}
        className={cn(
          'flex',
          bench
            ? 'min-h-12 gap-1.5 px-2.5 pb-1.5'
            : 'min-h-14 gap-2 px-1.5 pb-2',
        )}
      >
        {images === null && !failed ? (
          RECENT_SLOTS.map((slot) => (
            <Skeleton key={slot} className={cellClass} />
          ))
        ) : images === null || images.length === 0 ? (
          <span className="self-center text-2xs text-muted-foreground">
            {failed ? t('failed') : t('empty')}
          </span>
        ) : (
          RECENT_SLOTS.map((slot) => {
            const generation = images[slot]
            // 不满一排：空位留着，图还是那么大（⛔ 一张图撑满整行）。
            if (!generation)
              return bench ? null : (
                <span key={slot} aria-hidden className="min-w-0 flex-1" />
              )
            const blocked =
              reviewStates[generation.id] ===
              GENERATION_REVIEW_STATE_IDS.blocked
            return (
              <button
                key={generation.id}
                type="button"
                disabled={disabled}
                data-blocked={blocked}
                data-testid="image-source-recent-item"
                aria-label={t('attachRecent', { index: slot + 1 })}
                onClick={() => onPick(generation)}
                className={cn(
                  'touch-target relative overflow-hidden bg-muted transition-transform duration-fast ease-standard active:scale-98 focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none',
                  cellClass,
                )}
              >
                <img
                  src={generation.thumbnailUrl ?? generation.url}
                  alt=""
                  className={cn(
                    'size-full object-cover',
                    blocked && 'opacity-45 grayscale',
                  )}
                />
                {blocked ? (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-0 grid place-items-center"
                  >
                    <X className="size-4 text-status-risk" />
                  </span>
                ) : null}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

export interface ImageSourceMenuProps {
  /** `true` = 桌面浮层的紧凑行；`false` = 手机抽屉的大行。 */
  bench: boolean
  /** 已经挂了几张、这个型号最多几张；`max` 为 null = 不限（一直能加）。 */
  count: number
  max: number | null
  disabled?: boolean
  /** 一次能选几个文件；只收一张的地方（3D）给 false。 */
  multiple?: boolean
  onFiles: (files: File[]) => void
  onPickAsset: (generation: GenerationRecord) => void
  /** 素材库弹窗由宿主挂在菜单**外面**，收起菜单时它不跟着卸载。 */
  onOpenLibrary: () => void
  /** 选定了一样 —— 宿主收起自己的菜单。 */
  onDone: () => void
  /** 接在「上传图片」后面的那几行（视频台：参考视频 · 音频）。 */
  children?: ReactNode
}

/**
 * 「往这里加图」的那一段：最近的图 · 从素材挑图 · 上传图片。图片 / 视频 / LoRA / 标签 / 3D
 * 五个台的「＋」都是它（owner 2026-12-25），助手的「＋」用同一排图和同一种行。
 * ⛔ 任何一个台自己再画一份加图的面板。挂上的图一律出现在输入框里字的上面，不在菜单里。
 */
export function ImageSourceMenu({
  bench,
  count,
  max,
  disabled = false,
  multiple = true,
  onFiles,
  onPickAsset,
  onOpenLibrary,
  onDone,
  children,
}: ImageSourceMenuProps) {
  const t = useTranslations('ImageChip.menu')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const full = max !== null && count >= max
  const locked = disabled || full

  const take = (files: File[]) => {
    onDone()
    if (files.length > 0) onFiles(files)
  }
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    take(files)
  }
  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (locked) return
    const file = getImageFileFromDataTransfer(event.clipboardData)
    if (!file) return
    event.preventDefault()
    take([file])
  }
  const openLibrary = () => {
    onDone()
    onOpenLibrary()
  }

  return (
    <div
      data-testid="image-source-menu"
      onPaste={handlePaste}
      className="flex flex-col"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple={multiple}
        disabled={locked}
        data-testid="image-source-file"
        className="hidden"
        onChange={handleFileChange}
      />
      <RecentImagesRow
        bench={bench}
        disabled={locked}
        onPick={(generation) => {
          onDone()
          onPickAsset(generation)
        }}
        onOpenLibrary={openLibrary}
      />
      <StudioAddMenuDivider />
      <StudioAddMenuItem
        bench={bench}
        icon={<Images aria-hidden />}
        label={t('library')}
        detail={max !== null && count > 0 ? `${count}/${max}` : undefined}
        disabled={locked}
        testId="image-source-library"
        onClick={openLibrary}
      />
      <StudioAddMenuItem
        bench={bench}
        icon={<Paperclip aria-hidden />}
        label={t('upload')}
        disabled={locked}
        testId="image-source-upload"
        // 必须在点击这一拍里同步点文件框，⛔ 挪到下一拍（浏览器会拦）。
        onClick={() => fileInputRef.current?.click()}
      />
      {full ? (
        <p
          role="status"
          data-testid="image-source-full"
          className={cn(
            'pt-0.5 pb-1.5 text-2xs text-muted-foreground',
            bench ? 'px-2.5' : 'px-1.5',
          )}
        >
          {t('full', { count, max })}
        </p>
      ) : null}
      {children}
    </div>
  )
}
