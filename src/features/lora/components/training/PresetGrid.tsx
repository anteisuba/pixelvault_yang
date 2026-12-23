'use client'

import { memo } from 'react'
import { Box, Palette, Sparkles, User } from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  LORA_TRAINING_PRESETS,
  type LoraTrainingPreset,
  type LoraTrainingPresetId,
} from '@/constants/lora'
import { cn } from '@/lib/utils'

export interface PresetGridProps {
  selectedId: LoraTrainingPresetId | null
  onSelect: (preset: LoraTrainingPreset) => void
  className?: string
}

/**
 * Grid of training presets. Selecting a card fills the form's loraType /
 * baseModel / suggestedTriggerWord in one click — "I just want a
 * character LoRA, don't make me think about dials" path. Memoized because
 * the preset list is static; only `selectedId` changes.
 */
export const PresetGrid = memo(function PresetGrid({
  selectedId,
  onSelect,
  className,
}: PresetGridProps) {
  const t = useTranslations('LoraTraining')
  const selected = LORA_TRAINING_PRESETS.find((p) => p.id === selectedId)

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="grid grid-cols-2 gap-2">
        {LORA_TRAINING_PRESETS.map((preset) => (
          <PresetCard
            key={preset.id}
            preset={preset}
            isSelected={preset.id === selectedId}
            onSelect={onSelect}
          />
        ))}
      </div>
      {selected ? (
        <p className="text-2xs text-muted-foreground">
          {t(selected.explanationKey)}
        </p>
      ) : null}
    </div>
  )
})

interface PresetCardProps {
  preset: LoraTrainingPreset
  isSelected: boolean
  onSelect: (preset: LoraTrainingPreset) => void
}

/** 只有图标和名字；说明等选中了才在格子下面出一行。 */
function PresetCard({ preset, isSelected, onSelect }: PresetCardProps) {
  const t = useTranslations('LoraTraining')
  const Icon = PRESET_ICONS[preset.icon]

  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={() => onSelect(preset)}
      className={cn(
        // 平铺在白板上的浅底格（ui-spec §3.2 `fill`），⛔ 描边卡；选中深一档（`fill-strong`）。
        'touch-target-y flex h-10 items-center gap-2 rounded-12 bg-muted px-3 text-left transition-[background-color,scale] duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus active:scale-98 motion-reduce:active:scale-100 coarse:h-11',
        isSelected && 'bg-fill-strong',
      )}
      data-preset-id={preset.id}
    >
      <Icon
        className={cn(
          'size-4 shrink-0',
          isSelected ? 'text-foreground' : 'text-muted-foreground',
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-2sm font-semibold text-foreground">
        {t(preset.nameKey)}
      </span>
    </button>
  )
}

const PRESET_ICONS = {
  sparkles: Sparkles,
  user: User,
  palette: Palette,
  box: Box,
} as const
