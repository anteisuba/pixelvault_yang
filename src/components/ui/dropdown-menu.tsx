'use client'

import * as React from 'react'
import { CheckIcon, ChevronRightIcon, CircleIcon } from '@/components/icons'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'

import { isTouchPrimary } from '@/lib/touch'
import { cn } from '@/lib/utils'

/**
 * 菜单浮层的两档动效。⛔ 别在调用方用 className 去覆盖 —— tw-animate 的
 * 那些类不在 tailwind-merge 的组里，覆盖不掉，只会两套变量一起生效。
 *
 * - `zoom`：缩放 95 → 100 + 按侧滑入 8px；开 `duration-base` + `ease-standard`，
 *   关降一档 `duration-fast` + `ease-in`（与 popover / select / dialog 同一套）。
 * - `grow`：从触发器那一行**长出来**（owner 2026-10-08 侧栏原型 v1 账号菜单）。
 *   开：靠触发器那条边不动，另一条边走 `--spring-slot` 弹簧推出去（clip-path）+
 *   由糊变清；关：反着收回、`duration-fast`。往哪边长看 Radix 的 `data-side`
 *   （侧栏展开 = 往上、收起 = 往右、手机顶栏 = 往下），keyframes 在 globals.css
 *   `[data-menu-motion='grow']`。⛔ 不缩放 —— 菜单是那一行的延伸，缩放会把它读成
 *   一个独立弹窗。
 */
const DROPDOWN_MENU_MOTION = {
  zoom: 'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 duration-base ease-standard data-[state=closed]:duration-fast data-[state=closed]:ease-in',
  grow: 'data-[state=open]:animate-menu-grow data-[state=closed]:animate-menu-shrink motion-reduce:animate-none',
} as const

export type DropdownMenuMotion = keyof typeof DROPDOWN_MENU_MOTION

function DropdownMenu({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return (
    <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
  )
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
    />
  )
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  collisionPadding = 12,
  motionPreset = 'zoom',
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  motionPreset?: DropdownMenuMotion
}) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        data-menu-motion={motionPreset}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (!event.defaultPrevented && isTouchPrimary()) {
            event.preventDefault()
          }
        }}
        className={cn(
          'scrollbar-none z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-12 bg-popover p-1.5 text-popover-foreground shadow-pop max-md:min-w-48 max-md:rounded-2xl max-md:bg-card/95 max-md:backdrop-blur-xl max-md:ring-1 max-md:ring-foreground/8 dark:max-md:bg-popover/95 dark:max-md:ring-foreground/12',
          DROPDOWN_MENU_MOTION[motionPreset],
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return (
    <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
  )
}

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
  variant?: 'default' | 'destructive'
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "relative flex h-8 shrink-0 coarse:h-11 max-md:h-11 max-md:rounded-xl max-md:px-3 max-md:text-md cursor-default items-center gap-2.5 rounded-md px-2.5 text-2sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[inset]:pl-8 data-[variant=destructive]:text-status-risk data-[variant=destructive]:focus:bg-status-risk-surface data-[variant=destructive]:focus:text-status-risk [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-ink-2 data-[variant=destructive]:*:[svg]:text-status-risk!",
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(
        "relative flex h-8 coarse:h-11 max-md:h-11 max-md:rounded-xl max-md:text-md cursor-default items-center gap-2.5 rounded-md pr-2.5 pl-8 text-2sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  )
}

function DropdownMenuRadioItem({
  className,
  children,
  indicator = 'dot',
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  /**
   * `dot` = shadcn 原样（左侧圆点）；`check-end` = 行尾一个对勾 —— 行首要放缩略图 /
   * 头像时用它，⛔ 别让圆点和头像挤在同一格。
   */
  indicator?: 'dot' | 'check-end'
}) {
  const checkEnd = indicator === 'check-end'
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        "relative flex h-8 coarse:h-11 max-md:h-11 max-md:rounded-xl max-md:text-md cursor-default items-center gap-2.5 rounded-md pr-2.5 pl-8 text-2sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        checkEnd && 'pl-2.5',
        className,
      )}
      {...props}
    >
      {checkEnd ? null : (
        <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
          <DropdownMenuPrimitive.ItemIndicator>
            <CircleIcon weight="fill" className="size-2" />
          </DropdownMenuPrimitive.ItemIndicator>
        </span>
      )}
      {children}
      {checkEnd ? (
        <DropdownMenuPrimitive.ItemIndicator className="ml-auto flex items-center">
          <CheckIcon className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      ) : null}
    </DropdownMenuPrimitive.RadioItem>
  )
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        'px-2.5 py-1.5 text-2xs text-muted-foreground data-[inset]:pl-8',
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn('-mx-1.5 my-1.5 h-px bg-border', className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        'ml-auto font-mono text-2xs text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuSub({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex h-8 coarse:h-11 max-md:h-11 max-md:rounded-xl max-md:px-3 max-md:text-md cursor-default items-center gap-2.5 rounded-md px-2.5 text-2sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[inset]:pl-8 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-ink-2",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  motionPreset = 'zoom',
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & {
  motionPreset?: DropdownMenuMotion
}) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      data-menu-motion={motionPreset}
      className={cn(
        'z-50 min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-12 bg-popover p-1.5 text-popover-foreground shadow-pop',
        DROPDOWN_MENU_MOTION[motionPreset],
        className,
      )}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
