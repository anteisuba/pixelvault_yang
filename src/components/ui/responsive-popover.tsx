'use client'

import * as React from 'react'

import { useIsMobile } from '@/hooks/use-mobile'
import { isTouchPrimary } from '@/lib/touch'
import { cn } from '@/lib/utils'
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

/**
 * ResponsivePopover — anchored Popover for fine pointers, vaul Drawer (bottom
 * sheet) for touch-primary compact viewports.
 *
 * 统一披露原语（docs/references/frontend.md §覆层行为矩阵）：工具栏 chip 与
 * 快速配置面板一律用它——不要手写 Popover/Drawer 分支，也不要在手机上裸用
 * Popover（窄视口会裁切）。表单、多步流程、可浏览的库用 ResponsiveDialog。
 *
 * API 差异说明：
 * - `label` 必填：触屏紧凑态渲染为视觉隐藏的 DrawerTitle（Radix a11y 要求），
 *   桌面端作为 PopoverContent 的 aria-label。
 * - `className` 只作用于桌面 Popover（宽度类在全宽抽屉上无意义）；移动端
 *   内容容器样式用 `mobileClassName`。
 * - align/side/sideOffset 等锚定 props 在触屏 Drawer 路径被忽略。
 *
 * 手机输入栏例外（iOS 稿 owner 2026-10-16）：包在 `ResponsivePopoverPhoneCard`
 * 里的 chip，手机上也从按钮正上方弹白色小卡片（同电脑版），⛔ 不再底部升起。
 * 卡片宽高被 Radix 量出的可用空间封顶，放不下就卡内滚。
 *
 * Hydration 说明与 ResponsiveDialog 相同：useIsMobile() 服务端为 false，浮层
 * 由用户交互打开，水合时必然处于关闭态，原语切换不可见。不要传 defaultOpen。
 */

const ResponsivePopoverContext = React.createContext<{
  useDrawer: boolean
  /** 窄视口上按锚定卡片弹（`ResponsivePopoverPhoneCard` 圈内）。 */
  compactCard: boolean
}>({
  useDrawer: false,
  compactCard: false,
})

const ResponsivePopoverPhoneCardContext = React.createContext(false)

/** 圈内的 `ResponsivePopover` 在手机上也弹锚定小卡片（输入栏的模型 / 参数 / ＋）。 */
function ResponsivePopoverPhoneCard({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <ResponsivePopoverPhoneCardContext.Provider value>
      {children}
    </ResponsivePopoverPhoneCardContext.Provider>
  )
}

/** 卡片离屏幕边留的空（窄视口）。 */
const COMPACT_CARD_COLLISION_PADDING = 12

function ResponsivePopover({
  children,
  ...props
}: React.ComponentProps<typeof Popover>) {
  const isMobile = useIsMobile()
  const phoneCard = React.useContext(ResponsivePopoverPhoneCardContext)
  // Width decides the compact layout, but input capability decides whether a
  // disclosure should become modal. A narrow desktop window still has a fine
  // pointer and must keep the anchored trigger interactive so clicking it a
  // second time can close the surface. Touch-primary compact viewports use the
  // bottom drawer as before.
  const useDrawer = isMobile && isTouchPrimary() && !phoneCard
  const compactCard = isMobile && phoneCard
  const Component = useDrawer ? Drawer : Popover
  return (
    <ResponsivePopoverContext.Provider value={{ useDrawer, compactCard }}>
      <Component {...props}>{children}</Component>
    </ResponsivePopoverContext.Provider>
  )
}

function ResponsivePopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverTrigger>) {
  const { useDrawer } = React.useContext(ResponsivePopoverContext)
  const Component = useDrawer ? DrawerTrigger : PopoverTrigger
  return <Component {...props} />
}

/**
 * 锚点不是触发键时用（语气菜单让开整张输入卡）；底部抽屉不认锚点，什么都不画。
 * ⚠ 要写在 `ResponsivePopoverTrigger` **后面**：Radix 认最后登记的那个锚点，写在前面时
 * 最后登记的是触发键的旧节点（随后就被换掉），浮层会跑到屏幕左上角。
 */
function ResponsivePopoverAnchor(
  props: React.ComponentProps<typeof PopoverAnchor>,
) {
  const { useDrawer } = React.useContext(ResponsivePopoverContext)
  return useDrawer ? null : <PopoverAnchor {...props} />
}

interface ResponsivePopoverContentProps extends React.ComponentProps<
  typeof PopoverContent
> {
  /** 浮层的可访问名称：移动端为隐藏 DrawerTitle，桌面端为 aria-label。 */
  label: string
  /** 移动端抽屉内容容器的样式（className 只作用于桌面 Popover）。 */
  mobileClassName?: string
}

function ResponsivePopoverContent({
  label,
  className,
  mobileClassName,
  children,
  style,
  collisionPadding,
  ...props
}: ResponsivePopoverContentProps) {
  const { useDrawer, compactCard } = React.useContext(ResponsivePopoverContext)
  if (useDrawer) {
    return (
      <DrawerContent
        style={{
          maxHeight:
            'min(85svh, calc(100svh - var(--keyboard-inset, 0px) - 0.75rem))',
          ...style,
          // 底部抽屉恒满宽：调用方给锚定弹层的宽（参数 300 / 勾图 360…）⛔ 不带进来，
          // 否则抽屉靠左缩成一截、右边露一条。
          width: undefined,
        }}
      >
        <DrawerTitle className="sr-only">{label}</DrawerTitle>
        <div
          className={cn('flex-1 overflow-y-auto px-4 pt-2', mobileClassName)}
          style={{
            paddingBottom: 'max(var(--keyboard-safe-area-bottom, 0px), 1rem)',
          }}
        >
          {children}
        </div>
      </DrawerContent>
    )
  }
  return (
    <PopoverContent
      aria-label={label}
      className={cn(
        className,
        compactCard &&
          'max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain',
      )}
      collisionPadding={
        collisionPadding ??
        (compactCard ? COMPACT_CARD_COLLISION_PADDING : undefined)
      }
      style={style}
      {...props}
    >
      {children}
    </PopoverContent>
  )
}

export {
  ResponsivePopover,
  ResponsivePopoverAnchor,
  ResponsivePopoverPhoneCard,
  ResponsivePopoverTrigger,
  ResponsivePopoverContent,
}
