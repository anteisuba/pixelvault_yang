'use client'

import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslations } from 'next-intl'

import {
  Download,
  Maximize2,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { downloadRemoteAsset } from '@/lib/api-client/shared'
import { cn } from '@/lib/utils'

/** 在进度条上按左右键走几秒。 */
const SEEK_STEP_SECONDS = 5

interface VideoPlayerProps {
  src: string
  poster?: string
  width?: number
  height?: number
  /** 读屏念的名字（这是哪一段）。 */
  label?: string
  className?: string
  /**
   * - `fill`（默认）：按容器宽度铺开，高随片子。
   * - `contain`：按片子自身尺寸，最高到 `--studio-generation-media-max-height`（按视口）。
   * - `box`：**撑满宿主给的框**，片子在框里等比放到最大、⛔ 裁切。宿主框高度确定时用
   *   （工作台舞台的 `studio-fit-box`）—— `contain` 按视口封顶，在比视口矮的舞台里会
   *   冲出框、被 overflow 切掉上下沿连同底部控件（2026-11-17 真机）。
   */
  fit?: 'fill' | 'contain' | 'box'
}

const ROOT_FIT_CLASS = {
  fill: '',
  contain: 'video-player--contain',
  box: 'size-full',
} as const

const MEDIA_FIT_CLASS = {
  fill: 'w-full',
  contain: 'video-player-media--contain',
  box: 'block size-full object-contain',
} as const

/** iPhone 上只有 `<video>` 自己能全屏，走 WebKit 的老接口。 */
interface WebKitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void
}

function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** 黑玻璃药丸上的一颗白图标键。 */
function PillButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className="touch-target grid size-8 shrink-0 place-items-center rounded-full outline-none hover:tint-hover focus-visible:shadow-focus [&_svg]:size-4"
    >
      {children}
    </button>
  )
}

/**
 * 视频播放器（ui-spec §9 ㉜）：放的时候鼠标放上去（触屏常在），下方正中一颗黑玻璃药丸 ——
 * 播放 · 进度 · 时间 · 声音 / 全屏 / 下载；暂停时正中一颗播放键。⛔ 浏览器自带控件。
 */
export default function VideoPlayer({
  src,
  poster,
  width,
  height,
  label,
  className,
  fit = 'fill',
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [clock, setClock] = useState({ current: 0, total: 0 })
  const [hasError, setHasError] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const t = useTranslations('VideoPlayer')

  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !video.muted
    setIsMuted(video.muted)
  }, [])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play()?.catch(() => setIsPlaying(false))
    else video.pause()
  }, [])

  const readClock = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    setClock({
      current: video.currentTime,
      total: Number.isFinite(video.duration) ? video.duration : 0,
    })
  }, [])

  const seek = useCallback(
    (seconds: number) => {
      const video = videoRef.current
      if (!video || !(video.duration > 0)) return
      video.currentTime = Math.min(video.duration, Math.max(0, seconds))
      readClock()
    },
    [readClock],
  )

  // 原生滑杆一格太细（0.1 秒）：左右键一下走 5 秒，Home / End 照旧。
  const handleSeekKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    seek(
      clock.current +
        (event.key === 'ArrowRight' ? SEEK_STEP_SECONDS : -SEEK_STEP_SECONDS),
    )
  }

  const handleFullscreen = useCallback(() => {
    const video: WebKitVideoElement | null = videoRef.current
    if (!video) return
    if (typeof video.requestFullscreen === 'function')
      void video.requestFullscreen()
    else video.webkitEnterFullscreen?.()
  }, [])

  const handleDownload = useCallback(async () => {
    const result = await downloadRemoteAsset(src, 'antei-video.mp4')
    if (!result.success) {
      window.open(src, '_blank', 'noopener,noreferrer')
    }
  }, [src])

  if (hasError) {
    return (
      <div
        role="alert"
        className={cn(
          'flex flex-col items-center justify-center gap-3 rounded-xl bg-muted p-8 text-2sm text-ink-2',
          className,
        )}
      >
        {t('errorPlayback')}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setHasError(false)}
        >
          {t('retry')}
        </Button>
      </div>
    )
  }

  const progress = clock.total > 0 ? clock.current / clock.total : 0
  const clockText = `${formatClock(clock.current)} / ${formatClock(clock.total)}`

  return (
    <div
      className={cn(
        'group/video relative overflow-hidden rounded-xl bg-muted',
        ROOT_FIT_CLASS[fit],
        className,
      )}
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        width={width}
        height={height}
        aria-label={label}
        className={MEDIA_FIT_CLASS[fit]}
        preload="metadata"
        playsInline
        onLoadedMetadata={readClock}
        onTimeUpdate={readClock}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onError={() => setHasError(true)}
        onClick={togglePlay}
      />

      {isPlaying ? null : (
        <button
          type="button"
          onClick={togglePlay}
          aria-label={t('play')}
          className="touch-target absolute top-1/2 left-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-transform duration-fast ease-standard outline-none hover:tint-hover focus-visible:shadow-focus active:scale-98 motion-reduce:transition-none"
        >
          <Play className="ml-0.5 size-6" fill="currentColor" aria-hidden />
        </button>
      )}

      <div
        data-video-controls
        className="pointer-events-none absolute inset-x-3 bottom-3 mx-auto flex h-10 max-w-md items-center gap-1 rounded-full bg-black/55 px-1 text-white opacity-0 backdrop-blur-md transition-opacity duration-fast ease-standard group-hover/video:pointer-events-auto group-hover/video:opacity-100 group-has-focus-visible/video:pointer-events-auto group-has-focus-visible/video:opacity-100 motion-reduce:transition-none coarse:pointer-events-auto coarse:opacity-100"
      >
        <PillButton
          label={isPlaying ? t('pause') : t('play')}
          onClick={togglePlay}
        >
          {isPlaying ? (
            <Pause fill="currentColor" aria-hidden />
          ) : (
            <Play fill="currentColor" aria-hidden />
          )}
        </PillButton>
        <span className="relative h-8 min-w-0 flex-1">
          <input
            type="range"
            min={0}
            max={clock.total || 1}
            step={0.1}
            value={clock.current}
            aria-label={t('seek')}
            aria-valuetext={clockText}
            onChange={(event) => seek(Number(event.target.value))}
            onKeyDown={handleSeekKey}
            className="peer absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/30 peer-focus-visible:shadow-focus"
          >
            <span
              className="absolute inset-0 origin-left bg-white"
              style={{ transform: `scaleX(${progress})` }}
            />
          </span>
        </span>
        <span className="shrink-0 px-1.5 font-mono text-2xs tabular-nums">
          {clockText}
        </span>
        <PillButton
          label={isMuted ? t('unmute') : t('mute')}
          pressed={isMuted}
          onClick={toggleMute}
        >
          {isMuted ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}
        </PillButton>
        <PillButton label={t('fullscreen')} onClick={handleFullscreen}>
          <Maximize2 aria-hidden />
        </PillButton>
        <PillButton label={t('download')} onClick={() => void handleDownload()}>
          <Download aria-hidden />
        </PillButton>
      </div>
    </div>
  )
}
