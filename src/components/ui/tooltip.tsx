'use client'

import * as React from 'react'
import { Tooltip as TooltipPrimitive } from 'radix-ui'

import { cn } from '@/lib/utils'

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

/** 把焦点「走」到一颗键上的那几个键。 */
const FOCUS_MOVE_KEYS: readonly string[] = [
  'Tab',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]

let lastKey = ''
if (typeof document !== 'undefined') {
  document.addEventListener(
    'keydown',
    (event) => {
      lastKey = event.key
    },
    true,
  )
}

/**
 * 菜单、弹窗关上时焦点会回到打开它的那颗键：那一次 ⛔ 出提示，键盘自己走到才出。
 * ⚠ 只看 `:focus-visible` 不够 —— 用 Esc / 回车关上的，浏览器也算键盘聚焦。
 */
function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onFocus={(event) => {
        onFocus?.(event)
        if (
          !FOCUS_MOVE_KEYS.includes(lastKey) ||
          !event.currentTarget.matches(':focus-visible')
        )
          event.preventDefault()
      }}
      {...props}
    />
  )
}

/**
 * 提示（ui-spec.md §9「提示」）：一悬停就出；素档 `primary` 底 `on-primary` 字，
 * 暗房 `float` 底正文字 + `pop`（⛔ 米白一大块）。28 高、圆角 8、`small` 字，没有小尖角。
 * 只写按钮叫什么，⛔ 一句话说明。
 */
function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          'z-50 inline-flex h-7 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in items-center gap-1.5 rounded-md bg-primary px-2.5 text-2xs whitespace-nowrap text-primary-foreground fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-base ease-standard data-[state=closed]:duration-fast data-[state=closed]:ease-in dark:bg-popover dark:text-foreground dark:shadow-pop',
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

/**
 * 图标键的提示：包住那颗键就行，只写按钮叫什么，⛔ 原生 `title`（要等一秒多）。
 */
function IconTooltip({
  label,
  side = 'top',
  children,
}: {
  label: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  /** 那颗键本身（要能收 ref 与透传 props）。 */
  children: React.ReactElement
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { IconTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
