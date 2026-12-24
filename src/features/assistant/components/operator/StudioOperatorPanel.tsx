'use client'

/**
 * 操作员面板的**内容**（头部 / 线程 / 药丸 / 输入区）。外壳（宽度、收放、胶囊）
 * 在 `StudioOperatorDock.tsx`。
 *
 * 方向 C「工作日志」（`pages/assistant-shell.md` §11）：
 *  · 头部改**顶部进度带**（拍板 10 改口，~40px 钉住）——空闲时退化回
 *    「域 chip · 会话名 · ⋯ · 收起」，会话 / 历史 / 新对话全收进 ⋯
 *  · 对话流走**时间线沟**：左缘 1px 贯穿线 + 节点形状分级 + 会说话的两方挂头像
 *  · 连续工具步收成 **ToolGroup 一行**（结果优先、过程自动折叠）
 *  · 每轮改动后一张 **checkpoint 薄卡**（撤销二选：只回参数 / 连对话一起回）
 *  · **模型 chip 住输入框上方工具条明面**，点开是现有「自动路由」组件（拍板 11）——
 *    ⛔ 没有另行设计一个选择器：那件事 2026-08-19 出过生产事故（界面显示 GPT、
 *    实际打 Gemini），复用是唯一不会再犯的做法
 *  · 输入区双行：上行 📎 + 模型 chip + 「先问我」+ 工作态 ⏹，下行 输入框 + 发送（拍板 12）
 *  · 运行中回车 = **排队**（§3.1 ㉒，拍板 13 改口）——⛔ 「发送即插话」那条分支
 *    已删（切片 3a / §14「删掉什么」）：只有 ⏹ 才 abort
 *  · 三张「等你定」的卡钉在流末尾：计划 / 花钱硬确认 / 歧义反问单选（§4.1）
 */

import { StreamActivity } from '@/components/ui/stream-text'
import { buildMessageImageReferences } from '@/lib/studio-reference-mentions'
import {
  assistantKeySetupForError,
  assistantKeySetupOptionId,
  type AssistantKeySetupTarget,
} from '@/lib/assistant-key-setup'
import { StudioOperatorConfirmCard } from './StudioOperatorConfirmCard'
import { StudioOperatorQueueCard } from './StudioOperatorQueueCard'
import { StudioOperatorCharacterImagesCard } from './StudioOperatorCharacterImagesCard'
import { StudioOperatorCharacterProfileCard } from './StudioOperatorCharacterProfileCard'
import { StudioOperatorUpscaleCard } from './StudioOperatorUpscaleCard'
import { StudioOperatorLoraSetupCard } from './StudioOperatorLoraSetupCard'
import { StudioOperatorResultRow } from './StudioOperatorResultRow'
import { StudioOperatorOldChatBar } from './StudioOperatorOldChatBar'
import { flyImageToComposer } from '@/lib/fly-to-composer'
import { operatorTurnKnobOrigins } from '@/lib/studio-operator-confirm-origins'
import { locateStudioStageGeneration } from '@/lib/studio-stage-focus'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowUp,
  Box,
  Check,
  ChevronRight,
  Circle,
  Music,
  Play,
  RotateCw,
  Square,
  TriangleAlert,
  X,
} from '@/components/icons'
import {
  collectHistoryAnswerWebFinds,
  historyFindEntryId,
} from '@/lib/studio-operator-history'
import {
  collectOperatorAnswerSources,
  collectOperatorAnswerWebFinds,
  collectOperatorFindRefs,
  isOperatorWebFindFound,
  orderOperatorWebFinds,
  groupOperatorResearch,
  summarizeOperatorResearchBlock,
  groupOperatorHistoryTools,
  isOperatorResearchTool,
  placeOperatorRoundSummaries,
  shouldStickOperatorScroll,
  splitOperatorHistoryRounds,
  describeSystemSubjects,
  mergeOperatorSystemRuns,
  operatorRunningPhrase,
} from '@/lib/studio-operator-timeline'
import Image from 'next/image'
import { motion, useReducedMotion } from 'motion/react'
import { toast } from 'sonner'
import { useFormatter, useTranslations } from 'next-intl'

import {
  ASSISTANT_AUTO_REVIEW_ROUNDS,
  ASSISTANT_OPERATOR_CONFIRM_KIND_IDS,
  ASSISTANT_OPERATOR_STEP_STATUS_IDS,
  ASSISTANT_OPERATOR_TOOL_IDS,
} from '@/constants/assistant-operator'
import {
  NODE_ASSISTANT_OP_V4_IDS,
  type NodeAssistantOpV4Id,
} from '@/constants/node-assistant-ops'
import {
  STUDIO_OPERATOR_CONFIRM_STATUS_IDS,
  STUDIO_OPERATOR_HISTORY_OPEN_ROUNDS,
  STUDIO_OPERATOR_LIBRARY_PAGE_SIZE,
  STUDIO_OPERATOR_SHELL,
  STUDIO_OPERATOR_STREAMING,
  STUDIO_OPERATOR_SKIPPED_REJECT_REASONS,
  STUDIO_OPERATOR_UPLOAD_ACCEPT,
} from '@/constants/studio-assistant-operator'
import {
  ASSISTANT_PERSONA_DEFAULTS,
  ASSISTANT_ROUTE_MODEL_AUTO,
  type AssistantReasoningEffort,
} from '@/constants/assistant-persona'
import {
  getDefaultProviderConfig,
  getProviderLabel,
} from '@/constants/providers'
import { SPRING } from '@/constants/motion'
import { RuleChip } from '@/features/assistant/components/operator/RuleChip'
import { StudioOperatorAddMenu } from '@/features/assistant/components/operator/StudioOperatorAddMenu'
import { StudioOperatorEffortChip } from '@/features/assistant/components/operator/StudioOperatorEffortChip'
import { StudioOperatorModelChip } from '@/features/assistant/components/operator/StudioOperatorModelChip'
import { StudioOperatorSpecLine } from '@/features/assistant/components/operator/StudioOperatorSpecLine'
import { StudioOperatorCheckpointCard } from '@/features/assistant/components/operator/StudioOperatorCheckpointCard'
import {
  StudioOperatorChangedCards,
  type StudioOperatorChangedCard,
} from '@/features/assistant/components/operator/StudioOperatorChangedCards'
import { StudioOperatorHistoryItem } from '@/features/assistant/components/operator/StudioOperatorHistoryItem'
import {
  StudioOperatorChatVoice,
  StudioOperatorVoiceStrip,
} from '@/features/assistant/components/operator/StudioOperatorVoice'
import { StudioOperatorDomainMark } from '@/features/assistant/components/operator/StudioOperatorChatMark'
import { StudioOperatorLogItem } from '@/features/assistant/components/operator/StudioOperatorLogItem'
import { StudioOperatorWebCandidateGrid } from '@/features/assistant/components/operator/StudioOperatorWebCandidateGrid'
import { StudioOperatorWebVideoRow } from '@/features/assistant/components/operator/StudioOperatorWebVideoRow'
import {
  ASSISTANT_MENTION_GROUP_IDS,
  ASSISTANT_MENTION_KIND_IDS,
  ASSISTANT_MENTION_LIMITS,
  ASSISTANT_MENTION_SCOPE_IDS,
} from '@/constants/assistant-mention'
import { ASSISTANT_PROTOCOL_DOMAIN_IDS } from '@/constants/assistant-protocol'
import {
  MentionInput,
  type MentionInputHandle,
} from '@/components/ui/mention-input'
import { AssetSelectorDialog } from '@/features/assets'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import {
  StudioOperatorMessageBody,
  StudioOperatorUserText,
} from '@/features/assistant/components/operator/StudioOperatorMessageBody'
import {
  StudioOperatorReplyActions,
  StudioOperatorVersionSwitch,
} from '@/features/assistant/components/operator/StudioOperatorReplyActions'
import { useOperatorGreeting } from '@/features/assistant/hooks/use-operator-greeting'
import { toOperatorAnswerSources } from '@/features/assistant/components/operator/StudioOperatorAnswerSources'
import { StudioOperatorPinnedEvidence } from '@/features/assistant/components/operator/StudioOperatorPinnedEvidence'
import { StudioOperatorQuestionBlock } from '@/features/assistant/components/operator/StudioOperatorQuestionBlock'
import { StudioOperatorResearchProgress } from '@/features/assistant/components/operator/StudioOperatorResearchProgress'
import { StudioOperatorQueueBar } from '@/features/assistant/components/operator/StudioOperatorQueueBar'
import { StudioOperatorEmptyState } from '@/features/assistant/components/operator/StudioOperatorEmptyState'
import { StudioOperatorHomeLine } from '@/features/assistant/components/operator/StudioOperatorHomeLine'
import { StudioOperatorErrorBar } from '@/features/assistant/components/operator/StudioOperatorErrorBar'
import { StudioOperatorJumpToLatest } from '@/features/assistant/components/operator/StudioOperatorJumpToLatest'
import {
  StudioOperatorHeader,
  type StudioOperatorHeaderAvatar,
} from '@/features/assistant/components/operator/StudioOperatorHeader'
import {
  STUDIO_OPERATOR_CARD_KINDS,
  STUDIO_OPERATOR_SPEAKERS,
  StudioOperatorLiveStatus,
  StudioOperatorTimelineList,
  StudioOperatorTurns,
  type StudioOperatorThreadItem,
  StudioOperatorTimelineRow,
  type StudioOperatorCardKind,
} from '@/features/assistant/components/operator/StudioOperatorTimelineRow'
import { StudioOperatorSeatMotion } from '@/features/assistant/components/operator/StudioOperatorSeatMotion'
import { StudioOperatorResumeChip } from '@/features/assistant/components/operator/StudioOperatorResumeChip'
import {
  operatorAbsorbedThoughtOf,
  StudioOperatorLiveToolGroup,
  StudioOperatorToolGroup,
  type StudioOperatorAbsorbedThought,
} from '@/features/assistant/components/operator/StudioOperatorToolGroup'
import { StudioOperatorPromptNote } from '@/features/assistant/components/operator/StudioOperatorPromptNote'
import { StudioOperatorMentionMenu } from '@/features/assistant/components/operator/StudioOperatorMentionMenu'
import { StudioOperatorSkillMenu } from '@/features/assistant/components/operator/StudioOperatorSkillMenu'
import { StudioOperatorMentionCard } from '@/features/assistant/components/operator/StudioOperatorMentionCard'
import { openOperatorLightbox } from '@/features/assistant/components/operator/StudioOperatorLightbox'
import { DropOverlay } from '@/components/ui/drop-overlay'
import { BlurSwap } from '@/components/ui/blur-swap'
import { Button, buttonVariants } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { IconTooltip } from '@/components/ui/tooltip'
import { ResponsivePopoverPhoneCard } from '@/components/ui/responsive-popover'
import { useIsMobile } from '@/hooks/use-mobile'
import { readLibraryCardHands, useLibraryPills } from '@/hooks/use-library-view'
import { StudioOperatorPhoneAddCard } from '@/features/assistant/components/operator/StudioOperatorPhoneAddCard'
import {
  useStudioOperatorBenchPending,
  useStudioOperatorHost,
} from '@/contexts/studio-operator-host'
import { useStudioOperatorRestoredUndo } from '@/features/assistant/hooks/use-studio-operator-restored-undo'
import type { UseAssistantOperatorResult } from '@/features/assistant/hooks/use-assistant-operator'
import type { UseStudioOperatorHistoryResult } from '@/hooks/use-studio-operator-history'
import type { UseStudioOperatorUploadResult } from '@/features/assistant/hooks/use-studio-operator-upload'
import type { UseStudioOperatorWebImportResult } from '@/features/assistant/hooks/use-studio-operator-web-import'
import {
  mentionChipToken,
  useAssistantMentionComposer,
} from '@/features/assistant/hooks/use-assistant-mention-composer'
import {
  useLiveOperatorMessage,
  useStudioOperatorThread,
} from '@/features/assistant/hooks/use-studio-operator-thread'
import { useAssistantMentionMenu } from '@/features/assistant/hooks/use-assistant-mention-menu'
import { useAssistantSkillMenu } from '@/features/assistant/hooks/use-assistant-skill-menu'
import { toOperatorAttachment } from '@/features/assistant/hooks/use-studio-operator-upload'
import { useStudioOperatorRevert } from '@/features/assistant/hooks/use-studio-operator-revert'
import { useStudioOperatorPinnedEvidence } from '@/features/assistant/hooks/use-studio-operator-pinned-evidence'
import {
  getOperatorState,
  operatorLatestChatReply,
  setOperatorAutoReviewRounds,
  setOperatorOutOfSteps,
  setOperatorQuestionChecked,
} from '@/hooks/use-studio-operator-store'
import {
  formatMentionToken,
  isLookableMention,
  mentionFromAttachment,
  mentionKey,
  parseMentionTokens,
  removeMentionToken,
  splitMentionKey,
} from '@/lib/assistant-mention'
import { candidateToMention } from '@/lib/assistant-mention-menu'
import { assistantWorkspaceKey } from '@/lib/assistant-workspace'
import { estimateCanvasNodeCost } from '@/lib/canvas-generation-cost'
import {
  failedResumeStep,
  nextResumeStepNumber,
} from '@/lib/studio-operator-resume'
import { cn } from '@/lib/utils'
import type {
  AssistantPersona,
  AssistantRouteModel,
} from '@/types/assistant-persona'
import type { GenerationRecord } from '@/types'
import type {
  AssistantMention,
  AssistantMentionCandidate,
} from '@/types/assistant-mention'
import type { StudioOperatorHistoryEntry } from '@/types/studio-operator-history'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type {
  StudioOperatorAttachment,
  StudioOperatorResultItem,
  StudioOperatorMessageEntry,
  StudioOperatorStepEntry,
  StudioOperatorThreadEntry,
} from '@/types/studio-assistant-operator'

/**
 * 载回来的历史条目在沟里占哪一档（§11.3）。
 *
 * ⚠ 与实时线程用**同一张分级表**：历史里同一种条目换个形状，用户会以为那是
 * 另一种东西 —— 而它只是同一条会话的昨天。
 */
function historyCardKind(kind: StudioOperatorHistoryEntry['kind']): {
  card: StudioOperatorCardKind
  speaker: (typeof STUDIO_OPERATOR_SPEAKERS)[keyof typeof STUDIO_OPERATOR_SPEAKERS]
} {
  if (kind === 'user') {
    return {
      card: STUDIO_OPERATOR_CARD_KINDS.message,
      speaker: STUDIO_OPERATOR_SPEAKERS.user,
    }
  }
  if (kind === 'message' || kind === 'plan') {
    return {
      card: STUDIO_OPERATOR_CARD_KINDS.message,
      speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
    }
  }
  if (kind === 'step') {
    return {
      card: STUDIO_OPERATOR_CARD_KINDS.evidence,
      speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
    }
  }
  return {
    card: STUDIO_OPERATOR_CARD_KINDS.system,
    speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
  }
}

interface StudioOperatorPanelProps {
  /**
   * ⚠ **驱动 hook 住在外壳里，不在这里** —— 面板收起时 `AnimatePresence` 会把
   * 这颗组件卸载，而收起（拍板 7）不该把在飞的那一轮掐掉：胶囊上还写着
   * 「干活中 3/7」，它必须是真的。所以 `useAssistantOperator()` 由 dock 调用，
   * 结果当 prop 传进来。
   */
  operator: UseAssistantOperatorResult
  /**
   * ⚠ **半写完的那条消息也住在外壳里**，理由同上但更贵：收放法则（拍板 7）说
   * 「点工作台任意处就收」，而收 = 卸载这颗组件。草稿与附件放在这里的 `useState`
   * 里，用户挂好三张参考图、写了两行字，随手点一下画面就全没了 —— 而且没有任何
   * 提示。2026-08-30 真机实测到（挂上的附件 chip 在收起再展开后归零）。
   */
  draft: string
  onDraftChange(value: string): void
  attachments: readonly StudioOperatorAttachment[]
  onAttachmentsChange(next: readonly StudioOperatorAttachment[]): void
  /**
   * 上传三通道（P3-A）。**同理住在外壳里** —— 一次视频直传可能跑几分钟，
   * 而收放法则（拍板 7）随时会把这颗组件卸载掉。
   * ⚠ 必传：可选 prop 漏传 = 三绿而上传区又变回死的。
   */
  upload: UseStudioOperatorUploadResult
  /**
   * 联网候选的点选转存（P3-B）。**同理住在外壳里** —— 转存要几秒（服务端去第三方
   * 站取图 + 落 R2），而收放法则（拍板 7）随时会把这颗组件卸载掉；状态跟着没了的
   * 表现是「我明明点过那张图」。
   * ⚠ 必传：可选 prop 漏传 = 三绿而候选点了没反应。
   */
  webImport: UseStudioOperatorWebImportResult
  /**
   * 会话历史（P4-B，拍板 10）。**同理住在外壳里** —— 水化只该每次页面加载跑一
   * 次，而收放法则（拍板 7）随时会把这颗组件卸载再挂回来。
   * ⚠ 必传：可选 prop 漏传 = 三绿而会话菜单又变回空壳。
   */
  history: UseStudioOperatorHistoryResult
  /**
   * 助手设置里那份 persona（§8）—— **外壳拉一次往下传**，⛔ 面板不自己拉：
   * 它一轮里会渲染几十次，每次都开一个 `GET /api/assistant/persona` 是账单也是
   * 竞态。⚠ 缺席（还没拉到）时头像画默认预设、问候语用域名（§8.2）。
   */
  persona?: AssistantPersona
  /**
   * 文本模型 chip 选中即写 persona（§4.5）。**回调由外壳给** —— persona 全树只
   * 拉一次（`StudioOperatorDock`），面板自己 `save()` 会开出第二份 persona 状态。
   */
  onSelectRouteModel(next: AssistantRouteModel): Promise<boolean>
  /** 思考档位 chip 选中即写 persona，回调同上由外壳给。 */
  onSelectReasoningEffort(next: AssistantReasoningEffort): Promise<boolean>
  /** ⋯ 菜单 →「助手设置」（§8.1 主入口）。弹层住在外壳里（收放法则会卸载面板）。 */
  onOpenAssistantSettings(): void
  /** 规则薄卡上的「查看规则」（§10）—— 打开助手设置并落到记忆页（规则住在那里）。 */
  onOpenProjectRules(): void
  onCollapse(): void
  /** 头部左上那个头像位（外壳说了算，见 `StudioOperatorHeader` 头注）。 */
  headerAvatar: StudioOperatorHeaderAvatar
}

/**
 * 回车直接发吗（owner 11-10）：触屏为主的设备（手机 / 平板）上回车换行、点发送键才发 ——
 * 软键盘的回车太容易误触，长消息也要能分段（Claude、ChatGPT 的手机端同样如此）。
 */
function enterSends(): boolean {
  return (
    typeof window.matchMedia !== 'function' ||
    !window.matchMedia('(pointer: coarse)').matches
  )
}

/**
 * 没有缩略图时画的那枚字形 —— 碎图标比没有图更糟。
 * 附件 chip 与 @chip 共用它（两处画法不一致就是两处各写一遍的味道）。
 */
function AttachKindGlyph({ kind }: { kind: StudioOperatorAttachment['kind'] }) {
  if (kind === 'audio') return <Music className="size-3.5" aria-hidden />
  if (kind === 'model3d') return <Box className="size-3.5" aria-hidden />
  return <Play className="size-3.5" aria-hidden />
}

/**
 * 改动清单那一行后半截：这条画布 op 改的是哪一样（方向 B）。⚠ 沿用助手已有的字段词
 * （`field.*`），⛔ 不为 34 条 op 各造一个词；对不上的一律写「画布节点」。
 */
const CANVAS_OP_FIELD_KEYS: Partial<Record<NodeAssistantOpV4Id, string>> = {
  [NODE_ASSISTANT_OP_V4_IDS.setPrompt]: 'field.prompt',
  [NODE_ASSISTANT_OP_V4_IDS.setText]: 'field.prompt',
  [NODE_ASSISTANT_OP_V4_IDS.setModel]: 'field.model',
  [NODE_ASSISTANT_OP_V4_IDS.setParams]: 'field.specs',
  [NODE_ASSISTANT_OP_V4_IDS.connect]: 'field.references',
  [NODE_ASSISTANT_OP_V4_IDS.disconnect]: 'field.references',
  [NODE_ASSISTANT_OP_V4_IDS.attachAsset]: 'field.references',
  [NODE_ASSISTANT_OP_V4_IDS.setCharacterPicks]: 'field.references',
}

/**
 * 这一轮在画布上改到的卡（方向 B 的改动清单）：按第一次改到的顺序，一张一行，后半截
 * 是改了哪几样。撤销过的那几步不算；卡已经不在画布上的不列（点了也去不了）。
 * ⚠ 只认本次会话里的轮次：从历史恢复的「步」只剩摘要（没有 op 与节点），列不出来。
 */
function collectCanvasChangedCards(
  entries: readonly StudioOperatorThreadEntry[],
  runKey: string,
  nameOf: (nodeId: string) => string | undefined,
  createdIdOf:
    | ((stepId: string, ref: string) => string | undefined)
    | undefined,
  label: (key: string) => string,
): readonly StudioOperatorChangedCard[] {
  const touched = new Map<string, string[]>()
  for (const entry of entries) {
    if (entry.kind !== 'step' || entry.runKey !== runKey || entry.undone)
      continue
    const step = entry.step
    if (step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.done) continue
    let ops: readonly NodeAssistantOpV4[]
    let fallbackRef: string
    if (step.tool === ASSISTANT_OPERATOR_TOOL_IDS.canvasApply) {
      ops = [step.payload]
      fallbackRef = step.inverse.nodeRef
    } else if (step.tool === ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch) {
      ops = step.payload.ops
      fallbackRef = step.inverse.nodeRef
    } else continue
    for (const op of ops) {
      const key = CANVAS_OP_FIELD_KEYS[op.op] ?? 'field.canvasNodes'
      const raw =
        op.op === NODE_ASSISTANT_OP_V4_IDS.addNode
          ? op.ref
          : 'target' in op && typeof op.target === 'string'
            ? op.target
            : 'scriptNodeId' in op
              ? op.scriptNodeId
              : fallbackRef
      // ⚠ 同批新建的卡在载荷里只有临时名（`new1`）：换成宿主记下的真 id，
      //   否则它们在清单里查不到名字、整行被丢，新卡点不到也定位不了。
      const ref = raw ? (createdIdOf?.(step.id, raw) ?? raw) : undefined
      if (!ref) continue
      const keys = touched.get(ref) ?? []
      if (!keys.includes(key)) keys.push(key)
      touched.set(ref, keys)
    }
  }
  return [...touched].flatMap(([id, keys]) => {
    const name = nameOf(id)
    return name ? [{ id, label: [name, ...keys.map(label)].join(' · ') }] : []
  })
}

/** 胶囊小卡片的宽（`StudioOperatorMentionCard` 的 `w-64`）—— 靠右时夹回输入区里。 */
const MENTION_CARD_WIDTH_PX = 256

/** 计划清单每一行的记号（正在做的那一行另画 ›）。 */
const PLAN_MARKS = { pending: Circle, done: Check, failed: X } as const

/** 发送键收着时是一颗 32 的圆键。 */
const SEND_BUTTON_SIZE_PX = 32

/** 正在写的那一条自己跟着字走；面板拿到的是「逐字增量除外」的那份（`useStudioOperatorThread`）。 */
function LiveMessage({
  entry,
  children,
}: {
  entry: StudioOperatorMessageEntry
  children(live: StudioOperatorMessageEntry): ReactNode
}) {
  return children(useLiveOperatorMessage(entry))
}

/** `memo`：回字的每一帧外壳都会重渲（会话落库的防抖挂在那里），⛔ 让整块面板跟着重画。 */
export const StudioOperatorPanel = memo(function StudioOperatorPanel({
  operator,
  draft,
  onDraftChange,
  attachments,
  onAttachmentsChange,
  upload,
  webImport,
  history,
  persona,
  onSelectRouteModel,
  onSelectReasoningEffort,
  onOpenAssistantSettings,
  onOpenProjectRules,
  onCollapse,
  headerAvatar,
}: StudioOperatorPanelProps) {
  const t = useTranslations('StudioOperator')
  const tDrop = useTranslations('DropZone')
  const format = useFormatter()
  const operatorHost = useStudioOperatorHost()
  const workspaceKey = assistantWorkspaceKey(
    operatorHost.workspace,
    operatorHost.projectId,
  )
  /**
   * 拒绝理由码 → 人话（D12 C11）。⚠ 词表里没有的码（旧会话里存的原文）不显示，
   * ⛔ 不把写给模型的原文递给用户。
   */
  const describeRejectReason = (code: string | undefined) =>
    code && t.has(`reject.${code}`) ? t(`reject.${code}`) : undefined
  const tReference = useTranslations('StudioPromptArea.referenceMention')
  const {
    entries: allEntries,
    status,
    errorText,
    errorTrace,
    errorCode,
    errorMissingKey,
    history: allHistoryEntries,
    historyRounds,
    queue,
    question,
    confirm,
    resume,
    autoReviewRounds,
    outOfSteps,
    saveFailed,
    chatCharacter,
    sessionId: threadSessionId,
    localThreadId,
  } = useStudioOperatorThread()
  /**
   * 有没有台（owner 11-18 去掉「聊天 / 工作」手动切换）：与规格行同一个判据 —— 工具脸 `specLine` 为真
   * = 在台上，首页那张脸 = 没台。占位、开场白都按它分叉，⛔ 再看档位。
   */
  const benchPending = useStudioOperatorBenchPending()
  const onHome = !operatorHost.face.specLine && !benchPending
  /** 没台又选着角色：「让她帮你改…」那句会骗人（没台她只看不改），换成和她说话的那句。 */
  const chattingPlaceholder =
    onHome && persona?.character && chatCharacter === null
      ? t('chat.placeholder', {
          name: persona?.character?.name ?? persona?.name ?? '',
        })
      : null
  /**
   * ⚠ 几类条目**留在数据里、不画**（owner 2026-09-24：小字「没什么有用的信息」）：
   *  · 没开跑的计划（「计划 · N 步」）—— 在跑的那种画成打勾清单，照画；
   *  · 答题回执（「校服款式 · 西式学院制服」）—— 它的 `userText` 仍进对话，
   *    模型照样记得用户选过什么；选了什么，助手下一句正文会说；
   *  · 重试那一行（owner 11-10：原地重跑，不留气泡）—— 同上，只给模型那句「接着做完」；
   *  · 红条还挂着时的断流那一行：它和红条说的是同一件事，只画红条（11-10）。红条消失后它照画，
   *    刷新之后也在（落库，断流才量得到）。
   */
  const entries = useMemo(() => {
    const last = allEntries.at(-1)
    const liveInterrupt =
      status === 'error' &&
      last?.kind === 'system' &&
      last.code === 'streamInterrupted'
        ? last
        : null
    return mergeOperatorSystemRuns(
      allEntries.filter(
        (entry): boolean =>
          entry !== liveInterrupt &&
          entry.kind !== 'domainMark' &&
          !(entry.kind === 'plan' && !entry.progress) &&
          !(
            entry.kind === 'system' &&
            (entry.code === 'questionAnswered' || entry.code === 'retried')
          ),
      ),
    )
  }, [allEntries, status])
  const historyEntries = useMemo(
    () =>
      mergeOperatorSystemRuns(
        allHistoryEntries.filter(
          (entry): boolean =>
            entry.kind !== 'domainMark' &&
            // 计划与答题回执不画（与实时线程同一条规矩，见 `entries` 头注）。
            entry.kind !== 'plan' &&
            !(
              entry.kind === 'system' &&
              (entry.code === 'questionAnswered' || entry.code === 'retried')
            ) &&
            // 跳过的重复步不进过程（与实时线程同一条规矩，见 `blocks` 那一处）。
            !(
              entry.kind === 'step' &&
              entry.status === 'error' &&
              STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.some(
                (reason) => reason === entry.rejectReason,
              )
            ),
        ),
      ),
    [allHistoryEntries],
  )

  /**
   * 这条线程一个字都还没有（§4.2 的判据）—— 首次打开或刚开一条新会话。
   *
   * ⚠ 载回来的只读历史也要数：翻开一条旧会话时线程里明明有内容，画空态就是在
   * 说「我不记得我们聊过」。
   * ⚠ 算在这里（紧跟两份条目）而不是用到它的地方：跟着滚那条 effect 的依赖列
   * 要读它，而依赖列是**渲染期**求值的 —— 定义在下面会撞 TDZ。
   */
  /** 确认卡「旧值 → 新值」的旧值（这一轮助手动过的那几格，动之前是什么）。 */
  const confirmOrigins = useMemo(
    () => operatorTurnKnobOrigins(allEntries),
    [allEntries],
  )
  const threadEmpty = entries.length === 0 && historyEntries.length === 0
  /** 和她聊的新会话：她卡上的开场白摆在空态的位置上（发第一句时才接进线程，见 hook 头注）。 */
  const greeting = useOperatorGreeting(threadEmpty, onHome)
  /** 首页那一整栏（⛔ 台 / 库旁边的窄栏）。 */
  const homeBoard = headerAvatar === 'boardStatic'
  /** 那段对话还在路上：正在换过去，或地址带着一段、首屏还没载到。 */
  const threadLoading =
    Boolean(history.loadingSessionId) ||
    (homeBoard && history.restoring && threadEmpty)
  /**
   * 空线程此刻摆哪句开场；`null` = 什么都不摆：有对话了、对话还在路上、台还没到、
   * 或还不知道该不该由她开口（⛔ 先摆一句再换掉）。
   */
  const opening =
    threadEmpty && !threadLoading && !benchPending && !greeting.pending
      ? (greeting.entry?.text ?? operatorHost.face.emptyLine)
      : null
  /** 首页空着：她的话和输入框成一组居中；其余一律输入框沉底。 */
  const centered = homeBoard && threadEmpty && !threadLoading
  /**
   * 库页报的药丸（角色库「缺什么出什么」，第 ⑩ 步）—— 这是对话里唯一还在的一排药丸。
   * ⛔ 台上的空态起手药丸已删（ui-spec §2「对话里不放建议按钮」，owner 11-04）：
   *   空线程照样画规格行，⛔ 别把 `face` 里补回一组药丸。
   */
  const libraryPills = useLibraryPills()
  const {
    domain,
    send,
    stop,
    retry,
    cancelQueued,
    newThread,
    regenerate,
    selectReplyVersion,
    rewriteReply,
    answerQuestion,
    acceptRecommendedQuestions,
    goBackQuestion,
    approvePlan,
    declinePlan,
    revisePlan,
    setGenerationKnob,
    confirmGeneration,
    saveContextCard,
    dismissContextCard,
    applyLoraSetup,
    dismissLoraSetup,
    keepCharacterProfile,
    dismissCharacterProfile,
    keepCharacterImages,
    dismissCharacterImages,
    undoCardWrite,
    acceptUpscale,
    dismissUpscale,
    cancelGeneration,
    retryGeneration,
    rerunGeneration,
    resumePlan,
  } = operator

  /**
   * 「有未完成计划」此刻成不成立。
   *
   * ⚠ 判据是「还有下一步」而不是「有过一份计划」：跑完的那一份由驱动 hook 清掉，
   * 但清盘失败（无痕模式）时镜像还在 —— 这一句是最后一道。
   * ⚠ **域要对得上**：图片档批的计划⛔ 不在视频档上问「要继续吗」（那六步改的
   *   全是图片表单上的旋钮）。
   */
  const { resumeStepNumber, resumeFailedCode } = useMemo(() => {
    const active = resume && resume.domain === domain ? resume : null
    return {
      resumeStepNumber: active ? nextResumeStepNumber(active) : null,
      resumeFailedCode: active ? failedResumeStep(active)?.reason : undefined,
    }
  }, [domain, resume])
  const resumeFailedReason = describeRejectReason(resumeFailedCode)
  /**
   * 结果格上那两颗 ✓/✕（切片 Y）—— 乐观更新 + PATCH 在 hook 里，
   * ⛔ 面板不自己打请求（Hard Rule 3）。
   */
  const { revertRound, countRoundChanges, roundChangeLabelKeys } =
    useStudioOperatorRevert()
  /**
   * 跨页面撤销（11-17）：载回来的提示词 / 负面词那几步，本机还留着原文的给一颗撤销。
   * ⚠ 会话 id 取线程自己的（store），与存进本机时用的是同一个。
   */
  const restoredUndo = useStudioOperatorRestoredUndo(threadSessionId)

  /**
   * 素材库弹层开着与否（切片 #7c）—— 同样是一次性挑选动作，局部态。
   *
   * ⭐ owner 2026-09-11：`@` 里那一段取消，改成下行一颗**显性按钮**。`@` 回到
   * 只列当前工作台（参考图 / 结果），挑库里的图走这颗按钮 + `AssetSelectorDialog`
   * （首屏 10 张、文件夹分类、往下拉继续翻）。
   */
  const [libraryOpen, setLibraryOpen] = useState(false)
  // 手机输入栏：三颗裸图标收进一颗 ＋ 小卡片（iOS 稿 v16）。
  const isMobile = useIsMobile()
  const mobileChatWindow = isMobile && homeBoard
  /**
   * 错误条上「配置 Key」就地打开的那一家（Hard Rule 8，⛔ 跳 `/settings/keys`）：
   * 一把 key 都没有 → Gemini 免费档；选定的模型缺 key → 就是它那一家（owner 2026-10-15）。
   */
  const [keySetup, setKeySetup] = useState<AssistantKeySetupTarget | null>(null)
  /** 模型 chip 的选单 —— 错误条那颗「换个模型」从这里打开（§9.1）。 */
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  /**
   * 等第一个字太久时那颗「换个更快的模型重试」（11-18）：停下这一轮、打开同一个模型选单，
   * 选好（存上了）就原地重跑 —— 等于失败行的「换个模型」+「重试」连着点。
   * ⚠ 只认这一次：自己点开 chip、或已经开始新的一轮，都把这个约定作废（⛔ 换个模型就莫名重跑）。
   */
  const retryOnSwitchRef = useRef(false)
  const switchModelAndRetry = useCallback(() => {
    stop()
    retryOnSwitchRef.current = true
    setModelPickerOpen(true)
  }, [stop])
  const selectRouteModel = useCallback(
    async (next: AssistantRouteModel) => {
      const ok = await onSelectRouteModel(next)
      if (retryOnSwitchRef.current) {
        retryOnSwitchRef.current = false
        if (ok) retry()
      }
      return ok
    },
    [onSelectRouteModel, retry],
  )
  const changeModelPickerOpen = useCallback((next: boolean) => {
    if (next) retryOnSwitchRef.current = false
    setModelPickerOpen(next)
  }, [])
  useEffect(() => {
    if (status === 'working') retryOnSwitchRef.current = false
  }, [status, localThreadId])
  /** 回形针那颗按钮背后的文件选择器（上传三通道的第一条）。 */
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  /** 换位那一下要动的两块（`StudioOperatorSeatMotion`）。 */
  const wordsRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  /**
   * 用户此刻**贴着底**没有 —— 决定新条目要不要把视图拽到底（2026-09-07 真机）。
   * ⚠ 初值 `true`：第一屏还没滚过，那时当然该跟着落到底。
   */
  const stickRef = useRef(true)
  const lastScrollTop = useRef(0)
  const [away, setAway] = useState(false)
  // 换了一段对话：从底下看起，上一段停在哪不算数（面板不按对话重挂）。
  const [readingThread, setReadingThread] = useState(localThreadId)
  if (readingThread !== localThreadId) {
    setReadingThread(localThreadId)
    setAway(false)
  }
  useLayoutEffect(() => {
    stickRef.current = true
    lastScrollTop.current = 0
  }, [localThreadId])
  const [writers, setWriters] = useState(0)
  const updateWriters = useCallback(
    (change: number) => setWriters((n) => n + change),
    [],
  )
  const draining = writers > 0
  const jumpToLatest = () => {
    const node = threadRef.current
    stickRef.current = true
    setAway(false)
    if (node) node.scrollTop = node.scrollHeight
  }
  const handleThreadScroll = useCallback(() => {
    const node = threadRef.current
    // 空着时滚的是她那段长开场白：没有「最新」可跟，⛔ 因此记成「离开了底部」。
    if (!node || threadEmpty) return
    const scrollingUp =
      node.scrollTop < lastScrollTop.current &&
      node.scrollHeight - node.scrollTop - node.clientHeight > 1
    lastScrollTop.current = node.scrollTop
    stickRef.current =
      !scrollingUp &&
      shouldStickOperatorScroll({
        scrollTop: node.scrollTop,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      })
    setAway(!stickRef.current)
  }, [threadEmpty])
  // 当底部规格行出现 / 隐藏或窗口缩放令容器变矮时，若原本贴着底则保持贴底，避免裁掉最后半行字。
  useEffect(() => {
    const node = threadRef.current
    // 空着时从头读：⛔ 把长开场白滚到末尾。
    if (!node || threadEmpty || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (stickRef.current) {
        node.scrollTop = node.scrollHeight
      }
    })
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    return () => observer.disconnect()
  }, [threadEmpty])
  // 「问助手」/「按这张继续」按完要把焦点还给输入框（§3.1 ⑲「chip 插入并聚焦」）
  // —— 不还的话用户得再点一次输入框才能接着说，而他刚刚明明就在说话。
  const inputRef = useRef<MentionInputHandle>(null)
  /** 输入区那一个边框（「用它当参考」飞进来的落点）。 */
  const inputAreaRef = useRef<HTMLDivElement>(null)
  const [dragOver, setDragOver] = useState(false)
  /**
   * `@` 的**一套 chip**（设计方案 §10b · 统一引用模型）：正文里的 `<@kind:id>` 就是
   * 胶囊；登记表与外面递进来的那几条住在 store（收放法则会卸载这颗组件）。
   * ⚠ 附图挂参考位的宿主：📎 里的图就是参考位（「参考位」那一组里列着），⛔ 不当
   *   这条消息的附件再数一遍。
   */
  const mountsReferences = operatorHost.attachmentsMountReferences === true
  const messageAttachments = useMemo(
    () =>
      mountsReferences
        ? attachments.filter((item) => item.kind !== 'image')
        : attachments,
    [attachments, mountsReferences],
  )
  const composer = useAssistantMentionComposer({
    host: operatorHost,
    draft,
    onDraftChange,
    attachments: messageAttachments,
  })
  const draftMentionKeys = useMemo(
    () => new Set(composer.drafts.map((item) => item.key)),
    [composer.drafts],
  )
  /**
   * 菜单里选中了（一条，或「选中的卡」那一组的「全部 @」）：登记 → 在 `@查询` 原处
   * 插胶囊 → 记进最近使用 → 画布上的卡镜头移过去并闪一下（§10b「定位」）。
   */
  const pickMentions = useCallback(
    (candidates: readonly AssistantMentionCandidate[]) => {
      const fresh = candidates.filter(
        (item) => !draftMentionKeys.has(mentionKey(item)),
      )
      const [first, ...rest] = fresh
      if (!first) return
      for (const item of fresh) composer.register(candidateToMention(item))
      inputRef.current?.commitMention(
        formatMentionToken(first),
        mentionChipToken(first),
      )
      for (const item of rest)
        inputRef.current?.insertToken(
          formatMentionToken(item),
          mentionChipToken(item),
        )
      composer.remember(fresh.map(mentionKey))
      if (first.nodeId && operatorHost.canvasTargets)
        operatorHost.canvasTargets.locate(first.nodeId)
    },
    [composer, draftMentionKeys, operatorHost.canvasTargets],
  )
  const mentionMenu = useAssistantMentionMenu({
    groups: composer.groups,
    recentKeys: composer.recentKeys,
    excludeKeys: draftMentionKeys,
    onPick: pickMentions,
  })
  /** 「/」技能菜单（第 7b 步）：和 `@` 菜单同一格，`@` 开着时让它。 */
  const skillMenu = useAssistantSkillMenu(inputRef)
  /** 胶囊上点出来的小卡片：哪一枚、摆在多靠左。 */
  const [chipCard, setChipCard] = useState<{
    key: string
    left: number
  } | null>(null)
  /** 钉住的证据（图钉、常驻条、× 摘掉、点回原卡），见 `useStudioOperatorPinnedEvidence`。 */
  const { pinnedItems, isPinned, togglePin, unpinEvidence, jumpToResearch } =
    useStudioOperatorPinnedEvidence({
      entries,
      historyRounds,
      sessionId: history.currentSessionId,
      workspaceKey,
      threadRef,
    })

  /**
   * 「最近生成」那一批（§3.3：@ 选择器最近生成在前 · §3.1 ⑱ 结果行卡）。
   *
   * ⭐ **数据源改成宿主契约的 `results`**（切片 3a）：此前这里直接
   * `useStudioGenOptional()?.activeRun`，而 `/studio/lora` 故意不挂
   * `<StudioProvider>` —— 那条路上这一段恒空，结果行卡在装配台上**结构性地**
   * 永远不可能出现。映射搬到两个宿主各自那边之后，两边就都有了。
   * ⛔ 面板从此不认识 `useStudioGen`：它挂在哪台工作台上不该由它自己去猜。
   */

  /**
   * 结果卡上的**「用它当参考」**（v2 §6.2 第二行）。
   *
   * ⭐ 落成正文里的一枚 `@` 胶囊（统一引用模型 §10b）—— 与菜单 / 素材库按钮同一种
   * 东西。⛔ 面板不自己去调宿主的挂载手、也不偷偷挂成参考位。
   * ⚠ 挂完把焦点还给输入框：用户点这颗的下一个动作多半是接着说「照这张再来一版」。
   */
  const useResultAsReference = useCallback(
    (item: StudioOperatorResultItem, from?: HTMLElement) => {
      /* 图从那一格飞进输入框（owner 2026-10-07）—— 纯装饰，挂载不等它。 */
      if (from && inputAreaRef.current)
        flyImageToComposer(
          from,
          inputAreaRef.current,
          item.thumbnailUrl ?? item.url,
        )
      const picked = mentionFromAttachment(
        {
          id: item.id,
          url: item.url,
          label: item.label ?? item.id,
          kind: item.outputType === 'video' ? 'video' : 'image',
          ...(item.thumbnailUrl ? { thumbnailUrl: item.thumbnailUrl } : {}),
          ...(item.seq === undefined ? {} : { seq: item.seq }),
        },
        ASSISTANT_MENTION_SCOPE_IDS.result,
      )
      if (draftMentionKeys.has(mentionKey(picked))) {
        inputRef.current?.focus()
        return
      }
      composer.register(picked)
      inputRef.current?.insertToken(
        formatMentionToken(picked),
        mentionChipToken(picked),
      )
    },
    [composer, draftMentionKeys],
  )

  const referenceImages = operatorHost.referenceImages
  const messageImageReferences = useMemo(
    () =>
      buildMessageImageReferences(
        [...historyEntries, ...entries],
        referenceImages,
      ),
    [historyEntries, entries, referenceImages],
  )
  /** 画布文本节点的名字 —— 老消息（`@名字` 写法）在气泡里照旧画成文档胶囊。 */
  const textNodeNames = useMemo(
    () =>
      composer.groups.flatMap((group) =>
        group.id === ASSISTANT_MENTION_GROUP_IDS.canvas
          ? group.items.flatMap((item) =>
              item.kind === ASSISTANT_MENTION_KIND_IDS.text ? [item.label] : [],
            )
          : [],
      ),
    [composer.groups],
  )

  /**
   * 从素材库弹层挑中的那些 = **正文里各留一枚 `@` 胶囊**（切片 #7c → §10b）。
   *
   * ⭐ 按 id 指（scope `library`），⛔ 不再挂成参考位再按「图N」编号 —— 一次挑三张
   * 时三枚胶囊各指各的那一张，删掉一张参考位也不会让后面的号挪位。
   * ⚠ 已经在正文里的跳过（同一件再插一枚只是重复）。
   */
  const pickLibraryAssets = (generations: readonly GenerationRecord[]) => {
    const picked: string[] = []
    for (const generation of generations) {
      if (!generation.url) continue
      const item = mentionFromAttachment(
        toOperatorAttachment(generation),
        ASSISTANT_MENTION_SCOPE_IDS.library,
      )
      const key = mentionKey(item)
      if (draftMentionKeys.has(key) || picked.includes(key)) continue
      picked.push(key)
      composer.register(item)
      inputRef.current?.insertToken(
        formatMentionToken(item),
        mentionChipToken(item),
      )
    }
    composer.remember(picked)
    inputRef.current?.focus()
  }

  /** ＋ 里点了最近的一张：与素材库挑图同一条路（登记 → 插胶囊 → 记进最近）。 */
  const insertMentionCandidates = (candidate: AssistantMentionCandidate) => {
    const key = mentionKey(candidate)
    if (!draftMentionKeys.has(key)) {
      composer.register(candidateToMention(candidate))
      inputRef.current?.insertToken(
        formatMentionToken(candidate),
        mentionChipToken(candidate),
      )
      composer.remember([key])
    }
    inputRef.current?.focus()
  }

  /**
   * 气泡里的 `@` 胶囊点一下（§10b「用户消息气泡里的 chip 也可点、可定位」）：
   * 画布上还在的卡 → 镜头移过去并闪一下；其余有地址的图 / 视频 → 看大图。
   */
  const canvasTargets = operatorHost.canvasTargets
  const isMentionMissing = useCallback(
    (item: AssistantMention) =>
      item.scope === ASSISTANT_MENTION_SCOPE_IDS.canvas &&
      Boolean(item.nodeId) &&
      Boolean(canvasTargets) &&
      canvasTargets!.nameOf(item.nodeId!) === undefined,
    [canvasTargets],
  )
  const openMention = useCallback(
    (item: AssistantMention) => {
      if (item.nodeId && canvasTargets && !isMentionMissing(item)) {
        canvasTargets.locate(item.nodeId)
        return
      }
      if (
        item.url &&
        (item.kind === ASSISTANT_MENTION_KIND_IDS.image ||
          item.kind === ASSISTANT_MENTION_KIND_IDS.video)
      )
        openOperatorLightbox(item.url, item.label)
    },
    [canvasTargets, isMentionMissing],
  )

  const working = status === 'working'
  /** 聊天里她最新那句（⑪ B）：底下挂「重说 / 改写」。 */
  const latestChatReplyId = operatorLatestChatReply(entries)?.id ?? null
  const characterCardId = persona?.characterCardId ?? null
  /** ⭐ 跑着且输入框是空的 → 发送键就是**停止**（S2）；跑着但你打了字 → 仍是发送，这一句排队（§3.1 ㉒）。 */
  const showStop = working && !draft.trim()
  const reducedMotion = useReducedMotion()
  /**
   * ⭐ 有文件还在传时**不许发送**。
   *
   * 不拦的话：用户拖进一张图、马上打字回车 —— 消息发出去了，图没跟上，而界面
   * 上什么都没说。这正是本仓「三绿而功能失效」那一类的手感（附件字段是空的，
   * 但每一层都没报错）。宁可让发送键停两秒并写清楚在等什么。
   * ⚠ 失败的那些**不拦**：它们摆在那儿带着原因，用户看得见自己在少发什么。
   */
  const uploading = upload.uploads.some((item) => item.status === 'uploading')

  /**
   * 发送键写什么（§3.1 ㉒）—— 三档：还在传 / 运行中排队 / 直接发。
   * ⚠ 运行中那一档说的是「排队」而不是「插话」（拍板 13 改口）：按钮上写着
   * 「插话即转向」而实际是排队，正是本仓最讨厌的那种「界面说一套、代码做一套」。
   */
  const sendLabel = uploading
    ? t('attach.upload.waiting')
    : working
      ? t('sendQueue')
      : t('send')

  /**
   * 新条目进来就滚到底 —— 日志是逐条落地的，不跟着滚等于让用户一直手动拖。
   * ⚠ 载回历史也要滚（P4-B）：刷新之后停在几十条之前的开头，用户以为对话丢了。
   *
   * ⭐ **确认卡也要滚**（2026-09-07 真机）：它不是线程条目（住在 store 的
   * `confirm` 里），只盯 `entries` 的下场是卡出现在屏幕外面，而它正是此刻唯一
   * 要人动手的东西。⚠ 问题卡不在这条里 —— 它钉在输入框上方，本来就不会滚走。
   * ⚠ **用户已经手动上滚就不打扰**（`stickRef`）：他在读三轮之前那段话时被每一条
   *   新日志拽回底部，比不滚更糟。
   */
  useEffect(() => {
    const node = threadRef.current
    if (!node) return
    /**
     * ⚠ **空态不滚**（手机 Sheet 实测）：空态里没有「最新一条」可跟，而它在矮
     * 容器里比时间线净高还高一点 —— 滚到底把头像和那句话的上半截卷到头部底下，
     * 看起来就是「助手开着但什么都没有」。空态的可读点在**顶端**。
     */
    if (threadEmpty) {
      stickRef.current = true
      node.scrollTop = 0
      return
    }
    if (!stickRef.current) return
    node.scrollTop = node.scrollHeight
  }, [entries, historyEntries, confirm?.id, confirm?.status, threadEmpty])

  const submit = useCallback(
    (text: string) => {
      const value = text.trim()
      if (!value) return
      // 见上面 `uploading` 的注释：在飞的上传是发送的硬前提。
      // 要去的那段对话还没载到：这时说的话会落进换走的那一段。
      if (uploading || threadLoading) return
      /**
       * ⭐ 发送前每一枚胶囊按 id 去**此刻还在的东西**里找（§10b）：手打的 `@图1` /
       * `@名字` 先换成记号；指的东西没了 = 整条拦下并说清楚（⛔ 不悄悄少带一张）。
       * 通过之后记号换成 `「名字」`（同名的补序号），引用列表随这条消息一起走。
       */
      const prepared = composer.prepare(value)
      if (!prepared.ok) {
        toast.info(
          prepared.reason === 'missing'
            ? t('mention.blockedDeleted')
            : tReference('invalid'),
        )
        return
      }
      /**
       * ⚠ 附图挂参考位的宿主：📎 里的图就是挂着的参考（快照里读得到），只跟这条消息
       *   走非图片的那几样；其余宿主的 📎 原样随消息走。
       */
      const merged = messageAttachments
      /**
       * ⭐ **问题块开着时，直接打字 = 用一句话回答当前这题**（56b 切片 4）。
       *
       * ⚠ 它替掉了 v2 §3.4 的「不答直接打字」：那一档把没答的问题留到本轮结束
       * 再折进时间线，而用户打的那句话往往**正是**答案（「8 镜，前 3 镜慢一点」）。
       * 当成一条普通发言送出去的表现是助手下一轮把同一道题再问一遍。
       * ⚠ 不想答就按「跳过」/ 在问题块上按 `Esc`（记一格「跳过」，进下一题）。
       * ⚠ 答复**带着这句话里的图走**（2026-10-08 真机）：`@` 的图 / 视频换成附件
       *   随答复送出（答题那条路只收附件）。
       * ⭐ **已勾的选项一起带上**（2026-10-14）：「选 A + 补一句」并存，⛔ 打字不再
       *   清掉勾选。
       */
      const pending = getOperatorState().question
      if (pending) {
        const includeVideo = domain === ASSISTANT_PROTOCOL_DOMAIN_IDS.video
        const pointed = prepared.mentions.flatMap(
          (item): StudioOperatorAttachment[] =>
            isLookableMention(item, includeVideo) &&
            !merged.some((attachment) => attachment.url === item.url)
              ? [
                  {
                    id: item.generationId ?? item.id,
                    url: item.url!,
                    label: item.label,
                    kind:
                      item.kind === ASSISTANT_MENTION_KIND_IDS.video
                        ? 'video'
                        : 'image',
                    ...(item.thumb ? { thumbnailUrl: item.thumb } : {}),
                  },
                ]
              : [],
        )
        answerQuestion(
          {
            questionId:
              pending.questions[pending.answers.length]?.id ?? pending.id,
            optionIds: [...(pending.checked ?? [])],
            otherText: prepared.text,
          },
          { attachments: [...pointed, ...merged] },
        )
      } else {
        send(prepared.text, merged, { mentions: prepared.mentions })
      }
      composer.remember(prepared.mentions.map(mentionKey))
      onDraftChange('')
      onAttachmentsChange(
        mountsReferences
          ? attachments.filter((item) => item.kind === 'image')
          : [],
      )
      setChipCard(null)
    },
    [
      answerQuestion,
      attachments,
      composer,
      domain,
      messageAttachments,
      mountsReferences,
      onAttachmentsChange,
      onDraftChange,
      send,
      t,
      tReference,
      threadLoading,
      uploading,
    ],
  )

  /** 「交给她」（owner 11-06）：选上的 `#n` 用一句话交回去，她下一轮按号去看。 */
  const handOverFinds = useCallback(
    (numbers: readonly number[]) =>
      submit(
        t('web.handOverPrompt', {
          refs: numbers.map((n) => `#${n}`).join(' '),
        }),
      ),
    [submit, t],
  )

  /** `@` 菜单多词查询一条都没中（打完 `@` 接着写了一句话）：放掉这个 `@`。 */
  useEffect(() => {
    if (mentionMenu.exhausted) inputRef.current?.dismissMention()
  }, [mentionMenu.exhausted])
  /** 菜单一打开就现拉一次角色库（面板挂载时不拉）。 */
  const { warmCharacters } = composer
  useEffect(() => {
    if (mentionMenu.open) warmCharacters()
  }, [mentionMenu.open, warmCharacters])

  /** 三个手势一条通道（拍板 16）：选文件 / 拖进来 / 粘贴，全落到这里。 */
  const handleUploadFiles = useCallback(
    (files: readonly File[]) => upload.uploadFiles(files),
    [upload],
  )

  /**
   * 进度带的清单（§2.4）—— **从线程现算**，⛔ store 里不另存一份。
   *
   * ⚠ 数的是**这一轮**（最后一个 runKey）的步：把历史上所有轮的步都列进去，
   * 「还剩几步」就变成了「这条会话一共跑过几步」，而那不是耐心的来源。
   */
  const latestRunKey = useMemo(() => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]
      if (entry?.kind === 'step') return entry.runKey
    }
    return null
  }, [entries])

  /**
   * 「修改」（§3.1 ⑤）—— 预填「修改计划：」并聚焦，⛔ **不发请求**：下一条消息
   * 才带 `planApproved: false`（hook 那一侧记着）。
   *
   * ⚠ 计划卡与反问卡**共用这一颗**：两张卡的「修改」是同一件事，各写一遍的下场
   * 是其中一张哪天忘了聚焦，而没有人会注意到。
   */
  const revisePrompt = useCallback(() => {
    revisePlan()
    if (!draft.trim()) onDraftChange(t('plan.revisePrefill'))
    inputRef.current?.focus()
  }, [draft, onDraftChange, revisePlan, t])

  /**
   * 「已确认 · 11:24」里那个时刻 —— ⚠ 词表在这一层，卡只收一个 `formatTime`。
   */
  const formatDecidedAt = useCallback(
    (iso: string) =>
      format.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit' }),
    [format],
  )

  /**
   * 把线程劈成「渲染块」—— **连续的工具步合成一组**（§2.7）。
   *
   * ⚠ 看图那一条不进组：它渲染成评价卡（拍板 6），是大节点不是过程行 —— 混进
   * ToolGroup 会被折叠掉，而「证据长在结论里」正是它存在的理由。
   * ⚠ 组的边界是 `runKey` 也是「连不连续」：跨轮的两组步长得一样，但它们是两次
   * 不同的委托，合成一行会让 checkpoint 的「这一轮」失去参照。
   */

  /**
   * 续跑 chip 挂在**最新那一块结论记录的尾部**（§3.6）。
   *
   * ⚠ 「最新」优先取在飞线程里的那一条；线程是空的（刷新之后）就取载回来的
   * 最后一条 —— 续跑按钮本来就是为「刷新之后」存在的，只认在飞那一条等于它在
   * 最需要的时刻不见了。
   * ⚠ 两边都没有结论记录时**回落到头部**（`StudioOperatorHeader` 那颗）：
   * §3.6 只说了它的去处，没说「没有去处时就不要这个入口」——
   * 而一条从没结过账的会话照样可能断在第四步。
   */
  const resumeHost = useMemo(() => {
    if (resumeStepNumber === null) return null
    const live = [...entries]
      .reverse()
      .find((entry) => entry.kind === 'roundSummary')
    if (live && live.kind === 'roundSummary') {
      return { scope: 'live' as const, roundIndex: live.summary.roundIndex }
    }
    const last = historyRounds.at(-1)
    if (last) {
      return { scope: 'history' as const, roundIndex: last.roundIndex }
    }
    return null
  }, [entries, historyRounds, resumeStepNumber])

  const roundResume =
    resumeStepNumber === null
      ? null
      : {
          stepNumber: resumeStepNumber,
          ...(resumeFailedReason ? { failedReason: resumeFailedReason } : {}),
          onResume: resumePlan,
        }

  /** 载回来的结论记录挂在历史的哪几条后面（见 `placeOperatorRoundSummaries`）。 */
  const historyRoundPlacement = useMemo(
    () =>
      placeOperatorRoundSummaries(
        historyEntries.map((entry) => entry.kind),
        historyRounds.length,
      ),
    [historyEntries, historyRounds.length],
  )

  /**
   * ⚠ 本轮记录**不画**（owner 2026-09-24：对用户没有有用信息，占地方）——
   * 数据照存照注入，只在这一轮末尾留「从第 N 步继续」那一颗（有待续的计划时）。
   */
  const renderHistoryRound = (summaryIndex: number) => {
    const summary = historyRounds[summaryIndex]
    if (
      !summary ||
      !roundResume ||
      resumeHost?.scope !== 'history' ||
      resumeHost.roundIndex !== summary.roundIndex
    )
      return null
    return (
      <StudioOperatorResumeChip
        key={`hr:${summary.roundIndex}`}
        resume={roundResume}
      />
    )
  }

  /**
   * **哪一段回答底下摆哪几条资料**（56b 切片 1）—— 判据是位置，见
   * `collectOperatorAnswerSources` 的头注。
   */
  const answerSources = useMemo(
    () => collectOperatorAnswerSources(entries),
    [entries],
  )

  const blocks = useMemo(() => {
    type Block =
      | { kind: 'entry'; entry: StudioOperatorThreadEntry }
      | { kind: 'tools'; runKey: string; steps: StudioOperatorStepEntry[] }
    const result: Block[] = []
    let group: {
      kind: 'tools'
      runKey: string
      steps: StudioOperatorStepEntry[]
    } | null = null

    for (const entry of entries) {
      if (entry.kind === 'step') {
        /**
         * ⚠ 跳过的那一步（同轮重复提交，什么都没做）**不进过程**（2026-09-24）：
         * 展开过程读到一行「这一步刚才做过了，跳过」只是噪音 —— 它既不是做了的事，
         * 也不是没做成的事。
         */
        if (
          entry.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
          STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.includes(
            entry.step.error.reason,
          )
        )
          continue
        if (group && group.runKey === entry.runKey) {
          group.steps.push(entry)
        } else {
          group = { kind: 'tools', runKey: entry.runKey, steps: [entry] }
          result.push(group)
        }
        continue
      }
      group = null
      result.push({ kind: 'entry', entry })
    }
    return result
  }, [entries])

  /**
   * 每一轮的**最后一个工具块**是哪一个（按块首条目 id 认，2026-09-07 真机）。
   *
   * ⚠ checkpoint 薄卡按它挂 —— 一轮被劈成两个工具块时，两块的 `runKey` 一样、
   * `countRoundChanges` 也一样，各画一张就是两条重复的「已改 N 项」。
   */
  const lastToolsBlockKeys = useMemo(() => {
    const map = new Map<string, string>()
    for (const block of blocks) {
      if (block.kind !== 'tools') continue
      const first = block.steps[0]
      if (first) map.set(block.runKey, first.id)
    }
    return map
  }, [blocks])

  /**
   * 思考并进过程那一行（owner 10-30「这三个重复了，只留『想了 N 秒』」）：每个工具块收下
   * 紧挨在它前面那段只想没说的、和紧跟在它后面那一跳的「想」；被收下的那段话⛔ 再画回执 /
   * 「正在想…」。查资料那几块有自己的一行（调查行），⛔ 收。
   */
  const absorbedThoughts = useMemo(() => {
    const byBlock = new Map<
      string,
      {
        before: StudioOperatorAbsorbedThought[]
        after: StudioOperatorMessageEntry | null
      }
    >()
    const messages = new Set<string>()
    blocks.forEach((block, index) => {
      if (block.kind !== 'tools') return
      const research = block.steps.every(
        ({ step }) =>
          step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
          isOperatorResearchTool(step.tool),
      )
      if (research) return
      const prev = blocks[index - 1]
      const next = blocks[index + 1]
      const before =
        prev?.kind === 'entry' &&
        prev.entry.kind === 'message' &&
        !prev.entry.text &&
        !messages.has(prev.entry.id)
          ? prev.entry
          : null
      const after =
        next?.kind === 'entry' && next.entry.kind === 'message'
          ? next.entry
          : null
      if (before) messages.add(before.id)
      if (after) messages.add(after.id)
      byBlock.set(block.steps[0]?.id ?? '', {
        before: before ? [operatorAbsorbedThoughtOf(before)] : [],
        after,
      })
    })
    return { byBlock, messages }
  }, [blocks])

  /**
   * 载回来的历史按**轮**切开，只摊开最近几轮（第 5 件）。
   *
   * ⚠ 切点取的是「最近 N 轮里第一条的下标」：更早的那些整块折进一颗
   * `<details>`。⛔ 不按条数切 —— 从一轮中间切一刀，摊开的那半截会以一句
   * 没头没尾的助手回复开头。
   */
  const historyCutoff = useMemo(() => {
    const rounds = splitOperatorHistoryRounds(
      historyEntries.map((entry) => entry.kind),
    )
    if (rounds.length <= STUDIO_OPERATOR_HISTORY_OPEN_ROUNDS) return 0
    return (
      rounds[rounds.length - STUDIO_OPERATOR_HISTORY_OPEN_ROUNDS]?.indexes[0] ??
      0
    )
  }, [historyEntries])

  const historySessionDate = useMemo(() => {
    const session = history.sessions.find(
      (item) => item.id === history.currentSessionId,
    )
    return session
      ? format.dateTime(new Date(session.updatedAt), {
          month: 'long',
          day: 'numeric',
        })
      : null
  }, [format, history.currentSessionId, history.sessions])

  const historyGroups = groupOperatorHistoryTools(historyEntries)
  const liveGroups = groupOperatorResearch(
    blocks.map((block) =>
      block.kind === 'tools' &&
      block.steps.every(
        ({ step }) =>
          step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
          isOperatorResearchTool(step.tool),
      )
        ? 'research'
        : block.kind === 'entry' && block.entry.kind === 'message'
          ? 'message'
          : 'result',
    ),
  )
  /**
   * **找到的图摆在哪段回答底下**（搜索期切片 1，附录 I §四）—— 判据是位置，见
   * `collectOperatorAnswerWebFinds` 的头注。折进调查组的那几句（收尾后整组不画）
   * 与还在写的那一句都不当锚：网格挂上去就跟着看不见了。
   * 没挂上的（还在搜 / 回答还没说完 / 这一轮停了）由那一块工具步就地画
   * （`renderWebFind`，同一个 `entryId` 当 key）。找到的视频（搜索期第二片）同一条路。
   */
  const foldedMessageIds = new Set(
    liveGroups.flatMap((group) =>
      group.research
        ? group.indexes.flatMap((index) => {
            const block = blocks[index]
            return block?.kind === 'entry' && block.entry.kind === 'message'
              ? [block.entry.id]
              : []
          })
        : [],
    ),
  )
  const answerWebFinds = collectOperatorAnswerWebFinds(
    entries,
    // 只想没说的那一格（思考回执，10-27）⛔ 当锚。
    (entry) =>
      !entry.streaming &&
      Boolean(entry.text) &&
      !foldedMessageIds.has(entry.id),
  )
  /**
   * **回复里的 `#n`**（搜索期第三片，附录 I §四「模型点名」）：每段回复认哪几张卡（这一轮 +
   * 上一轮找到的），以及每轮最后一段回复点名的那几张（常驻细黑框）。还在跑的那一轮先不圈。
   */
  /**
   * 载回来的历史里找到的卡（11-19：刷新 / 载回后卡片条整条消失）：挂在哪段回答底下、每段回答认哪几个号。
   * 线程里的回复点到它们也认得（`historyFinds.refs` 当作更早几轮找到的）。
   */
  const historyFinds = collectHistoryAnswerWebFinds(historyEntries)
  const findRefs = collectOperatorFindRefs(entries, working, historyFinds.refs)
  /** 历史里一段回答底下那几块：图的网格在上、视频那一排在下（同实时线程）。看大图 / 开原页 / 保存 / 交给她照常。 */
  const renderHistoryWebFinds = (messageIndex: number) => {
    const steps = (historyFinds.byMessage.get(messageIndex) ?? []).flatMap(
      (index) => {
        const entry = historyEntries[index]
        return entry?.kind === 'step' ? [{ index, entry }] : []
      },
    )
    if (steps.length === 0) return null
    const ordered = [
      ...steps.filter(({ entry }) => entry.webImages?.length),
      ...steps.filter(
        ({ entry }) => !entry.webImages?.length && entry.webVideos?.length,
      ),
    ]
    return (
      <div
        data-testid="operator-history-web-finds"
        className="mt-2 flex min-w-0 flex-col gap-3"
      >
        {ordered.map(({ index, entry }) => {
          const entryId = historyFindEntryId(index, entry.id)
          return entry.webImages?.length ? (
            <StudioOperatorWebCandidateGrid
              key={entryId}
              entryId={entryId}
              query={entry.query ?? ''}
              images={entry.webImages}
              webImport={webImport.states[entryId]}
              onSave={webImport.saveCandidates}
              onHandOver={handOverFinds}
              namedFinds={findRefs.named}
            />
          ) : (
            <StudioOperatorWebVideoRow
              key={entryId}
              entryId={entryId}
              query={entry.query ?? ''}
              videos={entry.webVideos ?? []}
              namedFinds={findRefs.named}
            />
          )
        })}
      </div>
    )
  }
  /**
   * 一次联网找的那一块：找图画网格、找视频画一排视频卡；还在搜画灰块，跑完画结果
   * （⛔ 被拒的那一步不画）。
   */
  const renderWebFind = (item: StudioOperatorStepEntry) => {
    const { step } = item
    if (step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error) return null
    if (step.tool === ASSISTANT_OPERATOR_TOOL_IDS.searchWebVideos)
      return (
        <StudioOperatorWebVideoRow
          key={item.id}
          entryId={item.id}
          query={step.payload.query}
          videos={
            step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.running
              ? null
              : (step.result?.videos ?? [])
          }
          placeholderCount={step.payload.limit}
          namedFinds={findRefs.named}
        />
      )
    if (step.tool !== ASSISTANT_OPERATOR_TOOL_IDS.searchWebImages) return null
    return (
      <StudioOperatorWebCandidateGrid
        key={item.id}
        entryId={item.id}
        query={step.payload.query}
        images={
          step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.running
            ? null
            : (step.result?.images ?? [])
        }
        placeholderCount={step.payload.limit}
        webImport={webImport.states[item.id]}
        onSave={webImport.saveCandidates}
        onHandOver={handOverFinds}
        namedFinds={findRefs.named}
      />
    )
  }
  /**
   * 确认卡那一行。⚠ 生成支确认之后它换来一张结果卡：那时这一行挪到**结果卡上面**
   * （`confirmLineBeforeResult`），⛔ 不再钉在线程最末尾（D12 S6）。
   */
  const lastResultId = entries.findLast((item) => item.kind === 'result')?.id
  const confirmLineBeforeResult = Boolean(
    confirm &&
    confirm.kind === ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.generate &&
    confirm.status === STUDIO_OPERATOR_CONFIRM_STATUS_IDS.confirmed &&
    lastResultId,
  )
  /** 卡片助手那几张卡上写的角色名（从宿主快照查；查不到退回 id）。 */
  const characterNameOf = (characterId: string) =>
    operatorHost
      .buildSnapshot()
      .cards?.characters.find((item) => item.id === characterId)?.name ??
    readLibraryCardHands()?.nameOf(characterId) ??
    characterId
  const assistantName = persona?.name?.trim() || t('timeline.assistantFallback')
  const renderConfirm = () =>
    confirm ? (
      <StudioOperatorTimelineRow
        card={STUDIO_OPERATOR_CARD_KINDS.confirm}
        {...(persona ? { persona } : {})}
      >
        {confirm.kind ===
        ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.characterProfile ? (
          /* ── 设定提议卡（卡片助手 C2）：同一个槽位，每格一个勾 ── */
          <StudioOperatorCharacterProfileCard
            prompt={confirm}
            characterName={characterNameOf(confirm.profile.characterId)}
            assistantName={
              persona?.name?.trim() || t('timeline.assistantFallback')
            }
            onKeep={(fields) => void keepCharacterProfile(fields)}
            onDismiss={dismissCharacterProfile}
            formatTime={formatDecidedAt}
          />
        ) : confirm.kind ===
          ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.characterImages ? (
          /* ── 候选图卡（卡片助手 C3）：同一个槽位，每张一个勾 ── */
          <StudioOperatorCharacterImagesCard
            prompt={confirm}
            characterName={characterNameOf(confirm.proposal.characterId)}
            assistantName={assistantName}
            onKeep={(keys) => void keepCharacterImages(keys)}
            onDismiss={dismissCharacterImages}
            formatTime={formatDecidedAt}
          />
        ) : confirm.kind === ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.upscale ? (
          /* ── 放大到 4K：结果做成原卡的新版本（P6）── */
          <StudioOperatorUpscaleCard
            prompt={confirm}
            onAccept={acceptUpscale}
            onDismiss={dismissUpscale}
            formatTime={formatDecidedAt}
          />
        ) : confirm.kind === ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.loraSetup ? (
          /* ── 搭配卡（lora-assistant §12）：同一个槽位，一颗「应用这套搭配」 ── */
          <StudioOperatorLoraSetupCard
            prompt={confirm}
            onApply={() => void applyLoraSetup()}
            onDismiss={dismissLoraSetup}
            formatTime={formatDecidedAt}
          />
        ) : confirm.kind === ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.generate &&
          confirm.request.canvasNodes ? (
          /* ── 几张画布卡一张确认卡（v3 S2 · 方向 C 队列条）── */
          <StudioOperatorQueueCard
            confirm={confirm}
            nodes={confirm.request.canvasNodes}
            {...(operatorHost.canvasTargets?.runOf
              ? { runOf: operatorHost.canvasTargets.runOf }
              : {})}
            costOf={(nodeId) => {
              const state =
                operatorHost.canvasTargets?.generationStateOf?.(nodeId)
              return state ? estimateCanvasNodeCost(state) : null
            }}
            canGenerate={Boolean(operatorHost.apply.canvas?.generate)}
            onConfirm={(nodeIds) => confirmGeneration({ nodeIds })}
            onCancel={cancelGeneration}
            onRetry={retryGeneration}
            {...(operatorHost.canvasTargets
              ? { onLocate: operatorHost.canvasTargets.locate }
              : {})}
            formatTime={formatDecidedAt}
          />
        ) : (
          <StudioOperatorConfirmCard
            /* 换一张卡就重挂：「换个模型」那张要一出来就展开模型那颗。 */
            key={confirm.id}
            confirm={confirm}
            canGenerate={Boolean(
              confirm.kind === ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.generate &&
              (confirm.request.canvasNode
                ? operatorHost.apply.canvas?.generate
                : operatorHost.apply.triggerGeneration),
            )}
            {...(confirm.kind ===
              ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.generate &&
            confirm.request.canvasNode &&
            operatorHost.canvasTargets?.generationStateOf
              ? {
                  canvasState:
                    operatorHost.canvasTargets.generationStateOf(
                      confirm.request.canvasNode.id,
                    ) ?? null,
                }
              : {})}
            onApprove={approvePlan}
            /* 「一步一步来」= 预填「修改计划：」并聚焦（§3.1 ⑤）——
                     ⛔ 不发请求，下一条消息才带 `planApproved: false`。 */
            onDecline={() => {
              declinePlan()
              revisePrompt()
            }}
            onConfirm={confirmGeneration}
            onCancel={cancelGeneration}
            /* 上下文卡提议那一支（§8.1）：提议到达时已写成一行「待确认」，
                     「存这张卡」把它翻面，「不用」把它删掉。 */
            onSaveCard={() => void saveContextCard()}
            onDismissCard={() => void dismissContextCard()}
            onRetry={retryGeneration}
            formatTime={formatDecidedAt}
            /* 四颗旋钮的真值 —— 宿主现算的那一份（§5.2）。缺席时卡退回
                     只读读数（LoRA 装配台就是这一档）。 */
            {...(operatorHost.generationControls
              ? { controls: operatorHost.generationControls }
              : {})}
            {...(operatorHost.searchGrounding
              ? { searchGrounding: operatorHost.searchGrounding }
              : {})}
            {...(operatorHost.generationDraft
              ? { draft: operatorHost.generationDraft }
              : {})}
            /* 「旧值 → 新值」的旧值：这一轮助手第一次动那一格之前的值。 */
            origins={confirmOrigins}
          />
        )}
      </StudioOperatorTimelineRow>
    ) : null

  const renderBlock = (block: (typeof blocks)[number]) => {
    if (block.kind === 'tools') {
      /**
       * ⚠ **跳过不算失败**（2026-09-12 实测第 7 步）：同轮重复的那一步被去重
       * （`repeatedStep`）时日志写的是「刚才做过了，跳过」，而它此前被计进
       * 「N 失败」—— 一轮全做成了的操作顶着一笔红字。名单见
       * `STUDIO_OPERATOR_SKIPPED_REJECT_REASONS`。
       */
      const rejected = block.steps.filter(
        (item) => item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error,
      )
      const skipped = rejected.filter(
        (item) =>
          item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
          STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.includes(
            item.step.error.reason,
          ),
      ).length
      const drafts = rejected.filter(
        (item) =>
          item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
          item.step.draft === true,
      ).length
      const failed = rejected.length - skipped - drafts
      const roundSteps = entries.flatMap((entry) =>
        entry.kind === 'step' && entry.runKey === block.runKey ? [entry] : [],
      )
      /** 收尾时还作数的失败：不是草稿、不是「跳过」、之后同一种工具也没再做成。 */
      const stillFailed = (item: (typeof roundSteps)[number], index: number) =>
        item.step.status === 'error' &&
        !item.step.draft &&
        !STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.includes(
          item.step.error.reason,
        ) &&
        !roundSteps
          .slice(index + 1)
          .some(
            (later) =>
              later.step.tool === item.step.tool &&
              later.step.status === 'done',
          )
      const blocker = roundSteps.findLast(stillFailed)?.step
      /** 被拒的那几格（11-18 真机）：逐条写「比例要 7:3，没改成 · 仍是 1:1，可选 …」。 */
      const refusedValues = roundSteps.flatMap((item, index) =>
        item.step.status === 'error' &&
        item.step.error.value &&
        stillFailed(item, index)
          ? [item.step.error.value]
          : [],
      )
      const running = block.steps.some(
        (item) =>
          item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.running,
      )
      /* checkpoint 只在**这一轮真的收尾了**之后出现（§2.13）：还在跑就
                 挂一张「已改 3 项」，用户会以为它已经改完了。 */
      /**
       * ⚠ checkpoint 只挂在这一轮**最后一个**工具块上（2026-09-07 真机）：一轮里
       * 「几步 → 说一句 → 又几步」会被劈成两个 `tools` 块（`blocks` 遇到非 step
       * 条目就断组），而 `countRoundChanges` 数的是**整轮**——两个块各画一张，
       * 用户读到的是两条一模一样的「已改 2 项：提示词」。
       */
      const lastToolsBlock = lastToolsBlockKeys.get(block.runKey)
      const roundDone = !working || block.runKey !== latestRunKey
      const changeCountInRound = countRoundChanges(block.runKey)
      /**
       * ⚠ 薄卡的后半句读**这一条**而不是 `roundFields`（2026-09-12 实测第 9 步）：
       * 记规则那一步进得了「N 项」的数（它可撤），却进不了登记簿（表单没动），
       * 于是薄卡上写着「已改 1 项：」——冒号后面空着。见
       * `roundChangeLabelKeys` 的头注。
       */
      const changeLabelKeys = roundChangeLabelKeys(block.runKey)
      /**
       * 这一组是不是一次调查 —— `null` 就退回 `ToolGroup`（56b 切片 2）。
       */
      const researchSummary = summarizeOperatorResearchBlock(block.steps)
      /**
       * 写提示词时系统要交代的那句（NAI 标签核对 · 视频负面项进正文）——
       * 取这一组最后一次写提示词。
       */
      const promptNote = block.steps
        .map((item) =>
          !item.undone &&
          item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.done &&
          item.step.tool === ASSISTANT_OPERATOR_TOOL_IDS.setPrompt &&
          (item.step.payload.tagCheck || item.step.payload.negativeFolded)
            ? item.step.payload
            : undefined,
        )
        .findLast(Boolean)
      const logItems = block.steps.map((item) => (
        <div
          key={item.id}
          className="group/step flex min-w-0 items-start gap-2"
        >
          <div className="min-w-0 flex-1">
            <StudioOperatorLogItem step={item.step} undone={item.undone} />
          </div>
        </div>
      ))
      /**
       * 这一块里**还没挂到回答底下**的找图 / 找视频（搜索期切片 1 · 第二片）：还在搜
       * （灰块）、回答还没说完、或者这一轮没等到回答就停了 —— 就地画在过程那一行**外面**
       * （⛔ 折进组里：组默认收起，找到的东西就又藏起来了）。回答一说完它就搬到回答底下。
       */
      const orphanWebFinds = orderOperatorWebFinds(
        block.steps.filter(
          (item) =>
            (item.step.tool === ASSISTANT_OPERATOR_TOOL_IDS.searchWebImages ||
              item.step.tool === ASSISTANT_OPERATOR_TOOL_IDS.searchWebVideos) &&
            /* 一条没找到的⛔ 留一块空行：本来就不画，这一块也别占位。 */
            (item.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.running ||
              isOperatorWebFindFound(item)) &&
            !answerWebFinds.anchored.has(item.id),
        ),
      ).map(renderWebFind)
      const orphanWebFindList =
        orphanWebFinds.length > 0 ? (
          <div
            data-testid="operator-web-finds-pending"
            className="mt-2 flex min-w-0 flex-col gap-3"
          >
            {orphanWebFinds}
          </div>
        ) : null
      const compactCanvasChanges =
        roundDone &&
        changeCountInRound > 0 &&
        lastToolsBlock === block.steps[0]?.id &&
        failed === 0 &&
        !running &&
        !researchSummary &&
        block.steps.every(
          (item) =>
            item.step.tool === ASSISTANT_OPERATOR_TOOL_IDS.canvasApply ||
            item.step.tool === ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch,
        )
      /**
       * 本轮改动的「撤销」—— 紧跟在过程那一行后面（D12 P5）；只挂在这一轮
       * **最后一个**工具块上、且这一轮真的收尾了之后。
       */
      /**
       * ⭐ **跑完只留结果**（owner 2026-09-30「我不关心它是怎么思考的」）：这一轮收尾
       * 之后，过程那一行整条不画 —— 用户读的是回复、来源和卡。
       * ⚠ 两种情况照旧留着，它们是结果不是过程：这一轮以没解决的失败收尾（那一刻
       *   唯一要读的东西，整轮的尝试都留着查）· 写提示词时系统要交代的那句。撤销
       *   （checkpoint）另外单独留。
       * ⚠ 找到的图**不再**是例外（搜索期切片 1）：网格不住在过程行里了 —— 挂在回答
       *   底下，没等到回答的那几块（`orphanWebFindList`）过程行藏了也照样画。
       */
      const processHidden =
        roundDone && !running && blocker?.status !== 'error' && !promptNote
      const changedCards =
        roundDone &&
        changeCountInRound > 0 &&
        lastToolsBlock === block.steps[0]?.id &&
        operatorHost.canvasTargets
          ? collectCanvasChangedCards(
              allEntries,
              block.runKey,
              operatorHost.canvasTargets.nameOf,
              operatorHost.canvasTargets.createdIdOf,
              (key) => t(key),
            )
          : []
      const changedCardList =
        changedCards.length > 0 && operatorHost.canvasTargets ? (
          <StudioOperatorChangedCards
            cards={changedCards}
            onLocate={operatorHost.canvasTargets.locate}
          />
        ) : null
      const checkpoint =
        roundDone &&
        changeCountInRound > 0 &&
        lastToolsBlock === block.steps[0]?.id ? (
          <StudioOperatorCheckpointCard
            runKey={block.runKey}
            count={changeCountInRound}
            fieldSummary={format.list(changeLabelKeys.map((key) => t(key)))}
            onRevert={revertRound}
            {...(compactCanvasChanges && !processHidden
              ? { details: logItems, detailsCount: block.steps.length }
              : {})}
          />
        ) : null
      /** 并进这一行的「想」（owner 10-30 合并成一行）。 */
      const absorbed = absorbedThoughts.byBlock.get(block.steps[0]?.id ?? '')
      const toolGroup = (
        <StudioOperatorLiveToolGroup
          {...(absorbed ? { thoughtsBefore: absorbed.before } : {})}
          after={absorbed?.after ?? null}
          total={block.steps.length}
          failed={failed}
          skipped={skipped}
          running={running}
          trailing={checkpoint}
          runningTitle={(() => {
            /* §9.1 人话动词：按这一步的动词取，⛔ 不读模型起的标题。 */
            const current = block.steps.findLast(
              (item) => item.step.status === 'running',
            )?.step
            return current
              ? t(`running.${operatorRunningPhrase(current)}`)
              : undefined
          })()}
          /* ⚠ 只在**本轮收尾后**说（D12 C11）：跑着的时候被退回的那一步
                       多半下一刻就换条路成了，中途亮一条红字是假警报。 */
          failure={
            roundDone &&
            lastToolsBlock === block.steps[0]?.id &&
            blocker?.status === 'error' ? (
              /* 被拒的那几格每格一行：哪一格、要的什么（红）· 仍是什么、能选哪些（灰）；
                 最后那条失败不是改值（没有 `value`）时照旧再写它那一行。 */
              <>
                {refusedValues.map((value, index) => (
                  <p
                    key={`${value.field}:${index}`}
                    data-testid="operator-refused-value"
                  >
                    <span className="text-status-risk">
                      {t('toolGroup.refusedValue.head', {
                        field: t(`toolGroup.refusedValue.field.${value.field}`),
                        requested: value.requested,
                      })}
                    </span>
                    <span className="text-muted-foreground">
                      {t('toolGroup.refusedValue.tail', {
                        current:
                          value.current ?? t('toolGroup.refusedValue.notSet'),
                        options: value.options.join(
                          t('toolGroup.refusedValue.separator'),
                        ),
                      })}
                    </span>
                  </p>
                ))}
                {blocker.error.value ? null : (
                  <p>
                    <span className="text-status-risk">
                      {blocker.tool === ASSISTANT_OPERATOR_TOOL_IDS.setPrompt
                        ? t('toolGroup.promptUnchanged')
                        : t('toolGroup.blocked')}
                    </span>
                    <span className="text-muted-foreground">
                      {'：'}
                      {t(`reject.${blocker.error.reason}`)}
                    </span>
                  </p>
                )}
              </>
            ) : null
          }
        >
          {logItems}
        </StudioOperatorLiveToolGroup>
      )
      /** 跑完过程行不画，但并进来的「想了 N 秒」那一行要留（owner 10-30「只留这个」）。 */
      const keepThoughtRow =
        processHidden &&
        Boolean(
          absorbed &&
          [
            ...absorbed.before,
            ...(absorbed.after ? [absorbed.after] : []),
          ].some(
            (item) =>
              item.thinking ||
              item.thoughts?.length ||
              (item.thoughtMs ?? 0) >=
                STUDIO_OPERATOR_STREAMING.thinkingRevealMs,
          ),
        )
      return (
        <div
          key={`tools:${block.runKey}:${block.steps[0]?.id}`}
          /* 面板顶部那条钉住常驻条点回来的锚点（`jumpToResearch`）。 */
          data-research-run={block.runKey}
        >
          {processHidden ? (
            <>
              {keepThoughtRow ? (
                <StudioOperatorTimelineRow
                  card={STUDIO_OPERATOR_CARD_KINDS.evidence}
                >
                  {toolGroup}
                </StudioOperatorTimelineRow>
              ) : null}
              {orphanWebFindList ? (
                <StudioOperatorTimelineRow
                  card={STUDIO_OPERATOR_CARD_KINDS.evidence}
                >
                  {orphanWebFindList}
                </StudioOperatorTimelineRow>
              ) : null}
              {/* 留着「想了 N 秒」那一行时撤销已经跟在它后面（`trailing`），⛔ 再画一条。 */}
              {(checkpoint && !keepThoughtRow) || changedCardList ? (
                <StudioOperatorTimelineRow
                  card={STUDIO_OPERATOR_CARD_KINDS.system}
                >
                  {keepThoughtRow ? null : checkpoint}
                  {changedCardList}
                </StudioOperatorTimelineRow>
              ) : null}
            </>
          ) : !compactCanvasChanges ? (
            <StudioOperatorTimelineRow
              card={STUDIO_OPERATOR_CARD_KINDS.evidence}
            >
              {
                /**
                 * ⭐ **调查卡退场**（56b 切片 1）：这一轮查到的结论与证据现在长在
                 * **回答底下**（来源卡 + 媒体条，`StudioOperatorMessageBody`），过程
                 * 留在这一折里。⛔ 别把那张卡找回来 —— 它把证据摆在回答**前面**，
                 * 读起来是「先看完它的过程，再看它说了什么」。
                 * ⭐ **查过东西的那一组换成调查行**（56b 切片 2）：跑着是一行微光，
                 * 跑完收成灰底一行「搜了 N 条 · 读了 M 页」，点它才展开步骤。
                 * ⚠ 有失败步时**退回 ToolGroup**：那一行上没有失败的位置，而失败
                 * 恰恰是那一刻唯一要读的东西。
                 */
                researchSummary && failed === 0 ? (
                  <>
                    <StudioOperatorResearchProgress
                      depth={researchSummary.depth}
                      running={running}
                      found={researchSummary.found}
                      readPages={researchSummary.readPages}
                      xVideosWatched={researchSummary.xVideosWatched}
                      webSearchFallback={researchSummary.webSearchFallback}
                    >
                      {logItems}
                    </StudioOperatorResearchProgress>
                    {/* 查完又改了东西的那一组（NAI 先查 Danbooru 再写标签）撤销照样在。 */}
                    {checkpoint}
                  </>
                ) : (
                  toolGroup
                )
              }
              {!running && promptNote ? (
                <StudioOperatorPromptNote
                  tagCheck={promptNote.tagCheck}
                  negativeFolded={promptNote.negativeFolded}
                />
              ) : null}
              {orphanWebFindList}
              {changedCardList}
            </StudioOperatorTimelineRow>
          ) : null}
          {!processHidden && compactCanvasChanges && checkpoint ? (
            <StudioOperatorTimelineRow card={STUDIO_OPERATOR_CARD_KINDS.system}>
              {checkpoint}
              {changedCardList}
            </StudioOperatorTimelineRow>
          ) : null}
        </div>
      )
    }

    const entry = block.entry
    switch (entry.kind) {
      case 'user':
        return (
          <StudioOperatorTimelineRow
            key={entry.id}
            card={STUDIO_OPERATOR_CARD_KINDS.message}
            speaker={STUDIO_OPERATOR_SPEAKERS.user}
            {...(persona ? { persona } : {})}
          >
            <StudioOperatorUserText
              text={entry.text}
              attachments={entry.attachments}
              references={messageImageReferences.get(entry.id)}
              textNodeNames={textNodeNames}
              {...(entry.mentions ? { mentions: entry.mentions } : {})}
              onMentionClick={openMention}
              isMentionMissing={isMentionMissing}
            />
          </StudioOperatorTimelineRow>
        )
      /**
       * 助手正文 —— **整段一次到齐**的那一条（v2 §13.1 / 拍板 13）。
       *
       * ⚠ `streaming` 为真且还没有字 = **发送即回显**的占位行：头像已经在了，
       *   正文位画三点脉冲，高度就是一行正文高，第一个字到达时不跳。
       */
      case 'message': {
        /**
         * ⭐ **资料长在回答底下**（56b 切片 1）：这一段话之前查到的证据在这里
         * 变成句尾角标 + 媒体条 + 一排来源卡。⛔ 不再有那张摆在回答前面的调查卡。
         */
        const attached = answerSources.get(entry.id)
        const researchSteps = (attached?.steps ?? []).flatMap((index) => {
          const item = entries[index]
          return item && item.kind === 'step' ? [item] : []
        })
        const answer =
          researchSteps.length > 0
            ? toOperatorAnswerSources(researchSteps)
            : null
        const runKey = attached?.runKey ?? ''
        /**
         * 这段话之前找到的图与视频（搜索期切片 1 · 第二片）—— 摆在正文底下、来源卡上面，
         * 图的网格在上、视频那一排在下（`orderOperatorWebFinds`）。
         */
        const found = answerWebFinds.byMessage.get(entry.id)
        const thoughtAbsorbed = absorbedThoughts.messages.has(entry.id)
        // 只想没说、「想」又并进了过程那一行：这一段整条不画（⛔ 留一个空头像行）。
        if (thoughtAbsorbed && !entry.text) return null
        const isLatestChatReply =
          entry.id === latestChatReplyId ||
          Boolean(entry.chat && entry.streaming)
        const renderBody = (live: StudioOperatorMessageEntry) => (
          <StreamActivity.Provider value={updateWriters}>
            <StudioOperatorMessageBody
              entry={live}
              thoughtAbsorbed={thoughtAbsorbed}
              compactActions={mobileChatWindow}
              hideInlineVoice={mobileChatWindow && isLatestChatReply}
              {...(entry.streaming && !entry.text
                ? { onSwitchModel: switchModelAndRetry }
                : {})}
              references={messageImageReferences.get(entry.id)}
              findRefs={findRefs.byMessage.get(entry.id)}
              {...(found
                ? {
                    webFinds: (
                      <div
                        data-testid="operator-answer-web-finds"
                        className="flex min-w-0 flex-col gap-3"
                      >
                        {orderOperatorWebFinds(found).map(renderWebFind)}
                      </div>
                    ),
                  }
                : {})}
              {...(answer
                ? {
                    sources: answer.sources,
                    pinned: isPinned(runKey, answer.summary.evidenceRefs),
                    onTogglePin: () => togglePin(runKey, answer.summary),
                    /* 「深入调查」= 再跑一轮并加源（§9.1 ③）。⚠ 走的是**普通
                       一轮**（发一句话），⛔ 不另开一条绕过工具环的检索路径。 */
                    onDeepResearch: () => submit(t('research.expandPrompt')),
                  }
                : {})}
              /* 「用 Grok 搜这一次」：只这一轮用创作者自己的 Grok key（owner
                 2026-10-14）。跑着时不给：排队那一句带不上这一次的授权。 */
              {...(answer?.offerGrokForX && !working
                ? {
                    onSearchXWithGrok: () =>
                      send(t('research.xWithGrokPrompt'), [], {
                        searchWithGrok: true,
                      }),
                  }
                : {})}
            />
          </StreamActivity.Provider>
        )
        return (
          <StudioOperatorTimelineRow
            key={entry.id}
            card={STUDIO_OPERATOR_CARD_KINDS.message}
            {...(persona ? { persona } : {})}
          >
            <LiveMessage entry={entry}>
              {(live) =>
                isLatestChatReply ? (
                  <StudioOperatorReplyActions
                    entry={live}
                    busy={working}
                    compact={mobileChatWindow}
                    {...(mobileChatWindow && entry.voice
                      ? {
                          voiceSlot: (
                            <StudioOperatorChatVoice
                              entryId={entry.id}
                              voice={entry.voice}
                              compact
                            />
                          ),
                        }
                      : {})}
                    onRegenerate={regenerate}
                    onSelectVersion={(index) =>
                      selectReplyVersion(entry.id, index)
                    }
                    onRewrite={(text) =>
                      rewriteReply(entry.id, text, characterCardId)
                    }
                  >
                    {renderBody(live)}
                  </StudioOperatorReplyActions>
                ) : (
                  renderBody(live)
                )
              }
            </LiveMessage>
          </StudioOperatorTimelineRow>
        )
      }
      case 'plan': {
        /**
         * ⭐ **在跑的计划画成一张清单**（D12 S9）：计划只出现一次，逐项打勾 ——
         * ✓ 做完 · › 正在做 · ○ 还没到 · × 没做成。续跑那几轮不再落新计划，勾
         * 都打在这一张上。没有进度的计划在 `entries` 那一层就滤掉了，不画。
         */
        const progress = entry.progress
        /**
         * ⭐ 清单只在**这一轮还在跑**时画（owner 2026-09-30「我不关心它是怎么思考的」）：
         * 跑着它就是那一行状态，收尾后它是过程 —— 做成了什么由回复与撤销说。
         */
        const livePlan =
          working &&
          entries.findLast((item) => item.kind === 'plan')?.id === entry.id
        if (progress && livePlan) {
          const current = working
            ? progress.findIndex((state) => state === 'pending')
            : -1
          return (
            <StudioOperatorTimelineRow
              key={entry.id}
              card={STUDIO_OPERATOR_CARD_KINDS.message}
              {...(persona ? { persona } : {})}
            >
              <ol
                data-testid="operator-plan"
                aria-label={t('planFold', { count: entry.steps.length })}
                className="flex flex-col gap-1 text-2sm"
              >
                {entry.steps.map((step, index) => {
                  const state = progress[index] ?? 'pending'
                  const active = index === current
                  const PlanMark = active ? ChevronRight : PLAN_MARKS[state]
                  return (
                    <li
                      key={`${index}:${step}`}
                      data-testid="operator-plan-item"
                      data-state={active ? 'active' : state}
                      className={cn(
                        'flex items-baseline gap-2',
                        active
                          ? 'font-semibold text-foreground'
                          : 'text-muted-foreground',
                      )}
                    >
                      <PlanMark
                        className="size-3 shrink-0 translate-y-px"
                        aria-hidden
                      />
                      <span className="min-w-0">{step}</span>
                    </li>
                  )
                })}
              </ol>
            </StudioOperatorTimelineRow>
          )
        }
        return null
      }
      case 'step':
        return null
      /**
       * **结果卡**（v2 §6，commit #10）—— 生成中 / 单张 / 多张三态一颗组件。
       *
       * ⚠ 它走**结果**那一档沟位（`big` 实心节点）而不是助手消息：这一条不是
       * 谁说的话，是「这一批出来了」。
       */
      case 'result':
        return (
          <Fragment key={entry.id}>
            {/* D12 S6：「已确认 · 时间」那一行排在它换来的结果卡**上面**。 */}
            {confirmLineBeforeResult && entry.id === lastResultId
              ? renderConfirm()
              : null}
            <StudioOperatorTimelineRow card={STUDIO_OPERATOR_CARD_KINDS.result}>
              <StudioOperatorResultRow
                entry={entry}
                // 「先搜再画」的资料只认工作台当前这一轮（⛔ 不进对话历史）。
                searchGrounding={
                  entry.request?.searchGrounding
                    ? (operatorHost.searchGroundingForResult?.(entry.id) ??
                      null)
                    : null
                }
                onRerun={(target) =>
                  target.request && rerunGeneration(target.request)
                }
                onUseAsReference={useResultAsReference}
                /* 成品在舞台上（脸说了算，⛔ 不按域分叉）：对话里只留一行引用，点一下定位。 */
                onStage={operatorHost.face.resultsOnStage}
                onLocate={(item) => {
                  /* 手机上面板是接近满屏的底部 Sheet，舞台被它盖着：先收起再定位，
                     否则滚过去、选中了也看不见（= 点了没反应）。Sheet 是 `modal={false}`，
                     不锁 body 滚动，滚动与收起同一拍做。找不到就不收：结果行自己就地展开。 */
                  const found = locateStudioStageGeneration(item.id)
                  if (found && isMobile) operatorHost.setOpen(false)
                  return found
                }}
              />
            </StudioOperatorTimelineRow>
          </Fragment>
        )
      case 'system':
        return (
          <StudioOperatorTimelineRow
            key={entry.id}
            card={STUDIO_OPERATOR_CARD_KINDS.system}
          >
            <div
              data-testid="operator-system-line"
              data-failed={entry.retry ? 'true' : undefined}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs leading-relaxed text-muted-foreground"
            >
              {/* P4 第 2 项：生成失败只一行 —— 红点 + 原因 +「重试」，⛔ 不套框。
                  「重试」出一张新的生成确认卡（钱闸照旧）；底下一句写明怎么换模型。 */}
              {entry.retry ? (
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full bg-status-risk"
                />
              ) : null}
              <span className="min-w-0">
                {/* ⚠ 两种 subject：`revertField` 存的是**字段 id**（要过词表
                          才是人话），`undoStep` 存的是模型写的那行标题（本来就是
                          人话，翻译它等于把它弄丢）。 */}
                {/* ⚠ 第三种 subject：`videoFramesFailed` 存的是抽帧失败的**原因码**
                          （六条修法各不相同，见常量头注），人话在这里过词表。 */}
                {t(`system.${entry.code}`, {
                  subject: describeSystemSubjects(
                    entry,
                    (subject) =>
                      entry.code === 'revertField'
                        ? t(`field.${subject}`)
                        : entry.code === 'videoFramesFailed'
                          ? t(`videoFrameCaptureReason.${subject}`)
                          : subject,
                    (items) => format.list(items),
                  ),
                  count: entry.count ?? 0,
                })}
              </span>
              {entry.retry ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="operator-generation-retry"
                    onClick={() => rerunGeneration(entry.retry!)}
                  >
                    {t('error.retry')}
                  </Button>
                </span>
              ) : null}
              {/* 「换个模型」11-18 随确认卡上的旋钮一起删（卡只做摘要）：换模型的路只剩工作台 /
                  跟助手说，这一句把路写明，⛔ 失败行不能是死胡同。 */}
              {entry.retry ? (
                <span
                  data-testid="operator-generation-switch-hint"
                  className="basis-full"
                >
                  {t('error.switchModelHint')}
                </span>
              ) : null}
              {/* 收下的设定 / 挂上的图也能退（`p-assistant-undo`）：撤一次就摘掉。 */}
              {entry.cardUndo ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="operator-card-write-undo"
                  onClick={() => void undoCardWrite(entry.id)}
                >
                  {t('checkpoint.undo')}
                </Button>
              ) : null}
            </div>
          </StudioOperatorTimelineRow>
        )
      /**
       * 规则薄卡（§2.21 / §10，拍板 23）—— **系统行档**，⛔ 不用状态色：
       * 规则不是成功也不是警告。
       */
      case 'rule':
        return (
          <StudioOperatorTimelineRow
            key={entry.id}
            card={STUDIO_OPERATOR_CARD_KINDS.system}
          >
            <RuleChip
              ruleId={entry.ruleId}
              text={entry.text}
              source={entry.source}
              createdAt={entry.createdAt}
              onView={onOpenProjectRules}
            />
          </StudioOperatorTimelineRow>
        )
      /**
       * **本轮结论记录**（v2 §7.7，commit #13）——「这一轮到此为止」的分隔块。
       *
       * ⚠ **不套 `StudioOperatorTimelineRow`**：它是全宽分节符（画板 Main），
       * 而那一颗会把内容推进 24px 的沟里并配一个节点形状 —— 缩进之后它读起来
       * 就成了「时间线上的又一条发言」，而它恰恰是用来把发言分段的。
       * ⛔ 这不是给五类卡开的第六档（`STUDIO_OPERATOR_CARD_KINDS` 一个字没改）。
       */
      case 'roundSummary':
        // ⚠ 记录本身不画（见 `renderHistoryRound` 头注），只留续跑那一颗。
        return roundResume &&
          resumeHost?.scope === 'live' &&
          resumeHost.roundIndex === entry.summary.roundIndex ? (
          <StudioOperatorResumeChip key={entry.id} resume={roundResume} />
        ) : null
      case 'domainMark':
        return (
          <StudioOperatorTimelineRow
            key={entry.id}
            card={STUDIO_OPERATOR_CARD_KINDS.system}
          >
            <StudioOperatorDomainMark domain={entry.domain} />
          </StudioOperatorTimelineRow>
        )
    }
  }

  /** 错误条「配置 Key」就地配的那一家（与「满意」评估同一跳）。 */
  const errorKeySetup = assistantKeySetupForError({
    errorCode,
    missingKey: errorMissingKey,
  })

  /*
    出完图自己看、再改几轮（owner 2026-10-29，默认 1 轮）：点一下换档（1 → 2 → 3 → 出完就停 → 1）。
    ⭐ 每一批照样摆确认卡等创作者按（owner 11-10：所有台都不替你按）。
    ⚠ 只在有生成键的宿主上画：工作台那颗（图片 / 视频档）或画布卡自己那颗。
    ⭐ 住「思考」那张参数卡底部（手机 iOS 稿 v19；桌面 owner 2026-11-04 B 跟进）——
      工具行上只留 ＋ · 模型 · 思考 · 发送。
  */
  const autoReviewChip =
    operatorHost.apply.triggerGeneration || operatorHost.apply.canvas ? (
      <button
        type="button"
        data-testid="operator-auto-review"
        onClick={() =>
          setOperatorAutoReviewRounds(
            (autoReviewRounds + 1) % (ASSISTANT_AUTO_REVIEW_ROUNDS.max + 1),
          )
        }
        className={cn(
          'touch-target-y w-full whitespace-nowrap rounded-full px-2.5 text-left text-2sm text-foreground hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus',
          isMobile ? 'min-h-11' : 'min-h-9',
        )}
      >
        {autoReviewRounds > 0
          ? t('autoReview.rounds', { count: autoReviewRounds })
          : t('autoReview.off')}
      </button>
    ) : null

  return (
    <>
      {/* ── 头部（v2 §4.1）—— 进度带整条删掉（决策 14），进度由状态词说（§3.6）。 */}
      <StudioOperatorHeader
        working={working}
        history={history}
        onNewThread={() => newThread()}
        onOpenAssistantSettings={onOpenAssistantSettings}
        onCollapse={onCollapse}
        avatar={headerAvatar}
        mobileChatWindow={mobileChatWindow}
        {...(mobileChatWindow
          ? {
              mobileSubtitle: (
                <StudioOperatorModelChip
                  value={persona?.routeModel ?? ASSISTANT_ROUTE_MODEL_AUTO}
                  onChange={selectRouteModel}
                  open={modelPickerOpen}
                  onOpenChange={changeModelPickerOpen}
                  searchable
                  mobileHeader
                  effortControl={{
                    value:
                      persona?.reasoningEffort ??
                      ASSISTANT_PERSONA_DEFAULTS.reasoningEffort,
                    onChange: onSelectReasoningEffort,
                  }}
                  footer={autoReviewChip}
                />
              ),
            }
          : {})}
        /* ⚠ 续跑 chip 的正位是**结论记录块的尾部**（§3.6）——头部这一颗只在
           一条结论记录都没有时出现（见 `resumeHost` 的头注）。 */
        {...(resumeStepNumber === null || resumeHost !== null
          ? {}
          : {
              resume: { stepNumber: resumeStepNumber, onResume: resumePlan },
            })}
      />

      {/* 开着语音时头下面那一条（②c-2）：桌面白框里展开；手机全屏聊天已收进右上 🔊 浮层，0 额外占高。 */}
      {!mobileChatWindow &&
      (headerAvatar === 'board' || headerAvatar === 'boardStatic') ? (
        <StudioOperatorVoiceStrip />
      ) : null}

      {/* ── 钉住的证据常驻条（§3.2）——钉住之后在面板顶部留一份，可点回卡。
          ⚠ 排在头部之下、时间线之上：它是「这一整轮都别忘了这句」，
            不是一条时间线上的发言。⛔ 一条都没钉住时整条不渲染。 */}
      <StudioOperatorPinnedEvidence
        items={pinnedItems}
        onJump={jumpToResearch}
        onUnpin={unpinEvidence}
      />

      {threadLoading ? (
        <div role="status" className="sr-only">
          {t('history.switching')}
        </div>
      ) : null}
      {history.error ? (
        <div
          role="alert"
          className="flex items-center gap-2 px-3 py-2 text-2sm text-status-risk"
        >
          {history.error}
          {saveFailed ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void history.retrySave()}
            >
              {t('history.retrySave')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {/* D12 U1：对话区与输入区在浮层宿主里用实底 bg-card；在 /studio 外壳里继承左栏暖石材面（board）或主白板（boardStatic）。 */}
      <div
        data-testid="operator-body"
        data-seat={centered ? 'center' : 'bottom'}
        className={cn(
          'relative min-h-0 flex-1',
          centered ? 'operator-seat-center' : 'flex flex-col',
          headerAvatar === 'board' || homeBoard ? 'bg-transparent' : 'bg-card',
        )}
        aria-busy={threadLoading}
      >
        <StudioOperatorSeatMotion
          seat={centered ? 'center' : 'bottom'}
          opening={opening}
          threadRef={threadRef}
          wordsRef={wordsRef}
          dockRef={dockRef}
          boxRef={inputAreaRef}
        />
        {/* ── 时间线沟（§11.3）──────────────────────────────────────
          ⚠ 滚的是外面这一层，贯穿竖线画在里面那一层：线要跟着内容一起滚，
            画在滚动容器上会得到一条钉在视口里、内容从它旁边流过去的假线。
          ⚠ 换对话时只有这一格换成骨架、不可点；输入框 ⛔ 跟着 `inert`：那会掐掉焦点和
            正在用的输入法（发送由 `threadLoading` 拦着）。 */}
        <StudioOperatorTimelineList
          ref={threadRef}
          frameRef={wordsRef}
          loading={threadLoading}
          aria-busy={working || draining}
          data-testid="operator-thread"
          onScroll={handleThreadScroll}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto',
            mobileChatWindow && 'operator-mobile-chat',
          )}
        >
          <div
            /* 空态时这一格**恰好是会话区那么高**（`h-full`），居中交给空态自己
               那两根可伸可缩的 spacer —— ⛔ 不用 `min-h-full` + `justify-center`：
               前者让容器跟着内容长（spacer 于是永远不让步），后者在真的装不下时
               把顶端推到滚不到的地方。
               ⚠ 只在空态换布局：有内容时这里是一串按顺序堆的行，⛔ 不给它们换
               一套 flex 语义。 */
            className={cn(
              'relative px-4 pt-4 pb-8',
              homeBoard &&
                'mx-auto w-full max-w-3xl px-4 pt-3 pb-4 md:px-6 md:pt-8 md:pb-10',
              // 521–767 居中那一组收到 576 宽（两边各 12 的留白算在 600 里）；手机本来就没这么宽。
              centered && 'max-w-150 pt-4 pb-4 md:max-w-3xl md:pt-4 md:pb-4',
              centered && !greeting.entry && 'pb-6 md:pb-6',
              threadEmpty &&
                !centered &&
                !greeting.entry &&
                'flex h-full min-h-0 flex-col',
            )}
          >
            {/* 每段对话自己一份：展开着的过程、正在写的字都不带到下一段。 */}
            <div key={localThreadId}>
              {/* ── 空态（§4.2）—— ⛔ 不再是一行灰字：头像 + 自我介绍 + 三颗起手势。
                和她聊的新会话里换成她卡上的开场白（她先开口，酒馆 first_mes）。 */}
              {opening === null ? null : greeting.entry ? (
                <StudioOperatorTimelineRow
                  card={STUDIO_OPERATOR_CARD_KINDS.message}
                  {...(persona ? { persona } : {})}
                >
                  <div
                    data-testid="operator-greeting"
                    className="flex w-full min-w-0 flex-col gap-1"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <StudioOperatorMessageBody
                        entry={greeting.entry}
                        greetingOffered
                      />
                      {greeting.entry.versions ? (
                        <div className="flex items-center">
                          <StudioOperatorVersionSwitch
                            shown={greeting.entry.versionIndex ?? 0}
                            total={greeting.entry.versions.length}
                            busy={working}
                            onSelect={greeting.select}
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                </StudioOperatorTimelineRow>
              ) : centered ? (
                <StudioOperatorHomeLine
                  face={operatorHost.face}
                  {...(persona ? { persona } : {})}
                />
              ) : (
                <StudioOperatorEmptyState
                  face={operatorHost.face}
                  {...(persona ? { persona } : {})}
                />
              )}

              {/* ── 日期分隔线（D12 B3 / S14）：排在那一天的**第一条之前**。
              ⚠ 日期取的是这条会话的 `updatedAt`（库里没有逐条时刻）——⛔ 不拿
              「现在」去填每一条，那是编数据。 */}
              {historyEntries.length > 0 && historySessionDate ? (
                <p
                  data-testid="operator-history-divider"
                  className="mb-1 flex items-center gap-2 text-2xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
                >
                  {historySessionDate}
                </p>
              ) : null}

              {/* ── 载回来的只读历史（P4-B）───────────────────────────────
              ⚠ 条目 id 是**本次页面加载现编的序号**（`user-3`），刷新之后从头再编
                一遍，所以它会在两条轴上撞车：
                ① 历史 ↔ 新线程 —— `h:` 前缀挡住这一条；
                ② 历史 ↔ 历史 —— **一条跨了几次页面加载的线程，存下来的那个数组里
                   本身就有两个 `user-1`**（保存时是「旧历史 + 本次 entries」拼接，
                   而本次 entries 的序号从 1 重新开始）。2026-08-31 P4-C 真机撞到，
                   后果是 React 把两条不同的历史当成同一个节点复用。
              ⭐ 所以 key 里带上**位置**：历史是只读、只追加、按顺序渲染的数组，
                位置在这里是稳定的身份。
              ⚠ 历史行**不画时间戳**：库里那份没有逐条时刻，拿「现在」去填是编数据。 */}
              {(() => {
                /**
                 * 历史里这一步还撤得了吗（跨页面撤销，11-17）。
                 * ⚠ 条目 id 跨页面加载会撞号：同一个 id + 标题只认**最后**那一行。
                 */
                const historyUndoRecordAt = (index: number) => {
                  const entry = historyEntries[index]
                  if (entry?.kind !== 'step' || entry.undone) return null
                  const shadowed = historyEntries
                    .slice(index + 1)
                    .some(
                      (later) =>
                        later.kind === 'step' &&
                        later.id === entry.id &&
                        later.title === entry.title,
                    )
                  return shadowed
                    ? null
                    : restoredUndo.recordFor(entry.id, entry.title)
                }
                const renderHistoryEntry = (index: number) => {
                  const entry = historyEntries[index]!
                  const undoRecord = historyUndoRecordAt(index)
                  return (
                    <StudioOperatorTimelineRow
                      key={`h:${index}:${entry.id}`}
                      {...historyCardKind(entry.kind)}
                      {...(persona ? { persona } : {})}
                    >
                      <StudioOperatorHistoryItem
                        entry={entry}
                        references={messageImageReferences.get(entry.id)}
                        findRefs={historyFinds.refsByMessage.get(index)}
                        onMentionClick={openMention}
                        isMentionMissing={isMentionMissing}
                        {...(undoRecord
                          ? {
                              onRestoredUndo: () =>
                                void restoredUndo.undo(undoRecord),
                            }
                          : {})}
                      />
                      {renderHistoryWebFinds(index)}
                    </StudioOperatorTimelineRow>
                  )
                }
                const historyEntryItems = (
                  index: number,
                ): StudioOperatorThreadItem[] => {
                  const entry = historyEntries[index]!
                  return [
                    {
                      key: `h:${index}:${entry.id}`,
                      speaker: historyCardKind(entry.kind).speaker,
                      node: renderHistoryEntry(index),
                    },
                    ...(historyRoundPlacement.byIndex.get(index) ?? []).map(
                      (summaryIndex) => ({
                        key: `hr:${index}:${summaryIndex}`,
                        speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                        node: renderHistoryRound(summaryIndex),
                      }),
                    ),
                  ]
                }
                const renderHistoryGroups = (
                  groups: typeof historyGroups,
                ): StudioOperatorThreadItem[] =>
                  groups.flatMap((group) => {
                    if (!group.tools)
                      return historyEntryItems(group.indexes[0]!)
                    const steps = group.indexes.flatMap((index) => {
                      const entry = historyEntries[index]
                      return entry?.kind === 'step' ? [entry] : []
                    })
                    const errors = steps.filter(
                      (step) => step.status === 'error' && !step.draft,
                    )
                    const skipped = errors.filter((step) =>
                      STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.some(
                        (reason) => reason === step.rejectReason,
                      ),
                    ).length
                    const roundGroups = historyGroups.filter(
                      (item) => item.round === group.round && item.tools,
                    )
                    const roundSteps = roundGroups.flatMap((item) =>
                      item.indexes.flatMap((index) => {
                        const entry = historyEntries[index]
                        return entry?.kind === 'step' ? [entry] : []
                      }),
                    )
                    const roundBlocker = roundSteps.findLast(
                      (step, index) =>
                        step.status === 'error' &&
                        !step.draft &&
                        !STUDIO_OPERATOR_SKIPPED_REJECT_REASONS.some(
                          (reason) => reason === step.rejectReason,
                        ) &&
                        !roundSteps
                          .slice(index + 1)
                          .some(
                            (later) =>
                              later.tool === step.tool &&
                              later.status === 'done',
                          ),
                    )
                    const blocker =
                      roundGroups.at(-1) === group ? roundBlocker : undefined
                    /** 刷新后那句灰字照样在：取这一组最后一次写提示词存下的那份。 */
                    const historyPromptStep = steps.findLast(
                      (step) =>
                        step.status === 'done' &&
                        !step.undone &&
                        step.tool === ASSISTANT_OPERATOR_TOOL_IDS.setPrompt,
                    )
                    /**
                     * ⭐ 跨页面撤销（11-17 真机）：顺利跑完的一轮在历史里**整组不画**（owner 09-30），
                     * 撤销钮若只挂在步骤行上就永远看不见。所以这一组里有本机还留着原文的那几步时，
                     * 照实时线程的样子补回「· 改了提示词 · 撤销」那半行（失败收尾的那一轮步骤行照画，
                     * 钮挂在行上，这里不重复）。
                     */
                    const undoRecords = roundBlocker
                      ? []
                      : group.indexes.flatMap((index) => {
                          const record = historyUndoRecordAt(index)
                          return record ? [record] : []
                        })
                    const historyCheckpoint =
                      undoRecords.length > 0 ? (
                        <StudioOperatorCheckpointCard
                          key={`history-checkpoint:${undoRecords.map((record) => record.entryId).join('|')}`}
                          runKey={`history:${group.indexes[0]}`}
                          count={undoRecords.length}
                          fieldSummary={format.list([
                            ...new Set(
                              undoRecords.map((record) =>
                                t(`field.${record.field}`),
                              ),
                            ),
                          ])}
                          onRevert={() => {
                            // 倒着撤（与 `revertRound` 同一条理由）。
                            void (async () => {
                              for (const record of [...undoRecords].reverse())
                                await restoredUndo.undo(record)
                            })()
                          }}
                        />
                      ) : null
                    return {
                      key: `history-tools:${group.indexes[0]}`,
                      speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                      node: (
                        <div
                          key={`history-tools:${group.indexes[0]}`}
                          className={cn(
                            (roundBlocker ||
                              historyPromptStep?.tagCheck ||
                              historyPromptStep?.negativeFolded) &&
                              'mt-2.5',
                          )}
                        >
                          {/* ⭐ 历史里的过程同样只在这一轮以失败收尾时留（owner 2026-09-30）。 */}
                          {roundBlocker ? (
                            <StudioOperatorToolGroup
                              total={steps.length}
                              failed={errors.length - skipped}
                              skipped={skipped}
                              running={false}
                              failure={
                                blocker ? (
                                  <>
                                    <p className="font-semibold">
                                      {blocker.tool ===
                                      ASSISTANT_OPERATOR_TOOL_IDS.setPrompt
                                        ? t('toolGroup.promptUnchanged')
                                        : t('toolGroup.blocked')}
                                    </p>
                                    <p className="text-muted-foreground">
                                      {blocker.rejectReason &&
                                      t.has(`reject.${blocker.rejectReason}`)
                                        ? t(`reject.${blocker.rejectReason}`)
                                        : blocker.title}
                                    </p>
                                    <p className="text-muted-foreground">
                                      {t('toolGroup.inspectFailure')}
                                    </p>
                                  </>
                                ) : null
                              }
                            >
                              {group.indexes.map((index) =>
                                renderHistoryEntry(index),
                              )}
                            </StudioOperatorToolGroup>
                          ) : null}
                          {historyCheckpoint}
                          {historyPromptStep?.tagCheck ||
                          historyPromptStep?.negativeFolded ? (
                            <StudioOperatorPromptNote
                              tagCheck={historyPromptStep.tagCheck}
                              negativeFolded={historyPromptStep.negativeFolded}
                            />
                          ) : null}
                          {group.indexes.flatMap((index) =>
                            (
                              historyRoundPlacement.byIndex.get(index) ?? []
                            ).map(renderHistoryRound),
                          )}
                        </div>
                      ),
                    }
                  })
                /* ⚠ 跨切点的那一组算「最近」——⛔ 不从一组研究步中间切一刀，
               那会把「查了什么」折进去、「查出什么」留在外面。 */
                const older = historyGroups.filter((group) =>
                  group.indexes.every((index) => index < historyCutoff),
                )
                const recent = historyGroups.filter((group) =>
                  group.indexes.some((index) => index >= historyCutoff),
                )
                /* ── 实时线程：研究组折成一行「查了什么」，其余逐条（谁说的看条目）。 */
                const liveItems: StudioOperatorThreadItem[] = liveGroups.map(
                  (group) => {
                    const first = blocks[group.indexes[0]!]!
                    if (group.research) {
                      /**
                       * ⭐ 查资料只在**这一轮还在跑**时露一行（owner 2026-09-30「思考的
                       * 部分可以隐藏」）：跑着画那几组自己的状态行，收尾后整组不画 ——
                       * 查到的东西已经长在回答底下（来源卡）。
                       */
                      const active =
                        working &&
                        group.indexes.some((index) => {
                          const block = blocks[index]!
                          return (
                            block.kind === 'tools' &&
                            block.runKey === latestRunKey
                          )
                        })
                      return {
                        key: `research:${group.indexes[0]}`,
                        speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                        node: active ? (
                          <div data-testid="operator-research" className="mt-2">
                            {group.indexes.map((index) =>
                              renderBlock(blocks[index]!),
                            )}
                          </div>
                        ) : null,
                      }
                    }
                    return {
                      key: `live:${group.indexes[0]}`,
                      speaker:
                        first.kind === 'entry' && first.entry.kind === 'user'
                          ? STUDIO_OPERATOR_SPEAKERS.user
                          : STUDIO_OPERATOR_SPEAKERS.assistant,
                      node: renderBlock(first),
                    }
                  },
                )
                /* ── 本轮末尾那几件：确认卡、步数用完、出错 —— 都算助手这一框里的。
                ⚠ 确认卡**只剩一张**：计划卡与花钱卡合成了它（`kind` 两支），而问题卡
                  按 §3.4 钉到了输入框上方 —— ⛔ 别把它挪回这里，钉住的整个意义就是
                  不随时间线滚走。
                ⚠ 步数用完（D12 S12）：那一句由助手说完「做到哪 · 还剩什么」，这里
                  只给两颗 chip；跑着 / 出错 / 等你定时都不画。 */
                const tailItems: StudioOperatorThreadItem[] = [
                  {
                    key: 'confirm',
                    speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                    node:
                      confirm && !confirmLineBeforeResult
                        ? renderConfirm()
                        : null,
                  },
                  {
                    key: 'out-of-steps',
                    speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                    node:
                      outOfSteps && status === 'idle' ? (
                        <div
                          data-testid="operator-out-of-steps"
                          className="mt-2.5 flex flex-wrap items-center gap-1.5"
                        >
                          <p className="w-full text-2xs text-muted-foreground">
                            {t('outOfSteps.note')}
                          </p>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid="operator-out-of-steps-continue"
                            onClick={() =>
                              submit(t('outOfSteps.continuePrompt'))
                            }
                          >
                            {t('outOfSteps.continue')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-testid="operator-out-of-steps-stop"
                            onClick={() => setOperatorOutOfSteps(false)}
                          >
                            {t('outOfSteps.stop')}
                          </Button>
                        </div>
                      ) : null,
                  },
                  {
                    key: 'error',
                    speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                    node:
                      status === 'error' ? (
                        <StudioOperatorTimelineRow
                          card={STUDIO_OPERATOR_CARD_KINDS.system}
                        >
                          <StudioOperatorErrorBar
                            text={errorText ?? t('error.generic')}
                            trace={errorTrace}
                            actions={[
                              errorKeySetup
                                ? {
                                    /* ⭐ 缺 key 就地配：一把都没有 → 免费档那一家；选定的模型
                                     缺 key → **它那一家**，⛔ 不换别家（owner 2026-10-15）。 */
                                    id: 'addKey',
                                    label:
                                      errorKeySetup.kind === 'pinnedModel'
                                        ? t('error.addProviderKey', {
                                            provider: getProviderLabel(
                                              getDefaultProviderConfig(
                                                errorKeySetup.adapterType,
                                              ),
                                            ),
                                          })
                                        : t('error.addKey'),
                                    onClick: () => setKeySetup(errorKeySetup),
                                  }
                                : {
                                    /* ⭐ 出错了就地重试：接着跑上一轮（「接着做完、落下的别重做」只给模型看），
                                     ⛔ 不在对话里替你说一句（owner 11-10：原地重跑，不留气泡）。 */
                                    id: 'retry',
                                    label: t('error.retry'),
                                    onClick: retry,
                                  },
                              /* §9.1「换个模型」：打开输入框底下那颗模型 chip 的选单，
                               ⛔ 不另起一张选模型的面板（缺 key 的模型照旧就地弹配置）。 */
                              {
                                id: 'switchModel',
                                label: t('error.switchModel'),
                                onClick: () => {
                                  // 缺 key 那一种没有「重试」：换好就接着跑，⛔ 让他把那句再打一遍。
                                  if (errorKeySetup) {
                                    retryOnSwitchRef.current = true
                                  }
                                  setModelPickerOpen(true)
                                },
                              },
                            ]}
                          />
                        </StudioOperatorTimelineRow>
                      ) : null,
                  },
                ]
                return (
                  <>
                    {/* 没有宿主轮次的那几条（见 `placeOperatorRoundSummaries`）——
                      ⛔ 不丢掉：用户改过的结论凭空消失比位置不精确坏得多。 */}
                    <StudioOperatorTurns
                      items={historyRoundPlacement.leading.map(
                        (summaryIndex) => ({
                          key: `hl:${summaryIndex}`,
                          speaker: STUDIO_OPERATOR_SPEAKERS.assistant,
                          node: renderHistoryRound(summaryIndex),
                        }),
                      )}
                      hideRoundHeader={mobileChatWindow}
                      {...(persona ? { persona } : {})}
                    />
                    {older.length > 0 ? (
                      <details
                        data-testid="operator-history-older"
                        className="flex min-w-0 flex-col"
                      >
                        {/* P4 第 7 项：居中一颗小按钮（owner 2026-10-16）。 */}
                        <summary
                          className={cn(
                            buttonVariants({
                              variant: 'secondary',
                              size: 'sm',
                            }),
                            'mx-auto flex w-fit cursor-pointer list-none',
                          )}
                        >
                          {t('history.earlierRounds', {
                            count: historyCutoff,
                          })}
                        </summary>
                        <StudioOperatorTurns
                          items={renderHistoryGroups(older)}
                          hideRoundHeader={mobileChatWindow}
                          {...(persona ? { persona } : {})}
                        />
                      </details>
                    ) : null}
                    {/* ⭐ 最近的历史与实时线程**连着分框**：一轮从昨天续到今天也还是一个框。 */}
                    <StudioOperatorTurns
                      items={[
                        ...renderHistoryGroups(recent),
                        ...liveItems,
                        ...tailItems,
                      ]}
                      hideRoundHeader={mobileChatWindow}
                      {...(persona ? { persona } : {})}
                    />
                  </>
                )
              })()}
            </div>
          </div>
        </StudioOperatorTimelineList>
        <StudioOperatorJumpToLatest
          visible={away && !threadEmpty}
          onJump={jumpToLatest}
        />
        {/* 读屏只听这四句（§9.1）：开始 / 完成 / 停止 / 失败 —— 时间线本身 `aria-live="off"`。 */}
        <StudioOperatorLiveStatus
          status={draining && status === 'idle' ? 'working' : status}
          stopped={(() => {
            const last = allEntries.at(-1)
            return last?.kind === 'system' && last.code === 'stopped'
          })()}
        />

        {/* ── 排队条（§3.1 ㉒–㉔）────────────────────────────────────
          ⚠ 长在输入框**上方**（不是线程末尾）：它说的是「你刚打的这句还在手上」，
            而线程里的一切都是「已经发生的事」。 */}
        <div
          ref={dockRef}
          data-operator-dock
          /* 问题块答的是换走的那一段：路上 ⛔ 让它收答案。 */
          inert={threadLoading && question !== null}
          className={cn(
            'flex shrink-0 flex-col',
            homeBoard &&
              'mx-auto w-full max-w-3xl px-3 pt-1 pb-safe-bottom md:px-3 md:pt-0 md:pb-3',
            centered && 'max-w-150 md:max-w-3xl',
          )}
        >
          <StudioOperatorQueueBar items={queue} onCancel={cancelQueued} />

          {/* 以前「和角色聊」的那几段只能看（用户 10-25 去掉聊天模式）：输入区换成一条「去她的配音间」。 */}
          {chatCharacter ? (
            <StudioOperatorOldChatBar character={chatCharacter} />
          ) : (
            <>
              {/* ── 输入框上方那一行（D12 A 定稿 · P7）─────────────────────────
          ⭐ 平时是规格行；只有库页报了「她缺什么」药丸时换成那一排（点即发送）——
            两样**占同一个位置**，⛔ 不叠两排。库页药丸不等空线程：库里打开助手
            多半接着上一段聊，缺的照样要看得见。
          ⚠ 入场错开：`fill-mode-backwards` 让它们在各自的延迟走完之前保持起始帧。 */}
              {libraryPills && libraryPills.length > 0 ? (
                <div
                  data-testid="operator-suggestion-row"
                  className="flex shrink-0 flex-wrap gap-1.5 px-3 pb-2"
                >
                  {libraryPills.map((text, index) => (
                    <Button
                      key={text}
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="operator-suggestion"
                      onClick={() => submit(text)}
                      style={{
                        animationDelay: `${index * STUDIO_OPERATOR_SHELL.pillStaggerMs}ms`,
                      }}
                      className="animate-in fade-in-0 slide-in-from-bottom-1.5 fill-mode-backwards animation-duration-(--duration-base) motion-reduce:animate-none"
                    >
                      <span className="min-w-0 truncate">{text}</span>
                    </Button>
                  ))}
                </div>
              ) : !operatorHost.face.specLine ? (
                /* 首页（没台）：平时不画；那份小配方动过就画同一条摘要，点它带着配方开图片台（owner 11-18）。 */
                operatorHost.generationDraft?.edited ? (
                  <StudioOperatorSpecLine
                    domainIcon={operatorHost.face.domainIcon}
                    domainName={t(`domainName.${domain}`)}
                    text={operatorHost.face.contextLine()}
                    onOpenBench={operatorHost.generationDraft.openBench}
                    {...(operatorHost.generationDraft.benchKind
                      ? {
                          openBenchKind: operatorHost.generationDraft.benchKind,
                        }
                      : {})}
                  />
                ) : null
              ) : (
                <StudioOperatorSpecLine
                  domainIcon={operatorHost.face.domainIcon}
                  domainName={t(`domainName.${domain}`)}
                  text={operatorHost.face.contextLine()}
                  {...(operatorHost.generationControls
                    ? {
                        controls: operatorHost.generationControls,
                        onPick: setGenerationKnob,
                      }
                    : {})}
                />
              )}

              {/* ── 输入区（D12 A 定稿 · T-A）：**一个边框** = 文字 + 工具行 ──────────
          ⭐ 工具行：裸图标（上传 · 素材库）· 助手模型灰字 · 圆形发送键，
            跟 Claude 的输入区同形。⛔ 不再有「+」（U2：提及 = 直接打 `@`，指定来源
            在话里说，上下文卡只留助手提议与设置里管理）。 */}
              <div
                ref={inputAreaRef}
                data-testid="operator-input-area"
                data-drag-over={dragOver}
                /**
                 * 拖图进输入框（§3.3 第 3 行）。
                 *
                 * ⭐ 库内资产（`ASSET_DND_MIME`）成正文里的 `@` 胶囊，其余原样交回上传三通道
                 * 那一个出口（拍板 16）。判据在 `useAssistantMentionComposer.acceptDrop`。
                 * ⚠ `onDragOver` 必须 `preventDefault`，否则浏览器根本不会触发 `drop`。
                 */
                onDragOver={(event) => {
                  event.preventDefault()
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(event) => {
                  event.preventDefault()
                  setDragOver(false)
                  const files = composer.acceptDrop(event.dataTransfer)
                  if (files.length > 0) upload.uploadFiles(files)
                }}
                className={cn(
                  'float-surface relative flex shrink-0 flex-col',
                  mobileChatWindow
                    ? 'mx-0 mb-0 gap-1.5 rounded-24 bg-card px-2.5 py-2 shadow-lift ring-1 ring-border/75 dark:bg-popover dark:ring-white/10'
                    : cn(
                        'mx-3 mb-4 gap-2 rounded-2xl bg-card px-4 py-3 shadow-card',
                        homeBoard && 'mx-3 mb-2 rounded-24 px-4.5 py-3',
                      ),
                )}
              >
                <DropOverlay
                  active={dragOver}
                  label={tDrop('toConversation')}
                  className="rounded-2xl"
                />
                {/* ── `@` 菜单 / 胶囊小卡片（§10b）：贴在输入框正上方，⛔ 不 portal ——
            手机上键盘弹起时它跟着输入框走，不会被盖住也不会被关掉。 */}
                <StudioOperatorMentionMenu menu={mentionMenu} />
                {!mentionMenu.open ? (
                  <StudioOperatorSkillMenu menu={skillMenu} />
                ) : null}
                {chipCard && !mentionMenu.open
                  ? (() => {
                      const target = composer.drafts.find(
                        (item) => item.key === chipCard.key,
                      )
                      if (!target) return null
                      const ref = splitMentionKey(target.key)
                      const item = target.mention
                      return (
                        <StudioOperatorMentionCard
                          draft={target}
                          left={chipCard.left}
                          roles={composer.roles}
                          onClose={() => setChipCard(null)}
                          onRemove={() => {
                            if (ref)
                              onDraftChange(removeMentionToken(draft, ref))
                            setChipCard(null)
                            inputRef.current?.focus()
                          }}
                          onRole={(role) => composer.setRole(target.key, role)}
                          {...(item?.nodeId &&
                          item.scope === ASSISTANT_MENTION_SCOPE_IDS.canvas &&
                          canvasTargets
                            ? {
                                onLocate: () =>
                                  canvasTargets.locate(item.nodeId!),
                              }
                            : {})}
                          {...(item?.url &&
                          (item.kind === ASSISTANT_MENTION_KIND_IDS.image ||
                            item.kind === ASSISTANT_MENTION_KIND_IDS.video)
                            ? {
                                onPreview: () =>
                                  openOperatorLightbox(item.url!, item.label),
                              }
                            : {})}
                        />
                      )
                    })()
                  : null}
                {/* ── 问题块（D12 S3 / S4）：**占用输入框内部**，⛔ 不套第二层框（P2）。
            ⭐ 不进时间线：未答的问题是当下唯一挡路的东西。
            ⚠ 下面的输入框**始终可用**：直接打字 = 用一句话回答当前这题（Q6，
              见 `submitComposer`）。 */}
                {question ? (
                  <StudioOperatorQuestionBlock
                    /* ⭐ **key 带题序**：换一题 = 换一次挂载，于是键盘高亮、点过一次的
                 锁全都自己清零 —— ⛔ 不在 effect 里 setState 清
                 （`react-hooks/set-state-in-effect`）。勾选住在 store（`checked`），
                 收放面板也不丢。 */
                    key={`${question.id}:${question.answers.length}`}
                    prompt={question}
                    hasDraft={draft.trim().length > 0}
                    onBack={goBackQuestion}
                    onAnswer={(answer) => answerQuestion(answer)}
                    onCheckedChange={setOperatorQuestionChecked}
                    onUseRecommended={acceptRecommendedQuestions}
                    onOther={() => inputRef.current?.focus()}
                    /* 多选「确定」：输入框里有字时走发送那条路（勾选 + 补的那句并存），
                 否则只交勾选。 */
                    onConfirm={(optionIds) => {
                      if (draft.trim()) {
                        submit(draft)
                        return
                      }
                      const current =
                        question.questions[question.answers.length]
                      if (current)
                        answerQuestion({
                          questionId: current.id,
                          optionIds: [...optionIds],
                        })
                    }}
                  />
                ) : null}
                {/* 加进来的东西排在字上面、框里头（ui-spec §9「输入框」，和台上一样）：框往下长，
            ⛔ 摆在框外 —— 首页居中时那会把输入框的上沿往下推。 */}
                {upload.uploads.length > 0 ||
                attachments.length > 0 ||
                composer.lookCount > 0 ? (
                  <div
                    data-testid="operator-attachment-row"
                    className="flex shrink-0 flex-wrap items-center gap-1.5 px-1 pt-1"
                  >
                    {/* ── 上传中 / 上传失败的 chip（P3-A）──────────────────────
          ⭐ 与下面「已挂上的附件」是同一排、同一种形状：对用户来说这就是
          「我加进来的东西」的那一行，只是有的还在路上。
          ⛔ 但它们在**代码里**是两个类型（见 `types/studio-assistant-operator.ts`
          的 `StudioOperatorUpload` 头注）：没有 https URL 的东西进不了附件数组，
          于是 `blob:` 地址在结构上不可能被发出去。 */}
                    {upload.uploads.map((item) => {
                      const failed = item.status === 'error'
                      return (
                        <span
                          key={item.id}
                          data-testid={
                            failed
                              ? 'operator-upload-error'
                              : 'operator-upload-pending'
                          }
                          data-progress={item.progress}
                          title={item.error ?? item.fileName}
                          className={cn(
                            'flex items-center gap-1.5 rounded-md bg-muted p-1 text-2sm',
                            failed
                              ? 'text-status-risk'
                              : 'text-muted-foreground',
                          )}
                        >
                          <span className="relative grid size-5 place-items-center overflow-hidden rounded-sm bg-background">
                            {/* 本地预览（只有图片有）—— 还没上传完就已经看得见自己加了什么。 */}
                            {item.previewUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={item.previewUrl}
                                alt=""
                                className={cn(
                                  'size-full object-cover',
                                  !failed && 'opacity-50',
                                )}
                              />
                            ) : null}
                            <span className="absolute inset-0 grid place-items-center">
                              {failed ? (
                                <TriangleAlert className="size-3" aria-hidden />
                              ) : (
                                <Spinner size="sm" className="size-3" />
                              )}
                            </span>
                          </span>
                          <span className="max-w-24 truncate">
                            {item.fileName}
                          </span>
                          {/* 真进度（R2 直传的 XHR 事件），不是假动画。 */}
                          {failed ? null : (
                            <span className="tabular-nums">
                              {`${item.progress}%`}
                            </span>
                          )}
                          {failed ? (
                            <IconTooltip
                              label={item.error ?? t('attach.upload.retry')}
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                data-testid="operator-upload-retry"
                                aria-label={t('attach.upload.retry')}
                                onClick={() => upload.retryUpload(item.id)}
                              >
                                <RotateCw aria-hidden />
                              </Button>
                            </IconTooltip>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            data-testid="operator-upload-dismiss"
                            aria-label={t('attach.remove')}
                            onClick={() => upload.dismissUpload(item.id)}
                          >
                            <X aria-hidden />
                          </Button>
                        </span>
                      )
                    })}

                    {/* ── 已挂上的附件 chip（可摘）──────────────────────────── */}
                    {attachments.map((attachment) =>
                      /* 图只放图（u-thumbnails，owner 11-02）：名字退到悬停提示，点开看大图。
                图片的 url 本身就是图，没缩略图时直接用它（⛔ 别落回 ▶ 图标 + 名字）。 */
                      attachment.kind === 'image' ? (
                        <span
                          key={attachment.id}
                          data-testid="operator-attachment-chip"
                          data-image-only="true"
                          className="group relative size-10 shrink-0"
                        >
                          <IconTooltip label={attachment.label}>
                            <button
                              type="button"
                              aria-label={attachment.label}
                              onClick={() =>
                                openOperatorLightbox(
                                  attachment.url,
                                  attachment.label,
                                )
                              }
                              className="touch-target size-full cursor-zoom-in overflow-hidden rounded-md bg-muted focus-visible:outline-none focus-visible:shadow-focus"
                            >
                              <Image
                                src={attachment.thumbnailUrl ?? attachment.url}
                                alt=""
                                width={80}
                                height={80}
                                className="size-full object-cover"
                              />
                            </button>
                          </IconTooltip>
                          <button
                            type="button"
                            aria-label={t('attach.remove')}
                            onClick={() =>
                              onAttachmentsChange(
                                attachments.filter(
                                  (item) => item.id !== attachment.id,
                                ),
                              )
                            }
                            className="touch-target absolute -right-1.5 -top-1.5 flex size-4.5 items-center justify-center rounded-full bg-raise text-ink-2 opacity-0 shadow-soft transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:shadow-focus coarse:opacity-100"
                          >
                            <X className="size-3" aria-hidden />
                          </button>
                        </span>
                      ) : (
                        <span
                          key={attachment.id}
                          data-testid="operator-attachment-chip"
                          className="flex items-center gap-1.5 rounded-md bg-muted p-1 text-2sm text-foreground"
                        >
                          {/* ⚠ 预览走 `thumbnailUrl`，**不是 `url`** —— 视频 / 音频的 url
                  是媒体文件本身，喂给 `next/image` 得到的是一个碎图标。 */}
                          {attachment.thumbnailUrl ? (
                            <Image
                              src={attachment.thumbnailUrl}
                              alt={attachment.label}
                              width={40}
                              height={40}
                              className="size-5 rounded-sm object-cover"
                            />
                          ) : (
                            <span className="grid size-5 place-items-center rounded-sm bg-background">
                              <AttachKindGlyph kind={attachment.kind} />
                            </span>
                          )}
                          <span className="max-w-24 truncate">
                            {attachment.label}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t('attach.remove')}
                            onClick={() =>
                              onAttachmentsChange(
                                attachments.filter(
                                  (item) => item.id !== attachment.id,
                                ),
                              )
                            }
                          >
                            <X aria-hidden />
                          </Button>
                        </span>
                      ),
                    )}

                    {/* ── 「将看 N 张」（§10b「看图上限统一为一个数」）────────────────
          ⭐ 胶囊就在正文里（一套 chip），这里只剩那一句承诺：`@` 的图 + 📎 的图按地址
            去重后一共几张。超过 `lookImages` 转 warning 并**明说只细看前 N 张** ——
            与发给模型的那句、`look` 工具的上限是同一个数（⛔ 界面说 8 张实际看 6 张）。
            ⛔ 不拦发送（owner 2026-09-06「不设硬上限」）。 */}
                    {composer.lookCount > 0 ? (
                      <span
                        data-testid="operator-mention-count"
                        data-over-limit={
                          composer.lookCount >
                          ASSISTANT_MENTION_LIMITS.lookImages
                        }
                        className={cn(
                          'ml-auto text-2xs tabular-nums',
                          composer.lookCount >
                            ASSISTANT_MENTION_LIMITS.lookImages
                            ? 'text-status-warning'
                            : 'text-muted-foreground',
                        )}
                      >
                        {composer.lookCount >
                        ASSISTANT_MENTION_LIMITS.lookImages
                          ? t('mention.countWarn', {
                              count: composer.lookCount,
                              limit: ASSISTANT_MENTION_LIMITS.lookImages,
                            })
                          : t('mention.count', { count: composer.lookCount })}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {(() => {
                  const uploadInput = (
                    <input
                      ref={uploadInputRef}
                      type="file"
                      multiple
                      accept={STUDIO_OPERATOR_UPLOAD_ACCEPT}
                      data-testid="operator-attach-file-input"
                      className="hidden"
                      onChange={(event) => {
                        const files = [...(event.target.files ?? [])]
                        event.target.value = ''
                        if (files.length > 0) handleUploadFiles(files)
                      }}
                    />
                  )
                  const addControl = (
                    <ResponsivePopoverPhoneCard>
                      {isMobile ? (
                        <StudioOperatorPhoneAddCard
                          inPill={mobileChatWindow}
                          onPickLibrary={() => setLibraryOpen(true)}
                          onPickRecent={(generation) =>
                            pickLibraryAssets([generation])
                          }
                          onPickFile={() => uploadInputRef.current?.click()}
                          onCameraFiles={handleUploadFiles}
                          onMention={() => inputRef.current?.openMention()}
                        />
                      ) : (
                        <StudioOperatorAddMenu
                          onPickRecent={insertMentionCandidates}
                          onOpenLibrary={() => setLibraryOpen(true)}
                          onUpload={() => uploadInputRef.current?.click()}
                          onMention={() => inputRef.current?.openMention()}
                        />
                      )}
                    </ResponsivePopoverPhoneCard>
                  )
                  const mentionInput = (
                    <MentionInput
                      ref={inputRef}
                      value={draft}
                      aria-label={operatorHost.face.inputPlaceholder}
                      onValueChange={(value) => {
                        onDraftChange(value)
                        skillMenu.sync()
                      }}
                      tokens={composer.tokens}
                      /* `@` 菜单外置（§10b）：输入框认出 `@查询`、挂 combobox ARIA，导航键交给
                   `useAssistantMentionMenu`；菜单本身画在上面那一格。 */
                      mentionMenu={mentionMenu.binding}
                      onChipClick={(name, rect) => {
                        const [token] = parseMentionTokens(name)
                        const area =
                          inputAreaRef.current?.getBoundingClientRect()
                        if (!token || !area) return
                        setChipCard({
                          key: token.key,
                          left: Math.max(
                            0,
                            Math.min(
                              rect.left - area.left,
                              area.width - MENTION_CARD_WIDTH_PX,
                            ),
                          ),
                        })
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        )
                          return
                        if (!mentionMenu.open && skillMenu.onKeyDown(event))
                          return
                        if (
                          event.key === 'Enter' &&
                          !event.shiftKey &&
                          enterSends()
                        ) {
                          event.preventDefault()
                          submit(draft)
                        }
                      }}
                      /**
                       * 粘贴成附件（拍板 16 的第三个手势）。
                       *
                       * ⚠ 只在剪贴板**没有文本**时 `preventDefault`：从网页上复制一段
                       * 图文再粘进来，用户要的是那段文字**和**那张图，吞掉文字是错的。
                       * ⚠ 走 `clipboardData.files` 而不是 `items` —— `files` 已经是
                       * `File`，`items` 还要 `getAsFile()` 一层且在部分浏览器里会给出
                       * 一堆 `string` 类型的空条目。
                       */
                      onPaste={(event) => {
                        const files = [...(event.clipboardData?.files ?? [])]
                        if (files.length === 0) return
                        if (!event.clipboardData?.getData('text/plain')) {
                          event.preventDefault()
                        }
                        upload.uploadFiles(files)
                      }}
                      placeholder={
                        /* ⚠ 有未答问题时换一句（§3.4）：用户可以**不答直接打字**，而
                         默认那句「写点什么…」会让人以为必须先答上面那张卡。 */
                        question
                          ? t('placeholderQuestion')
                          : working
                            ? t('placeholderWorking')
                            : /* 空闲那一句**四处各写各的**（D7b ③）——这是输入区唯一的
                               文案差异，⛔ 别把它也做成四套输入区。聊天档另一句（见上）。 */
                              (chattingPlaceholder ??
                              operatorHost.face.inputPlaceholder)
                      }
                      className={cn(
                        'resize-none overflow-y-auto overscroll-contain bg-transparent text-base outline-none placeholder:text-muted-foreground lg:text-md',
                        mobileChatWindow
                          ? 'max-h-32 min-h-9 min-w-0 flex-1 px-1 py-1.5 leading-6'
                          : 'max-h-40 min-h-9 w-full px-1 py-1 leading-reading',
                      )}
                    />
                  )
                  const hasInput =
                    draft.trim().length > 0 || attachments.length > 0
                  const sendSizePx = mobileChatWindow ? 36 : SEND_BUTTON_SIZE_PX
                  const sendControl = (
                    <IconTooltip label={showStop ? t('stop') : sendLabel}>
                      <motion.button
                        type="button"
                        data-testid={
                          showStop ? 'operator-stop' : 'operator-send'
                        }
                        disabled={!showStop && (uploading || threadLoading)}
                        aria-label={showStop ? t('stop') : sendLabel}
                        onClick={showStop ? stop : () => submit(draft)}
                        initial={false}
                        animate={{
                          width: showStop ? 'auto' : sendSizePx,
                        }}
                        transition={
                          reducedMotion ? { duration: 0 } : SPRING.slot
                        }
                        className={cn(
                          'touch-target flex shrink-0 items-center justify-center whitespace-nowrap rounded-full transition-[background-color,color,transform] duration-fast ease-standard active:scale-98 focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground',
                          mobileChatWindow ? 'h-9' : 'h-8',
                          showStop || hasInput || uploading
                            ? 'bg-foreground text-background hover:tint-hover'
                            : 'bg-muted text-muted-foreground hover:tint-hover hover:text-foreground',
                          showStop && 'px-3.5',
                        )}
                      >
                        <BlurSwap
                          swapKey={
                            showStop ? 'stop' : uploading ? 'uploading' : 'send'
                          }
                          className="min-w-0 max-w-full gap-1.5 overflow-hidden"
                        >
                          {showStop ? (
                            <>
                              <Square
                                weight="fill"
                                className="size-2.5 shrink-0"
                                aria-hidden
                              />
                              <span className="text-2sm font-semibold">
                                {t('stopShort')}
                              </span>
                            </>
                          ) : uploading ? (
                            <Spinner size="sm" className="text-background" />
                          ) : (
                            <ArrowUp className="size-4" aria-hidden />
                          )}
                        </BlurSwap>
                      </motion.button>
                    </IconTooltip>
                  )
                  if (mobileChatWindow) {
                    /* ChatGPT / Gemini 手机极简浮动药丸：左 ＋ · 自动增高输入 · 右发送键；模型与思考已移进顶栏副标。 */
                    return (
                      <div
                        data-testid="operator-toolbar"
                        className="flex items-end gap-1.5"
                      >
                        {addControl}
                        {uploadInput}
                        {mentionInput}
                        {sendControl}
                      </div>
                    )
                  }
                  return (
                    <>
                      {mentionInput}
                      <div
                        data-testid="operator-toolbar"
                        className="flex items-center gap-1 @container"
                      >
                        {addControl}
                        {uploadInput}
                        {/* 助手用的文本模型（§4.5）：桌面芯片 / 工作台手机抽屉。 */}
                        <StudioOperatorModelChip
                          value={
                            persona?.routeModel ?? ASSISTANT_ROUTE_MODEL_AUTO
                          }
                          onChange={selectRouteModel}
                          open={modelPickerOpen}
                          onOpenChange={changeModelPickerOpen}
                          searchable={isMobile}
                        />
                        <ResponsivePopoverPhoneCard>
                          <StudioOperatorEffortChip
                            value={
                              persona?.reasoningEffort ??
                              ASSISTANT_PERSONA_DEFAULTS.reasoningEffort
                            }
                            onChange={onSelectReasoningEffort}
                            /* 自己看几轮收进这张参数卡（手机 iOS 稿 v19，桌面 11-04 跟进），栏上只留 ＋ · 模型 · 思考 · 发送。 */
                            footer={autoReviewChip}
                          />
                        </ResponsivePopoverPhoneCard>
                        <span className="flex-1" />
                        {sendControl}
                      </div>
                    </>
                  )
                })()}
              </div>
            </>
          )}
        </div>
      </div>

      {/*
        素材库弹层（切片 #7c）。⚠ 只在开着时挂：`AssetPickerBrowser` 一挂载就取
        第一页，常驻等于每开一次面板都白打一发请求。
        ⚠ `multiSelect` —— 助手这一侧是**集合**（参考图可以加好几张），不是槽。
      */}
      {libraryOpen ? (
        <AssetSelectorDialog
          open
          onOpenChange={setLibraryOpen}
          title={t('library.title')}
          description={t('library.description')}
          mediaType="image"
          multiSelect
          pageSize={STUDIO_OPERATOR_LIBRARY_PAGE_SIZE}
          onConfirmMany={pickLibraryAssets}
        />
      ) : null}

      {/*
        缺 key 就地配（Hard Rule 8）：一把都没有 → Gemini（文本模型在 AI Studio 有免费档，
        2026-10-07 起没有平台兜底）；选定的模型缺 key → 它那一家。两种都是配好就接着跑刚才那句
        （红条跟着收走），⛔ 不顺手改工作台的出图模型（那是助手的 key，不是这一台的）。
      */}
      {keySetup ? (
        <QuickSetupDialog
          open
          onOpenChange={(next) => {
            if (!next) setKeySetup(null)
          }}
          modelId={keySetup.modelId}
          modelLabel={keySetup.modelLabel}
          adapterType={keySetup.adapterType}
          optionId={assistantKeySetupOptionId(keySetup.modelId)}
          selectStudioModel={false}
          onVerified={retry}
        />
      ) : null}
    </>
  )
})
