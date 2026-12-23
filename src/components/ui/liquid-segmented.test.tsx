import { StrictMode, useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { LiquidSegmented } from './liquid-segmented'

const TAB_WIDTH = 50

describe('LiquidSegmented', () => {
  beforeAll(() => {
    // jsdom 不排版：每一格按 50 宽横排，轨道 = 两格。
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute('role') === 'tab' ? TAB_WIDTH : TAB_WIDTH * 2
      },
    )
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute('role') !== 'tab') return 0
        return (
          [...(this.parentElement?.children ?? [])].indexOf(this) * TAB_WIDTH
        )
      },
    )
  })
  afterAll(() => vi.restoreAllMocks())

  /**
   * owner 2026-09-26「角色 / 画师」：StrictMode 再挂载把首次量完排的那一帧取消了，
   * 选中块停在错的几何上。⛔ 这条红 = 白格没落在选中的那一格。
   */
  it('StrictMode 下白格正好垫在选中的那一格', async () => {
    const { container } = render(
      <StrictMode>
        <LiquidSegmented
          items={[
            { value: 'character', label: '角色' },
            { value: 'artist', label: '画师' },
          ]}
          value="character"
          onChange={() => {}}
          ariaLabel="kind"
        />
      </StrictMode>,
    )
    const fill = container.querySelector<HTMLElement>('[aria-hidden]')!
    expect(fill).toHaveClass('bg-raise', 'shadow-seg')
    await waitFor(() => expect(fill.style.width).toBe(`${TAB_WIDTH}px`))
  })

  it('标签后面可以亮一颗小点（正文色）', () => {
    const { container } = render(
      <LiquidSegmented
        items={[
          { value: 'whole', label: '整体' },
          { value: '0', label: '角色 1', indicator: true },
        ]}
        value="whole"
        onChange={() => {}}
        ariaLabel="编辑谁"
      />,
    )
    const dots = container.querySelectorAll('.animate-target-dot')
    expect(dots).toHaveLength(1)
    expect(dots[0]).toHaveClass('bg-foreground')
  })
})

describe('LiquidSegmented · 规格分段条（owner 2026-10-08）', () => {
  it('单项禁用仍可悬停看原因，点不动；图形只画一遍', async () => {
    const onChange = vi.fn()
    const { getAllByRole, container } = render(
      <LiquidSegmented
        items={[
          { value: '1:1', label: '1:1', icon: <i data-glyph /> },
          {
            value: '21:9',
            label: '21:9',
            icon: <i data-glyph />,
            hint: '不支持',
          },
        ]}
        value="1:1"
        onChange={onChange}
        ariaLabel="比例"
        disabledValues={['21:9']}
        semantics="radio"
        size="stack"
      />,
    )
    const wide = getAllByRole('radio')[1] as HTMLElement
    expect(wide).toHaveAttribute('aria-disabled', 'true')
    expect(wide).not.toBeDisabled()
    fireEvent.pointerMove(wide)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('不支持')
    wide.click()
    expect(onChange).not.toHaveBeenCalled()
    expect(container.querySelectorAll('[data-glyph]')).toHaveLength(2)
  })
})

describe('LiquidSegmented · 键盘', () => {
  type Kind = 'all' | 'image' | 'video'
  const ITEMS = [
    { value: 'all', label: '全部' },
    { value: 'image', label: '图片' },
    { value: 'video', label: '视频' },
  ] as const

  function Harness({
    semantics,
    disabledValues,
    onChange,
  }: {
    semantics?: 'tabs' | 'radio'
    disabledValues?: readonly Kind[]
    onChange?: (value: Kind) => void
  }) {
    const [value, setValue] = useState<Kind>('all')
    return (
      <LiquidSegmented<Kind>
        items={ITEMS}
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange?.(next)
        }}
        ariaLabel="类型"
        semantics={semantics}
        disabledValues={disabledValues}
      />
    )
  }

  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key })

  it('整条只有选中的那一格能 Tab 到，方向键换格并选中，到头循环', () => {
    render(<Harness />)
    const tab = (name: string) => screen.getByRole('tab', { name })
    expect(tab('全部')).toHaveAttribute('tabindex', '0')
    expect(tab('图片')).toHaveAttribute('tabindex', '-1')

    tab('全部').focus()
    press('ArrowRight')
    expect(tab('图片')).toHaveFocus()
    expect(tab('图片')).toHaveAttribute('aria-selected', 'true')
    expect(tab('图片')).toHaveAttribute('tabindex', '0')
    expect(tab('全部')).toHaveAttribute('tabindex', '-1')

    press('End')
    press('ArrowRight')
    expect(tab('全部')).toHaveFocus()
    press('ArrowLeft')
    expect(tab('视频')).toHaveAttribute('aria-selected', 'true')
  })

  it('用不了的那一格跳过去；上下键只在「选一档」时管用', () => {
    const onChange = vi.fn()
    const { unmount } = render(
      <Harness
        semantics="radio"
        disabledValues={['image']}
        onChange={onChange}
      />,
    )
    screen.getByRole('radio', { name: '全部' }).focus()
    press('ArrowDown')
    expect(onChange).toHaveBeenLastCalledWith('video')
    unmount()

    onChange.mockClear()
    render(<Harness onChange={onChange} />)
    screen.getByRole('tab', { name: '全部' }).focus()
    press('ArrowDown')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('外面那层也认方向键时只走一格', () => {
    const outer = vi.fn()
    render(
      <div onKeyDown={outer}>
        <Harness />
      </div>,
    )
    screen.getByRole('tab', { name: '全部' }).focus()
    press('ArrowRight')
    expect(outer).not.toHaveBeenCalled()
  })
})
