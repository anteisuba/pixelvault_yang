'use client'

/**
 * 首页「一组居中 ↔ 输入框沉底」的搬位（owner 2026-12-24 定稿）。位置全由布局给（`operator-seat-center`），
 * 这里只把换位那一下演成滑动：换之前量一次、换好了再量一次，差多少就从差的地方滑回来。
 *
 * ⚠ 只动 transform / opacity，⛔ 换元素：输入框从头到尾是同一个 DOM 节点，草稿、附件、焦点、
 *   正在用的输入法才都留得住。
 */

import {
  Component,
  useCallback,
  useLayoutEffect,
  useRef,
  type RefObject,
} from 'react'
import { useReducedMotion } from 'motion/react'

import { EASE_STANDARD_CSS, SHELL_MOTION } from '@/constants/motion'

/** 居中成一组 / 输入框沉底。 */
export type StudioOperatorSeat = 'center' | 'bottom'

/** 开场那几句（开场白 / 默认那句）挂这个标记：换位前后字一样 = 同一句，滑过去；不一样 = 淡进来。 */
export const OPERATOR_OPENING_ATTR = 'data-operator-opening'

interface SeatSpots {
  /** 输入框上沿。 */
  box: number
  opening: { element: HTMLElement; text: string; top: number } | null
}

interface StudioOperatorSeatMotionProps {
  seat: StudioOperatorSeat
  /** 此刻摆着的开场那几句；没摆（有对话 / 还不知道摆哪句）= `null`。 */
  opening: string | null
  threadRef: RefObject<HTMLDivElement | null>
  /** 她的话那一块（滚动区外面那层）。 */
  wordsRef: RefObject<HTMLDivElement | null>
  /** 沉底 / 居中的那一整块（排队条、规格行、输入框）。 */
  dockRef: RefObject<HTMLDivElement | null>
  /** 输入框本身：对齐的是它的上沿，⛔ 上面那几条的。 */
  boxRef: RefObject<HTMLDivElement | null>
}

/** React 只有类组件能在 DOM 改之前插一手（`getSnapshotBeforeUpdate`）。 */
class BeforeSeatChange extends Component<{ at: string; onBefore(): void }> {
  override getSnapshotBeforeUpdate(previous: { at: string }): null {
    if (previous.at !== this.props.at) this.props.onBefore()
    return null
  }
  override componentDidUpdate(): void {}
  override render(): null {
    return null
  }
}

export function StudioOperatorSeatMotion({
  seat,
  opening,
  threadRef,
  wordsRef,
  dockRef,
  boxRef,
}: StudioOperatorSeatMotionProps) {
  const reduced = useReducedMotion()
  const at = `${seat}:${opening ?? ''}`
  const before = useRef<(SeatSpots & { seat: StudioOperatorSeat }) | null>(null)
  const seatNow = useRef(seat)
  const playing = useRef<Animation[]>([])

  const read = useCallback((): SeatSpots | null => {
    const dock = dockRef.current
    const thread = threadRef.current
    // 整栏收着 / 盖在库底下 / 手机上开着台没排版：看不见的那一下 ⛔ 演。
    if (!dock || !thread || dock.parentElement?.closest('[inert]')) return null
    const box = (boxRef.current ?? dock).getBoundingClientRect()
    if (box.height === 0) return null
    const frame = thread.getBoundingClientRect()
    const element = thread.querySelector<HTMLElement>(
      `[${OPERATOR_OPENING_ATTR}]`,
    )
    const rect = element?.getBoundingClientRect()
    return {
      box: box.top,
      // 滚到看不见的地方的那句不算在场：⛔ 从屏外老远飞进来。
      opening:
        element &&
        rect &&
        rect.height > 0 &&
        rect.bottom > frame.top &&
        rect.top < frame.bottom
          ? {
              element,
              text: element.textContent ?? '',
              top: Math.max(rect.top, frame.top),
            }
          : null,
    }
  }, [boxRef, dockRef, threadRef])

  const measureBefore = useCallback(() => {
    const spots = read()
    before.current = spots ? { ...spots, seat: seatNow.current } : null
  }, [read])

  useLayoutEffect(() => {
    const was = before.current
    before.current = null
    seatNow.current = seat
    const dock = dockRef.current
    const thread = threadRef.current
    if (!was || !dock || !thread || typeof dock.animate !== 'function') return
    if (opening === null) thread.scrollTop = thread.scrollHeight
    let now = read()
    if (!now) return
    // 位置没变、只是话到了（台刚登记上）：在演的那一段接着演，⛔ 从头来。
    if (was.seat !== seat || Math.abs(was.box - now.box) >= 1) {
      // 上一段还没演完就又换位：起点已经按演到一半的位置量过，这里撤掉再量落点。
      for (const animation of playing.current) animation.cancel()
      playing.current = []
      now = read() ?? now
    }

    const play = (
      element: Element,
      from: Keyframe,
      duration: number,
      delay = 0,
    ) => {
      playing.current.push(
        element.animate([from, { opacity: 1, transform: 'none' }], {
          duration: reduced ? SHELL_MOTION.seatReducedMs : duration,
          delay: reduced ? 0 : delay,
          easing: EASE_STANDARD_CSS,
          fill: 'backwards',
        }),
      )
    }
    const slide = (element: Element, distance: number) => {
      if (Math.abs(distance) < 1) return
      play(
        element,
        reduced
          ? { opacity: 0 }
          : { opacity: 1, transform: `translateY(${distance}px)` },
        SHELL_MOTION.seatMs,
      )
    }

    slide(dock, was.box - now.box)

    if (now.opening) {
      if (was.opening?.text === now.opening.text) {
        const distance = was.opening.top - now.opening.top
        const turn = now.opening.element.closest(
          '[data-testid="operator-turn"]',
        )
        // 居中那一格只有她的话那么高，字从上面滑下来会被它自己裁掉：连那一格一起动。
        slide(
          seat === 'center'
            ? (wordsRef.current ?? thread)
            : (turn ?? now.opening.element),
          distance,
        )
        const name = turn?.querySelector(
          '[data-testid="operator-round-header"]',
        )
        if (name) play(name, { opacity: 0 }, SHELL_MOTION.openingFadeMs)
      } else if (opening !== null) {
        play(now.opening.element, { opacity: 0 }, SHELL_MOTION.openingFadeMs)
      }
    }

    // 第一句发出去：你那句晚一拍跟上来。
    if (was.seat === 'center' && seat === 'bottom') {
      const mine = [
        ...thread.querySelectorAll(
          '[data-testid="operator-timeline-row"][data-node="user"]',
        ),
      ].at(-1)
      if (mine)
        play(
          mine,
          reduced
            ? { opacity: 0 }
            : {
                opacity: 0,
                transform: `translateY(${SHELL_MOTION.firstMessageRisePx}px)`,
              },
          SHELL_MOTION.seatMs,
          SHELL_MOTION.firstMessageDelayMs,
        )
    }
  }, [at, dockRef, opening, read, reduced, seat, threadRef, wordsRef])

  return <BeforeSeatChange at={at} onBefore={measureBefore} />
}
