import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StudioOperatorChatBubbles } from './StudioOperatorChatBubbles'

vi.mock('motion/react', () => ({ useReducedMotion: () => false }))

const shown = () =>
  screen
    .queryAllByTestId('operator-chat-bubble')
    .map((node) => node.textContent)
const typing = () => screen.queryByTestId('operator-chat-typing')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('StudioOperatorChatBubbles（②c-2，出场照样件 F）', () => {
  it('换行之前就显示文字，收尾 300ms 内交付后续气泡', () => {
    const { rerender } = render(
      <StudioOperatorChatBubbles text="又熬夜" streaming />,
    )
    expect(shown()).toEqual([])
    act(() => vi.advanceTimersByTime(100))
    expect(shown()).toEqual(['又熬夜'])
    rerender(
      <StudioOperatorChatBubbles
        text={'又熬夜了吧\n图先放着嘛'}
        streaming={false}
      />,
    )
    act(() => vi.advanceTimersByTime(300))
    expect(shown()).toEqual(['又熬夜了吧', '图先放着嘛'])
    act(() => vi.advanceTimersByTime(450))
    expect(
      screen
        .getByTestId('operator-chat-bubbles')
        .querySelector('[data-stream]'),
    ).toBeNull()
  })

  it('未收到完整的语气和表情标记时不露出内部文本', () => {
    const { rerender } = render(
      <StudioOperatorChatBubbles text="你好 [hap" streaming />,
    )
    act(() => vi.advanceTimersByTime(250))
    expect(shown().join('').trim()).toBe('你好')
    rerender(
      <StudioOperatorChatBubbles text={'你好\n![表情](http'} streaming />,
    )
    act(() => vi.advanceTimersByTime(250))
    expect(shown()).toEqual(['你好'])
    rerender(<StudioOperatorChatBubbles text="你好*微笑*再见" streaming />)
    act(() => vi.advanceTimersByTime(250))
    expect(shown()).toEqual(['你好再见'])
  })

  it('翻历史：整段直接摆出来，不等、没有三点', () => {
    render(
      <StudioOperatorChatBubbles text={'在呢\n怎么啦'} streaming={false} />,
    )
    expect(shown()).toEqual(['在呢', '怎么啦'])
    expect(typing()).toBeNull()
  })
})

describe('她发的表情包（4d，定 A：裸图）', () => {
  beforeEach(() =>
    vi.stubEnv('NEXT_PUBLIC_STORAGE_BASE_URL', 'https://cdn.test'),
  )
  afterEach(() => vi.unstubAllEnvs())

  it('表情包那一行画成一张图，⛔ 套气泡；外链图照字摆', () => {
    render(
      <StudioOperatorChatBubbles
        text={
          '笑死\n![表情](https://cdn.test/s.png)\n![表情](https://evil.example/x.png)'
        }
        streaming={false}
      />,
    )
    const sticker = screen.getByTestId('operator-chat-sticker')
    expect(sticker.getAttribute('src')).toContain('https://cdn.test/s.png')
    expect(shown()).toEqual(['笑死', '![表情](https://evil.example/x.png)'])
  })
})
