'use client'

import type { ComponentProps, ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/tooltip'

/**
 * 标签 / LoRA 两台输入卡的底栏（两台同一条）：左 = 模型，右 = 生成键，键左边一句灰字
 * —— 这一枪的额度 / 价格，或者还差什么。没选模型时那句话空着，底栏只剩两颗键。
 */
export function StudioBenchFoot({
  model,
  note,
  action,
}: {
  model: ReactNode
  note?: ReactNode
  action: ReactNode
}) {
  return (
    <div
      data-testid="studio-bench-foot"
      className="flex h-13 shrink-0 items-center gap-2 border-t border-border pr-3.5 pl-2"
    >
      <div className="min-w-0 max-w-1/2 shrink-0">{model}</div>
      <div
        aria-live="polite"
        className="line-clamp-2 min-w-0 flex-1 text-right text-2xs text-muted-foreground"
      >
        {note}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{action}</div>
    </div>
  )
}

/** 底栏上面那一行工具：左边一排图标键，右边规格 · 参数。 */
export const STUDIO_BENCH_TOOL_ROW_CLASS =
  'flex shrink-0 items-center justify-between gap-1.5 px-3 pt-1 pb-2'

/** 工具行里的一颗图标键：名字在提示里，开着 / 按下时垫一块灰。 */
export function StudioBenchToolKey({
  label,
  active = false,
  count = 0,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'aria-label'> & {
  label: string
  active?: boolean
  /** 图标后面跟一个数（启用了几块积木）；0 = 不写。 */
  count?: number
}) {
  return (
    <IconTooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        size={count > 0 ? 'sm' : 'icon-sm'}
        aria-label={count > 0 ? `${label} · ${count}` : label}
        className={cn(
          count > 0 && 'px-2.5 text-foreground has-[>svg]:px-2.5',
          active && 'bg-fill-strong text-foreground',
          className,
        )}
        {...props}
      >
        {children}
        {count > 0 ? <span className="tabular-nums">{count}</span> : null}
      </Button>
    </IconTooltip>
  )
}
