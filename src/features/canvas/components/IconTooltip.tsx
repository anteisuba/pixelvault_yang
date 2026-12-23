'use client'

import type { ReactElement } from 'react'

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

/**
 * 图标键的悬停标签（node-canvas-v2 §1 第 12 条：立刻出）。只写按钮叫什么；
 * ⛔ 不用原生 `title` —— 那要等一秒多，还会和这一颗叠成两个。
 */
export function IconTooltip({
  label,
  side = 'top',
  children,
}: {
  readonly label: string
  readonly side?: 'top' | 'right' | 'bottom' | 'left'
  /** 那一颗按钮本身（要能收 ref 与透传 props）。 */
  readonly children: ReactElement
}) {
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
