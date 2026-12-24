'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { usePathname } from 'next/navigation'
import { motion, useTransform } from 'motion/react'
import { useFormatter, useTranslations } from 'next-intl'

import { DURATION_MS } from '@/constants/motion'
import { getProviderLabel } from '@/constants/providers'
import type { StudioKeepChangeDimension } from '@/constants/studio'
import { STUDIO_OPERATOR_WORKBENCH_COLUMN_ANCHOR } from '@/constants/studio-assistant-operator'
import { hasNewRunItem } from '@/lib/studio-run-submission'
import { gateNonRasterInput } from '@/lib/svg-to-png-request'
import { cn } from '@/lib/utils'
import {
  StudioCanvas,
  StudioWorkbenchLayout,
  StudioPromptArea,
  StudioCommandPalette,
} from '@/features/studio/components'
import { StudioDockPanelArea } from '@/features/studio/components/StudioDockPanelArea'
import { StudioMobileComposer } from '@/features/studio/components/StudioMobileComposer'
import {
  StudioTagsStage,
  StudioTagsWorkbench,
  type TagWorkbenchPanel,
} from '@/features/studio/components/tags/StudioTagsWorkbench'
import { StudioTagsComposer } from '@/features/studio/components/tags/StudioTagsComposer'
import { StudioTemplatesPanel } from '@/features/studio/components/templates/StudioTemplatesPanel'
import { StudioCardsStagePanel } from '@/features/studio/components/StudioCardsStagePanel'
import {
  StudioArrivalPendingNote,
  StudioTemplateUndoToast,
} from '@/features/studio/components/templates/StudioTemplateUndoToast'
import {
  StudioStageSwap,
  useStageSwap,
} from '@/components/business/studio-shared/chrome/StudioStageSwap'
import { StudioImageEditWorkspace } from '@/components/business/studio-shared/editor/StudioImageEditWorkspace'
import type { StudioImageEditTarget } from '@/components/business/studio-shared/editor/StudioImageEditStage'
import { StudioOperatorBenchDock } from '@/features/assistant'
import { StudioKeepChangePanel } from '@/features/studio/components/image/StudioKeepChangePanel'

import {
  useStudioData,
  useStudioForm,
  useStudioGen,
} from '@/contexts/studio-context'
import { StudioOperatorHostProvider } from '@/contexts/studio-operator-host'
import { useIsMobile } from '@/hooks/use-mobile'
import { useStudioModeModelOptions } from '@/features/studio/hooks/use-studio-mode-model-options'
import { useStudioTemplateApply } from '@/features/studio/hooks/use-studio-template-apply'
import { useStudioArrival } from '@/features/studio/hooks/use-studio-arrival'
import { useStudioOperatorYield } from '@/features/assistant/hooks'
import { useStudioWorkbenchOperatorHost } from '@/features/assistant/hooks'
import { useStudioReplayFromUrl } from '@/features/studio/hooks/use-studio-replay-from-url'
import {
  buildStudioDraft,
  useStudioDraft,
  type StudioDraft,
} from '@/hooks/use-studio-draft'

/**
 * StudioWorkspaceUI — the workspace's visual + non-mode-sync logic, lifted
 * out of the page level so the layout in (workspace)/layout.tsx can mount
 * it once and keep it mounted while the user flicks between
 * /studio/image and /studio/video.
 *
 * The mode-sync side effect (dispatching SET_SELECTED_WORKFLOW_ID when the
 * route mode changes) lives in StudioModeSync — pages emit it; this
 * component never sees the prop.
 */
/** 舞台上能换上来的面板：标签台那几块 + 自然语言图片台的「角色」。 */
type StagePanel = TagWorkbenchPanel | 'cards'

export function StudioWorkspaceUI() {
  const t = useTranslations('StudioPage')
  const tKeepChange = useTranslations('StudioKeepChangePanel')
  const format = useFormatter()
  const { state, dispatch } = useStudioForm()
  const { imageUpload, characters } = useStudioData()
  const { isGenerating, activeRun } = useStudioGen()
  const [editTarget, setEditTarget] = useState<StudioImageEditTarget | null>(
    null,
  )
  const [editOpen, setEditOpen] = useState(false)
  const [editSessionId, setEditSessionId] = useState(0)
  const [editRunning, setEditRunning] = useState(false)
  // 进出改图与舞台上别的面板同一套换场：先走一个、再来一个。`isEditing` = 此刻画着的是改图。
  const editSwap = useStageSwap(
    state.outputType === 'image' && editOpen ? 'edit' : null,
  )
  const isEditing = editSwap.shownKey !== null
  /**
   * 操作员在**工作台**这个宿主上的那一份（P4-C）。面板的外壳（`StudioOperatorDock`）
   * 与撤销链从 P4-C 起都读它，因此那颗外壳变成了页面无关的东西 —— 同一个 Dock
   * 也挂在 LoRA 装配台上（那条路由没有 `<StudioProvider>`）。
   */
  const workbenchOperatorHost = useStudioWorkbenchOperatorHost({
    generationEnabled: !isEditing,
  })
  /**
   * 移动端画布优先形态（owner 2026-09-03 拍板方向 A，需求卡
   * `docs/references/pages/studio-image-mobile-request.md` +
   * `studio-video-mobile-request.md`）：`<768`（`useIsMobile`）且**图片 / 视频档**时参数栏整颗
   * 不渲染，参数收进底部固定 composer 的 chip 行。
   *
   * ⚠ 二选一而不是 CSS 隐藏 —— `StudioPromptArea` 与 `StudioMobileComposer` 各自
   * 调 `useStudioGenerateAction`，同时挂载会让 `REQUEST_GENERATE` 发两遍请求。
   */
  const isMobile = useIsMobile()
  const useMobileComposer =
    isMobile && (state.outputType === 'image' || state.outputType === 'video')
  /**
   * 标签台（D10 ⑤）—— **同一个壳**：结果区 / 参考轨 / 助手 / 任务条一个字都不换，
   * 左侧集中标签与参数，右侧按需展开资料和构图。方言由路由说了算（`StudioModeSync`），
   * ⛔ 不由选中的模型反推。
   */
  const isTagsWorkbench =
    state.outputType === 'image' && state.promptDialect === 'tags'
  /**
   * 桌面图片（自然语言与标签）与视频台：助手展开时工作台让位（不覆盖，不点外收起）。
   */
  const isDesktopYieldWorkbench =
    !useMobileComposer &&
    (state.outputType === 'image' || state.outputType === 'video')
  /**
   * 自然语言图片台与视频台走「上画下条」（`layout="bottom"`）；
   * 标签台桌面走方向 1「左编右画」满高双栏（`layout="columns"`，owner 2026-11-27 确认），
   * 仅进入改图态时回到 `bottom`。
   */
  const isBottomComposer =
    isDesktopYieldWorkbench && (!isTagsWorkbench || isEditing)
  /**
   * 图片 / 视频台桌面的助手是**让位**不是覆盖（owner 2026-09-26）：面板外面就是工作台，
   * 点参数、改标签都是正常操作 —— 与画布同一档，⛔ 点外面不收。收起走头部收起键、
   * 头像与 Esc。面板排成工作台旁边的一列（布局 A「分栏并排」）：上下与舞台 /
   * 输入框对齐，头像留在右上那一行里。
   */
  const operatorHost = useMemo(
    () =>
      isDesktopYieldWorkbench
        ? {
            ...workbenchOperatorHost,
            collapseOnOutsidePointer: false,
            anchor: STUDIO_OPERATOR_WORKBENCH_COLUMN_ANCHOR,
          }
        : workbenchOperatorHost,
    [isDesktopYieldWorkbench, workbenchOperatorHost],
  )
  /**
   * 舞台上开着哪块面板：模板（每一台都有 —— 图片两台与视频，桌面与手机，模板 C
   * 第二片）· 查资料 / 构图（只有标签台）· 角色（只有桌面自然语言图片台，10-25 用户定；
   * 手机在「＋」抽屉里）。换档（图片 ↔ 视频）全收；换台时只留模板。
   */
  const [stagePanel, setStagePanel] = useState<StagePanel | null>(null)
  /** 标签台只认它自己那几块。 */
  const tagsPanel = stagePanel === 'cards' ? null : stagePanel
  const openEdit = useCallback(
    (target?: StudioImageEditTarget) => {
      if (target) {
        setEditTarget(target)
        setEditSessionId((id) => id + 1)
      }
      setStagePanel(null)
      dispatch({ type: 'CLOSE_ALL_PANELS' })
      setEditOpen(true)
    },
    [dispatch],
  )
  const beginEdit = useCallback(
    (target?: StudioImageEditTarget) => {
      if (isGenerating || editRunning) return
      // 改图只吃静态位图（改图入口全从这里过）：SVG 先转 PNG、GIF 先取首帧，
      // 拿转好的那张进编辑。
      if (
        target &&
        gateNonRasterInput(
          { url: target.url, id: target.generationId },
          (png) => openEdit({ url: png.url, generationId: png.id }),
        )
      )
        return
      openEdit(target)
    },
    [editRunning, isGenerating, openEdit],
  )
  const exitEdit = useCallback(() => {
    if (!editRunning) setEditOpen(false)
  }, [editRunning])
  const changeEditSource = useCallback(() => {
    if (!editRunning) setEditTarget(null)
  }, [editRunning])
  const handleEditRunState = useCallback(
    (phase: 'running' | 'success' | 'error') => {
      setEditRunning(phase === 'running')
    },
    [],
  )
  const [stagePanelOutputType, setStagePanelOutputType] = useState(
    state.outputType,
  )
  if (stagePanelOutputType !== state.outputType) {
    setStagePanelOutputType(state.outputType)
    setStagePanel(null)
  } else if (
    stagePanel &&
    stagePanel !== 'templates' &&
    isTagsWorkbench === (stagePanel === 'cards')
  )
    setStagePanel(null)
  /**
   * 一提交舞台就回到结果（11-17 标签台真机：停在构图 / 模板 / 查资料面板上点发送，
   * 进度卡与结果藏在面板后面，只有助手对话里看得见）。判据是「`activeRun` 里多了
   * 一条没见过的」—— 出图键、助手出图、视频排队走的都是同一条 `generate`，所以
   * ⛔ 不在每一颗发送键上各关一次。
   */
  const [stagePanelRun, setStagePanelRun] = useState(activeRun)
  if (stagePanelRun !== activeRun) {
    setStagePanelRun(activeRun)
    if (stagePanel && hasNewRunItem(stagePanelRun, activeRun))
      setStagePanel(null)
  }
  /**
   * 模板 C（owner 2026-09-26）：模板在舞台上打开；点一张直接套用、回到结果，
   * 输入框正上方给 5 秒「撤销」。套用与撤销住在这里 —— 面板和那句撤销是两处，
   * 得是同一份快照。
   */
  const { modelOptions: modeModelOptions, selectedModel: modeModel } =
    useStudioModeModelOptions()
  const templateApply = useStudioTemplateApply(modeModelOptions)
  /** 模板 / 角色都在舞台出图那块打开（10-25 用户定：桌面也一样，⛔ 跳去库），收起回到结果。 */
  const closeStagePanel = useCallback(() => setStagePanel(null), [])
  // 「挂到」默认 = 正在编辑的那一位（没选就第一位）从「我的角色」拷进来的那套造型。
  const cast = state.advancedParams.novelAiLayout?.characters ?? []
  const castOrigin = (
    cast[state.activeTagCharacterIndex ?? -1] ??
    cast.find((character) => character.origin)
  )?.origin
  const templateDefaultLink = castOrigin
    ? { cardId: castOrigin.cardId, lookId: castOrigin.lookId }
    : null
  const templatesPanel = (
    <StudioTemplatesPanel
      // 手机（<768）走画板「模板 C · 手机」那一版：‹ 标题 ＋、搜索独占一行。
      variant={isMobile ? 'phone' : 'stage'}
      // 提示词在舞台下面的只有底部输入框两种（桌面图片台 · 手机图片 / 视频）。
      promptBelow={isMobile && (isBottomComposer || useMobileComposer)}
      dialect={state.outputType === 'image' ? state.promptDialect : 'natural'}
      save={{
        outputType: templateApply.templates.currentTemplateOutputType,
        prompt: templateApply.templates.currentTemplatePrompt,
        params: templateApply.templates.currentTemplateParams,
        modelId: modeModel?.modelId,
        provider: modeModel
          ? getProviderLabel(modeModel.providerConfig)
          : undefined,
        defaultLink: templateDefaultLink,
      }}
      onApply={(recipe) => {
        templateApply.apply(recipe)
        closeStagePanel()
      }}
      onOverlayStyle={
        state.outputType === 'image' && state.promptDialect === 'tags'
          ? (recipe) => {
              templateApply.overlayStyle(recipe)
              closeStagePanel()
            }
          : undefined
      }
      onClose={closeStagePanel}
    />
  )
  const toggleStagePanel = useCallback(
    (panel: StagePanel) =>
      setStagePanel((current) => (current === panel ? null : panel)),
    [],
  )
  /** 撤销那一下输入框里的内容从 40% 淡回来 —— 看得出「换回去了」。 */
  const [composerRestoring, setComposerRestoring] = useState(false)
  useEffect(() => {
    if (!composerRestoring) return
    const timer = window.setTimeout(
      () => setComposerRestoring(false),
      DURATION_MS.base,
    )
    return () => window.clearTimeout(timer)
  }, [composerRestoring])
  const templatesControl = {
    open: stagePanel === 'templates',
    onToggle: () => toggleStagePanel('templates'),
    restoring: composerRestoring,
  }
  const characterCardsControl = {
    open: stagePanel === 'cards',
    onToggle: () => toggleStagePanel('cards'),
  }
  /**
   * 「已套用 · 撤销」挂在哪：有底部输入框 / 底栏的挂在它上沿（`above`）；桌面标签台
   * 是左右两栏、没有底部输入框，浮在舞台底部（`inside`）。
   */
  const undoToast = (anchor: 'above' | 'inside') =>
    arriving ? (
      // 配方还在路上：同一个位置先写「正在取回…」，套上后原地换成撤销条。
      <StudioArrivalPendingNote kind={arriving} anchor={anchor} />
    ) : templateApply.appliedName !== null ? (
      <StudioTemplateUndoToast
        key={templateApply.appliedId}
        anchor={anchor}
        name={templateApply.appliedName}
        message={templateApply.appliedMessage}
        onUndo={() => {
          templateApply.undo()
          setComposerRestoring(true)
        }}
        onDismiss={templateApply.dismiss}
      />
    ) : null
  /**
   * 助手展开时工作台让位（owner 2026-09-26）：`studioOperatorYield` 由 Dock 按
   * 形状第二拍的弹簧驱动，这里只把它绑到地台的右内边距。
   * ⚠ 恒绑同一个 motion 值、按布局在变换里取值 —— ⛔ 不在 style 上把它换成
   *   `undefined`：motion 的 style 从 motion 值换成静态值时不解绑（同 Dock 那条）。
   */
  const operatorYield = useStudioOperatorYield()
  const groundPaddingRight = useTransform(operatorYield, (reserve) =>
    isDesktopYieldWorkbench && reserve > 0
      ? `max(var(--workbench-pad), ${reserve}px)`
      : 'var(--workbench-pad)',
  )
  /**
   * 工具行那颗「改图」（owner 11-04：⛔ 台顶「自然语言 · 标签 · 编辑」切换条——标签台
   * 在左栏单列一格，改图进工具行）。不带图进去 = 先挑一张。
   */
  const beginEditFromTool = useCallback(() => beginEdit(), [beginEdit])

  const { isLoaded, userId } = useAuth()
  const pathname = usePathname()
  const {
    activeCardIds,
    imagePicks,
    lookIds,
    novelAiPreciseReference,
    setActiveCardIds,
    setImagePicks,
    setLookId,
    setNovelAiPreciseReference,
  } = characters
  const draft = useMemo<StudioDraft>(
    () =>
      buildStudioDraft(
        state,
        imageUpload.referenceEntries.map((entry) => entry.url),
        { activeCardIds, imagePicks, lookIds, novelAiPreciseReference },
      ),
    [
      state,
      imageUpload.referenceEntries,
      activeCardIds,
      imagePicks,
      lookIds,
      novelAiPreciseReference,
    ],
  )
  /**
   * 角色只在这份工作台**刚挂上**的那一次随草稿回来：角色是三台共用的一份选择，
   * 台与台之间切换时（同一份 Provider 还在）不能拿另一台的旧草稿把它拨回去。
   */
  const charactersRestored = useRef(false)
  const restoreDraft = useCallback(
    (saved: StudioDraft, applyTransfer: boolean) => {
      const {
        referenceImages,
        characters: savedCharacters,
        ...formDraft
      } = saved
      imageUpload.clearAllImages()
      referenceImages.forEach((url) => imageUpload.addReferenceImage(url))
      dispatch({
        type: 'RESTORE_WORKSPACE_DRAFT',
        payload: { draft: formDraft, applyTransfer },
      })
      if (charactersRestored.current) return
      charactersRestored.current = true
      if (!savedCharacters?.activeCardIds.length) return
      setActiveCardIds(savedCharacters.activeCardIds)
      for (const [cardId, lookId] of Object.entries(savedCharacters.lookIds)) {
        setLookId(cardId, lookId)
      }
      // 挑的图排在造型之后：换造型会清掉那一位挑的图。
      for (const [cardId, picks] of Object.entries(
        savedCharacters.imagePicks,
      )) {
        if (picks.length) setImagePicks(cardId, picks)
      }
      setNovelAiPreciseReference(savedCharacters.novelAiPreciseReference)
    },
    [
      imageUpload,
      dispatch,
      setActiveCardIds,
      setImagePicks,
      setLookId,
      setNovelAiPreciseReference,
    ],
  )
  /** 这一台的状态已经和地址对上（方言 / 出图类型由路由同步，第一帧可能还是上一台的）。 */
  const benchReady =
    isLoaded &&
    (state.outputType === 'video'
      ? pathname.endsWith('/studio/video')
      : state.outputType === 'image' &&
        pathname.endsWith(
          state.promptDialect === 'tags'
            ? '/studio/image/tags'
            : '/studio/image',
        ))
  useStudioDraft({
    userId: isLoaded ? userId : null,
    workspace:
      state.outputType === 'video'
        ? 'video'
        : state.promptDialect === 'tags'
          ? 'image-tags'
          : 'image-natural',
    enabled: benchReady,
    draft,
    onRestore: restoreDraft,
  })

  // 「做同款 / 使用模板」带着 `?remix=` / `?template=` 过来：等草稿回灌完再套，
  // 否则草稿会把刚套上的盖回去。等的这几秒输入区不可编辑（`busy`）+「正在取回…」。
  const { arriving } = useStudioArrival({
    ready: benchReady,
    modelOptions: modeModelOptions,
    applyTemplate: templateApply.apply,
    applyRemix: templateApply.applyRemix,
  })

  // Phase 1C: hydrate prompt / seed / negativePrompt / aspectRatio from
  // the URL on mount when the user arrived via "Use this image" replay.
  // LoRA `?style=` URL params are handled separately inside
  // `useActiveLoraStack`; together the two cover the full replay path.
  useStudioReplayFromUrl()

  // Close any panels left open from the previous session — the
  // reducer's initialState keeps panels closed, but a stale tab restore
  // (or hot-reload in dev) can resurrect an open panel and pop a Dialog
  // the moment the user lands on /studio/{image,video}.
  useEffect(() => {
    dispatch({ type: 'CLOSE_ALL_PANELS' })
  }, [dispatch])

  /**
   * 「保留与改变」的提交：勾的维度写成用户那种语言的一两行，接在提示词后面。
   * 标签台的词都是英文标签（那几家模型读不了别的），那一台照标签写。
   */
  const handleKeepChangeSubmit = useCallback(
    (
      keep: StudioKeepChangeDimension[],
      change: StudioKeepChangeDimension[],
      freeText: string,
    ) => {
      const asTags = state.promptDialect === 'tags'
      const line = (
        key: 'keepLine' | 'changeLine',
        dimensions: StudioKeepChangeDimension[],
      ) =>
        dimensions.length > 0
          ? tKeepChange(key, {
              items: format.list(dimensions.map((item) => tKeepChange(item))),
            })
          : ''
      const note = asTags
        ? [
            ...keep.map((item) => `keep ${item}`),
            ...change.map((item) => `change ${item}`),
          ]
        : [line('keepLine', keep), line('changeLine', change)]

      dispatch({
        type: 'SET_PROMPT',
        payload: [state.prompt.trim(), ...note, freeText]
          .filter(Boolean)
          .join(asTags ? ', ' : '\n'),
      })
      dispatch({ type: 'CLOSE_PANEL', payload: 'keepChange' })
      dispatch({ type: 'REQUEST_GENERATE' })
    },
    [dispatch, format, state.prompt, state.promptDialect, tKeepChange],
  )

  return (
    /**
     * 操作员的**宿主**（P4-C）—— 面板从这里读表单、往这里落笔。
     *
     * ⚠ 必须包住 `StudioPromptArea`（参数栏里的归属标记 ✦ 与就地确认条走的是
     * 同一份上下文）和 `StudioOperatorDock` 两者 —— 只包 dock 的话，✦ 那一侧会在
     * 运行时抛「must be used within provider」。
     */
    <StudioOperatorHostProvider host={operatorHost}>
      <a
        href="#studio-prompt"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-100 focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-2sm focus:font-semibold focus:text-primary-foreground focus:shadow-pop"
      >
        {t('skipToPrompt')}
      </a>

      <div
        role="tabpanel"
        id={`studio-panel-${state.outputType}`}
        aria-labelledby={`studio-tab-${state.outputType}`}
        className="flex"
      >
        {/*
         * Unified canvas-centric layout for image / video. The
         * inline gallery strip was removed in Phase 5.5d — users now
         * reach their archive through the Image chip popover's "Select
         * asset" path, which is also where reference images are picked.
         * Projects + API key management used to live in a Studio-local
         * sidebar but that sidebar had no trigger after the Phase 3.1
         * toggle removal — Projects moved to /assets and API keys to
         * the sidebar's Card section (single source of truth, no
         * duplicate entry in the top bar), so the workspace now renders
         * inside the (main) layout's SidebarProvider directly.
         *
         * The assistant remains a DOM sibling of the canvas column, but its
         * desktop shell is a fixed overlay so opening it never subtracts
         * width from the work surface.
         */}
        {/* ⚠ `contain-inline-size`：工作台的宽度**只听外面的**（owner 2026-09-26
            「我认为固定比较好」）。里面一段不带空格的长字、一颗整句变成的标签，
            它们的最小内容宽度会沿 flex 链一路往上传，把整个工作台撑到助手底下、
            撑出视口 —— 在地台这一层截断，里面的东西只能在自己格子里折行。 */}
        <motion.div
          // 桌面那几台（图片 / 标签 / 视频）直接落在白板上，⛔ 灰地台
          // （ui-spec §1 板里不再套卡，与 LoRA 台同一副）；手机不动。
          className={cn(
            'studio-layout-v2 workbench-ground min-w-0 flex-1 contain-inline-size',
            isDesktopYieldWorkbench && 'bg-transparent',
          )}
          style={{ paddingRight: groundPaddingRight }}
        >
          {/* 三个模态共用一套外壳（切片 A，owner 2026-08-23）。此前只有图片走
              横向工作台，视频 / 音频还留在「纵向 canvas + 底部丸」那条路上；
              那条路连同 `StudioFlowLayout` / `StudioBottomDock` /
              `StudioToolbarPanels` / `StudioToolbar` 已整条退役，不留兼容层。
              栏位差异归 `StudioPromptArea` 自己按 outputType 分。 */}
          <StudioImageEditWorkspace
            active={isEditing}
            motionClass={editSwap.panelClass}
            target={state.outputType === 'image' ? editTarget : null}
            sessionId={editSessionId}
            onSelect={beginEdit}
            onTargetChange={setEditTarget}
            onBack={exitEdit}
            onChangeSource={changeEditSource}
            onRunStateChange={handleEditRunState}
            references={imageUpload.referenceEntries}
          >
            {({
              stage: editStage,
              params: editParams,
              composer: editComposer,
            }) => (
              <StudioTagsWorkbench
                panel={tagsPanel}
                onPanelChange={setStagePanel}
                templates={templatesPanel}
                templatesRestoring={composerRestoring}
                overlay={undoToast('above')}
                onEditImage={beginEdit}
                onEditFromTool={beginEditFromTool}
                stageClassName={editSwap.resultsClass}
              >
                {({ stage: tagsStage, composer: tagsComposer }) => (
                  <StudioWorkbenchLayout
                    layout={isBottomComposer ? 'bottom' : 'columns'}
                    params={
                      useMobileComposer || (isEditing && !editTarget) ? null : (
                        <>
                          {editParams}
                          {!isEditing &&
                            (isTagsWorkbench ? (
                              <StudioTagsComposer
                                onOpenPanel={setStagePanel}
                                activePanel={tagsPanel}
                                onEditImage={beginEditFromTool}
                              />
                            ) : (
                              <StudioPromptArea
                                templates={templatesControl}
                                characterCards={characterCardsControl}
                                onEditImage={
                                  state.outputType === 'image'
                                    ? beginEditFromTool
                                    : undefined
                                }
                              />
                            ))}
                        </>
                      )
                    }
                    stage={
                      <>
                        {editStage}
                        {!isEditing &&
                          (isTagsWorkbench && useMobileComposer ? (
                            tagsStage
                          ) : isTagsWorkbench ? (
                            <StudioTagsStage
                              panel={tagsPanel}
                              onClose={closeStagePanel}
                              onOpenPanel={setStagePanel}
                              templates={templatesPanel}
                              onEditImage={beginEdit}
                              className={editSwap.resultsClass}
                            />
                          ) : (
                            <StudioStageSwap
                              panelKey={
                                stagePanel === 'templates' ||
                                stagePanel === 'cards'
                                  ? stagePanel
                                  : null
                              }
                              renderPanel={(key) =>
                                key === 'cards' ? (
                                  <StudioCardsStagePanel
                                    onClose={closeStagePanel}
                                  />
                                ) : (
                                  templatesPanel
                                )
                              }
                              renderResults={(motionClass) => (
                                <StudioCanvas
                                  // 输入框自带参考图排 —— 舞台不再画一遍，
                                  // 图按舞台剩下的高度撑满（owner 2026-10-15「看图片作为重点」）。
                                  referenceRail={false}
                                  className={cn(
                                    motionClass,
                                    editSwap.resultsClass,
                                  )}
                                  onEdit={beginEdit}
                                />
                              )}
                            />
                          ))}
                      </>
                    }
                    composer={
                      useMobileComposer && (!isEditing || editTarget) ? (
                        <>
                          {editComposer}
                          {!isEditing &&
                            (isTagsWorkbench ? (
                              tagsComposer
                            ) : (
                              <StudioMobileComposer
                                templates={templatesControl}
                                overlay={undoToast('above')}
                              />
                            ))}
                        </>
                      ) : null
                    }
                    composerOverlay={
                      isBottomComposer && !isEditing ? undoToast('above') : null
                    }
                    stageOverlay={
                      !isBottomComposer && !useMobileComposer
                        ? undoToast('inside')
                        : null
                    }
                    busy={arriving !== null && !isEditing}
                    composerMotionClass={
                      isEditing ? editSwap.panelClass : editSwap.resultsClass
                    }
                    paramsClassName={
                      composerRestoring
                        ? 'animate-in fade-in-40 duration-base ease-standard motion-reduce:animate-none'
                        : undefined
                    }
                  />
                )}
              </StudioTagsWorkbench>
            )}
          </StudioImageEditWorkspace>
        </motion.div>
        {/* 助手：三档（图片 / 视频 / 配音）都是同一个操作员面板（第 9c 步切给所有人）。 */}
        <StudioOperatorBenchDock />
      </div>

      {/* 工具面板 —— 原来挂在 `StudioBottomDock` 上，dock 一退役就必须改挂
          这里，否则视频设置 / 剧本 / 音色库 / 克隆 / 转脚本 / 图片高级参数
          全部变成「点了没反应」。
          ⚠ 这也顺手补上了一个既有缺陷：`StudioDockPanelArea` 里那条
          `imageUpload.setMaxImages(...)` 是全仓唯一给 Studio 设参考图上限的地方，
          而图片模态走横向工作台之后它一直没挂载 —— 于是图片的参考图上限一直是
          Infinity，`over_limit` 那条禁用理由永远不触发（服务端仍会拦，所以是
          「提示缺席」不是「越权」）。现在三个模态都挂着，上限按模型生效。 */}
      {!isEditing ? <StudioDockPanelArea /> : null}
      <StudioKeepChangePanel
        open={!isEditing && state.panels.keepChange}
        onOpenChange={(open) =>
          dispatch({
            type: open ? 'OPEN_PANEL' : 'CLOSE_PANEL',
            payload: 'keepChange',
          })
        }
        currentIntent={null}
        presetChangeTags={state.keepChangePreset}
        onSubmit={handleKeepChangeSubmit}
      />

      {!isEditing ? <StudioCommandPalette /> : null}
      {templateApply.keySetupDialog}
    </StudioOperatorHostProvider>
  )
}
