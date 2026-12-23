'use client'

/**
 * 手机镜头带上的**一张镜头卡**（画板 `MobileCanvas.dc.html` 方向 A 的 `.shot`）。
 *
 * 封面（点封面播 / 暂停）+ 名字 + 模型名 + 参考条 + 右下时长角标。
 * 点卡面以外的地方 = 打开底部抽屉；生成中卡上走边即进度（与桌面同一件
 * `NodeFrameProgress`）。
 *
 * 没有片子的镜头不留封面：名字底下写它在哪一步，右下角一颗键写下一步 ——
 * ⛔ 一块空的 16:9 占半屏。
 *
 * ⛔ 这张卡不发生成、不写提示词 —— 那些在抽屉里（右下角那颗也只是打开抽屉）。
 */

import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { Pause, Play } from '@/components/icons'

import { PROGRESS_TICK_MS } from '@/constants/generation-progress'
import { DURATION, EASE_STANDARD } from '@/constants/motion'
import { findV4EmptyContent } from '@/features/canvas/hooks/use-node-media-generation-v4'
import { getGenerationErrorMessage } from '@/lib/api-error-message'
import { getGeneratingStageKey } from '@/lib/generation-progress'
import { formatShotDisplayName } from '@/lib/node-display-name'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { cn } from '@/lib/utils'
import type { NodeV4, NodeV4VideoData } from '@/types/node-workflow'
import { Button } from '@/components/ui/button'

import { NodeFrameProgress } from '../nodes/v4/chrome'
import { useNodeV4Canvas } from '../nodes/v4/NodeV4Context'
import { useVideoRailBinding } from '../nodes/v4/video/use-video-rail-binding'
import { formatVideoSeconds } from '../nodes/v4/video/video-node-model'
import { MobileRefStrip } from './MobileRefStrip'
import { isShotNode } from './mobile-rail-model'

export interface MobileShotCardProps {
  readonly node: NodeV4
  /**
   * 这一档没选模型时那条默认模型的 id（由列表算一次传下来）。
   * ⚠ ⛔ 不在每张卡里各跑一遍 `pickDefaultModelOption`：一屏几十张卡就是几十遍。
   */
  readonly defaultModelId: string | undefined
  readonly selected: boolean
  onOpen(): void
}

export function MobileShotCard({
  node,
  defaultModelId,
  selected,
  onOpen,
}: MobileShotCardProps) {
  const t = useTranslations('StudioNode')
  const tStage = useTranslations('StudioV3')
  const tModels = useTranslations('Models')
  const tErrors = useTranslations('Errors')
  const canvas = useNodeV4Canvas()
  const reduce = useReducedMotion()
  const titleId = useId()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)

  const data = node.data as NodeV4VideoData
  const displayName = isShotNode(node)
    ? formatShotDisplayName(data.label ?? data.name, data.shotNo)
    : data.name
  const generating = Boolean(data.mediaJobId)
  // 在飞的这一单从卡挂上起计时（与画布卡同一做法：刷新之后也从 0 起估）——
  // ⛔ 写死 0，那样进度线一动不动。
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!generating) return
    const begin = Date.now()
    const tick = () => setElapsed((Date.now() - begin) / 1000)
    tick()
    const timer = window.setInterval(tick, PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [generating])
  const rail = useVideoRailBinding({
    id: node.id,
    displayName,
    model: data.model,
    disabled: generating,
  })

  const modelId = data.model?.modelId ?? defaultModelId
  const modelLabel = modelId
    ? getTranslatedModelLabel(tModels, modelId)
    : undefined
  const durationSeconds = data.durationSec ?? Number(data.params?.duration ?? 0)
  const durationLabel =
    durationSeconds > 0 ? formatVideoSeconds(durationSeconds) : undefined
  const posterUrl = data.videoThumbnailUrl
  const stageLabel = tStage(
    `generatingOverlayStages.${getGeneratingStageKey(elapsed)}` as const,
  )

  const failure =
    !generating && (data.generationFailure || data.status === 'failed')
      ? t('v4.generateDesk.failed', {
          reason: getGenerationErrorMessage(
            tErrors,
            data.generationFailure ?? {},
            tErrors('generation.unknown'),
          ),
        })
      : undefined
  // 「能不能生成」与发送前那道拦截同一条判据，⛔ 这里另猜一条。
  const blank =
    !data.url && !generating && findV4EmptyContent(node.id, canvas) !== null
  const prompt = data.prompt?.trim()
  const status =
    failure ??
    (data.url || generating
      ? undefined
      : blank
        ? t('mobileRail.emptyShot')
        : [t('editDesk.continue.pending'), prompt].filter(Boolean).join(' · '))
  const nextStep = failure
    ? t('v4.video.rail.retry')
    : data.url || generating || blank
      ? undefined
      : t('editDesk.retake.generate')

  const togglePlay = () => {
    const element = videoRef.current
    if (!element) return
    if (element.paused) {
      void element.play()
      setPlaying(true)
      return
    }
    element.pause()
    setPlaying(false)
  }

  return (
    <article
      data-mobile-shot-card={node.id}
      data-generating={generating ? 'true' : 'false'}
      aria-labelledby={titleId}
      className={cn(
        'overflow-hidden rounded-node bg-card corner-squircle shadow-node-chrome',
        selected && 'ring-1.5 ring-foreground',
      )}
    >
      {/* 片子到了，封面从 0 长出来；撤掉时缩回去（与桌面画中框同一档）。 */}
      <AnimatePresence initial={false}>
        {data.url ? (
          <motion.div
            key="cover"
            initial={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={{ duration: DURATION.fast * 2, ease: EASE_STANDARD }}
            className="overflow-hidden"
          >
            <div className="relative aspect-video w-full bg-surface-sunken">
              <video
                ref={videoRef}
                src={data.url}
                poster={posterUrl}
                muted
                playsInline
                preload="metadata"
                aria-label={displayName}
                className="size-full object-cover"
                onEnded={() => setPlaying(false)}
              />
              <button
                type="button"
                onClick={togglePlay}
                aria-label={
                  playing ? t('mobileRail.pause') : t('mobileRail.play')
                }
                aria-describedby={titleId}
                data-mobile-shot-play
                className="touch-target absolute inset-0 flex items-center justify-center focus-visible:-outline-offset-2"
              >
                <span
                  className={cn(
                    'flex size-11 items-center justify-center rounded-full surface-glass transition-opacity duration-fast',
                    playing && 'opacity-0',
                  )}
                >
                  {playing ? (
                    <Pause aria-hidden className="size-5" />
                  ) : (
                    <Play aria-hidden className="size-5" />
                  )}
                </span>
              </button>
              {durationLabel && !playing ? (
                <span
                  data-mobile-shot-duration
                  className="absolute right-2 bottom-2 rounded-full px-1.75 py-0.5 font-mono text-2xs tabular-nums surface-glass"
                >
                  {durationLabel}
                </span>
              ) : null}
              {generating ? (
                // 整张卡 `overflow-hidden`：线收进封面边内（边外那半圈会被裁掉）。
                <NodeFrameProgress
                  elapsedSeconds={elapsed}
                  stageLabel={stageLabel}
                  edgePlacement="inside"
                />
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* 名字 + 模型（没封面时时长也写在这一行）+ 在哪一步：整块就是「进抽屉」的命中区。 */}
      <button
        type="button"
        onClick={onOpen}
        data-mobile-shot-open
        className="touch-target-y flex min-h-11 w-full flex-col justify-center gap-0.5 px-3 pt-2.5 text-left focus-visible:-outline-offset-2"
      >
        <span className="flex w-full items-baseline gap-2">
          <span
            id={titleId}
            className="min-w-0 flex-1 truncate text-2sm font-semibold"
          >
            {displayName}
          </span>
          <span className="max-w-1/2 shrink-0 truncate text-2xs text-muted-foreground">
            {modelLabel}
            {durationLabel && !data.url ? (
              <span className="font-mono tabular-nums">
                {modelLabel ? ' · ' : null}
                {durationLabel}
              </span>
            ) : null}
          </span>
        </span>
        {status ? (
          <span
            data-mobile-shot-status
            className={cn(
              'line-clamp-2 text-2xs',
              failure ? 'text-status-risk' : 'text-muted-foreground',
            )}
          >
            {status}
          </span>
        ) : null}
      </button>
      {generating && !data.url ? (
        // 没有封面可描边：和音频矮卡同一条进度线，写在名字底下那一行。
        <div className="flex items-center gap-3 px-3">
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('shotTable.generating')}
          </span>
          <NodeFrameProgress
            variant="line"
            elapsedSeconds={elapsed}
            stageLabel={stageLabel}
            className="static flex-1 translate-y-0"
          />
        </div>
      ) : null}

      <div className="flex items-center">
        <MobileRefStrip
          items={rail.items}
          onOpen={onOpen}
          onRemove={rail.railProps.onRemove}
          candidatesOf={rail.candidatesOf}
          onPickFromCanvas={rail.railProps.onPickFromCanvas}
          onUpload={rail.railProps.onUpload}
          onLibrary={rail.railProps.onLibrary}
          disabled={generating}
        />
        {nextStep ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onOpen}
            aria-describedby={titleId}
            data-mobile-shot-next
            // `mb-0.5`：参考条上下留白差 2px，补上才与缩略图同一条中线。
            className="mr-3 mb-0.5"
          >
            {nextStep}
          </Button>
        ) : null}
      </div>
      {rail.overlays}
    </article>
  )
}
