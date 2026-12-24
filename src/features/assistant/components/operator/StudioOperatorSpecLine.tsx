'use client'

/**
 * **规格行**（D12 A 定稿 · P1 / B6）—— 输入框正上方那一行灰字
 * 「Nano Banana Pro · 1:1 · 1 张 ▾」，说的是「这一句发出去会产出什么」。
 *
 * ⭐ 点它**就地**弹出模型 / 比例 / 清晰度 / 张数（B6：此前点开的是参数栏里那一颗，
 * 浮层弹到最左边，离手指头半个屏幕）。档位读宿主现算的 `generationControls`；三条分段条
 * 就是台上规格 chip 里那几条（`studio-shared/spec`），⛔ 这边再画一套。
 * ⚠ 宿主没有 `controls`（画布 / LoRA 装配台）时渲染成**非交互的一句读数**：
 * 不画 chevron、不加 hover、不是 button —— ⛔ 不做「点了没反应」。
 */

import { useState, type ComponentType } from 'react'
import { Check, ChevronDown, ChevronRight } from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  STUDIO_OPERATOR_GENERATE_KNOB_IDS,
  type StudioOperatorGenerateKnob,
} from '@/constants/studio-assistant-operator'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import {
  studioToolPopoverBaseClass,
  studioToolSurfaceSizeClass,
} from '@/components/business/studio-shared/primitives/tool-surface'
import {
  SpecBatchCountSection,
  SpecPictureSections,
} from '@/components/business/studio-shared/spec'
import type { SpecTier } from '@/lib/spec-chip-model'
import { cn } from '@/lib/utils'
import type { StudioOperatorGenerationControls } from '@/types/studio-assistant-operator'

const toTiers = (values: readonly string[]): SpecTier[] =>
  values.map((value) => ({ value, supported: true }))

/** 模型多于五行时，选中的那一行打开就看得见；只滚列表自己，⛔ `scrollIntoView` 连着滚外面。 */
function scrollToSelected(row: HTMLButtonElement | null) {
  const list = row?.parentElement
  if (row && list) list.scrollTop = row.offsetTop - list.offsetTop
}

interface StudioOperatorSpecLineProps {
  domainIcon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  /** 读屏先要知道这是哪个域（这一行写的只是「Seedream 5.0 Pro · 1:1 · 4 张」）。 */
  domainName: string
  text: string
  controls?: StudioOperatorGenerationControls
  onPick?(knob: StudioOperatorGenerateKnob, value: string): void
  /**
   * 首页那份小配方（owner 11-18）：没有台可以就地调，点这一行 = 带着配方开对应工作台。
   * 给了它就不弹档位浮层（`controls` / `onPick` 不看）。
   */
  onOpenBench?(): void
  /** 点开后前往哪一台，用于读屏文案区分图片台 / 标签台。 */
  openBenchKind?: 'image' | 'tags'
}

export function StudioOperatorSpecLine({
  domainIcon: DomainIcon,
  domainName,
  text,
  controls,
  onPick,
  onOpenBench,
  openBenchKind,
}: StudioOperatorSpecLineProps) {
  const t = useTranslations('StudioOperator')
  const tSpec = useTranslations('StudioSpecChip')
  const [open, setOpen] = useState(false)
  const content = (
    <>
      <DomainIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{domainName}</span>
      <span className="min-w-0 truncate">{text}</span>
    </>
  )

  if (onOpenBench) {
    return (
      <button
        type="button"
        data-testid="operator-spec-line"
        data-action="open-bench"
        onClick={onOpenBench}
        className="touch-target-y mx-4 mb-1.5 flex h-8 min-w-0 shrink-0 items-center gap-1.5 self-start rounded-sm text-2xs text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
      >
        {content}
        <span className="sr-only">
          {openBenchKind === 'tags'
            ? t('confirm.generate.openTagBench')
            : t('confirm.generate.openBench')}
        </span>
        <ChevronRight className="size-3 shrink-0" aria-hidden />
      </button>
    )
  }

  if (!onPick || !controls || controls.models.length === 0) {
    return (
      <span
        data-testid="operator-spec-line"
        className="mx-4 mb-1.5 flex h-8 shrink-0 items-center gap-1.5 text-2xs text-muted-foreground"
      >
        {content}
      </span>
    )
  }

  const choices = controls.choicesByModel[controls.model?.id ?? '']
  const KNOB = STUDIO_OPERATOR_GENERATE_KNOB_IDS

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          data-testid="operator-spec-line"
          data-open={open || undefined}
          className="touch-target-y mx-4 mb-1.5 flex h-8 shrink-0 items-center gap-1.5 self-start rounded-sm text-2xs text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus data-open:text-foreground motion-reduce:transition-none"
        >
          {content}
          <span className="sr-only">{t('specLine.adjust')}</span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        side="top"
        align="start"
        label={t('specLine.adjust')}
        className={cn(
          studioToolPopoverBaseClass,
          studioToolSurfaceSizeClass.action,
          'max-h-(--radix-popover-content-available-height) overflow-y-auto overscroll-contain',
        )}
      >
        <div data-testid="operator-spec-menu" className="flex flex-col gap-3">
          <section
            role="group"
            aria-label={t('confirm.generate.model')}
            className="flex flex-col gap-1.5"
          >
            <p className="text-2xs text-muted-foreground">
              {t('confirm.generate.model')}
            </p>
            {/* 高 = 整五行，⛔ 从一行中间切断；打开时先滚到选中的那一行。 */}
            <div className="flex max-h-40 snap-y snap-mandatory flex-col overflow-y-auto coarse:max-h-55">
              {controls.models.map((model) => {
                const active = model.id === controls.model?.id
                return (
                  <button
                    key={model.id}
                    ref={active ? scrollToSelected : undefined}
                    type="button"
                    aria-pressed={active}
                    data-testid="operator-spec-option"
                    data-knob={KNOB.model}
                    data-value={model.id}
                    onClick={() => onPick(KNOB.model, model.id)}
                    className={cn(
                      'touch-target-y flex h-8 shrink-0 snap-start items-center justify-between gap-2 rounded-md px-2.5 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none coarse:h-11',
                      active && 'bg-row-selected font-semibold',
                    )}
                  >
                    <span className="truncate">{model.label}</span>
                    {active ? (
                      <Check className="size-4 shrink-0" aria-hidden />
                    ) : null}
                  </button>
                )
              })}
            </div>
          </section>
          {choices ? (
            <>
              <SpecPictureSections
                model={{
                  ratios: toTiers(choices.aspectRatios),
                  ratioLocked: false,
                  resolutions: toTiers(choices.resolutions).map((tier) => ({
                    ...tier,
                    pricePerSecond: null,
                  })),
                  resolutionNote: null,
                }}
                aspectRatio={controls.aspectRatio}
                onAspectRatioChange={(next) => onPick(KNOB.aspect, next)}
                resolution={controls.resolution}
                onResolutionChange={(next) => onPick(KNOB.resolution, next)}
                // 视频一次一条片子，没有张数这一格（`counts` 恒空）。
                resolutionLabel={tSpec(
                  choices.counts.length > 0
                    ? 'imageResolutionLabel'
                    : 'videoResolutionLabel',
                )}
              />
              {choices.counts.length > 0 ? (
                <SpecBatchCountSection
                  batchCount={{
                    value: controls.count,
                    options: choices.counts,
                    onChange: (next) => onPick(KNOB.count, String(next)),
                  }}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
