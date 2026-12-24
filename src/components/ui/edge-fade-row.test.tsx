import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { stubBrowserLayout } from '@/test/browser-stubs'

import { EdgeFadeRow } from './edge-fade-row'

const FADE = 'mask-l-from-transparent'

function widths(client: number, scroll: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(client)
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scroll)
}

beforeEach(() => stubBrowserLayout())
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('EdgeFadeRow', () => {
  it('放不下：右缘淡出；滑到头就不淡了', () => {
    widths(200, 320)
    render(<EdgeFadeRow data-testid="row">药丸</EdgeFadeRow>)
    const row = screen.getByTestId('row')
    expect(row).toHaveClass(FADE)
    act(() => {
      row.scrollLeft = 120
      row.dispatchEvent(new Event('scroll'))
    })
    expect(row).not.toHaveClass(FADE)
  })

  it('放得下：不淡', () => {
    widths(320, 320)
    render(<EdgeFadeRow data-testid="row">药丸</EdgeFadeRow>)
    expect(screen.getByTestId('row')).not.toHaveClass(FADE)
  })
})
