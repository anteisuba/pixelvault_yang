'use client'

import { useRef, useState, type ChangeEvent } from 'react'
import { Plus } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { AssetSelectorDialog } from '@/features/assets'
import { ImagePickerPopoverBody } from '@/components/business/studio-shared/ImagePickerPopoverBody'
import {
  StudioAttachmentList,
  StudioAttachmentRow,
} from '@/components/business/studio-shared/chrome/StudioAttachmentRow'
import { StudioBenchToolKey } from '@/components/business/studio-shared/chrome/StudioBenchFoot'
import { Spinner } from '@/components/ui/spinner'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Slider } from '@/components/ui/slider'
import type { NumericRange } from '@/constants/provider-capabilities'
import type { useImageUpload } from '@/hooks/use-image-upload'
import type { GenerationRecord } from '@/types'

export type LoraReferenceFitMode = 'preserve' | 'crop'

interface LoraReferenceSettingsProps {
  strength: number
  onStrengthChange: (value: number) => void
  strengthConfig: NumericRange
  /** 图生图参考图尺寸适配（Runner 专属）：默认保比例不裁切，可选居中裁切。 */
  referenceFit?: LoraReferenceFitMode
  onReferenceFitChange?: (value: LoraReferenceFitMode) => void
}

interface LoraReferenceImageCardsProps {
  /** Owned by the parent (GenerateBranch) so handleGenerate can read the
   *  enabled reference URLs; passed in rather than instantiated here. */
  imageUpload: ReturnType<typeof useImageUpload>
  /** 给了 = 挑图页顶上带着强度与适配（手机）；桌面在 `LoraReferenceRows` 的那一行里调。 */
  settings?: LoraReferenceSettingsProps
  disabled?: boolean
  /** 手机端由输入框的「＋」菜单受控唤起，自己不画触发键。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}

/**
 * 输入卡工具行最左那颗「＋」（lora-generate.md §2.4）：弹层 / 抽屉里上传 / 最近 / 素材库。
 * LoRA 台能往这一枪里加的只有参考图，⛔ 再套一层只有一行的菜单。挂上的图在输入卡里
 * 各占一行（桌面 `LoraReferenceRows`，手机是提示词上方那排缩略图）。
 */
export function LoraReferenceImageCards({
  imageUpload,
  settings,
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
  return (
    <>
      <StudioToolSurface open={addOpen} onOpenChange={setAddOpen}>
        {hideTrigger ? (
          <StudioToolSurfaceTrigger asChild>
            <span className="sr-only" aria-hidden />
          </StudioToolSurfaceTrigger>
        ) : (
          <StudioToolSurfaceTrigger asChild>
            <StudioBenchToolKey
              label={t('referenceLabel')}
              active={addOpen}
              disabled={disabled}
            >
              <Plus aria-hidden />
            </StudioBenchToolKey>
          </StudioToolSurfaceTrigger>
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
                {/* 手机：强度与适配在这里调（桌面在挂上的那一行里）。 */}
                {settings && enabledCount > 0 ? (
                  <LoraReferenceSettings {...settings} disabled={disabled} />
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

/** 参考强度 +（Runner）尺寸适配。 */
function LoraReferenceSettings({
  strength,
  onStrengthChange,
  strengthConfig,
  referenceFit,
  onReferenceFitChange,
  disabled,
}: LoraReferenceSettingsProps & { disabled?: boolean }) {
  const t = useTranslations('ImageChip')
  return (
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
          disabled={disabled}
        />
        <span className="min-w-8 text-right font-mono font-semibold tabular-nums text-foreground">
          {strength.toFixed(2)}
        </span>
      </div>
      {referenceFit && onReferenceFitChange ? (
        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="shrink-0">{t('referenceFitLabel')}</span>
          <LiquidSegmented
            size="row"
            semantics="radio"
            ariaLabel={t('referenceFitLabel')}
            value={referenceFit}
            onChange={onReferenceFitChange}
            disabled={disabled}
            items={[
              { value: 'preserve', label: t('referenceFitPreserve') },
              { value: 'crop', label: t('referenceFitCrop') },
            ]}
          />
        </div>
      ) : null}
    </div>
  )
}

/** 桌面输入卡里挂着的参考图，一张一行；强度与适配全组一份，在第一行里展开（刚挂上的自己展开）。 */
export function LoraReferenceRows({
  imageUpload,
  disabled = false,
  ...settings
}: LoraReferenceSettingsProps & {
  imageUpload: ReturnType<typeof useImageUpload>
  disabled?: boolean
}) {
  const t = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const entries = imageUpload.referenceEntries
  const firstUrl = entries[0]?.url ?? null
  const [seenUrl, setSeenUrl] = useState(firstUrl)
  const [open, setOpen] = useState(false)
  if (seenUrl !== firstUrl) {
    setSeenUrl(firstUrl)
    setOpen(firstUrl !== null)
  }

  return (
    <>
      <StudioAttachmentList className="-mt-3">
        {entries.map((entry, index) => {
          const usable = entry.disabledReason === null
          return (
            <StudioAttachmentRow
              key={entry.url}
              testId="lora-reference-row"
              imageUrl={entry.url}
              previewLabel={t('previewReferenceImage', { index: index + 1 })}
              name={t('referenceLabel')}
              detail={
                usable
                  ? `${t('referenceStrength')} ${settings.strength.toFixed(2)}`
                  : undefined
              }
              warning={
                entry.disabledReason === 'over_limit'
                  ? t('disabledOverLimit')
                  : entry.disabledReason === 'unsupported'
                    ? t('disabledUnsupported')
                    : undefined
              }
              inactive={!usable}
              disabled={disabled}
              removeLabel={t('removeReferenceImage', { index: index + 1 })}
              onRemove={() => imageUpload.removeReferenceImage(index)}
              {...(index === 0 && usable
                ? {
                    open,
                    onOpenChange: setOpen,
                    settings: (
                      <LoraReferenceSettings
                        {...settings}
                        disabled={disabled}
                      />
                    ),
                  }
                : null)}
            />
          )
        })}
      </StudioAttachmentList>
      {imageUpload.isUploading ? (
        <p
          role="status"
          className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground"
        >
          <Spinner aria-hidden="true" className="size-3.5 shrink-0" />
          {tImageUpload('uploading')}
        </p>
      ) : null}
    </>
  )
}
