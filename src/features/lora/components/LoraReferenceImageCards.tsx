'use client'

import { useRef, useState, type ChangeEvent } from 'react'
import { Image as ImageIcon, Plus, X } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { AssetSelectorDialog } from '@/features/assets'
import { ImagePickerPopoverBody } from '@/components/business/studio-shared/ImagePickerPopoverBody'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { ParamSlider } from '@/components/ui/param-slider'
import { Slider } from '@/components/ui/slider'
import { ImagePreviewDialog } from '@/components/business/ImagePreviewDialog'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { NumericRange } from '@/constants/provider-capabilities'
import type { useImageUpload } from '@/hooks/use-image-upload'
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
  /**
   * `grid` = 两列方卡 + 带说明的强度滑杆；`chip` = 输入框工具行那一颗「参考图」
   * （lora-generate.md §2.4）：弹层/抽屉里上传 / 最近 / 素材库 + 参考强度，缩略图由
   * 输入框自己排在提示词上方。手机端由「＋」菜单受控唤起同一份 `chip` 抽屉。
   */
  layout?: 'grid' | 'chip'
  /** `micro` = 输入框底边浮条的无框小图标键（Option 2 紧凑底栏）。 */
  triggerVariant?: 'pill' | 'micro'
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}

/**
 * G3c 参考图大卡（references/pages/lora-generate.md §3.2）：左栏顶部横排大预览卡
 * ——每张 = 图 + × 移除（点图看大图），末尾同尺寸「＋ 添加」虚线卡（Popover 复用
 * `ImagePickerPopoverBody` 的上传/最近素材/开库）；下方唯一「参考强度」滑杆。空态
 * 只留低高度「＋ 添加参考图」入口，不预留大卡高度、不显示无效强度（§3.2.3）。
 * 与退役的 `LoraReferenceImageChip` 同源能力（`useImageUpload` 状态 +
 * `AssetSelectorDialog`），只换呈现：紧凑 chip → 顶部大卡。
 */
export function LoraReferenceImageCards({
  imageUpload,
  strength,
  onStrengthChange,
  strengthConfig,
  referenceFit,
  onReferenceFitChange,
  disabled,
  layout = 'grid',
  triggerVariant = 'pill',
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
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const entries = imageUpload.referenceEntries
  const enabledCount = imageUpload.referenceImages.length
  const hasEntries = entries.length > 0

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

  const pickerBody = (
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
    />
  )

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/*"
      className="hidden"
      onChange={handleFileChange}
      disabled={disabled}
    />
  )
  const assetDialog = (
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
  )

  if (layout === 'chip') {
    const isFull =
      Number.isFinite(imageUpload.maxImages) &&
      imageUpload.maxImages > 0 &&
      entries.length >= imageUpload.maxImages
    // 桌面输入框工具行（owner 09-28「参考图直接放在输入框」）：与图片台同一颗「+」圆钮、
    // 同一个弹层（ui-spec.md §9「输入框」；owner 2026-11-04 G）—— 钮上不写字、不报数，
    // 挂上的图排在提示词上方。
    return (
      <>
        <StudioToolSurface open={addOpen} onOpenChange={setAddOpen}>
          <StudioToolSurfaceTrigger asChild>
            {hideTrigger ? (
              <span className="sr-only" aria-hidden />
            ) : (
              <button
                type="button"
                disabled={disabled}
                aria-label={t('referenceLabel')}
                title={t('referenceLabel')}
                className={
                  triggerVariant === 'micro'
                    ? cn(
                        'touch-target relative inline-flex size-6.5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
                        addOpen && 'bg-fill-strong text-foreground',
                      )
                    : cn(
                        chip.trigger,
                        'w-8 justify-center px-0',
                        addOpen && chip.open,
                      )
                }
              >
                <Plus
                  className={
                    triggerVariant === 'micro'
                      ? 'size-3.5 shrink-0'
                      : 'size-4 shrink-0'
                  }
                  aria-hidden
                />
              </button>
            )}
          </StudioToolSurfaceTrigger>
          <StudioToolPopoverContent
            size="action"
            side="top"
            align={chip.popoverAlign}
            sideOffset={chip.popoverSideOffset}
            label={t('referenceLabel')}
            className="p-3.5"
          >
            {fileInput}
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
                        <span className="shrink-0">
                          {t('referenceStrength')}
                        </span>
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
        {assetDialog}
      </>
    )
  }

  return (
    <div className="space-y-2">
      <p className="text-2xs uppercase tracking-wide text-muted-foreground">
        {t('referenceLabel')}
      </p>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
        disabled={disabled}
      />

      {hasEntries ? (
        <>
          {/* S2精修①：迁入 300px 左装配栏——横排大卡改 2col 网格，卡片填满格宽
              （原 w-36 固定宽在窄栏留大量空白）。 */}
          <div className="grid grid-cols-2 gap-2">
            {entries.map((entry, index) => {
              const isDisabled = entry.disabledReason !== null
              const tooltip =
                entry.disabledReason === 'over_limit'
                  ? t('disabledOverLimit')
                  : entry.disabledReason === 'unsupported'
                    ? t('disabledUnsupported')
                    : undefined
              return (
                <div
                  key={`${index}-${entry.url.slice(0, 32)}`}
                  title={tooltip}
                  className={cn(
                    'group relative aspect-square w-full overflow-hidden rounded-xl border border-border bg-muted/35',
                    isDisabled && 'opacity-55',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setPreviewIndex(index)}
                    aria-label={t('previewReferenceImage', {
                      index: index + 1,
                    })}
                    className="size-full cursor-zoom-in focus-visible:outline-none focus-visible:shadow-focus"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={entry.url}
                      alt=""
                      className={cn(
                        'size-full object-cover transition-transform duration-200 group-hover:scale-105',
                        isDisabled && 'grayscale',
                      )}
                    />
                  </button>
                  {isDisabled ? (
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/35 text-muted-foreground">
                      <ImageIcon className="size-5" aria-hidden />
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => imageUpload.removeReferenceImage(index)}
                    aria-label={t('removeReferenceImage', { index: index + 1 })}
                    className="absolute right-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded-full border border-black/10 bg-white/90 text-neutral-800 opacity-0 shadow-media-action transition-opacity hover:tint-hover focus-visible:opacity-100 focus-visible:outline-none focus-visible:shadow-focus group-hover:opacity-100"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                </div>
              )
            })}
            {/* ＋ 添加 大卡：同尺寸虚线卡，Popover 复用上传/最近/开库。 */}
            <Popover open={addOpen} onOpenChange={setAddOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t('add')}
                  className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                >
                  <Plus className="size-5" aria-hidden />
                  <span className="text-2xs">{t('add')}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" side="bottom" className="w-72">
                {pickerBody}
              </PopoverContent>
            </Popover>
          </div>
          {/* §3.2.3：仅当有可用参考图时才显示唯一「参考强度」。 */}
          {enabledCount > 0 ? (
            <div className="space-y-2">
              <ParamSlider
                label={t('referenceStrength')}
                hint={t('referenceStrengthHint')}
                value={strength}
                onChange={onStrengthChange}
                min={strengthConfig.min}
                max={strengthConfig.max}
                step={strengthConfig.step}
                formatValue={(value) => `${Math.round(value * 100)}%`}
              />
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
        </>
      ) : (
        // 空态：只留低高度添加入口，不预留大卡高度、不显示强度。
        <Popover open={addOpen} onOpenChange={setAddOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border py-3 text-2xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
            >
              {/* CD 装配栏：空态点明三条来路（上传 / 粘贴 / 素材库）。 */}
              <ImageIcon className="size-3.5" aria-hidden />
              {t('addReferenceLong')}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" className="w-72">
            {pickerBody}
          </PopoverContent>
        </Popover>
      )}

      <ImagePreviewDialog
        images={entries.map((entry, index) => ({
          url: entry.url,
          alt: t('previewReferenceImage', { index: index + 1 }),
        }))}
        openIndex={previewIndex}
        onClose={() => setPreviewIndex(null)}
        closeLabel={t('closeReferencePreview')}
        description={t('previewReferenceDescription')}
      />

      {assetDialog}
    </div>
  )
}
