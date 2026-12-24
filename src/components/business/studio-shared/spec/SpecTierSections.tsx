'use client'

/**
 * 规格弹层里那三条分段条：比例 → 清晰度 → 张数。台上的规格 chip（`SpecChip`）和助手
 * 输入框上方那一行（`StudioOperatorSpecLine`）点开的是同一份，⛔ 哪边再各画一套。
 */

import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { formatUnitPriceAmount } from '@/constants/models/unit-prices'
import type { SpecChipModel, SpecTier } from '@/lib/spec-chip-model'
import { cn } from '@/lib/utils'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { StudioRatioGlyph } from '@/components/business/studio-shared/primitives/tool-surface'

export interface SpecBatchCount {
  readonly value: number
  readonly options: readonly number[]
  readonly locked?: boolean
  readonly note?: string
  onChange(next: number): void
}

export function SpecSection({
  label,
  note,
  locked,
  hint,
  compact = false,
  terminal = false,
  children,
}: {
  readonly compact?: boolean
  readonly terminal?: boolean
  readonly label: string
  readonly note?: ReactNode
  readonly locked?: boolean
  readonly hint?: string
  readonly children: ReactNode
}) {
  return (
    <div
      className={cn(
        'flex flex-col',
        compact ? 'gap-0' : 'gap-1.5',
        compact && terminal && '-mt-0.5',
        locked && 'opacity-50',
      )}
    >
      <div
        className={cn(
          'flex items-baseline justify-between gap-2',
          compact && 'mx-0.5 mt-0.5 mb-2',
        )}
      >
        <span
          className={cn(
            compact
              ? 'text-2xs leading-4 font-normal text-muted-foreground'
              : 'text-2xs text-muted-foreground',
          )}
          style={compact ? { letterSpacing: '0.02em' } : undefined}
        >
          {label}
        </span>
        {note ? (
          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
            {note}
          </span>
        ) : null}
      </div>
      {/* 分段条自己带轨道（`LiquidSegmented`），这里只管段与段之间的间距。 */}
      <div className={cn('flex', compact && (terminal ? 'mb-0.5' : 'mb-3'))}>
        {children}
      </div>
      {hint ? <p className="text-2xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

/** 不支持的档：仍画在分段条里（灰着、悬停写原因），只是点不动。 */
function unsupportedValues(tiers: readonly SpecTier[]): string[] {
  return tiers.filter((tier) => !tier.supported).map((tier) => tier.value)
}

export function SpecPictureSections({
  model,
  aspectRatio,
  onAspectRatioChange,
  resolution,
  onResolutionChange,
  resolutionLabel,
  resolutionLabels,
  ratioLockedHint,
  compact = false,
  disabled = false,
}: {
  readonly model: Pick<
    SpecChipModel,
    'ratios' | 'ratioLocked' | 'resolutions' | 'resolutionNote'
  >
  readonly aspectRatio: string | null
  onAspectRatioChange(next: string): void
  readonly resolution: string | null
  onResolutionChange(next: string): void
  /** 清晰度段的标题：图片「尺寸 / 清晰度」，视频「清晰度」。 */
  readonly resolutionLabel: string
  /** Optional display labels per resolution tier (e.g. H3 480p Draft / 1080p Refine). */
  readonly resolutionLabels?: Readonly<Partial<Record<string, string>>>
  /** 比例被首帧锁住时那一句「是谁锁的、怎么解除」。 */
  readonly ratioLockedHint?: string
  readonly compact?: boolean
  readonly disabled?: boolean
}) {
  const t = useTranslations('StudioSpecChip')
  const note =
    model.resolutionNote === null
      ? null
      : model.resolutionNote.kind === 'unsupported'
        ? // 段标题这一行说的是**模型**，⛔ 不是当前选中的那一档：把不支持的档全列出来。
          model.resolutionNote.maxSupported
          ? t('resolutionCeilingNote', {
              tiers: model.resolutionNote.tiers.join(' / '),
              max: model.resolutionNote.maxSupported,
            })
          : t('resolutionUnsupportedNote', {
              tiers: model.resolutionNote.tiers.join(' / '),
            })
        : t('priceDelta', {
            tier: model.resolutionNote.tier,
            amount: formatUnitPriceAmount(model.resolutionNote.deltaPerSecond),
          })
  const resolutionUnsupportedTitle = (tier: string) =>
    model.resolutionNote?.kind === 'unsupported' &&
    model.resolutionNote.maxSupported
      ? t('resolutionCeiling', {
          tier,
          max: model.resolutionNote.maxSupported,
        })
      : t('tierUnsupported', { tier })

  return (
    <>
      {model.ratios.length > 0 ? (
        <SpecSection
          compact={compact}
          label={t('aspectRatioLabel')}
          locked={model.ratioLocked}
          {...(model.ratioLocked && ratioLockedHint
            ? { hint: ratioLockedHint }
            : {})}
        >
          <LiquidSegmented
            items={model.ratios.map((tier) => ({
              value: tier.value,
              label: tier.value,
              icon: <StudioRatioGlyph ratio={tier.value} />,
              ...(tier.supported
                ? {}
                : { hint: t('tierUnsupported', { tier: tier.value }) }),
            }))}
            value={model.ratioLocked ? '' : (aspectRatio ?? '')}
            onChange={onAspectRatioChange}
            ariaLabel={t('aspectRatioLabel')}
            disabled={disabled}
            // 首帧锁住比例：整组灰着但仍可悬停（原因写在下面那行提示里）。
            disabledValues={
              model.ratioLocked
                ? model.ratios.map((tier) => tier.value)
                : unsupportedValues(model.ratios)
            }
            semantics="radio"
            size="stack"
            fill
            reselect
          />
        </SpecSection>
      ) : null}

      {model.resolutions.length > 0 ? (
        <SpecSection compact={compact} label={resolutionLabel} note={note}>
          <LiquidSegmented
            items={model.resolutions.map((tier) => ({
              value: tier.value,
              label: resolutionLabels?.[tier.value] ?? tier.value,
              ...(tier.supported
                ? {}
                : { hint: resolutionUnsupportedTitle(tier.value) }),
            }))}
            value={resolution ?? ''}
            onChange={onResolutionChange}
            ariaLabel={resolutionLabel}
            disabled={disabled}
            disabledValues={unsupportedValues(model.resolutions)}
            semantics="radio"
            size="sm"
            fill
            reselect
          />
        </SpecSection>
      ) : null}
    </>
  )
}

/** 张数：和比例、清晰度一样是一条分段条（owner 2026-10-08）。 */
export function SpecBatchCountSection({
  batchCount,
  disabled = false,
}: {
  readonly batchCount: SpecBatchCount
  readonly disabled?: boolean
}) {
  const t = useTranslations('StudioSpecChip')
  return (
    <SpecSection
      label={t('moreItem.batchCount')}
      locked={batchCount.locked}
      {...(batchCount.note ? { note: batchCount.note } : {})}
    >
      {/* 助手改张数时这一格闪一下（`studio-operator-flash`）。 */}
      <div data-assistant-field="count" className="w-full">
        <LiquidSegmented
          items={batchCount.options.map((count) => ({
            value: String(count),
            label: `×${count}`,
          }))}
          value={String(batchCount.value)}
          onChange={(next) => batchCount.onChange(Number(next))}
          ariaLabel={t('moreItem.batchCount')}
          disabled={disabled}
          semantics="radio"
          size="sm"
          fill
          reselect={batchCount.locked}
        />
      </div>
    </SpecSection>
  )
}
