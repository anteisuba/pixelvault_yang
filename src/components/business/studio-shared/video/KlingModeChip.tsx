'use client'
import { useTranslations } from 'next-intl'
import {
  studioOutlineChipClass,
  studioOutlineChipCompactClass,
  studioOutlineChipSetClass,
} from '@/components/ui/chip'
import { cn } from '@/lib/utils'

export function KlingModeChip({
  mode,
  disabled,
  onChange,
  compact = false,
}: {
  mode?: 'precision' | 'director'
  disabled: boolean
  onChange: (mode: 'precision' | 'director') => void
  compact?: boolean
}) {
  const t = useTranslations('StudioSpecChip.klingMode')
  const precision = mode === 'precision'
  return (
    <button
      type="button"
      data-testid="kling-mode"
      disabled={disabled}
      aria-pressed={precision}
      title={t('hint')}
      aria-label={t('hint')}
      className={cn(
        studioOutlineChipClass,
        compact && studioOutlineChipCompactClass,
        precision && studioOutlineChipSetClass,
        'nodrag nopan touch-target-y',
      )}
      onClick={() => onChange(precision ? 'director' : 'precision')}
    >
      {t(precision ? 'precision' : 'director')}
    </button>
  )
}
