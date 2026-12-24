'use client'

import { memo, useRef, type ReactNode } from 'react'
import {
  ArrowUp,
  FileText,
  Globe,
  RotateCw,
  ScanText,
  UserRound,
} from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  STUDIO_PROMPT_TEXTAREA_ID,
  STUDIO_REFERENCE_DRAG_MIME,
} from '@/constants/studio'
import {
  STUDIO_MOBILE_COMPOSER_CLASS,
  STUDIO_MOBILE_PROMPT_MAX_HEIGHT,
  STUDIO_PROMPT_SCROLL_ANCHOR_ID,
} from '@/constants/studio-mobile'
import {
  useStudioData,
  useStudioForm,
  useStudioGen,
} from '@/contexts/studio-context'
import { openImageRecipePicker } from '@/hooks/use-image-recipe-import'
import { useStudioGenerateAction } from '@/hooks/use-studio-generate-action'
import { useStudioVideoAssets } from '@/hooks/use-studio-video-assets'
import { useStudioMobileComposerHeight } from '@/features/studio/hooks/use-studio-mobile-composer-height'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { cn } from '@/lib/utils'
import { BlurSwap } from '@/components/ui/blur-swap'
import { StudioChipLookProvider } from '@/components/ui/chip'
import { PromptInput, PromptInputTextarea } from '@/components/ui/prompt-input'
import { Spinner } from '@/components/ui/spinner'
import { ImageAttachmentPreviewStrip } from '@/components/business/ImageAttachmentPreviewStrip'
import { StudioCharacterReferenceStrip } from '@/features/studio/components/StudioCharacterReferenceStrip'
import { StudioReferencePromptInput } from './StudioReferencePromptInput'
import { StudioCostPreview } from '@/features/studio/components/StudioCostPreview'
import { StudioCardPicker } from '@/features/studio/components/StudioCardPicker'
import {
  StudioAddMenu,
  type StudioAddMenuRow,
} from '@/features/studio/components/StudioAddMenu'
import { StudioModelCapabilityChips } from '@/features/studio/components/StudioModelCapabilityChips'
import { StudioSpecChip } from '@/features/studio/components/StudioSpecChip'
import { StudioDialectJumpHint } from '@/features/studio/components/tags/StudioDialectJumpHint'
import { MainModelPicker } from '@/components/business/studio-shared/pickers/MainModelPicker'
import { StudioMobileChipRow } from '@/components/business/studio-shared/chrome/StudioMobileChipRow'
import { StudioVideoAssetRail } from '@/components/business/studio-shared/chrome/StudioVideoAssetRail'
import { STUDIO_MOBILE_COMPOSER_CARD_CLASS } from '@/components/business/studio-shared/chrome/studio-composer-card'
import { SearchGroundingSlot } from '@/components/business/studio-shared/search-grounding/SearchGroundingSlot'
import { useStudioSearchGrounding } from '@/features/studio/hooks/use-studio-search-grounding'

/**
 * StudioMobileComposer —— `/studio/image` 与 `/studio/video` 移动端（`<1024`）
 * 底部固定 composer。
 *
 * 形态（owner 2026-10-02 选「Claude 式最简」，替掉 09-03 方向 A 的四行叠法）：
 * 一张输入框卡 = 挂着的素材（有才出现）· 提示词整宽 · 一行
 * `＋ · 模型 ▾ · 规格 ▾ · 专属 ……… 生成`。参考图 / 模板 / 角色（视频：素材 / 剧本 /
 * 模板）收进「＋」（`StudioAddMenu`）；模型参数（专属）在规格旁边（owner
 * 2026-10-03）；写法切换挪到舞台左上角（`StudioWorkspaceUI` 的 `header`，与标签台
 * 手机同一位置）。视频档的费用（`约 $0.12`）写在生成键左边，⛔ 飘在卡外面；秒数只写在
 * 生成键上，规格药丸不再写一遍。
 *
 * ⭐ **一个组件按模态分支，不是两份平行实现**（需求卡备注第 1 条）。分叉的代价
 * 在图片那轮已经付过一次：禁用判据、chip 值、按钮文案各写一遍必然漂。
 *
 * ⚠ 生成键与桌面参数栏那颗**共用** `useStudioGenerateAction`：禁用判据、toast
 * 文案、请求组装只有一份实现。该 hook 内含 `REQUEST_GENERATE` 的执行端副作用，
 * 所以本组件与 `StudioPromptArea` **二选一渲染**（`StudioWorkbenchLayout` 按
 * `useIsMobile()` 分），不是 CSS 隐藏 —— 两个都挂 = 一次请求发两遍。视频素材那一份
 * （`useStudioVideoAssets`）同理：桌面由 `StudioPromptArea` 持有，手机由这里持有。
 *
 * ⚠ `id` 顶的是 `#studio-prompt` 这条既有滚动锚点（`StudioWorkspaceUI` 的
 * prefill / node handoff 两处、以及 skip-link 都指着它）。桌面由
 * `StudioPromptArea` 的 `PromptInput` 顶，两者永不同时挂载。
 */
export const StudioMobileComposer = memo(function StudioMobileComposer({
  templates,
  overlay,
}: {
  /**
   * 「模板」开合舞台上那块面板（owner 2026-09-26 模板 C，画板「模板 C · 手机」）；
   * `restoring` = 刚撤销了一次套用，提示词框从 40% 淡回来。
   */
  templates: { open: boolean; onToggle: () => void; restoring?: boolean }
  /** 浮在输入条上沿的东西（套用模板后的「已套用 · 撤销」）。 */
  overlay?: ReactNode
}) {
  const { state, dispatch } = useStudioForm()
  const { imageUpload, characters } = useStudioData()
  const { lastGeneration, cancelAllRunItems } = useStudioGen()
  const t = useTranslations('StudioMobile')
  const tModels = useTranslations('Models')
  const tV2 = useTranslations('StudioV2')
  const tRecipe = useTranslations('ImageRecipeImport')
  const tForm = useTranslations('StudioForm')
  const tImageChip = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const tTemplates = useTranslations('PromptLibrary')
  const tCancel = useTranslations('GenerationCancel')
  const {
    selectedModel,
    runModels,
    runModelIds,
    filterVideoModelOption,
    filterModelByDialect,
    handleSelectSingleModel,
    handleToggleRunModel,
    blockedReason,
    handleGenerate,
    isGenerating,
    isImagePromptOverLimit,
    videoCostBasis,
  } = useStudioGenerateAction()
  const videoAssets = useStudioVideoAssets()

  const composerRef = useRef<HTMLDivElement>(null)
  useStudioMobileComposerHeight(composerRef)

  const isVideo = state.outputType === 'video'

  const labelOf = (option: (typeof runModels)[number]) =>
    option.displayLabel ?? getTranslatedModelLabel(tModels, option.modelId)
  /**
   * 图片档 chip 上写的是这一轮的**名单**，不是「当前选中那一个」——
   * 图片本来就支持多模型 × 每模型 N 张。折成一个名字会让用户在手机上看不出
   * 自己正要跑几路。视频档恒单条，写的就是那一个型号名。
   */
  const modelChipLabel = isVideo
    ? (selectedModel?.displayLabel ??
      (selectedModel
        ? getTranslatedModelLabel(tModels, selectedModel.modelId)
        : t('modelChipEmpty')))
    : runModels.length === 0
      ? t('modelChipEmpty')
      : runModels.length === 1
        ? labelOf(runModels[0])
        : t('modelChipMulti', { count: runModels.length })
  /** 这一枪总共出几张 = 模型数 × 每模型张数（与桌面按钮上那个数同一个算式）。 */
  const totalOutputCount = Math.max(1, runModels.length) * state.imageBatchCount
  const hasResult = Boolean(lastGeneration?.url)
  // ⚠ 只有「字数超限」是真禁用（与桌面那颗逐条一致；正在跑时这颗是停止键）。缺模型 /
  // 空提示词走 `aria-disabled` + 点击弹 toast —— 真 `disabled` 的按钮收不到点击，
  // 用户就只剩「点了没反应」这一种反馈。
  const hardDisabled = !isGenerating && isImagePromptOverLimit
  // ⚠ 圆键上印不下长文案，所以「缺什么 / 这一枪出几张」全部只从无障碍名与
  //   toast 出去；数量在按钮上是一枚角标，不是文字。
  const generateLabel = blockedReason
    ? blockedReason.message
    : isVideo
      ? hasResult
        ? t('regenerate')
        : t('generate')
      : totalOutputCount > 1
        ? tV2('generateCount', { count: totalOutputCount })
        : hasResult
          ? t('regenerate')
          : t('generate')

  const searchGrounding = useStudioSearchGrounding()
  const tSearch = useTranslations('SearchGrounding')
  const cardCount = characters.activeCardIds.length
  const openTemplates = () => {
    if (!templates.open) templates.onToggle()
  }
  // 「＋」下半截：模板（开舞台面板）· 角色（抽屉里推进一页）；视频只有模板。
  const addRows: StudioAddMenuRow[] = [
    {
      key: 'templates',
      icon: <FileText className="size-4" />,
      label: tTemplates('templatePicker'),
      onSelect: openTemplates,
    },
    ...(isVideo
      ? []
      : [
          {
            key: 'recipe-import',
            icon: <ScanText className="size-4" />,
            label: tRecipe('button'),
            onSelect: openImageRecipePicker,
          },
          {
            key: 'characters',
            icon: <UserRound className="size-4" />,
            label: tV2('characters'),
            detail: cardCount > 0 ? String(cardCount) : undefined,
            page: <StudioCardPicker />,
          },
        ]),
    // 「先搜再画」只对支持的型号出现（owner 2026-10-07 B 定稿：开关在「＋」抽屉里）。
    ...(!isVideo && searchGrounding.available
      ? [
          {
            key: 'search-grounding',
            icon: <Globe className="size-4" />,
            label: tSearch('toggle'),
            detail: tSearch('hint'),
            toggle: {
              checked: searchGrounding.on,
              onChange: searchGrounding.setOn,
            },
          },
        ]
      : []),
  ]

  return (
    <div
      ref={composerRef}
      id={STUDIO_PROMPT_SCROLL_ANCHOR_ID}
      className={cn(
        STUDIO_MOBILE_COMPOSER_CLASS,
        // 与 PC 一样上下两张卡（owner 2026-10-04）：底部一条地台灰，里面浮一张白卡。
        'keyboard-aware-bottom-padding fixed inset-x-0 bottom-0 z-40 flex flex-col gap-1.5 bg-surface-workbench px-2.5 pt-2.5',
      )}
    >
      {overlay}

      <PromptInput
        isLoading={isGenerating}
        value={state.prompt}
        onValueChange={(v) => dispatch({ type: 'SET_PROMPT', payload: v })}
        maxHeight={STUDIO_MOBILE_PROMPT_MAX_HEIGHT}
        onSubmit={handleGenerate}
        role="group"
        className={cn(
          // `border-0`：`PromptInput` 自带一圈边，卡已经有 `shadow-card` 那道。
          'flex flex-col gap-1.5 border-0 pb-2',
          STUDIO_MOBILE_COMPOSER_CARD_CLASS,
        )}
      >
        {isVideo ? null : (
          <SearchGroundingSlot
            open={searchGrounding.available && searchGrounding.on}
            description={tSearch('slotWorkbenchMobile')}
            searching={searchGrounding.searching}
            onlyModelLabel={searchGrounding.onlyModelLabel}
            disabled={isGenerating}
            onTurnOff={() => searchGrounding.setOn(false)}
          />
        )}
        {/* 挂着的素材 —— 有才出现（与桌面输入框卡同一颗）：图片档是参考图条，
            视频档是素材排（图 · 参考视频 · 音频，首 / 尾帧角标、这一枪怎么发）。 */}
        {isVideo ? (
          <StudioVideoAssetRail assets={videoAssets} disabled={isGenerating} />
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
            {imageUpload.isUploading ? (
              <div
                role="status"
                className="flex items-center gap-2 text-2sm text-muted-foreground"
              >
                <Spinner aria-hidden="true" className="size-4 shrink-0" />
                {tImageUpload('uploading')}
              </div>
            ) : null}
          </>
        )}

        {/* 提示词 —— 最多 3 行后在框内滚；视频档这一行的右端写这一下大概多少钱，正在
            生成键上面（⛔ 塞进底下那行：390 宽时会把规格药丸挤没）。 */}
        <div
          className={cn(
            'flex min-h-8 min-w-0 items-center gap-3',
            templates.restoring &&
              'animate-in fade-in-40 duration-base ease-standard motion-reduce:animate-none',
          )}
        >
          {!isVideo ? (
            <StudioReferencePromptInput
              placeholder={t('promptPlaceholder')}
              onSubmit={handleGenerate}
              className="max-h-24 min-h-6 w-full overflow-y-auto py-1 font-sans text-base leading-6"
            />
          ) : (
            <PromptInputTextarea
              id={STUDIO_PROMPT_TEXTAREA_ID}
              aria-label={tForm('promptLabel')}
              placeholder={t('promptPlaceholderVideo')}
              // ⚠ 纵向内边距必须是 0，`min-h` 也要清掉：`react-textarea-autosize`
              //   在 `box-sizing: border-box` 下把内边距算进两遍（一行的空输入框
              //   量到 60px 而不是 40px），再叠上组件自带的 `min-h-[44px]`，
              //   这一行会顶到 62px。行高由外框的 `min-h-8` 兜，输入框只负责按
              //   行数自增高（最多 3 行后内部滚动）。
              // ⚠ `text-base`（16px）在 <768 是硬要求，不是排版偏好：iOS Safari 对
              //    小于 16px 的可聚焦输入框会**自动放大整页**，聚焦一次版式就散了。
              //    修法是把字号抬到 16 而不是 `maximum-scale`（那会连带禁掉用户
              //    自己的缩放）。
              className="min-h-0 p-0 font-sans text-base leading-6 md:text-base"
            />
          )}
          {/* ⚠ 与桌面参数栏底部那一叠共用 `StudioCostPreview`，不在这里另算一个数。 */}
          {isVideo && selectedModel && videoCostBasis ? (
            <div className="flex h-8 shrink-0 items-center self-end">
              <StudioCostPreview
                models={[selectedModel]}
                basis={videoCostBasis}
              />
            </div>
          ) : null}
        </div>

        {/* ＋ · 模型 · 规格 · 专属 ……… 生成。药丸与桌面、LoRA 台手机同一副浅灰底。 */}
        <StudioChipLookProvider value="outline">
          <div className="@container flex items-center gap-2">
            <StudioMobileChipRow className="flex-1 gap-1.5">
              <StudioAddMenu
                disabled={isGenerating}
                rows={addRows}
                hasHiddenSetting={!isVideo && cardCount > 0}
                {...(isVideo ? { videoAssets } : {})}
              />
              {/* 模型 —— 触屏上走底部抽屉（全宽 + 遮罩 + 可搜索 + 行内展开渠道）。 */}
              <span
                data-testid="studio-mobile-model-chip"
                data-assistant-field="model"
                // 视频写全「HappyHorse 1.1」，挤不下时整行横滑，⛔ 压缩这颗。
                className={cn('flex', isVideo ? 'shrink-0' : 'min-w-0 shrink')}
              >
                {isVideo ? (
                  <MainModelPicker
                    modality="video"
                    value={selectedModel?.optionId ?? null}
                    onChange={handleSelectSingleModel}
                    filterOption={filterVideoModelOption}
                    triggerEmptyLabel={modelChipLabel}
                    searchPlaceholder={tForm('modelSelector.searchPlaceholder')}
                    emptySearchText={tForm('modelSelector.emptySearch')}
                    popoverSide="top"
                    popoverAlign="start"
                    contentClassName="w-80"
                    disabled={isGenerating}
                    hideUnitPrice={videoCostBasis !== null}
                    // 有总价才让出单价；单价还在药丸上时多一截字，用它自己的 240 宽。
                    className={
                      videoCostBasis ? 'max-w-40 @lg:max-w-none' : undefined
                    }
                  />
                ) : (
                  <MainModelPicker
                    modality="image"
                    // ⚠ 恒为 null：chip 上写的是这一轮名单的摘要（一个模型写名字，
                    //   多个写「N 个模型」），勾选状态走 selectedOptionIds。
                    value={null}
                    onChange={handleToggleRunModel}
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
                    popoverAlign="start"
                    contentClassName="w-80"
                    disabled={isGenerating}
                    // 只在输入卡真窄的时候截名字（<512），窄窗口里整个名字都放得下。
                    className="max-w-40 @lg:max-w-none"
                  />
                )}
              </span>
              {/* 规格 —— 与桌面**同一颗** chip（D2 ④，第 12 项）：触屏上走底部抽屉。 */}
              <StudioSpecChip
                disabled={isGenerating}
                triggerClassName="shrink-0"
                durationElsewhere
              />
              {/* 模型参数（专属）—— 规格旁边一颗（owner 2026-10-03），与桌面工具行
                同一颗 chip、同一个弹层；这一轮没有可调项时整颗不渲染。视频档的专属
                在规格抽屉里，不挂这颗。 */}
              {!isVideo ? (
                <StudioModelCapabilityChips iconOnly disabled={isGenerating} />
              ) : null}
            </StudioMobileChipRow>
            {/* 正在跑 = 同一颗键变 ■，点一下停掉这一轮（与桌面、标签台手机一样）。 */}
            <button
              type="button"
              onClick={() => {
                if (isGenerating) {
                  cancelAllRunItems()
                  return
                }
                void handleGenerate()
              }}
              disabled={hardDisabled}
              aria-label={isGenerating ? tCancel('cancelAll') : generateLabel}
              aria-busy={isGenerating}
              aria-disabled={
                !isGenerating && (Boolean(blockedReason) || hardDisabled)
              }
              data-testid="studio-mobile-generate"
              className={cn(
                'touch-target relative flex h-9 shrink-0 items-center justify-center gap-1 rounded-full bg-primary text-primary-foreground',
                // 图片是 36 圆键；视频那颗要装下时长，所以按内容伸缩。
                isVideo && !isGenerating
                  ? 'px-3 text-2sm font-semibold tabular-nums'
                  : 'w-9',
                'transition-[background-color,transform] duration-fast ease-standard active:scale-96 motion-reduce:active:scale-100',
                'focus-visible:shadow-focus focus-visible:outline-none',
                // 挡住时降到次级填充 —— 与桌面那颗同一条规矩：降的是底不是字。
                !isGenerating && blockedReason && 'bg-muted text-foreground',
                hardDisabled &&
                  'cursor-not-allowed bg-muted text-muted-foreground',
              )}
            >
              <BlurSwap
                swapKey={isGenerating ? 'stop' : hasResult ? 'again' : 'ready'}
              >
                {isGenerating ? (
                  <span
                    aria-hidden
                    className="size-2.5 rounded-xs bg-current"
                  />
                ) : hasResult ? (
                  <RotateCw className="size-4" aria-hidden />
                ) : (
                  <ArrowUp className="size-4" aria-hidden />
                )}
              </BlurSwap>
              {/* 视频：按钮上带这一枪的时长（`↑ 5s`）。图片：这一枪出几张 —— 只在
                  >1 时出现，数字长在角标上而不是按钮文字里，圆键的尺寸才不会随
                  张数跳。 */}
              {isGenerating ? null : isVideo ? (
                <span data-testid="studio-mobile-generate-duration">
                  {`${state.videoDuration}s`}
                </span>
              ) : totalOutputCount > 1 ? (
                <span
                  aria-hidden
                  data-testid="studio-mobile-generate-count"
                  className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 font-mono text-2xs font-semibold leading-none tabular-nums text-background ring-1 ring-background"
                >
                  {totalOutputCount}
                </span>
              ) : null}
            </button>
          </div>
        </StudioChipLookProvider>
      </PromptInput>
    </div>
  )
})
