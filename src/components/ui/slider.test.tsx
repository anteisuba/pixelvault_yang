import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { Slider } from './slider'

/** jsdom 不排版：轨道固定在 x = 0–200。 */
beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: 200,
    top: 0,
    bottom: 6,
    width: 200,
    height: 6,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
  // Radix 用它量拇指尺寸。
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.setPointerCapture = vi.fn()
  HTMLElement.prototype.releasePointerCapture = vi.fn()
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true)
})

function dragPastRightEnd(stretch?: boolean) {
  const { container } = render(
    <Slider
      min={0}
      max={10}
      value={[5]}
      aria-label="步数"
      {...(stretch === undefined ? {} : { stretch })}
    />,
  )
  const root = container.querySelector('[data-slot="slider"]') as HTMLElement
  const track = container.querySelector(
    '[data-slot="slider-track"]',
  ) as HTMLElement
  fireEvent.pointerDown(root, { clientX: 190, pointerId: 1, button: 0 })
  fireEvent.pointerMove(root, { clientX: 260, pointerId: 1 })
  return { root, track, container }
}

describe('Slider · 名字', () => {
  it('`aria-label` 落在拇指上（读屏读到的那个 slider），⛔ 留在外层', () => {
    const { container } = render(
      <Slider min={0} max={10} value={[5]} aria-label="步数" />,
    )
    expect(screen.getByRole('slider', { name: '步数' })).toBe(
      container.querySelector('[data-slot="slider-thumb"]'),
    )
    expect(container.querySelector('[data-slot="slider"]')).not.toHaveAttribute(
      'aria-label',
    )
  })
})

describe('Slider · 拖过头的橡皮筋（owner 2026-10-08 B）', () => {
  it('拉过右端：条从左端往右拉长、变细，圆钮跟着出去', () => {
    const { track, container } = dragPastRightEnd()
    expect(track.style.transformOrigin).toBe('left center')
    expect(track.style.transform).toMatch(/^scale\(1\.\d+, 0\.\d+\)$/)
    const thumb = container.querySelector(
      '[data-slot="slider-thumb"]',
    ) as HTMLElement
    expect(thumb.style.transform).toBe('translateX(18px)')
  })

  it('stretch={false}（笔刷、时间线缩放）拉过头也不变形', () => {
    const { track } = dragPastRightEnd(false)
    expect(track.style.transform).toBe('')
  })
})

describe('Slider · 外观（ui-spec §9「滑杆」）', () => {
  function renderLook(look?: 'bar' | 'thumb') {
    const { container } = render(
      <Slider min={0} max={10} value={[5]} aria-label="步数" look={look} />,
    )
    return {
      track: container.querySelector(
        '[data-slot="slider-track"]',
      ) as HTMLElement,
      thumb: container.querySelector(
        '[data-slot="slider-thumb"]',
      ) as HTMLElement,
    }
  }

  it('缺省是胖条：轨道 16 高，钮不画出来', () => {
    const { track, thumb } = renderLook()
    expect(track.className).toContain('data-[orientation=horizontal]:h-4')
    expect(thumb.className).not.toContain('border')
    expect(thumb.className).not.toContain('bg-background')
  })

  it('look="thumb" 留着细条 + 圆钮', () => {
    const { track, thumb } = renderLook('thumb')
    expect(track.className).not.toContain('data-[orientation=horizontal]:h-4')
    expect(thumb.className).toContain('bg-background')
  })
})
