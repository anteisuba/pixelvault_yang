'use client'

import { useEffect, useRef, type RefObject } from 'react'

/** 还开着、该先吃 Esc 的那几种层：对话框 / Radix 弹层与菜单 / vaul 抽屉。 */
const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-radix-popper-content-wrapper]',
  '[data-vaul-drawer]',
].join(',')

/**
 * 舞台面板的 Esc（台上换出来的每一块同一条：模板 · 角色 · 查资料 · 收藏 · 积木 · 构图 ·
 * 挂 LoRA · 出过的图 · 改图）。
 *
 * ⚠ 挂在 window 上，⛔ 挂在面板的 `onKeyDown` 上：焦点还留在打开它的那颗键、或点过面板
 *   空白处掉到 body 时，面板收不到按键。
 * 让位：已经被别的层处理掉的、面板外面还开着弹层的、光标在面板外的输入框里的，都不收。
 */
export function useStagePanelEscape(
  onClose: () => void,
  {
    panelRef,
    enabled = true,
  }: { panelRef?: RefObject<HTMLElement | null>; enabled?: boolean } = {},
) {
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented)
        return
      const panel = panelRef?.current
      const { target } = event
      if (
        target instanceof HTMLElement &&
        !panel?.contains(target) &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target.isContentEditable)
      )
        return
      const overlays = document.querySelectorAll(OPEN_OVERLAY_SELECTOR)
      if ([...overlays].some((layer) => !panel?.contains(layer))) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, onClose, panelRef])
}

/** 打开时焦点落到标题（给读屏一个落点），收起时还给打开它的那颗键。 */
export function useStagePanelHeading({
  panelRef,
  enabled = true,
}: {
  /** 收起后还挂着（只是藏起来）的面板才要给：焦点留在它里面也算没人接手。 */
  panelRef?: RefObject<HTMLElement | null>
  enabled?: boolean
} = {}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!enabled) return
    const trigger = document.activeElement
    const panel = panelRef?.current
    headingRef.current?.focus({ preventScroll: true })
    return () => {
      // 收起那一拍里她已经点进别处了，就 ⛔ 把焦点抢回来。
      const focused = document.activeElement
      if (focused && focused !== document.body && !panel?.contains(focused))
        return
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
    }
  }, [enabled, panelRef])
  return headingRef
}
