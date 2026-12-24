// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { pushOverlayLayer } from '@/lib/overlay-history'

const nextRouter = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))

vi.mock('next-intl/navigation', () => ({
  createNavigation: () => ({ useRouter: () => nextRouter }),
}))

import { useRouter } from './navigation'

describe('useRouter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('大图开着时 push 走：接着关大图，⛔ 把换页退回来', async () => {
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
    const closeByUi = pushOverlayLayer(() => {})
    await Promise.resolve()
    const { result } = renderHook(() => useRouter())

    result.current.push('/studio/image?remix=1')
    closeByUi()
    await Promise.resolve()

    expect(nextRouter.push).toHaveBeenCalledWith('/studio/image?remix=1')
    expect(go).not.toHaveBeenCalled()
  })

  it('重渲染还是同一个 router', () => {
    const { result, rerender } = renderHook(() => useRouter())
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })
})
