'use client'

/**
 * 工作台的规格 chip —— 把 `SpecChip` 接到 `StudioFormContext` 上（D2 ④，第 12 项）。
 *
 * 它替掉了四份东西：图片的 `StudioSpecFields` + `StudioSpecPopover`、视频的
 * `StudioVideoSpecFields` + `StudioVideoSpecPopover`，以及移动端那张
 * `StudioMobileSpecSheet`（同一颗 chip 在触屏上自己就是底部抽屉，⛔ 不再写第二条
 * 手机分支）。
 *
 * ⚠ 画质 / 透明底 / 生成预览**不回规格**（第 11 项把它们搬去了
 * `StudioModelCapabilityChips`）：规格回答的是三模态同形的「下一版长什么样」，
 * 那三样是逐模型的专属能力。
 */

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'

import type { AspectRatio } from '@/constants/config'
import { getModelById, isH3RunnerModel } from '@/constants/models'
import {
  NOVELAI_OPUS_FREE_LIMITS,
  getNovelAiOpusCost,
  isValidNovelAiDimensions,
  resolveNovelAiDimensions,
} from '@/constants/novelai'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { IMAGE_BATCH_COUNTS, isImageBatchCount } from '@/constants/studio'
import { getVideoModelSendContract } from '@/constants/video-model-send-plan'
import { useStudioData, useStudioForm } from '@/contexts/studio-context'
import { useImageModelOptions } from '@/hooks/use-image-model-options'
import { useStudioCharacterOutlet } from '@/features/studio/hooks/use-studio-character-outlet'
import { useStudioVideoAssets } from '@/hooks/use-studio-video-assets'
import { useStudioVideoAudio } from '@/features/studio/hooks/use-studio-video-audio'
import { useVideoModelOptions } from '@/hooks/use-video-model-options'
import {
  asVideoResolution,
  buildImageSpecChipModel,
  buildVideoSpecChipModel,
} from '@/lib/spec-chip-model'
import { Switch } from '@/components/ui/switch'
import {
  NovelAiSpecBody,
  SpecChip,
} from '@/components/business/studio-shared/spec'
import type { AdvancedParams } from '@/types'

interface StudioSpecChipProps {
  readonly disabled?: boolean
  readonly triggerClassName?: string
  /** `micro` = 输入框底边浮条里的无框紧凑小字触发器（与 LoRA 台一致）。 */
  readonly triggerVariant?: 'pill' | 'micro'
  /** 图片档：把张数写进 chip 摘要（底部输入框，owner 2026-09-26）。 */
  readonly showCount?: boolean
  /** 弹层对齐；底部输入框里它在右组，传 `end`。 */
  readonly popoverAlign?: 'start' | 'end'
  /** 视频档：时长已经写在生成键上（手机输入条），药丸只写 比例 · 清晰度。 */
  readonly durationElsewhere?: boolean
}

/** 读单张底图的真实像素（遮罩重绘锁定尺寸展示用；加载不到就返回 null）。 */
function useReferenceNaturalDimensions(
  src: string | undefined,
): { width: number; height: number } | null {
  const [loaded, setLoaded] = useState<{
    src: string
    width: number
    height: number
  } | null>(null)

  useEffect(() => {
    if (!src || typeof Image === 'undefined') return
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (cancelled) return
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        setLoaded({
          src,
          width: image.naturalWidth,
          height: image.naturalHeight,
        })
      }
    }
    image.src = src
    return () => {
      cancelled = true
    }
  }, [src])

  return loaded && loaded.src === src
    ? { width: loaded.width, height: loaded.height }
    : null
}

/** 图片档：比例 · 尺寸 / 清晰度 · 张数，三条分段条（owner 2026-10-08）；NovelAI 走专属预设 + 自定义宽×高。 */
function StudioImageSpecChip({
  disabled,
  triggerClassName,
  triggerVariant,
  showCount = false,
  popoverAlign,
}: StudioSpecChipProps) {
  const { state, dispatch } = useStudioForm()
  const { imageUpload } = useStudioData()
  const { selectedModel } = useImageModelOptions()
  const characterOutlet = useStudioCharacterOutlet()
  const t = useTranslations('StudioSpecChip')

  const isNovelAi = selectedModel?.adapterType === AI_ADAPTER_TYPES.NOVELAI
  const hasInpaintMask = Boolean(state.advancedParams.inpaintMask)
  const inpaintSource =
    isNovelAi && hasInpaintMask ? imageUpload.referenceImages[0] : undefined
  const inpaintSourceDims = useReferenceNaturalDimensions(inpaintSource)

  const resolution = state.advancedParams.resolution ?? null
  const model = buildImageSpecChipModel({
    adapterType: selectedModel?.adapterType,
    modelId: selectedModel?.modelId,
    aspectRatio: state.aspectRatio,
    resolution,
  })
  if (model.isEmpty && !isNovelAi) return null

  const setResolution = (next: string) => {
    if (next !== 'auto' && next !== '1K' && next !== '2K' && next !== '4K') {
      return
    }
    dispatch({
      type: 'SET_ADVANCED_PARAMS',
      payload: {
        ...state.advancedParams,
        resolution: next,
      } satisfies AdvancedParams,
    })
  }

  const configuredNaiDims = resolveNovelAiDimensions({
    aspectRatio: state.aspectRatio,
    novelAiWidth: state.advancedParams.novelAiWidth,
    novelAiHeight: state.advancedParams.novelAiHeight,
  })
  const lockedNaiDims =
    hasInpaintMask &&
    inpaintSourceDims &&
    isValidNovelAiDimensions(inpaintSourceDims.width, inpaintSourceDims.height)
      ? inpaintSourceDims
      : configuredNaiDims

  const preciseReferenceCount =
    (state.advancedParams.novelAi?.preciseReferences?.length ?? 0) +
    characterOutlet.novelAiPreciseReferenceCount
  const naiOpusCost = isNovelAi
    ? getNovelAiOpusCost({
        width: lockedNaiDims.width,
        height: lockedNaiDims.height,
        steps: state.advancedParams.steps ?? NOVELAI_OPUS_FREE_LIMITS.maxSteps,
        imageCount: state.imageBatchCount,
        hasReferenceImage: imageUpload.referenceImages.length > 0,
        preciseReferenceCount,
        modelIds: selectedModel?.modelId ? [selectedModel.modelId] : [],
      })
    : undefined

  return (
    <SpecChip
      model={model}
      ariaLabel={t('chipLabel')}
      resolutionLabel={t('imageResolutionLabel')}
      aspectRatio={state.aspectRatio}
      onAspectRatioChange={(next) =>
        dispatch({ type: 'SET_ASPECT_RATIO', payload: next as AspectRatio })
      }
      resolution={resolution}
      onResolutionChange={setResolution}
      {...(isNovelAi
        ? {
            summaryOverride: `${lockedNaiDims.width}×${lockedNaiDims.height}`,
            ratioGlyphOverride: `${lockedNaiDims.width}:${lockedNaiDims.height}`,
            primarySlot: (
              <NovelAiSpecBody
                width={lockedNaiDims.width}
                height={lockedNaiDims.height}
                opusCost={naiOpusCost}
                disabled={disabled}
                locked={hasInpaintMask}
                lockedHint={
                  hasInpaintMask ? t('novelAi.inpaintLockedHint') : undefined
                }
                onChange={(next) =>
                  dispatch({ type: 'SET_NOVELAI_DIMENSIONS', payload: next })
                }
              />
            ),
          }
        : {})}
      data-testid="studio-spec-chip"
      {...(triggerClassName ? { triggerClassName } : {})}
      {...(triggerVariant ? { triggerVariant } : {})}
      {...(popoverAlign ? { popoverAlign } : {})}
      {...(showCount
        ? { summarySuffix: t('countSummary', { count: state.imageBatchCount }) }
        : {})}
      {...(disabled === undefined ? {} : { disabled })}
      batchCount={{
        value: state.imageBatchCount,
        options: IMAGE_BATCH_COUNTS,
        onChange: (count) => {
          if (isImageBatchCount(count))
            dispatch({ type: 'SET_IMAGE_BATCH_COUNT', payload: count })
        },
      }}
    />
  )
}

/** 视频档：比例 · 清晰度 · 时长，「更多」里是原生出声。 */
function StudioVideoSpecChip({
  disabled,
  triggerClassName,
  triggerVariant,
  popoverAlign,
  durationElsewhere,
}: StudioSpecChipProps) {
  const { state, dispatch } = useStudioForm()
  const { selectedModel } = useVideoModelOptions(state.selectedOptionId ?? '')
  /**
   * ⭐ 档位按**这一枪实际跑的端点**给（owner 09-24 去掉模式）：挂了参考项时发的是
   * 参考端点，它的时长 / 比例表可能与关键帧端点不同。
   */
  const { send } = useStudioVideoAssets()
  const sendModelId = send?.modelId ?? selectedModel?.modelId
  const selectedResolution =
    state.videoResolution ??
    getModelById(sendModelId ?? '')?.videoDefaults?.resolution ??
    null
  const t = useTranslations('StudioSpecChip')
  const tSlots = useTranslations('StudioVideoSlots')
  const tVideo = useTranslations('VideoGenerate')
  const { supported: supportsGenerateAudio, value: generateAudioValue } =
    useStudioVideoAudio()

  const contract =
    selectedModel && sendModelId
      ? getVideoModelSendContract(
          sendModelId,
          selectedModel.adapterType as AI_ADAPTER_TYPES,
        )
      : null

  /**
   * **首帧锁自适应**（owner 2026-09-06 定，原样从 `StudioVideoSpecFields` 搬来）。
   * 两条判据必须同时成立：① 这条线路带图时上游把 `ratio` 钉死；② 这一枪真的按
   * **首帧**发（有首帧、没挂参考项）—— 纯文生视频不受限，只看模型会把纯文生的比例也一起锁掉。
   */
  const aspectLockedByFirstFrame = Boolean(
    contract &&
    send &&
    !send.hasReference &&
    state.videoFrameSlots.first !== null &&
    contract.imageAspectRatioLock !== null,
  )

  const model = buildVideoSpecChipModel({
    modelId: sendModelId,
    ...(selectedModel
      ? { adapterType: selectedModel.adapterType as AI_ADAPTER_TYPES }
      : {}),
    aspectRatio: state.aspectRatio,
    resolution: selectedResolution,
    durationSeconds: state.videoDuration,
    aspectLocked: aspectLockedByFirstFrame,
    durationElsewhere,
  })

  /**
   * 切模型把不兼容的值吸附回该模型的档位 —— 写回状态并让 chip 闪一次
   * （画板「非法组合回默认并在 chip 上闪一次」）。⛔ 不提示、不给撤销：切模型
   * 就是直接切（owner 批注 36）。
   *
   * ⚠ 「该吸附成什么」在**渲染中**算完，effect 只负责把它写回 —— 这样闪的信号
   * 是一个纯派生值（⛔ 不是 effect 里 bump 的计数器：那既要读 ref 又要多滚一轮）。
   */
  const snapDuration =
    model.durationSeconds !== null &&
    model.durationSeconds !== state.videoDuration
      ? model.durationSeconds
      : null
  const snapResolution =
    state.videoResolution &&
    model.resolutions.length > 0 &&
    !model.resolutions.some((tier) => tier.value === state.videoResolution)
      ? (model.resolutions.find((tier) => tier.supported)?.value ?? null)
      : null
  const snapRatio =
    model.ratios.length > 0 &&
    !model.ratios.some(
      (tier) => tier.value === state.aspectRatio && tier.supported,
    )
      ? (model.ratios.find((tier) => tier.supported)?.value ?? null)
      : null
  /**
   * 非 null = 这一帧有值被吸附回默认。`SpecChip` 只在它**从空变成非空**时闪一次，
   * 所以 dispatch 生效后它回到 null 不会再闪第二下。
   */
  const flashSignal =
    snapDuration === null && snapResolution === null && snapRatio === null
      ? null
      : `${selectedModel?.modelId ?? ''}:${snapRatio ?? ''}:${snapResolution ?? ''}:${snapDuration ?? ''}`

  useEffect(() => {
    if (snapDuration !== null) {
      dispatch({ type: 'SET_VIDEO_DURATION', payload: snapDuration })
    }
    if (snapResolution !== null) {
      dispatch({
        type: 'SET_VIDEO_RESOLUTION',
        payload: asVideoResolution(snapResolution),
      })
    }
    if (snapRatio !== null) {
      dispatch({
        type: 'SET_ASPECT_RATIO',
        payload: snapRatio as AspectRatio,
      })
    }
  }, [snapDuration, snapResolution, snapRatio, dispatch])

  if (model.isEmpty) return null

  return (
    <SpecChip
      model={model}
      ariaLabel={t('chipLabel')}
      resolutionLabel={t('videoResolutionLabel')}
      {...(isH3RunnerModel(sendModelId)
        ? {
            resolutionLabels: {
              '480p': t('h3Resolution.draft'),
              '1080p': t('h3Resolution.refine'),
            },
          }
        : {})}
      aspectRatio={state.aspectRatio}
      onAspectRatioChange={(next) =>
        dispatch({ type: 'SET_ASPECT_RATIO', payload: next as AspectRatio })
      }
      resolution={selectedResolution}
      onResolutionChange={(next) =>
        dispatch({
          type: 'SET_VIDEO_RESOLUTION',
          // 再点一次清回 null = 交给 provider 默认。
          payload:
            state.videoResolution === next ? null : asVideoResolution(next),
        })
      }
      onDurationChange={(seconds) =>
        dispatch({ type: 'SET_VIDEO_DURATION', payload: seconds })
      }
      ratioLockedHint={tSlots('aspectLockedByFirstFrame')}
      flashSignal={flashSignal}
      data-testid="studio-spec-chip"
      {...(triggerClassName ? { triggerClassName } : {})}
      {...(triggerVariant ? { triggerVariant } : {})}
      {...(popoverAlign ? { popoverAlign } : {})}
      {...(disabled === undefined ? {} : { disabled })}
      {...(supportsGenerateAudio
        ? {
            more: (
              <label className="flex h-9 cursor-pointer items-center justify-between gap-2 text-2sm text-foreground coarse:h-11">
                {tVideo('generateAudioLabel')}
                <Switch
                  checked={generateAudioValue}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    dispatch({
                      type: 'SET_VIDEO_GENERATE_AUDIO',
                      payload: checked,
                    })
                  }
                  aria-label={tVideo('generateAudioLabel')}
                />
              </label>
            ),
          }
        : {})}
    />
  )
}

/** 三模态共用的入口：图片 / 视频各走一套档位，其余模态没有「规格」这一说。 */
export function StudioSpecChip(props: StudioSpecChipProps) {
  const { state } = useStudioForm()
  if (state.outputType === 'image') return <StudioImageSpecChip {...props} />
  if (state.outputType === 'video') return <StudioVideoSpecChip {...props} />
  return null
}
