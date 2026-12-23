'use client'

import { useCallback, useMemo, useState } from 'react'
import { Layers, Plus, X } from '@/components/icons'
import { useTranslations } from 'next-intl'

import type { LoraAssetRecord } from '@/types'
import { LoraPickerDialog } from '@/features/lora'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import {
  studioOutlineChipClass,
  studioOutlineChipCompactClass,
  studioOutlineChipCompactLabelClass,
  studioOutlineChipSetClass,
} from '@/components/ui/chip'
import {
  studioToolPopoverBaseClass,
  studioToolSurfaceSizeClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { cn } from '@/lib/utils'

export const MAX_VIDEO_LORAS = 4
const DEFAULT_VIDEO_LORA_SCALE = 1.0

export interface VideoLoraItem {
  readonly url: string
  readonly scale?: number
  readonly name?: string
}

interface VideoLoraChipProps {
  readonly loras: readonly VideoLoraItem[]
  readonly onChange: (
    next: Array<{ url: string; scale: number; name?: string }>,
  ) => void
  readonly disabled?: boolean
  /** Compact chip appearance for Canvas NodePromptBar. */
  readonly compact?: boolean
  readonly popoverAlign?: 'start' | 'end'
  readonly popoverSide?: 'top' | 'bottom'
}

function displayNameOf(item: VideoLoraItem): string {
  if (item.name?.trim()) return item.name.trim()
  try {
    const pathname = new URL(item.url).pathname
    const last = pathname.split('/').pop() ?? ''
    const decoded = decodeURIComponent(last).replace(/\.safetensors$/i, '')
    if (decoded) return decoded
  } catch {
    // Fallback to raw url stem
  }
  return item.url.slice(0, 32)
}

/**
 * Lightweight video LoRA chip (Slice 1 — global LoRAs for LoRA-capable video
 * models like self-hosted MiniMax H3 Runner). Renders an outline pill or
 * compact Canvas chip that opens a small strength-slider popover and bridges
 * into the existing `LoraPickerDialog` (defaulting to all LoRAs, no forced
 * base-model lock).
 */
export function VideoLoraChip({
  loras,
  onChange,
  disabled = false,
  compact = false,
  popoverAlign = 'start',
  popoverSide = 'top',
}: VideoLoraChipProps) {
  const t = useTranslations('StudioSpecChip.videoLora')
  const [open, setOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const popoverMotion = useStudioChipPopoverMotion({
    side: popoverSide,
    align: popoverAlign,
    sideOffset: 8,
  })

  const normalized = useMemo(
    () =>
      loras.map((item) => ({
        url: item.url,
        scale:
          typeof item.scale === 'number' && Number.isFinite(item.scale)
            ? item.scale
            : DEFAULT_VIDEO_LORA_SCALE,
        ...(item.name ? { name: item.name } : {}),
      })),
    [loras],
  )

  const handleScaleChange = useCallback(
    (index: number, scale: number) => {
      const clamped = Math.max(0, Math.min(2, Math.round(scale * 20) / 20))
      onChange(
        normalized.map((item, idx) =>
          idx === index ? { ...item, scale: clamped } : item,
        ),
      )
    },
    [normalized, onChange],
  )

  const handleRemove = useCallback(
    (index: number) => {
      onChange(normalized.filter((_, idx) => idx !== index))
    },
    [normalized, onChange],
  )

  const handleConfirmPicked = useCallback(
    async (assets: LoraAssetRecord[]): Promise<boolean> => {
      const seen = new Set(normalized.map((item) => item.url))
      const merged = [...normalized]
      for (const asset of assets) {
        if (!asset.loraUrl || seen.has(asset.loraUrl)) continue
        if (merged.length >= MAX_VIDEO_LORAS) break
        seen.add(asset.loraUrl)
        merged.push({
          url: asset.loraUrl,
          scale: DEFAULT_VIDEO_LORA_SCALE,
          name: asset.name,
        })
      }
      onChange(merged)
      return true
    },
    [normalized, onChange],
  )

  const count = normalized.length
  const canAddMore = count < MAX_VIDEO_LORAS

  return (
    <>
      <ResponsivePopover open={open} onOpenChange={setOpen}>
        <ResponsivePopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={t('title')}
            data-testid="video-lora-chip"
            className={cn(
              'touch-target-y',
              compact
                ? cn(
                    'nodrag nopan inline-flex h-7 items-center gap-1 rounded-full border-0 bg-surface-fill px-2.5 text-2sm text-foreground transition-colors duration-fast hover:bg-surface-fill-hover focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
                    count > 0 && 'bg-surface-fill-track font-medium',
                  )
                : cn(
                    studioOutlineChipClass,
                    studioOutlineChipCompactClass,
                    count > 0 && studioOutlineChipSetClass,
                  ),
            )}
          >
            <Layers className={compact ? 'size-3.5' : 'size-4'} aria-hidden />
            <span
              className={cn(
                !compact && studioOutlineChipCompactLabelClass,
                'tabular-nums',
              )}
            >
              {count > 0 ? `${t('label')} · ${count}` : t('label')}
            </span>
          </button>
        </ResponsivePopoverTrigger>
        <ResponsivePopoverContent
          style={popoverMotion.style}
          label={t('title')}
          side={popoverSide}
          align={popoverAlign}
          sideOffset={8}
          collisionPadding={12}
          data-video-lora-popover
          className={cn(
            studioToolPopoverBaseClass,
            studioToolSurfaceSizeClass.action,
            'w-76 p-3',
            popoverMotion.className,
          )}
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xs font-medium text-muted-foreground">
                {t('title')}
              </span>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground/80">
                {count}/{MAX_VIDEO_LORAS}
              </span>
            </div>

            {count === 0 ? (
              <p className="py-2 text-2xs text-muted-foreground/80">
                {t('empty', { max: MAX_VIDEO_LORAS })}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {normalized.map((item, index) => (
                  <div
                    key={`${item.url}-${index}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-2xs font-medium text-foreground">
                        {displayNameOf(item)}
                      </span>
                      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                        {item.scale.toFixed(2)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemove(index)}
                        aria-label={t('remove')}
                        className="touch-target grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={item.scale}
                      aria-label={t('strength')}
                      onChange={(event) =>
                        handleScaleChange(index, Number(event.target.value))
                      }
                      className="h-1.5 w-full cursor-pointer accent-foreground"
                    />
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              disabled={!canAddMore}
              onClick={() => {
                setOpen(false)
                setPickerOpen(true)
              }}
              className="touch-target-y inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-background/50 px-2.5 text-2xs font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-45"
            >
              <Plus className="size-3.5" aria-hidden />
              {canAddMore ? t('add') : t('limitHint', { max: MAX_VIDEO_LORAS })}
            </button>
          </div>
        </ResponsivePopoverContent>
      </ResponsivePopover>

      <LoraPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        stage={{ base: null, baseLabel: null }}
        collect={{
          mounted: [],
          onConfirm: handleConfirmPicked,
        }}
      />
    </>
  )
}
