'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import { SlidersHorizontal } from '@/components/icons'
import { RUNNER_SAMPLERS, RUNNER_SCHEDULERS } from '@/constants/runner-sampling'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  studioToolPopoverBaseClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { cn } from '@/lib/utils'

const DEFAULT_OPTION = '__model_default__'

export type LoraRunnerUpscaler = 'none' | '4x-AnimeSharp'
export type LoraRunnerHiresScale = 1.5 | 2
export type LoraRunnerFaceDetailerMode = 'auto' | 'anime' | 'photo'

export interface LoraRunnerHiresState {
  enabled: boolean
  scale: LoraRunnerHiresScale
  denoise: number
}

export interface LoraRunnerFaceDetailerState {
  enabled: boolean
  mode: LoraRunnerFaceDetailerMode
}

interface LoraParamsChipProps {
  sampler: string
  onSamplerChange: (value: string) => void
  scheduler: string
  onSchedulerChange: (value: string) => void
  steps: string
  onStepsChange: (value: string) => void
  cfg: string
  onCfgChange: (value: string) => void
  /** 空串 = 随机。 */
  seed: string
  onSeedChange: (value: string) => void
  /** 打开「固定」时先落哪一个数（通常是正在看的那张的 seed）。 */
  seedToFix: () => string
  upscaler: LoraRunnerUpscaler
  onUpscalerChange: (value: LoraRunnerUpscaler) => void
  /** 放大后的尺寸那一句（选了放大才有）；`warn` = 尺寸大到该提醒耗时。 */
  upscaleNote?: { text: string; warn: boolean } | null
  /** 手动高分精修开关与参数（SDXL 与全部 DiT 通用）。 */
  hires?: LoraRunnerHiresState
  onHiresChange?: (next: LoraRunnerHiresState) => void
  /** 开启高分精修时的目标像素预览（如 `1248×1824`）。 */
  hiresPreviewSize?: string | null
  /** 来源配方带着精修时那一句（未手动开启高分精修时显示）。 */
  hiresNote?: string | null
  /** 自动修脸（MIT ONNX，SDXL 与全部 DiT 通用）。 */
  faceDetailer?: LoraRunnerFaceDetailerState
  onFaceDetailerChange?: (next: LoraRunnerFaceDetailerState) => void
  /** 参数不合法的那一句 —— 出图键此时点不动，原因就说在这里。 */
  error: string | null
  /** 改过几项（chip 上没有采样器 / 步数可写时用它）。 */
  customCount: number
  /**
   * 底模自带的出图默认（清单写了才有，如 Anima Turbo「euler · 10 步 · CFG 1」）：没改时
   * chip 直接写它，滑杆也从它起。缺省 = 通用默认，chip 写「默认参数」。
   */
  defaults?: { sampler: string; steps: number; cfg?: number } | null
  /** `micro` = 输入框底边浮条里的无框紧凑小字触发器。 */
  variant?: 'default' | 'micro'
  disabled?: boolean
}

/**
 * 输入框工具行右组的「参数」chip（lora-generate.md §2.4，只 Runner 底模有）。
 *
 * chip 上写「采样器 · N 步」（CFG 改过再跟一段），都没改过写「默认参数」—— 底模自带默认
 * 的（`defaults`）写它的默认；弹层从 chip 长出来、关上缩回
 * chip —— 与规格 chip 同一套（`useStudioChipPopoverMotion`，宿主用描边外观圈定）。
 * ⚠ 每一格留空 = 底模默认：值原样是字符串，空串才是「没改」，⛔ 不塞一个假的默认数。
 */
export function LoraParamsChip({
  sampler,
  onSamplerChange,
  scheduler,
  onSchedulerChange,
  steps,
  onStepsChange,
  cfg,
  onCfgChange,
  seed,
  onSeedChange,
  seedToFix,
  upscaler,
  onUpscalerChange,
  upscaleNote,
  hires,
  onHiresChange,
  hiresPreviewSize = null,
  hiresNote,
  faceDetailer,
  onFaceDetailerChange,
  error,
  customCount,
  defaults = null,
  variant = 'default',
  disabled = false,
}: LoraParamsChipProps) {
  const t = useTranslations('LoraWorkbench')
  const chip = useStudioChipClasses()
  const [open, setOpen] = useState(false)
  // 桌面这颗在工具行右端，往左展开；手机那颗跟在左边一串后面，左缘对齐自己。
  const align = variant === 'micro' ? 'end' : 'start'
  const motion = useStudioChipPopoverMotion({
    side: 'top',
    align,
    sideOffset: 8,
  })

  const shownSampler = sampler.trim() || defaults?.sampler || ''
  const shownSteps = steps.trim() || (defaults ? String(defaults.steps) : '')
  const refinementParts = [
    hires?.enabled
      ? t('generate.hiresSummaryShort', { scale: String(hires.scale) })
      : null,
    faceDetailer?.enabled ? t('generate.faceDetailerSummaryShort') : null,
    upscaler === '4x-AnimeSharp' ? t('generate.upscaleSummaryShort') : null,
  ].filter((part): part is string => part !== null)
  const summaryParts = [
    shownSampler || null,
    shownSteps ? t('generate.paramsSteps', { steps: shownSteps }) : null,
    cfg.trim() ? t('generate.paramsCfg', { cfg: cfg.trim() }) : null,
    ...refinementParts,
  ].filter((part): part is string => part !== null)
  const summary =
    summaryParts.length > 0
      ? summaryParts.join(' · ')
      : customCount > 0
        ? t('generate.advanced.customSummary', { count: customCount })
        : t('generate.paramsDefault')
  const seedFixed = seed.trim().length > 0

  const row = (label: string, control: React.ReactNode) => (
    <div className="flex min-h-8 items-center gap-3 text-2sm">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      {control}
    </div>
  )

  // 步数 / CFG：黑色胖条（ui-spec §9「滑杆」），值写在右边；没动过写底模默认（浅字）。
  const numberField = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    range: { min: number; max: number; step: number; fallback: number },
  ) =>
    row(
      label,
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Slider
          aria-label={t('generate.advanced.sliderLabel', { label })}
          min={range.min}
          max={range.max}
          step={range.step}
          value={[Number(value) || range.fallback]}
          onValueChange={([next]) => onChange(String(next))}
        />
        {/* 值写在右边（等宽）：也能直接敲一个数；没动过时浅字写底模默认。 */}
        <Input
          type="number"
          min={range.min}
          max={range.max}
          step={range.step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={String(range.fallback)}
          aria-label={label}
          bare
          className="h-7 w-11 shrink-0 text-right font-mono tabular-nums"
        />
      </div>,
    )

  // 采样器 / 调度器：灰底下拉，没动过写「默认」浅字。
  const selectField = (
    label: string,
    value: string,
    options: readonly string[],
    onChange: (value: string) => void,
  ) =>
    row(
      label,
      <Select
        value={value || DEFAULT_OPTION}
        onValueChange={(next) => onChange(next === DEFAULT_OPTION ? '' : next)}
      >
        <SelectTrigger
          size="sm"
          aria-label={label}
          className={cn(
            'min-w-0 flex-1 border-0 bg-muted font-mono shadow-none',
            !value && 'font-sans text-muted-foreground',
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_OPTION}>
            {t('generate.paramsDefaultShort')}
          </SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    )

  // Seed / 放大：小号切换条（ui-spec ㊲ `LoraParams`）。
  const toggleField = <T extends string>(
    label: string,
    ariaLabel: string,
    value: T,
    items: readonly { value: T; label: string }[],
    onChange: (value: T) => void,
  ) =>
    row(
      label,
      // 撑满的是标签右边剩下那一段，⛔ 整行宽（`fill` 是 `w-full`，直接放进行里会被标签推出弹层）。
      <div className="min-w-0 flex-1">
        <LiquidSegmented
          ariaLabel={ariaLabel}
          size="row"
          semantics="radio"
          fill
          value={value}
          items={items}
          onChange={onChange}
        />
      </div>,
    )

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${t('generate.advanced.title')} · ${summary}`}
          className={
            variant === 'micro'
              ? cn(
                  'touch-target-y relative inline-flex h-7 min-w-0 max-w-44 items-center gap-1.5 rounded-full px-2 text-2sm text-ink-2 transition-colors duration-fast ease-standard hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
                  error
                    ? 'bg-status-risk-surface text-status-risk hover:bg-status-risk-surface hover:text-status-risk'
                    : open
                      ? 'bg-fill-strong text-foreground'
                      : customCount > 0
                        ? 'text-foreground'
                        : undefined,
                )
              : cn(
                  chip.trigger,
                  'touch-target-y min-w-0 justify-center max-md:size-8 max-md:shrink-0 max-md:px-0 md:max-w-56',
                  error
                    ? 'bg-status-risk-surface text-status-risk hover:bg-status-risk-surface hover:text-status-risk'
                    : open
                      ? chip.open
                      : customCount > 0
                        ? chip.set
                        : undefined,
                )
          }
        >
          <SlidersHorizontal
            aria-hidden
            className={cn(
              variant === 'micro' ? 'size-3 shrink-0' : 'size-3.75 shrink-0',
              error
                ? 'text-status-risk'
                : customCount > 0
                  ? 'text-foreground'
                  : 'text-muted-foreground',
            )}
          />
          {variant !== 'micro' && customCount > 0 && !error ? (
            <span
              aria-hidden
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-foreground md:hidden"
            />
          ) : null}
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-left',
              variant === 'micro' ? 'inline' : 'hidden md:inline',
            )}
          >
            {summary}
          </span>
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={t('generate.advanced.title')}
        side="top"
        align={align}
        sideOffset={8}
        collisionPadding={12}
        style={motion.style}
        className={cn(
          studioToolPopoverBaseClass,
          'w-85 overflow-y-auto overscroll-contain p-3.5',
          motion.className,
        )}
      >
        <div className="flex flex-col gap-2.5">
          {error ? (
            <p
              role="alert"
              className="rounded-md bg-status-risk-surface px-2.5 py-2 text-2xs text-status-risk"
            >
              {error}
            </p>
          ) : null}
          {selectField(
            t('generate.paramsLabels.sampler'),
            sampler,
            RUNNER_SAMPLERS,
            onSamplerChange,
          )}
          {selectField(
            t('generate.paramsLabels.scheduler'),
            scheduler,
            RUNNER_SCHEDULERS,
            onSchedulerChange,
          )}
          {numberField(t('generate.paramsLabels.steps'), steps, onStepsChange, {
            min: 1,
            max: 100,
            step: 1,
            fallback: defaults?.steps ?? 30,
          })}
          {numberField(t('generate.paramsLabels.cfg'), cfg, onCfgChange, {
            min: 0,
            max: 30,
            step: 0.1,
            fallback: defaults?.cfg ?? 7,
          })}
          {toggleField(
            t('generate.paramsLabels.seed'),
            t('generate.paramsLabels.seed'),
            seedFixed ? 'fixed' : 'random',
            [
              { value: 'random', label: t('generate.seedRandom') },
              { value: 'fixed', label: t('generate.seedFixed') },
            ],
            (next) => onSeedChange(next === 'fixed' ? seedToFix() : ''),
          )}
          {seedFixed ? (
            <div className="flex items-center gap-3 pl-17">
              <Input
                value={seed}
                onChange={(event) => onSeedChange(event.target.value.trim())}
                inputMode="numeric"
                aria-label={t('generate.advanced.seed')}
                className="h-8 min-w-0 flex-1 px-2.5 font-mono tabular-nums"
              />
            </div>
          ) : null}
          <div className="flex flex-col gap-2.5 border-t border-border/60 pt-2.5">
            {hires && onHiresChange ? (
              <div className="flex flex-col gap-2">
                <div className="flex min-h-7 items-center justify-between gap-2 text-2sm">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="text-foreground">
                      {t('generate.paramsLabels.hires')}
                    </span>
                    {hires.enabled && hiresPreviewSize ? (
                      <span className="truncate font-mono text-2xs tabular-nums text-muted-foreground">
                        {hiresPreviewSize}
                      </span>
                    ) : null}
                  </div>
                  <Switch
                    checked={hires.enabled}
                    onCheckedChange={(checked) =>
                      onHiresChange({ ...hires, enabled: checked })
                    }
                    aria-label={t('generate.paramsLabels.hires')}
                  />
                </div>
                {hires.enabled ? (
                  <div className="flex items-center gap-2 border-l-2 border-border pl-2.5 text-2xs">
                    <div className="w-24 shrink-0">
                      <LiquidSegmented
                        ariaLabel={t('generate.paramsLabels.hires')}
                        size="row"
                        semantics="radio"
                        fill
                        value={String(hires.scale)}
                        items={[
                          { value: '1.5', label: '1.5×' },
                          { value: '2', label: '2×' },
                        ]}
                        onChange={(next) =>
                          onHiresChange({
                            ...hires,
                            scale: next === '2' ? 2 : 1.5,
                          })
                        }
                      />
                    </div>
                    <span className="shrink-0 text-muted-foreground">
                      {t('generate.paramsLabels.hiresDenoise')}
                    </span>
                    <Slider
                      aria-label={t('generate.paramsLabels.hiresDenoise')}
                      min={0.2}
                      max={0.6}
                      step={0.05}
                      value={[hires.denoise]}
                      onValueChange={([next]) => {
                        if (next !== undefined)
                          onHiresChange({ ...hires, denoise: next })
                      }}
                    />
                    <span className="w-8 shrink-0 text-right font-mono tabular-nums text-foreground">
                      {hires.denoise.toFixed(2)}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}
            {faceDetailer && onFaceDetailerChange ? (
              <div className="flex min-h-7 items-center justify-between gap-2 text-2sm">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-foreground">
                    {t('generate.paramsLabels.faceDetailer')}
                  </span>
                  {faceDetailer.enabled ? (
                    <Select
                      value={faceDetailer.mode}
                      onValueChange={(next) => {
                        if (
                          next === 'auto' ||
                          next === 'anime' ||
                          next === 'photo'
                        ) {
                          onFaceDetailerChange({ ...faceDetailer, mode: next })
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={t('generate.paramsLabels.faceDetailer')}
                        className="h-7 w-24 border-0 bg-muted px-2 text-2sm shadow-none"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">
                          {t('generate.faceDetectorModes.auto')}
                        </SelectItem>
                        <SelectItem value="anime">
                          {t('generate.faceDetectorModes.anime')}
                        </SelectItem>
                        <SelectItem value="photo">
                          {t('generate.faceDetectorModes.photo')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
                <Switch
                  checked={faceDetailer.enabled}
                  onCheckedChange={(checked) =>
                    onFaceDetailerChange({ ...faceDetailer, enabled: checked })
                  }
                  aria-label={t('generate.paramsLabels.faceDetailer')}
                />
              </div>
            ) : null}
            {toggleField(
              t('generate.paramsLabels.upscale'),
              t('generate.advanced.upscaler'),
              upscaler,
              [
                { value: 'none', label: t('generate.upscaleNone') },
                { value: '4x-AnimeSharp', label: '4x-AnimeSharp' },
              ],
              onUpscalerChange,
            )}
            {upscaleNote ? (
              <p
                className={cn(
                  'text-2xs',
                  upscaleNote.warn
                    ? 'text-status-warning'
                    : 'text-muted-foreground',
                )}
              >
                {upscaleNote.text}
              </p>
            ) : null}
            {hiresNote && !hires?.enabled ? (
              <p className="text-2xs text-muted-foreground">{hiresNote}</p>
            ) : null}
          </div>
        </div>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
