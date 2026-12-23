'use client'

import { useTranslations } from 'next-intl'

import { useRunnerUsage } from '@/features/lora/hooks'
import { computeH3QuotaUnitsForSpec } from '@/lib/h3-quota'
import { cn } from '@/lib/utils'

interface H3QuotaBadgeProps {
  readonly resolution?: string | null
  readonly duration?: number | string | null
  readonly compact?: boolean
}

/**
 * Lightweight inline compute-unit readout shown only when a self-hosted
 * MiniMax H3 video model is selected. Shares the exact `computeH3QuotaUnitsForSpec`
 * weight rule with server-side enforcement.
 */
export function H3QuotaBadge({
  resolution,
  duration,
  compact = false,
}: H3QuotaBadgeProps) {
  const t = useTranslations('StudioSpecChip.h3Quota')
  const { usage } = useRunnerUsage(true)

  const video = usage?.video
  if (!video || !video.enabled) return null

  const cost = computeH3QuotaUnitsForSpec({ resolution, duration })
  const insufficient =
    !video.exempt && (!usage.platformEnabled || video.remaining < cost)

  const label = !usage.platformEnabled
    ? t('paused')
    : video.exempt
      ? t(compact ? 'exemptCompact' : 'exempt', { cost })
      : t(compact ? 'remainingCompact' : 'remaining', {
          cost,
          remaining: video.remaining,
          limit: video.limit,
        })

  return (
    <span
      data-testid="h3-quota-badge"
      className={cn(
        'inline-flex shrink-0 items-center font-mono tabular-nums',
        compact
          ? 'h-7 rounded-full bg-surface-fill/70 px-2 text-2xs text-muted-foreground'
          : 'text-2xs text-muted-foreground',
        insufficient && 'text-destructive',
      )}
    >
      {label}
    </span>
  )
}
