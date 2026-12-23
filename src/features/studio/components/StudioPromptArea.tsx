'use client'

import {
  memo,
  useCallback,
  useRef,
  useEffect,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react'
import { Ban, Download } from '@/components/icons'
import * as Toolbar from '@radix-ui/react-toolbar'
import { useTranslations } from 'next-intl'

import { STUDIO_REFERENCE_DRAG_MIME } from '@/constants/studio'
import {
  SAMPLE_PROMPT_KEYS,
  SAMPLE_PROMPT_STORAGE_KEY,
} from '@/constants/sample-prompts'
import { AI_MODELS, getModelById, isH3RunnerModel } from '@/constants/models'
import { getVideoModelSendContract } from '@/constants/video-model-send-plan'
import { KlingModeChip } from '@/components/business/studio-shared/video/KlingModeChip'
import { VideoLoraChip } from '@/components/business/studio-shared/video/VideoLoraChip'
import { H3QuotaBadge } from '@/components/business/studio-shared/video/H3QuotaBadge'
import {
  STUDIO_TOOL_PANEL_NAMES,
  useStudioForm,
  useStudioData,
  useStudioGen,
} from '@/contexts/studio-context'
import { useStudioShortcuts } from '@/features/studio/hooks/use-studio-shortcuts'
import { useStudioGenerateAction } from '@/hooks/use-studio-generate-action'
import { useStudioVideoAssets } from '@/hooks/use-studio-video-assets'
import { useReferenceReceiverNotice } from '@/hooks/use-reference-receiver-notice'
import { useComposerSubmit } from '@/hooks/use-composer-submit'
import { getTranslatedModelLabel } from '@/lib/model-options'
import {
  getImageFileFromDataTransfer,
  getRemoteImageUrlFromDataTransfer,
} from '@/lib/image-input'
import { flyDropIntoRow } from '@/lib/fly-to-composer'
import { focusStudioPrompt } from '@/lib/focus-studio-prompt'
import { floatComposerChips } from '@/lib/studio-workbench-motion'
import { MainModelPicker } from '@/components/business/studio-shared/pickers'
import { ImageAttachmentPreviewStrip } from '@/components/business/ImageAttachmentPreviewStrip'
import { StudioCharacterReferenceStrip } from '@/features/studio/components/StudioCharacterReferenceStrip'
import { ReferenceImageChip } from '@/features/studio/components/ReferenceImageChip'
import { ImageRecipeImportChip } from '@/components/business/studio-shared/image-recipe/ImageRecipeImportChip'
import { StudioVideoAssetChip } from '@/features/studio/components/StudioVideoAssetChip'
import { StudioInpaintMaskChip } from '@/features/studio/components/StudioInpaintMaskChip'
import { StudioVideoAssetRail } from '@/components/business/studio-shared/chrome/StudioVideoAssetRail'
import { StudioCardsButton } from '@/features/studio/components/StudioCardsButton'
import { StudioSearchGroundingChip } from '@/features/studio/components/StudioSearchGroundingChip'
import { SearchGroundingSlot } from '@/components/business/studio-shared/search-grounding/SearchGroundingSlot'
import { useStudioSearchGrounding } from '@/features/studio/hooks/use-studio-search-grounding'
import { StudioTemplatesChip } from '@/features/studio/components/templates/StudioTemplatesChip'
// 规格收成**一颗 chip**（D2 ④，第 12 项）：图片与视频共用同一颗，档位各自从能力表
// 派生；张数 / 声音在它底部的「更多」折叠区里。
import { StudioSpecChip } from '@/features/studio/components/StudioSpecChip'
import { StudioModelCapabilityChips } from '@/features/studio/components/StudioModelCapabilityChips'
import { StudioEditImageChip } from '@/features/studio/components/StudioEditImageChip'
import { StudioDialectJumpHint } from '@/features/studio/components/tags/StudioDialectJumpHint'
import { StudioCostPreview } from '@/features/studio/components/StudioCostPreview'
import { StudioGenerateButton } from '@/components/business/studio-shared/workflow/StudioGenerateButton'
import { cn } from '@/lib/utils'
import { DropOverlay } from '@/components/ui/drop-overlay'
import { PromptInput } from '@/components/ui/prompt-input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { StudioReferencePromptInput } from './StudioReferencePromptInput'
import { StudioVideoPromptInput } from './StudioVideoPromptInput'
import {
  StudioChipLookProvider,
  studioOutlineChipClass,
  studioOutlineChipCompactClass,
  studioOutlineChipCompactLabelClass,
  studioOutlineChipSetClass,
  studioToolRowClass,
} from '@/components/ui/chip'
import { useStudioToolRow } from '@/components/business/studio-shared/primitives/use-studio-tool-row'

const STUDIO_FLOATING_SURFACE_SELECTOR = [
  '[data-studio-tool-popover]',
  '[role="dialog"]',
  '[data-slot="dialog-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="dropdown-menu-sub-content"]',
].join(', ')

/**
 * StudioPromptArea — 桌面自然语言图片台与视频台舞台下方的那条输入框（owner
 * 2026-09-26；09-27 视频台 A 也走它）：附件 · 提示词 ·（负面词）· 工具行（左：参考图 /
 * 模板 / 卡片 / 负面词 / 遮罩重绘；右：模型 / 规格 / 专属 / 价格 / ① 圆键）。视频台把
 * 附件换成素材排（`StudioVideoAssetRail`）、左组换成 素材 / 模板（/ 负面词）、模型单选。
 * 手机走 `StudioMobileComposer`，桌面标签台走 `StudioTagsComposer`。
 *
 * ⚠ 出图时字照样能写（体验走查 2026-12-23）：这一枪在提交时已经拍了快照，锁住的只有
 * 会改在飞那张占位的参数药丸。
 */
interface StudioPromptAreaProps {
  /**
   * 模板在舞台上打开（owner 2026-09-26 模板 C）：「模板」那颗开合的是舞台上那块
   * 面板（宿主 `StudioWorkspaceUI` 持有开合与套用 / 撤销），⛔ 不再是弹窗。
   */
  templates: { open: boolean; onToggle: () => void }
  /** 「角色」同模板：开合的是舞台上那块面板（10-25 用户定，⛔ 跳去库）。 */
  characterCards: { open: boolean; onToggle: () => void }
  /** 工具行「改图」（图片档，owner 11-04：台顶切换条撤掉后搬来的「编辑」）。不给 = 不画。 */
  onEditImage?: () => void
}

export const StudioPromptArea = memo(function StudioPromptArea({
  templates,
  characterCards,
  onEditImage,
}: StudioPromptAreaProps) {
  const { state, dispatch } = useStudioForm()
  const { imageUpload, characters } = useStudioData()
  const hasImageReferences =
    imageUpload.referenceImages.length > 0
      ? true
      : characters.activeCardIds.length > 0
        ? undefined
        : false
  const t = useTranslations('StudioV2')
  const tForm = useTranslations('StudioForm')
  const tPromptArea = useTranslations('StudioPromptArea')
  const tImageChip = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const tDrop = useTranslations('DropZone')
  const tModels = useTranslations('Models')
  // 模态专属那几颗丸的文案 —— 命名空间沿用 dock 时期的，文案一个字没改
  const tVideo = useTranslations('VideoGenerate')
  const tSlots = useTranslations('StudioVideoSlots')
  const tSearch = useTranslations('SearchGrounding')
  useEffect(() => {
    if (!localStorage.getItem(SAMPLE_PROMPT_STORAGE_KEY) && !state.prompt) {
      const key = SAMPLE_PROMPT_KEYS[state.selectedWorkflowId]
      if (key) {
        dispatch({ type: 'SET_PROMPT', payload: tPromptArea(key) })
        localStorage.setItem(SAMPLE_PROMPT_STORAGE_KEY, '1')
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isVideoMode = state.outputType === 'video'
  /**
   * 视频档的负面提示词行**按这一枪实际跑的端点**显隐（owner 09-24 视频画板 ③）：
   * 大多数视频模型没有这个字段，写了会被静默丢掉 —— 那一行就不该出现。
   */
  const videoAssets = useStudioVideoAssets()
  const videoTakesNegative = Boolean(
    videoAssets.send &&
    getVideoModelSendContract(videoAssets.send.modelId).parameters
      .negativePrompt,
  )
  const videoSupportsLora = Boolean(
    isVideoMode &&
    getModelById(videoAssets.send?.modelId ?? '')?.supportsLora === true,
  )

  /**
   * 「这一枪能不能打、打出去发什么」整块住在 `useStudioGenerateAction`
   * （2026-09-03 移动端切片抽出）。**移动端底部 composer 的方形生成键调的是同一个
   * hook** —— 禁用判据、toast 文案、请求组装三件事只有一份实现。
   * ⚠ 该 hook 内含 `REQUEST_GENERATE` 的执行端副作用，所以本组件与
   * `StudioMobileComposer` 必须二选一渲染（见 `StudioWorkbenchLayout`）。
   */
  const {
    selectedModel,
    runModels,
    runModelIds,
    filterVideoModelOption,
    filterModelByDialect,
    handleSelectSingleModel,
    handleToggleRunModel,
    canGenerate,
    blockedReason,
    handleGenerate,
    isGenerating,
    elapsedSeconds,
    imagePromptLength,
    imagePromptMaxChars,
    isImagePromptOverLimit,
    videoCostBasis,
  } = useStudioGenerateAction()

  const [negativePromptExpanded, setNegativePromptExpanded] = useState(false)
  /** 视频台：有东西拖到输入框上方（落点亮起来 + 顶上一行「松手挂上」）。 */
  const [videoDropOver, setVideoDropOver] = useState(false)
  /** 发送口：被挡住时左边出一行缺什么、⛔ 不弹 toast。 */
  const { hintVisible: blockedHintVisible, submit: submitFromComposer } =
    useComposerSubmit(canGenerate, handleGenerate)
  const { cancelAllRunItems } = useStudioGen()
  const tCancel = useTranslations('GenerationCancel')
  const referenceNotice = useReferenceReceiverNotice(
    runModels,
    imageUpload.referenceEntries.length,
  )

  const searchGrounding = useStudioSearchGrounding()
  const composerContainerRef = useRef<HTMLDivElement>(null)
  const videoDropZoneRef = useRef<HTMLDivElement>(null)
  const hasOpenToolPanel = STUDIO_TOOL_PANEL_NAMES.some(
    (panel) => state.panels[panel],
  )

  useEffect(() => {
    if (!hasOpenToolPanel) return

    const handleDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return

      const targetElement =
        target instanceof Element
          ? target
          : target.parentNode instanceof Element
            ? target.parentNode
            : null

      if (targetElement?.closest(STUDIO_FLOATING_SURFACE_SELECTOR)) {
        return
      }

      const isInsideComposer = Boolean(
        composerContainerRef.current?.contains(target),
      )
      const isToolSurfaceTrigger = Boolean(
        targetElement?.closest(
          '[data-slot="popover-trigger"], [role="toolbar"] button',
        ),
      )

      if (hasOpenToolPanel && (!isInsideComposer || !isToolSurfaceTrigger)) {
        dispatch({ type: 'CLOSE_TOOL_PANELS' })
      }

      if (isInsideComposer) {
        return
      }
    }

    document.addEventListener('pointerdown', handleDocumentPointerDown)
    return () => {
      document.removeEventListener('pointerdown', handleDocumentPointerDown)
    }
  }, [dispatch, hasOpenToolPanel])

  const handlePromptPaste = useCallback(
    (event: ClipboardEvent<HTMLElement>) => {
      const imageFile = getImageFileFromDataTransfer(event.clipboardData)
      if (!imageFile) return
      event.preventDefault()
      void imageUpload.handleFileChange(imageFile)
    },
    [imageUpload],
  )

  const handlePromptDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      imageUpload.handleDragEnter(event)
    },
    [imageUpload],
  )

  const handlePromptDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      imageUpload.handleDragOver(event)
    },
    [imageUpload],
  )

  const handlePromptDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      imageUpload.handleDragLeave(event)
    },
    [imageUpload],
  )

  const handlePromptDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      // 接住图的输入框整块缩成缩略图、飞进参考图那一排（动效样片 T）。
      const zone = composerContainerRef.current?.getBoundingClientRect()
      const src =
        getImageFileFromDataTransfer(event.dataTransfer) ??
        getRemoteImageUrlFromDataTransfer(event.dataTransfer)
      if (zone && src) flyDropIntoRow(zone, composerContainerRef.current, src)
      void imageUpload.handleDrop(event).then(() => {
        focusStudioPrompt()
      })
    },
    [imageUpload],
  )

  // 工具行带字放不下才收成图标（四个台同一条，见 `useStudioToolRow`）。
  const { ref: toolRowRef, compact: toolRowCompact } = useStudioToolRow()

  useStudioShortcuts({ onGenerate: submitFromComposer })

  const placeholder = t('freePromptPlaceholder')

  const negativePromptValue = state.advancedParams.negativePrompt ?? ''
  const setNegativePrompt = (value: string) =>
    dispatch({
      type: 'SET_ADVANCED_PARAMS',
      // ⚠ 整个对象带过去，只换一个键 —— `SET_ADVANCED_PARAMS` 是整体替换。
      payload: { ...state.advancedParams, negativePrompt: value || undefined },
    })

  const imageCount = Math.max(1, runModels.length) * state.imageBatchCount
  // 视频档：负面词那一行只在这一枪实际跑的端点收这个字段时出现（owner 09-24 ③）。
  const negativeAvailable = !isVideoMode || videoTakesNegative
  const negativeShown =
    negativeAvailable &&
    (negativePromptExpanded || negativePromptValue.trim() !== '')
  const modelChipLabel =
    runModels.length > 1
      ? t('modelCountSelected', { count: runModels.length })
      : runModels[0]
        ? getTranslatedModelLabel(tModels, runModels[0].modelId)
        : t('noModelHint')
  /**
   * 视频台的拖放落点是整个输入框（owner 2026-09-27 视频台 A）：拖进来的图 / 画廊格子与
   * 「素材」菜单走同一个入口（`acceptTransfer`），⛔ 不走参考图那条（那条不认首尾帧）。
   */
  const videoDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!isGenerating && videoAssets.acceptsImages) setVideoDropOver(true)
  }
  const videoDragLeave = (event: DragEvent<HTMLDivElement>) => {
    // 在输入框里的子元素之间移动也会触发 leave —— 真离开了才收。
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return
    }
    setVideoDropOver(false)
  }
  const videoDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    // 虚线框松手那一帧就卸了：先量好它，影子从它的位置缩着飞进素材排（动效样片 T）。
    const zone = videoDropZoneRef.current?.getBoundingClientRect()
    setVideoDropOver(false)
    if (isGenerating) return
    const src =
      getImageFileFromDataTransfer(event.dataTransfer) ??
      getRemoteImageUrlFromDataTransfer(event.dataTransfer)
    videoAssets.acceptTransfer(event.dataTransfer)
    if (zone) flyDropIntoRow(zone, composerContainerRef.current, src)
    focusStudioPrompt()
  }
  const videoPaste = (event: ClipboardEvent<HTMLElement>) => {
    const imageFile = getImageFileFromDataTransfer(event.clipboardData)
    if (!imageFile) return
    event.preventDefault()
    void videoAssets.uploadImageFile(imageFile)
  }
  return (
    <PromptInput
      ref={composerContainerRef}
      id="studio-prompt"
      isLoading={isGenerating}
      value={state.prompt}
      onValueChange={(v) => dispatch({ type: 'SET_PROMPT', payload: v })}
      maxHeight="9rem"
      onSubmit={submitFromComposer}
      onDragEnter={isVideoMode ? videoDragOver : handlePromptDragEnter}
      onDragOver={isVideoMode ? videoDragOver : handlePromptDragOver}
      onDragLeave={isVideoMode ? videoDragLeave : handlePromptDragLeave}
      onDrop={isVideoMode ? videoDrop : handlePromptDrop}
      role="group"
      className="relative flex flex-col gap-2 rounded-none border-0 bg-transparent p-0 shadow-none outline-none"
    >
      {isVideoMode ? null : (
        <DropOverlay
          active={imageUpload.isDragging}
          label={tDrop('toReferences')}
          className="-inset-2"
        />
      )}
      {isVideoMode ? null : (
        <SearchGroundingSlot
          open={searchGrounding.available && searchGrounding.on}
          description={tSearch('slotWorkbench')}
          searching={searchGrounding.searching}
          onlyModelLabel={searchGrounding.onlyModelLabel}
          disabled={isGenerating}
          onTurnOff={() => searchGrounding.setOn(false)}
        />
      )}
      {isVideoMode ? (
        <>
          {videoDropOver ? (
            <div
              ref={videoDropZoneRef}
              role="status"
              className="flex h-12 shrink-0 animate-in items-center gap-2 rounded-12 border-2 border-dashed border-foreground bg-muted px-3.5 text-2sm font-semibold text-foreground fade-in-0 duration-fast ease-linear motion-reduce:animate-none"
            >
              <Download className="size-4 shrink-0" aria-hidden />
              {tSlots('drop.here')}
              {' · '}
              {videoAssets.capacity.references !== 0
                ? tSlots('drop.asReference')
                : videoAssets.capacity.frames === 2
                  ? tSlots('drop.asFrame')
                  : tSlots('drop.asFirst')}
            </div>
          ) : null}
          <StudioVideoAssetRail assets={videoAssets} disabled={isGenerating} />
        </>
      ) : (
        <>
          <ImageAttachmentPreviewStrip
            entries={imageUpload.referenceEntries}
            previewAlt={tImageChip('label')}
            previewLabel={(index) =>
              tImageChip('previewReferenceImage', { index })
            }
            previewDescription={tImageChip('previewReferenceDescription')}
            previewCloseLabel={tImageChip('closeReferencePreview')}
            removeLabel={(index) =>
              tImageChip('removeReferenceImage', { index })
            }
            onRemove={imageUpload.removeReferenceImage}
            overLimitTooltip={tImageChip('disabledOverLimit')}
            unsupportedTooltip={tImageChip('disabledUnsupported')}
            variant="composer"
            dragMime={STUDIO_REFERENCE_DRAG_MIME}
          />
          <StudioCharacterReferenceStrip />
          {referenceNotice ? (
            <p className="text-2xs text-muted-foreground">{referenceNotice}</p>
          ) : null}
          {imageUpload.isUploading && (
            <div
              role="status"
              className="flex items-center gap-2 py-1 text-2sm text-muted-foreground"
            >
              <Spinner aria-hidden="true" className="size-4 shrink-0" />
              {tImageUpload('uploading')}
            </div>
          )}
        </>
      )}
      {/* 点进来：框先长高，工具行的 chip 再从框里浮出来（动效样片 Z）。
          `contents` 不占版面，只接冒泡上来的 focus。 */}
      <div
        className="contents"
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            floatComposerChips()
        }}
      >
        {isVideoMode ? (
          // 正文里的素材编号按模型写法渲染成缩略图胶囊（存的仍是原文）。
          <StudioVideoPromptInput
            placeholder={placeholder}
            onPaste={videoPaste}
            onSubmit={submitFromComposer}
            className="min-h-12 max-h-36 overflow-y-auto px-0.5 py-0.5 font-sans text-base leading-6 transition-[min-height] duration-spring-slot ease-spring-slot focus-within:min-h-18 motion-reduce:transition-none md:text-md md:leading-reading"
          />
        ) : (
          <StudioReferencePromptInput
            placeholder={placeholder}
            onPaste={handlePromptPaste}
            onSubmit={submitFromComposer}
            className="min-h-12 max-h-36 overflow-y-auto px-0.5 py-0.5 font-sans text-base leading-6 transition-[min-height] duration-spring-slot ease-spring-slot focus-within:min-h-18 motion-reduce:transition-none md:text-md md:leading-reading"
          />
        )}
      </div>
      {isImagePromptOverLimit && (
        <span className="text-2xs tabular-nums text-destructive">
          {`${imagePromptLength}/${imagePromptMaxChars}`}
        </span>
      )}

      {/* 负面词那一行 —— 点工具行的「负面提示词」才出现；写了内容就一直在。
          ⚠ 挡住冒泡：`PromptInput` 根节点会把任何点击的焦点抢回主提示词框。 */}
      {negativeShown ? (
        <div
          className="flex items-start gap-2.5 rounded-16 bg-muted px-3.5 py-2 transition-shadow duration-fast focus-within:shadow-focus"
          onClick={(event) => event.stopPropagation()}
        >
          <label
            htmlFor="studio-negative-prompt-input"
            className="shrink-0 text-2xs leading-5 text-muted-foreground"
          >
            {tPromptArea('negativePromptLabel')}
          </label>
          <Textarea
            bare
            id="studio-negative-prompt-input"
            value={negativePromptValue}
            onChange={(event) => setNegativePrompt(event.target.value)}
            placeholder={tPromptArea('negativePromptPlaceholder')}
            rows={1}
            className="max-h-20 min-h-5 flex-1 resize-none leading-5"
          />
        </div>
      ) : null}

      {/* 工具行 —— 左：往这一枪里加料；右：谁来画、画成什么样、多少钱、发。
          整行 chip 一种外观，⚠ 整行挡住冒泡，理由同负面词那一行。 */}
      <StudioChipLookProvider value="outline">
        <div
          ref={toolRowRef}
          data-compact={toolRowCompact || undefined}
          className={cn(
            studioToolRowClass,
            'flex flex-wrap items-center gap-x-2 gap-y-2',
          )}
          onClick={(event) => event.stopPropagation()}
        >
          <Toolbar.Root className="flex flex-wrap items-center gap-1.5">
            {isVideoMode ? (
              <>
                <StudioVideoAssetChip
                  assets={videoAssets}
                  disabled={isGenerating}
                />
                {videoAssets.send?.modelId === AI_MODELS.KLING_45_PREVIEW ? (
                  <KlingModeChip
                    mode={state.advancedParams.klingPromptMode}
                    disabled={isGenerating}
                    onChange={(klingPromptMode) =>
                      dispatch({
                        type: 'SET_ADVANCED_PARAMS',
                        payload: { ...state.advancedParams, klingPromptMode },
                      })
                    }
                  />
                ) : null}
                {videoSupportsLora ? (
                  <VideoLoraChip
                    draft={state.videoResolution === '480p'}
                    loras={state.advancedParams.loras ?? []}
                    disabled={isGenerating}
                    onChange={(nextLoras) =>
                      dispatch({
                        type: 'SET_ADVANCED_PARAMS',
                        payload: {
                          ...state.advancedParams,
                          loras: nextLoras.length > 0 ? nextLoras : undefined,
                        },
                      })
                    }
                  />
                ) : null}
              </>
            ) : (
              <>
                <ReferenceImageChip disabled={isGenerating} />
                <StudioSearchGroundingChip disabled={isGenerating} />
                <ImageRecipeImportChip disabled={isGenerating} />
                {onEditImage ? (
                  <StudioEditImageChip
                    disabled={isGenerating}
                    onEdit={onEditImage}
                  />
                ) : null}
              </>
            )}
            <StudioTemplatesChip
              open={templates.open}
              onToggle={templates.onToggle}
              disabled={isGenerating}
            />
            {isVideoMode ? null : (
              <StudioCardsButton
                disabled={isGenerating}
                open={characterCards.open}
                onToggle={characterCards.onToggle}
              />
            )}
            {negativeAvailable ? (
              <Toolbar.Button
                type="button"
                aria-pressed={negativeShown}
                aria-controls="studio-negative-prompt-input"
                onClick={() => {
                  if (negativeShown && negativePromptValue.trim() === '') {
                    setNegativePromptExpanded(false)
                    return
                  }
                  setNegativePromptExpanded(true)
                  requestAnimationFrame(() =>
                    document
                      .getElementById('studio-negative-prompt-input')
                      ?.focus(),
                  )
                }}
                aria-label={tPromptArea('negativePromptLabel')}
                title={tPromptArea('negativePromptLabel')}
                className={cn(
                  studioOutlineChipClass,
                  studioOutlineChipCompactClass,
                  negativeShown && studioOutlineChipSetClass,
                )}
              >
                <Ban className="size-4" aria-hidden />
                <span className={studioOutlineChipCompactLabelClass}>
                  {tPromptArea('negativePromptLabel')}
                </span>
              </Toolbar.Button>
            ) : null}
            {isVideoMode ? null : (
              <StudioInpaintMaskChip disabled={isGenerating} />
            )}
          </Toolbar.Root>
          <span
            aria-live="polite"
            className={cn(
              'text-2xs text-muted-foreground transition-[opacity,transform] duration-base ease-standard motion-reduce:transition-none',
              blockedHintVisible && blockedReason
                ? 'translate-x-0 opacity-100'
                : 'pointer-events-none translate-x-2 opacity-0',
            )}
          >
            {blockedHintVisible ? (blockedReason?.message ?? '') : ''}
          </span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <span
              data-assistant-field="model"
              data-studio-recipe-chip="0"
              className="inline-flex"
            >
              {isVideoMode ? (
                // 视频**单选**：没有对比路径，一枪恒一条（`generateVideo` 恒 single）。
                <MainModelPicker
                  modality="video"
                  value={state.selectedOptionId ?? null}
                  onChange={handleSelectSingleModel}
                  filterOption={filterVideoModelOption}
                  triggerEmptyLabel={t('noModelHint')}
                  searchPlaceholder={tForm('modelSelector.searchPlaceholder')}
                  emptySearchText={tForm('modelSelector.emptySearch')}
                  popoverSide="top"
                  popoverAlign="end"
                  contentClassName="w-80"
                  // ⚠ 视频 chip 上写「型号名 · 版本 · 单价」（触发器五处同一形状）：
                  //   用它自己的 240 宽，⛔ 压到 192 把名字挤成「Seed… 2…」——
                  //   助手展开、输入框变窄时也不压（画板：让位时收的是左边那几颗的字）。
                  className={cn(
                    'h-8',
                    state.selectedOptionId && studioOutlineChipSetClass,
                  )}
                />
              ) : (
                <MainModelPicker
                  modality="image"
                  // ⚠ 恒为 null：chip 上写的是这一轮名单的摘要（一个模型写名字，
                  //   多个写「N 个模型」），勾选状态走 selectedOptionIds。
                  value={null}
                  onChange={(option) =>
                    dispatch({
                      type: 'SET_OPTION_ID',
                      payload: option.optionId,
                    })
                  }
                  selectedOptionIds={runModelIds}
                  onToggleOption={handleToggleRunModel}
                  filterOption={filterModelByDialect}
                  renderSearchFallback={(query, close) => (
                    <StudioDialectJumpHint query={query} close={close} />
                  )}
                  triggerEmptyLabel={modelChipLabel}
                  searchPlaceholder={tForm('modelSelector.searchPlaceholder')}
                  emptySearchText={tForm('modelSelector.emptySearch')}
                  popoverSide="top"
                  popoverAlign="end"
                  contentClassName="w-80"
                  className={cn(
                    'h-8',
                    runModels.length > 0 && studioOutlineChipSetClass,
                  )}
                />
              )}
            </span>
            <span
              data-assistant-field="specs"
              data-studio-recipe-chip="1"
              className="inline-flex"
            >
              <StudioSpecChip
                disabled={isGenerating}
                showCount={!isVideoMode}
                popoverAlign="end"
              />
            </span>
            {isVideoMode ? null : (
              <StudioModelCapabilityChips disabled={isGenerating} />
            )}
            {isVideoMode ? (
              // ⚠ 视频恒单条 —— 传 `selectedModel`，不是图片矩阵那份 `runModels`。
              // H3 自托管视频不扣美元而按月算力格计额，这里直接展示本次消耗与余量。
              selectedModel && isH3RunnerModel(selectedModel.modelId) ? (
                <H3QuotaBadge
                  resolution={state.advancedParams.resolution}
                  duration={state.videoDuration}
                />
              ) : selectedModel && videoCostBasis ? (
                <StudioCostPreview
                  models={[selectedModel]}
                  basis={videoCostBasis}
                />
              ) : null
            ) : (
              <StudioCostPreview
                models={runModels}
                basis={{
                  kind: 'image',
                  perModelCount: state.imageBatchCount,
                  aspectRatio: state.aspectRatio,
                  resolution: state.advancedParams.resolution,
                  quality: state.advancedParams.quality,
                  hasReferenceImage: hasImageReferences,
                  preview: state.advancedParams.preview,
                  outputFormat: state.advancedParams.outputFormat,
                }}
              />
            )}
            <StudioGenerateButton
              variant="round"
              // 视频一枪恒一条：没有张数角标，时长写在规格 chip 上。
              count={isVideoMode ? 1 : imageCount}
              ariaLabel={t('generate')}
              isGenerating={isGenerating}
              elapsedSeconds={elapsedSeconds}
              canGenerate={canGenerate}
              disabled={isGenerating || isImagePromptOverLimit}
              blockedMessage={blockedReason?.message}
              busyLabel={t('generating')}
              label={
                isVideoMode
                  ? `${tVideo('generateButton')} · ${state.videoDuration}s`
                  : t('generateCount', { count: imageCount })
              }
              onGenerate={submitFromComposer}
              onStop={cancelAllRunItems}
              stopLabel={tCancel('cancelAll')}
            />
          </div>
        </div>
      </StudioChipLookProvider>
    </PromptInput>
  )
})
