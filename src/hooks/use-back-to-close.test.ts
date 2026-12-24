// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { releaseOverlayLayers } from '@/lib/overlay-history'

import { useBackToClose } from './use-back-to-close'

/** jsdom 退历史不一定发 popstate：手动发一下，模拟系统返回 / 自己退的那下落地。 */
function popstate() {
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
}

/** 历史是这一拍结束后一次补齐的。 */
const settle = () => act(async () => {})

function layer(onClose = vi.fn(), initial = true) {
  const hook = renderHook(({ open }) => useBackToClose(open, onClose), {
    initialProps: { open: initial },
  })
  return { ...hook, onClose, set: (open: boolean) => hook.rerender({ open }) }
}

describe('useBackToClose', () => {
  let push: ReturnType<typeof vi.spyOn>
  let go: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    push = vi.spyOn(window.history, 'pushState')
    go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
  })

  afterEach(() => {
    releaseOverlayLayers()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('开着时压一层历史，系统返回 = 关它', async () => {
    const viewer = layer()
    await settle()
    expect(push).toHaveBeenCalledTimes(1)

    act(popstate)
    expect(viewer.onClose).toHaveBeenCalledTimes(1)
  })

  it('叠着开时，返回一次只关最上面那层', async () => {
    const viewer = layer()
    const sheet = layer()
    await settle()

    act(popstate)
    expect(sheet.onClose).toHaveBeenCalledTimes(1)
    expect(viewer.onClose).not.toHaveBeenCalled()

    act(popstate)
    expect(viewer.onClose).toHaveBeenCalledTimes(1)
  })

  it('用界面关掉时把那一层退回去，且那一下不关别的层', async () => {
    const viewer = layer()
    const sheet = layer()
    await settle()
    sheet.set(false)
    await settle()
    expect(go).toHaveBeenCalledExactlyOnceWith(-1)

    // 退回那一下的 popstate 被吞掉，大图还开着。
    act(popstate)
    expect(viewer.onClose).not.toHaveBeenCalled()

    act(popstate)
    expect(viewer.onClose).toHaveBeenCalledTimes(1)
  })

  it('两层一起关（删图连带关菜单）：一次退两层', async () => {
    const viewer = layer()
    const sheet = layer()
    await settle()
    sheet.set(false)
    viewer.set(false)
    await settle()
    expect(go).toHaveBeenCalledExactlyOnceWith(-2)
  })

  it('一层关掉、另一层同一拍打开（「＋」→ 素材库）：接着用那层历史，不退不压', async () => {
    const menu = layer()
    const picker = layer(vi.fn(), false)
    await settle()
    menu.set(false)
    picker.set(true)
    await settle()
    expect(go).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledTimes(1)

    act(popstate)
    expect(picker.onClose).toHaveBeenCalledTimes(1)
  })

  it('退历史还没落地就开了另一层：等落地再压，返回仍只关它', async () => {
    const menu = layer()
    const picker = layer(vi.fn(), false)
    await settle()
    menu.set(false)
    await settle()
    picker.set(true)
    await settle()
    expect(push).toHaveBeenCalledTimes(1)

    act(popstate)
    expect(push).toHaveBeenCalledTimes(2)
    expect(picker.onClose).not.toHaveBeenCalled()

    act(popstate)
    expect(picker.onClose).toHaveBeenCalledTimes(1)
  })

  it('从浮层里换页：放掉那一层，关的时候不退历史（退了会把换页一起退掉）', async () => {
    const viewer = layer()
    await settle()
    releaseOverlayLayers()
    viewer.set(false)
    await settle()
    expect(go).not.toHaveBeenCalled()
  })

  it.each([
    ['新标签页打开（⌘ 点）', { metaKey: true }, 1],
    ['普通点（换页）', {}, 0],
  ])('点站内链接：%s', async (_name, init, closed) => {
    const { onClose } = layer()
    await settle()
    const link = document.createElement('a')
    link.href = '/zh/gallery'
    // jsdom 不会真的换页；拦在最外层，⛔ 在链接上拦（会被当成有人接管了这一下）。
    const stay = (event: Event) => event.preventDefault()
    window.addEventListener('click', stay)
    document.body.append(link)
    link.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, ...init }),
    )
    window.removeEventListener('click', stay)

    act(popstate)
    expect(onClose).toHaveBeenCalledTimes(closed)
  })
})
