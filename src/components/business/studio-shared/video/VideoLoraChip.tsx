'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { editVideoLoras, videoLoraName } from '@/lib/video-lora'
import {
  H3LoraPassSchema,
  MAX_VIDEO_LORAS,
  type VideoLoraMount,
} from '@/types/video-lora'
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

interface VideoLoraChipProps {
  readonly loras: readonly VideoLoraMount[]
  readonly onChange: (next: VideoLoraMount[]) => void
  readonly draft?: boolean
  readonly disabled?: boolean
  /** Compact chip appearance for Canvas NodePromptBar. */
  readonly compact?: boolean
  readonly popoverAlign?: 'start' | 'end'
  readonly popoverSide?: 'top' | 'bottom'
}

/** 工作台和画布共用一份分轮挂载栈。 */
export function VideoLoraChip({
  loras,
  onChange,
  disabled = false,
  compact = false,
  draft = false,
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

  const [replacing, setReplacing] = useState<VideoLoraMount | null>(null)
  const apply = (result: ReturnType<typeof editVideoLoras>) => {
    if (disabled) return false
    if (!result.ok) {
      toast.error(
        result.reason === 'limit'
          ? t('limitHint', { max: MAX_VIDEO_LORAS })
          : t(result.reason),
      )
      return false
    }
    onChange(result.items)
    return true
  }
  const pick = (item: VideoLoraMount | null) => {
    setReplacing(item)
    setOpen(false)
    setPickerOpen(true)
  }
  const handleConfirmPicked = async (
    assets: LoraAssetRecord[],
  ): Promise<boolean> => {
    if (replacing && assets.length !== 1) {
      toast.error(t('pickOne'))
      return false
    }
    let items = [...loras]
    for (const asset of assets) {
      if (!asset.loraUrl) return false
      const chosen = { url: asset.loraUrl, name: asset.name }
      const prior = items.find((item) => item.url === asset.loraUrl)
      const result = replacing
        ? editVideoLoras(items, {
            action: 'replace',
            index: items.findIndex(
              (item) =>
                item.url === replacing.url &&
                (item.pass ?? 'both') === (replacing.pass ?? 'both'),
            ),
            asset: chosen,
          })
        : editVideoLoras(items, {
            action: 'add',
            asset: chosen,
            pass:
              prior?.pass === 'pass1'
                ? 'pass2'
                : prior?.pass === 'pass2'
                  ? 'pass1'
                  : 'both',
          })
      if (!result.ok) return apply(result)
      items = result.items
    }
    return apply({ ok: true, items })
  }
  const count = loras.length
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
              <div className="flex max-h-[50dvh] flex-col gap-2 overflow-y-auto">
                {loras.map((item, index) => (
                  <div
                    key={`${item.url}-${index}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-2xs font-medium text-foreground">
                        {videoLoraName(item)}
                      </span>
                      <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                        {(item.scale ?? 1).toFixed(2)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="px-1"
                        disabled={disabled}
                        onClick={() => pick(item)}
                      >
                        {t('replace')}
                      </Button>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          apply(
                            editVideoLoras(loras, { action: 'remove', index }),
                          )
                        }
                        aria-label={t('remove')}
                        className="touch-target grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                    <div
                      role="group"
                      aria-label={t('scope', { name: videoLoraName(item) })}
                      className="flex rounded-full bg-surface-fill p-0.5"
                    >
                      {H3LoraPassSchema.options.map((pass) => (
                        <Button
                          key={pass}
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={disabled}
                          aria-pressed={(item.pass ?? 'both') === pass}
                          className="flex-1 px-1 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-soft"
                          onClick={() =>
                            apply(
                              editVideoLoras(loras, {
                                action: 'scope',
                                index,
                                pass,
                              }),
                            )
                          }
                        >
                          {t(pass)}
                        </Button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={item.scale ?? 1}
                      disabled={disabled}
                      aria-label={t('strength')}
                      onChange={(event) =>
                        apply(
                          editVideoLoras(loras, {
                            action: 'weight',
                            index,
                            weight: Number(event.target.value),
                          }),
                        )
                      }
                      className="h-1.5 w-full cursor-pointer accent-foreground"
                    />
                  </div>
                ))}
              </div>
            )}

            {draft && loras.some((item) => item.pass === 'pass2') ? (
              <p className="text-2xs text-muted-foreground">{t('draftHint')}</p>
            ) : null}
            <button
              type="button"
              disabled={disabled || !canAddMore}
              onClick={() => pick(null)}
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
