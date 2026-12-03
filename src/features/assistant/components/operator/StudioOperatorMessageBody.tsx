'use client'

/**
 * 助手正文那一格（2026-09-06 面板轮，第 4 / 5 件）。
 *
 * ── 三件事，一颗组件 ────────────────────────────────────────────
 *  · **无气泡、无边框、无底色**：正文就是沟里的一段字。两方靠头像与节点形状分
 *    （时间线沟本来就分得出来），⛔ 不靠色块分 —— 色块一加，一屏里每一条都在
 *    抢重量，而其中真正要读的只有最后两行。
 *  · **长回话自动折起来**（`collapseAfterLines`）：折起态只留**首句**，后面跟
 *    一颗「展开全文」。⚠ 判据数的是**换行数**不是渲染行数，理由见常量头注。
 *  · **`detail` 折成「为什么」**：正文只写结论 + 下一步，理由点开才看。
 *
 * ⚠ 正文走 **markdown**（v2 §13.2）：复用仓里的 `ui/markdown.tsx` + 共享排版配方
 * `.message-md`（src/styles/assistant.css），⛔ 不为助手另写渲染器、⛔ 不另起一份 CSS 配方。
 * ⚠ 折叠**先按纯文本切，切完再各自渲染**：首句是在原文上取的（`firstOperatorSentence`
 * 认句号，见其头注），⛔ 不在渲染后的 DOM 上截 —— 那样切到一半的加粗会漏出星号。
 *
 * ⚠ `streaming` 且还没有字 = 占位行。`streaming` 且已有字 = 收尾轮还在写，
 * 先不折叠，免得半截 markdown 被切成首句。
 * ⭐ **句尾角标 + 底下一排来源卡**（56b 切片 1）：模型在正文里写 `[3]`，这一格
 *    把它渲染成一枚小上标，点下去高亮底下第 3 张来源卡。⛔ 不为角标另写一个
 *    markdown 渲染器 —— `[3]` 在 markdown 里本来就是一段普通文字，所以做法是在
 *    **渲染出来的 React 子树上**把那段字换成一颗按钮（`withCitations`）。
 *
 * ⭐ **正文里的 `#3`**（搜索期第三片）：认得出的号（这一轮或上一轮找到的那张）同一种做法换成一颗
 *    胶囊（`withFindRefs`，`StudioOperatorFindRef.tsx`），悬停 / 焦点 / 点它把那张卡圈出来。
 *
 * ⚠ 折叠开合是**局部 state**：它是一次性的阅读动作，不该占 store 的一格 ——
 * 而收放法则（拍板 7）把面板卸载一次之后重新收起，恰恰是对的（那时用户是在
 * 重新读这条会话）。
 */

import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useMemo,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import Image from 'next/image'
import type { Components } from 'react-markdown'
import { ChevronDown, FileText } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { STUDIO_OPERATOR_SHELL } from '@/constants/studio-assistant-operator'
import { useBlurSwapIn } from '@/components/ui/blur-swap'
import { INITIAL_COMPONENTS, Markdown } from '@/components/ui/markdown'
import {
  StudioOperatorAnswerSources,
  type StudioOperatorAnswerSource,
} from './StudioOperatorAnswerSources'
import {
  StudioOperatorThinkingRow,
  StudioOperatorThoughtReceipt,
  turnElapsedSeconds,
  useElapsedSince,
} from './StudioOperatorThinkingRow'
import { StudioOperatorThoughts } from './StudioOperatorThoughts'
import {
  StudioOperatorChatBubbles,
  StudioOperatorGreetingText,
} from './StudioOperatorChatBubbles'
import { StudioOperatorChatVoice } from './StudioOperatorVoice'
import { StudioOperatorCopyButton } from './StudioOperatorReplyActions'
import { withFindRefs } from './StudioOperatorFindRef'
import { openOperatorLightbox } from './StudioOperatorLightbox'
import {
  firstOperatorSentence,
  shouldCollapseOperatorText,
  type OperatorFindRef,
} from '@/lib/studio-operator-timeline'
import { usePictureNumberReferences } from '@/hooks/use-picture-number-references'
import {
  chatBubbleParts,
  withoutThoughtMarkup,
  withoutVoiceCuesInProse,
} from '@/lib/chat-voice'
import { cn } from '@/lib/utils'
import type { NamedImageReference } from '@/lib/studio-reference-mentions'
import type { AssistantMention } from '@/types/assistant-mention'
import type {
  StudioOperatorAttachment,
  StudioOperatorMessageEntry,
} from '@/types/studio-assistant-operator'

interface StudioOperatorMessageBodyProps {
  /**
   * 这一段的「想」并进了旁边那行过程（owner 10-30 合并成一行）：⛔ 再画「想了 N 秒」，
   * 等第一个字时也⛔ 画「正在想…」—— 那一行已经在写了。
   */
  thoughtAbsorbed?: boolean
  /** 等第一个字太久时的出口「换个更快的模型重试」（见 `StudioOperatorThinkingRow`）。 */
  onSwitchModel?: () => void
  references?: readonly NamedImageReference[]
  entry: StudioOperatorMessageEntry
  /**
   * **这段回答用到的资料**（56b 切片 1）—— 正文里的 `[n]` 按它认号，正文底下那
   * 一排来源卡也是它。⚠ 缺席 = 这一轮没查东西（大多数轮都是），整块不渲染。
   */
  sources?: readonly StudioOperatorAnswerSource[]
  /** 「钉住」那一颗的两样；缺席就不画那颗（⛔ 不摆一颗按不了的按钮）。 */
  pinned?: boolean
  onTogglePin?(): void
  /** 「深入调查」——第二档的两个入口之一（切片 2）。 */
  onDeepResearch?(): void
  /** 「搜了 6 条 · 读了 3 页」那一行灰字。 */
  receiptLabel?: string
  /**
   * 「用 Grok 搜这一次」（owner 2026-10-14）：这一问冲着 X、所选模型搜不到 X，而创作者
   * 配了 Grok key。按下才用他的 Grok 额度；缺席就不画。
   */
  onSearchXWithGrok?(): void
  /**
   * **这段话之前找到的图与视频**（搜索期切片 1 · 第二片 · 附录 I §四）—— 面板画好的
   * 图网格（`StudioOperatorWebCandidateGrid`）与视频那一排（`StudioOperatorWebVideoRow`）
   * 交进来，摆在正文底下、来源卡上面。
   * ⚠ 是一个槽而不是数据：选用态、播放器与它们的去处是面板的，这一格只管摆在哪。
   */
  webFinds?: ReactNode
  /**
   * **正文里的 `#n` 认哪张卡**（搜索期第三片）—— 这一轮与上一轮找到的那几张，按号查
   * （`collectOperatorFindRefs`）。缺席 / 空 = 正文里的 `#3` 就是字。
   */
  findRefs?: ReadonlyMap<number, OperatorFindRef>
  /**
   * 这一条是空态位置上**摆出来**的开场白（你还没开口）：全文显示。进了线程（开口之后）的
   * 那份缺席 = 长的收成三行 +「展开全文」（11-18）。
   */
  greetingOffered?: boolean
  /** 手机全屏聊天模式：旧回复底部收成单行紧凑图标栏（语音 + 复制）。 */
  compactActions?: boolean
  /** 外层 `StudioOperatorReplyActions` 已在单行操作栏里接管语音图标，正文内不再重复画一行。 */
  hideInlineVoice?: boolean
}

/** 没有可认的号时共用这一份，⛔ 别写成行内 `new Map()`（每次 render 换引用）。 */
const NO_FIND_REFS: ReadonlyMap<number, OperatorFindRef> = new Map()
const NO_REFERENCES: readonly NamedImageReference[] = []
const NO_SOURCES: readonly StudioOperatorAnswerSource[] = []

/**
 * 参考图缩略图（D12 P8 / C10）—— 缩略图加载失败（例如刚出图时派生缩略图尚未落盘或 CDN 滞后）
 * 先平滑回退到原图 `fallbackUrl`，两边都挂才画占位，⛔ 不出破图标。
 */
function ReferenceThumb({
  url,
  fallbackUrl,
  name,
}: {
  url: string
  fallbackUrl?: string
  name: string
}) {
  const key = `${url}\0${fallbackUrl ?? ''}`
  const [state, setState] = useState<{ key: string; stage: 0 | 1 | 2 }>({
    key,
    stage: 0,
  })
  const stage = state.key === key ? state.stage : 0
  const canFallback = Boolean(fallbackUrl && fallbackUrl !== url)

  if (stage === 2 || (stage === 1 && !canFallback)) {
    return (
      <span
        aria-hidden
        data-testid="operator-reference-thumb-missing"
        className="size-full rounded-md bg-muted"
      />
    )
  }

  const activeUrl = stage === 1 && fallbackUrl ? fallbackUrl : url
  return (
    <Image
      src={activeUrl}
      alt={name}
      width={48}
      height={48}
      unoptimized
      onError={() =>
        setState({
          key,
          stage: stage === 0 && canFallback ? 1 : 2,
        })
      }
      className="size-full rounded-md object-cover"
    />
  )
}

/**
 * 正文里的一张图：**只放图、不写名字**，点开看大图（u-thumbnails，owner 11-02 / 11-05
 * 拍 24px）。名字退到 `title` 与图的 `alt`（按钮的读屏名就是它）。用户气泡、助手回复、输入框三处同一个尺寸。
 */
function InlineImage({
  url,
  fallbackUrl,
  name,
  onOpen,
  testId = 'operator-inline-image',
}: {
  url: string
  fallbackUrl?: string
  name: string
  onOpen: () => void
  testId?: string
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={name}
      onClick={onOpen}
      className="mx-0.5 inline-flex size-6 shrink-0 cursor-zoom-in overflow-hidden rounded-md bg-muted align-middle ring-1 ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ReferenceThumb
        url={url}
        {...(fallbackUrl ? { fallbackUrl } : {})}
        name={name}
      />
    </button>
  )
}

/** 正文里能画成胶囊的引用：图（缩略图）或画布文本节点（`text`，文档字形）。 */
type InlineReference = NamedImageReference & { readonly text?: true }

function withImageReferences(
  node: ReactNode,
  references: readonly InlineReference[],
  /** `name`：文本节点只写名字（用户气泡里）；图两种都只放图。 */
  inline: 'chip' | 'name' = 'chip',
): ReactNode {
  if (typeof node === 'string') {
    const byAlias = new Map(
      references.flatMap((reference) =>
        reference.aliases.map((alias) => [alias, reference] as const),
      ),
    )
    const aliases = [...byAlias.keys()]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    if (!aliases.length) return node
    /**
     * ⚠ 名字两侧的 `@` 与「」一并吞掉（2026-09-24 真机：气泡里是「@图1」原文）——
     * 那是发给模型的记号，界面上那张图已经说清楚了。只有一个捕获组，
     * `split` 留下的就只是名字本身。
     */
    const pattern = new RegExp(
      `(?:@|「)?(${aliases.map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![0-9])」?`,
      'g',
    )
    return node.split(pattern).map((part, index) => {
      const reference = byAlias.get(part)
      if (reference && !reference.text)
        return (
          <InlineImage
            key={index}
            url={reference.url}
            {...(reference.fullUrl ? { fallbackUrl: reference.fullUrl } : {})}
            name={reference.name}
            onOpen={() =>
              openOperatorLightbox(
                reference.fullUrl ?? reference.url,
                reference.name,
              )
            }
          />
        )
      if (reference && inline === 'name')
        return (
          <span
            key={index}
            title={reference.name}
            className="mx-0.5 inline-flex items-center gap-1 align-baseline font-semibold text-muted-foreground"
          >
            {reference.text ? (
              <FileText className="size-3.5 shrink-0" aria-hidden />
            ) : null}
            {reference.name}
          </span>
        )
      return reference ? (
        <span
          key={index}
          title={reference.name}
          /* 文本节点没有图：文档字形 + 名字，⛔ 不带边框，直接贴在字里。 */
          className="mx-0.5 inline-flex max-w-full items-center gap-1.5 align-middle text-2xs font-normal text-muted-foreground"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <FileText className="size-3.5" aria-hidden />
          </span>
          <span className="min-w-0 break-words">{reference.name}</span>
        </span>
      ) : (
        part
      )
    })
  }
  if (Array.isArray(node))
    return Children.map(node, (child) =>
      withImageReferences(child, references, inline),
    )
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children) {
    return {
      ...node,
      props: {
        ...node.props,
        children: withImageReferences(node.props.children, references, inline),
      },
    }
  }
  return node
}

export function StudioOperatorReferenceText({
  text,
  references = [],
}: {
  text: string
  references?: readonly NamedImageReference[]
}) {
  return <>{withImageReferences(text, references)}</>
}

/** `[12]` —— 正文里那个角标。⚠ 只认 1–2 位：`[2026]` 是年份不是引用。 */
const CITATION_PATTERN = /\[(\d{1,2})\]/g

/**
 * 把渲染好的子树里每一段 `[n]` 换成一颗角标按钮。
 *
 * ⭐ **递归而不是只处理段落**：`[3]` 常常紧跟在一句加粗后面（画板上那一句就是
 * 这样），而加粗在 React 树里是 `<strong>` 的子节点 —— 只映射 `p` 的直接子节点
 * 会把它漏掉，表现是「有的角标是上标、有的还是方括号」。
 * ⚠ 认不出来的号（服务端没给这一条证据）**原样留着那段字**：⛔ 不渲染成一颗点
 * 下去什么都不发生的按钮，也⛔ 不把它吞掉 —— 吞掉之后没人知道模型编过一个号。
 */
function withCitations(
  node: ReactNode,
  known: ReadonlySet<number>,
  onPick: (cite: number) => void,
  active: number | null,
  label: (cite: number) => string,
): ReactNode {
  if (typeof node === 'string') {
    if (!CITATION_PATTERN.test(node)) return node
    CITATION_PATTERN.lastIndex = 0
    const parts: ReactNode[] = []
    let last = 0
    for (const match of node.matchAll(CITATION_PATTERN)) {
      const cite = Number(match[1])
      const at = match.index
      if (!known.has(cite)) continue
      if (at > last) parts.push(node.slice(last, at))
      parts.push(
        <button
          key={`cite-${at}-${cite}`}
          type="button"
          data-testid="operator-message-citation"
          data-cite={cite}
          data-active={active === cite ? 'true' : 'false'}
          aria-label={label(cite)}
          onClick={() => onPick(cite)}
          className={
            active === cite
              ? 'mx-px inline-flex min-w-4 items-center justify-center rounded border border-foreground bg-foreground px-1 align-super font-mono text-2xs tabular-nums leading-4 text-background'
              : 'mx-px inline-flex min-w-4 items-center justify-center rounded border border-border px-1 align-super font-mono text-2xs tabular-nums leading-4 text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground motion-reduce:transition-none'
          }
        >
          {cite}
        </button>,
      )
      last = at + match[0].length
    }
    if (parts.length === 0) return node
    if (last < node.length) parts.push(node.slice(last))
    return parts
  }
  if (Array.isArray(node)) {
    return Children.map(node, (child) =>
      withCitations(child, known, onPick, active, label),
    )
  }
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children) {
    return {
      ...node,
      props: {
        ...node.props,
        children: withCitations(
          node.props.children,
          known,
          onPick,
          active,
          label,
        ),
      },
    }
  }
  return node
}

/**
 * 正文那一段字 + 「展开全文」—— **实时线程与只读历史共用这一颗**
 * （2026-09-07 真机）。
 *
 * ⭐ 由来：历史里一条 8 行的正文整条铺开，既没有折叠开关也没有 `data-testid`。
 * 根因不是 `streaming` 没清零，而是历史那一支**压根走的是另一段 JSX**（一个裸
 * `<p>{entry.text}</p>`）—— 折叠逻辑只写在实时那一支里。⛔ 不在历史那边再抄一份：
 * 抄的那份哪天与这份分叉，表现是「刷新之后同一句话的折法变了」。
 */
export function StudioOperatorCollapsibleText({
  text,
  streaming = false,
  sources = [],
  activeCite = null,
  onPickCitation,
  references: passedReferences = NO_REFERENCES,
  findRefs = NO_FIND_REFS,
  pendingSince,
  turnSince,
  pendingPhase,
  thoughts,
  entryId,
  onSwitchModel,
}: {
  /** 这一轮开始的那一刻 —— 写出来的秒数从这里数（整轮已等多久，11-19）。 */
  turnSince?: number
  /** 等第一个字太久时的出口（见 `StudioOperatorThinkingRow`）。 */
  onSwitchModel?: () => void
  /** 「我的想法」（助手思考过程 C）：有就把「正在想」那一行换成可点开的那一行。 */
  thoughts?: readonly string[]
  /** 这一条的 id（「我的想法」开没开按它记）。 */
  entryId?: string
  references?: readonly NamedImageReference[]
  /** 正文里的 `#n` 认哪张卡（搜索期第三片）。 */
  findRefs?: ReadonlyMap<number, OperatorFindRef>
  text: string
  /** 占位行挂上的那一刻 —— 「正在想… N 秒」从这里数（§9.1）。 */
  pendingSince?: number
  /** `landing` = 画布接力那一跳（「正在画布上落地…」）。 */
  pendingPhase?: 'landing'
  /**
   * 这一条**还没有字**（发送即回显的占位行）—— 空正文时画「正在想…」那一行。
   * 有字且仍 streaming = 收尾轮还在写，不折叠。
   */
  streaming?: boolean
  /** 这段回答用到的资料（56b 切片 1）—— 角标按它认号。缺席 = 没有角标。 */
  sources?: readonly StudioOperatorAnswerSource[]
  activeCite?: number | null
  onPickCitation?(cite: number): void
}) {
  const t = useTranslations('StudioOperator')
  const [expanded, setExpanded] = useState(false)
  // 正文里的 `图_N` 换成缩略图（第 9d 步）；还在写的那一条先不查。
  const numbered = usePictureNumberReferences(streaming ? '' : text)
  const references = useMemo(
    () =>
      numbered.length ? [...passedReferences, ...numbered] : passedReferences,
    [passedReferences, numbered],
  )
  // ⚠ 按号钉，不按数组引用：面板每帧都重算一份来源，引用一换整张覆盖表就换、段落整段重挂。
  const citeSignature = sources.map((source) => source.cite).join(',')
  const known = useMemo(
    () => new Set(citeSignature ? citeSignature.split(',').map(Number) : []),
    [citeSignature],
  )
  /**
   * ⚠ 覆盖表在 `INITIAL_COMPONENTS` **之上叠加**而不是替换（那份的头注写死了
   * 这条）：只传自己那几个的结果是 code/pre 悄悄退回裸 HTML。
   * ⚠ 一条资料都没有时**整张表不传**：没有号可认的正文里，`[1]` 就是用户自己
   * 打的那两个方括号，⛔ 不该被吃掉。
   */
  /**
   * ⚠ 认号表按**内容**钉：面板每一帧（流式里每来一个字）都会重算出一张新的表，按引用钉会让
   *   每段正文的段落组件跟着换身份、整段重挂（胶囊的焦点与悬停就丢了）。
   */
  const findSignature = [...findRefs.values()]
    .map((findRef) => `${findRef.key}=${findRef.label ?? ''}`)
    .join('\n')
  const components = useMemo<Partial<Components> | undefined>(() => {
    if (
      references.length === 0 &&
      findRefs.size === 0 &&
      (known.size === 0 || !onPickCitation)
    )
      return undefined
    const wrap = (node: ReactNode): ReactNode => {
      const cited = onPickCitation
        ? withCitations(node, known, onPickCitation, activeCite, (cite) =>
            t('answer.citation', { index: cite }),
          )
        : node
      return withImageReferences(withFindRefs(cited, findRefs), references)
    }
    return {
      ...INITIAL_COMPONENTS,
      p: function CitedParagraph({ children }) {
        return <p>{wrap(children)}</p>
      },
      li: function CitedListItem({ children }) {
        return <li>{wrap(children)}</li>
      },
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` 每次 render 换引用；认号表按内容（`findSignature`）钉，钉在真正会变的几样上
  }, [known, onPickCitation, activeCite, references, findSignature])

  const collapsible = !streaming && shouldCollapseOperatorText(text)
  const collapsed = collapsible && !expanded
  /**
   * 「正在思考…」→ 第一个字到达（owner 2026-10-07 动效方向）：正文**糊着进来**，
   * ⛔ 不是硬切。历史消息一挂上就是正文，不播（见 `useBlurSwapIn` 头注）。
   */
  const textSwap = useBlurSwapIn(!text && streaming ? 'pending' : 'text')

  /**
   * **等回答时那一行**（2026-10-14 设计方案 §9.1，取代 D12 R-C 的三点）：一秒内不画，
   * 之后呼吸点 + 扫光「正在想…」+ 已等秒数，>6 s 多一句慢提示。
   * ⛔ 不转圈、⛔ 不上骨架；第一个字一到就让位给正文。详见 `StudioOperatorThinkingRow`。
   */
  if (!text && streaming) {
    if (thoughts?.length && entryId && pendingPhase !== 'landing')
      return (
        <LiveThoughts
          entryId={entryId}
          lines={thoughts}
          {...(pendingSince === undefined ? {} : { since: pendingSince })}
          {...(turnSince === undefined ? {} : { turnSince })}
        />
      )
    return (
      <StudioOperatorThinkingRow
        {...(pendingSince === undefined ? {} : { since: pendingSince })}
        {...(turnSince === undefined ? {} : { turnSince })}
        landing={pendingPhase === 'landing'}
        {...(onSwitchModel ? { onSwitchModel } : {})}
      />
    )
  }

  return (
    <>
      <motion.div
        data-testid="operator-message-text"
        {...(collapsed ? { 'data-collapsed': 'true' } : {})}
        {...textSwap}
        className="operator-prose-bubble min-w-0 text-md leading-reading text-foreground"
      >
        <Markdown
          className="message-md leading-reading"
          {...(components ? { components } : {})}
        >
          {collapsed ? firstOperatorSentence(text) : text}
        </Markdown>
        {/* ⭐ **末尾那根光标**（56b 切片 3）—— 只在还在写的时候画。
            ⚠ 历史回放里的那一条永远没有 `streaming`，所以⛔ 不会重播流式。
            ⚠ 不闪：闪烁是一条 `motion-reduce` 关不掉就会一直动的动效，而这一档
            本来就走不到这里（上面那个分支已经把整段扣住了）。 */}
        {streaming && text ? (
          <span
            data-testid="operator-message-caret"
            aria-hidden
            /* ⚠ **一块**不是一条（D7c ④ 画板「流式中」：7×14 的实心小块）——
               1px 的细线在一段正在长的正文末尾几乎看不见，而它要回答的正是
               「它还在写」。
               ⚠ 尺寸走刻度（`w-1.75` / `h-3.5`），⛔ 不写任意值（Hard Rule 5：
               Tailwind 4 本仓没有 tailwind.config.ts）。 */
            className="ml-0.5 inline-block h-3.5 w-1.75 rounded-xs align-middle bg-foreground"
          />
        ) : null}
      </motion.div>

      {collapsible ? (
        <button
          type="button"
          data-testid="operator-message-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex h-8 w-fit items-center gap-1 text-2sm text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? t('message.collapse') : t('message.expand')}
          <ChevronDown
            aria-hidden
            className={cn(
              'size-3 transition-transform duration-fast ease-standard motion-reduce:transition-none',
              expanded && 'rotate-180',
            )}
          />
        </button>
      ) : null}
    </>
  )
}

/**
 * 她聊天口吻的回复（`chat`）—— 一行一个气泡，**也认 `图_N`**（10-27 owner 真机：气泡里写
 * 「图_1215」只剩字，普通正文却有图）。实时线程与历史回放共用这一颗。
 * ⚠ 与 `StudioOperatorCollapsibleText` 同一个 hook、同一个替换函数，⛔ 别另写一套规则。
 */
/** 想的时候那一行（有「我的想法」）：秒数从占位行挂上那一刻数，同「正在想」那一行。 */
function LiveThoughts({
  entryId,
  lines,
  since,
  turnSince,
}: {
  entryId: string
  lines: readonly string[]
  since?: number
  turnSince?: number
}) {
  const elapsed = useElapsedSince(since)
  return (
    <StudioOperatorThoughts
      entryId={entryId}
      lines={lines}
      live
      seconds={turnElapsedSeconds(elapsed, since, turnSince)}
    />
  )
}

export function StudioOperatorChatText({
  text,
  streaming,
  references = NO_REFERENCES,
  greeting = false,
  greetingOffered = false,
}: {
  text: string
  streaming: boolean
  references?: readonly NamedImageReference[]
  /** 卡上的开场白：整块一段叙事显示（`StudioOperatorGreetingText`），⛔ 拆成一行一个气泡。 */
  greeting?: boolean
  /** 开场白还只是**摆出来**的（你还没开口，空态位置上那份）：全文，⛔ 收起。 */
  greetingOffered?: boolean
}) {
  if (greeting)
    return (
      <StudioOperatorGreetingText text={text} foldable={!greetingOffered} />
    )
  return (
    <StudioOperatorChatReply
      text={text}
      streaming={streaming}
      references={references}
    />
  )
}

function StudioOperatorChatReply({
  text,
  streaming,
  references,
}: {
  text: string
  streaming: boolean
  references: readonly NamedImageReference[]
}) {
  const t = useTranslations('StudioOperator')
  const numbered = usePictureNumberReferences(streaming ? '' : text)
  const all = useMemo(
    () => (numbered.length ? [...references, ...numbered] : references),
    [references, numbered],
  )
  return (
    <StudioOperatorChatBubbles
      text={text}
      streaming={streaming}
      renderBubble={(bubble) =>
        chatBubbleParts(bubble).map((part, index) =>
          typeof part === 'string' ? (
            <Fragment key={index}>{withImageReferences(part, all)}</Fragment>
          ) : (
            // 出处（owner 11-06「标题加上蓝色可点」）：写网站名、强调色，点了在新页打开（ui-spec §3.1 链接例外）。
            <a
              key={index}
              href={part.url}
              target="_blank"
              rel="noopener noreferrer"
              title={part.url}
              data-testid="operator-chat-citation"
              aria-label={t('answer.citation', { index: part.cite })}
              className="mx-1 whitespace-nowrap text-highlight underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:shadow-focus"
            >
              {siteOf(part.url)}
            </a>
          ),
        )
      }
    />
  )
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function StudioOperatorMessageBody({
  entry,
  sources = NO_SOURCES,
  pinned,
  onTogglePin,
  onDeepResearch,
  receiptLabel,
  onSearchXWithGrok,
  webFinds,
  references = NO_REFERENCES,
  findRefs,
  thoughtAbsorbed = false,
  onSwitchModel,
  greetingOffered = false,
  compactActions = false,
  hideInlineVoice = false,
}: StudioOperatorMessageBodyProps) {
  const t = useTranslations('StudioOperator')
  /**
   * ⚠ 高亮住在**这一格**而不是来源卡那颗组件里：角标在正文里、卡在正文下面，
   * 两边读的必须是同一个值。⛔ 别做成两份 state。
   * ⚠ 再点一次同一个号就熄灭 —— 高亮是一次阅读动作，不是一个要人去关的模式。
   */
  const [activeCite, setActiveCite] = useState<number | null>(null)
  const pickCitation = useCallback(
    (cite: number) =>
      setActiveCite((current) => (current === cite ? null : cite)),
    [],
  )

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* 想完的回执：正文上方；工具步之前那一段只想没说的，这一条就只有它（10-27）。 */}
      {!thoughtAbsorbed &&
      (entry.text || !entry.streaming) &&
      entry.thoughts?.length ? (
        <StudioOperatorThoughts
          entryId={entry.id}
          lines={entry.thoughts}
          live={false}
          seconds={
            entry.thoughtMs === undefined
              ? null
              : Math.round(entry.thoughtMs / 1000)
          }
        />
      ) : !thoughtAbsorbed && (entry.text || !entry.streaming) ? (
        <StudioOperatorThoughtReceipt
          {...(entry.thoughtMs === undefined
            ? {}
            : { thoughtMs: entry.thoughtMs })}
          {...(entry.thinking ? { thinking: entry.thinking } : {})}
        />
      ) : null}
      {!entry.text &&
      (!entry.streaming || thoughtAbsorbed) ? null : entry.chat &&
        entry.text ? (
        <StudioOperatorChatText
          text={entry.text}
          streaming={entry.streaming ?? false}
          references={references}
          greeting={entry.greeting === true}
          greetingOffered={greetingOffered}
        />
      ) : (
        <StudioOperatorCollapsibleText
          text={
            entry.spoken
              ? withoutVoiceCuesInProse(withoutThoughtMarkup(entry.text))
              : withoutThoughtMarkup(entry.text)
          }
          references={references}
          {...(findRefs ? { findRefs } : {})}
          streaming={entry.streaming ?? false}
          {...(entry.pendingSince === undefined
            ? {}
            : { pendingSince: entry.pendingSince })}
          {...(entry.turnSince === undefined
            ? {}
            : { turnSince: entry.turnSince })}
          {...(entry.pendingPhase ? { pendingPhase: entry.pendingPhase } : {})}
          {...(entry.thoughts?.length ? { thoughts: entry.thoughts } : {})}
          {...(onSwitchModel ? { onSwitchModel } : {})}
          entryId={entry.id}
          sources={sources}
          activeCite={activeCite}
          onPickCitation={pickCitation}
        />
      )}
      {/* 🔊 开着时这段念到哪了（②c-2）：聊天整段、开着台只念首尾段。
          手机全屏聊天：最新一句由外层 `StudioOperatorReplyActions` 接进同一行；更早的回复收成单行裸图标（语音 + 复制）。 */}
      {hideInlineVoice ? null : compactActions ? (
        !entry.streaming && (entry.voice || entry.text.trim()) ? (
          <div
            data-testid="operator-mobile-reply-bar"
            className="flex items-center gap-0.5 pt-0.5"
          >
            {entry.voice ? (
              <StudioOperatorChatVoice
                entryId={entry.id}
                voice={entry.voice}
                compact
              />
            ) : null}
            {entry.text.trim() ? (
              <StudioOperatorCopyButton text={entry.text} />
            ) : null}
          </div>
        ) : null
      ) : entry.voice ? (
        <StudioOperatorChatVoice entryId={entry.id} voice={entry.voice} />
      ) : null}

      {/* ⚠ 还在写的时候**不画**（56b 切片 1）：资料要等这段话说完再摆出来，
          否则来源卡会在正文长高的过程中一直往下跳。找到的图与视频同一条。 */}
      {webFinds && !entry.streaming ? webFinds : null}
      {sources.length > 0 && !entry.streaming ? (
        <StudioOperatorAnswerSources
          sources={sources}
          activeCite={activeCite}
          {...(pinned === undefined ? {} : { pinned })}
          {...(onTogglePin ? { onTogglePin } : {})}
          {...(onDeepResearch ? { onDeepResearch } : {})}
          {...(receiptLabel ? { receiptLabel } : {})}
        />
      ) : null}

      {/* ⚠ 不跟着来源卡走：没搜 X 的那一问可能一条网页来源都没有，按钮照样要在。 */}
      {onSearchXWithGrok && !entry.streaming ? (
        <button
          type="button"
          data-testid="operator-answer-search-x-grok"
          onClick={onSearchXWithGrok}
          className="flex h-8 w-fit shrink-0 items-center gap-1 rounded-full border border-border bg-card px-3 text-2sm text-foreground transition-colors duration-fast ease-standard hover:bg-muted/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
        >
          {t('answer.searchXWithGrok')}
        </button>
      ) : null}
    </div>
  )
}

/**
 * 气泡底下那一排要画的附件：不是图的，加上正文里没写到名字的图。
 *
 * ⚠ 图只在正文写到它名字的地方贴缩略图（`withImageReferences`）；从输入框上方
 *   chip 带上的图名字不在正文里，此前发出去就一张都看不见了（2026-10-09 owner 真机）。
 */
function attachmentsBelowUserText(
  text: string,
  attachments: readonly StudioOperatorAttachment[],
): StudioOperatorAttachment[] {
  return attachments.filter(
    (attachment) =>
      attachment.kind !== 'image' || !text.includes(attachment.label),
  )
}

/**
 * 气泡里一枚 `@` 引用（设计方案 §10b「用户消息气泡里的 chip 也可点、可定位」）。
 * 发出去的正文里它是 `「名字」`（`renderMentionText`，同一条消息里名字已去重），
 * 这里按名字换回胶囊；点一下由面板决定去哪（画布定位 / 看大图）。
 */
function MentionChip({
  mention,
  missing,
  onClick,
}: {
  mention: AssistantMention
  missing: boolean
  onClick?: (mention: AssistantMention) => void
}) {
  const t = useTranslations('StudioOperator.mention')
  /* 有图的引用只放图，就在原来那句话的位置（u-thumbnails，owner 11-05）；
     点一下由面板决定去哪（画布定位 / 看大图）。 */
  if (mention.thumb && !missing) {
    const fallbackUrl =
      mention.kind === 'image' && mention.url && mention.url !== mention.thumb
        ? mention.url
        : undefined
    return (
      <InlineImage
        testId="operator-user-mention"
        url={mention.thumb}
        {...(fallbackUrl ? { fallbackUrl } : {})}
        name={mention.label}
        onOpen={() =>
          onClick
            ? onClick(mention)
            : openOperatorLightbox(
                fallbackUrl ?? mention.thumb ?? '',
                mention.label,
              )
        }
      />
    )
  }
  /* 没有图的引用写名字（文本节点带文档字形）。 */
  const body = (
    <>
      {mention.thumb ? null : (
        <FileText className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className={cn('min-w-0 break-words', missing && 'line-through')}>
        {mention.label}
      </span>
    </>
  )
  const className =
    'mx-0.5 inline-flex max-w-full items-center gap-1 align-baseline font-semibold text-muted-foreground'
  if (!onClick || missing)
    return (
      <span
        data-testid="operator-user-mention"
        data-missing={missing ? 'true' : undefined}
        title={
          missing ? t('deletedNamed', { label: mention.label }) : mention.label
        }
        className={className}
      >
        {body}
      </span>
    )
  return (
    <button
      type="button"
      data-testid="operator-user-mention"
      title={mention.label}
      onClick={() => onClick(mention)}
      className={cn(
        className,
        'rounded-md transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      {body}
    </button>
  )
}

/** 正文里的 `「名字」` → 胶囊；其余照旧交给 `withImageReferences`。 */
function withMentionChips(
  text: string,
  mentions: readonly AssistantMention[],
  render: (mention: AssistantMention, key: number) => ReactNode,
  rest: (part: string) => ReactNode,
): { node: ReactNode; inlined: ReadonlySet<AssistantMention> } {
  const byLabel = new Map(
    mentions.map((mention) => [`「${mention.label}」`, mention]),
  )
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length)
  const inlined = new Set<AssistantMention>()
  if (!labels.length) return { node: rest(text), inlined }
  const pattern = new RegExp(
    `(${labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'g',
  )
  const node = text.split(pattern).map((part, index) => {
    const mention = byLabel.get(part)
    if (!mention) return <Fragment key={index}>{rest(part)}</Fragment>
    inlined.add(mention)
    return render(mention, index)
  })
  return { node, inlined }
}

export function StudioOperatorUserText({
  text,
  attachments,
  references = [],
  textNodeNames = [],
  mentions = [],
  onMentionClick,
  isMentionMissing,
}: {
  references?: readonly NamedImageReference[]
  text: string
  attachments: readonly StudioOperatorAttachment[]
  /** 画布上文本节点的名字 —— 正文里的 `@名字` 画成文档胶囊（owner 2026-10-08）。 */
  textNodeNames?: readonly string[]
  /** 这一条带的 `@` 引用（统一引用模型 §10b）。 */
  mentions?: readonly AssistantMention[]
  onMentionClick?: (mention: AssistantMention) => void
  /** 指的东西此刻还在不在（画布上的卡被删了 = 灰掉、不可点）。 */
  isMentionMissing?: (mention: AssistantMention) => boolean
}) {
  const displayText = attachments.reduce(
    (value, attachment) =>
      attachment.kind === 'video' || attachment.kind === 'audio'
        ? value.replaceAll(
            `${attachment.label} (${attachment.kind}) ${attachment.url}`,
            `@${attachment.label}`,
          )
        : value,
    text,
  )
  const imageReferences = references.length
    ? references
    : attachments
        .filter((item) => item.kind === 'image')
        .map((item) => ({
          url: item.thumbnailUrl || item.url,
          ...(item.thumbnailUrl && item.thumbnailUrl !== item.url
            ? { fullUrl: item.url }
            : {}),
          name: item.label,
          aliases: [item.label],
        }))
  const legacy = (part: string) =>
    withImageReferences(
      part,
      [
        ...imageReferences,
        ...textNodeNames
          .filter((name) => part.includes(`@${name}`))
          // ⚠ 只认带 `@` 的那一处：正文里顺口提到同一个词不算引用。
          .map((name) => ({
            url: '',
            name,
            aliases: [`@${name}`],
            text: true as const,
          })),
      ],
      'name',
    )
  const renderChip = (mention: AssistantMention, key: number) => (
    <MentionChip
      key={key}
      mention={mention}
      missing={isMentionMissing?.(mention) ?? false}
      {...(onMentionClick ? { onClick: onMentionClick } : {})}
    />
  )
  const { node, inlined } = withMentionChips(
    displayText,
    mentions,
    renderChip,
    legacy,
  )
  /** 正文里没写出名字的那几条（答题那条路）照样挂在这一条底下 —— 事后看得出这轮带了什么。 */
  const trailing = mentions.filter(
    (mention) => !inlined.has(mention) && !mention.thumb,
  )
  /**
   * ⭐ 气泡上方只排**正文里没写到**的图（u-thumbnails，owner 11-05 改 10-16 的 P4 第 3 项）：
   *   写到的那张已经在句子里原位放成图，⛔ 上方不再重复一遍。48px、⛔ 不带文件名，点一下放大。
   * ⚠ 两个来源按地址去重：没进正文的 `@` 引用、没被正文提到的图片附件。
   */
  const thumbs: {
    key: string
    url: string
    name: string
    onOpen: () => void
  }[] = []
  const seen = new Set<string>()
  const pushThumb = (url: string, name: string, onOpen: () => void) => {
    if (!url || seen.has(url)) return
    seen.add(url)
    thumbs.push({ key: url, url, name, onOpen })
  }
  for (const mention of mentions) {
    if (!mention.thumb || isMentionMissing?.(mention)) continue
    if (inlined.has(mention)) {
      // 已在句子里原位放成图：同一张图的附件不再排到上方。
      seen.add(mention.thumb)
      if (mention.url) seen.add(mention.url)
      continue
    }
    pushThumb(mention.thumb, mention.label, () =>
      onMentionClick
        ? onMentionClick(mention)
        : openOperatorLightbox(mention.thumb ?? '', mention.label),
    )
  }
  // 正文里写到的参考图已在原位放成图：它的地址先记下，下面的附件不再重复。
  for (const reference of imageReferences)
    if (reference.aliases.some((alias) => alias && text.includes(alias)))
      seen.add(reference.url)
  const below = attachmentsBelowUserText(text, attachments)
  for (const attachment of below)
    if (attachment.kind === 'image')
      pushThumb(
        attachment.thumbnailUrl || attachment.url,
        attachment.label,
        () => openOperatorLightbox(attachment.url, attachment.label),
      )
  const files = below.filter((attachment) => attachment.kind !== 'image')
  return (
    <div className="flex min-w-0 max-w-full flex-col items-end gap-1.5">
      {thumbs.length ? (
        <div
          data-testid="operator-user-thumbs"
          className="flex flex-wrap justify-end gap-1.5"
        >
          {thumbs.map(({ key, url, name, onOpen }) => (
            <UserThumb key={key} url={url} name={name} onOpen={onOpen} />
          ))}
        </div>
      ) : null}
      <p
        data-testid="operator-user-text"
        /* ui-spec §9 Message（owner 11-04）：你的那一句是冷灰 `bubble` 气泡，手机端同样用柔和浅灰胶囊（ChatGPT / Claude 样式）。 */
        className="w-fit max-w-full whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-bubble px-3 py-2 text-md leading-reading text-foreground max-md:max-w-[82%] max-md:rounded-3xl max-md:rounded-br-md max-md:bg-bubble max-md:px-4 max-md:py-2.5 max-md:text-[15px] max-md:leading-[1.55] max-md:text-foreground max-md:shadow-none"
      >
        {node}
        {trailing.length ? (
          <span className="mt-1 flex flex-wrap gap-1">
            {trailing.map((mention, index) => renderChip(mention, index))}
          </span>
        ) : null}
      </p>
      {files.length ? (
        <div className="flex flex-wrap justify-end gap-1">
          {files.map((attachment) => (
            <span
              key={attachment.id}
              className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-2 text-2sm text-muted-foreground"
            >
              {attachment.thumbnailUrl ? (
                <Image
                  src={attachment.thumbnailUrl}
                  alt=""
                  width={40}
                  height={40}
                  unoptimized
                  className="size-5 shrink-0 rounded object-cover"
                />
              ) : (
                <FileText className="size-4 shrink-0" aria-hidden />
              )}
              <span className="min-w-0 truncate">{attachment.label}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 气泡上方那一格 48px 缩略图：名字只在悬停 / 读屏里，点一下放大。 */
function UserThumb({
  url,
  name,
  onOpen,
}: {
  url: string
  name: string
  onOpen: () => void
}) {
  const [broken, setBroken] = useState(false)
  return (
    <button
      type="button"
      title={name}
      onClick={onOpen}
      className="size-12 shrink-0 overflow-hidden rounded-lg border border-border bg-muted transition-transform duration-fast ease-standard hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
    >
      {broken ? null : (
        <Image
          src={url}
          alt={name}
          width={96}
          height={96}
          unoptimized
          onError={() => setBroken(true)}
          className="size-full object-cover"
        />
      )}
    </button>
  )
}

/**
 * 「还在干活」的三颗小点（D12 R-C）：错峰起伏，⛔ 不转圈。工具步跑着时用它 ——
 * 2026-10-08 owner：看图那一步只有一行灰字，和跑完的步骤长得一样，不看停止键看不出
 * 它还在动。（等第一个字那一行 2026-10-14 起换成 `StudioOperatorThinkingRow` 的呼吸点。）
 */
export function StudioOperatorThinkingDots() {
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-0.75">
      {[0, 1, 2].map((dot) => (
        <span
          key={dot}
          style={{
            animationDelay: `${dot * STUDIO_OPERATOR_SHELL.thinkingDotStaggerMs}ms`,
          }}
          className="size-1.25 rounded-full bg-muted-foreground/70 animate-thinking-dot motion-reduce:animate-none"
        />
      ))}
    </span>
  )
}
