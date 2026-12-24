'use client'

import type { AppLocale } from '@/i18n/routing'

import {
  PromptLibraryDesk,
  type PromptTemplateListItem,
} from './PromptLibraryDesk'
import type { PromptTemplateCreateInitialValues } from './PromptTemplateCreatePanel'

interface PromptLibraryShellProps {
  locale: AppLocale
  recipes: PromptTemplateListItem[]
  createInitialOpen?: boolean
  createInitialValues?: PromptTemplateCreateInitialValues
}

/**
 * 提示词库：手机和桌面同一副库骨架（`PromptLibraryDesk`）：一行工具行（分组药丸「全部提示词 / 收藏」· 切换条 ……… 搜索 · 排序），
 * 和画廊 / 素材长得一样。手机的页边距留给里面那一层：详情要铺到屏幕边。
 */
export function PromptLibraryShell(props: PromptLibraryShellProps) {
  return (
    <main className="flex h-page flex-col bg-background text-foreground md:px-5.5 md:pt-4">
      <PromptLibraryDesk {...props} />
    </main>
  )
}
