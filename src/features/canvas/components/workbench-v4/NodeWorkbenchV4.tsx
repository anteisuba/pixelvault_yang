'use client'

/**
 * **v4 原生 workbench**（第三期 · 画布 C3c-③d-4「原子翻转」之后的**唯一** workbench）。
 *
 * 页面入口 `src/app/[locale]/(main)/(shell)/studio/node/page.tsx` 直接挂本组件；v3 那份
 * （`StudioNodeWorkbench.tsx` / `use-node-workflow.ts` / `node-workflow-v3-view.ts`
 * / `NodeV4ActionsV3Adapter.tsx` / `NodeWorkflowActionsContext.tsx` /
 * `IngestDragLayer.tsx`）在同一次改动里删干净，⛔ 不留兼容层。
 *
 * ── 分层（顺序有意义，⛔ 别调）──────────────────────────────────────────
 *   ReactFlowProvider          ← store 在最外，卡匣 / 定位器 `useNodes()` 才读得到
 *     NodeCanvasActionsProvider ← **动作出口**，包住所有 dock（③b 的 13 个外壳）
 *       CanvasWorkspaceLayout   ← 画布 / 助手的几何唯一所有者
 *         IngestDragProviderV4  ← 拖投的 ghost 与落点候选
 *           NodeV4Provider      ← 卡片契约（读整图），消费**同一份**图引擎
 *             CanvasV4          ← ReactFlow 本体
 *
 * ⚠ 动作出口在 RF **外面**：卡匣、剧本工作区、助手 dock 都在画布之外，它们要的
 * 从来只是「发一条动作」，不是「读整张图」（见 `NodeV4ActionsBridge` 头注）。
 *
 * ── 状态住在哪 ──────────────────────────────────────────────────────────
 * · 项目从哪来往哪去 → `useNodeWorkflowStore`（**复用**，一行没改）
 * · 图语义 + 撤销栈 + 展开态 + 剪贴板 → `useNodeGraphV4`（唯一一份）
 * · 选中 / measured → 图引擎里的 RF 渲染层（受控模式的坑写在那儿）
 */

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import {
  getViewportForBounds,
  ReactFlowProvider,
  useReactFlow,
  useStoreApi,
  type Viewport,
  type XYPosition,
} from '@xyflow/react'
import {
  motion,
  useReducedMotion,
  useTransform,
  type MotionStyle,
} from 'motion/react'
import { useAuth } from '@clerk/nextjs'
import { useSearchParams } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  CANVAS_FOCUS_ROOT_ATTR,
  CANVAS_PROMPT_DOCK,
  CANVAS_SHELL_PANEL_IDS,
  CANVAS_SHELL_UPLOAD_ACCEPT,
  canvasPromptDockRegionLeftPx,
  canvasShellSafeLeftPx,
} from '@/constants/canvas-shell'
import {
  CANVAS_ADD_INTENT_IDS,
  type CanvasAddIntentId,
} from '@/constants/canvas-add-catalog'
import {
  NODE_STUDIO_CANVAS,
  NODE_STUDIO_IMAGE_OUTPUT_SOURCE_IDS,
  NODE_STUDIO_TOOL_MODE_IDS,
  NODE_V4_CARD,
  NODE_V4_CHARACTER_CARD,
  type NodeStudioToolMode,
} from '@/constants/node-studio'
import type { CharacterCardRecord, GenerationRecord } from '@/types'
import { planNodeForOutput } from '@/features/canvas/lib/node-plan-for-output'
import { resolveGenerationDisplayName } from '@/lib/generation-name'
import { looseAreaSpawn, nextShotNo } from '@/lib/node-shot-layout'
import { listShotTableNodes } from '@/lib/shot-table-rows'
import { estimateCardSize, placeRowBeside } from '@/lib/node-flow-layout'
import { isPullSourceNode, planShotPull } from '@/lib/shot-pull-plan'
import type { ShotReadTarget } from '@/lib/shot-read-plan'
import { DEFAULT_LOCALE, isAppLocale } from '@/i18n/routing'
import { usePathname } from '@/i18n/navigation'
import { studioShellRouteKind } from '@/lib/studio-shell-route'
import type { ShotDetectRange } from '@/lib/shot-detect/scenes'
import { pendingJobPatch, settledJobPatch } from '@/lib/node-media-patch'
import { CANVAS_SELECTION_RUN_MAX_CONCURRENT_NODES } from '@/constants/config'
import { formatUnitPriceAmount } from '@/constants/models/unit-prices'
import { estimateCanvasNodeCost } from '@/lib/canvas-generation-cost'
import { readCanvasNodeGenerationState } from '@/lib/studio-operator-canvas-snapshot'
import {
  buildSelectionRunDeps,
  runSelectionInOrder,
  summarizeSelectionCost,
} from '@/lib/node-selection-run'
import { buildAssistantSetModelPatch } from '@/lib/node-assistant-op-patch'
import {
  NODE_MEDIA_KIND_IDS,
  NODE_STATUS_IDS,
  NODE_TYPE_IDS,
  NODE_V4_IMAGE_SUBTYPE_IDS,
  NODE_V4_VIDEO_SUBTYPE_IDS,
  type NodeV4Subtype,
  type NodeWorkflowMediaKind,
} from '@/constants/node-types'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import {
  EDIT_DESK_MODE_PARAM,
  EDIT_DESK_MODE_VALUE,
  EDIT_DESK_OPERATOR_ANCHOR,
} from '@/constants/edit-desk'
import { SHOT_TABLE_BOARD } from '@/constants/shot-spec'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import { motionTransition } from '@/constants/motion'
import { studioShellPullAnchorProps } from '@/constants/studio-shell'
import {
  CANVAS_NEW_PROJECT_QUERY_VALUE,
  STUDIO_CHARACTER_QUERY,
} from '@/constants/routes'
import { useCharacterLibrary } from '@/features/cards/hooks'
import { useErrorText } from '@/hooks/use-error-text'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSlowLoadingNotice } from '@/hooks/use-slow-loading-notice'
import { useThemePreference } from '@/hooks/use-theme-preference'
import { useCanvasShellPanelHost } from '@/features/canvas/hooks/use-canvas-shell-panel'
import { useStudioOperatorYield } from '@/features/assistant/hooks'
import { useWorkflowModelOptions } from '@/hooks/use-workflow-model-options'
import { useCanvasImageEditHandoffV4 } from '@/features/canvas/hooks/use-canvas-image-edit-handoff-v4'
import { useCanvasOpenProjectV4 } from '@/features/canvas/hooks/use-canvas-open-project-v4'
import { useEdgeSigning } from '@/features/canvas/hooks/use-edge-signing'
import {
  useNodeGraphV4,
  type NodeGraphV4,
  type NodeGraphV4CardShape,
} from '@/features/canvas/hooks/use-node-graph-v4'
import { useNodeMediaGenerationV4 } from '@/features/canvas/hooks/use-node-media-generation-v4'
import { useNodeGenerationReconcileV4 } from '@/features/canvas/hooks/use-node-generation-reconcile-v4'
import { useStoryboardGridSplit } from '@/features/canvas/hooks/use-storyboard-grid-split'
import { useNodeReviewMode } from '@/features/canvas/hooks/use-node-review-mode'
import { useShotReading } from '@/features/canvas/hooks/use-shot-reading'
import {
  useNodeWorkflowStore,
  type NodeWorkflowRemoteChange,
} from '@/features/canvas/hooks/use-node-workflow-store'
import {
  flashAssistantTouchedNodes,
  prefersReducedMotion,
} from '@/features/canvas/hooks/node-ingest-dom'
import { changedNodeIds } from '@/lib/node-state-diff'
import {
  listStaleNodeIds,
  readUpstreamFingerprint,
  type UpstreamFingerprint,
} from '@/lib/node-stale-upstream'
import { readCanvasImageEditHandoff } from '@/lib/canvas-image-edit-handoff'
import { canvasCapabilityRuntime } from '@/lib/canvas-capability-runtime'
import type { StudioOperatorCanvasUpscaleOutcome } from '@/lib/studio-operator-apply'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type { NodeV4, NodeWorkflowStateV4 } from '@/types/node-workflow'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

import {
  StudioChipDensityProvider,
  StudioChipZoomProvider,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { EditDesk } from '../edit-desk'
import { ShotTableBoardProvider, type ShotTableBoardValue } from '../shot-table'
import {
  ShotPullPaper,
  type ShotPullRequest,
} from '../shot-table/ShotPullPaper'
import type { ShotPullReadChoice } from '../shot-table/ShotPullReadOption'
import { flashNodeCard } from '../nodes/v4/chrome/node-card-flash'
import { NodePromptDockTargetProvider } from '../nodes/v4/chrome/NodePromptDock'
import { useKeepCanvasCenterOnYield } from './use-keep-canvas-center-on-yield'
import { useCanvasAddInView } from './use-canvas-add-in-view'
import {
  animateCanvasMove,
  fitCanvasProject,
  locateCanvasNode,
  promptDockRevealLift,
  type CanvasCameraNode,
} from './node-canvas-camera'
import { CanvasPromptDock } from './shell/CanvasPromptDock'
import { CanvasMobileRail } from '../mobile'
import { CanvasWorkspaceLayout } from '../CanvasWorkspaceLayout'
import { getCanvasAppearanceCssVars } from '../CanvasSurface'
import { ProjectNameDialog } from '../ProjectNameDialog'
import { NodeCanvasEmptyGuide } from '../NodeCanvasEmptyGuide'
import { IngestDragProviderV4 } from '../IngestDragLayerV4'
import {
  NodeCanvasActionsProvider,
  type NodeCanvasActions,
} from '../nodes/v4/NodeV4ActionsBridge'
import { subscribeCanvasTextAssist } from '../nodes/v4/text/text-assist-request'
import type {
  NodeTextDeriveAction,
  VideoTrimHostApi,
} from '../nodes/v4/NodeV4Context'
import { NodeV4Provider } from '../nodes/v4/NodeV4Provider'
import { CanvasV4 } from './CanvasV4'
import { WorkbenchDocksV4 } from './WorkbenchDocksV4'
import {
  useWorkbenchDndV4,
  WorkbenchUploadStatus,
  type ShellMediaDragPayload,
} from './WorkbenchDndV4'
import { useWorkbenchShortcutsV4 } from './WorkbenchShortcutsV4'
import { useWorkbenchRosterDropV4 } from './WorkbenchRosterDropV4'
import { useOpenKeySettings } from '@/hooks/use-open-key-settings'
import { KeySettingsContext } from './shell/ShellKeySettings'
import { StudioOperatorDock } from '@/features/assistant'
import {
  StudioOperatorHostProvider,
  useStudioOperatorDockPlacement,
} from '@/contexts/studio-operator-host'
import { useCanvasOperatorHost } from '@/features/canvas/hooks/use-canvas-operator-host'
import { ShellBottomBar } from './shell/ShellBottomBar'
import { CanvasBackToContent } from './shell/CanvasBackToContent'
import type { CanvasAddMenuActions } from './shell/CanvasAddMenu'
import {
  ShellPaneMenu,
  ShellPointerAddMenu,
  type CanvasPointerAnchor,
} from './shell/ShellCanvasMenus'
import { ShellCommandPalette } from './shell/ShellCommandPalette'
import { ShellSidePanels } from './shell/ShellSidePanels'
import { ShellProjectList, ShellProjectPill } from './shell/ShellProjectPill'
import { CanvasAssistantHistoryPanel } from '../CanvasAssistantHistory'
import { useStudioOperatorHistoryView } from '@/hooks/use-studio-operator-history'
import { ShellTopBar } from './shell/ShellTopBar'

/** 多选运行里上游没出结果、这张没发 —— 卡上那句（`Errors.generation.*`）。 */
const UPSTREAM_NOT_READY_I18N_KEY = 'generation.upstream_not_ready'

/**
 * 文本卡的两个派生动作各建哪一类卡（§8）。
 *
 * ⚠ 只有工具条上真的有入口的那两个（生图 / 生镜头）在这里；`character` /
 * `background` / `askAssistant` 三个动作**画布上还没有入口**，⛔ 不先给它们
 * 编一条落点 —— 那会是一段没人走过、也没法验的路。
 */
const TEXT_DERIVE_TARGETS: Partial<
  Record<
    NodeTextDeriveAction,
    {
      readonly kind: NodeWorkflowMediaKind
      readonly subtype: NodeV4Subtype
    }
  >
> = {
  shotImage: {
    kind: NODE_MEDIA_KIND_IDS.image,
    subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
  },
  video: {
    kind: NODE_MEDIA_KIND_IDS.video,
    subtype: NODE_V4_VIDEO_SUBTYPE_IDS.shot,
  },
}

/** 批内别名（`add_node.ref`）：这一批只建一张卡，一个名字够用。 */
const TEXT_DERIVE_REF = 'derived'

/**
 * 「从这段文本派生一张生成卡」的那一批 op（建卡 + 连线）。
 *
 * 抽成纯函数是为了能单测「一批两条、连线指向本批新卡」这条约定 —— 落图与撤销
 * 由 `dispatchBatch` 负责，落点由 `place`（引擎的 `placeBeside`：来源右边第一个空位，
 * §7 摆放 A「让位」）给，这里只管形状。`null` = 这个动作画布上还没有入口。
 */
export function buildTextDeriveOps(
  source: NodeV4,
  action: NodeTextDeriveAction,
  place: (
    card: NodeGraphV4CardShape,
  ) => { readonly x: number; readonly y: number } | undefined,
): NodeAssistantOpV4[] | null {
  const target = TEXT_DERIVE_TARGETS[action]
  if (!target) return null
  const position = place(target)
  return [
    {
      op: NODE_ASSISTANT_OP_V4_IDS.addNode,
      kind: target.kind,
      subtype: target.subtype,
      ref: TEXT_DERIVE_REF,
      ...(position ? { position } : {}),
    },
    {
      op: NODE_ASSISTANT_OP_V4_IDS.connect,
      source: source.id,
      target: TEXT_DERIVE_REF,
      slot: NODE_SLOT_IDS.text,
    },
  ]
}

/**
 * 剪辑台段 id 的生成器。
 *
 * ⚠ 与图引擎的 `mintId` 是同一种前缀 + uuid 的写法但**不是同一个函数**：那个是
 * 图引擎内部的（节点 / 边 id），段 id 不该跟着它的实现走。⛔ 也不用下标当 id ——
 * 换序之后下标全变，撤销就会指到别的段上。
 */
function mintEditId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.()
  return `${prefix}_${random ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
}

const OP_FAILURE_KEYS: Readonly<Record<string, string>> = {
  h3ContinuationLocked: 'video.h3Locked',
  unknownNode: 'connectRejected.unknownNode',
  unknownSlot: 'connectRejected.unknownSlot',
  unknownEdge: 'connectRejected.unknownNode',
  blockedVersion: 'connectRejected.blockedVersion',
  alreadyProjected: 'scriptRejected.alreadyProjected',
  notProjected: 'scriptRejected.notProjected',
  emptyScript: 'scriptRejected.emptyScript',
  notScriptNode: 'scriptRejected.notScriptNode',
}

export function NodeWorkbenchV4() {
  return (
    <ReactFlowProvider>
      {/* 「配置渠道与 key」只剩一个去处：/settings/keys（D3 ④）。外壳挂一份，
          ⌘K 与卡上的模型选择器页脚共用。 */}
      <NodeWorkbenchV4KeySettings>
        <NodeWorkbenchV4Inner />
      </NodeWorkbenchV4KeySettings>
    </ReactFlowProvider>
  )
}

/** 把「配置渠道与 key」的去处（`/settings/keys`）塞进画布 —— 只有外壳这一层碰路由。 */
function NodeWorkbenchV4KeySettings({ children }: { children: ReactNode }) {
  const openKeySettings = useOpenKeySettings()

  return (
    <KeySettingsContext.Provider value={openKeySettings}>
      {children}
    </KeySettingsContext.Provider>
  )
}

function NodeWorkbenchV4Inner() {
  const t = useTranslations('StudioNode')
  const tV4 = useTranslations('StudioNode.v4')
  const tErrors = useTranslations('Errors')
  const errText = useErrorText()
  const tShell = useTranslations('StudioNode.shell')
  const tHistory = useTranslations('StudioNode.history')
  const openKeySettings = useContext(KeySettingsContext)
  /** < 768 = 镜头带视图（桌面 ReactFlow 不挂载）。 */
  const isPhone = useIsMobile()
  const dockPlacement = useStudioOperatorDockPlacement()

  // Clerk userId 给 store 划分本地槽与服务端调用；未加载时传 null = 停在空态，
  // ⛔ 不泄漏上一个账号的快照。
  const { isLoaded, userId } = useAuth()
  /**
   * 外部改动（外部 Claude 经 MCP / 同账号别的标签页）换进来之后交给图引擎：
   * store 先建、引擎后建，所以经一个 ref 接上（docs/references/mcp.md §6）。
   */
  const remoteChangeRef = useRef<
    ((change: NodeWorkflowRemoteChange) => void) | null
  >(null)
  const onRemoteChange = useCallback((change: NodeWorkflowRemoteChange) => {
    remoteChangeRef.current?.(change)
  }, [])
  const store = useNodeWorkflowStore({
    defaultProjectName: t('projectUntitled'),
    clerkId: isLoaded ? userId : null,
    onRemoteChange,
  })
  // 切到没打开过的项目要先取内容：胶囊当场换成它的名字，等太久底部黑条说一声。
  const pillProjectName =
    store.openingProject?.name ?? store.currentProject.name
  useSlowLoadingNotice(store.openingProject !== null)
  /**
   * 暗房里画布一律跟外观（暗色主题模块 2026-10-24）：选底色的面板早已下线，库里存着的
   * 手选底色全是素档时代的浅色，暗房里照用就是浅色地板上一排暗卡。素档照旧用存的值，
   * 存的值本身不动。
   */
  const [theme] = useThemePreference()
  const canvasAppearance =
    theme === 'dark' ? undefined : store.state.canvasAppearance

  const commitState = useCallback(
    (next: NodeWorkflowStateV4) => {
      store.commitCurrentProjectState(() => next)
    },
    [store],
  )

  /**
   * op 失败理由 → 一句人话。⛔ 只映射**真的会产出**的那几条；其余落 `opFailed`
   * 的通用句（带原始理由），⚠ 不静默吞掉：一条没有出口的失败等于一次「点了没反应」。
   */
  const lastOpError = useRef<string | undefined>(undefined)
  const getApplyError = useCallback(() => lastOpError.current, [])
  const onOpFailed = useCallback(
    (reason: string) => {
      const key = OP_FAILURE_KEYS[reason]
      const detail = key ? tV4(key) : tV4('opFailed', { reason })
      lastOpError.current = detail
      toast.error(detail)
    },
    [tV4],
  )

  const modelOptionsByType = useWorkflowModelOptions()
  const resolveModel = useCallback(
    (modelId: string) => {
      const option = Object.values(modelOptionsByType)
        .flat()
        .find((candidate) => candidate.modelId === modelId)
      return option ? buildAssistantSetModelPatch(option).model : undefined
    },
    [modelOptionsByType],
  )

  const rawGraph = useNodeGraphV4({
    state: store.state,
    onStateChange: commitState,
    onOpFailed,
    resolveModel,
    // 切项目 / 载入最新 = 换了一段历史：撤销栈清空（旧的 inverse 会改到别的项目）。
    historyKey: `${store.currentProject.id}:${store.stateEpoch}`,
  })

  /**
   * 剪辑台开着时也要知道外部改动（回执 + 段闪，④ A）。⚠ 台面只在模式开着时存在，
   * 所以是订阅不是回调：台面挂上时订、卸下时退。
   */
  const deskRemoteListenersRef = useRef(
    new Set<(change: NodeWorkflowRemoteChange) => void>(),
  )
  const subscribeDeskRemoteChange = useCallback(
    (listener: (change: NodeWorkflowRemoteChange) => void) => {
      const listeners = deskRemoteListenersRef.current
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    [],
  )

  // 外部改动 = 一条撤销 + 改到的卡闪一下（与助手改卡同一个闪法）。
  const { recordExternalChange } = rawGraph
  useEffect(() => {
    remoteChangeRef.current = (change) => {
      recordExternalChange(change.before, change.after)
      for (const listener of deskRemoteListenersRef.current) listener(change)
      const touched = changedNodeIds(change.before, change.after)
      if (touched.length === 0) return
      window.requestAnimationFrame(() => flashAssistantTouchedNodes(touched))
    }
    return () => {
      remoteChangeRef.current = null
    }
  }, [recordExternalChange])

  /**
   * 剪辑台回执上的「撤销」：退回那条回执之前那一份，记成**一条**撤销（快照档，与
   * 外部改动同一个形状）。⚠ 一条回执可能累加了好几批，⛔ 不是连按几次 ⌘Z。
   */
  const restoreDeskState = useCallback(
    (target: NodeWorkflowStateV4) => {
      recordExternalChange(store.state, target)
      commitState(target)
    },
    [recordExternalChange, store.state, commitState],
  )

  /**
   * §2.7 墨线签署 / 解绑反放。写入方是**连边 / 断边**这两个动作，所以在这里包一层
   * 而不是散在每个调用点上：端口拖拽、拖投、快投、名册落位、助手 op、一键成盒
   * 全都从 `graph.connect` 走，包一次就全都有了。
   *
   * ⚠ 只包 `connect`/`disconnect` 两个出口，⛔ 不把记账塞进图引擎：签署是**视觉
   * 的**，它不该出现在 op 表里，更不该进撤销栈。
   */
  const edgeSigning = useEdgeSigning()
  const { scheduleEdgeSigning, scheduleEdgeUnsign } = edgeSigning
  const graph = useMemo<NodeGraphV4>(() => {
    const skipSigning = prefersReducedMotion()
    return {
      ...rawGraph,
      connect: (source, target, slot, options) => {
        const ok = rawGraph.connect(source, target, slot, options)
        if (ok && !skipSigning) scheduleEdgeSigning(source, target)
        return ok
      },
      disconnect: (edgeId) => {
        const edge = rawGraph.edges.find((candidate) => candidate.id === edgeId)
        const ok = rawGraph.disconnect(edgeId)
        // 快照要在删之前取 —— 反向褪去画的是一条已经不在图上的边。
        if (ok && edge && !skipSigning) scheduleEdgeUnsign(edge)
        return ok
      },
    }
  }, [rawGraph, scheduleEdgeSigning, scheduleEdgeUnsign])

  const {
    getInternalNode,
    getNodesBounds,
    getViewport,
    screenToFlowPosition,
    setViewport,
  } = useReactFlow()
  const flowStore = useStoreApi()
  const reduceMotion = useReducedMotion()
  const operatorYield = useStudioOperatorYield()
  const flowYieldPx = useTransform(
    operatorYield,
    (value) => `${Math.max(0, value)}px`,
  )
  const flowOutline = useTransform(operatorYield, (value) =>
    value > 0 ? '0 0 0 1px var(--border)' : 'none',
  )
  useKeepCanvasCenterOnYield()
  const generation = useNodeMediaGenerationV4()

  /* ── chrome 的会话态 ─────────────────────────────────────────────────── */
  const [toolMode, setToolMode] = useState<NodeStudioToolMode>(
    NODE_STUDIO_TOOL_MODE_IDS.hand,
  )
  /**
   * 关系线总开关。⚠ S7 的底栏（画板 `ChromeOverview.dc.html`）**没有**这一颗 ——
   * 旧 `CanvasBottomDock` 上那个开关随顶栏/底栏重做一起退场，所以这里钉死在
   * 「不收起」。⛔ 不留一个没有入口的 state 假装还能切。
   */
  const relationsCollapsed = false
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantExpanded, setAssistantExpanded] = useState(false)
  // 与全站侧栏共用的一份（侧栏「画布」下面那三颗子图标读写同一格）。
  const [activePanel, setActivePanel] = useCanvasShellPanelHost()
  const safeLeftPx = canvasShellSafeLeftPx({
    panelOpen: activePanel !== null,
  })
  const [nodeQuery, setNodeQuery] = useState('')
  /**
   * ⚠ 宽度记忆与「从没开过」那一条随旧 dock 一起退场（进度表 22）：两者都长在
   * `StudioOperatorDock` 自己身上（localStorage 背书的模块 store + 44px 收起态
   * 圆按钮），工作台与装配台读的是同一份。留一份画布专用的等于让同一颗面板在
   * 两个页面上记住两个宽度 —— 那是「我拖过的宽度自己弹回去了」的形状。
   */
  const [paletteOpen, setPaletteOpen] = useState(false)
  /**
   * 就地加节点的两个浮层（双击 / 右键）。`screen` 是**相对画布容器**的坐标 ——
   * 浮层挂在 chrome 层里，用 clientX/Y 会在 stage 不贴视口左上角时整体偏移。
   */
  const [quickAdd, setQuickAdd] = useState<CanvasPointerAnchor | null>(null)
  const [paneMenu, setPaneMenu] = useState<CanvasPointerAnchor | null>(null)
  const [projectDialogMode, setProjectDialogMode] = useState<
    'create' | 'rename' | 'duplicate' | null
  >(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  /** 上传的落点（视口坐标）。`null` = 落在画布中心。 */
  const uploadPointRef = useRef<XYPosition | null>(null)

  /** 助手全屏（剧本笺）时算重浮层：粘贴与快捷键让位给它。 */
  const heavyOverlayOpen = assistantOpen && assistantExpanded

  /* ── 相机 ────────────────────────────────────────────────────────────── */
  const cameraGraphRef = useRef(graph)
  useEffect(() => {
    cameraGraphRef.current = graph
  }, [graph])
  const cameraSequenceRef = useRef(0)
  const cameraFrameRef = useRef<number | null>(null)
  const cameraAnimationRef = useRef<{ stop(): void } | null>(null)

  const beginCameraMove = useCallback(() => {
    cameraSequenceRef.current += 1
    cameraAnimationRef.current?.stop()
    cameraAnimationRef.current = null
    if (cameraFrameRef.current !== null) {
      window.cancelAnimationFrame(cameraFrameRef.current)
      cameraFrameRef.current = null
    }
    return cameraSequenceRef.current
  }, [])
  useEffect(() => () => void beginCameraMove(), [beginCameraMove])

  const readCameraStage = useCallback(() => {
    const { width, height } = flowStore.getState()
    return width > 0 && height > 0 ? { width, height } : null
  }, [flowStore])

  const readCameraNode = useCallback(
    (nodeId: string): CanvasCameraNode | null => {
      const node = getInternalNode(nodeId)
      const width = node?.measured.width
      const height = node?.measured.height
      if (!node || !width || !height) return null
      return {
        x: node.internals.positionAbsolute.x,
        y: node.internals.positionAbsolute.y,
        width,
        height,
      }
    },
    [getInternalNode],
  )

  const whenCameraReady = useCallback(
    (sequence: number, run: () => boolean) => {
      let attempts = 0
      const tick = () => {
        cameraFrameRef.current = null
        if (cameraSequenceRef.current !== sequence) return
        if (!run() && ++attempts < 120) {
          cameraFrameRef.current = window.requestAnimationFrame(tick)
        }
      }
      cameraFrameRef.current = window.requestAnimationFrame(tick)
    },
    [],
  )

  const animateCameraTo = useCallback(
    (sequence: number, target: Viewport, onSettled?: () => void) => {
      const from = getViewport()
      if (reduceMotion) {
        void setViewport(target)
        onSettled?.()
        return
      }
      cameraAnimationRef.current = animateCanvasMove(
        from,
        target,
        (viewport) => {
          if (cameraSequenceRef.current !== sequence) return
          void setViewport(viewport)
        },
        () => {
          if (cameraSequenceRef.current !== sequence) return
          cameraAnimationRef.current = null
          onSettled?.()
        },
      )
    },
    [getViewport, reduceMotion, setViewport],
  )

  const focusNode = useCallback(
    (nodeId: string, onSettled?: () => void) => {
      if (isPhone) return
      const sequence = beginCameraMove()
      whenCameraReady(sequence, () => {
        const stage = readCameraStage()
        const node = readCameraNode(nodeId)
        if (!stage || !node) return false
        const selected = cameraGraphRef.current.selectedNodeIds
        if (selected.length !== 1 || selected[0] !== nodeId) {
          cameraGraphRef.current.clearSelection()
        }
        animateCameraTo(
          sequence,
          locateCanvasNode(stage, node, getViewport().zoom, safeLeftPx),
          () => {
            const current = cameraGraphRef.current
            current.onRfNodesChange([
              ...current.selectedNodeIds
                .filter((id) => id !== nodeId)
                .map((id) => ({
                  id,
                  type: 'select' as const,
                  selected: false,
                })),
              { id: nodeId, type: 'select', selected: true },
            ])
            onSettled?.()
          },
        )
        return true
      })
    },
    [
      safeLeftPx,
      animateCameraTo,
      beginCameraMove,
      getViewport,
      isPhone,
      readCameraNode,
      readCameraStage,
      whenCameraReady,
    ],
  )

  /** 改动清单点一行（方向 B）：镜头移过去，停下之后卡面闪一下。 */
  const locateNode = useCallback(
    (nodeId: string) => {
      focusNode(nodeId, () => flashNodeCard(nodeId))
    },
    [focusNode],
  )

  /* ── 底部停靠的提示词栏（2026-11-21 定稿）──────────────────────────────── */
  /** 停靠区 DOM：卡经传送门把自己的提示词栏渲染进去（`NodePromptDock`）。 */
  const [promptDockTarget, setPromptDockTarget] =
    useState<HTMLDivElement | null>(null)
  const soleSelectedNodeId =
    graph.expandedNodeId === null && graph.selectedNodeIds.length === 1
      ? (graph.selectedNodeIds[0] ?? null)
      : null
  /** 已经为哪一次选中挪过（或判过不用挪）—— 一次选中只判一次。 */
  const promptDockRevealedRef = useRef<string | null>(null)
  /**
   * 选中的卡正好在栏底下：画布上移，让卡下沿露在栏上方 24。⚠ 只在**选中那一刻**判
   * 一次 —— 之后用户自己拖画布把卡拖到栏底下，⛔ 抢回来。别的相机移动（定位 / 适应）
   * 正在走、或这一下其实是开始拖卡，都让开不挪。
   */
  useEffect(() => {
    if (soleSelectedNodeId === null) {
      promptDockRevealedRef.current = null
      return
    }
    if (!promptDockTarget || isPhone) return
    if (promptDockRevealedRef.current === soleSelectedNodeId) return
    const nodeId = soleSelectedNodeId
    let frame: number | null = null
    let attempts = 0
    const check = () => {
      frame = null
      // 栏是卡在下一次提交里传送进来的：等它到场再量（等不到栏 = 判完不挪）。
      const bar = promptDockTarget.firstElementChild
      const region = promptDockTarget.offsetParent
      if (!bar || !region) {
        if (++attempts < 10) frame = window.requestAnimationFrame(check)
        else promptDockRevealedRef.current = nodeId
        return
      }
      promptDockRevealedRef.current = nodeId
      if (cameraAnimationRef.current || cameraFrameRef.current !== null) return
      const node = getInternalNode(nodeId)
      const height = node?.measured.height
      const flowRect = flowStore.getState().domNode?.getBoundingClientRect()
      if (!node || !height || node.dragging || !flowRect) return
      const viewport = getViewport()
      const nodeTop =
        flowRect.top +
        viewport.y +
        node.internals.positionAbsolute.y * viewport.zoom
      const lift = promptDockRevealLift({
        nodeTop,
        nodeBottom: nodeTop + height * viewport.zoom,
        dockTop:
          region.getBoundingClientRect().top + promptDockTarget.offsetTop,
        gap: CANVAS_PROMPT_DOCK.revealGapPx,
        // 顶栏下沿（与 `locateCanvasNode` 的上界同一个 64）。
        minTop: flowRect.top + 64,
      })
      if (lift <= 0) return
      animateCameraTo(beginCameraMove(), { ...viewport, y: viewport.y - lift })
    }
    frame = window.requestAnimationFrame(check)
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [
    soleSelectedNodeId,
    promptDockTarget,
    isPhone,
    animateCameraTo,
    beginCameraMove,
    flowStore,
    getInternalNode,
    getViewport,
  ])

  const fitCameraNodes = useCallback(
    (nodeIds: readonly string[], maxZoom: number) => {
      const sequence = beginCameraMove()
      whenCameraReady(sequence, () => {
        const ids =
          nodeIds.length > 0
            ? nodeIds
            : cameraGraphRef.current.nodes.map((node) => node.id)
        if (ids.length === 0) return true
        const stage = readCameraStage()
        if (!stage || ids.some((id) => readCameraNode(id) === null))
          return false
        const bounds = getNodesBounds([...ids])
        const target = getViewportForBounds(
          bounds,
          stage.width,
          stage.height,
          NODE_STUDIO_CANVAS.minZoom,
          maxZoom,
          0.1,
        )
        animateCameraTo(sequence, target)
        return true
      })
    },
    [
      animateCameraTo,
      beginCameraMove,
      getNodesBounds,
      readCameraNode,
      readCameraStage,
      whenCameraReady,
    ],
  )

  useEffect(() => {
    if (isPhone || !store.isHydrated) return
    const sequence = beginCameraMove()
    if (cameraGraphRef.current.selectedNodeIds.length > 0) {
      cameraGraphRef.current.clearSelection()
    }
    whenCameraReady(sequence, () => {
      const stage = readCameraStage()
      if (!stage) return false
      const projectNodes = cameraGraphRef.current.nodes
      const renderedNodes = flowStore.getState().nodes
      if (
        renderedNodes.length !== projectNodes.length ||
        projectNodes.some(
          (node, index) =>
            renderedNodes[index]?.id !== node.id ||
            renderedNodes[index]?.data !== node.data,
        )
      ) {
        return false
      }
      const nodes = projectNodes.map((node) => readCameraNode(node.id))
      if (nodes.some((node) => node === null)) return false
      void setViewport(
        fitCanvasProject(
          stage,
          nodes as CanvasCameraNode[],
          getViewport().zoom,
        ),
      )
      return true
    })
    return () => {
      if (cameraSequenceRef.current === sequence) beginCameraMove()
    }
  }, [
    beginCameraMove,
    getViewport,
    flowStore,
    isPhone,
    readCameraNode,
    readCameraStage,
    setViewport,
    store.currentProject.id,
    store.isHydrated,
    whenCameraReady,
  ])

  // 九宫格分镜（§3）：出完自动切 / 手动切，切完把镜头移到「原图 + 九张」那一片。
  const revealNodes = useCallback(
    (nodeIds: readonly string[]) => {
      window.requestAnimationFrame(() => {
        fitCameraNodes(nodeIds, 1)
      })
    },
    [fitCameraNodes],
  )
  const storyboard = useStoryboardGridSplit({ graph, onReveal: revealNodes })
  // 视频卡「裁剪」：新卡由服务端落进**这个**项目，落完拉一次最新（§4 shot）。
  const videoTrim = useMemo<VideoTrimHostApi>(
    () => ({ projectId: store.currentProject.id, refresh: store.followNow }),
    [store.currentProject.id, store.followNow],
  )

  /** 刚投影/刚落的一批入镜。空 = 整图 fit（与 v3 那条同一个兜底）。 */
  const lastCreatedRef = useRef<readonly string[]>([])
  const focusGeneratedNodes = useCallback(() => {
    fitCameraNodes(lastCreatedRef.current, 1)
  }, [fitCameraNodes])

  /* ── 图片编辑 handoff（工作台「在画布里编辑」）────────────────────────── */
  const searchParams = useSearchParams()
  const imageEditHandoff = useMemo(
    () => readCanvasImageEditHandoff(searchParams),
    [searchParams],
  )
  useCanvasImageEditHandoffV4({
    graph,
    request: imageEditHandoff,
    userId: isLoaded ? userId : null,
    projectId: store.currentProject.id,
    isHydrated: store.isHydrated,
    onFocusNode: focusNode,
  })

  // 助手开台开到画布（第 9e 步）：`?project=<id|new>` 切到那块，项目号交回开台那一格。
  const openProjectIds = useMemo(
    () => store.projects.map((project) => project.id),
    [store.projects],
  )
  useCanvasOpenProjectV4({
    isHydrated: store.isHydrated,
    currentProjectId: store.currentProject.id,
    projectIds: openProjectIds,
    switchProject: store.switchProject,
    createProject: store.createProject,
    newProjectName: tV4('handoff.newProjectName'),
  })

  /* ── 审阅模式 ────────────────────────────────────────────────────────── */
  // 队列读的就是图引擎那份 v4 节点 —— `useNodeReviewMode` 的入参在 ③d-4 已改成
  // v4 形状，⛔ 这里没有任何转换层。
  const reviewMode = useNodeReviewMode({ nodes: graph.nodes, focusNode })

  /* ── 生成 ────────────────────────────────────────────────────────────── */
  /**
   * 「已变」（卡名旁小点）：上游自本卡上次生成后变过。派生、不落库 —— 快照只在
   * 这次会话里，按项目清空（`node-stale-upstream` 头注）。
   */
  const [upstreamSnapshots, setUpstreamSnapshots] = useState<
    ReadonlyMap<string, UpstreamFingerprint>
  >(() => new Map())
  const [snapshotProjectId, setSnapshotProjectId] = useState(
    store.currentProject.id,
  )
  if (snapshotProjectId !== store.currentProject.id) {
    setSnapshotProjectId(store.currentProject.id)
    setUpstreamSnapshots(new Map())
  }
  const staleNodeIds = useMemo(
    () => listStaleNodeIds(graph.nodes, graph.edges, upstreamSnapshots),
    [graph.nodes, graph.edges, upstreamSnapshots],
  )

  /**
   * 跑一张卡；`true` = 出了结果（多选运行里它的下游可以接着发）。
   *
   * ⚠ 图读 `graph.readState()`（同步的最新那份），⛔ 不读闭包里的 `graph.nodes`：
   * 多选运行里下游是在上游回填**之后**才发的，闭包里那份还是点下运行那一刻的旧图，
   * 装配出来的首帧会是上游的旧图或空槽。
   */
  const runNodeGeneration = useCallback(
    (nodeId: string): Promise<boolean> => {
      const latest = graph.readState()
      // 「已变」的会话快照：这一枪发出去时上游各交付了什么（`node-stale-upstream`）。
      const upstreamAtSend = readUpstreamFingerprint(
        nodeId,
        latest.edges,
        latest.nodes,
      )
      const node = latest.nodes.find((candidate) => candidate.id === nodeId)
      const statusBefore = node?.data.status ?? NODE_STATUS_IDS.idle
      graph.setRunState(nodeId, NODE_STATUS_IDS.running)
      // 有没有哪一枪真的发出去回来过（没有 = 连计划都没出，失败要在这里钉上卡）。
      let shotsBack = 0
      return generation
        .generateNode(
          nodeId,
          {
            nodes: latest.nodes,
            edges: latest.edges,
            shotlist: latest.shotlist,
          },
          {
            // 落 job id = **持久化**「有一单在飞」。刷新 / 轮询窗口关掉之后，
            // `useNodeGenerationReconcileV4` 就是靠它把结果取回来的。一张卡
            // 一次出多张时几单各记一格（`pendingJobPatch`），⛔ 互相盖掉。
            onJobCreated: (jobId, shot) =>
              graph.setMedia(nodeId, pendingJobPatch(shot, jobId)),
            // ⚠ 回填写在 `onEach` 而不是 `.then`：张数 > 1 时是并行的 N 枪，
            // `.then` 只拿得到一枪。
            onEach: (result, shot) => {
              shotsBack += 1
              if (result.success) {
                graph.setMedia(nodeId, {
                  url: result.mediaUrl,
                  generationId: result.generation.id,
                  ...(result.generation.klingDraftExpiresAt
                    ? {
                        klingDraftExpiresAt:
                          result.generation.klingDraftExpiresAt,
                      }
                    : {}),
                  ...(result.generation.h3Latents
                    ? { h3Latents: result.generation.h3Latents }
                    : {}),
                  ...settledJobPatch(shot),
                  imageSource: NODE_STUDIO_IMAGE_OUTPUT_SOURCE_IDS.generated,
                  ...(result.thumbnailUrl
                    ? { videoThumbnailUrl: result.thumbnailUrl }
                    : {}),
                })
                return
              }
              // ⚠ `pending` 不是失败：轮询窗口关了而 worker 还在跑。job id 留着，
              // 交给回填 hook —— ⛔ 不在这里把它标成 failed。
              if (result.pending) return
              graph.setMedia(nodeId, {
                ...settledJobPatch(shot),
                generationFailure: {
                  error: result.error,
                  ...(result.errorCode ? { errorCode: result.errorCode } : {}),
                  ...(result.i18nKey ? { i18nKey: result.i18nKey } : {}),
                },
              })
            },
          },
        )
        .then((result) => {
          // ⚠ 发送前校验拦下的不是失败：没发出去、没扣钱，提示已在生成入口弹过。
          // 运行态回到发之前，⛔ 不写 `generationFailure`（owner 09-28：不改卡）。
          if (!result.success && 'blocked' in result) {
            graph.setRunState(nodeId, statusBefore)
            return false
          }
          // 媒体与运行态已经一枪一枪落在 `onEach` 里；这里只把整次的结果说出来。
          if (result.success) {
            graph.setRunState(nodeId, NODE_STATUS_IDS.done)
            setUpstreamSnapshots((previous) =>
              new Map(previous).set(nodeId, upstreamAtSend),
            )
            return true
          }
          // 还在跑（轮询窗口关了）：结果没回来，下游不能拿它装配。
          if (result.pending) return false
          // 没出计划 = 没选模型（文本卡在 `generateNodes` 就筛掉了）。与图 / 视频卡
          // 同一句（`generateDesk.noModel`）；⛔ 内部代号 `noPlan` 不进任何文案。
          if (result.error === 'noPlan') {
            const noModel = tV4('generateDesk.noModel')
            toast.info(noModel)
            graph.setMedia(nodeId, {
              mediaJobId: undefined,
              generationFailure: { error: noModel },
            })
            graph.setRunState(nodeId, statusBefore)
            return false
          }
          toast.error(
            tV4('generateDesk.failed', {
              reason: errText.generation(result, tErrors('common.unexpected')),
            }),
          )
          if (shotsBack === 0) {
            graph.setMedia(nodeId, {
              mediaJobId: undefined,
              generationFailure: {
                error: result.error,
                ...(result.errorCode ? { errorCode: result.errorCode } : {}),
                ...(result.i18nKey ? { i18nKey: result.i18nKey } : {}),
              },
            })
          }
          graph.setRunState(nodeId, NODE_STATUS_IDS.failed)
          return false
        })
    },
    [errText, graph, generation, tErrors, tV4],
  )

  /**
   * 跑一批（`lib/node-selection-run.ts`）：选中集合里有上下游关系时下游等上游出结果
   * 再发；上游没出结果的下游不发、卡上写明原因；同时最多跑
   * `CANVAS_SELECTION_RUN_MAX_CONCURRENT_NODES` 张。
   */
  const runSelection = useCallback(
    (nodeIds: readonly string[]) => {
      void runSelectionInOrder({
        nodeIds,
        deps: buildSelectionRunDeps(nodeIds, graph.readState().edges),
        limit: CANVAS_SELECTION_RUN_MAX_CONCURRENT_NODES,
        run: runNodeGeneration,
        onSkip: (nodeId) => {
          graph.setMedia(nodeId, {
            generationFailure: { i18nKey: UPSTREAM_NOT_READY_I18N_KEY },
          })
          graph.setRunState(nodeId, NODE_STATUS_IDS.failed)
        },
      })
    },
    [graph, runNodeGeneration],
  )

  /** 多选运行等确认的那一批（> 1 张时先给总价与张数，确认了才发）。 */
  const [pendingSelectionRun, setPendingSelectionRun] = useState<
    readonly string[] | null
  >(null)
  const pendingSelectionRunSummary = useMemo(() => {
    if (!pendingSelectionRun) return null
    const nodes = graph.readState().nodes
    const costs = pendingSelectionRun.map((id) => {
      const node = nodes.find((candidate) => candidate.id === id)
      return node
        ? estimateCanvasNodeCost(readCanvasNodeGenerationState(node))
        : null
    })
    return {
      count: pendingSelectionRun.length,
      ...summarizeSelectionCost(costs),
    }
  }, [graph, pendingSelectionRun])

  const generateNodes = useCallback(
    (nodeIds: readonly string[]) => {
      if (nodeIds.length === 0) {
        toast.info(tV4('generateDesk.noNodeSelected'))
        return
      }
      const nodes = graph.readState().nodes
      // 文本节点没有生成落点（只能派生）—— 说清楚而不是静默跳过。
      const runnable = nodeIds.filter(
        (id) =>
          nodes.find((candidate) => candidate.id === id)?.data.kind !==
          NODE_MEDIA_KIND_IDS.text,
      )
      if (runnable.length < nodeIds.length) {
        toast.info(tV4('generateDesk.noGenerate'))
      }
      if (runnable.length === 0) return
      if (runnable.length === 1) {
        runSelection(runnable)
        return
      }
      setPendingSelectionRun(runnable)
    },
    [graph, runSelection, tV4],
  )

  /**
   * 生成回填（③e）。⚠ 前台那条路（上面 `generateNodes` 的 `.then`）与刷新之后的
   * 这一条**读同一个 job id**，⛔ 两处不各存一份状态。
   */
  useNodeGenerationReconcileV4({
    nodes: graph.nodes,
    setMedia: graph.setMedia,
    setRunState: graph.setRunState,
    reportFailure: (_nodeId, payload) => {
      toast.error(
        tV4('generateDesk.failed', {
          reason: errText.generation(payload, tErrors('common.unexpected')),
        }),
      )
    },
  })

  /* ── 落物 ────────────────────────────────────────────────────────────── */
  const dnd = useWorkbenchDndV4({ graph, pasteEnabled: !heavyOverlayOpen })
  const rosterDrop = useWorkbenchRosterDropV4(graph)

  /**
   * 文本卡工具条的「生图 / 生镜头」与画中框的 ⌘↵（§8）。
   *
   * 在文本卡**右侧**落一张空的生成卡，并把这段文本连进它的 `text` 槽 —— 落点
   * 走引擎的 `placeBeside`（右边第一个空位，§7 摆放 A「让位」），⛔ 不为这条路径
   * 另编一个偏移。
   *
   * ⚠ 两条 op 走 `dispatchBatch` 而不是 `addNode` + `connect`：后者是**两个**
   * 撤销条目，用户按一次 ⌘Z 只撤掉连线、留下一张孤零零的空卡。批内 `connect`
   * 认得 `add_node` 的别名（`refs`），所以「建卡 + 连线」是一步意图、一次撤销。
   */
  const deriveFromText = useCallback(
    (nodeId: string, action: NodeTextDeriveAction) => {
      const source = graph.nodes.find((node) => node.id === nodeId)
      if (!source) return
      const ops = buildTextDeriveOps(
        source,
        action,
        (card) => graph.placeBeside(source.id, [card])?.[0],
      )
      if (!ops) return

      const created = graph.dispatchBatch(ops).createdNodeIds[0]
      if (created) focusNode(created)
    },
    [graph, focusNode],
  )

  /**
   * 文本卡助手栏投便条时**把助手打开**。
   *
   * ⚠ 「打开助手」这个开关只有外壳拿得到 —— 面板收着时用户看不见回答，
   * 而他刚在文本卡上点了发送。
   * ⛔ 这里**不取走**那张便条：取走要拼消息、要会话，那是面板的事；两处都取
   * 会变成一场赛跑，谁先跑到谁把便条吃掉。消费在
   * `features/canvas/hooks/use-canvas-operator-requests.ts`（挂在 dock 外壳上）。
   */
  useEffect(
    () =>
      subscribeCanvasTextAssist(() => {
        setAssistantOpen(true)
      }),
    [],
  )

  /* ── 快捷键（**唯一**一份，Provider 那份因为收到 graph 自动让位）───── */
  const onEscape = useCallback((): boolean => {
    if (paletteOpen) {
      setPaletteOpen(false)
      return true
    }
    if (paneMenu) {
      setPaneMenu(null)
      return true
    }
    if (quickAdd) {
      setQuickAdd(null)
      return true
    }
    if (activePanel) {
      setActivePanel(null)
      return true
    }
    if (assistantOpen && assistantExpanded) {
      setAssistantExpanded(false)
      return true
    }
    if (assistantOpen) {
      setAssistantOpen(false)
      return true
    }
    if (reviewMode.active) {
      reviewMode.exit()
      return true
    }
    return false
  }, [
    paletteOpen,
    paneMenu,
    quickAdd,
    activePanel,
    setActivePanel,
    assistantOpen,
    assistantExpanded,
    reviewMode,
  ])

  /**
   * 所有加节点路（加节点菜单的五个入口 / 键盘 T·I·A·V / ⌘K）的**同一个**落点函数。
   * ⚠ 身份读 `CANVAS_ADD_CATALOG` 的 `intent.v4`，⛔ 不在任一条路上另推一遍。
   * 双击 / 右键带指针处的画布坐标，其余不带 = 落在可见区。
   */
  /**
   * 落点 + 选中 + 镜头（owner 2026-11-18 真机：第二张落到底栏后面、视口外）：先在
   * 看得见的那一块里找空位，一屏放不下才往外放并把镜头挪过去；落下即选中。见
   * `use-canvas-add-in-view.ts` 头注。
   */
  const revealNewCard = useCallback(
    (target: Viewport) => animateCameraTo(beginCameraMove(), target),
    [animateCameraTo, beginCameraMove],
  )
  const addInView = useCanvasAddInView({
    graph,
    readStage: readCameraStage,
    getViewport,
    safeLeftPx,
    revealViewport: revealNewCard,
  })
  const { addIntent, selectWhenReady } = addInView
  const addNodeFromIntent = useCallback(
    (intentId: CanvasAddIntentId, position?: XYPosition) => {
      const nodeId = addIntent(intentId, position)
      setQuickAdd(null)
      setPaneMenu(null)
      if (nodeId) lastCreatedRef.current = [nodeId]
    },
    [addIntent],
  )

  /**
   * 底栏 ＋ 菜单 / 空画布引导菜单 / 侧栏「添加节点」面板 / 键盘 T/I/A/V / ⌘K：
   * 没有指针位置，落在**可见区**中央。
   */
  const addNodeAtViewportCenter = useCallback(
    (intentId: CanvasAddIntentId) => addNodeFromIntent(intentId),
    [addNodeFromIntent],
  )

  /**
   * 左侧面板里**点一下**素材 —— 落到视口中央（与键盘 T/I/A/V 同一个落点）。
   *
   * ⚠ 面板里已有拖投，这一条是**另一只手**：触屏没有 `dragstart`，桌面上从缩略图
   * 起手的拖拽又常被浏览器接管成「拖一张图片」（owner 2026-09-12 真机：拖不进去）。
   */
  const placeMediaAtViewportCenter = useCallback(
    (payload: ShellMediaDragPayload) => {
      const rect = canvasRef.current?.getBoundingClientRect()
      dnd.placeMediaAtFlow(
        payload,
        screenToFlowPosition(
          rect
            ? {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              }
            : { x: 0, y: 0 },
        ),
      )
    },
    [dnd, screenToFlowPosition],
  )

  /** 画布上已经有卡的角色（一个角色一张）。 */
  const placedCharacterIds = useMemo(
    () =>
      new Set(
        graph.nodes.flatMap((node) =>
          node.data.kind === NODE_MEDIA_KIND_IDS.image && node.data.characterId
            ? [node.data.characterId]
            : [],
        ),
      ),
    [graph.nodes],
  )

  /**
   * 左侧「历史对话」那一格（owner 2026-10-08 原型四格）：数据是操作员 dock 那一份历史的
   * **只读发布**（`useStudioOperatorHistoryView`），⛔ 画布里不再调一次
   * `useStudioOperatorHistory`（第二个实例会再认领作用域、再挂一条落库防抖）。点一条 =
   * 载回那条线程并打开助手。打开这一格时刷新一次列表（与头部标题下拉同一个时机）。
   */
  const operatorHistory = useStudioOperatorHistoryView()
  const historyPanelOpen = activePanel === CANVAS_SHELL_PANEL_IDS.history
  const refreshOperatorSessions = operatorHistory?.refreshSessions
  useEffect(() => {
    if (historyPanelOpen) refreshOperatorSessions?.(true)
  }, [historyPanelOpen, refreshOperatorSessions])
  const historySessions = useMemo(
    () =>
      (operatorHistory?.sessions ?? []).map((session) => ({
        id: session.id,
        title: session.title?.trim() || tHistory('new'),
        updatedAt: session.updatedAt,
        messages: [],
      })),
    [operatorHistory?.sessions, tHistory],
  )
  const selectHistorySession = useCallback(
    (sessionId: string) => {
      const session = operatorHistory?.sessions.find(
        (candidate) => candidate.id === sessionId,
      )
      if (session) operatorHistory?.selectSession(session)
      setAssistantOpen(true)
    },
    [operatorHistory],
  )

  /**
   * 左栏角色库点一位（画布用角色 ④）：已在画布上 = 定位到她；否则落到视口中央，
   * 身份（`characterId`）在建卡同一步写进去 —— 一次撤销就能拿掉。
   */
  /**
   * 左栏点一位 = 落下**并选中**（画板 L3）。⚠ 新节点要等渲染层在下一次提交里派生
   * 出来才选得上 —— 同一个事件里选，会被派生那一步覆盖成未选（`selectWhenReady`，
   * 与加节点那几条路共用 `useCanvasAddInView` 里的同一个待选位）。
   */
  const placeCharacter = useCallback(
    (card: CharacterCardRecord) => {
      const existing = graph.nodes.find(
        (node) =>
          node.data.kind === NODE_MEDIA_KIND_IDS.image &&
          node.data.characterId === card.id,
      )
      if (existing) {
        // 画板 S3：平移到她并选中。
        focusNode(existing.id)
        graph.onRfNodesChange([
          ...graph.selectedNodeIds
            .filter((id) => id !== existing.id)
            .map((id) => ({ id, type: 'select' as const, selected: false })),
          { id: existing.id, type: 'select', selected: true },
        ])
        return
      }
      const rect = canvasRef.current?.getBoundingClientRect()
      const center = screenToFlowPosition(
        rect
          ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          : { x: 0, y: 0 },
      )
      const nameTaken = graph.nodes.some((node) => node.data.name === card.name)
      const nodeId = graph.addNode(
        NODE_MEDIA_KIND_IDS.image,
        NODE_V4_IMAGE_SUBTYPE_IDS.character,
        {
          position: {
            x: center.x - NODE_V4_CARD.collapsedWidth / 2,
            y: center.y - NODE_V4_CHARACTER_CARD.imageHeight / 2,
          },
          characterId: card.id,
          ...(nameTaken ? {} : { name: card.name }),
        },
      )
      if (nodeId) {
        lastCreatedRef.current = [nodeId]
        selectWhenReady(nodeId)
      }
    },
    [focusNode, graph, screenToFlowPosition, selectWhenReady],
  )

  /**
   * 角色页「用她 ▾ → 放进画布」的深链：`?project=<id|new>&character=<id>`（画板 S5）。
   * 先切到那块画布（`new` = 以她的名字新建一块），切过去之后的那一次提交里再把她
   * 落下（`placeCharacter` 本身幂等：她已在画布上就只是定位并选中），最后把两个参数
   * 从地址栏拿掉，刷新不再触发。
   */
  const characterLibrary = useCharacterLibrary()
  const handoffProject = searchParams.get('project')
  const handoffCharacter = searchParams.get(STUDIO_CHARACTER_QUERY)
  /** 这一次深链处理到哪了。⚠ 按 `project:character` 记：清地址栏参数后 `useSearchParams`
   *  晚一拍才变，那一拍里 effect 还会再进来一次 —— 没有「已落」这一格就会反复定位 +
   *  选中，选中改图又触发 effect，成了死循环（真机实测：画布报 Maximum update depth）。 */
  const handoffRef = useRef<{
    key: string
    target: string | null
    done: boolean
  } | null>(null)
  useEffect(() => {
    if (!store.isHydrated || !handoffProject || !handoffCharacter) return
    const key = `${handoffProject}:${handoffCharacter}`
    if (handoffRef.current?.key !== key) {
      handoffRef.current = { key, target: null, done: false }
    }
    const handoff = handoffRef.current
    if (handoff.done) return
    const finish = () => {
      handoffRef.current = { ...handoff, done: true }
      const rest = new URLSearchParams(searchParams.toString())
      rest.delete('project')
      rest.delete(STUDIO_CHARACTER_QUERY)
      const query = rest.toString()
      window.history.replaceState(
        null,
        '',
        query
          ? `${window.location.pathname}?${query}`
          : window.location.pathname,
      )
    }
    const card = characterLibrary.find(handoffCharacter)
    if (!card) {
      // 拉回过一次还找不到 = 她已经不在库里了：只清参数，⛔ 不落一张读不到的卡。
      if (characterLibrary.loaded) finish()
      return
    }
    if (handoff.target === null) {
      if (handoffProject === CANVAS_NEW_PROJECT_QUERY_VALUE) {
        handoffRef.current = {
          ...handoff,
          target: store.createProject(card.name),
        }
        return
      }
      const known = store.projects.some(
        (project) => project.id === handoffProject,
      )
      // 那块画布已经没了：落在眼前这块上。
      const target = known ? handoffProject : store.currentProject.id
      handoffRef.current = { ...handoff, target }
      if (store.currentProject.id !== target) {
        store.switchProject(target)
        return
      }
    }
    if (store.currentProject.id !== handoffRef.current.target) return
    placeCharacter(card)
    finish()
  }, [
    characterLibrary,
    handoffCharacter,
    handoffProject,
    placeCharacter,
    searchParams,
    store,
  ])

  /**
   * 三条加节点路里那颗**上传**（S7 §7 owner 追加）。
   *
   * 参数是**视口坐标**的落点（双击 / 右键那一下按在哪），省略 = 视口中心（键盘
   * ⌘U 与 ⌘K 没有指针位置）。系统对话框是异步的，所以落点先记进 ref —— 菜单在
   * 用户挑文件之前就关掉了。
   *
   * ⚠ 真正落物走 `dnd.dropFiles`（拖入 / 粘贴同一条），⛔ 不另写上传。
   */
  const openUpload = useCallback((screenPoint?: XYPosition) => {
    uploadPointRef.current = screenPoint ?? null
    setQuickAdd(null)
    setPaneMenu(null)
    uploadInputRef.current?.click()
  }, [])

  /**
   * 「适应」：底栏那颗、Shift+1、「回到内容」都走这里，与打开项目时的自动适应**同一个
   * 算式**（`fitCanvasProject`），⛔ 不再各用一套参数（见那里的头注）。
   */
  const fitAllNodes = useCallback(() => {
    const sequence = beginCameraMove()
    whenCameraReady(sequence, () => {
      const stage = readCameraStage()
      if (!stage) return false
      const nodes = cameraGraphRef.current.nodes.map((node) =>
        readCameraNode(node.id),
      )
      if (nodes.length === 0) return true
      if (nodes.some((node) => node === null)) return false
      animateCameraTo(
        sequence,
        fitCanvasProject(
          stage,
          nodes as CanvasCameraNode[],
          getViewport().zoom,
        ),
      )
      return true
    })
  }, [
    animateCameraTo,
    beginCameraMove,
    getViewport,
    readCameraNode,
    readCameraStage,
    whenCameraReady,
  ])

  useWorkbenchShortcutsV4({
    graph,
    onGenerateSelected: generateNodes,
    onTidyLayout: graph.tidyLayout,
    onEscape,
    onQuickAdd: addNodeAtViewportCenter,
    onFitView: fitAllNodes,
    onOpenCommandPalette: () => setPaletteOpen(true),
    onCreateProject: () => setProjectDialogMode('create'),
    onOpenUpload: () => openUpload(),
    enabled: !heavyOverlayOpen,
  })

  /* ── 动作出口（v4 实现，替掉 ③d-4 之前那个 v3 适配器）──────────────── */
  /* ── 剪辑台 · 全屏模式（S8 · spec §6）────────────────────────────────── */
  /**
   * ⚠ 模式是**本地 state + history 改参**，⛔ 不走 `router.push`：Next 的导航会让
   * 这棵树重挂，画布视口与选中就没了 —— 而「退出即回到刚才那个地方」正是剪辑台
   * 做成模式而不是新页的全部理由。URL 上仍然有 `?mode=edit`，刷新 / 分享都还在。
   */
  const [editMode, setEditMode] = useState(
    () => searchParams.get(EDIT_DESK_MODE_PARAM) === EDIT_DESK_MODE_VALUE,
  )
  /**
   * 剪辑台此刻是否真的画出来。从外壳里点开库（画廊 / 素材 / 我的主页…）是软跳转 + 拦截
   * 路由：画布留在 `children` 里**不卸载**，库在 `@library` 那一格叠上来（见 `(shell)/layout.tsx`）。
   * 而台面是 portal 到 body 的 `fixed inset-0 z-canvas-workspace` —— 不卸掉它就盖在库上面，
   * 地址栏已经是 /library/… 屏幕上还是剪辑台（2026-11-17 生产实测）。库叠着时卸掉台面；
   * `editMode` 不清：后退回画布时那条历史记录本来就带 `?mode=edit`，台面原样回来。
   */
  const pathname = usePathname()
  const editDeskVisible =
    editMode && studioShellRouteKind(pathname) !== 'library'
  /** 「进剪辑台」带进来的那几张卡（台面开起来就先追加进 V 轨）。 */
  const [editDeskSeed, setEditDeskSeed] = useState<readonly string[]>([])

  const writeModeParam = useCallback((mode: string | null) => {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (mode) {
      url.searchParams.set(EDIT_DESK_MODE_PARAM, mode)
    } else {
      url.searchParams.delete(EDIT_DESK_MODE_PARAM)
    }
    window.history.replaceState(null, '', url.toString())
  }, [])

  const openEditDesk = useCallback(
    (nodeIds?: readonly string[]) => {
      setEditDeskSeed(nodeIds ?? [])
      setEditMode(true)
      writeModeParam(EDIT_DESK_MODE_VALUE)
    },
    [writeModeParam],
  )

  /**
   * 镜头表卡（H1，owner 2026-11-06）：项目级一张，坐在画布上。
   * 新建菜单 / ⌘K 的同一个入口 —— 还没有表就建一张（`set_shotlist` 带上 `board`，一步撤销），
   * 已经有了就把镜头移过去。⛔ 不建第二张。
   * 落点：画布上已有卡 = 所有卡的包围盒正下方隔一道沟（表在 z 序最底层，⛔ 落在卡底下会被
   * 卡盖住、格子点不到）；空画布 = 视口中央。建完镜头跟过去。
   */
  const createOrGoToShotTable = useCallback(() => {
    const shotlist = graph.readState().shotlist
    if (shotlist?.board) {
      focusNode(SHOT_TABLE_BOARD.nodeId)
      return
    }
    let board: { x: number; y: number }
    const cardIds = graph.nodes.map((node) => node.id)
    if (cardIds.length > 0) {
      const bounds = getNodesBounds(cardIds)
      board = {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y + bounds.height + SHOT_TABLE_BOARD.gapPx),
      }
    } else {
      const rect = canvasRef.current?.getBoundingClientRect()
      const center = rect
        ? screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          })
        : { x: 0, y: 0 }
      board = {
        x: Math.round(center.x - SHOT_TABLE_BOARD.widthPx / 2),
        y: Math.round(center.y - SHOT_TABLE_BOARD.gapPx),
      }
    }
    const ok = graph.dispatch({
      op: NODE_ASSISTANT_OP_V4_IDS.setShotlist,
      shotlist: { ...(shotlist ?? {}), board },
    })
    if (ok && cardIds.length > 0) focusNode(SHOT_TABLE_BOARD.nodeId)
  }, [graph, focusNode, getNodesBounds, screenToFlowPosition])

  /*
   * 加节点菜单（`CanvasAddMenu`）交出来的动作：底栏 ＋ / 空画布引导用「可见区」那份；
   * 双击 / 右键的 `onAdd` / `onUpload` 带各自的指针坐标，另两件与可见区相同、顺手收菜单。
   */
  const pickFromLibrary = useCallback(() => {
    setQuickAdd(null)
    setPaneMenu(null)
    setActivePanel(CANVAS_SHELL_PANEL_IDS.library)
  }, [setActivePanel])
  const pointerShotTable = useCallback(() => {
    setQuickAdd(null)
    setPaneMenu(null)
    createOrGoToShotTable()
  }, [createOrGoToShotTable])
  const viewportAddMenu = useMemo<CanvasAddMenuActions>(
    () => ({
      onAdd: addNodeAtViewportCenter,
      onUpload: () => openUpload(),
      onPickFromLibrary: pickFromLibrary,
      onShotTable: createOrGoToShotTable,
    }),
    [
      addNodeAtViewportCenter,
      openUpload,
      pickFromLibrary,
      createOrGoToShotTable,
    ],
  )

  /**
   * 表上「+ 加一镜」/ 空表「自己写」：长一张镜号顺延的镜头卡。落点 = 最后一镜右边第一个空位
   * （`placeBeside`）；表里还没有镜 = 表右边隔一道沟。镜头 ⛔ 不跟过去 —— 人还在表上写。
   */
  const addShotFromTable = useCallback(() => {
    const shots = listShotTableNodes(graph.nodes)
    const last = shots[shots.length - 1]
    const board = graph.readState().shotlist?.board
    const position = last
      ? graph.placeBeside(last.id, [
          {
            kind: NODE_MEDIA_KIND_IDS.video,
            subtype: NODE_V4_VIDEO_SUBTYPE_IDS.shot,
          },
        ])?.[0]
      : board
        ? {
            x: board.x + SHOT_TABLE_BOARD.widthPx + SHOT_TABLE_BOARD.gapPx,
            y: board.y,
          }
        : undefined
    const nodeId = graph.addNode(
      NODE_MEDIA_KIND_IDS.video,
      NODE_V4_VIDEO_SUBTYPE_IDS.shot,
      {
        shotNo: nextShotNo(graph.nodes),
        ...(position ? { position } : {}),
      },
    )
    if (nodeId) lastCreatedRef.current = [nodeId]
  }, [graph])

  /**
   * 表上「回到这张卡」/ 素材弹层「在画布上看它」：定位并选中那张卡。
   * ⚠ 表的选中态不在图引擎里（`useShotTableRfNode` 本地持有），`clearSelection` 清不到它 ——
   * 走 RF 的 `triggerNodeChanges` 让 CanvasV4 的分路把表取消选中，否则 Delete 会连表带卡一起删。
   */
  const locateShotFromTable = useCallback(
    (nodeId: string) => {
      flowStore
        .getState()
        .triggerNodeChanges([
          { id: SHOT_TABLE_BOARD.nodeId, type: 'select', selected: false },
        ])
      focusNode(nodeId)
      graph.onRfNodesChange([{ id: nodeId, type: 'select', selected: true }])
    },
    [flowStore, focusNode, graph],
  )

  /**
   * 拉片（H4a）的那张纸挂在这里（画布外）：`open` = 正在拉哪张片段卡；`waiting` = 刚点了
   * 「上传一段视频 / 从素材库选」，等新片段卡落到画布上那一刻接着开纸（`before` = 当时画布上
   * 已有的卡）。⚠ 「等到了」是从 `graph.nodes` 现推的，⛔ 不在 effect 里 setState。
   */
  const [pullHost, setPullHost] = useState<
    | { readonly kind: 'open'; readonly clipId: string; readonly nonce: number }
    | {
        readonly kind: 'waiting'
        readonly before: ReadonlySet<string>
        readonly nonce: number
      }
    | null
  >(null)
  const waitingClipId =
    pullHost?.kind === 'waiting'
      ? graph.nodes.find(
          (node) => !pullHost.before.has(node.id) && isPullSourceNode(node),
        )?.id
      : undefined
  const pullRequest = useMemo<ShotPullRequest | null>(() => {
    if (pullHost?.kind === 'open') {
      return { clipId: pullHost.clipId, nonce: pullHost.nonce }
    }
    if (pullHost?.kind === 'waiting' && waitingClipId) {
      return { clipId: waitingClipId, nonce: pullHost.nonce }
    }
    return null
  }, [pullHost, waitingClipId])
  // 等了 5 分钟没等到（关了文件框 / 素材库没挑）就不等了 —— 免得之后随手拖进来的片子自己开纸。
  useEffect(() => {
    if (pullHost?.kind !== 'waiting' || waitingClipId) return
    const waiting = pullHost
    const timer = window.setTimeout(
      () => setPullHost((current) => (current === waiting ? null : current)),
      5 * 60 * 1000,
    )
    return () => window.clearTimeout(timer)
  }, [pullHost, waitingClipId])

  const openPull = useCallback((clipId: string) => {
    setPullHost({ kind: 'open', clipId, nonce: Date.now() })
  }, [])
  const waitForPullSource = useCallback(() => {
    setPullHost({
      kind: 'waiting',
      before: new Set(graph.readState().nodes.map((node) => node.id)),
      nonce: Date.now(),
    })
  }, [graph])
  const closePull = useCallback(() => setPullHost(null), [])

  /**
   * 读镜（H4b）挂在工作台：拉片纸关了、表卡滚出视口都照读。一批读回来 = 一次 `dispatchBatch`
   * = 一步撤销；读镜不扣点（用户自己的 Gemini key），⛔ 不走 `generate`。
   */
  const shotReading = useShotReading(graph)
  const startShotReading = shotReading.start
  const uiLocale = useLocale()
  const readLocale = isAppLocale(uiLocale) ? uiLocale : DEFAULT_LOCALE

  /**
   * 落到表里 · 追加（一次 `dispatchBatch` = 一步撤销）。落点：表里已有镜 = 最后一镜右边排开
   * （`placeBeside`）；还没有 = 表右边排开，第一镜和「+ 加一镜」落在同一个位置（表右缘隔
   * `SHOT_TABLE_BOARD.gapPx`），撞上别的卡就整行往下挪。⚠ 表不是 `state.nodes` 里的卡，
   * `placeBeside` 看不见它 —— 锚在参考片上会把新镜落进表底下（表在 z 序最底层，卡被盖住）。
   * toast 上带「撤销」。
   *
   * 勾了读镜（`read`）：落表那一批建出来的卡按 `plan.refs` → `createdRefs` 对回真 id，
   * 交给 `useShotReading` 一批一批读（⭐ 按卡 id 对回，⛔ 不按镜号：读的途中镜号会变）。
   */
  const landPull = useCallback(
    (
      clipId: string,
      ranges: readonly ShotDetectRange[],
      read: ShotPullReadChoice | null,
    ) => {
      const nodes = graph.readState().nodes
      const count = planShotPull({ nodes, clipNodeId: clipId, ranges }).added
        .length
      const shapes = Array.from({ length: count }, () => ({
        kind: NODE_MEDIA_KIND_IDS.video,
        subtype: NODE_V4_VIDEO_SUBTYPE_IDS.shot,
      }))
      const priorShot = listShotTableNodes(nodes)
        .filter((node) => node.data.shot?.ref?.nodeId !== clipId)
        .at(-1)
      const board = graph.readState().shotlist?.board
      let positions: readonly { x: number; y: number }[] | undefined
      if (count === 0) {
        positions = undefined
      } else if (priorShot || !board) {
        positions = graph.placeBeside(priorShot?.id ?? clipId, shapes)
      } else {
        const lookup = flowStore.getState().nodeLookup
        const occupied = nodes.map((node) => {
          const size = lookup.get(node.id)?.measured
          return {
            ...node.position,
            ...(size?.width && size.height
              ? { width: size.width, height: size.height }
              : estimateCardSize(node)),
          }
        })
        // 锚宽 = 表宽 + 沟 − 卡间距：`placeRowBeside` 的第一张落在「锚右缘 + 卡间距」。
        positions = placeRowBeside(
          occupied,
          {
            x: board.x,
            y: board.y,
            width:
              SHOT_TABLE_BOARD.widthPx +
              SHOT_TABLE_BOARD.gapPx -
              NODE_V4_CARD.derivedGap,
            height: 0,
          },
          shapes.map((shape) => estimateCardSize({ data: shape })),
          NODE_V4_CARD.derivedGap,
        )
      }
      const plan = planShotPull({
        nodes,
        clipNodeId: clipId,
        ranges,
        positionFor: (index) => positions?.[index],
      })
      setPullHost(null)
      if (plan.ops.length === 0) return
      const landed = graph.dispatchBatch(plan.ops)
      toast(t('shotTable.pull.landed', { count: plan.added.length }), {
        action: {
          label: t('shotTable.pull.undo'),
          onClick: () => graph.undo(),
        },
      })
      const clip = nodes.find((node) => node.id === clipId)
      const videoUrl = clip?.data.kind === 'video' ? clip.data.url : undefined
      if (!read || !videoUrl) return
      const targets: ShotReadTarget[] = plan.added.flatMap((range, index) => {
        const nodeId = landed.createdRefs[plan.refs[index] ?? '']
        return nodeId
          ? [{ nodeId, startSec: range.startSec, endSec: range.endSec }]
          : []
      })
      startShotReading({
        videoUrl,
        apiKeyId: read.apiKeyId,
        locale: readLocale,
        fields: read.fields,
        targets,
      })
    },
    [graph, flowStore, t, startShotReading, readLocale],
  )

  const shotTableReading = useMemo<NonNullable<ShotTableBoardValue['reading']>>(
    () => ({
      state: shotReading.state,
      stop: shotReading.stop,
      retry: shotReading.retry,
    }),
    [shotReading.state, shotReading.stop, shotReading.retry],
  )

  const shotTablePull = useMemo<NonNullable<ShotTableBoardValue['pull']>>(
    () => ({
      onPull: openPull,
      onUpload: () => {
        waitForPullSource()
        openUpload()
      },
      onLibrary: () => {
        waitForPullSource()
        setActivePanel(CANVAS_SHELL_PANEL_IDS.library)
      },
    }),
    [openPull, waitForPullSource, openUpload, setActivePanel],
  )

  const shotTableBoard = useMemo<ShotTableBoardValue>(
    () => ({
      state: graph.state,
      characterCards: characterLibrary.cards,
      projectName: store.currentProject.name,
      dispatch: graph.dispatch,
      dispatchBatch: graph.dispatchBatch,
      onAddShot: addShotFromTable,
      onLocate: locateShotFromTable,
      pull: shotTablePull,
      reading: shotTableReading,
    }),
    [
      graph.state,
      graph.dispatch,
      graph.dispatchBatch,
      characterLibrary.cards,
      store.currentProject.name,
      addShotFromTable,
      locateShotFromTable,
      shotTablePull,
      shotTableReading,
    ],
  )

  /**
   * 顶栏「剪辑台」/ ⌘K 开台时**带上当前选中的卡**（spec §6「多选视频卡后进剪辑台」）。
   *
   * ⚠ 不在这里挑种类：`addClips` 自己按卡的种类落 V / A 轨，落不进去的（文本 /
   * 图片 / 还没产物的空卡）它直接跳过。⛔ 这里再筛一遍就是把同一条规则写两处。
   */
  const openEditDeskWithSelection = useCallback(() => {
    openEditDesk(graph.selectedNodeIds)
  }, [openEditDesk, graph.selectedNodeIds])

  const exitEditDesk = useCallback(() => {
    setEditMode(false)
    setEditDeskSeed([])
    writeModeParam(null)
  }, [writeModeParam])

  /** 「回节点重生成这段」：关模式 + 定位并选中来源卡。 */
  const backToNodeFromEditDesk = useCallback(
    (nodeId: string) => {
      exitEditDesk()
      focusNode(nodeId)
      graph.onRfNodesChange([{ id: nodeId, type: 'select', selected: true }])
    },
    [exitEditDesk, focusNode, graph],
  )

  const actions = useMemo<NodeCanvasActions>(
    () => ({
      applyOp: async (op) => {
        graph.dispatch(op)
      },
      focusNode,
      focusGeneratedNodes,
      undo: graph.undo,
      // 视频卡 ⋯「加入剪辑台」走这条（spec §6「入口」的第三条）。
      openEditDesk,
      /**
       * 运行态**不进 op 表**（`NodeV4ActionsBridge` 例外 ①）：进度跳变不是用户的
       * 意图，给每一次跳变记一条撤销会把撤销栈冲垮。
       */
      setNodeRunState: (nodeId, runState) => {
        graph.setRunState(
          nodeId,
          runState === 'running'
            ? NODE_STATUS_IDS.running
            : runState === 'success'
              ? NODE_STATUS_IDS.done
              : NODE_STATUS_IDS.failed,
        )
      },
      appendImageVersions: (nodeId, outputs) => {
        // 编辑结果回本卡版本条：`setMedia` 是版本表唯一的写入点（带 url = 追加一版
        // 并切过去），与生成回填同一条路，⛔ 不另写一份追加逻辑。
        if (!graph.nodes.some((node) => node.id === nodeId)) return 0
        for (const output of outputs) {
          graph.setMedia(nodeId, {
            url: output.imageUrl,
            imageSource: NODE_STUDIO_IMAGE_OUTPUT_SOURCE_IDS.generated,
            ...(output.width ? { mediaWidth: output.width } : {}),
            ...(output.height ? { mediaHeight: output.height } : {}),
            ...(output.generationId
              ? { generationId: output.generationId }
              : {}),
          })
        }
        return outputs.length
      },
      spawnReference: (input) => {
        // 参考图喂给目标卡：落在它**左边**第一个空位（连线从左往右走）。
        const position = graph.placeBeside(
          input.targetNodeId,
          [
            {
              kind: NODE_MEDIA_KIND_IDS.image,
              subtype: NODE_V4_IMAGE_SUBTYPE_IDS.result,
            },
          ],
          'left',
        )?.[0]
        const id = graph.addNode(
          NODE_MEDIA_KIND_IDS.image,
          NODE_V4_IMAGE_SUBTYPE_IDS.result,
          position ? { position } : {},
        )
        if (!id) return null
        graph.setMedia(id, { url: input.media.url })
        // 接不进去就把新卡留着并回 `null` —— 调用方据此决定要不要在正文里留 `@`。
        return graph.connect(id, input.targetNodeId, NODE_SLOT_IDS.reference)
          ? id
          : null
      },
      listCanvasImageSources: (excludeNodeId) =>
        graph.nodes
          .filter(
            (node) =>
              node.id !== excludeNodeId &&
              node.data.kind === NODE_MEDIA_KIND_IDS.image &&
              typeof node.data.url === 'string',
          )
          .map((node) => ({
            nodeId: node.id,
            url:
              node.data.kind === NODE_MEDIA_KIND_IDS.image
                ? (node.data.url ?? '')
                : '',
            name: node.data.name,
            kind: node.data.kind,
            subtype: node.data.subtype,
          })),
      connectReferenceNode: (sourceNodeId, targetNodeId) => {
        const already = graph.edges.some(
          (edge) =>
            edge.source === sourceNodeId &&
            edge.target === targetNodeId &&
            edge.slot === NODE_SLOT_IDS.reference,
        )
        // 重复引用同样回 `true`：调用方问的是「它现在在不在槽里」。
        if (already) return true
        return graph.connect(
          sourceNodeId,
          targetNodeId,
          NODE_SLOT_IDS.reference,
        )
      },
      /**
       * 助手提案的执行口（③e）。
       *
       * ⚠ 走 `graph.dispatchBatch` 而不是逐条 `applyOp`：批内 `add_node` 的别名要
       * 让后面的 `connect` 认得出（`refs` 表），而逐条 dispatch 读的是同一 tick 里
       * 的旧 state —— 「新建角色 → 连到镜头」会连不上。返回的是**真实的账**，
       * ⛔ 不假装成功：一个只会变大的「已落 N 个」恰恰盖住了「一条都没落」。
       */
      runAssistantOps: async (planned) => {
        const result = graph.dispatchBatch(planned.map((entry) => entry.op))
        lastCreatedRef.current = [...result.createdNodeIds]
        return {
          applied: result.applied,
          skipped: result.skipped,
          failedConnects: result.failedConnects,
          createdNodeIds: [...result.createdNodeIds],
        }
      },
      reviewMode,
      regenerateForReview: async (nodeId, promptAppend) => {
        await generation.generateNode(
          nodeId,
          {
            nodes: graph.nodes,
            edges: graph.edges,
            shotlist: graph.state.shotlist,
          },
          promptAppend ? { prompt: promptAppend } : {},
        )
      },
    }),
    [
      graph,
      focusNode,
      focusGeneratedNodes,
      openEditDesk,
      reviewMode,
      generation,
    ],
  )

  /* ── 派生 ────────────────────────────────────────────────────────────── */
  const modelOptionsByKind = useMemo(
    () =>
      ({
        [NODE_MEDIA_KIND_IDS.image]:
          modelOptionsByType[NODE_TYPE_IDS.image] ?? [],
        [NODE_MEDIA_KIND_IDS.video]:
          modelOptionsByType[NODE_TYPE_IDS.seedance] ?? [],
        [NODE_MEDIA_KIND_IDS.audio]:
          modelOptionsByType[NODE_TYPE_IDS.voice] ?? [],
      }) satisfies Partial<Record<NodeWorkflowMediaKind, unknown[]>>,
    [modelOptionsByType],
  )

  /**
   * 每个节点**选得动**的模型 —— 画布快照里那一格（进度表 22）。
   *
   * ⚠ 不给的表现很具体：模型会编一个工作区里不存在的 id（真机上是
   * 「Animagine XL」）。⛔ 别在快照那一侧另查一份 —— 这里的 `modelOptionsByKind`
   * 就是节点卡自己那颗选择器读的同一份。
   */
  const availableModelsByNodeId = useMemo(() => {
    const byNode: Record<string, readonly string[]> = {}
    for (const node of graph.nodes) {
      // ⚠ 文本节点不选模型 —— 它没有生成落点（只能派生）。
      if (node.data.kind === NODE_MEDIA_KIND_IDS.text) continue
      const options = modelOptionsByKind[node.data.kind]
      if (options.length === 0) continue
      byNode[node.id] = options.map((option) => option.modelId)
    }
    return byNode
  }, [graph.nodes, modelOptionsByKind])

  /**
   * 助手「放大到 4K」（P6）：用户自己那把 fal key 跑同一条放大，结果追加成**这张卡
   * 的新版本**（owner 10-16 选「原卡新版本」，与手动放大同一条 `appendImageVersions`）。
   * 失败时卡回到原来的状态 —— 原图还在，⛔ 不把卡钉成失败。
   */
  const upscaleNode = useCallback(
    async (nodeId: string): Promise<StudioOperatorCanvasUpscaleOutcome> => {
      const node = graph.nodes.find((candidate) => candidate.id === nodeId)
      if (node?.data.kind !== NODE_MEDIA_KIND_IDS.image || !node.data.url) {
        return { status: 'failed', reason: tV4('upscale.noImage') }
      }
      const statusBefore = node.data.status ?? NODE_STATUS_IDS.idle
      graph.setRunState(nodeId, NODE_STATUS_IDS.running)
      const result = await canvasCapabilityRuntime.run({
        capability: 'upscale',
        target: {
          sourceUrl: node.data.url,
          ...(node.data.generationId
            ? { sourceGenerationId: node.data.generationId }
            : {}),
          sourceWidth: node.data.mediaWidth ?? 0,
          sourceHeight: node.data.mediaHeight ?? 0,
        },
        targetScale: '4x',
        modelId: canvasCapabilityRuntime.open('upscale').defaultModelId ?? '',
      })
      if (!result.success || result.outputs.length === 0) {
        graph.setRunState(nodeId, statusBefore)
        if (result.errorCode === 'MISSING_API_KEY') {
          return { status: 'missingKey' }
        }
        return {
          status: 'failed',
          reason: errText.generation(result, tV4('upscale.failed')),
        }
      }
      actions.appendImageVersions(nodeId, result.outputs)
      graph.setRunState(nodeId, NODE_STATUS_IDS.done)
      return { status: 'done' }
    },
    [actions, errText, graph, tV4],
  )

  /**
   * ⭐ **画布这个宿主**（进度表 22「一张脸」）—— 面板从这里读画布、往这里落 op。
   * 三份宿主实现的差别正好只有域 / 快照 / 落笔的手，见那个 hook 的头注。
   */
  const operatorHost = useCanvasOperatorHost({
    projectId: store.currentProject.id,
    nodes: graph.nodes,
    edges: graph.edges,
    ...(graph.state.edit ? { edit: graph.state.edit } : {}),
    selectedNodeIds: graph.selectedNodeIds,
    projectName: store.currentProject.name,
    availableModelsByNodeId,
    applyOp: graph.dispatch,
    dispatchBatch: graph.dispatchBatch,
    getApplyError,
    undo: graph.undo,
    generateNodes,
    upscaleNode,
    open: assistantOpen,
    setOpen: setAssistantOpen,
    onLocate: locateNode,
    ready: store.isHydrated,
  })

  /**
   * 剪辑台开着时，助手面板搬进台面（④ 方向 A「舞台」，owner 2026-09-28）：头像落在
   * 台面顶栏最右那一格，面板从右侧滑入、舞台让位。⚠ 只换落点，宿主的其余部分（域、
   * 快照、落笔）原样 —— 剪辑台就是画布的全屏模式。
   */
  const operatorHostForMode = useMemo(
    () =>
      editMode
        ? { ...operatorHost, anchor: EDIT_DESK_OPERATOR_ANCHOR }
        : operatorHost,
    [editMode, operatorHost],
  )

  const assistantMode = !assistantOpen
    ? 'closed'
    : assistantExpanded
      ? 'script'
      : 'chat'

  /**
   * 空白处的两个手势 → 同一份落点（相对画布容器的屏幕坐标 + 画布坐标）。
   * 双击在光标处弹加节点菜单、右键弹空白菜单（「添加节点 ›」子菜单 + 上传 + 粘贴 /
   * 整理 / 适配），⛔ 两者互斥（后开的把先开的关掉）。
   */
  const readPointerAnchor = useCallback(
    (event: ReactMouseEvent | MouseEvent): CanvasPointerAnchor => {
      const rect = canvasRef.current?.getBoundingClientRect()
      return {
        screen: {
          x: event.clientX - (rect?.left ?? 0),
          y: event.clientY - (rect?.top ?? 0),
        },
        client: { x: event.clientX, y: event.clientY },
        flow: screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      }
    },
    [screenToFlowPosition],
  )

  const onPaneDoubleClick = useCallback(
    (event: ReactMouseEvent) => {
      setPaneMenu(null)
      setQuickAdd(readPointerAnchor(event))
    },
    [readPointerAnchor],
  )

  const onPaneContextMenu = useCallback(
    (event: ReactMouseEvent | MouseEvent) => {
      event.preventDefault()
      setQuickAdd(null)
      setPaneMenu(readPointerAnchor(event))
    },
    [readPointerAnchor],
  )

  /**
   * 手机加节点抽屉（同一份 `CanvasAddMenu`）选了一项。镜头落在**镜头带末尾**
   * （`shotNo` 顺延）——⛔ 不落进散节点区，否则它在手机的镜头列表里根本不出现；
   * 其余九种落在散区（手机上没有视口，与上传同一个落点）。
   */
  const addFromMobileRail = useCallback(
    (intentId: CanvasAddIntentId) => {
      if (intentId === CANVAS_ADD_INTENT_IDS.videoShot) {
        const nodeId = graph.addNode(
          NODE_MEDIA_KIND_IDS.video,
          NODE_V4_VIDEO_SUBTYPE_IDS.shot,
          { shotNo: nextShotNo(graph.nodes) },
        )
        if (nodeId) lastCreatedRef.current = [nodeId]
        return
      }
      addNodeFromIntent(intentId, looseAreaSpawn(graph.nodes.length))
    },
    [graph, addNodeFromIntent],
  )

  /** 手机「从素材库选」：与桌面左侧素材库点一下同一张判据表、同一条落物。 */
  const placeAssetFromMobileRail = useCallback(
    (record: GenerationRecord) => {
      const nodeId = dnd.placeMediaAtFlow(
        {
          ...planNodeForOutput(record.outputType),
          url: record.url,
          name: resolveGenerationDisplayName(record),
          width: record.width,
          height: record.height,
        },
        looseAreaSpawn(graph.nodes.length),
      )
      if (nodeId) lastCreatedRef.current = [nodeId]
    },
    [dnd, graph.nodes.length],
  )

  /** 项目重命名 / 新建 / 复制 / 删除的两个弹窗 —— 桌面与手机镜头带共用。 */
  const projectDialogs = (
    <>
      <ProjectNameDialog
        open={projectDialogMode !== null}
        title={
          projectDialogMode === 'rename'
            ? t('projectDialog.renameTitle')
            : projectDialogMode === 'duplicate'
              ? tShell('project.duplicate')
              : t('projectDialog.createTitle')
        }
        placeholder={t('topbar.createProjectPrompt')}
        submitLabel={
          projectDialogMode === 'rename'
            ? t('projectDialog.renameSubmit')
            : t('projectDialog.createSubmit')
        }
        cancelLabel={t('projectDialog.cancel')}
        defaultValue={
          projectDialogMode === 'rename'
            ? store.currentProject.name
            : projectDialogMode === 'duplicate'
              ? tShell('project.duplicateSuffix', {
                  name: store.currentProject.name,
                })
              : t('projectNewDefaultName', {
                  n: store.projects.length + 1,
                })
        }
        onOpenChange={(open) => {
          if (!open) setProjectDialogMode(null)
        }}
        onSubmit={(name) => {
          if (projectDialogMode === 'rename') {
            store.renameCurrentProject(name)
          } else if (projectDialogMode === 'duplicate') {
            store.duplicateProject(store.currentProject.id, name)
          } else {
            store.createProject(name)
          }
          setProjectDialogMode(null)
        }}
      />
      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('projectDialog.deleteTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('topbar.deleteProjectConfirm', {
                name: store.currentProject.name,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('projectDialog.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                void store.deleteProject(store.currentProject.id)
                setDeleteConfirmOpen(false)
              }}
            >
              {t('projectDialog.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {pendingSelectionRunSummary ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingSelectionRun(null)
          }}
          variant="default"
          title={tV4('selectionRun.title', {
            count: pendingSelectionRunSummary.count,
          })}
          description={[
            pendingSelectionRunSummary.unpriced ===
            pendingSelectionRunSummary.count
              ? tV4('selectionRun.priceNone')
              : pendingSelectionRunSummary.unpriced > 0
                ? tV4('selectionRun.pricePartial', {
                    amount: formatUnitPriceAmount(
                      pendingSelectionRunSummary.total,
                    ),
                    unpriced: pendingSelectionRunSummary.unpriced,
                  })
                : tV4('selectionRun.priceAll', {
                    amount: formatUnitPriceAmount(
                      pendingSelectionRunSummary.total,
                    ),
                  }),
            tV4('selectionRun.order', {
              limit: CANVAS_SELECTION_RUN_MAX_CONCURRENT_NODES,
            }),
          ].join(' ')}
          cancelLabel={tV4('selectionRun.cancel')}
          confirmLabel={tV4('selectionRun.confirm', {
            count: pendingSelectionRunSummary.count,
          })}
          onConfirm={() => {
            const ids = pendingSelectionRun
            setPendingSelectionRun(null)
            if (ids) runSelection(ids)
          }}
        />
      ) : null}
    </>
  )

  /**
   * 手机端（< 768）**整个换成镜头带视图**（node-canvas-v2 §7.x，画板
   * `MobileCanvas.dc.html` 方向 A）。
   *
   * ⚠ 桌面 ReactFlow **不挂载** —— 手机上不摆自由画布，挂着它等于让一棵没人看的
   * 画布争 375 宽里的每一次布局与合成。所有钩子都在这一行之前调完，⛔ 别把这个
   * 分支往上挪。
   *
   * 剪辑台在手机上**只看不剪**（`readOnly`）：时间线不可拖、工具条与右栏不出，
   * 只留 预览 + 导出进度 + 下载成片。
   */
  /**
   * 助手面板（第 9f 步）：≥1024 由 `/studio` 外壳中间那一栏挂着，画布这里 ⛔ 再挂一份；
   * 更窄照旧挂在画布自己的助手槽里。
   */
  const benchDock =
    dockPlacement.owner === 'bench' ? <StudioOperatorDock /> : null

  if (isPhone) {
    return (
      <StudioOperatorHostProvider host={operatorHost}>
        <NodeCanvasActionsProvider value={actions}>
          <NodeV4Provider
            graph={graph}
            changedNodeIds={staleNodeIds}
            modelOptionsByKind={modelOptionsByKind}
            pendingUploads={dnd.pendingUploads}
            onFocusNode={focusNode}
            onDeriveFromText={deriveFromText}
            storyboard={storyboard}
            videoTrim={videoTrim}
          >
            {/* 手机上台框只是一块普通的流（没有高），镜头带是 `absolute inset-0`：
                高要自己按整屏扣掉顶栏拿（`h-page`），⛔ `size-full`（= 0 高，整屏白）。 */}
            <div className="node-workbench-v4 relative h-page w-full">
              <WorkbenchUploadStatus items={dnd.pendingUploads} />
              <CanvasMobileRail
                key={store.currentProject.id}
                projectPill={
                  <ShellProjectPill
                    projectName={pillProjectName}
                    projects={store.projects}
                    currentProjectId={store.currentProject.id}
                    isSaving={dnd.isUploading || store.isSaving}
                    onSwitchProject={store.switchProject}
                    onCreateProject={() => setProjectDialogMode('create')}
                    onRenameProject={() => setProjectDialogMode('rename')}
                    onDuplicateProject={() => setProjectDialogMode('duplicate')}
                    onDeleteProject={() => setDeleteConfirmOpen(true)}
                  />
                }
                assistant={benchDock}
                onAdd={addFromMobileRail}
                onUploadFiles={(files) =>
                  dnd.dropFilesAtFlow(files, looseAreaSpawn(graph.nodes.length))
                }
                onPlaceAsset={placeAssetFromMobileRail}
              />
              {editDeskVisible ? (
                <EditDesk
                  readOnly
                  state={graph.state}
                  projectId={store.currentProject.id}
                  dispatchBatch={graph.dispatchBatch}
                  mintId={mintEditId}
                  addNode={graph.addNode}
                  setMedia={graph.setMedia}
                  refreshProject={store.followNow}
                  canUndo={graph.canUndo}
                  onUndo={graph.undo}
                  onExit={exitEditDesk}
                  onBackToNode={backToNodeFromEditDesk}
                  initialNodeIds={editDeskSeed}
                  onInitialConsumed={() => setEditDeskSeed([])}
                  subscribeRemoteChange={subscribeDeskRemoteChange}
                  restoreState={restoreDeskState}
                />
              ) : null}
              {projectDialogs}
            </div>
          </NodeV4Provider>
        </NodeCanvasActionsProvider>
      </StudioOperatorHostProvider>
    )
  }

  return (
    <StudioOperatorHostProvider host={operatorHostForMode}>
      <NodeCanvasActionsProvider value={actions}>
        <CanvasWorkspaceLayout
          assistantMode={assistantMode}
          stageRef={canvasRef}
          stageStyle={getCanvasAppearanceCssVars(canvasAppearance)}
          reviewMode={reviewMode.active}
          frameOpen={graph.expandedNodeId !== null}
          /**
           * ⭐ 画布的助手**就是操作员面板本身**（进度表 22「一张脸」）。
           *
           * ⚠ 外面那层 `ShellAssistantFrame` 随旧 dock 一起退场：宽度记忆、收起态
           * 与拖宽都长在 `StudioOperatorDock` 自己身上（它同时挂在工作台与装配台，
           * 三处共用同一份行为）。留着它等于两层各管一半宽度 —— 那是「拖到一半
           * 弹回去」的形状。
           */
          assistant={editMode ? null : benchDock}
        >
          <IngestDragProviderV4
            nodes={graph.nodes}
            edges={graph.edges}
            onConnect={graph.connect}
          >
            <NodePromptDockTargetProvider value={promptDockTarget}>
              <NodeV4Provider
                graph={graph}
                changedNodeIds={staleNodeIds}
                safeLeftPx={safeLeftPx}
                modelOptionsByKind={modelOptionsByKind}
                pendingUploads={dnd.pendingUploads}
                onFocusNode={focusNode}
                onDeriveFromText={deriveFromText}
                storyboard={storyboard}
                videoTrim={videoTrim}
              >
                <div className="node-workbench-v4 contents">
                  <WorkbenchUploadStatus items={dnd.pendingUploads} />
                  {/* 助手打开时把画布推窄（§1 第 4 条 · 方向 B）：右边让出面板占的宽度，
                    ⛔ 面板盖在卡上。顶栏不在这一层里 —— 头像钉在顶栏右端，它得保持全宽。 */}
                  {/* 画布容器（`CANVAS_FOCUS_ROOT_ATTR`）：双击 / 右键菜单收起后焦点还到这里
                    （`useCanvasMenuFocusReturn`）。`tabIndex=-1` 只收程序焦点、不进 Tab 序；
                    整块画布不画焦点环。 */}
                  <motion.div
                    data-canvas-flow-area
                    {...{ [CANVAS_FOCUS_ROOT_ATTR]: '' }}
                    tabIndex={-1}
                    className="absolute inset-y-0 left-0 overflow-hidden outline-none"
                    style={
                      {
                        right: operatorYield,
                        backgroundColor: 'var(--canvas-surface)',
                        borderTopRightRadius:
                          'min(var(--radius-node), calc(var(--canvas-flow-yield) * 0.5))',
                        borderBottomRightRadius:
                          'min(var(--radius-node), calc(var(--canvas-flow-yield) * 0.5))',
                        boxShadow: flowOutline,
                        '--canvas-flow-yield': flowYieldPx,
                      } as MotionStyle
                    }
                  >
                    {/* 画布里的 chip 弹层与工作台同一颗「从 chip 放大」（§1 第 12 条），
                    尺寸走画布那一档（小一号）。 */}
                    <StudioChipDensityProvider value="compact">
                      <StudioChipZoomProvider value>
                        <ShotTableBoardProvider value={shotTableBoard}>
                          <CanvasV4
                            graph={graph}
                            toolMode={toolMode}
                            relationsCollapsed={relationsCollapsed}
                            canvasAppearance={canvasAppearance}
                            edgeSigning={edgeSigning}
                            onDrop={dnd.onDrop}
                            onDragOver={dnd.onDragOver}
                            onPullClip={openPull}
                            onPaneDoubleClick={onPaneDoubleClick}
                            onPaneContextMenu={onPaneContextMenu}
                            onNodeDragStart={(node) =>
                              rosterDrop.onNodeDragStart(
                                node as unknown as NodeV4,
                              )
                            }
                            onNodeDrag={(node, event) =>
                              rosterDrop.onNodeDrag(
                                node as unknown as NodeV4,
                                event.clientX,
                                event.clientY,
                              )
                            }
                            onNodeDragStopIntercept={(node, event) =>
                              rosterDrop.onNodeDragStop(
                                node as unknown as NodeV4,
                                event.clientX,
                                event.clientY,
                              )
                            }
                          />
                        </ShotTableBoardProvider>
                      </StudioChipZoomProvider>
                    </StudioChipDensityProvider>
                  </motion.div>
                  {/* 画布上只有一张空镜头表时也不算空：表自己有三条来路，引导页别盖上去。 */}
                  {graph.nodes.length === 0 && !graph.state.shotlist?.board ? (
                    <div
                      // 居中块（引导页在这一层里居中）：外壳「拉」时叠补偿平移。
                      {...studioShellPullAnchorProps('center')}
                      className="pointer-events-none absolute inset-x-4 bottom-24 top-20 z-canvas-selection flex items-center justify-center md:inset-x-8 md:bottom-16 md:top-24"
                    >
                      <NodeCanvasEmptyGuide
                        onChatOutline={() => {
                          setAssistantOpen(true)
                          setAssistantExpanded(true)
                        }}
                        addMenu={viewportAddMenu}
                      />
                    </div>
                  ) : null}
                  <CanvasPromptDock
                    regionLeftPx={canvasPromptDockRegionLeftPx({
                      panelOpen: activePanel !== null,
                    })}
                    frameOpen={graph.expandedNodeId !== null}
                    targetRef={setPromptDockTarget}
                  />
                  <motion.div
                    animate={{ opacity: graph.expandedNodeId === null ? 1 : 0 }}
                    transition={motionTransition('base', reduceMotion)}
                    inert={graph.expandedNodeId !== null}
                    aria-hidden={graph.expandedNodeId !== null}
                    className="pointer-events-none absolute inset-0 z-canvas-chrome"
                  >
                    <ShellTopBar
                      projectName={pillProjectName}
                      projects={store.projects}
                      currentProjectId={store.currentProject.id}
                      isSaving={dnd.isUploading || store.isSaving}
                      onSwitchProject={store.switchProject}
                      onCreateProject={() => setProjectDialogMode('create')}
                      onRenameProject={() => setProjectDialogMode('rename')}
                      onDuplicateProject={() =>
                        setProjectDialogMode('duplicate')
                      }
                      onDeleteProject={() => setDeleteConfirmOpen(true)}
                      onOpenEditDesk={openEditDeskWithSelection}
                      /* ⚠ 「助手」胶囊已从顶栏退场（D7b ④）：同一位置换成 Dock 自己
                       那颗人设头像，顶栏只为它留出右侧那一格（见 ShellTopBar 头注）。 */
                    />
                    <ShellSidePanels
                      activePanel={activePanel}
                      onActivePanelChange={setActivePanel}
                      nodeQuery={nodeQuery}
                      onNodeQueryChange={setNodeQuery}
                      onUpload={() => openUpload()}
                      onPlaceMedia={placeMediaAtViewportCenter}
                      placedCharacterIds={placedCharacterIds}
                      onPlaceCharacter={placeCharacter}
                      onAddNode={addNodeAtViewportCenter}
                      onAddShotTable={createOrGoToShotTable}
                      projectPanel={
                        // 项目胶囊弹层里那份列表，同一组出口（⛔ 不另写项目列表）。
                        <ShellProjectList
                          fill
                          projects={store.projects}
                          currentProjectId={store.currentProject.id}
                          onSwitchProject={store.switchProject}
                          onCreateProject={() => setProjectDialogMode('create')}
                          onRenameProject={() => setProjectDialogMode('rename')}
                          onDuplicateProject={() =>
                            setProjectDialogMode('duplicate')
                          }
                          onDeleteProject={() => setDeleteConfirmOpen(true)}
                        />
                      }
                      historyPanel={
                        <CanvasAssistantHistoryPanel
                          fill
                          sessions={historySessions}
                          activeSessionId={
                            operatorHistory?.currentSessionId ?? null
                          }
                          onSelect={selectHistorySession}
                        />
                      }
                    />
                    <ShellBottomBar
                      toolMode={toolMode}
                      onToolModeChange={setToolMode}
                      canUndo={graph.canUndo}
                      canRedo={graph.canRedo}
                      onUndo={graph.undo}
                      onRedo={graph.redo}
                      onTidyLayout={graph.tidyLayout}
                      onFitView={fitAllNodes}
                      activePanel={activePanel}
                      onTogglePanel={(panel) =>
                        setActivePanel(activePanel === panel ? null : panel)
                      }
                      addMenu={viewportAddMenu}
                    />
                    <CanvasBackToContent onFitView={fitAllNodes} />
                    {/* 双击 / 右键：卡落在按下去的那个画布坐标（`flow`）。 */}
                    <ShellPointerAddMenu
                      anchor={quickAdd}
                      onAddAt={addNodeFromIntent}
                      onUploadAt={openUpload}
                      onPickFromLibrary={pickFromLibrary}
                      onShotTable={pointerShotTable}
                      onClose={() => setQuickAdd(null)}
                    />
                    <ShellPaneMenu
                      anchor={paneMenu}
                      onAddAt={addNodeFromIntent}
                      onUploadAt={openUpload}
                      onPickFromLibrary={pickFromLibrary}
                      onShotTable={pointerShotTable}
                      onPaste={() => {
                        graph.pasteClipboard()
                        setPaneMenu(null)
                      }}
                      onTidyLayout={() => {
                        graph.tidyLayout()
                        setPaneMenu(null)
                      }}
                      onFitView={() => {
                        fitAllNodes()
                        setPaneMenu(null)
                      }}
                      onClose={() => setPaneMenu(null)}
                    />
                    <ShellCommandPalette
                      open={paletteOpen}
                      onOpenChange={setPaletteOpen}
                      nodes={graph.nodes}
                      projects={store.projects}
                      currentProjectId={store.currentProject.id}
                      onFocusNode={focusNode}
                      onAdd={addNodeAtViewportCenter}
                      onUpload={() => openUpload()}
                      onAskAssistant={() => {
                        setAssistantOpen(true)
                      }}
                      onOpenEditDesk={openEditDeskWithSelection}
                      hasShotTable={Boolean(graph.state.shotlist?.board)}
                      onShotTable={createOrGoToShotTable}
                      onSwitchProject={store.switchProject}
                      onManageChannels={openKeySettings}
                    />
                    <WorkbenchDocksV4 />
                    <ShotPullPaper
                      request={pullRequest}
                      nodes={graph.nodes}
                      onClose={closePull}
                      onLand={landPull}
                      onTrim={(clipId) => {
                        closePull()
                        locateShotFromTable(clipId)
                      }}
                    />
                    {/* 添加菜单「上传素材」的隐藏 input：菜单关掉后仍要在场接住系统
                    对话框的 change，所以挂宿主不挂菜单。 */}
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept={CANVAS_SHELL_UPLOAD_ACCEPT}
                      multiple
                      className="hidden"
                      onChange={(event) => {
                        const files = Array.from(event.target.files ?? [])
                        event.target.value = ''
                        if (files.length === 0) return
                        const at = uploadPointRef.current
                        uploadPointRef.current = null
                        const rect = canvasRef.current?.getBoundingClientRect()
                        dnd.dropFiles(
                          files,
                          at ?? {
                            x: (rect?.left ?? 0) + (rect?.width ?? 0) / 2,
                            y: (rect?.top ?? 0) + (rect?.height ?? 0) / 2,
                          },
                        )
                      }}
                    />
                  </motion.div>
                  {/* 剪辑台盖在外壳**之上**（S8）：画布留在 DOM 里只是被盖住，
                  退出时视口与选择原样还在。 */}
                  {editDeskVisible ? (
                    <EditDesk
                      state={graph.state}
                      projectId={store.currentProject.id}
                      dispatchBatch={graph.dispatchBatch}
                      mintId={mintEditId}
                      addNode={graph.addNode}
                      setMedia={graph.setMedia}
                      refreshProject={store.followNow}
                      canUndo={graph.canUndo}
                      onUndo={graph.undo}
                      onExit={exitEditDesk}
                      onBackToNode={backToNodeFromEditDesk}
                      initialNodeIds={editDeskSeed}
                      onInitialConsumed={() => setEditDeskSeed([])}
                      assistant={benchDock}
                      subscribeRemoteChange={subscribeDeskRemoteChange}
                      restoreState={restoreDeskState}
                    />
                  ) : null}
                  {projectDialogs}
                </div>
              </NodeV4Provider>
            </NodePromptDockTargetProvider>
          </IngestDragProviderV4>
        </CanvasWorkspaceLayout>
      </NodeCanvasActionsProvider>
    </StudioOperatorHostProvider>
  )
}
