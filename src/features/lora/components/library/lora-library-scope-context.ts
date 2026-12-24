'use client'

import { createContext, useContext, type ReactNode } from 'react'

/**
 * 库整页放进各格的几样（由 `LoraLibraryOverlayView` 给）：`leading` = 手机抽屉键（第一行最左）；
 * `scope` = 分组药丸（「全部 LoRA · 收藏 · 自训 · 角色」）；`note` = 「选给 LoRA 台」那一小句
 * （摆排序前）；`frameClass` = 手机的页边距 —— 给在各格自己身上，⛔ 给在外层：详情是各格里
 * 铺满的一页，外层留边会露出下面那排键。
 * 挑选框不给 —— 那边分组在左栏。`oneRow` = 台里拉起来的面板在手机上工具行只占一行
 *（`LibraryToolbar.oneRow`），`scope` 那时是一排页签。
 */
interface LoraLibraryScope {
  scope: ReactNode
  note: ReactNode
  leading?: ReactNode
  frameClass?: string
  oneRow?: boolean
}

const LoraLibraryScopeContext = createContext<LoraLibraryScope>({
  scope: null,
  note: null,
})

export const LoraLibraryScopeProvider = LoraLibraryScopeContext.Provider

export function useLoraLibraryScope(): LoraLibraryScope {
  return useContext(LoraLibraryScopeContext)
}
