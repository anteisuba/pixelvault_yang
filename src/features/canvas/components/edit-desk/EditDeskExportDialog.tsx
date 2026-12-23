'use client'

/**
 * 导出对话框（spec §6「导出」）：**范围三选 · 「导出到画布」开关 · 分辨率**。
 *
 * 按下去 → `exportTimeline()` 建计划 → `/api/studio/render` 入队 → 顶栏进度（S9）。
 * ⛔ 不悄悄退回旧的 `ffmpeg-api/compose`：那条只能尾裁，出来的东西和用户在时间线
 * 上看到的不是一回事。
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import {
  EDIT_EXPORT_RANGES,
  EDIT_EXPORT_RANGE_IDS,
  EDIT_RESOLUTIONS,
  type EditExportRangeId,
  type EditResolution,
} from '@/constants/edit-desk'
import { cn } from '@/lib/utils'

import { FormDialog, FormDialogActions } from '@/components/ui/form-dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

export interface EditDeskExportDialogProps {
  readonly open: boolean
  onOpenChange(open: boolean): void
  /** 有没有标 I / O —— 没标时那一档不能选。 */
  readonly hasInOut: boolean
  /** 有没有选中段 —— 没选时「单段」不能选。 */
  readonly hasSelection: boolean
  readonly resolution: EditResolution
  onResolutionChange(resolution: EditResolution): void
  onExport(options: {
    readonly range: EditExportRangeId
    readonly toCanvas: boolean
  }): void
  /** 入队请求在飞 —— 确认键锁一下，⛔ 别让连点发两条。 */
  readonly submitting?: boolean
}

export function EditDeskExportDialog({
  open,
  onOpenChange,
  hasInOut,
  hasSelection,
  resolution,
  onResolutionChange,
  onExport,
  submitting = false,
}: EditDeskExportDialogProps) {
  const t = useTranslations('StudioNode.editDesk.exportDialog')
  const tCommon = useTranslations('Common')
  const [range, setRange] = useState<EditExportRangeId>(
    EDIT_EXPORT_RANGE_IDS.all,
  )
  const [toCanvas, setToCanvas] = useState(true)

  const disabledOf = (id: EditExportRangeId): boolean =>
    (id === EDIT_EXPORT_RANGE_IDS.inOut && !hasInOut) ||
    (id === EDIT_EXPORT_RANGE_IDS.clip && !hasSelection)

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      data-testid="edit-desk-export-dialog"
      title={t('title')}
      description={t('description')}
    >
      <fieldset className="flex flex-col gap-1.5">
        <legend className="pb-1.5 text-2xs uppercase text-muted-foreground">
          {t('range')}
        </legend>
        {EDIT_EXPORT_RANGES.map((id) => {
          const disabled = disabledOf(id)
          return (
            <label
              key={id}
              className={cn(
                'touch-target-y flex h-9 items-center gap-2 rounded-md px-2 text-2sm',
                disabled ? 'opacity-45' : 'text-foreground hover:tint-hover',
              )}
            >
              <input
                type="radio"
                name="edit-desk-export-range"
                data-testid={`edit-desk-export-range-${id}`}
                value={id}
                checked={range === id}
                disabled={disabled}
                onChange={() => setRange(id)}
                className="accent-primary"
              />
              <span>{t(`ranges.${id}`)}</span>
            </label>
          )
        })}
      </fieldset>

      <label className="flex h-9 items-center justify-between rounded-md px-2 text-2sm">
        <span>{t('toCanvas')}</span>
        <Switch
          data-testid="edit-desk-export-to-canvas"
          checked={toCanvas}
          onCheckedChange={setToCanvas}
        />
      </label>

      <div className="flex h-9 items-center justify-between rounded-md px-2 text-2sm">
        <span>{t('resolution')}</span>
        <Select value={resolution} onValueChange={onResolutionChange}>
          <SelectTrigger
            size="sm"
            aria-label={t('resolution')}
            data-testid="edit-desk-export-resolution"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EDIT_RESOLUTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <FormDialogActions
        cancelLabel={tCommon('cancel')}
        onCancel={() => onOpenChange(false)}
        confirmLabel={t('confirm')}
        confirmTestId="edit-desk-export-confirm"
        confirmDisabled={submitting}
        onConfirm={() => onExport({ range, toCanvas })}
      />
    </FormDialog>
  )
}
