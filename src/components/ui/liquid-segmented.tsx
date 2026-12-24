'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { animate, motion, useMotionValue, useReducedMotion } from 'motion/react'

import { LIQUID_SPRING } from '@/constants/motion'
import { IconTooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export interface LiquidSegmentedItem<T extends string> {
  readonly value: T
  readonly label: string
  /** 字只是缩写（S / M / L）时的全称：给读屏当名字，也当悬停提示。 */
  readonly title?: string
  /** 字后面亮一个小点（刚往这一格里加了东西，查资料 B 动效表）。 */
  readonly indicator?: boolean
  /** 字上面的小图形（`stack` 档：比例格的形状）。 */
  readonly icon?: ReactNode
  /** 只当悬停提示（不支持这一档的原因）；⛔ 不当读屏名字，名字仍是 `label`。 */
  readonly hint?: string
  /** 字后面的计数（等宽灰字，角色总览作品条的张数）。 */
  readonly count?: number
}

/** 字后面的小点用正文色（⛔ 跟着灰字走就看不出）。 */
function Indicator() {
  return (
    <span
      aria-hidden
      className="ml-1.25 inline-block size-1.5 animate-target-dot rounded-full bg-foreground align-middle motion-reduce:animate-none"
    />
  )
}

interface LiquidSegmentedProps<T extends string> {
  items: readonly LiquidSegmentedItem<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  disabled?: boolean
  /** 单独禁用某几项（仍然画出来，灰着）。 */
  disabledValues?: readonly T[]
  /**
   * 字一律 13（ui-spec §4 `ui`），当前那一格 600、其余 400；高度照 §5：
   * `sm`（缺省）= 切换条本档，整颗 36（库的筛选条、规格弹层、工具行）；
   * `md` = 同样 36，触屏撑到 44（设置页、角色页里的一行选择）；
   * `row` = 小号切换条，整颗 32：与 32 高的药丸、按钮排成一行，或弹层里的一行参数（§9 LoraParams / TagPicker）；
   * `xs` = 小号切换条，整颗 32、左右内距收窄（「专属」A1，owner 2026-10-07：六个选项要在 264 宽里排开），触屏 44。
   * `stack` = 图形在上、字在下的方块格（规格弹层的比例，owner 2026-10-08 选「分段条」），字是 11 的等宽小字（§4 `mono-label`）。
   */
  size?: 'xs' | 'sm' | 'md' | 'row' | 'stack'
  /**
   * `tabs` = 换一页（`tablist` / `tab`）；`radio` = 选一档（`radiogroup` / `radio`）。
   * ⚠ 长相一样、读屏念的不一样：选语气不是翻页。
   */
  semantics?: 'tabs' | 'radio'
  /**
   * 点已选中的那一格也回调 `onChange`。规格弹层要它：LoRA 套了配方之后再点当前比例
   * 要把显式宽高改回这一档，视频清晰度再点一次是清回默认。
   */
  reselect?: boolean
  /** 撑满父容器，每一格等分（手机抽屉里那一排页签）。 */
  fill?: boolean
  className?: string
}

function measure(items: Map<string, HTMLButtonElement>, target: string) {
  const item = items.get(target)
  return item
    ? { left: item.offsetLeft, right: item.offsetLeft + item.offsetWidth }
    : null
}

// 一律定高（轨道上下各 3px）：36 = 30 + 6，32 = 26 + 6。⛔ 靠行高撑 —— 字号一换高度就跟着漂。
const ITEM_CLASS = {
  xs: 'inline-flex h-6.5 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 text-2sm coarse:h-9.5',
  // coarse:min-w-11：一个字的格（「库」）太窄，相邻格又不能横向外扩（会盖住邻格）。
  sm: 'inline-flex h-7.5 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-2sm coarse:min-w-11',
  md: 'inline-flex h-7.5 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-4 text-2sm coarse:h-9.5',
  // 和同一行 32px 的药丸、按钮对齐。
  row: 'inline-flex h-6.5 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3 text-2sm',
  stack:
    'flex min-w-0 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-1.5 font-mono text-2xs',
} as const

/** 键盘走到哪一格：左右循环（选一档时上下同义），Home / End 到头尾；别的键不管。 */
function keyTarget(
  key: string,
  index: number,
  count: number,
  radio: boolean,
): number | null {
  if (key === 'ArrowRight' || (radio && key === 'ArrowDown'))
    return (index + 1) % count
  if (key === 'ArrowLeft' || (radio && key === 'ArrowUp'))
    return (index - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/**
 * 液态分段（owner 2026-09-26：「视频里那个效果」）。
 *
 * 选中块的**两条边各一根弹簧**：往哪边走，那一边是硬的 `lead`、身后那条是软的
 * `trail`，所以途中被拉长、到站再收拢 —— 一个物体在走，⛔ 不是两颗按钮换色。
 *
 * 长相照 ui-spec.md §9「切换条」：浅灰轨道（`fill-strong`），选中的是浮起来的白格
 * （`raise` + `seg`），垫在字下面；选中的字变成正文色。
 *
 * ⚠ 位置只在「值变了」或「几何变了」时动：父组件在动画途中重渲染不能把它打回终点。
 *
 * 键盘：整条只占一个 Tab 停靠点（停在选中的那一格），进去之后方向键走到哪格就选哪格。
 */
export function LiquidSegmented<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  disabledValues,
  size = 'sm',
  semantics = 'tabs',
  fill = false,
  reselect = false,
  className,
}: LiquidSegmentedProps<T>) {
  const radio = semantics === 'radio'
  const stack = size === 'stack'
  const reducedMotion = useReducedMotion()
  const boxRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const left = useMotionValue(0)
  const right = useMotionValue(0)
  /**
   * ⚠ 白格宽度是一颗**自己同步**的值，⛔ 不用 `useTransform(() => …)`：那条派生值的
   *   更新排在下一帧，而开发态 StrictMode 的「挂载 → 清理 → 再挂载」会把首次量完
   *   排的那一帧取消掉；再挂载时几何没变、`jump` 同值不通知 —— 白格就停在 0 宽
   *   （owner 2026-09-26「角色 / 画师」截图）。
   */
  const cellWidth = useMotionValue(0)
  /** 上一次落定的值与它的几何 —— 用来分辨「换了选中」与「只是重排了」。 */
  const placed = useRef<{ value: T; left: number; right: number } | null>(null)

  useLayoutEffect(() => {
    const box = boxRef.current
    const target = measure(itemRefs.current, value)
    if (!box || !target) return

    const previous = placed.current
    placed.current = { value, ...target }
    if (!previous || reducedMotion) {
      left.jump(target.left)
      right.jump(target.right)
      return
    }
    if (previous.value === value) {
      // 同一个选中、几何变了（加了一页 / 字变了）：原地挪过去，不演。
      if (previous.left !== target.left || previous.right !== target.right) {
        left.jump(target.left)
        right.jump(target.right)
      }
      return
    }
    const rightward =
      (target.left + target.right) / 2 > (left.get() + right.get()) / 2
    animate(
      right,
      target.right,
      rightward ? LIQUID_SPRING.lead : LIQUID_SPRING.trail,
    )
    animate(
      left,
      target.left,
      rightward ? LIQUID_SPRING.trail : LIQUID_SPRING.lead,
    )
  })

  // ⚠ 排在量尺寸那条 layout effect 之后：挂载（含 StrictMode 再挂载）时当场同步一次，
  //   此后三条边一动就跟着改。
  useLayoutEffect(() => {
    const sync = () => cellWidth.set(Math.max(0, right.get() - left.get()))
    sync()
    const unsubscribe = [left, right].map((edge) => edge.on('change', sync))
    return () => unsubscribe.forEach((stop) => stop())
  }, [cellWidth, left, right])

  // 容器自己变宽变窄（窗口缩放、字体晚到）时跟着落位。
  useEffect(() => {
    const box = boxRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const current = placed.current
      if (!current) return
      const target = measure(itemRefs.current, current.value)
      if (!target) return
      placed.current = { value: current.value, ...target }
      left.jump(target.left)
      right.jump(target.right)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [left, right])

  const enabled = items.filter((item) => !disabledValues?.includes(item.value))
  const tabStop = enabled.some((item) => item.value === value)
    ? value
    : enabled[0]?.value

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const current = enabled.findIndex(
      (item) => itemRefs.current.get(item.value) === event.target,
    )
    if (current < 0) return
    const index = keyTarget(event.key, current, enabled.length, radio)
    if (index === null) return
    event.preventDefault()
    // 外面那层也认方向键（菜单里的语言那一行）：这里换过了就不再往上传。
    event.stopPropagation()
    const next = enabled[index].value
    itemRefs.current.get(next)?.focus()
    if (next !== value) onChange(next)
  }

  return (
    <div
      role={radio ? 'radiogroup' : 'tablist'}
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn(
        'inline-flex shrink-0 bg-fill-strong p-0.75 dark:bg-secondary',
        stack ? 'rounded-xl' : 'rounded-full',
        'has-focus-visible:shadow-focus',
        fill && 'flex w-full',
        disabled && 'opacity-50',
        className,
      )}
    >
      <div ref={boxRef} className={cn('relative flex', fill && 'flex-1')}>
        <motion.div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-0 left-0 bg-raise shadow-seg',
            stack ? 'rounded-lg' : 'rounded-full',
          )}
          style={{ x: left, width: cellWidth }}
        />
        {items.map((item) => {
          const tip = item.hint ?? item.title
          const cell = (
            <button
              key={item.value}
              ref={(node) => {
                if (node) itemRefs.current.set(item.value, node)
                else itemRefs.current.delete(item.value)
              }}
              type="button"
              role={radio ? 'radio' : 'tab'}
              aria-label={item.title}
              {...(radio
                ? { 'aria-checked': item.value === value }
                : { 'aria-selected': item.value === value })}
              tabIndex={item.value === tabStop ? 0 : -1}
              disabled={disabled}
              // ⚠ 单项禁用用 `aria-disabled`：不支持的档要能悬停看原因，`disabled` 连提示都不弹。
              aria-disabled={disabledValues?.includes(item.value) || undefined}
              onClick={() => {
                if (disabledValues?.includes(item.value)) return
                if (reselect || item.value !== value) onChange(item.value)
              }}
              className={cn(
                ITEM_CLASS[size],
                // 触屏统一补齐 44px 纵向命中区（xs/sm/md/row 均不超过 38px 视觉高度）。
                size !== 'stack' && 'touch-target-y',
                fill && 'flex-1 text-center',
                // 撑满时多出来的宽度均分给每格，最窄处才吃到内距：六档「专属」在 264 宽里也排得开。
                fill && size === 'xs' && 'px-1.5',
                'relative font-normal text-ink-2 transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-disabled:hover:text-ink-2',
                // 当前那一格 600（ui-spec §4 `ui-strong`「当前那一项」），其余 400。
                item.value === value && 'font-semibold text-foreground',
              )}
            >
              {item.icon}
              {item.label}
              {item.count !== undefined ? (
                <span className="ml-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  {item.count}
                </span>
              ) : null}
              {item.indicator ? <Indicator /> : null}
            </button>
          )
          return tip ? (
            <IconTooltip key={item.value} label={tip}>
              {cell}
            </IconTooltip>
          ) : (
            cell
          )
        })}
      </div>
    </div>
  )
}
