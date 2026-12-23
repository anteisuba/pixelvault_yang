// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { StudioOperatorMessageEntry } from '@/types/studio-assistant-operator'

/** 正在写的那一条自己跟着字走，读会话的那些地方不动。⚠ store 是模块级单例，每例换新。 */
type Store = typeof import('@/hooks/use-studio-operator-store')
type Thread = typeof import('./use-studio-operator-thread')

let store: Store
let thread: Thread

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  store = await import('@/hooks/use-studio-operator-store')
  thread = await import('./use-studio-operator-thread')
})
afterEach(() => vi.useRealTimers())

const held = () => thread.heldOperatorThread(store.getOperatorState())
const write = (delta: string) =>
  store.appendOperatorStreamingMessage('reply', delta)

describe('heldOperatorThread', () => {
  it('同一条只多写了几个字：还是上一份', () => {
    write('先定')
    const before = held()
    write('构图')
    write('，再写光。')
    expect(held()).toBe(before)
    // 真实状态照常往前走。
    expect(store.getOperatorState()).not.toBe(before)
  })

  it('「想」长出来第一段才换新，接着长不换', () => {
    store.appendOperatorPending('reply')
    const waiting = held()
    store.appendOperatorThinking('reply', '看设定', undefined)
    const thinking = held()
    expect(thinking).not.toBe(waiting)
    store.appendOperatorThinking('reply', '，再看光', undefined)
    expect(held()).toBe(thinking)
  })

  it.each([
    ['第一个字到了', () => write('好')],
    [
      '多了一句「我的想法」',
      () => store.appendOperatorThought('reply', '先看看'),
    ],
    ['定稿', () => store.finalizeOperatorMessage('reply', '好的。')],
    [
      '来了新的一条',
      () =>
        store.appendOperatorEntry({
          kind: 'message',
          id: 'other',
          text: '另一条',
        }),
    ],
    ['状态变了', () => store.setOperatorStatus('working')],
  ])('%s：换新', (_name, change) => {
    store.appendOperatorPending('reply')
    const before = held()
    change()
    expect(held()).not.toBe(before)
    expect(held()).toBe(store.getOperatorState())
  })
})

describe('读法', () => {
  it('读会话的不跟着字重渲，正在写的那一条读到最新的字', () => {
    write('先定')
    const entry = store
      .getOperatorState()
      .entries.at(-1) as StudioOperatorMessageEntry
    let threadRenders = 0
    renderHook(() => {
      threadRenders += 1
      return thread.useStudioOperatorThread()
    })
    const live = renderHook(() => thread.useLiveOperatorMessage(entry)).result
    const before = threadRenders

    act(() => {
      write('构图')
      vi.advanceTimersByTime(16)
    })
    act(() => {
      write('。')
      vi.advanceTimersByTime(16)
    })
    expect(live.current.text).toBe('先定构图。')
    expect(threadRenders).toBe(before)
  })

  it('写完了：给什么就是什么，⛔ 再去 store 里找', () => {
    write('先定')
    act(() => store.finalizeOperatorMessage('reply', '先定构图。'))
    const done: StudioOperatorMessageEntry = {
      kind: 'message',
      id: 'reply',
      text: '改写过的那句',
    }
    const live = renderHook(() => thread.useLiveOperatorMessage(done)).result
    expect(live.current).toBe(done)
  })
})
