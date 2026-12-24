import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SHELL_MOTION } from '@/constants/motion'
import {
  STUDIO_SHELL_SPLIT,
  STUDIO_SHELL_SWIPE,
} from '@/constants/studio-shell'

import {
  useStudioBenchMotion,
  useStudioBenchSwipe,
  useStudioConversationReseat,
  useStudioPullStarterFade,
} from './StudioShellBench'

vi.mock('@/i18n/navigation', () => ({
  Link: () => null,
  useRouter: () => ({ push: vi.fn() }),
}))

function wheel(target: HTMLElement, deltaX: number, deltaY = 0) {
  target.dispatchEvent(new WheelEvent('wheel', { deltaX, deltaY }))
}

function mount(activeId: string, enabled = true) {
  const content = document.createElement('div')
  document.body.append(content)
  const onSwitch = vi.fn()
  renderHook(() =>
    useStudioBenchSwipe({
      contentRef: { current: content },
      activeId,
      enabled,
      onSwitch,
    }),
  )
  return { content, onSwitch }
}

describe('useStudioBenchSwipe（9f-4 两指滑换台）', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('往左滑过门槛换到下一个台，一次手势只换一格', () => {
    const { content, onSwitch } = mount('image')
    wheel(content, STUDIO_SHELL_SWIPE.thresholdPx / 2)
    expect(onSwitch).not.toHaveBeenCalled()
    wheel(content, STUDIO_SHELL_SWIPE.thresholdPx)
    wheel(content, STUDIO_SHELL_SWIPE.thresholdPx * 3)
    expect(onSwitch).toHaveBeenCalledTimes(1)
    // 台序 image → tags → lora（标签台 11-04 单列进左栏）
    expect(onSwitch.mock.calls[0][0].id).toBe('tags')
  })

  it('停手之后才算下一次手势；往右滑回上一个，到头不换', () => {
    vi.useFakeTimers()
    const { content, onSwitch } = mount('lora')
    wheel(content, -STUDIO_SHELL_SWIPE.thresholdPx * 2)
    expect(onSwitch.mock.calls[0][0].id).toBe('tags')
    vi.advanceTimersByTime(STUDIO_SHELL_SWIPE.idleMs + 1)
    wheel(content, -STUDIO_SHELL_SWIPE.thresholdPx * 2)
    expect(onSwitch).toHaveBeenCalledTimes(2)
  })

  it('竖着滚、画布台、没开都不换', () => {
    const vertical = mount('image')
    wheel(vertical.content, STUDIO_SHELL_SWIPE.thresholdPx * 2, 400)
    expect(vertical.onSwitch).not.toHaveBeenCalled()

    const canvas = mount('canvas')
    wheel(canvas.content, -STUDIO_SHELL_SWIPE.thresholdPx * 2)
    expect(canvas.onSwitch).not.toHaveBeenCalled()

    const off = mount('image', false)
    wheel(off.content, STUDIO_SHELL_SWIPE.thresholdPx * 2)
    expect(off.onSwitch).not.toHaveBeenCalled()
  })
})

const BOARD_PX = 1116

/** 白板 + 对话栏（jsdom 不排版，宽自己给）；`animate` 记下每次从多宽走到多宽。 */
function mountStage(width = BOARD_PX) {
  const stage = document.createElement('div')
  const section = document.createElement('section')
  Object.defineProperty(stage, 'clientWidth', { value: width })
  const animate = vi.fn(() => ({ playState: 'finished', cancel: vi.fn() }))
  Object.assign(section, { animate })
  const travels = () =>
    animate.mock.calls.map((call) => {
      const [frames, options] = call as unknown as [
        Keyframe[],
        KeyframeAnimationOptions,
      ]
      return {
        widths: frames.map((frame) => frame.width),
        margins: frames.map((frame) => frame.marginRight),
        duration: options.duration,
      }
    })
  return { stage, section, animate, travels }
}

describe('useStudioConversationReseat（开台 / 收台那一下对话栏的宽滑过去）', () => {
  const px = STUDIO_SHELL_SPLIT.defaultConversationPx

  function mountReseat(
    initial: { bench: boolean; collapsed?: boolean; covered?: boolean },
    width?: number,
  ) {
    const dom = mountStage(width)
    const hook = renderHook(
      (props: { bench: boolean; collapsed?: boolean; covered?: boolean }) =>
        useStudioConversationReseat({
          bench: props.bench,
          collapsed: props.collapsed ?? false,
          covered: props.covered ?? false,
          conversationPx: px,
          stageRef: { current: dom.stage },
          conversationRef: { current: dom.section },
        }),
      { initialProps: initial },
    )
    return { ...dom, ...hook }
  }

  it('首页 → 台：从整块白板的宽走到栏宽，多出来的那截不占台的地方；回首页倒着走', () => {
    const { rerender, animate, travels } = mountReseat({ bench: false })
    expect(animate).not.toHaveBeenCalled()

    rerender({ bench: true })
    expect(travels()).toEqual([
      {
        widths: [`${BOARD_PX}px`, `${px}px`],
        margins: [`${px - BOARD_PX}px`, '0px'],
        duration: SHELL_MOTION.seatMs,
      },
    ])

    rerender({ bench: false })
    expect(travels()[1]?.widths).toEqual([`${px}px`, `${BOARD_PX}px`])
  })

  it('白板窄到放不下两边时，从实际那个宽长回去，⛔ 从记住的宽', () => {
    const { rerender, travels } = mountReseat({ bench: true }, 900)
    rerender({ bench: false })
    expect(travels()[0]?.widths).toEqual([
      `${900 - STUDIO_SHELL_SPLIT.minBenchPx}px`,
      '900px',
    ])
  })

  it('库叠着 / 手机上、台上收着对话：没有宽可滑', () => {
    const covered = mountReseat({ bench: false, covered: true })
    covered.rerender({ bench: true, covered: false })
    expect(covered.animate).not.toHaveBeenCalled()

    const collapsed = mountReseat({ bench: true, collapsed: true })
    collapsed.rerender({ bench: false, collapsed: true })
    expect(collapsed.animate).not.toHaveBeenCalled()
  })
})

describe('useStudioPullStarterFade（拉的时候双栏台的起手屏先让开）', () => {
  function mountColumn(html: string) {
    const column = document.createElement('div')
    column.innerHTML = html
    const cancel = vi.fn()
    const animate = vi.fn<(frames: Keyframe[]) => { cancel: () => void }>(
      () => ({ cancel }),
    )
    const starter = column.querySelector('.studio-empty-state')
    if (starter) Object.assign(starter, { animate })
    const hook = renderHook(
      ({ pulling }: { pulling: 'collapse' | 'expand' | null }) =>
        useStudioPullStarterFade(pulling, { current: column }),
      {
        initialProps: { pulling: null as 'collapse' | 'expand' | null },
      },
    )
    const opacities = () =>
      animate.mock.calls.map(([frames]) => frames.map((f) => f.opacity))
    return { ...hook, animate, cancel, opacities }
  }
  const BENCH = '<div class="studio-bench-stage"><i class="studio-empty-state">'

  it('展开：起步就淡掉、一直不画，落定重排之后才淡进来', () => {
    const { rerender, opacities, cancel } = mountColumn(BENCH)
    expect(opacities()).toEqual([])
    rerender({ pulling: 'expand' })
    expect(opacities()).toEqual([[1, 0, 0]])
    rerender({ pulling: null })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(opacities()[1]).toEqual([0, 1])
  })

  it('收起：前一截不画、到位时已经淡回来，落定不再演一遍', () => {
    const { rerender, opacities } = mountColumn(BENCH)
    rerender({ pulling: 'collapse' })
    rerender({ pulling: null })
    expect(opacities()).toEqual([[0, 0, 1]])
  })

  it('一栏居中的台不用让：起手屏照旧跟着平移', () => {
    const { rerender, animate } = mountColumn(
      '<div class="studio-workbench-stage"><i class="studio-empty-state">',
    )
    rerender({ pulling: 'expand' })
    expect(animate).not.toHaveBeenCalled()
  })
})

describe('useStudioBenchMotion（台淡进来）', () => {
  it('台的代码还没到先等着，到了那一刻才从透明开始淡', async () => {
    const content = document.createElement('div')
    document.body.append(content)
    const { rerender, unmount } = renderHook(
      ({ bench }: { bench: boolean }) =>
        useStudioBenchMotion({
          bench,
          sideBySide: true,
          activeId: bench ? 'image' : undefined,
          contentRef: { current: content },
        }),
      { initialProps: { bench: false } },
    )
    content.innerHTML = '<div data-shell-loading></div>'
    rerender({ bench: true })
    expect(content.style.opacity).toBe('')

    await act(async () => {
      content.innerHTML = '<main>台</main>'
    })
    expect(content.style.opacity).toBe('0')
    unmount()
    expect(content.style.opacity).toBe('')
    content.remove()
  })
})
