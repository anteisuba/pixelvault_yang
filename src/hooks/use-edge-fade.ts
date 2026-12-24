'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'

/**
 * 右缘渐隐（24）。Tailwind 自带的 mask 工具类：`mask-l-*` 的渐变是「从右往左」，
 * 右缘透明 → 24 处全显。
 */
const EDGE_FADE_CLASS = 'mask-l-from-transparent mask-l-to-black mask-l-to-6'

/**
 * 横滚一行的右缘渐隐：真放不下、且没滚到头时给出那几个类名，⛔ 右缘露出被裁的半颗药丸。
 * 库工具行、各台手机输入卡的按键行（`StudioMobileChipRow`）、LoRA 药丸行同一份。
 * 那一行可能换一个节点（手机 / 桌面换位置），每次渲染后看一眼节点换没换，换了重新盯。
 */
export function useEdgeFade(
  ref: RefObject<HTMLElement | null>,
): string | undefined {
  const [fade, setFade] = useState(false)
  const watched = useRef<{ el: HTMLElement; stop: () => void } | null>(null)
  useEffect(() => {
    const el = ref.current
    if (watched.current?.el === el) return
    watched.current?.stop()
    watched.current = null
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () =>
      setFade(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    const sizes = new ResizeObserver(update)
    const watch = () => {
      sizes.disconnect()
      sizes.observe(el)
      for (const child of el.children) sizes.observe(child)
      update()
    }
    // 药丸晚到（LoRA 的筛选）/ 换一批：重新盯一遍每一颗的宽。
    const children = new MutationObserver(watch)
    children.observe(el, { childList: true })
    el.addEventListener('scroll', update, { passive: true })
    watch()
    watched.current = {
      el,
      stop: () => {
        el.removeEventListener('scroll', update)
        sizes.disconnect()
        children.disconnect()
      },
    }
  })
  useEffect(
    () => () => {
      watched.current?.stop()
      watched.current = null
    },
    [],
  )
  return fade ? EDGE_FADE_CLASS : undefined
}
