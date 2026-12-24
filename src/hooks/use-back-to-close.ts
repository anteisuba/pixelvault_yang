'use client'

import { useEffect, useRef } from 'react'

import { pushOverlayLayer } from '@/lib/overlay-history'

/**
 * 返回（浏览器后退 / 安卓返回键 / iPhone 左边缘右滑）= **先关最上面那层浮层**（手机操作
 * 习惯第 3 条，owner 2026-10-15；电脑也一样，owner 2026-12-25）：大图、底部抽屉、长得像
 * 一页的详情开着时往历史里压一层，返回就把这一层弹掉、关最上面那一个；⛔ 直接离开整页。
 *
 * - 叠着开（看大图里再拉出抽屉）各压各的一层，返回一次只关最上面那个。
 * - 用 UI 关掉时把自己那一层**吃回来**，否则开关几次后要按好几下返回才离得开页面；
 *   吃回来那一下 popstate 不再关别的层（记账见 `overlay-history`）。
 * - 从浮层里换页（点链接，或 `@/i18n/navigation` 的 `router.push`）：先放掉所有层，
 *   ⛔ 吃回来（见 `releaseOverlayLayers`）。
 * - 设置、确认这类小弹窗不挂：它们不像一页，Esc 与 × 就够。
 */
export function useBackToClose(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    if (!open) return
    return pushOverlayLayer(() => closeRef.current())
  }, [open])
}
