'use client'

/**
 * v4 节点渲染需要的画布上下文（node-canvas-v2 §1 / §9.3）。
 *
 * ReactFlow 只把 `data` 递给节点组件，但 v4 的槽格要显示**上游节点的缩略**、
 * 拖线时要知道**当前源是谁**才能决定点不点亮——两件都要整张图。所以这里给一份
 * 只读上下文，⛔ 不在每个节点的 `data` 里塞一份图的拷贝（那会让每次连线都把所有
 * 节点标脏）。
 */

import { createContext, useContext, type ReactNode } from 'react'

import type { AudioClipSourceKind } from '@/constants/audio-options'
import type { NodeSlotId } from '@/constants/node-slots'
import type { NodeWorkflowMediaKind } from '@/constants/node-types'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import type { H3LatentsMetadata } from '@/lib/h3-latents'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type {
  NodeGenerationFailure,
  NodeV4,
  NodeV4GenerationParams,
  NodeWorkflowEdgeV4,
  NodeWorkflowShotlist,
  NodeWorkflowModelOption,
  NodeWorkflowModelSelection,
} from '@/types/node-workflow'
import type { NodeGraphV4CardShape } from '@/features/canvas/hooks/use-node-graph-v4'
import type { StoryboardSplitApi } from '@/features/canvas/hooks/use-storyboard-grid-split'

/**
 * 上传 / 生成回填的媒体补丁（C3c-① A 补进 schema 的那一组字段）。
 * ⚠ 字段集与 `NodeV4MediaMetaShape` 同源，⛔ 不在 UI 层另发明字段。
 */
export interface NodeV4MediaPatch {
  readonly generationFailure?: NodeGenerationFailure | undefined
  readonly url?: string
  readonly videoThumbnailUrl?: string
  readonly sizeBytes?: number
  readonly mediaWidth?: number
  readonly mediaHeight?: number
  readonly imageSource?: 'generated' | 'existing'
  readonly klingDraftExpiresAt?: string | undefined
  readonly h3Latents?: H3LatentsMetadata | undefined
  /**
   * 在飞 job id。⚠ 显式的 `undefined` 就是「清掉它」—— 所以 `setMedia` 用的是
   * 展开合并（`{...data, ...patch}`），⛔ 不能改成「过滤掉 undefined」的合并，
   * 那样终态永远清不掉这个字段。
   */
  readonly mediaJobId?: string | undefined
  /**
   * 一次出多张时：这一单开始在飞 / 已落地（成功、失败、取消都算）。⚠ 是对
   * `mediaBatchJobIds` 的**增删**，在引擎手里最新的 data 上做 —— 几单同一拍回来
   * 也不会互相盖掉。单枪仍写 `mediaJobId`（`pendingJobPatch` / `settledJobPatch`
   * 替调用方选）。
   */
  readonly addBatchJob?: string
  readonly settleBatchJob?: string
  readonly generationId?: string | undefined
  /**
   * 这一版从哪来（S5c，spec §4）。声音库「用这段」/ 素材库 / 上传会带；
   * 生成路径不带。落进 `outputs.versions[].source`，⋯ 菜单里读它显示一行只读来源。
   */
  readonly source?: {
    readonly kind: AudioClipSourceKind
    readonly label: string
    /** 声音库里那副嗓子（有它卡上才找得到封面）。 */
    readonly voiceId?: string
  }
}

/**
 * 一批 op 落完之后**只回一件事**：这一批新建了哪些节点（S6）。
 *
 * ⚠ 存在理由是「抽帧」这类动作：`add_node` 的载荷里没有 `url`（⛔ 让模型写地址等于
 * 让它编地址），所以新建的图片卡要靠 `onSetMedia(newId, …)` 回填 —— 而那个 id 只有
 * 批执行器知道（别名表在它身上）。⛔ 不给它加第二件事：这不是「一批的回执」，
 * 只是那一个缺口。返回 `void` 仍然合法（测试里的桩就是这么写的）。
 */
export type NodeV4BatchOutcome = void | {
  readonly createdNodeIds: readonly string[]
}

export interface NodeV4CanvasContextValue {
  readonly nodes: readonly NodeV4[]
  readonly edges: readonly NodeWorkflowEdgeV4[]
  /** 正在拖线的源节点 id（`null` = 没在拖）。决定哪些入口槽点亮。 */
  readonly draggingFrom: string | null
  /**
   * 「已变」：上游自本卡上次生成后变过的卡（卡名旁小点，派生不落库，
   * `lib/node-stale-upstream.ts`）。
   */
  readonly changedNodeIds: readonly string[]
  /** 就地展开的那一个节点（同一时刻最多一个，§2.3）。 */
  readonly expandedNodeId: string | null
  /**
   * 画布上当前选中的节点（ReactFlow 的选中集）。
   *
   * ⚠ 节点自己的 `selected` prop 只回答「我被选中了吗」，回答不了「一共选了
   * 几个」——而多选时每张卡都弹一条自己的工具条正是 v3 的老毛病。所以选中集
   * 整份给到卡里，`size >= 2` 时各卡收起自己的工具条（legacy `multiSelectActive`
   * 的同一条判据）。
   */
  readonly selectedNodeIds: readonly string[]
  /**
   * 安全区左界（画布局部 px，`canvasShellSafeLeftPx` 算好的）：浮层、弹层、定位都夹在它右边。
   * 左侧面板开着时变大。
   */
  readonly safeLeftPx?: number
  readonly pendingUploads?: readonly { id: string; name: string }[]
  onToggleExpanded(nodeId: string): void
  onSelectSlotVersion(nodeId: string, slot: NodeSlotId, versionId: string): void
  onDisconnectSlot(nodeId: string, slot: NodeSlotId, versionId: string): void
  /** 点槽内内容 = 高亮并平移到源节点（不是打开，避免误操作，§3.4）。 */
  onFocusNode(nodeId: string): void
  /**
   * **只选中**这一张（其余取消选中），⛔ 不动视口 —— 卡里派生出新卡后「建完自动选中
   * 新卡」用它（`onFocusNode` 只平移相机，不改选中）。宿主没接 = 不选。
   */
  onSelectNode?(nodeId: string): void
  onEditText(nodeId: string, body: string): void
  /** 文本节点工具条的五个派生动作（§8）。 */
  onDeriveFromText(nodeId: string, action: NodeTextDeriveAction): void

  /* ── 生成编排区（§2 展开态底部）需要的四件 ───────────────────────────
   * ⚠ 它们与上面六个回调**同一条路径**：都由 `NodeV4Provider` 落到
   * `applyNodeAssistantOpV4` 的 op 表上（`set_prompt` / `set_model` /
   * `set_params`），⛔ 不给编排区开一条自己的写入通道。`onSetMedia` 例外，
   * 见 Provider 里那条注释（助手不许塞 URL，它只走用户上传）。 */
  /** 每个 kind 可选的模型清单。空 = 该模态整栏不渲染（Hard Rule 8 的组级不可用）。 */
  readonly modelOptionsByKind: Partial<
    Record<NodeWorkflowMediaKind, NodeWorkflowModelOption[]>
  >
  onSetPrompt(nodeId: string, prompt: string): void
  /**
   * 此刻的图（含刚发出去、还没重渲染的 op）。发送那一下先 `onSetPrompt`（这一步才把
   * 正文里的 @ 落成连线）再生成 —— 生成要读这里，⛔ 用渲染闭包里的 `nodes` / `edges`
   * （第一次发送会漏掉刚 @ 的参考）。
   */
  readGraph(): {
    readonly nodes: readonly NodeV4[]
    readonly edges: readonly NodeWorkflowEdgeV4[]
    /** 镜头表的项目级设置（发送镜头卡时拼全片风格）。 */
    readonly shotlist?: NodeWorkflowShotlist
  }
  onSetModel(nodeId: string, model: NodeWorkflowModelSelection): void
  onSetParams(nodeId: string, params: NodeV4GenerationParams): void
  onSetMedia(nodeId: string, patch: NodeV4MediaPatch): void

  /**
   * 通用 op 出口：把**任意一条** v4 op 交给 Provider 的同一条路径
   * （`applyNodeAssistantOpV4` + 失败 toast）。
   *
   * ⚠ 存在理由：上面那些具名回调是「常用动作的短名」，但展开态还要发
   * `delete` / `clone` / `move_to_shot` / `connect` 这类**一次性**的 op，为每一条
   * 再加一个具名回调只会让契约越来越长。⛔ 但不要拿它绕开已有具名回调——
   * 同一个动作两个入口，撤销粒度就会漂。
   */
  onApplyOp(op: NodeAssistantOpV4): Promise<void> | void
  /**
   * **一批** op 一次落（`dispatchBatch`）。
   *
   * ⚠ 与「循环调 `onApplyOp`」不是一回事，这是它存在的全部理由：
   *   ① 批内 `add_node.ref` → 真 id 的**别名表**只在一批之内有效 ——「生镜头」
   *      要发 `[add_node video.shot(ref:'shot'), connect this→shot.firstFrame]`，
   *      循环发时第二条根本认不出那个刚建的节点。
   *   ② 一批 = **一个**撤销条目（§7）：循环发出去的是两条，用户要按两次撤销才
   *      能退回点之前的样子。
   */
  onApplyBatch(
    ops: readonly NodeAssistantOpV4[],
    /** 与新建节点同序的媒体，随整批撤销/重做。 */
    media?: readonly NodeV4MediaPatch[],
  ): NodeV4BatchOutcome | Promise<NodeV4BatchOutcome>
  /**
   * 按流向整理（`tidyByFlow`，§7 摆放 A）。⚠ 不是 op —— 它只动坐标、不动图的语义；
   * 整次记一条快照撤销（owner 2026-09-29：「整次一个 ⌘Z」）。
   */
  onTidyLayout(): void
  /**
   * 派生卡落在哪（§7 摆放 A「让位」，引擎的 `placeBeside`）：来源右边第一个空位，放不下
   * 往下找，几张一起排成一行。⛔ 卡片里再手算「右边 + 偏移」—— 那会叠在别的卡上。
   */
  onPlaceBeside(
    anchorId: string,
    cards: readonly NodeGraphV4CardShape[],
    side?: 'right' | 'left',
  ): readonly { readonly x: number; readonly y: number }[] | undefined

  /**
   * 撤销 / 重做（§7，走 op inverses）。
   *
   * ⚠ `canUndo` / `canRedo` 摆进契约是为了让入口能**置灰而不是消失**：一个时有时无
   * 的撤销键会让用户以为自己刚才那步没被记下来。
   */
  readonly canUndo: boolean
  readonly canRedo: boolean
  onUndo(): void
  onRedo(): void
  /**
   * 九宫格分镜的切开（§3）。宿主没接 = 这张图片卡上不出「切宫格」、也不出「没认出
   * 九宫格」那一句（预览 / 单测里的画布）。
   */
  readonly storyboard?: StoryboardSplitApi
  /**
   * 视频卡「裁剪」交给渲染层（node-canvas-v2 §4 shot）。宿主没接 = 卡上不出「裁剪」
   * （预览 / 单测里的画布没有项目可落卡）。
   */
  readonly videoTrim?: VideoTrimHostApi
}

/**
 * 「裁剪」要宿主给的两样东西。⚠ 新卡由**服务端**落进项目（owner 2026-11-05「服务器
 * 落卡」，与剪辑台导出同一条），浏览器只负责把最新一份拉回来 —— ⛔ 不在这里建卡。
 */
export interface VideoTrimHostApi {
  readonly projectId: string
  /** 服务端落完卡后立刻拉一次最新（`store.followNow`）。 */
  refresh(): void
}

export const NODE_TEXT_DERIVE_ACTIONS = [
  'shotImage',
  'video',
  'character',
  'background',
  'askAssistant',
] as const

export type NodeTextDeriveAction = (typeof NODE_TEXT_DERIVE_ACTIONS)[number]

const NodeV4CanvasContext = createContext<NodeV4CanvasContextValue | null>(null)

export function NodeV4CanvasProvider({
  value,
  children,
}: {
  value: NodeV4CanvasContextValue
  children: ReactNode
}) {
  return (
    <NodeV4CanvasContext.Provider value={value}>
      {children}
    </NodeV4CanvasContext.Provider>
  )
}

/**
 * ⚠ 缺 provider 时**抛错**，不给一份空默认值：空默认值会让槽格静默显示成「什么
 * 都没连」，而那正是最难查的一类画布 bug。
 */
export function useNodeV4Canvas(): NodeV4CanvasContextValue {
  const value = useContext(NodeV4CanvasContext)
  if (!value) {
    throw new Error(
      'useNodeV4Canvas must be used inside <NodeV4CanvasProvider>',
    )
  }
  return value
}

/**
 * 「拆出这一版」那条 op：新卡落在来源右边第一个空位（§7 摆放 A「让位」）。图片 / 视频 /
 * 音频三张卡的 ⋯ 共用，⛔ 各自再算一遍落点。
 */
export function splitVersionOp(
  canvas: Pick<NodeV4CanvasContextValue, 'onPlaceBeside'>,
  nodeId: string,
  data: NodeGraphV4CardShape,
  index: number,
): NodeAssistantOpV4 {
  const position = canvas.onPlaceBeside(nodeId, [data])?.[0]
  return {
    op: NODE_ASSISTANT_OP_V4_IDS.splitOutputVersion,
    target: nodeId,
    index,
    ...(position ? { position } : {}),
  }
}
