'use client'

import type { ReactNode } from 'react'

import { LORA_SAMPLE_THUMBNAIL_WIDTH } from '@/constants/lora'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { cn } from '@/lib/utils'
import { useMediaReveal } from '@/components/ui/load-reveal'
import { MEDIA_TILE_CLASS } from '@/components/ui/media-tile'

export interface LoraCoverTileProps {
  /** Rendered cover URL, or null to show the fallback icon. */
  coverUrl: string | null
  /** Alt text for the cover image (empty string = decorative). */
  alt: string
  /** Centered icon shown when there is no cover. */
  fallbackIcon: ReactNode
  /** Top-left black-nacre pill label. */
  badgeLabel: string
  /** Optional leading icon inside the badge. */
  badgeIcon?: ReactNode
  /** Top-right overlay slot (actions menu). Sits above the cover so its own
   *  clicks don't fall through to the cover button. */
  topRight?: ReactNode
  /** Extra absolutely-positioned overlays (recently-trained pill). Rendered
   *  last so they layer on top. */
  overlay?: ReactNode
  /** When set, the whole cover becomes a button firing this (e.g. open the
   *  detail drawer). `interactiveLabel` is then required. */
  onClick?: () => void
  interactiveLabel?: string
}

/**
 * Cover-first tile for the my-page LoRA card: the 3:4 cover with blur-up
 * load, a top-left black-nacre badge and a top-right overlay slot. The card
 * composes its own chrome (name, buttons, menu) around it.
 */
export function LoraCoverTile({
  coverUrl,
  alt,
  fallbackIcon,
  badgeLabel,
  badgeIcon,
  topRight,
  overlay,
  onClick,
  interactiveLabel,
}: LoraCoverTileProps) {
  // P1-1: some CDNs take seconds to deliver — a static gray block holds the
  // slot, then the cover goes from blurred to sharp (`useMediaReveal`, owner
  // 2026-10-08 加载中: 灰块静止不闪). On error fall back to the icon: Civitai
  // covers can 429/503 under burst load (see proxyCivitaiImageUrl), and
  // without onError a failed cover stays an empty hole forever instead of
  // degrading to the same placeholder as a cover-less card.

  // Route civitai covers through our edge-cache proxy so the browser never
  // hotlinks image.civitai.com directly (that burst is what trips the rate
  // limit). No-op for R2/own covers and when the proxy env is unset.
  const resolvedUrl = coverUrl
    ? civitaiDisplayImageUrl(coverUrl, LORA_SAMPLE_THUMBNAIL_WIDTH)
    : null
  const {
    phase: revealPhase,
    imageRef: revealRef,
    onLoad: onRevealLoad,
    onError: onRevealError,
    style: revealStyle,
    className: revealClassName,
  } = useMediaReveal({ src: resolvedUrl ?? '' })
  const showImage = resolvedUrl !== null && revealPhase !== 'failed'

  const cover = showImage ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={revealRef}
      src={resolvedUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      onLoad={onRevealLoad}
      onError={onRevealError}
      style={revealStyle}
      className={cn('size-full object-cover', revealClassName)}
    />
  ) : (
    <div className="flex size-full items-center justify-center text-muted-foreground">
      {fallbackIcon}
    </div>
  )

  return (
    <div className={cn(MEDIA_TILE_CLASS, 'aspect-3/4')}>
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          aria-label={interactiveLabel}
          className="absolute inset-0 rounded-12 focus-visible:outline-none focus-visible:shadow-focus"
        >
          {cover}
        </button>
      ) : (
        cover
      )}
      <span className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 text-2xs text-white">
        {badgeIcon}
        {badgeLabel}
      </span>
      {topRight ? (
        <div className="absolute top-2 right-2 z-10">{topRight}</div>
      ) : null}
      {overlay}
    </div>
  )
}
