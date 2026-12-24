'use client'

import { studioShellPullAnchorProps } from '@/constants/studio-shell'
import { useIsTablet } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { STUDIO_COMPOSER_CARD_CLASS } from './studio-composer-card'

/** 双栏台左边那张满高白卡（标签台与 LoRA 台同一副）；内距由卡里各行自己给。 */
export const STUDIO_BENCH_CARD_CLASS = cn(
  STUDIO_COMPOSER_CARD_CLASS,
  '@container/composer relative flex min-h-0 max-w-none flex-1 flex-col overflow-hidden p-0',
)

/** 卡里会滚的那一段：提示词吃掉剩余高度，内容比卡高时在这里滚，工具行与底行一直看得见。 */
export const STUDIO_BENCH_CARD_BODY_CLASS =
  'studio-subtle-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-4.5 pt-4.5 pb-1.5'

interface StudioBenchColumnsProps {
  /** 台顶那一行里的东西（LoRA 台「出过的图」）。 */
  top?: React.ReactNode
  /** 那一行里有东西：助手开着也留着这一行；没有就只在对话收起、她的头像落在这里时才有。 */
  topFilled?: boolean
  card: React.ReactNode
  stage: React.ReactNode
}

/**
 * 标签台与 LoRA 台共用的双栏（owner 2026-12-24）：左边同一个位置、同一个宽、满高的一张卡，
 * 右边是结果。放不下两栏时图在上、卡在下。
 *
 * ⚠ 外层挂 `@container/bench`、内层 `.studio-bench-columns`（src/styles/studio.css）才吃得到
 *   容器查询 —— 查询不匹配自身，⛔ 合成一层。
 * ⚠ 宽窄两种摆法只换 CSS：树一变结果区就重挂，手上正在跑的那一批就没了。
 */
export function StudioBenchColumns({
  top,
  topFilled = false,
  card,
  stage,
}: StudioBenchColumnsProps) {
  // 「拉」的那一段台按整宽排：≥1024 放得下两栏、卡靠左；平板整宽也只有一栏、卡居中。
  const isTablet = useIsTablet()

  return (
    <div className="@container/bench flex min-h-0 flex-1 flex-col">
      <div className="studio-bench-columns min-h-0 flex-1">
        <div
          {...studioShellPullAnchorProps('start')}
          data-filled={topFilled || undefined}
          className="studio-bench-top"
        >
          {/* ⚠ 这一行恒在、恒 36 高：她的头像按它的位置落脚，⛔ 跟着外面那层的高度变。 */}
          <div data-bench-header className="flex h-9 items-center">
            {top}
          </div>
        </div>
        <div
          {...studioShellPullAnchorProps(isTablet ? 'center' : 'start')}
          className="studio-bench-card relative flex min-h-0 min-w-0 flex-col"
        >
          {card}
        </div>
        <div className="studio-bench-stage flex min-h-0 min-w-0 flex-col">
          {stage}
        </div>
      </div>
    </div>
  )
}
