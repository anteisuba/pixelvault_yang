import { render, screen, fireEvent } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it, vi } from 'vitest'

import {
  LORA_TRAINING_BASE_MODELS,
  LORA_TRAINING_PRESETS,
} from '@/constants/lora'

import { PresetGrid } from './PresetGrid'

import { en } from '@/messages'

function renderGrid(selectedId: string | null = null, onSelect = vi.fn()) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PresetGrid selectedId={selectedId as never} onSelect={onSelect} />
    </NextIntlClientProvider>,
  )
}

describe('PresetGrid', () => {
  it('renders exactly LORA_TRAINING_PRESETS.length cards', () => {
    renderGrid()
    for (const preset of LORA_TRAINING_PRESETS) {
      // Each card has data-preset-id matching the preset
      expect(
        document.querySelector(`[data-preset-id="${preset.id}"]`),
      ).not.toBeNull()
    }
  })

  it('fires onSelect when a preset is clicked', () => {
    const onSelect = vi.fn()
    renderGrid(null, onSelect)
    const preset = LORA_TRAINING_PRESETS[0]
    const card = document.querySelector(
      `[data-preset-id="${preset.id}"]`,
    ) as HTMLElement
    fireEvent.click(card)
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: preset.id }),
    )
  })

  it('only offers presets that can actually be trained', () => {
    const trainable = LORA_TRAINING_BASE_MODELS.filter((m) => m.available).map(
      (m) => m.id as string,
    )
    renderGrid()
    for (const preset of LORA_TRAINING_PRESETS) {
      expect(trainable).toContain(preset.baseModel)
    }
    expect(screen.getAllByRole('button')).toHaveLength(
      LORA_TRAINING_PRESETS.length,
    )
  })

  it('renders explanation footer when a preset is selected', () => {
    const preset = LORA_TRAINING_PRESETS[0]
    renderGrid(preset.id)
    const expected = (en as unknown as Record<string, Record<string, string>>)
      .LoraTraining[preset.explanationKey]
    expect(screen.getByText(expected)).toBeInTheDocument()
  })

  it('does not render footer when no preset is selected', () => {
    renderGrid(null)
    // Idle footer was cut to reduce visual noise — no preset selected
    // means no body text under the grid. The explanation copy only
    // appears once a card is picked.
    expect(
      screen.queryByText(
        (en as unknown as Record<string, Record<string, string>>).LoraTraining
          .presetFooterIdle,
      ),
    ).toBeNull()
  })
})
