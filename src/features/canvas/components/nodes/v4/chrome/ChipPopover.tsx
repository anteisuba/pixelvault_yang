'use client'

/**
 * 贴 chip 出现的**参数弹层**容器（spec §1.5，画板 `PromptBar.dc.html` 的 `.pop`）。
 *
 * 只是容器：白面（`bg-popover`）+ `shadow-pop` + 12px 圆角，右对齐贴在
 * chip 上，Esc / 点外关闭。**内容由调用方传**——画面 / 模型 / 音色 / 视频参数
 * 四种弹层长得不一样，⛔ 不在这里 switch 出四个变体。分段控件用
 * `LiquidSegmented`（ui-spec §9「切换条」），⛔ 不拿一排 chip 冒充单选。
 *
 * 底座是 `ResponsivePopover`：细指针锚定弹层、触屏紧凑态自动换成底部 vaul 抽屉
 * （ui-defaults §6「锚定 Popover → 触屏紧凑态抽屉」）。⛔ 不在这里手写第二条
 * 手机分支 —— S12 的手机端参数 chip 走的就是这一条。
 */

import type { ReactNode } from 'react'

import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { useStudioChipPopoverMotion } from '@/components/business/studio-shared/primitives/tool-surface'
import { cn } from '@/lib/utils'

import { IconTooltip } from '../../../IconTooltip'

export interface ChipPopoverProps {
  readonly open?: boolean
  readonly onOpenChange?: (open: boolean) => void
  /** chip 本身——弹层贴着它出现。必须是能接 ref 的单个元素。 */
  readonly trigger: ReactNode
  /** 图标 chip 的悬停标签（写键名）；带字的 chip ⛔ 给。 */
  readonly tooltip?: string
  readonly children: ReactNode
  /** 画板上的两档宽：参数 300 / 模型 320。 */
  readonly width?: number
  readonly ariaLabel: string
  readonly className?: string
}

export function ChipPopover({
  open,
  onOpenChange,
  trigger,
  tooltip,
  children,
  width,
  ariaLabel,
  className,
}: ChipPopoverProps) {
  // 从 chip 放大（画布圈了 `StudioChipZoomProvider`；§1 第 12 条）。
  const zoom = useStudioChipPopoverMotion({
    side: 'bottom',
    align: 'end',
    sideOffset: 8,
  })
  const chip = (
    <ResponsivePopoverTrigger asChild>{trigger}</ResponsivePopoverTrigger>
  )
  return (
    <ResponsivePopover open={open} onOpenChange={onOpenChange}>
      {tooltip ? <IconTooltip label={tooltip}>{chip}</IconTooltip> : chip}
      <ResponsivePopoverContent
        align="end"
        sideOffset={8}
        label={ariaLabel}
        data-node-chrome="chip-popover"
        // 弹层才配 vibrancy；卡面不透明（node/CLAUDE.md 禁改第 6 条）。
        className={cn(
          'nodrag nopan nowheel w-auto rounded-12 p-3 shadow-pop',
          zoom.className,
          className,
        )}
        style={
          width === undefined && !zoom.style
            ? undefined
            : { ...zoom.style, ...(width === undefined ? {} : { width }) }
        }
      >
        {children}
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
