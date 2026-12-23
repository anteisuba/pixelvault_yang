import { renderHook } from '@testing-library/react'
import type { Viewport } from '@xyflow/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 一份最小的 ReactFlow store：尺寸、节点、视口。 */
const flow = vi.hoisted(() => {
  type Listener = (state: FlowState, previous: FlowState) => void
  interface FlowState {
    width: number
    height: number
    nodes: readonly unknown[]
    nodeLookup: Map<string, unknown>
    panZoom: object | null
  }
  const listeners = new Set<Listener>()
  const initial = (): FlowState => ({
    width: 0,
    height: 0,
    nodes: [],
    nodeLookup: new Map(),
    panZoom: {},
  })
  let state = initial()
  let viewport: Viewport = { x: 0, y: 0, zoom: 1 }
  const set = (patch: Partial<FlowState>) => {
    const previous = state
    state = { ...state, ...patch }
    listeners.forEach((listener) => listener(state, previous))
  }
  return {
    listeners,
    set,
    store: {
      getState: () => state,
      subscribe: (listener: Listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    helpers: {
      getViewport: () => viewport,
      setViewport: (next: Viewport) => {
        viewport = next
        return Promise.resolve(true)
      },
    },
    reset: () => {
      listeners.clear()
      state = initial()
      viewport = { x: 0, y: 0, zoom: 1 }
    },
  }
})

vi.mock('@xyflow/react', () => ({
  useStoreApi: () => flow.store,
  useReactFlow: () => flow.helpers,
}))

import { SHOT_TABLE_BOARD } from '@/constants/shot-spec'

import { fitCanvasProject, type CanvasCameraNode } from './node-canvas-camera'
import { useCanvasFirstView } from './use-canvas-first-view'

const CARD: CanvasCameraNode = { x: 0, y: 0, width: 320, height: 202 }
const TABLE: CanvasCameraNode = { x: 0, y: 480, width: 1180, height: 187 }

/** `null` = 还没量出尺寸。 */
function putNodes(nodes: Record<string, CanvasCameraNode | null>) {
  flow.set({
    nodes: Object.keys(nodes),
    nodeLookup: new Map(
      Object.entries(nodes).map(([id, rect]) => [
        id,
        {
          id,
          measured: rect ? { width: rect.width, height: rect.height } : {},
          internals: { positionAbsolute: { x: rect?.x ?? 0, y: rect?.y ?? 0 } },
        },
      ]),
    ),
  })
}

const nextFrame = () => vi.advanceTimersByTime(20)
const view = () => flow.helpers.getViewport()

describe('useCanvasFirstView', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    flow.reset()
  })
  afterEach(() => vi.useRealTimers())

  it('镜头表在画布上时也适应：等它量出尺寸，连它一起放进可见区', () => {
    renderHook(() => useCanvasFirstView('p1', 16))
    flow.set({ width: 976, height: 884 })
    putNodes({ n1: CARD, [SHOT_TABLE_BOARD.nodeId]: null })
    nextFrame()
    expect(view()).toEqual({ x: 0, y: 0, zoom: 1 })

    putNodes({ n1: CARD, [SHOT_TABLE_BOARD.nodeId]: TABLE })
    nextFrame()
    expect(view()).toEqual(
      fitCanvasProject({ width: 976, height: 884 }, [CARD, TABLE], 1, 16),
    )
  })

  it('还没人动手时布局又变了（对话栏的宽刚读回来）= 重新适应；动手之后不再动', () => {
    renderHook(() => useCanvasFirstView('p1', 16))
    flow.set({ width: 1376, height: 884 })
    putNodes({ n1: CARD, n2: { ...CARD, x: 1680 } })
    nextFrame()
    const first = view()

    flow.set({ width: 976 })
    nextFrame()
    const settled = view()
    expect(settled.zoom).toBeLessThan(first.zoom)

    window.dispatchEvent(new Event('pointerdown'))
    flow.set({ width: 700 })
    nextFrame()
    expect(view()).toEqual(settled)
    expect(flow.listeners.size).toBe(0)
  })

  it('项目还在读的时候人已经在打字：第一次照样要落下', () => {
    renderHook(() => useCanvasFirstView('p1', 16))
    window.dispatchEvent(new Event('keydown'))
    flow.set({ width: 976, height: 884 })
    putNodes({ n1: CARD })
    nextFrame()
    expect(view()).not.toEqual({ x: 0, y: 0, zoom: 1 })
  })

  it('别处已经把镜头带到某张卡上：不抢', () => {
    renderHook(() => useCanvasFirstView('p1', 16))
    void flow.helpers.setViewport({ x: -900, y: -300, zoom: 0.8 })
    flow.set({ width: 976, height: 884 })
    putNodes({ n1: CARD })
    nextFrame()
    expect(view()).toEqual({ x: -900, y: -300, zoom: 0.8 })
  })

  it('换项目 = 重新来一次', () => {
    const { rerender } = renderHook(({ id }) => useCanvasFirstView(id, 16), {
      initialProps: { id: 'p1' },
    })
    flow.set({ width: 976, height: 884 })
    putNodes({ n1: CARD })
    nextFrame()
    window.dispatchEvent(new Event('wheel'))
    void flow.helpers.setViewport({ x: 5, y: 5, zoom: 2 })

    rerender({ id: 'p2' })
    putNodes({ m1: { ...CARD, x: 4000 } })
    nextFrame()
    expect(view()).toEqual(
      fitCanvasProject(
        { width: 976, height: 884 },
        [{ ...CARD, x: 4000 }],
        2,
        16,
      ),
    )
  })
})
