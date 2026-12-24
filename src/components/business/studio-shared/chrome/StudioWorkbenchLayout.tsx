'use client'

import { memo, useRef } from 'react'

import { STUDIO_MOBILE_STAGE_CLASS } from '@/constants/studio-mobile'
import { useToastLift } from '@/hooks/use-toast-lift'
import { cn } from '@/lib/utils'
import {
  STUDIO_BENCH_CARD_CLASS,
  StudioBenchColumns,
} from './StudioBenchColumns'
import { STUDIO_COMPOSER_CARD_CLASS } from './studio-composer-card'

interface StudioWorkbenchLayoutProps {
  /**
   * 左侧常驻参数栏。**`null` = 这一屏没有参数栏**（移动端画布优先形态），
   * 那一列整个不进 DOM —— 不是 CSS 隐藏：`StudioPromptArea` 里那颗
   * `useStudioGenerateAction` 带着 `REQUEST_GENERATE` 的执行端副作用，
   * 与底部 composer 同时挂载会让一次请求发两遍。
   */
  params: React.ReactNode
  stage: React.ReactNode
  /**
   * 固定在视口底部的移动端 composer。非空时舞台按 composer 高度 + 键盘安全区
   * 留出底部内边距（`.studio-mobile-stage`，几何在 src/styles/studio.css）。
   */
  composer?: React.ReactNode
  /**
   * `columns` = 左卡 + 右结果区（标签台桌面，与 LoRA 台同一套 `StudioBenchColumns`）；
   * 手机没有左卡，只剩结果区 + 底部输入条。
   * `bottom` = 上面一整块结果舞台 + 底部一条输入框（owner 2026-09-26，图片
   * 自然语言台）：`params` 渲染进舞台下方那张卡，`header` 在舞台上方。
   */
  layout?: 'columns' | 'bottom'
  /**
   * `bottom` 布局浮在输入框卡正上方的东西（套用模板后的「已套用 · 撤销」）。
   * 挂在卡里、绝对定位到卡外，⛔ 不占输入框的高度。
   */
  composerOverlay?: React.ReactNode
  /**
   * `bottom` 布局输入框卡里那一层的额外类（撤销套用时内容淡回来）。
   * ⚠ 那一层恒在，⛔ 别按有没有类加减包裹 —— 树一变输入框就重挂、手上的字没了。
   */
  paramsClassName?: string
  /**
   * 整张输入卡的淡入 / 淡出类：进出改图时它和舞台同一拍换（`useStageSwap`）。
   */
  composerMotionClass?: string
  /**
   * `columns` 布局浮在舞台底部的东西（套用模板后的「已套用 · 撤销」—— 竖排参数栏
   * 没有底部输入框）。⚠ 舞台外面那一层包裹恒在，⛔ 别按有没有浮层加减：树一变结果区
   * 就重挂，手上正在跑的那一批就没了。
   */
  stageOverlay?: React.ReactNode
  /**
   * 输入区暂时不能动（「做同款 / 使用模板」到达、配方还在路上）：输入框卡 / 参数栏 /
   * 手机输入条整块 `inert` + `aria-busy` 并淡到 40%，免得在旧草稿上打字后被整份换掉。
   * ⚠ 只加属性与类，⛔ 换包裹（理由同 `paramsClassName`）。
   */
  busy?: boolean
}

/** `busy` 时输入区淡到 40%（与撤销套用时「从 40% 淡回来」同一档）。 */
const BUSY_CLASS = 'opacity-40 transition-opacity duration-base ease-standard'

/**
 * 工作台布局：图片 / 视频 / 标签台共用。栏位差异归 `StudioPromptArea` 与
 * `StudioTagsPromptArea`，这一层对模态无感知；助手也不在这里（它是壳的一列）。
 *
 * **参数回答「下一版长什么样」，动作回答「我现在要做什么」**：参数那张卡不放动作，
 * 每张图自己报状态（生成中 / 失败可单张重试），进度不另设读数。
 */
export const StudioWorkbenchLayout = memo(function StudioWorkbenchLayout({
  params,
  stage,
  composer,
  layout = 'columns',
  composerOverlay,
  paramsClassName,
  composerMotionClass,
  stageOverlay,
  busy = false,
}: StudioWorkbenchLayoutProps) {
  const busyProps = busy ? { inert: true, 'aria-busy': true } : {}
  // 底部黑条（全站 toast）浮在底部输入框 / 手机固定输入条之上（owner 2026-10-08）。
  const composerCardRef = useRef<HTMLDivElement>(null)
  const mobileComposerRef = useRef<HTMLDivElement>(null)
  useToastLift(composerCardRef, layout === 'bottom' && params != null)
  useToastLift(mobileComposerRef, composer != null)
  const mobileComposer =
    composer != null ? (
      <div ref={mobileComposerRef} className="contents" {...busyProps}>
        {composer}
      </div>
    ) : null
  if (layout === 'bottom') {
    return (
      // ⚠ 高度契约与横向那支同一条（`.studio-workbench-shell` 在桌面给显式高度，
      //   见下方长注释）：舞台 `flex-1 min-h-0` 吃掉剩余高度，输入框卡按内容高。
      <div className="studio-workbench-shell flex min-h-0 flex-1 flex-col gap-3 lg:flex-none">
        {/* 台顶那一行（ui-spec §1）：⛔ 切换条、⛔ 台标题 —— 空着，是对话收起时头像落脚的地方
            （`[data-bench-header]` 让位，与 LoRA / 配音 / 3D 台同一行）。
            ⚠ 定高 `h-9`、行距 `gap-3`：助手面板按这两个数对齐舞台顶边
            （`STUDIO_OPERATOR_WORKBENCH_COLUMN_ANCHOR`），改这里必须改那边。 */}
        <div data-bench-header className="flex h-9 shrink-0 items-center" />
        {/* 舞台直接落在白板上（ui-spec §1 板里不再套卡，与 LoRA 台同一副），⛔ `.workbench-card`。 */}
        {/* 舞台和输入框之间 28（ui-spec §5 疏密）：行距 12 + 这里 16。行距本身不动，助手锚点按它对齐舞台顶边。 */}
        <div className="studio-workbench-stage studio-scroll-area relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto lg:mb-4">
          {stage}
        </div>
        {params ? (
          // `@container/composer`：工具行左组 chip 按这张卡的宽度收成图标
          // （`StudioChipClasses.compact`）。
          // `data-studio-composer`：「做同款」的配方落进来时这张卡顶一下（`landRecipeInComposer`）。
          // 柔影白卡（`card`，与 LoRA / 配音台输入框同一副）：一屏里只有要动手的这一处浮起来
          // （ui-spec §9「输入框」，owner 2026-11-11），⛔ 一圈细边。
          <div
            ref={composerCardRef}
            data-studio-composer=""
            className={cn(
              '@container/composer relative shrink-0',
              STUDIO_COMPOSER_CARD_CLASS,
              composerMotionClass,
            )}
          >
            {composerOverlay}
            <div
              className={cn(paramsClassName, busy && BUSY_CLASS)}
              {...busyProps}
            >
              {params}
            </div>
          </div>
        ) : null}
        {mobileComposer}
      </div>
    )
  }
  /* 结果区：手机保留 `.workbench-card` 白卡；桌面直接落在白板上（ui-spec §1，与图片台 / LoRA 台同一套设计语言）。 */
  const stageColumn = (
    <>
      <div
        className={cn(
          'studio-workbench-stage workbench-card studio-scroll-area flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-3 pt-3 lg:rounded-none lg:border-0 lg:bg-transparent lg:px-2 lg:pt-0 lg:shadow-none',
          composer ? STUDIO_MOBILE_STAGE_CLASS : 'pb-3 lg:pb-0',
        )}
      >
        {stage}
      </div>
      {stageOverlay ? (
        <div className="relative h-0 shrink-0">{stageOverlay}</div>
      ) : null}
    </>
  )
  return (
    // ⚠ `lg:flex-none` 不是装饰：本组件是 `.studio-layout-v2`（= `.workbench-ground`，
    // column flex，`min-height:100svh` 无上限）的子项，只写 `flex-1` 会把
    // flex-basis 定成 0，**桌面端高度就被忽略**，高度反过来由内容决定 —— 于是
    // 外壳跟着内容一起长，下面那条 `overflow-y-auto` 永远触发不了，滚的是整页。
    // 2026-08-23 真机实测：编辑态下这一层量到 1976px（视口 911）。
    // ⚠ 2026-09-03 工作台脊柱接入后地台四边各带 18px padding
    // （`.workbench-ground`）——桌面端显式高度改成 `.studio-workbench-shell`
    // （src/styles/studio.css，`calc(100svh - 36px)`），不能再用 `h-svh` 原样撑满，
    // 否则子级仍按整屏高度算，会把卡片顶出地台的下边距，出现整页滚动条。
    <div className="studio-workbench-shell flex min-h-0 flex-1 flex-col lg:flex-none">
      {params ? (
        <StudioBenchColumns
          card={
            <div
              className={cn(
                STUDIO_BENCH_CARD_CLASS,
                composerMotionClass,
                busy && BUSY_CLASS,
              )}
              {...busyProps}
            >
              {params}
            </div>
          }
          stage={stageColumn}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {stageColumn}
        </div>
      )}
      {mobileComposer}
    </div>
  )
})
