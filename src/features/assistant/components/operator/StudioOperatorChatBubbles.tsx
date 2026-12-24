'use client'

import { useState, type ReactNode } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'

import { ChevronDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { streamRun, useStreamText } from '@/components/ui/stream-text'
import { OPERATOR_OPENING_ATTR } from '@/features/assistant/components/operator/StudioOperatorSeatMotion'
import { chatBubbles, greetingParagraphs, stickerUrlOf } from '@/lib/chat-voice'
import { cn } from '@/lib/utils'

/** 表情包裸图的边长（与 `size-30` 同一个数）。 */
const STICKER_SIZE_PX = 120

/** 桌面柔影气泡（单层发丝环，不叠双描边）；手机对标 ChatGPT / Claude：全宽、无框。 */
const BUBBLE_CLASS =
  'w-fit max-w-full whitespace-pre-wrap rounded-2xl rounded-tl-md bg-card px-4 py-2.5 text-md leading-reading text-foreground shadow-ring max-md:w-full max-md:max-w-full max-md:rounded-none max-md:bg-transparent max-md:p-0 max-md:shadow-none dark:max-md:bg-transparent'

/**
 * 她在聊天时的回复：一行一个气泡，字按词由糊变清地写进去（`useStreamText`）。
 * 还没写完整的标记（图、表情包、`*动作*`、`<thought>`）先扣着，⛔ 露出半截符号。翻历史整段直接摆出。
 */
export function StudioOperatorChatBubbles({
  text,
  streaming,
  renderBubble = (bubble) => bubble,
}: {
  text: string
  streaming: boolean
  /** 一行气泡里的字怎么画 —— 正文那一格借它把 `图_N` 换成缩略图（与非聊天正文同一条规则）。 */
  renderBubble?: (bubble: string) => ReactNode
}) {
  const clean = streaming
    ? text
        .replace(/<thought>(?:(?!<\/thought>)[\s\S])*$/, '')
        .replace(
          /(?:!\[[^\n]*|\[[^\]\n]*|[（(][\u3040-\u30ff\u3400-\u9fff、，…]{0,8}|<\w*)$/u,
          '',
        )
    : text
  const incompleteAction =
    streaming && (clean.split('\n').at(-1)?.split('*').length ?? 1) % 2 === 0
  const source = chatBubbles(
    incompleteAction ? clean.slice(0, clean.lastIndexOf('*')) : clean,
  ).join('\n')
  const { root, visible, frame, writing } = useStreamText(
    source,
    streaming,
    true,
  )
  const bubbles = visible.split('\n')
  let offset = 0
  return (
    <div
      ref={root}
      aria-busy={writing}
      data-writing={writing || undefined}
      data-testid="operator-chat-bubbles"
      className="flex min-w-0 flex-col items-start gap-2 max-md:gap-3"
    >
      {bubbles.map((bubble, index) => {
        const start = offset
        offset += bubble.length + 1
        if (
          !bubble.trim() ||
          (writing && bubble.startsWith('![') && !bubble.endsWith(')'))
        )
          return null
        const sticker = stickerUrlOf(bubble)
        // 她发的表情包（4d，owner 10-29 定 A）：不套气泡，就一张图，弹一下出现。
        return sticker ? (
          <Image
            key={index}
            src={sticker}
            alt=""
            width={STICKER_SIZE_PX}
            height={STICKER_SIZE_PX}
            unoptimized
            data-testid="operator-chat-sticker"
            className={cn(
              'size-30 object-contain',
              writing && 'operator-chat-sticker-in',
            )}
          />
        ) : (
          <p
            key={index}
            data-testid="operator-chat-bubble"
            className={BUBBLE_CLASS}
          >
            {streamRun(renderBubble(bubble), start, frame)}
          </p>
        )
      })}
    </div>
  )
}

/**
 * 她卡上的开场白（11-18 真机：拆成 7 个小气泡读着碎）：开场白是卡作者写的一整段叙事，整块一个气泡，
 * 一行一段、段间留行距；`*动作*` 去掉星号用次要色（⛔ 斜体：中文斜体是假斜体），台词正常色。
 * ⚠ 只给开场白用：她平时的回复照旧一行一个气泡、动作藏掉（`StudioOperatorChatBubbles`）。
 */
export function StudioOperatorGreetingText({
  text,
  foldable = false,
}: {
  text: string
  /**
   * 你已经开口了（它进了线程）：长开场白收成三行 +「展开全文」（11-18 owner：每个新对话顶上
   * 一大段剧情占掉半屏）。没开口前摆在空态位置上的那份不收（`false`）。
   */
  foldable?: boolean
}) {
  const t = useTranslations('StudioOperator')
  const [expanded, setExpanded] = useState(false)
  const paragraphs = greetingParagraphs(text)
  const long =
    paragraphs.length > GREETING_FOLD.paragraphs ||
    text.length > GREETING_FOLD.chars
  const folded = foldable && long && !expanded
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <GreetingBody paragraphs={paragraphs} folded={folded} />
      {foldable && long ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="operator-greeting-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t('message.collapse') : t('message.expand')}
          <ChevronDown
            aria-hidden
            className={cn(
              'transition-transform duration-fast ease-standard motion-reduce:transition-none',
              expanded && 'rotate-180',
            )}
          />
        </Button>
      ) : null}
    </div>
  )
}

/** 收起时留几行、多长才收（段数或字数过一条就收）。 */
const GREETING_FOLD = { paragraphs: 3, chars: 160 } as const

function GreetingBody({
  paragraphs,
  folded,
}: {
  paragraphs: ReturnType<typeof greetingParagraphs>
  folded: boolean
}) {
  return (
    <div
      data-testid="operator-greeting-text"
      {...{ [OPERATOR_OPENING_ATTR]: '' }}
      {...(folded ? { 'data-folded': 'true' } : {})}
      className={BUBBLE_CLASS}
    >
      {/* 收起 = 整块按三行截断（`line-clamp` 跨段落数行），⛔ 拆掉段落：读屏与「展开」后是同一份。
          ⚠ 截断挂在**没有内边距的里层**（11-19 真机）：挂在气泡本身上时 `overflow:hidden` 只裁到
          内边距外沿，第 4 行的上半截落在底部 `py-2` 里露出来，像渲染错了。 */}
      <div
        data-testid="operator-greeting-clamp"
        className={folded ? 'line-clamp-3' : 'flex flex-col gap-3'}
      >
        {paragraphs.map((runs, index) => (
          <p key={index} data-testid="operator-greeting-paragraph">
            {runs.map((run, at) => (
              <span
                key={at}
                {...(run.action
                  ? {
                      'data-testid': 'operator-greeting-action',
                      className: 'text-muted-foreground',
                    }
                  : {})}
              >
                {at > 0 ? ' ' : ''}
                {run.text}
              </span>
            ))}
          </p>
        ))}
      </div>
    </div>
  )
}
