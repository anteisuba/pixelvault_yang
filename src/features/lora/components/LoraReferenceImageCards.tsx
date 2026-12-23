'use client'

import { useRef, useState, type ChangeEvent } from 'react'
import { Plus } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { AssetSelectorDialog } from '@/features/assets'
import { ImagePickerPopoverBody } from '@/components/business/studio-shared/ImagePickerPopoverBody'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { Button } from '@/components/ui/button'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Slider } from '@/components/ui/slider'
import type { NumericRange } from '@/constants/provider-capabilities'
import type { useImageUpload } from '@/hooks/use-image-upload'
import { KeyTip } from '@/features/lora/components/KeyTip'
import { cn } from '@/lib/utils'
import type { GenerationRecord } from '@/types'

export type LoraReferenceFitMode = 'preserve' | 'crop'

interface LoraReferenceImageCardsProps {
  /** Owned by the parent (GenerateBranch) so handleGenerate can read the
   *  enabled reference URLs; passed in rather than instantiated here. */
  imageUpload: ReturnType<typeof useImageUpload>
  strength: number
  onStrengthChange: (value: number) => void
  strengthConfig: NumericRange
  /** 图生图参考图尺寸适配（Runner 专属）：默认保比例不裁切，可选居中裁切。 */
  referenceFit?: LoraReferenceFitMode
  onReferenceFitChange?: (value: LoraReferenceFitMode) => void
  disabled?: boolean
  /** 手机端由输入框的「＋」菜单受控唤起，自己不画触发键。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}

/**
 * 输入框工具行那一颗「参考图」（lora-generate.md §2.4）：弹层 / 抽屉里上传 / 最近 /
 * 素材库 + 参考强度，缩略图由输入框自己排在提示词上方。
 */
export function LoraReferenceImageCards({
  imageUpload,
  strength,
  onStrengthChange,
  strengthConfig,
  referenceFit,
  onReferenceFitChange,
  disabled,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: LoraReferenceImageCardsProps) {
  const t = useTranslations('ImageChip')
  const chip = useStudioChipClasses()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const addOpen = controlledOpen ?? uncontrolledOpen
  const setAddOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    controlledOnOpenChange?.(next)
  }
  const [assetDialogOpen, setAssetDialogOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const entries = imageUpload.referenceEntries
  const enabledCount = imageUpload.referenceImages.length

  /** 同 `ReferenceImageChip`：`addFromUrl` = 追加语义 → 多选 + 剩余容量。 */
  const remainingReferenceSlots = Number.isFinite(imageUpload.maxImages)
    ? Math.max(0, imageUpload.maxImages - imageUpload.referenceEntries.length)
    : undefined

  const handleSelectAssets = async (gens: GenerationRecord[]) => {
    for (const gen of gens) {
      await handleSelectAsset(gen)
    }
  }

  const handleSelectAsset = async (gen: GenerationRecord) => {
    // AssetSelectorDialog is locked to image, but guard so a non-image asset
    // never gets attached as a reference.
    if (gen.outputType !== 'IMAGE') return
    await imageUpload.addFromUrl(gen.url)
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void imageUpload.handleFileChange(file)
    setAddOpen(false)
  }

  const openLibrary = () => {
    // Close the popover before the full-screen picker so the two focus
    // traps don't fight (mirrors the Studio chip pattern).
    setAddOpen(false)
    setAssetDialogOpen(true)
  }

  const isFull =
    Number.isFinite(imageUpload.maxImages) &&
    imageUpload.maxImages > 0 &&
    entries.length >= imageUpload.maxImages
  // 与图片台同一个弹层（ui-spec.md §9「输入框」；owner 2026-11-04 G）—— 钮上不写字、
  // 不报数，挂上的图排在提示词上方。
  return (
    <>
      <StudioToolSurface open={addOpen} onOpenChange={setAddOpen}>
        {hideTrigger ? (
          <StudioToolSurfaceTrigger asChild>
            <span className="sr-only" aria-hidden />
          </StudioToolSurfaceTrigger>
        ) : (
          <KeyTip label={t('referenceLabel')}>
            <StudioToolSurfaceTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={t('referenceLabel')}
                className={cn(addOpen && 'bg-fill-strong text-foreground')}
              >
                <Plus aria-hidden />
              </Button>
            </StudioToolSurfaceTrigger>
          </KeyTip>
        )}
        <StudioToolPopoverContent
          size="action"
          side="top"
          align={chip.popoverAlign}
          sideOffset={chip.popoverSideOffset}
          label={t('referenceLabel')}
          className="p-3.5"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
            disabled={disabled}
          />
          <ImagePickerPopoverBody
            dropHint={t('dropHint')}
            recentLabel={t('recentAssets')}
            recentEmptyLabel={t('recentAssetsEmpty')}
            openLibraryLabel={t('openLibrary')}
            onPickFile={() => fileInputRef.current?.click()}
            onDropFile={(file) => {
              void imageUpload.handleFileChange(file)
              setAddOpen(false)
            }}
            onPickAsset={(generation) => {
              void handleSelectAsset(generation)
              setAddOpen(false)
            }}
            onOpenLibrary={openLibrary}
            disabledReason={
              isFull
                ? t('limitReached', { max: imageUpload.maxImages })
                : undefined
            }
            headerSlot={
              <div className="flex flex-col gap-2.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-md font-semibold">
                    {t('referenceLabel')}
                  </span>
                  <span className="text-2xs tabular-nums text-muted-foreground">
                    {Number.isFinite(imageUpload.maxImages) &&
                    imageUpload.maxImages > 0
                      ? t('attachedOfMax', {
                          count: entries.length,
                          max: imageUpload.maxImages,
                        })
                      : t('attachedCount', { count: entries.length })}
                  </span>
                </div>
                {/* 参考强度只在真有能用的参考图时出现（§3.2.3）。 */}
                {enabledCount > 0 ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2.5 text-2xs text-muted-foreground">
                      <span className="shrink-0">{t('referenceStrength')}</span>
                      <Slider
                        aria-label={t('referenceStrength')}
                        title={t('referenceStrengthHint')}
                        value={[strength]}
                        onValueChange={([value]) => onStrengthChange(value)}
                        min={strengthConfig.min}
                        max={strengthConfig.max}
                        step={strengthConfig.step}
                      />
                      <span className="min-w-8 text-right font-mono font-semibold tabular-nums text-foreground">
                        {strength.toFixed(2)}
                      </span>
                    </div>
                    {referenceFit && onReferenceFitChange ? (
                      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span className="shrink-0">
                          {t('referenceFitLabel')}
                        </span>
                        <LiquidSegmented
                          size="row"
                          semantics="radio"
                          ariaLabel={t('referenceFitLabel')}
                          value={referenceFit}
                          onChange={onReferenceFitChange}
                          disabled={disabled}
                          items={[
                            {
                              value: 'preserve',
                              label: t('referenceFitPreserve'),
                            },
                            {
                              value: 'crop',
                              label: t('referenceFitCrop'),
                            },
                          ]}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            }
          />
        </StudioToolPopoverContent>
      </StudioToolSurface>
      <AssetSelectorDialog
        open={assetDialogOpen}
        onOpenChange={setAssetDialogOpen}
        multiSelect
        maxSelection={remainingReferenceSlots}
        onConfirmMany={(gens) => void handleSelectAssets(gens)}
        title={t('pickTitle')}
        description={t('description')}
        mediaType="image"
      />
    </>
  )
}
