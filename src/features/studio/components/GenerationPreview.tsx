'use client'

import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  BookmarkPlus,
  Bot,
  Download,
  GripHorizontal,
  ImageIcon,
  ImagePlus,
  Maximize2,
  PenTool,
  MoreHorizontal,
  Pin,
  RotateCcw,
  Sparkles,
  X,
} from '@/components/icons'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch'

import { isGenerationRetryFutile } from '@/constants/generation-errors'
import { STUDIO_PROMPT_SCROLL_ANCHOR_ID } from '@/constants/studio-mobile'
import { useStudioGen, useStudioForm } from '@/contexts/studio-context'
import { useStudioAskAssistant } from '@/features/studio/hooks/use-studio-ask-assistant'
import { useIsMobile } from '@/hooks/use-mobile'
import { AudioPlayer } from '@/components/ui/audio-player'
import { GenerationLiquidReveal } from '@/components/ui/generation-liquid-reveal'
import { Spinner } from '@/components/ui/spinner'
import VideoPlayer from '@/components/business/VideoPlayer'
import { subscribeStudioResultDetail } from '@/lib/studio-result-detail'
import { ImageDetailModal } from '@/components/business/ImageDetailModal'
import {
  toMediaTransitionOrigin,
  type MediaTransitionOrigin,
} from '@/components/business/MediaDetailViewer'
import { StudioEmptyState } from '@/features/studio/components/StudioEmptyState'
import { StudioGeneratingProgress } from '@/components/business/studio-shared'
import {
  SearchGroundingRail,
  type SearchGroundingRailState,
} from '@/components/business/studio-shared/search-grounding/SearchGroundingRail'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { cn } from '@/lib/utils'
import { downloadRemoteAsset } from '@/lib/api-client/generation'
import { flyImageToComposer } from '@/lib/fly-to-composer'
import { canFinishKlingDraft, readKlingDraft } from '@/lib/kling-draft'
import { isH3Pass1Refinable, readH3LatentsFromSnapshot } from '@/lib/h3-latents'
import { isGifMimeType } from '@/lib/gif-image'
import { fileExtensionForMime, isSvgMimeType } from '@/lib/svg-image'
import { requestSvgToPng } from '@/lib/svg-to-png-request'
import { getGenerationAudioSegments } from '@/lib/generation-media'
import { resolveGeneratingStageKey } from '@/lib/generation-progress'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { studioRunForWorkspace } from '@/lib/studio-operator-result-run'
import type { GenerationRecord, PendingRunItem } from '@/types'
import { useStudioDraggable } from '@/features/studio/hooks/use-studio-draggable'
import { formatDuration } from '@/lib/video-utils'

interface GenerationPreviewProps {
  generation: GenerationRecord | null
  isLatestResult?: boolean
  onUseAsReference?: (url: string) => void
  onRemix?: (generation: GenerationRecord) => void
  /** 重混正在取配方：重混键转圈并禁用（点下去要等整行回来，几秒钟）。 */
  remixPending?: boolean
  onEdit?: (generation: GenerationRecord) => void
  /** Finish an eligible H3 or Kling draft at 1080p. */
  onFinishVideo?: (generation: GenerationRecord) => void
  onSaveRecipe?: (generation: GenerationRecord) => void
  onRetry?: () => void
  /**
   * The stage has a definite height (desktop bottom-composer layout): the art
   * box of a generation with no result yet follows it instead of the viewport,
   * so its whole edge — where the progress line runs — stays on screen.
   */
  fillStage?: boolean
  /**
   * 「先搜再画」的资料位（B 定稿）：桌面在图左边让出一列、手机在图上方一条。
   * `null` = 这一刻没有（收起）；不传 = 这一台没有这件事（视频 / 音频）。
   */
  searchGrounding?: SearchGroundingRailState | null
  /**
   * 视频台：舞台正在替它画进度的那一条（`resolveStudioVideoStageItem` 选的）。
   * 视频提交即返回、全局 `isGenerating` 早已落下，「还在跑」只在这一条上 ——
   * 给了它，舞台按它自己的 `startedAt` 计时、取消也只取消它。
   */
  pendingVideoItem?: PendingRunItem | null
}

/**
 * Pull a usable, non-negative seed off a GenerationRecord. The top-level
 * `seed` field is a union (bigint from DB, string after JSON round-trip,
 * number from the in-memory layer) so we coerce defensively; snapshot
 * is the fallback. Returns null when no valid seed is present —
 * old generations / random-seeded runs.
 */
function extractSeedFromGeneration(gen: GenerationRecord): number | null {
  const raw = gen.seed
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return n
  }
  // BigInt literal `0n` requires ES2020+; project target is older, so
  // use the constructor form which works on every target.
  if (
    typeof raw === 'bigint' &&
    raw >= BigInt(0) &&
    raw <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(raw)
  }
  if (typeof gen.snapshot === 'object' && gen.snapshot !== null) {
    const snapSeed = (gen.snapshot as { seed?: unknown }).seed
    if (
      typeof snapSeed === 'number' &&
      Number.isFinite(snapSeed) &&
      snapSeed >= 0
    ) {
      return snapSeed
    }
  }
  return null
}

/** The proportions (width / height) a `studio-fit-box` keeps; see src/styles/studio.css. */
function fitRatioStyle(ratio: number): CSSProperties {
  return { '--studio-fit-ratio': ratio } as CSSProperties
}

export const GenerationPreview = memo(function GenerationPreview({
  generation,
  onUseAsReference,
  onRemix,
  remixPending = false,
  onEdit,
  onFinishVideo,
  onSaveRecipe,
  onRetry,
  fillStage = false,
  searchGrounding,
  pendingVideoItem = null,
}: GenerationPreviewProps) {
  const {
    error: rawRunError,
    errorCode,
    isGenerating: rawIsGenerating,
    elapsedSeconds: runElapsedSeconds,
    activeRun: rawActiveRun,
    cancelRunItem,
  } = useStudioGen()
  const { state, dispatch } = useStudioForm()
  const activeRun = studioRunForWorkspace(rawActiveRun, state)
  const isCurrentRun = !rawActiveRun || activeRun !== null
  // 视频那一条的秒表：全局计时器不为视频跑（提交即返回），按它自己的起点算。
  const [videoNow, setVideoNow] = useState(() => Date.now())
  const pendingVideoId = pendingVideoItem?.id ?? null
  useEffect(() => {
    if (pendingVideoId === null) return
    const id = setInterval(() => setVideoNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [pendingVideoId])
  const elapsedSeconds =
    pendingVideoItem?.startedAt !== undefined
      ? Math.max(0, Math.floor((videoNow - pendingVideoItem.startedAt) / 1000))
      : runElapsedSeconds
  const isGenerating =
    (rawIsGenerating && isCurrentRun) || pendingVideoItem !== null
  const runError = isCurrentRun ? rawRunError : null
  // A video's failure is said on its queue line (reason + retry this one,
  // video workbench A ③), so the stage lays no second one over the last video.
  const error = state.outputType === 'video' ? null : runError
  const t = useTranslations('StudioV3')
  const tCancel = useTranslations('GenerationCancel')
  const tModels = useTranslations('Models')
  const tMobile = useTranslations('StudioMobile')
  const tSvg = useTranslations('SvgToPng')
  const isMobile = useIsMobile()
  // §3.0b 第 4 条：把这张结果图作为附件引用进助手对话（不自动发送、不自动喂图）。
  const askAssistantAboutImage = useStudioAskAssistant()
  const [detailOpen, setDetailOpen] = useState(false)
  /**
   * 工作台原型（owner 2026-10-07）：详情从舞台上这张图长出来；「当参考图」时这张图
   * 飞进输入框。只在桌面工具列那两颗上用 —— 手机抽屉盖着图，起点不可信。
   */
  const stageImageRef = useRef<HTMLImageElement>(null)
  const [detailOrigin, setDetailOrigin] =
    useState<MediaTransitionOrigin | null>(null)
  /**
   * 台账 L：生成完成 toast 上的「查看作品」打开的就是下面这个浮层，不再整页
   * 跳去 `/gallery/<id>`（那条路必然 404 且会清空整个工作台，理由见
   * `lib/studio-result-detail.ts`）。只认**当前正在展示的那一次生成**——
   * 队列里别的结果不该把这个浮层劫走。
   */
  useEffect(
    () =>
      subscribeStudioResultDetail((generationId) => {
        if (generationId !== generation?.id) return
        setDetailOpen(true)
      }),
    [generation?.id],
  )
  const [toolDrawerOpen, setToolDrawerOpen] = useState(false)
  // 单条批次时取当前 pending 项的 `executionStage`（runner 冷启动排队 /
  // GPU 出图中）压过按已用时长猜的阶段词，见 `resolveGeneratingStageKey`。
  const activeGenerateItem =
    pendingVideoItem ??
    (activeRun?.mode === 'single' ? activeRun.items[0] : undefined)
  const activeExecutionStage =
    activeGenerateItem && 'executionStage' in activeGenerateItem
      ? activeGenerateItem.executionStage
      : undefined
  const generatingStageKey = resolveGeneratingStageKey(
    elapsedSeconds,
    activeExecutionStage,
    Boolean(activeGenerateItem?.searchGrounding),
  )
  const generatingStageLabel = t(
    `generatingOverlayStages.${generatingStageKey}` as const,
  )

  // 舞台新生成那一行参数 — "{elapsed}s · {模型显示名} · {比例}"（加载态 A）。
  // activeRun 与 isGenerating 在同一次同步 setState 批次里落地，故 isGenerating
  // 为 true 时 activeRun 必然已可用；items[0] 兜底 selectedItemId 尚未命中的边界。
  const activeRunModelId =
    pendingVideoItem?.modelId ??
    activeRun?.items.find((item) => item.id === activeRun.selectedItemId)
      ?.modelId ??
    activeRun?.items[0]?.modelId
  const activeRunModelLabel = activeRunModelId
    ? getTranslatedModelLabel(tModels, activeRunModelId)
    : null
  const generatingParamsLine = activeRunModelLabel
    ? `${Math.floor(elapsedSeconds)}s · ${activeRunModelLabel} · ${state.aspectRatio}`
    : undefined

  // ── Completion beat: keep the progress chrome mounted a beat past
  // isGenerating→false so StudioGeneratingProgress can play its close→hold→
  // fade sequence over the freshly-revealed media (docs/references/loading.md).
  // Adjust-state-during-render (not useEffect) per the "you might not need
  // an effect" pattern — reacting to a prop transition, not synchronizing
  // with an external system, so react-hooks/set-state-in-effect stays clean.
  const [completingGenerationId, setCompletingGenerationId] = useState<
    string | null
  >(null)
  // The closed line starts to fade: the veil lifts and the new media comes out
  // of its blur on the same beat (加载态 A motion table「出图」).
  const [completionReleased, setCompletionReleased] = useState(false)
  // 仅给「本轮新生成的图」播一次三段液态凝结揭示；切历史图不触发。
  const [liquidRevealGenerationId, setLiquidRevealGenerationId] = useState<
    string | null
  >(null)
  const [prevIsGenerating, setPrevIsGenerating] = useState(isGenerating)
  // 开跑那一刻舞台上是哪条：收尾只给这一轮新出来的那条放。视频台的失败不经
  // `error` 传进来（由队列那一行说），只看 error 会在旧视频上放一遍「出完了」。
  const [runStartGenerationId, setRunStartGenerationId] = useState<
    string | null
  >(null)
  if (isGenerating !== prevIsGenerating) {
    setPrevIsGenerating(isGenerating)
    if (isGenerating) {
      setRunStartGenerationId(generation?.id ?? null)
    } else if (generation && !error && generation.id !== runStartGenerationId) {
      setCompletingGenerationId(generation.id)
      setCompletionReleased(false)
      if (generation.outputType === 'IMAGE') {
        setLiquidRevealGenerationId(generation.id)
      }
    }
  }
  const isCompletingThisGeneration =
    completingGenerationId !== null && completingGenerationId === generation?.id
  const completionHolding = isCompletingThisGeneration && !completionReleased
  const shouldPlayLiquidReveal =
    generation !== null &&
    generation.outputType === 'IMAGE' &&
    liquidRevealGenerationId === generation.id &&
    !completionHolding
  // A redo that failed: the old media stays under the veil and the stopped
  // line says why in place, like a canvas card (⛔ red box, ⛔ error dialog).
  const failed = !isGenerating && error !== null
  const showGeneratingOverlay =
    isGenerating || isCompletingThisGeneration || failed
  // Audio / video frames keep a hairline edge of their own: they hand it to the
  // line while it runs (⛔ a second frame next to the line) and take it back
  // under the fading line, like a canvas card's hairline.
  const edgeBusy = isGenerating || failed || completionHolding
  const failure = failed
    ? {
        message: error,
        retryLabel: t('retry'),
        // 余额 / key / 开通这类失败重试也一样，不给按钮（原因里写着去哪处理）。
        ...(onRetry && !isGenerationRetryFutile(errorCode) ? { onRetry } : {}),
      }
    : null

  const dragRef = useStudioDraggable({
    url: generation?.url ?? undefined,
    generationId: generation?.id ?? '',
    outputType: 'IMAGE',
  })
  // The image frame takes the image's own proportions, so a redo's line runs
  // on the image's edge (⛔ a frame wider than the image): the natural size once
  // loaded, the record's size until then.
  const [loadedRatio, setLoadedRatio] = useState<{
    id: string
    ratio: number
  } | null>(null)
  const imageRatio =
    generation && loadedRatio?.id === generation.id
      ? loadedRatio.ratio
      : generation && generation.width > 0 && generation.height > 0
        ? generation.width / generation.height
        : 1

  // 资料位：桌面一列在图左边（梳子出线贴着图的左沿），手机一条在图上方。
  const searchRail =
    searchGrounding === undefined ? null : (
      <SearchGroundingRail
        state={searchGrounding}
        layout={isMobile ? 'strip' : 'column'}
        className={isMobile ? undefined : 'self-stretch'}
      />
    )

  // ── Empty state ───────────────────────────────────────────────────
  if (!generation && !isGenerating && !error) {
    if (state.outputType === 'image' || state.outputType === 'video') {
      // 起手势空态（外边距归 StudioWorkbenchLayout 单层管理，这里不再加 wrapper）。
      const starterMode =
        state.outputType === 'image' && state.promptDialect === 'tags'
          ? 'tags'
          : state.outputType
      return <StudioEmptyState key={starterMode} mode={starterMode} />
    }

    return (
      <div className="flex flex-col items-center justify-center rounded-2xl px-3 py-7 sm:px-6 sm:py-16">
        <div className="flex size-9 items-center justify-center rounded-full bg-primary/10 sm:size-10">
          <Sparkles className="size-4 text-primary/60 sm:size-5" />
        </div>
        <p className="mt-3 text-md font-semibold text-foreground sm:mt-4">
          {t('emptyStateTitle')}
        </p>
        <p className="mt-1 text-center text-2sm leading-6 text-muted-foreground">
          {t('emptyStateHint')}
        </p>
      </div>
    )
  }

  // ── No result yet: generating, or it failed (加载态 A) ─────────────
  // One branch for both, so the same progress element stays mounted when the
  // job fails and the line stops grey where it was. The art box is plain —
  // the line on its edge is its only frame (⛔ dashed outer card, ⛔ shimmer).
  const previewItem = activeRun?.items.find(
    (item) => item.status === 'generating' && item.previewUrl,
  )
  const previewUrl =
    previewItem?.status === 'generating' ? previewItem.previewUrl : undefined
  // 取消键取消的是**舞台上这一条**：视频队列里 items[0] 可能是早已出完的上一条。
  const cancelTargetId =
    pendingVideoItem?.id ??
    (isGenerating && activeRun?.mode === 'single'
      ? (activeRun.items[0]?.id ?? null)
      : null)
  if (!generation) {
    const requestedRatio = (() => {
      switch (state.aspectRatio) {
        case '16:9':
          return 16 / 9
        case '9:16':
          return 9 / 16
        case '4:3':
          return 4 / 3
        case '3:4':
          return 3 / 4
        default:
          return 1
      }
    })()

    return (
      <>
        {isMobile ? searchRail : null}
        {/* The art box has the requested proportions. On a stage with its own
          height it is as large as the stage allows (`studio-fit-box`); elsewhere
          the height is capped by the viewport and the width follows the ratio,
          `maxWidth: 100%` letterboxing wide ratios into the column. */}
        <div
          className={cn(
            'flex w-full items-center justify-center',
            fillStage
              ? 'studio-fit-area min-h-0 flex-1'
              : 'mx-auto max-w-7xl 2xl:max-w-[88rem]',
          )}
          style={
            fillStage
              ? undefined
              : { height: isMobile ? 'min(45vh, 360px)' : 'min(72vh, 760px)' }
          }
          // The failure announces itself (role="alert"); a live region around it
          // would read it twice.
          aria-live={failure ? undefined : 'polite'}
        >
          {isMobile ? null : searchRail}
          <div
            className={cn(
              'relative overflow-hidden rounded-xl bg-card',
              fillStage ? 'studio-fit-box' : 'h-full',
            )}
            style={
              fillStage
                ? fitRatioStyle(requestedRatio)
                : { aspectRatio: requestedRatio, maxWidth: '100%' }
            }
          >
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={generatingStageLabel}
                className="absolute inset-0 size-full object-contain"
              />
            ) : null}
            <StudioGeneratingProgress
              elapsedSeconds={elapsedSeconds}
              stageLabel={generatingStageLabel}
              paramsLine={generatingParamsLine}
              variant="full"
              cornerRadiusVar="--radius-xl"
              failure={failure}
            />
            {cancelTargetId !== null && (
              <button
                type="button"
                onClick={() => cancelRunItem(cancelTargetId)}
                data-testid="generation-preview-cancel"
                className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full bg-background/85 text-muted-foreground backdrop-blur-sm transition-colors duration-fast ease-standard hover:text-foreground"
              >
                <X className="size-4" />
                <span className="sr-only">{tCancel('cancel')}</span>
              </button>
            )}
          </div>
        </div>
      </>
    )
  }

  // ── Has generation: two-column layout (image + right toolbar) ─────
  const canUseAsReference =
    generation.outputType === 'IMAGE' && typeof onUseAsReference === 'function'
  const audioSegments = getGenerationAudioSegments(generation)
  const isSvgResult =
    generation.outputType === 'IMAGE' && isSvgMimeType(generation.mimeType)
  // GIF 动图：舞台上的 `<img>` 本来就会播，这里只补一个角标。
  const isGifResult =
    generation.outputType === 'IMAGE' && isGifMimeType(generation.mimeType)

  const handleDownload = async () => {
    if (!generation.url) return
    const ext =
      generation.outputType === 'VIDEO'
        ? 'mp4'
        : generation.outputType === 'AUDIO'
          ? 'mp3'
          : fileExtensionForMime(generation.mimeType)
    const result = await downloadRemoteAsset(
      generation.url,
      `antei-${generation.id}.${ext}`,
    )
    if (!result.success) {
      window.open(generation.url, '_blank', 'noopener,noreferrer')
    }
  }

  // Phase 1B: "Lock seed" — copies the current generation's seed into
  // FormContext.advancedParams.seed. Once locked, the next Generate
  // tap reuses this seed even if the user tweaks the prompt, which is
  // the canonical "stable composition, tweak one tag" workflow. We
  // intentionally do NOT auto-trigger generate — the value of locking
  // shows up the moment the user changes a token and clicks Generate
  // themselves; surprise-generating wastes credits.
  const lockableSeed = generation ? extractSeedFromGeneration(generation) : null
  // Plain handler (not useCallback) because we're already past the
  // component's null-early-return; the React Hooks rule forbids hooks
  // beyond that point. renderTools is recreated each render anyway so
  // memoisation here would be a no-op.
  const handleLockSeed = () => {
    if (lockableSeed === null) return
    dispatch({
      type: 'SET_ADVANCED_PARAMS',
      payload: { ...state.advancedParams, seed: lockableSeed },
    })
    toast.success(t('seedLockedToast', { seed: lockableSeed }))
  }

  // ── Over media that is already there: redo, the closing beat, or a failure.
  // The old media stays under a veil while the line runs on the box's edge;
  // when the new one arrives the line closes and holds, then the veil lifts as
  // the line fades (motion table「重画已有图」).
  const renderGeneratingOverlay = (radius: 'xl' | '2xl') =>
    showGeneratingOverlay ? (
      <div
        className={cn(
          'pointer-events-none absolute inset-0 z-10 overflow-hidden',
          radius === 'xl' ? 'rounded-xl' : 'rounded-2xl',
        )}
      >
        <div
          className={cn(
            'absolute inset-0 bg-background/60 transition-opacity duration-base ease-linear motion-reduce:transition-none',
            isCompletingThisGeneration && !completionHolding && 'opacity-0',
          )}
        />
        <StudioGeneratingProgress
          elapsedSeconds={elapsedSeconds}
          stageLabel={generatingStageLabel}
          variant="compact"
          cornerRadiusVar={radius === 'xl' ? '--radius-xl' : '--radius-2xl'}
          isCompleting={isCompletingThisGeneration}
          onEdgeRelease={() => setCompletionReleased(true)}
          onCompleteAnimationDone={() => setCompletingGenerationId(null)}
          failure={failure}
        />
      </div>
    ) : null

  // ── Shared image container ────────────────────────────────────────
  // The frame is the image's own box — no card around it (the stage's frame
  // has no edge of its own; 加载态 A). On a stage with its own height it is as
  // large as the stage allows; elsewhere it hugs the image, capped by the
  // viewport.
  const imageFrame = (
    <TransformWrapper
      minScale={1}
      maxScale={5}
      doubleClick={{ mode: 'toggle', step: 2 }}
      wheel={{ step: 0.1 }}
      panning={{ velocityDisabled: true }}
      disabled={isGenerating}
    >
      <div
        ref={dragRef}
        className={cn(
          'group relative overflow-hidden rounded-xl',
          fillStage ? 'studio-fit-box' : 'mx-auto w-fit max-w-full',
        )}
        style={fillStage ? fitRatioStyle(imageRatio) : undefined}
      >
        <TransformComponent
          {...(fillStage
            ? { wrapperClass: '!size-full', contentClass: '!size-full' }
            : {})}
        >
          {/* Bare <img> — the gallery ImageCard wraps the image in a card with
              date, prompt, metadata footer. Inside Studio the prompt already
              lives in the input below, so the footer is redundant noise AND
              its layout pushes the image past max-h, cropping it. */}
          <GenerationLiquidReveal
            revealKey={generation.id}
            play={shouldPlayLiquidReveal}
            onComplete={() => setLiquidRevealGenerationId(null)}
            className={fillStage ? 'size-full' : 'block'}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={stageImageRef}
              key={generation.id}
              src={isGenerating && previewUrl ? previewUrl : generation.url}
              alt={generation.prompt ?? ''}
              draggable={false}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setLoadedRatio({
                    id: generation.id,
                    ratio: naturalWidth / naturalHeight,
                  })
                }
              }}
              className={cn(
                'studio-generation-image block transition-[filter] duration-slow ease-standard motion-reduce:transition-none',
                fillStage
                  ? 'size-full object-cover'
                  : cn(
                      'max-w-full object-contain',
                      isMobile ? 'max-h-[45vh]' : 'max-h-[72vh]',
                    ),
                // The new image waits under the blur until the closed line lets go.
                completionHolding && 'motion-safe:blur-sm',
              )}
            />
          </GenerationLiquidReveal>
        </TransformComponent>

        {(isSvgResult || isGifResult) && !showGeneratingOverlay ? (
          <span
            data-testid={
              isGifResult
                ? 'studio-gif-result-badge'
                : 'studio-svg-result-badge'
            }
            className="pointer-events-none absolute top-3 left-3 rounded-full bg-background/85 px-2 py-0.5 font-mono text-2xs font-semibold text-foreground shadow-media-action backdrop-blur-sm"
          >
            {isGifResult ? tSvg('gifBadge') : tSvg('badge')}
          </span>
        ) : null}

        {/* Drag hint — desktop only */}
        {!isMobile &&
          !showGeneratingOverlay &&
          generation.outputType === 'IMAGE' && (
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
              <span className="flex items-center gap-1 rounded-full bg-background/90 px-2 py-1 text-2xs text-muted-foreground backdrop-blur-sm">
                <GripHorizontal className="size-3" />
                {t('dragHint')}
              </span>
            </div>
          )}

        {renderGeneratingOverlay('xl')}
      </div>
    </TransformWrapper>
  )
  const imageContainer = fillStage ? (
    <div className="studio-fit-area flex min-h-0 flex-1 items-center justify-center">
      {isMobile ? null : searchRail}
      {imageFrame}
    </div>
  ) : searchRail && !isMobile ? (
    <div className="flex items-center justify-center">
      {searchRail}
      {imageFrame}
    </div>
  ) : (
    imageFrame
  )

  // ── Audio container ───────────────────────────────────────────────
  const audioContainer = (
    <div
      className={cn(
        'relative overflow-hidden rounded-2xl border border-dashed bg-muted/10 transition-colors duration-base ease-linear',
        edgeBusy ? 'border-transparent' : 'border-border/60',
      )}
    >
      <div className="flex flex-col items-center justify-center gap-4 py-12 sm:py-16">
        <div className="flex size-16 items-center justify-center rounded-full bg-primary/10">
          <Download className="size-7 text-primary/60" />
        </div>
        <div className="w-full max-w-md px-6">
          <AudioPlayer src={generation.url} segments={audioSegments} />
        </div>
        {generation.duration && (
          <p className="text-2xs text-muted-foreground">
            {formatDuration(generation.duration)}
          </p>
        )}
      </div>

      {renderGeneratingOverlay('2xl')}
    </div>
  )

  // ── Video container ───────────────────────────────────────────────
  /**
   * 播放器上那枚 pill —— `模型 · 5s · 720p`。三段全部读**这一条记录自己**的字段
   * （`model` / `duration` / `height`），一个都不猜：分辨率印的是实到的高度，
   * 不是请求里那一档（素材域记过「库里 width/height 是请求值不是实到值」，所以
   * 这里只在真有值时印）。
   */
  const videoBadgeParts = [
    generation.model
      ? getTranslatedModelLabel(tModels, generation.model)
      : null,
    generation.duration ? `${Math.round(generation.duration)}s` : null,
    // 「p」说的是短边：竖屏片子的高是长边。
    generation.height
      ? `${Math.min(generation.width || generation.height, generation.height)}p`
      : null,
  ].filter((part): part is string => Boolean(part))

  /**
   * ⚠ 舞台有确定高度时（`fillStage`）框按舞台剩下的地方、按片子比例放到最大
   * （与图片同一个 `studio-fit-box`），播放器撑满框、片子 contain。以前这里一律
   * `fit="contain"`，片子按**视口** 72vh 封顶 —— 比视口矮的舞台里 960×960 被画成
   * 585 高塞进 411 高的 overflow-hidden 框，上下各切一截、底部控件一起被切没
   * （2026-11-17 真机）。
   */
  const videoFrame = (
    <div
      className={cn(
        'relative overflow-hidden rounded-2xl border bg-muted/10 p-2 transition-colors duration-base ease-linear',
        edgeBusy ? 'border-transparent' : 'border-border/60',
        fillStage && 'studio-fit-box',
      )}
      style={fillStage ? fitRatioStyle(imageRatio) : undefined}
    >
      <VideoPlayer
        src={generation.url ?? ''}
        poster={generation.thumbnailUrl ?? undefined}
        className="rounded-xl"
        fit={fillStage ? 'box' : 'contain'}
      />
      {videoBadgeParts.length > 0 && !showGeneratingOverlay ? (
        <span
          data-testid="studio-video-result-badge"
          // ⚠ `right-4` + `w-fit` + `truncate` 一起给：型号名可以很长，而 9:16 的
          //    播放器只有 200 出头的宽 —— 不封边它会横着捅出画面。
          className="pointer-events-none absolute inset-x-4 top-4 w-fit max-w-full truncate rounded-full bg-background/85 px-2.5 py-1 font-mono text-2xs tabular-nums text-foreground shadow-media-action backdrop-blur-sm"
        >
          {videoBadgeParts.join(' · ')}
        </span>
      ) : null}

      {renderGeneratingOverlay('2xl')}
    </div>
  )
  const videoContainer = fillStage ? (
    <div className="studio-fit-area flex min-h-0 flex-1 items-center justify-center">
      {videoFrame}
    </div>
  ) : (
    videoFrame
  )

  const isAudio = generation.outputType === 'AUDIO'
  const isVideo = generation.outputType === 'VIDEO'
  const canFinishKling =
    isVideo &&
    canFinishKlingDraft(
      generation.klingDraftExpiresAt ??
        readKlingDraft(generation.snapshot)?.expiresAt,
    )
  const canRefineH3 =
    isVideo &&
    typeof onFinishVideo === 'function' &&
    isH3Pass1Refinable(
      generation.h3Latents ?? readH3LatentsFromSnapshot(generation.snapshot),
    )
  const previewContent = isAudio
    ? audioContainer
    : isVideo
      ? videoContainer
      : imageContainer

  // ── Tool actions renderer ──────────────────────────────────────────
  const renderTools = (variant: 'icon' | 'grid') => (
    <>
      <CanvasToolButton
        icon={Download}
        label={t('toolDownload')}
        onClick={handleDownload}
        variant={variant}
      />
      {/* SVG 作品才有：画成 PNG 存成新作品，原件不动（弹窗是全站那一个）。 */}
      {isSvgResult && generation.url ? (
        <CanvasToolButton
          icon={ImageIcon}
          label={tSvg('action')}
          onClick={() =>
            void requestSvgToPng({
              url: generation.url,
              id: generation.id,
              mode: 'convert',
            })
          }
          variant={variant}
        />
      ) : null}
      <CanvasToolButton
        icon={Maximize2}
        label={t('toolViewOriginal')}
        onClick={() => {
          const image = stageImageRef.current
          setDetailOrigin(
            variant === 'icon' && image
              ? toMediaTransitionOrigin(image.getBoundingClientRect())
              : null,
          )
          setDetailOpen(true)
        }}
        variant={variant}
      />
      {(canRefineH3 || canFinishKling) && onFinishVideo ? (
        <CanvasToolButton
          icon={Sparkles}
          label={t(canFinishKling ? 'toolFinishKling' : 'toolRefineH3')}
          onClick={() => onFinishVideo(generation)}
          variant={variant}
        />
      ) : null}
      {onRemix && generation && (
        <CanvasToolButton
          icon={RotateCcw}
          label={remixPending ? t('remixLoading') : t('toolRemix')}
          onClick={() => onRemix(generation)}
          busy={remixPending}
          variant={variant}
        />
      )}
      {onEdit && generation && generation.outputType === 'IMAGE' && (
        <CanvasToolButton
          icon={PenTool}
          label={t('toolEdit')}
          onClick={() => onEdit(generation)}
          variant={variant}
        />
      )}
      {/* §3.0b 第 4 条「引用对象扩展到生成图」：点一下把这张图挂进助手输入区。
          ⚠ 只给 IMAGE —— 视频/音频的像素级引用要另一条能力（且 vision 借路只
          吃图），在这里放一个点了会失败的按钮比没有更糟。 */}
      {generation && generation.outputType === 'IMAGE' && generation.url ? (
        <CanvasToolButton
          icon={Bot}
          label={t('toolAskAssistant')}
          onClick={() => askAssistantAboutImage(generation)}
          variant={variant}
        />
      ) : null}
      {/* 音频不再存成提示词模板（pages/prompts.md，owner 2026-09-28）。 */}
      {onSaveRecipe && generation && generation.outputType !== 'AUDIO' && (
        <CanvasToolButton
          icon={BookmarkPlus}
          label={t('toolSaveRecipe')}
          onClick={() => onSaveRecipe(generation)}
          variant={variant}
        />
      )}
      {canUseAsReference && (
        <CanvasToolButton
          icon={ImagePlus}
          label={t('useAsReference')}
          onClick={() => {
            const image = stageImageRef.current
            const prompt = document.getElementById('studio-prompt')
            if (variant === 'icon' && image && prompt)
              flyImageToComposer(image, prompt, generation.url)
            onUseAsReference?.(generation.url)
          }}
          variant={variant}
        />
      )}
      {/* Phase 1B: Lock-seed surfaces only on image generations that
          actually have a non-random seed to copy. Hidden on
          video/audio (those modes don't share AdvancedParams.seed
          semantics) and on legacy generations missing the seed. */}
      {generation &&
      generation.outputType === 'IMAGE' &&
      lockableSeed !== null ? (
        <CanvasToolButton
          icon={Pin}
          label={t('toolLockSeed')}
          onClick={handleLockSeed}
          variant={variant}
        />
      ) : null}
    </>
  )

  // ── Mobile layout: full-width media + peek row + meta + drawer ────
  if (isMobile) {
    /**
     * 动作行的格子 —— **图上标下、等宽、永不换行**。
     *
     * ⚠ 之前是「图标 + 长文案挤一行」，「查看原图」「AI 编辑」在 375 上各折成
     * 两行，于是这一行的格子高度参差不齐。移动端用短标签（原图 / 编辑），且
     * `whitespace-nowrap` + `basis-0` 保证等宽 —— 折行不是被容忍的降级，它会让
     * 整行读起来像坏掉了。
     * ⛔ 视频没有「编辑」也没有「用作参考」（后者本来就只在抽屉里、且 IMAGE 限定）。
     */
    const peekActions = [
      {
        key: 'download',
        icon: Download,
        label: tMobile('actionDownload'),
        onClick: handleDownload,
      },
      {
        key: 'original',
        icon: Maximize2,
        label: tMobile('actionOriginal'),
        onClick: () => setDetailOpen(true),
      },
      ...((canRefineH3 || canFinishKling) && onFinishVideo
        ? [
            {
              key: 'finishVideo',
              icon: Sparkles,
              label: t(canFinishKling ? 'toolFinishKling' : 'toolRefineH3'),
              onClick: () => onFinishVideo(generation),
            },
          ]
        : []),
      ...(onRemix
        ? [
            {
              key: 'remix',
              icon: RotateCcw,
              label: remixPending ? t('remixLoading') : tMobile('actionRemix'),
              onClick: () => {
                if (!remixPending) onRemix(generation)
              },
            },
          ]
        : []),
      ...(onEdit && generation.outputType === 'IMAGE'
        ? [
            {
              key: 'edit',
              icon: PenTool,
              label: tMobile('actionEdit'),
              onClick: () => onEdit(generation),
            },
          ]
        : []),
      {
        key: 'more',
        icon: MoreHorizontal,
        label: tMobile('actionMore'),
        onClick: () => setToolDrawerOpen(true),
      },
    ]

    /**
     * mono 元信息行 —— **只印这条记录上真有的字段**。
     *
     * ⛔ 「用时」与「费用」不在 `GenerationRecord` 上（前者从没落库，后者扣费在
     * 服务端的 credit policy 里），所以这里不印 —— 编一个数比不印更糟。
     */
    const metaParts = [
      lockableSeed !== null ? `seed ${lockableSeed}` : null,
      generation.width && generation.height
        ? `${generation.width}×${generation.height}`
        : null,
      generation.duration ? `${Math.round(generation.duration)}s` : null,
    ].filter((part): part is string => Boolean(part))

    /**
     * 图撑满舞台（`fillStage`）时动作键竖排在图右边（手机稿 v10，owner 2026-10-09 / 10-15
     * 「看图片作为重点」）：下载 · 编辑 · 当参考 · 原图 · 更多，图不再被下面一排键挤矮。
     * 「当参考」与 PC 同一个飞入（图飞进输入框）。
     */
    const sideActions = [
      peekActions[0],
      ...peekActions.filter((action) => action.key === 'edit'),
      ...(canUseAsReference
        ? [
            {
              key: 'reference',
              icon: ImagePlus,
              label: tMobile('actionReference'),
              onClick: () => {
                const image = stageImageRef.current
                const prompt = document.getElementById(
                  STUDIO_PROMPT_SCROLL_ANCHOR_ID,
                )
                if (image && prompt)
                  flyImageToComposer(image, prompt, generation.url)
                onUseAsReference?.(generation.url)
              },
            },
          ]
        : []),
      ...peekActions.filter(
        (action) => action.key === 'original' || action.key === 'more',
      ),
    ]

    return (
      <>
        {/* 两种摆法都挂 `data-stage-generation-id`：手机上助手那一行「已出图」也要定位得到（11-18）。 */}
        {fillStage ? (
          <div
            data-stage-generation-id={generation.id}
            className="flex min-h-0 flex-1 gap-2"
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              {searchRail}
              {previewContent}
            </div>
            {!isGenerating ? (
              <div
                data-testid="studio-mobile-action-column"
                className="flex shrink-0 flex-col justify-end gap-2"
              >
                {sideActions.map(({ key, icon: Icon, label, onClick }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={onClick}
                    className="flex w-12 flex-col items-center gap-0.5 text-2xs whitespace-nowrap text-muted-foreground"
                  >
                    <span className="grid size-11 place-items-center rounded-full border border-border/60 bg-card text-foreground transition-transform duration-spring-press ease-spring-press active:scale-96 motion-reduce:transition-none">
                      <Icon className="size-4.5" aria-hidden />
                    </span>
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div data-stage-generation-id={generation.id} className="space-y-2">
            {searchRail}
            {previewContent}

            {/* Peek action row — always visible */}
            {!isGenerating && (
              <>
                <div
                  data-testid="studio-mobile-action-row"
                  className="flex items-stretch gap-1"
                >
                  {peekActions.map(({ key, icon: Icon, label, onClick }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={onClick}
                      className="flex min-h-11 flex-1 basis-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-border/40 bg-background/80 px-1 py-1.5 text-2xs whitespace-nowrap transition-colors active:scale-95"
                    >
                      <Icon className="size-4 shrink-0" />
                      {label}
                    </button>
                  ))}
                </div>
                {metaParts.length > 0 ? (
                  <p
                    data-testid="studio-mobile-result-meta"
                    className="truncate font-mono text-2xs tabular-nums text-muted-foreground"
                  >
                    {metaParts.join(' · ')}
                  </p>
                ) : null}
              </>
            )}
          </div>
        )}

        {/* Tool drawer — swipe up for full tools */}
        <Drawer open={toolDrawerOpen} onOpenChange={setToolDrawerOpen}>
          <DrawerContent
            className="max-h-[70vh]"
            style={{
              maxHeight:
                'min(70vh, calc(100svh - var(--keyboard-inset, 0px) - 0.75rem))',
            }}
          >
            <DrawerHeader>
              <DrawerTitle className="text-md font-semibold">
                {t('toolDrawerTitle')}
              </DrawerTitle>
            </DrawerHeader>
            <div className="grid grid-cols-4 gap-3 px-4 pb-6">
              {renderTools('grid')}
            </div>
          </DrawerContent>
        </Drawer>

        <ImageDetailModal
          generation={generation}
          open={detailOpen}
          onOpenChange={setDetailOpen}
          showVisibility
        />
      </>
    )
  }

  // ── Desktop layout: image + right tool column ─────────────────────
  return (
    <>
      <div
        // 助手对话里那一行「已出图，在右边」点一下定位到这里（`locateStudioStageGeneration`）。
        data-stage-generation-id={generation.id}
        className={cn('flex gap-3', fillStage && 'min-h-0 flex-1')}
      >
        <div
          className={cn('min-w-0 flex-1', fillStage && 'flex min-h-0 flex-col')}
        >
          {previewContent}
        </div>

        {/* Right: tool buttons column */}
        <div className="shrink-0 flex flex-col gap-1.5">
          {renderTools('icon')}
        </div>
      </div>

      <ImageDetailModal
        generation={generation}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        showVisibility
        transitionOrigin={detailOrigin}
      />
    </>
  )
})

// ── Canvas Tool Button ──────────────────────────────────────────────

function CanvasToolButton({
  icon: Icon,
  label,
  onClick,
  disabled: disabledProp,
  busy = false,
  variant = 'icon',
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  onClick?: () => void
  disabled?: boolean
  /** 点下去之后在等：图标换成转圈、禁用，读屏报忙。 */
  busy?: boolean
  variant?: 'icon' | 'grid'
}) {
  const disabled = disabledProp || busy
  if (variant === 'grid') {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-busy={busy || undefined}
        className={cn(
          'flex flex-col items-center gap-1.5 rounded-xl border border-border/40 bg-background/80 px-2 py-3 transition-all',
          busy
            ? 'cursor-progress'
            : disabled
              ? 'opacity-40 cursor-not-allowed'
              : 'active:scale-95',
        )}
      >
        {busy ? <Spinner size="lg" aria-hidden /> : <Icon className="size-5" />}
        <span className="text-2xs leading-tight">{label}</span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy || undefined}
      className={cn(
        'group/btn relative flex size-9 items-center justify-center rounded-lg border border-border/40 bg-background/80 transition-all',
        busy
          ? 'cursor-progress'
          : disabled
            ? 'opacity-40 cursor-not-allowed'
            : 'hover:border-primary/30 hover:tint-hover hover:text-primary active:scale-95',
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {busy ? <Spinner size="md" aria-hidden /> : <Icon className="size-4" />}
      {/* Tooltip */}
      <span className="pointer-events-none absolute right-full mr-2 whitespace-nowrap rounded-md bg-foreground/90 px-2 py-1 text-2xs text-background opacity-0 transition-opacity group-hover/btn:opacity-100">
        {label}
      </span>
    </button>
  )
}
