'use client'

/**
 * 规格 chip —— 一颗 chip + 一个 360 宽弹层（D2 ④「规格 chip」画板，进度表第 12 项）。
 *
 * chip 上写全量摘要「比例 · 清晰度（· 时长）」，⛔ 不显价。三态：
 * 默认白底描边 / 打开中黑描边 + 3px muted 环 / 刚被模型切换改回默认时闪一次
 * warning 描边（1s 后恢复，由 `flashToken` 变化触发）。
 *
 * 弹层分段：比例 → 清晰度（图片叫「尺寸 / 清晰度」）→ 时长（仅视频）→ 底部虚线
 * 以下的附加段（内容由宿主给：张数 / 声音 / seed 等），⛔ 不收折（owner 2026-09-20
 * 「没必要做收放」）。
 *
 * **纯呈现 + 受控**：不认识 context、不认识节点。四个宿主（工作台图片 / 工作台视频 /
 * 画布图片卡 / 画布视频卡）各自把 `SpecChipModel` 与回调传进来 —— 它替掉的正是那
 * 四份各写一遍的 Spec 弹层。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { ChevronDown } from '@/components/icons'
import { useBlurSwapIn } from '@/components/ui/blur-swap'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import {
  CHIP_POPOVER,
  DURATION,
  EASE_IN,
  SPRING,
  motionTransition,
} from '@/constants/motion'
import type { SpecChipModel } from '@/lib/spec-chip-model'
import { cn } from '@/lib/utils'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import {
  StudioMorphRatioGlyph,
  getChipZoomMotion,
  studioToolPopoverBaseClass,
  studioToolSurfaceSizeClass,
  useStudioChipDensity,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'

import {
  SPEC_DURATION_SLIDER_THRESHOLD,
  SpecDurationField,
} from './SpecDurationField'
import {
  SpecBatchCountSection,
  SpecPictureSections,
  SpecSection,
  type SpecBatchCount,
} from './SpecTierSections'

/** warning 描边闪多久（ms）。画板：1s 后恢复默认态。 */
const FLASH_MS = 1000

export interface SpecChipProps {
  readonly model: SpecChipModel
  readonly aspectRatio: string | null
  onAspectRatioChange(next: string): void
  readonly resolution: string | null
  onResolutionChange(next: string): void
  onDurationChange?(seconds: number): void
  /** 清晰度段的标题：图片「尺寸 / 清晰度」，视频「清晰度」。 */
  readonly resolutionLabel: string
  /** Optional display labels per resolution tier (e.g. H3 480p Draft / 1080p Refine). */
  readonly resolutionLabels?: Readonly<Partial<Record<string, string>>>
  /** 比例被首帧锁住时那一句「是谁锁的、怎么解除」。 */
  readonly ratioLockedHint?: string
  /** 底部虚线以下的附加段内容；不给就整段不渲染。 */
  readonly more?: ReactNode
  /**
   * 替换默认「比例 + 清晰度」两段的专属主内容（如 NovelAI 的预设分档 + 自定义宽×高）。
   * 传入时仍沿用同一颗触发器、张数分段条与 `more` 插槽。
   */
  readonly primarySlot?: ReactNode
  /** 覆盖触发器摘要文本（如 NovelAI 直接显示 `832×1216`）。 */
  readonly summaryOverride?: string
  /** 覆盖触发器比例小框（如 NovelAI 用真实像素比例 `832:1216`）。 */
  readonly ratioGlyphOverride?: string
  readonly disabled?: boolean
  /**
   * 「这一帧有值被吸附回默认」的信号。**从空变成非空**时闪一次 warning 描边；
   * 回到空不闪 —— 宿主写回状态之后它本来就会回到空，那不是第二次事故。
   */
  readonly flashSignal?: string | null
  readonly ariaLabel: string
  /** chip 触发器的额外样式（画布卡上的 chip 比工作台的小一档）。 */
  /**
   * 接在摘要后面的一段（「1:1 · 2K」+「· 2 张」）。底部输入框把张数写上 chip
   * （owner 2026-09-26 原型），参数栏照旧只写比例与清晰度。
   */
  readonly summarySuffix?: string
  /** 摘要最前面那一段（画布图片卡开着九宫格时写「九宫格」）。 */
  readonly summaryPrefix?: string
  readonly summaryLead?: string
  readonly compactBatchCount?: {
    readonly value: number
    readonly options: readonly number[]
    readonly locked?: boolean
    readonly lockedHint?: string
    onChange(next: number): void
  }
  /**
   * 桌面档的张数（图片台底部输入框）：和比例、清晰度一样排成分段条，直接摆在
   * 清晰度下面（owner 2026-10-08 选「分段条」，⛔ 不再收进「更多」）。
   */
  readonly batchCount?: SpecBatchCount
  readonly triggerClassName?: string
  /** `micro` = 无框小字触发器（用于紧凑浮条），保留 open / flash 高亮。 */
  readonly triggerVariant?: 'pill' | 'micro'
  /** 弹层对齐，缺省 `start`（chip 在一行左边时往右长）。 */
  readonly popoverAlign?: 'start' | 'end'
  readonly 'data-testid'?: string
}

export function SpecChip({
  model,
  aspectRatio,
  onAspectRatioChange,
  resolution,
  onResolutionChange,
  onDurationChange,
  resolutionLabel,
  resolutionLabels,
  ratioLockedHint,
  more,
  primarySlot,
  summaryOverride,
  ratioGlyphOverride,
  disabled = false,
  flashSignal,
  ariaLabel,
  triggerClassName,
  triggerVariant = 'pill',
  summarySuffix,
  summaryPrefix,
  summaryLead,
  compactBatchCount,
  batchCount,
  popoverAlign = 'start',
  'data-testid': testId,
}: SpecChipProps) {
  const t = useTranslations('StudioSpecChip')
  const [open, setOpen] = useState(false)
  const [compactMounted, setCompactMounted] = useState(false)
  const closeTimer = useRef<number | null>(null)
  const reduceMotion = useReducedMotion()
  const compact = useStudioChipDensity() === 'compact'
  const compactImage = compact && compactBatchCount !== undefined
  // 底部输入框那一行（描边外观）与画布里，弹层从 chip 放大出来。
  const popoverMotion = useStudioChipPopoverMotion({
    side: 'top',
    align: popoverAlign,
    sideOffset: 8,
  })
  const compactOrigin = getChipZoomMotion({
    side: 'bottom',
    align: popoverAlign,
    sideOffset: 8,
  }).style.transformOrigin

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
    },
    [],
  )

  function handleOpenChange(next: boolean) {
    if (next && closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
    if (next && compact) setCompactMounted(true)
    setOpen(next)
  }

  function selectValue<T>(next: T, onChange: (value: T) => void) {
    onChange(next)
    if (!compact) return
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setOpen(false)
    }, 160)
  }
  /**
   * ⚠ 上一次看到的信号存在 **state** 里而不是 ref：这是 React 官方的「渲染中调整
   * state」写法，⛔ 不在渲染里读写 ref（读到的可能是上一轮的值）。计时器那半边留在
   * effect 里 —— 它是异步回调，不是同步级联。
   */
  const [flash, setFlash] = useState<{
    seen: string | null | undefined
    active: string | null
  }>({ seen: flashSignal, active: null })
  if (flashSignal !== flash.seen) {
    // 第一次渲染不闪（初始值就是当时的信号）；回到空也不闪。
    setFlash({ seen: flashSignal, active: flashSignal ?? null })
  }
  const flashing = flash.active !== null

  useEffect(() => {
    if (flash.active === null) return
    const timer = window.setTimeout(
      () => setFlash((prev) => ({ ...prev, active: null })),
      FLASH_MS,
    )
    return () => window.clearTimeout(timer)
  }, [flash.active])

  const effectiveSummary = summaryOverride ?? model.summary
  const summaryValue = [effectiveSummary, summarySuffix]
    .filter(Boolean)
    .join(' · ')
  // 桌面：改了比例 / 张数，摘要字糊一下换掉；画布那一档保留原来的淡入。
  const summaryBlurSwap = useBlurSwapIn(summaryValue)
  const summaryMotion = compact
    ? ({
        initial: { opacity: 0.2 },
        animate: { opacity: 1 },
        transition: { duration: DURATION.fast, ease: 'linear' },
      } as const)
    : summaryBlurSwap
  /**
   * 比例 / 清晰度 / 张数 / 时长都是同一种 A1 分段条（`LiquidSegmented`，owner
   * 2026-10-08）：桌面与画布同一颗，比例格带小形状。画布那一档选完 160ms 收起。
   */
  const popoverBody = (
    <div className={cn('flex flex-col', compact ? 'gap-0' : 'gap-3')}>
      {primarySlot ? (
        <div className={compact ? 'mb-3' : undefined}>{primarySlot}</div>
      ) : (
        <SpecPictureSections
          model={model}
          aspectRatio={aspectRatio}
          onAspectRatioChange={(next) => selectValue(next, onAspectRatioChange)}
          resolution={resolution}
          onResolutionChange={(next) => selectValue(next, onResolutionChange)}
          resolutionLabel={resolutionLabel}
          resolutionLabels={resolutionLabels}
          ratioLockedHint={ratioLockedHint}
          compact={compact}
          disabled={disabled}
        />
      )}

      {!compact && batchCount ? (
        <SpecBatchCountSection batchCount={batchCount} disabled={disabled} />
      ) : null}

      {compact && compactBatchCount ? (
        <SpecSection
          compact
          terminal
          label={t('moreItem.batchCount')}
          locked={compactBatchCount.locked}
          {...(compactBatchCount.lockedHint
            ? { note: compactBatchCount.lockedHint }
            : {})}
        >
          <LiquidSegmented
            items={compactBatchCount.options.map((count) => ({
              value: String(count),
              label: `×${count}`,
            }))}
            value={String(compactBatchCount.value)}
            onChange={(next) =>
              selectValue(Number(next), compactBatchCount.onChange)
            }
            ariaLabel={t('moreItem.batchCount')}
            disabled={disabled}
            // 九宫格开着张数钉在 1：整组灰着、仍可悬停。
            {...(compactBatchCount.locked
              ? {
                  disabledValues: compactBatchCount.options.map((count) =>
                    String(count),
                  ),
                }
              : {})}
            semantics="radio"
            size="sm"
            fill
          />
        </SpecSection>
      ) : null}

      {!compactImage && model.durations.length > 0 && onDurationChange ? (
        <SpecDurationField
          durations={model.durations}
          seconds={model.durationSeconds}
          totalPrice={model.totalPrice}
          disabled={disabled}
          compact={compact}
          onChange={(next) => {
            if (model.durations.length <= SPEC_DURATION_SLIDER_THRESHOLD) {
              selectValue(next, onDurationChange)
            } else {
              onDurationChange(next)
            }
          }}
        />
      ) : null}

      {!compactImage && more ? (
        <div
          data-spec-chip-more
          className={cn(
            'flex flex-col gap-2 border-t border-dashed border-border',
            compact ? 'pt-3' : 'pt-2.5',
          )}
        >
          {more}
        </div>
      ) : null}
    </div>
  )

  return (
    <ResponsivePopover open={open} onOpenChange={handleOpenChange}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          data-testid={testId}
          data-spec-chip-state={flashing ? 'flash' : open ? 'open' : 'default'}
          className={cn(
            'nodrag nopan touch-target-y inline-flex min-w-0 items-center transition-[background-color,color,box-shadow,scale] duration-fast ease-standard',
            triggerVariant === 'micro' && !compact
              ? 'h-7 gap-1.5 rounded-full px-2 text-2sm'
              : 'h-8 gap-1.5 rounded-full px-3 text-2sm',
            compact &&
              'h-7 gap-1 border-0 bg-surface-fill px-2.5 text-2sm hover:tint-hover active:scale-98 motion-reduce:active:scale-100',
            'focus-visible:outline-none focus-visible:shadow-focus',
            'disabled:pointer-events-none disabled:opacity-45',
            compact
              ? open
                ? 'bg-surface-fill-track text-foreground'
                : 'text-foreground'
              : flashing
                ? 'bg-status-warning-surface text-status-warning'
                : open
                  ? 'bg-fill-strong text-foreground'
                  : triggerVariant === 'micro'
                    ? 'text-ink-2 hover:tint-hover hover:text-foreground'
                    : 'bg-muted text-foreground hover:tint-hover',
            triggerClassName,
          )}
        >
          {!compact &&
          (ratioGlyphOverride ||
            (model.ratios.length > 0 && !model.ratioLocked && aspectRatio)) ? (
            <StudioMorphRatioGlyph
              ratio={ratioGlyphOverride ?? aspectRatio ?? '1:1'}
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-left tabular-nums">
            {effectiveSummary ? (
              summaryLead ? (
                <>
                  <span>
                    {summaryPrefix ? `${summaryPrefix} · ` : ''}
                    {summaryLead}
                  </span>{' '}
                  <motion.span
                    key={summaryValue}
                    {...summaryMotion}
                    className={open ? 'text-ink-2' : 'text-muted-foreground'}
                  >
                    {summaryValue}
                  </motion.span>
                </>
              ) : (
                <motion.span key={summaryValue} {...summaryMotion}>
                  {[summaryPrefix, effectiveSummary, summarySuffix]
                    .filter(Boolean)
                    .join(' · ')}
                </motion.span>
              )
            ) : (
              ariaLabel
            )}
          </span>
          <motion.span
            aria-hidden
            animate={{ rotate: open ? 180 : 0 }}
            transition={motionTransition('base', reduceMotion)}
            className="inline-flex shrink-0 text-muted-foreground"
          >
            <ChevronDown
              className={
                compact || triggerVariant === 'micro' ? 'size-3' : 'size-3.5'
              }
            />
          </motion.span>
        </button>
      </ResponsivePopoverTrigger>
      {compact ? (
        compactMounted ? (
          <ResponsivePopoverContent
            asChild
            forceMount
            label={ariaLabel}
            side="bottom"
            align={popoverAlign}
            sideOffset={8}
            collisionPadding={12}
            data-spec-chip-popover
            className="w-90 rounded-12 bg-popover p-3 text-foreground shadow-pop outline-none"
          >
            <motion.div
              initial={{
                opacity: 0,
                scale: CHIP_POPOVER.fromScale,
                filter: `blur(${CHIP_POPOVER.blurPx}px)`,
              }}
              animate={
                open
                  ? { opacity: 1, scale: 1, filter: 'blur(0px)' }
                  : {
                      opacity: 0,
                      scale: CHIP_POPOVER.fromScale,
                      filter: `blur(${CHIP_POPOVER.blurPx}px)`,
                    }
              }
              transition={
                reduceMotion
                  ? { duration: 0 }
                  : open
                    ? SPRING.slot
                    : { duration: DURATION.base, ease: EASE_IN }
              }
              onAnimationComplete={() => {
                if (!open) setCompactMounted(false)
              }}
              style={{
                animation: 'none',
                transformOrigin: compactOrigin,
                pointerEvents: open ? 'auto' : 'none',
              }}
            >
              {popoverBody}
            </motion.div>
          </ResponsivePopoverContent>
        ) : null
      ) : (
        <ResponsivePopoverContent
          style={popoverMotion.style}
          label={ariaLabel}
          side="top"
          align={popoverAlign}
          sideOffset={8}
          collisionPadding={12}
          data-spec-chip-popover
          className={cn(
            studioToolPopoverBaseClass,
            studioToolSurfaceSizeClass.action,
            'overflow-y-auto overscroll-contain',
            popoverMotion.className,
          )}
        >
          {popoverBody}
        </ResponsivePopoverContent>
      )}
    </ResponsivePopover>
  )
}
