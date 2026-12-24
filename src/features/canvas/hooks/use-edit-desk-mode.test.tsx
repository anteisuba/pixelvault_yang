import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DURATION_MS } from '@/constants/motion'
import { ROUTES } from '@/constants/routes'

import { useEditDeskMode } from './use-edit-desk-mode'

const CANVAS: string = ROUTES.STUDIO_NODE
const LIBRARY: string = ROUTES.LIBRARY

function mount(initiallyOpen = false) {
  return renderHook(
    ({ pathname }: { pathname: string }) =>
      useEditDeskMode({ initiallyOpen, pathname }),
    { initialProps: { pathname: CANVAS } },
  )
}

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const modeParam = () => new URLSearchParams(window.location.search).get('mode')

beforeEach(() => {
  vi.useFakeTimers()
  window.history.replaceState(null, '', CANVAS)
})
afterEach(() => vi.useRealTimers())

describe('useEditDeskMode', () => {
  it('关：地址和键盘当场还给画布，台面与助手留到退完才卸', () => {
    const { result } = mount()
    act(() => result.current.open(['v1']))
    expect(result.current).toMatchObject({ phase: 'opening', seed: ['v1'] })
    expect(result.current.ownsKeyboard).toBe(true)
    expect(modeParam()).toBe('edit')
    wait(DURATION_MS.slow)
    expect(result.current.phase).toBe('open')

    act(() => result.current.close())
    expect(modeParam()).toBeNull()
    expect(result.current).toMatchObject({
      visible: true,
      active: true,
      ownsKeyboard: false,
    })
    wait(DURATION_MS.base)
    expect(result.current).toMatchObject({ visible: false, active: false })
  })

  it('还没退完又点开：回到开着，之前那个计时不会再把它卸掉', () => {
    const { result } = mount(true)
    act(() => result.current.close())
    wait(DURATION_MS.base / 2)
    act(() => result.current.open())
    wait(DURATION_MS.base)
    expect(result.current.visible).toBe(true)
    wait(DURATION_MS.slow)
    expect(result.current.phase).toBe('open')
  })

  it('库叠上来当场卸、不演；收起库时原样露出来（⛔ 重演进场）', () => {
    const { result, rerender } = mount(true)
    rerender({ pathname: LIBRARY })
    expect(result.current).toMatchObject({ visible: false, active: true })
    rerender({ pathname: CANVAS })
    expect(result.current).toMatchObject({ visible: true, phase: 'open' })
  })
})
