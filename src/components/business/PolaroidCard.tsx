'use client'

import { useMemo, useState, type CSSProperties } from 'react'
import Image from 'next/image'
import { useFormatter, useTranslations } from 'next-intl'

import { AudioLines, Box, Pin, Sparkles } from '@/components/icons'
import { PROFILE } from '@/constants/config'
import type { CreatorProfileWithImages } from '@/types'
import VideoPlayer from '@/components/business/VideoPlayer'
import { ViewerMedia } from '@/components/business/viewer/ViewerMedia'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import { OptimizedImage } from '@/components/ui/optimized-image'
import {
  getGenerationModel3DVisualUrl,
  getGenerationThumbnailUrl,
  getGenerationVideoPosterUrl,
} from '@/lib/generation-media'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { cn } from '@/lib/utils'

type ProfileWork = CreatorProfileWithImages['generations'][number]

interface PolaroidCardProps {
  generation: ProfileWork
  totalImages: number
  isOwnProfile?: boolean
  onLike?: (id: string) => void
  onPin?: (id: string) => void
  /** 给了 = 点开交给宿主（手机整屏看图），不再弹自己的放大层。 */
  onOpen?: (id: string) => void
  /** 窄屏收紧散落偏移，避免左右边缘卡片被裁出视口。 */
  compactScatter?: boolean
  className?: string
}

/** 放大的相纸：图最高占 65% 屏高，底下还要留白边与提示词。 */
const PAPER_STYLE = {
  backgroundColor: PROFILE.POLAROID_BORDER_COLOR,
  '--studio-generation-media-max-height': '65svh',
} as CSSProperties

/**
 * Seeded random number from string (deterministic per image ID).
 */
function seededRandom(seed: string): number {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    const char = seed.charCodeAt(i)
    hash = ((hash << 5) - hash + char) | 0
  }
  return (Math.abs(hash) % 10000) / 10000
}

/** 相纸上的那一格：图 · 视频（封面，悬停就放）· 声音 · 3D（渲染图，没有就一个图标）。 */
function PolaroidFace({
  generation,
  alt,
}: {
  generation: ProfileWork
  alt: string
}) {
  const { outputType } = generation
  if (outputType === 'VIDEO') {
    const poster = getGenerationVideoPosterUrl(generation) ?? undefined
    return (
      <video
        src={generation.url}
        poster={poster}
        preload={poster ? 'none' : 'metadata'}
        muted
        loop
        playsInline
        aria-label={alt}
        onMouseEnter={(event) => void event.currentTarget.play()}
        onMouseLeave={(event) => {
          event.currentTarget.pause()
          event.currentTarget.currentTime = 0
        }}
        className="absolute inset-0 size-full object-cover"
      />
    )
  }

  const still =
    outputType === 'MODEL_3D'
      ? getGenerationModel3DVisualUrl(generation)
      : outputType === 'AUDIO'
        ? null
        : getGenerationThumbnailUrl(generation)
  if (still) {
    return (
      <OptimizedImage
        src={still}
        alt={alt}
        fill
        sizes="200px"
        className="object-cover transition-transform duration-reveal ease-standard group-hover:scale-103"
        loading="lazy"
      />
    )
  }
  const Icon = outputType === 'AUDIO' ? AudioLines : Box
  return (
    <span className="absolute inset-0 grid place-items-center text-muted-foreground">
      <Icon className="size-8" aria-hidden />
    </span>
  )
}

export function PolaroidCard({
  generation,
  totalImages,
  isOwnProfile,
  onLike,
  onPin,
  onOpen,
  compactScatter = false,
  className,
}: PolaroidCardProps) {
  const { id, outputType, prompt, likeCount, isLiked, isFeatured } = generation
  const [isExpanded, setIsExpanded] = useState(false)
  const t = useTranslations('CreatorProfile')
  const tCard = useTranslations('GalleryCard')
  const tModels = useTranslations('Models')
  const format = useFormatter()

  // Deterministic scatter transforms based on image ID
  const transforms = useMemo(() => {
    const maxRot =
      totalImages <= 3
        ? PROFILE.POLAROID_FEW_ROTATION
        : PROFILE.POLAROID_MAX_ROTATION
    const maxOff = compactScatter ? 0 : PROFILE.POLAROID_MAX_OFFSET
    const rotScale = compactScatter ? 0.35 : 1

    const r1 = seededRandom(id)
    const r2 = seededRandom(id + 'x')
    const r3 = seededRandom(id + 'y')
    const r4 = seededRandom(id + 'z')

    return {
      rotation: (r1 * maxRot * 2 - maxRot) * rotScale,
      translateX: r2 * maxOff * 2 - maxOff,
      translateY: r3 * maxOff * 2 - maxOff,
      zIndex: Math.floor(r4 * 16),
    }
  }, [id, totalImages, compactScatter])

  const modelLabel = getTranslatedModelLabel(tModels, generation.model)
  const dateLabel = format.dateTime(new Date(generation.createdAt), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
  const promptPublic = generation.isPromptPublic && prompt.trim().length > 0
  const alt = promptPublic
    ? prompt.slice(0, 100)
    : `${t('imageBy')} ${modelLabel}`

  return (
    <>
      <button
        type="button"
        data-gallery-tile-id={id}
        aria-label={`${t('imageBy')} ${modelLabel}, ${dateLabel}`}
        className={cn(
          'group block w-full cursor-pointer rounded-md text-left transition-transform duration-base ease-standard',
          'hover:z-20 hover:scale-103 focus-visible:z-20 focus-visible:scale-103',
          'focus-visible:shadow-focus focus-visible:outline-none',
          'motion-reduce:transform-none',
          className,
        )}
        style={{
          transform: `rotate(${transforms.rotation}deg) translate(${transforms.translateX}px, ${transforms.translateY}px)`,
          zIndex: transforms.zIndex,
        }}
        onClick={() => (onOpen ? onOpen(id) : setIsExpanded(true))}
      >
        <span
          className="relative block overflow-hidden rounded-md p-2 pb-9 shadow-card transition-shadow duration-base ease-standard group-hover:shadow-pop"
          style={{ backgroundColor: PROFILE.POLAROID_BORDER_COLOR }}
        >
          <span className="relative block aspect-square overflow-hidden rounded-sm bg-muted">
            <PolaroidFace generation={generation} alt={alt} />
            {isFeatured && (
              <span className="absolute top-1.5 right-1.5 rounded-full bg-black/75 p-1 text-white shadow-media-action">
                <Sparkles className="size-3" aria-hidden />
              </span>
            )}
          </span>
          {/* 相纸下沿那一行：型号 · 收藏数。 */}
          <span className="absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2 text-2xs text-polaroid-ink">
            <span className="min-w-0 truncate">{modelLabel}</span>
            <span className="flex shrink-0 items-center gap-0.5 tabular-nums">
              <FavoriteBookmark saved={isLiked} className="size-3" />
              {likeCount > 0 && likeCount}
            </span>
          </span>
        </span>
      </button>

      {/* 放大的那张相纸（电脑）。焦点、Esc、点外面关都归 Dialog。 */}
      <Dialog open={isExpanded} onOpenChange={setIsExpanded}>
        <DialogContent className="block w-fit rounded-md p-0 sm:max-w-gutter">
          <DialogTitle className="sr-only">{t('expandedImage')}</DialogTitle>
          <DialogDescription className="sr-only">{alt}</DialogDescription>
          <div
            className="overflow-hidden rounded-md p-3 pb-0"
            style={PAPER_STYLE}
          >
            {outputType === 'IMAGE' ? (
              <Image
                src={generation.url}
                alt={alt}
                width={generation.width}
                height={generation.height}
                className="max-h-page-media w-auto rounded-sm object-contain"
                unoptimized
                priority
              />
            ) : outputType === 'VIDEO' ? (
              <VideoPlayer
                src={generation.url}
                poster={getGenerationVideoPosterUrl(generation) ?? undefined}
                width={generation.width}
                height={generation.height}
                label={alt}
                fit="contain"
                className="rounded-sm"
              />
            ) : (
              <div
                className={cn(
                  'relative overflow-hidden rounded-sm bg-muted',
                  outputType === 'AUDIO' ? 'h-40 w-96' : 'size-96',
                )}
              >
                <ViewerMedia generation={generation} />
              </div>
            )}

            {/* 压在相纸白边上（`POLAROID_BORDER_COLOR` 固定米白），字色跟纸走、⛔ 跟外观。 */}
            <div className="flex h-12 items-center justify-between gap-3 text-2xs text-polaroid-ink">
              <span className="min-w-0 truncate">
                {dateLabel} · {modelLabel}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {isOwnProfile && onPin && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-polaroid-ink"
                    onClick={() => onPin(id)}
                    aria-pressed={isFeatured}
                    aria-label={isFeatured ? t('unpin') : t('pin')}
                  >
                    <Pin
                      weight={isFeatured ? 'fill' : 'bold'}
                      className="size-4"
                      aria-hidden
                    />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="px-2 text-polaroid-ink"
                  onClick={() => onLike?.(id)}
                  aria-pressed={isLiked}
                  aria-label={isLiked ? tCard('unlike') : tCard('like')}
                >
                  <FavoriteBookmark saved={isLiked} className="size-4" />
                  {likeCount > 0 && (
                    <span className="tabular-nums">{likeCount}</span>
                  )}
                </Button>
              </span>
            </div>
          </div>
          {promptPublic && (
            <p className="line-clamp-2 max-w-prose p-3 text-2sm text-ink-2">
              {prompt}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
