'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { getModelById } from '@/constants/models'
import {
  getNovelAiPreciseReferenceContract,
  novelAiInpaintFallsBack,
} from '@/constants/novelai'
import { getCapabilityConfig } from '@/constants/provider-capabilities'
import { useStudioData, useStudioForm } from '@/contexts/studio-context'
import { useStudioCharacterOutlet } from '@/features/studio/hooks/use-studio-character-outlet'
import { useImageModelOptions } from '@/hooks/use-image-model-options'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useStudioChipClasses } from '@/components/ui/chip'
import { IconTooltip } from '@/components/ui/tooltip'
import type { AdvancedParams } from '@/types'
import { StudioInpaintEditor } from '@/features/studio/components/StudioInpaintEditor'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/ui/responsive-dialog'

/**
 * StudioInpaintMaskChip —— 遮罩重绘的入口，长在参考图那一栏旁边。
 *
 * ⚠ 判据是**能力表**（`inpaint`），⛔ 组件里没有模型名分支 —— 与专属 chip 行
 * 同一条规矩。模型没声明 `inpaint` 就整颗不渲染（不支持不渲染）；声明了但底图
 * 不是恰好一张时画出来但点不动，并在悬停提示里说清为什么（⛔ 不隐藏，隐藏了用户
 * 不知道这个模型有这档能力）。
 *
 * 画布复用编辑域那块 `StudioInpaintEditor`（画笔 / 拉框 / 橡皮 / 撤销 / 清空，
 * 导出与源图逐像素同尺寸的黑白 PNG）；这里把它那条重绘指令关掉 —— 工作台的
 * 提示词就是这一枪的提示词。
 */
export function StudioInpaintMaskChip({ disabled }: { disabled?: boolean }) {
  const t = useTranslations('StudioInpaintMask')
  const { state, dispatch } = useStudioForm()
  const { imageUpload } = useStudioData()
  const { selectedModel } = useImageModelOptions()
  const characterOutlet = useStudioCharacterOutlet()
  const chip = useStudioChipClasses()
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  )

  const externalModelId = selectedModel
    ? getModelById(selectedModel.modelId)?.externalModelId
    : undefined
  const preciseContract = getNovelAiPreciseReferenceContract(externalModelId)
  const hasAnyPreciseReferences =
    (state.advancedParams.novelAi?.preciseReferences?.length ?? 0) +
      characterOutlet.novelAiPreciseReferenceCount >
    0
  // 不支持与精确参考叠加的模型（如 V5），已挂精确参考时不开放遮罩重绘。
  const preciseBlocksInpaint =
    hasAnyPreciseReferences && preciseContract?.canCombineWithInpaint === false
  const supportsInpaint = selectedModel
    ? getCapabilityConfig(
        selectedModel.adapterType,
        selectedModel.modelId,
      ).capabilities.includes('inpaint') && !preciseBlocksInpaint
    : false

  const references = imageUpload.referenceImages
  const sourceImage = references.length === 1 ? references[0] : undefined
  const mask = state.advancedParams.inpaintMask

  const setMask = useCallback(
    (next: string | undefined) => {
      const params: AdvancedParams = { ...state.advancedParams }
      if (next) params.inpaintMask = next
      else delete params.inpaintMask
      dispatch({ type: 'SET_ADVANCED_PARAMS', payload: params })
    },
    [dispatch, state.advancedParams],
  )

  // 底图换掉 / 拿掉之后那张遮罩就不再对应任何东西了 —— 留着它会让下一枪带着
  // 一张对不上的遮罩跑，⛔ 不能只是不显示。直接换成另一张图也算换掉。
  const maskedImage = useRef(sourceImage)
  useEffect(() => {
    const swapped = maskedImage.current !== sourceImage
    maskedImage.current = sourceImage
    if (!mask) return
    if (swapped || !sourceImage || !supportsInpaint) setMask(undefined)
  }, [mask, setMask, sourceImage, supportsInpaint])

  useEffect(() => {
    if (!open || !sourceImage) return
    const image = new Image()
    image.onload = () =>
      setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = sourceImage
    return () => {
      image.onload = null
    }
  }, [open, sourceImage])

  if (!selectedModel || !supportsInpaint) return null

  const fallsBack = novelAiInpaintFallsBack(externalModelId)
  const unavailable = !sourceImage
  const hint = unavailable
    ? t('needsOneReference')
    : fallsBack
      ? t('fallbackHint')
      : null
  const trigger = (
    <button
      type="button"
      // ⚠ 「缺参考图」不禁用：禁用的键连提示都浮不出来，用户只看见一颗灰掉的
      //   chip 却不知道差什么。点了不开编辑器。
      disabled={disabled}
      aria-disabled={unavailable || undefined}
      onClick={() => {
        if (!unavailable) setOpen(true)
      }}
      className={cn(
        chip.trigger,
        unavailable && 'text-muted-foreground',
        mask && chip.set,
      )}
    >
      {mask ? t('labelSet') : t('label')}
    </button>
  )

  return (
    <>
      {hint ? <IconTooltip label={hint}>{trigger}</IconTooltip> : trigger}
      {mask ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => setMask(undefined)}
        >
          {t('clear')}
        </Button>
      ) : null}
      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogContent className="sm:max-w-4xl">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{t('title')}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {fallsBack ? t('fallbackHint') : t('description')}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {sourceImage && size ? (
            <StudioInpaintEditor
              imageUrl={sourceImage}
              imageWidth={size.width}
              imageHeight={size.height}
              showPrompt={false}
              onApply={(maskDataUrl) => {
                setMask(maskDataUrl)
                setOpen(false)
              }}
              onCancel={() => setOpen(false)}
            />
          ) : null}
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  )
}
