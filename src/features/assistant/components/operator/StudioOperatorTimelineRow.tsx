'use client'

/**
 * 对话流里的一行 + **五类卡的分派点**（v2 §3.2 · D12 A 对话流定稿）。
 *
 * ⭐ 一屏面板上只该有一套分类：**消息 / 问题 / 确认 / 结果 / 证据** 加上一档
 * **系统行**。形状由这一颗按类算，⛔ 不是调用方挑的。
 *
 * ── A 对话流（owner 2026-09-24 定）──────────────────────────────────
 * ⛔ **没有左侧时间线竖线与节点符号**：线和框层层套是「乱」的原因之一。
 * ⭐ **一轮只出一次头像名字**（C1）。⛔ 不再每一行各带一个头像。
 * ⭐ **对话框 B-C**（owner 2026-09-25）：你每开口一次，助手就另起一段，本轮说的、
 *   做的、问的、出的图全在这一段里（`StudioOperatorTurns`）。P4（owner 2026-10-16）
 *   起她那一段**不再包灰框**、名字只在一串开头出一次。你的那一句是靠右的象牙气泡
 *   （输入条同一种料），右上角收成小圆角，⛔ 不带名字与头像。
 * ⚠ 间距只有两档：轮与轮之间 20（`mt-5`），轮内 10（`mt-2.5`）。
 */

import {
  Fragment,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from 'react'
import { useTranslations } from 'next-intl'

import { ChatPageSkeleton } from '@/components/business/studio/shell/ChatPageSkeleton'
import { TimelineAvatar } from '@/features/assistant/components/operator/TimelineAvatar'
import { cn } from '@/lib/utils'
import type { AssistantPersona } from '@/types/assistant-persona'
import type { StudioOperatorStatus } from '@/types/studio-assistant-operator'

/**
 * **五类卡 + 系统行**（v2 §3.2）—— 时间线上唯一的一套分类。
 *
 * ⚠ 值同时是 `data-card` 的取值 —— 真机目检与组件测试都按它取行，⛔ 别改成
 * 组件内私有的字符串。
 */
export const STUDIO_OPERATOR_CARD_KINDS = {
  /** 消息：用户那一行 / 助手正文 / 评价卡 / 参考分析（「看」的产出，§2.4）。 */
  message: 'message',
  /** 问题：钉在输入框上方那张；时间线里只有它答完之后的那一行。 */
  question: 'question',
  /** 确认：多步 / 生成两支（§3.3）。 */
  confirm: 'confirm',
  /** 结果：宿主生成回调那一张（`StudioOperatorResultRow`）。 */
  result: 'result',
  /** 证据：查证卡 / 候选网格 / 工具步与 ToolGroup 这些「查」出来的过程。 */
  evidence: 'evidence',
  /** 系统行：checkpoint 薄卡 / 规则薄卡 / 「你选了 X」/ 错误行。 */
  system: 'system',
} as const

export type StudioOperatorCardKind =
  (typeof STUDIO_OPERATOR_CARD_KINDS)[keyof typeof STUDIO_OPERATOR_CARD_KINDS]

/** 消息那一类里说话的是谁 —— ⚠ 只有这一类分两方。 */
export const STUDIO_OPERATOR_SPEAKERS = {
  user: 'user',
  assistant: 'assistant',
} as const

export type StudioOperatorSpeaker =
  (typeof STUDIO_OPERATOR_SPEAKERS)[keyof typeof STUDIO_OPERATOR_SPEAKERS]

/**
 * 沟位的五档形状（§11.3 的表）—— **由卡类算出来**，⛔ 不是调用方挑的。
 *
 * ⚠ 值仍是 `data-node` 的取值：真机目检与既有用例按它取行，而形状这一层
 * 一个像素都没有改。
 */
const NODE_SHAPES = {
  user: 'user',
  assistant: 'assistant',
  big: 'big',
  tool: 'tool',
  system: 'system',
} as const

type StudioOperatorNodeShape = (typeof NODE_SHAPES)[keyof typeof NODE_SHAPES]

/**
 * **五类 + 系统行 → 沟位形状**。这就是那张分派表。
 *
 * ⚠ 证据落在**空心圆**那一档：它与 ToolGroup 是同一件事的两种详略
 * （「查了什么」与「查出什么」），此前就画在同一档上 —— 分开的表现是同一组
 * 检索在展开与折叠两态下沿着两条不同的轴排。
 */
function nodeShapeOf(
  card: StudioOperatorCardKind,
  speaker: StudioOperatorSpeaker,
): StudioOperatorNodeShape {
  switch (card) {
    case STUDIO_OPERATOR_CARD_KINDS.message:
      return speaker === STUDIO_OPERATOR_SPEAKERS.user
        ? NODE_SHAPES.user
        : NODE_SHAPES.assistant
    case STUDIO_OPERATOR_CARD_KINDS.question:
    case STUDIO_OPERATOR_CARD_KINDS.confirm:
    case STUDIO_OPERATOR_CARD_KINDS.result:
      return NODE_SHAPES.big
    case STUDIO_OPERATOR_CARD_KINDS.evidence:
      return NODE_SHAPES.tool
    case STUDIO_OPERATOR_CARD_KINDS.system:
      return NODE_SHAPES.system
  }
}

/**
 * 沟位 → 行标签的词表键（`StudioOperator.timeline.*`）。
 *
 * ⭐ 由来（2026-09-06 真机）：整条时间线对读屏是哑的 —— 行与行之间只有缩进和
 * 形状的区别，而这两样读屏都读不到，20 行下来听上去是一段没有说话人的独白。
 * 时间戳又已经按 §11.3 全部删掉，于是**这一行标签是唯一的发言人信息**。
 */
const NODE_LABEL_KEYS: Record<StudioOperatorNodeShape, string> = {
  [NODE_SHAPES.user]: 'rowUser',
  [NODE_SHAPES.assistant]: 'rowAssistant',
  [NODE_SHAPES.big]: 'rowAction',
  [NODE_SHAPES.tool]: 'rowTool',
  [NODE_SHAPES.system]: 'rowSystem',
}

/**
 * 时间线的**流容器**（`role="log"` + `aria-live="off"`）。
 *
 * ⚠ 2026-10-14 设计方案 §9.1 起**不再自动播报**：从前是 `polite`，结果流式正文
 * 每长一段、每跑一步都被念一遍 —— 读屏用户听到的是一串碎片。现在播报只走面板那颗
 * 隐藏的 `StudioOperatorLiveStatus`（开始 / 完成 / 停止 / 失败四句），要读正文
 * 的人按自己的节奏进这一格读（`role="log"` 仍在，导航照旧找得到）。
 * ⚠ 一颗普通 `div` 的全部属性都收着（`ref` / `className` / `data-*` / 滚动
 * 处理器），所以 `StudioOperatorPanel` 那个 `threadRef` 容器可以原地换成它。
 */
export function StudioOperatorTimelineList({
  children,
  className,
  frameRef,
  loading = false,
  ...props
}: ComponentProps<'div'> & {
  /** 滚动区外面那一格（首页换位时整格一起滑）。 */
  frameRef?: Ref<HTMLDivElement>
  /** 正在换到另一段对话：骨架盖在这一格上，旧内容照排版只是看不见（⛔ 透着底下那段）。 */
  loading?: boolean
}) {
  const t = useTranslations('StudioOperator.timeline')
  return (
    <div
      ref={frameRef}
      data-operator-words
      inert={loading}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {loading ? (
        <ChatPageSkeleton className="absolute inset-0 bg-transparent dark:bg-transparent" />
      ) : null}
      <div
        role="log"
        aria-live="off"
        aria-label={t('listLabel')}
        className={cn(className, loading && 'invisible')}
        {...props}
      >
        {children}
      </div>
    </div>
  )
}

type LiveAnnouncement = 'start' | 'done' | 'stopped' | 'failed'

/**
 * **隐藏的那颗播报**（§9.1 无障碍）：只说四句 —— 开始 / 完成 / 停止 / 失败。
 *
 * ⚠ 按**转变**说，⛔ 不按当前状态说：挂上时已经在跑（面板刚打开）不念「开始」——
 *   那不是一个刚发生的事件。判据是渲染期派生（上一拍的 working 记在 state 里），
 *   ⛔ 不在 effect 里 setState。
 * ⚠ 收尾那一句**跟着当前值算**：⏹ 先把状态置回 idle、再落「已停止」那一行，两拍之间
 *   先念成「完成」也会在下一拍改口成「已停止」。
 * ⚠ 「等你定」（计划卡 / 确认卡）也算这一轮说完了 —— 念「完成」，卡本身会被读到。
 */
export function StudioOperatorLiveStatus({
  status,
  stopped,
}: {
  status: StudioOperatorStatus
  /** 线程最后一条是 ⏹ 落下的「已停止」系统行。 */
  stopped: boolean
}) {
  const t = useTranslations('StudioOperator.live')
  const working = status === 'working'
  const [phase, setPhase] = useState<{
    working: boolean
    said: 'none' | 'started' | 'ended'
  }>({ working, said: 'none' })
  if (phase.working !== working) {
    setPhase({ working, said: working ? 'started' : 'ended' })
  }
  const announcement: LiveAnnouncement | null =
    phase.said === 'started'
      ? 'start'
      : phase.said === 'ended'
        ? stopped
          ? 'stopped'
          : status === 'error'
            ? 'failed'
            : 'done'
        : null
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="operator-live-status"
      className="sr-only"
    >
      {announcement ? t(announcement) : ''}
    </div>
  )
}

interface StudioOperatorTimelineRowProps {
  /** 这一行是五类里的哪一类（§3.2）。 */
  card: StudioOperatorCardKind
  /** ⚠ 只有**消息**那一类读它；其余类无人说话，默认助手侧。 */
  speaker?: StudioOperatorSpeaker
  /**
   * 助手那一档的头像来源（§8.2）—— 外壳拉一次往下传，见 `TimelineAvatar` 头注。
   * ⚠ 缺席时画默认预设，⛔ 不出空圈。
   */
  persona?: AssistantPersona
  children: ReactNode
}

/**
 * **对齐档**（画板 Main / BCards「消息 · 用户」）—— 用户消息靠右，其余靠左。
 *
 * ⚠ 值是 `data-align` 的取值：真机目检与组件测试按它取行。
 */
const ROW_ALIGNS = {
  start: 'start',
  end: 'end',
} as const

/**
 * **本轮的头像与名字**（D12 A · C1）—— 20 头像 + 13 加粗名字，一轮一次。
 *
 * ⚠ 名字读的是用户给助手起的那个（§8.2），没起名就是默认 ID。
 */
export function StudioOperatorRoundHeader({
  persona,
}: {
  persona?: AssistantPersona
}) {
  const t = useTranslations('StudioOperator.timeline')
  const name = persona?.name?.trim() || t('assistantFallback')
  return (
    <div
      data-testid="operator-round-header"
      className="flex min-w-0 items-center gap-2"
    >
      <TimelineAvatar
        speaker="assistant"
        {...(persona ? { persona } : {})}
        className="size-5 ring-0"
      />
      <span
        data-testid="operator-speaker-name"
        className="min-w-0 truncate text-2sm font-semibold text-foreground"
      >
        {name}
      </span>
    </div>
  )
}

export function StudioOperatorTimelineRow({
  card,
  speaker = STUDIO_OPERATOR_SPEAKERS.assistant,
  persona,
  children,
}: StudioOperatorTimelineRowProps) {
  const t = useTranslations('StudioOperator.timeline')
  const node = nodeShapeOf(card, speaker)
  const assistantName = persona?.name?.trim() || t('assistantFallback')
  /**
   * ⚠ `role="article"` 是为了让 `aria-label` 真的被念出来：裸 `div` 上的
   * `aria-label` 大多数读屏直接忽略。行标签是读屏唯一的发言人信息。
   */
  const rowLabel = t(NODE_LABEL_KEYS[node], {
    name: assistantName,
  })

  /**
   * ── 用户那一句：靠右的气泡 ──────────────────────────────────────────
   * ⚠ 宽度上限走 `w-4/5` 的外列（Hard Rule 5 禁任意值）。
   */
  if (node === NODE_SHAPES.user) {
    return (
      <div
        data-testid="operator-timeline-row"
        data-card={card}
        data-node={node}
        data-align={ROW_ALIGNS.end}
        role="article"
        aria-label={rowLabel}
        className="mt-6 flex justify-end first:mt-0"
      >
        <div
          data-testid="operator-timeline-content"
          className="flex w-4/5 min-w-0 flex-col items-end gap-1"
        >
          {children}
        </div>
      </div>
    )
  }

  return (
    <div
      data-testid="operator-timeline-row"
      data-card={card}
      data-node={node}
      data-align={ROW_ALIGNS.start}
      role="article"
      aria-label={rowLabel}
      className="mt-2.5 min-w-0 first:mt-0"
    >
      <div data-testid="operator-timeline-content" className="min-w-0">
        {children}
      </div>
    </div>
  )
}

/** 线程里的一件东西：谁说的 + 画出来的那一行（或一组）。 */
export interface StudioOperatorThreadItem {
  key: string
  speaker: StudioOperatorSpeaker
  node: ReactNode
}

/**
 * **一轮一段**（对话框 B-C，owner 2026-09-25；P4 去框，owner 2026-10-16）：连续的助手
 * 条目收成一段，直到你再开口。
 *
 * ⭐ 段里装本轮的一切：正文、查证、确认卡、结果、续跑、错误 —— 调用方只管给每件
 *   东西标上是谁说的，⛔ 不在各处各自包框。
 * ⭐ **⛔ 灰框**（P4 第 1 项）：她的字直接铺在面板上，两侧只靠你那句象牙气泡分开。
 * ⭐ **名字只在开头出一次**（P4 第 7 项）：一串里第一段带头像名字，往后几轮不再重复。
 * ⚠ 空条目（`null`）不算数：否则一段全是空的助手条目会画出一个空段。
 */
export function StudioOperatorTurns({
  items,
  persona,
  mobileSideAvatar = false,
  hideRoundHeader = false,
}: {
  items: readonly StudioOperatorThreadItem[]
  persona?: AssistantPersona
  /** 手机 C 风格私聊：助手每轮左侧底对齐陪一颗圆头像，省掉顶置名字行。 */
  mobileSideAvatar?: boolean
  /** 手机 ChatGPT / Claude 极简流：顶栏已展示角色身份，消息流内不再重复画首轮头像与名字。 */
  hideRoundHeader?: boolean
}) {
  const runs: {
    key: string
    user: boolean
    nodes: ReactNode[]
  }[] = []
  for (const item of items) {
    if (item.node === null || item.node === undefined || item.node === false)
      continue
    const user = item.speaker === STUDIO_OPERATOR_SPEAKERS.user
    const last = runs.at(-1)
    if (last && !last.user && !user) {
      last.nodes.push(<Fragment key={item.key}>{item.node}</Fragment>)
    } else {
      runs.push({
        key: item.key,
        user,
        nodes: [<Fragment key={item.key}>{item.node}</Fragment>],
      })
    }
  }
  let named = false
  return runs.map((run) => {
    if (run.user) return <Fragment key={run.key}>{run.nodes}</Fragment>
    if (mobileSideAvatar) {
      return (
        <div
          key={run.key}
          data-testid="operator-turn"
          className="mt-3.5 flex min-w-0 items-end gap-2 first:mt-0"
        >
          <TimelineAvatar
            speaker="assistant"
            {...(persona ? { persona } : {})}
            className="mb-0.5 size-7 shrink-0 ring-0"
          />
          <div data-testid="operator-turn-frame" className="min-w-0 flex-1">
            {run.nodes}
          </div>
        </div>
      )
    }
    const showName = !hideRoundHeader && !named
    named = true
    return (
      <div
        key={run.key}
        data-testid="operator-turn"
        className="mt-5 flex min-w-0 flex-col gap-1.5 first:mt-0"
      >
        {showName ? (
          <StudioOperatorRoundHeader {...(persona ? { persona } : {})} />
        ) : null}
        <div data-testid="operator-turn-frame" className="min-w-0">
          {run.nodes}
        </div>
      </div>
    )
  })
}
