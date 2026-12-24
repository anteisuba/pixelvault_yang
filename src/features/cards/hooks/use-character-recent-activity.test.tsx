import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CharacterRecentActivity } from '@/types/character-growth'

import { useCharacterRecentActivity } from './use-character-recent-activity'

type Reply =
  | { success: true; data: CharacterRecentActivity[] }
  | { success: false; error: string }

const api = vi.hoisted(() => ({
  calls: 0,
  reply: (() => {}) as (reply: unknown) => void,
}))
vi.mock('@/lib/api-client', () => ({
  getCharacterRecentActivityAPI: () => {
    api.calls += 1
    return new Promise((resolve) => {
      api.reply = resolve
    })
  },
}))

const ROW: CharacterRecentActivity = {
  cardId: 'rin',
  kind: 'journal',
  text: '今天学了一首新歌',
  fields: [],
  at: '2026-12-24T00:00:00.000Z',
}

const mount = (listReady = true) =>
  renderHook(
    (props: { listReady: boolean }) =>
      useCharacterRecentActivity({ enabled: true, ...props }),
    { initialProps: { listReady } },
  )
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const answer = async (reply: Reply) => {
  api.reply(reply)
  await pass(0)
}

describe('角色总览「最近」等不等它', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    api.calls = 0
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('600 毫秒之内到了：一直等着，到了一起出现', async () => {
    const { result } = mount()
    await pass(500)
    expect(result.current).toEqual({ rows: [], waiting: true })

    await answer({ success: true, data: [ROW] })
    expect(result.current).toEqual({ rows: [ROW], waiting: false })
  })

  it('从名单到了那一刻开始数，不是从打开页面', async () => {
    const { result, rerender } = mount(false)
    await pass(2_000)
    expect(result.current.waiting).toBe(false)

    rerender({ listReady: true })
    await pass(500)
    expect(result.current.waiting).toBe(true)
    await pass(100)
    expect(result.current.waiting).toBe(false)
  })

  it('超过 600 毫秒才到：这一次不插进来，下次进来直接有', async () => {
    const first = mount()
    await pass(600)
    await answer({ success: true, data: [ROW] })
    expect(first.result.current).toEqual({ rows: [], waiting: false })
    first.unmount()

    const second = mount()
    expect(second.result.current).toEqual({ rows: [ROW], waiting: false })
    expect(api.calls).toBe(1)
  })

  it('没拿到也算到了：不再等，也不重试', async () => {
    const { result } = mount()
    await pass(50)
    await answer({ success: false, error: 'offline' })
    expect(result.current).toEqual({ rows: [], waiting: false })
    await pass(5_000)
    expect(api.calls).toBe(1)
  })
})
