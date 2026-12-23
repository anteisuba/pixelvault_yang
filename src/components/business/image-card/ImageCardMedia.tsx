'use client'

import { useState } from 'react'
import NextImage from 'next/image'

import { Film, ImageIcon, Layers, Music, Play } from '@/components/icons'
import {
  getGenerationThumbnailUrl,
  getGenerationVideoPosterUrl,
} from '@/lib/generation-media'
import { buildPromptAltText } from '@/lib/generation-seo'
import { isGifMimeType } from '@/lib/gif-image'
import { isSvgMimeType } from '@/lib/svg-image'
import { cn } from '@/lib/utils'
import { useMediaReveal } from '@/components/ui/load-reveal'
import type { GenerationRecord } from '@/types'
import {
  toMediaTransitionOrigin,
  type MediaTransitionOrigin,
} from '@/components/business/MediaDetailViewer'

interface ImageCardMediaProps {
  generation: GenerationRecord
  isAudio: boolean
  isVideo: boolean
  aspectRatio: string
  onOpenDetail: (origin: MediaTransitionOrigin | null) => void
  openImageLabel: string
  openVideoLabel: string
  referenceImageLabel: string
  /** 「底图 + N 图层」角标文案；没有图层时宿主不传。 */
  layerBadgeLabel?: string
  priority?: boolean
  /** 数据到了由糊变清时错开第几步（`revealStep`，左上往右下）。 */
  revealStep?: number
  /**
   * 公开作品详情页 `/{locale}/gallery/{id}`。给了就把开图那一格渲染成真链接：
   * 普通左键照旧开查看器 / 全屏详情（`preventDefault`），⌘/Ctrl/中键交给浏览器
   * 开新标签。⚠ 这条 `<a href>` 是爬虫进详情页的唯一内链（seo.md「卡片内链」），
   * ⛔ 退回 `<button>` 会让详情页重新只剩 sitemap 一条路。
   */
  detailHref?: string
}

export function ImageCardMedia({
  generation,
  isAudio,
  isVideo,
  aspectRatio,
  onOpenDetail,
  openImageLabel,
  openVideoLabel,
  referenceImageLabel,
  layerBadgeLabel,
  priority,
  revealStep,
  detailHref,
}: ImageCardMediaProps) {
  const imageSrc = getGenerationThumbnailUrl(generation)
  // 派生列优先，缺了走 CDN 现场抽帧 —— 以前这里靠 `preload="metadata"` +
  // `currentTime` 自己抠一帧，等于为一张封面拉真实视频字节。
  const videoPoster = getGenerationVideoPosterUrl(generation) ?? undefined
  const openLabel = isVideo ? openVideoLabel : openImageLabel
  const isGif = !isVideo && !isAudio && isGifMimeType(generation.mimeType)
  // GIF：平时是静止首帧派生图，鼠标悬停才把原件叠上去播放。没有派生图的旧 GIF
  // 本来就直接显示原件，不用切。触屏不悬停，保持静止（点进详情会播）。
  const canHoverPlayGif = isGif && imageSrc !== generation.url
  const [isPlayingGif, setIsPlayingGif] = useState(false)
  const gifHoverHandlers = canHoverPlayGif
    ? {
        onPointerEnter: (event: React.PointerEvent) => {
          if (event.pointerType === 'mouse') setIsPlayingGif(true)
        },
        onPointerLeave: () => setIsPlayingGif(false),
      }
    : undefined

  const media = (
    <>
      {isAudio ? (
        <div
          className="flex w-full flex-col items-center justify-center gap-3 bg-muted px-4 py-8"
          style={{ aspectRatio: '1 / 1' }}
        >
          <Music className="size-10 text-muted-foreground" />
          <audio
            src={generation.url}
            controls
            preload="metadata"
            className="w-full max-w-50"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : isVideo ? (
        <VideoCardCover
          videoUrl={generation.url}
          poster={videoPoster}
          prompt={generation.prompt}
          aspectRatio={aspectRatio}
        />
      ) : (
        <BlurUpImage
          src={imageSrc}
          alt={buildPromptAltText(generation.prompt)}
          width={generation.width}
          height={generation.height}
          priority={priority}
          revealStep={revealStep}
        />
      )}
      {canHoverPlayGif && isPlayingGif && (
        // 叠在静止图上面而不是换 src：换 src 会让由糊变清重播一遍；原件没到之前
        // 这一层是透明的，底下的首帧照常露着。
        <NextImage
          data-testid="image-card-gif-playback"
          src={generation.url}
          alt=""
          fill
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
          unoptimized
          draggable={false}
          className="pointer-events-none object-cover"
        />
      )}
    </>
  )

  return (
    <>
      {detailHref ? (
        <a
          href={detailHref}
          className="relative block w-full cursor-pointer bg-muted"
          {...gifHoverHandlers}
          onClick={(event) => {
            // 带修饰键或非左键 = 想开新标签，交给浏览器。
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return
            }
            event.preventDefault()
            onOpenDetail(
              toMediaTransitionOrigin(
                event.currentTarget.getBoundingClientRect(),
              ),
            )
          }}
          aria-label={openLabel}
        >
          {media}
        </a>
      ) : (
        <button
          type="button"
          className="touch-target relative block w-full cursor-pointer bg-muted"
          {...gifHoverHandlers}
          onClick={(event) =>
            onOpenDetail(
              toMediaTransitionOrigin(
                event.currentTarget.getBoundingClientRect(),
              ),
            )
          }
          aria-label={openLabel}
        >
          {media}
        </button>
      )}
      {generation.referenceImageUrl && (
        // 中性玻璃角标（与右上角图层角标同一块）。悬停 / 键盘进到这一格才出（owner 2026-11-05：
        // 静态卡面只有图）；触屏没有悬停，不画。
        <span className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-black/50 px-2 py-1 text-2xs text-white opacity-0 shadow-media-action backdrop-blur-md transition-opacity duration-fast ease-standard group-hover:opacity-100 group-focus-within:opacity-100 coarse:hidden">
          <ImageIcon className="size-3" />
          {referenceImageLabel}
        </span>
      )}
      {layerBadgeLabel && (
        // 图层拆分产物（进度表 62）。⚠ 放右上角而不是左上角：参考图角标已经
        // 占着左上，而这两件事经常同时成立（图层拆分本来就必须挂参考图）。
        <span className="absolute right-3 top-3 flex items-center gap-1.5 rounded-full bg-black/50 px-2 py-1 text-2xs text-white shadow-media-action backdrop-blur-md">
          <Layers className="size-3" />
          {layerBadgeLabel}
        </span>
      )}
      {!isVideo && !isAudio && isSvgMimeType(generation.mimeType) && (
        // SVG 矢量作品（svg-output mockup ②）：与视频时长同一档机器串角标。
        <span
          data-testid="image-card-svg-badge"
          className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/50 px-2 py-0.5 font-mono text-2xs font-semibold text-white backdrop-blur-md"
        >
          SVG
        </span>
      )}
      {isGif && (
        // GIF 动图：与 SVG 角标同位同档。
        <span
          data-testid="image-card-gif-badge"
          className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/50 px-2 py-0.5 font-mono text-2xs font-semibold text-white backdrop-blur-md"
        >
          GIF
        </span>
      )}
      {isVideo && (
        <>
          {/* 悬停时让位给左下的作者小签。 */}
          <span className="absolute bottom-3 left-3 flex size-8 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-md transition-opacity duration-fast ease-linear group-hover:opacity-0 group-focus-within:opacity-0">
            <Play className="ml-0.5 size-3.5" fill="currentColor" />
          </span>
          {generation.duration != null && (
            // 时长是机器串（ui-defaults §1 等宽槽判据）：`mono-label` 11（ui-spec §4，
            // 10 那一档已并进 11）+ 等宽 + `tabular-nums`。
            <span className="absolute bottom-3 right-3 rounded-full bg-black/50 px-2 py-0.5 font-mono text-2xs tabular-nums text-white backdrop-blur-md">
              0:{String(Math.round(generation.duration)).padStart(2, '0')}
            </span>
          )}
        </>
      )}
    </>
  )
}

/** 视频卡占位里提示词露几个字。 */
const VIDEO_PLACEHOLDER_PROMPT_CHARS = 40

/**
 * 视频卡封面（11-19 库走查：画廊视频分段里一格纯灰块）。
 * 根因：封面只来自派生列或 CDN 现场抽帧，而抽帧只认自家 CDN 域 —— 存在 `r2.dev` 公共域上的
 * 视频（`getVideoPosterUrl` 返回 null）既没派生封面也抽不了帧，`<video preload="none">` 又不拉
 * 任何字节，于是整格只剩底色。
 *
 * 现在三层：最底下常驻一层有信息的占位（视频图标 + 提示词前几个字；时长角标在卡面右下）；
 * 有封面就盖一张封面图；封面没有 / 拉不到就退到视频自己的首帧（`preload="metadata"` +
 * `#t=0.1`，只拉开头一小段）；首帧也拿不到就只剩占位，⛔ 一格空灰。
 */
function VideoCardCover({
  videoUrl,
  poster,
  prompt,
  aspectRatio,
}: {
  videoUrl: string
  poster: string | undefined
  prompt: string
  aspectRatio: string
}) {
  const [posterFailed, setPosterFailed] = useState(false)
  const [frameFailed, setFrameFailed] = useState(false)
  const promptLine = prompt.trim()
  const promptSnippet =
    promptLine.length > VIDEO_PLACEHOLDER_PROMPT_CHARS
      ? `${promptLine.slice(0, VIDEO_PLACEHOLDER_PROMPT_CHARS)}…`
      : promptLine
  const usePoster = Boolean(poster) && !posterFailed

  return (
    <span
      data-testid="image-card-video-cover"
      className="relative block w-full overflow-hidden bg-muted"
      style={{ aspectRatio }}
    >
      <span
        aria-hidden
        className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-muted-foreground"
      >
        <Film className="size-6" />
        {promptSnippet ? (
          <span className="line-clamp-2 text-2xs">{promptSnippet}</span>
        ) : null}
      </span>
      {usePoster ? (
        // eslint-disable-next-line @next/next/no-img-element -- CDN 抽帧 / 派生封面直链，不走 next/image 优化器。
        <img
          src={poster}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setPosterFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : frameFailed ? null : (
        <video
          src={`${videoUrl}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          onError={() => setFrameFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </span>
  )
}

/**
 * 卡片里的图（卡片与详情 A · 加载中 2026-10-08）：宽高属性先把位置占好、底下铺浅灰；
 * 真图到了在自己那一格里由糊变清（`useMediaReveal`，按位置错开 `revealStep` 步）。
 * ⚠ 已在缓存里的图（窗口化列表滚回来重挂）直接出真图，⛔ 每滚一次重播一遍。
 */
function BlurUpImage({
  src,
  alt,
  width,
  height,
  priority,
  revealStep,
}: {
  src: string
  alt: string
  width: number
  height: number
  priority?: boolean
  revealStep?: number
}) {
  const {
    imageRef: revealRef,
    onLoad: onRevealLoad,
    onError: onRevealError,
    style: revealStyle,
    className: revealClassName,
  } = useMediaReveal({ src, step: revealStep })

  return (
    <NextImage
      ref={revealRef}
      src={src}
      alt={alt}
      width={Math.max(width, 1)}
      height={Math.max(height, 1)}
      sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      unoptimized
      draggable={false}
      onLoad={onRevealLoad}
      onError={onRevealError}
      style={revealStyle}
      className={cn('h-auto w-full object-cover', revealClassName)}
    />
  )
}
