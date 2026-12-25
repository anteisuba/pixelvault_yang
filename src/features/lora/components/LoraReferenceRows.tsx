'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import {
  StudioAttachmentList,
  StudioAttachmentPendingRow,
  StudioAttachmentRow,
} from '@/components/business/studio-shared/chrome/StudioAttachmentRow'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Slider } from '@/components/ui/slider'
import type { NumericRange } from '@/constants/provider-capabilities'
import type { useImageUpload } from '@/hooks/use-image-upload'

export type LoraReferenceFitMode = 'preserve' | 'crop'

interface LoraReferenceSettingsProps {
  strength: number
  onStrengthChange: (value: number) => void
  strengthConfig: NumericRange
  /** 图生图参考图尺寸适配（Runner 专属）：默认保比例不裁切，可选居中裁切。 */
  referenceFit?: LoraReferenceFitMode
  onReferenceFitChange?: (value: LoraReferenceFitMode) => void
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

/**
 * 输入框里挂着的参考图，排在提示词上面，一张一行（桌面与手机同一份）；强度与适配全组一份，
 * 在第一行里展开。加图在工具行的「＋」。
 */
export function LoraReferenceRows({
  imageUpload,
  disabled = false,
  autoOpen,
  className,
  ...settings
}: LoraReferenceSettingsProps & {
  imageUpload: ReturnType<typeof useImageUpload>
  disabled?: boolean
  /** 刚挂上的自己展开（桌面）；手机屏矮，展开会把提示词顶出去，等她点。 */
  autoOpen: boolean
  /** 见 `StudioAttachmentList`：吃掉宿主后面那道缝。 */
  className: string
}) {
  const t = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const entries = imageUpload.referenceEntries
  const firstUrl = entries[0]?.url ?? null
  const [seenUrl, setSeenUrl] = useState(firstUrl)
  const [open, setOpen] = useState(false)
  if (seenUrl !== firstUrl) {
    setSeenUrl(firstUrl)
    setOpen(autoOpen && firstUrl !== null)
  }

  return (
    <StudioAttachmentList className={className}>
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
                    <LoraReferenceSettings {...settings} disabled={disabled} />
                  ),
                }
              : null)}
          />
        )
      })}
      {Array.from({ length: imageUpload.uploadingCount }, (_, index) => (
        <StudioAttachmentPendingRow
          key={`pending:${index}`}
          label={tImageUpload('uploading')}
        />
      ))}
    </StudioAttachmentList>
  )
}
