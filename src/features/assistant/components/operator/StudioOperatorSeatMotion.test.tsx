/**
 * 首页换位那一下滑多远、滑谁、什么时候不滑。jsdom 不排版：位置按座位摆好几组数，
 * `element.animate` 换成记账的假手。
 */
import { useRef } from 'react'
import { render } from '@testing-library/react'
import { useReducedMotion } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  OPERATOR_OPENING_ATTR,
  StudioOperatorSeatMotion,
  type StudioOperatorSeat,
} from '@/features/assistant/components/operator/StudioOperatorSeatMotion'

vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: vi.fn(() => false),
}))

interface Scene {
  seat: StudioOperatorSeat
  opening: string | null
  /** 对话里她那句（发第一句时开场白接进了线程）。 */
  inThread?: string
  mine?: string
  concealed?: boolean
}

/** 每个座位上输入框 / 她那句的上沿；`hidden` = 整栏没排版（手机上开着台）。 */
const TOPS = {
  center: { box: 400, words: 300 },
  bottom: { box: 700, words: 80 },
}
let hidden = false
const played: {
  on: string
  from: Keyframe
  timing: KeyframeAnimationOptions
}[] = []

function Home({ seat, opening, inThread, mine, concealed }: Scene) {
  const threadRef = useRef<HTMLDivElement>(null)
  const wordsRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const said = opening ?? inThread
  return (
    <section inert={concealed}>
      <div data-seat={seat}>
        <StudioOperatorSeatMotion
          seat={seat}
          opening={opening}
          threadRef={threadRef}
          wordsRef={wordsRef}
          dockRef={dockRef}
          boxRef={boxRef}
        />
        <div ref={wordsRef} data-name="words">
          <div ref={threadRef} data-name="thread">
            {said ? (
              <p {...{ [OPERATOR_OPENING_ATTR]: '' }} data-name="opening">
                {said}
              </p>
            ) : null}
            {mine ? (
              <p
                data-testid="operator-timeline-row"
                data-node="user"
                data-name="mine"
              >
                {mine}
              </p>
            ) : null}
          </div>
        </div>
        <div ref={dockRef} data-name="dock">
          <div ref={boxRef} data-name="box" />
        </div>
      </div>
    </section>
  )
}

const rect = (top: number, height: number) =>
  ({ top, height, bottom: top + height }) as DOMRect

beforeEach(() => {
  hidden = false
  played.length = 0
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      const seat = this.closest<HTMLElement>('[data-seat]')?.dataset
        .seat as StudioOperatorSeat
      if (hidden) return rect(0, 0)
      if (this.dataset.name === 'box') return rect(TOPS[seat].box, 90)
      if (this.dataset.name === 'opening') return rect(TOPS[seat].words, 28)
      return rect(56, 640)
    },
  )
  HTMLElement.prototype.animate = vi.fn(function (
    this: HTMLElement,
    frames: Keyframe[],
    timing: KeyframeAnimationOptions,
  ) {
    played.push({ on: this.dataset.name ?? '', from: frames[0], timing })
    return { cancel: () => {} } as Animation
  }) as never
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(useReducedMotion).mockReturnValue(false)
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

function change(from: Scene, to: Scene) {
  const view = render(<Home {...from} />)
  view.rerender(<Home {...to} />)
  return view
}
const on = (name: string) => played.find((item) => item.on === name)

describe('首页换位', () => {
  it('发第一句：输入框和她的话同一段时长滑过去，你那句晚一拍', () => {
    change(
      { seat: 'center', opening: '你来啦。' },
      { seat: 'bottom', opening: null, inThread: '你来啦。', mine: '在画画' },
    )
    expect(on('dock')?.from.transform).toBe('translateY(-300px)')
    expect(on('opening')?.from.transform).toBe('translateY(220px)')
    expect(on('dock')?.timing).toMatchObject({ duration: 320, delay: 0 })
    expect(on('opening')?.timing).toMatchObject({ duration: 320, delay: 0 })
    expect(on('mine')?.timing).toMatchObject({ duration: 320, delay: 120 })
  })

  it('新对话反着走：同一句滑回来，换了一句就淡进来', () => {
    change(
      { seat: 'bottom', opening: null, inThread: '你来啦。', mine: '在画画' },
      { seat: 'center', opening: '你来啦。' },
    )
    expect(on('dock')?.from.transform).toBe('translateY(300px)')
    expect(on('words')?.from.transform).toBe('translateY(-220px)')

    played.length = 0
    change(
      { seat: 'bottom', opening: null, mine: '在画画' },
      { seat: 'center', opening: '想画什么？' },
    )
    expect(on('opening')?.from).toEqual({ opacity: 0 })
  })

  it('位置没变、只是话到了：输入框 ⛔ 动', () => {
    change(
      { seat: 'bottom', opening: null },
      { seat: 'bottom', opening: '说你想要的画面。' },
    )
    expect(on('dock')).toBeUndefined()
    expect(on('opening')?.from).toEqual({ opacity: 0 })
  })

  it('减弱动效：只淡一下，⛔ 位移', () => {
    vi.mocked(useReducedMotion).mockReturnValue(true)
    change(
      { seat: 'center', opening: '你来啦。' },
      { seat: 'bottom', opening: null, inThread: '你来啦。', mine: '在画画' },
    )
    expect(played.length).toBeGreaterThan(0)
    for (const item of played) {
      expect(item.from).toEqual({ opacity: 0 })
      expect(item.timing).toMatchObject({ duration: 120, delay: 0 })
    }
  })

  it('整栏收在库底下 / 没排版时 ⛔ 演', () => {
    change(
      { seat: 'center', opening: '你来啦。', concealed: true },
      { seat: 'bottom', opening: null, concealed: true },
    )
    const view = render(<Home seat="center" opening="你来啦。" />)
    hidden = true
    view.rerender(<Home seat="bottom" opening={null} />)
    expect(played).toEqual([])
  })
})
