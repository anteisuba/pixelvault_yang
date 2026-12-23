'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'

import { LIQUID_SPRING } from '@/constants/motion'
import { BlurSwap } from '@/components/ui/blur-swap'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'

/** 提示词收着时露 6 行（`leading-5` = 20px 一行）。 */
const PROMPT_COLLAPSED_HEIGHT = 120

interface ViewerPromptLabels {
  title: string
  copy: string
  expand: string
  collapse: string
}

/**
 * 就地查看器右栏的提示词（素材页 · 画廊共用）：等宽，折到 6 行；「展开全部 /
 * 收起」高度走弹簧；复制是全站那一颗图标键（点了变勾）。换一张时调用方按 id 换 key。
 */
export function ViewerPrompt({
  text,
  labels,
}: {
  text: string
  labels: ViewerPromptLabels
}) {
  const reducedMotion = useReducedMotion()
  const textRef = useRef<HTMLParagraphElement>(null)
  const [fullHeight, setFullHeight] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  // 只有点「展开 / 收起」才走弹簧；量出来的高度（首帧、窗口变宽）瞬间落位。
  const [userToggled, setUserToggled] = useState(false)

  useLayoutEffect(() => {
    const node = textRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      setFullHeight(node.offsetHeight)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const overflowing =
    fullHeight !== null && fullHeight > PROMPT_COLLAPSED_HEIGHT + 1
  const target =
    fullHeight === null
      ? PROMPT_COLLAPSED_HEIGHT
      : expanded
        ? fullHeight
        : Math.min(fullHeight, PROMPT_COLLAPSED_HEIGHT)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h5 className="text-2xs font-semibold text-muted-foreground">
          {labels.title}
        </h5>
        {/* 键 32、这一行仍按 24 排（上下各收 4），⛔ 把标题行撑高。 */}
        <CopyButton
          text={text}
          label={labels.copy}
          variant="ghost"
          className="-my-1 ml-auto"
        />
      </div>
      <div className="rounded-lg bg-muted px-2.5 py-2 ring-1 ring-inset ring-border/60">
        {/* 量出来之前按收着的高度摆；⛔ 从整段高度弹下来一次。 */}
        <motion.div
          initial={false}
          animate={{ height: target }}
          transition={
            reducedMotion || !userToggled
              ? { duration: 0 }
              : expanded
                ? LIQUID_SPRING.unfold
                : LIQUID_SPRING.retract
          }
          className="overflow-hidden"
        >
          <p
            ref={textRef}
            className="whitespace-pre-wrap break-words font-mono text-2sm leading-5 text-foreground"
          >
            {text}
          </p>
        </motion.div>
      </div>
      {overflowing ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          onClick={() => {
            setUserToggled(true)
            setExpanded((value) => !value)
          }}
          aria-expanded={expanded}
          className="h-auto self-start px-0 text-muted-foreground hover:text-foreground"
        >
          <BlurSwap swapKey={expanded ? 'collapse' : 'expand'}>
            {expanded ? labels.collapse : labels.expand}
          </BlurSwap>
        </Button>
      ) : null}
    </div>
  )
}
