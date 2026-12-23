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

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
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
        <TooltipTrigger
          asChild
          // 菜单关上时焦点会回到这颗键：鼠标点的那一次不出提示，键盘走到才出。
          onFocus={(event) => {
            if (!event.currentTarget.matches(':focus-visible'))
              event.preventDefault()
          }}
        >
          {children}
        </TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { IconTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
