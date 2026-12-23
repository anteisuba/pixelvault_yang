import { describe, expect, it, vi } from 'vitest'

const motion = vi.hoisted(() => ({
  options: null as null | {
    duration: number
    ease: number[]
    onUpdate(progress: number): void
    onComplete(): void
  },
  stop: vi.fn(),
}))

vi.mock('motion/react', () => ({
  animate: vi.fn((_from, _to, options) => {
    motion.options = options
    return { stop: motion.stop }
  }),
}))

import { NODE_STUDIO_CANVAS } from '@/constants/node-studio'

import {
  animateCanvasMove,
  canvasMinimapScreenRect,
  fitCanvasProject,
  isCanvasContentLost,
  locateCanvasNode,
} from './node-canvas-camera'

const stage = { width: 1383, height: 900 }

describe('locateCanvasNode', () => {
  it('centers a card face in the sidebar safe area without changing 90% zoom', () => {
    const node = { x: 500, y: 200, width: 320, height: 180 + 22 / 0.9 }
    const target = locateCanvasNode(stage, node, 0.9, 346)

    expect(target.zoom).toBe(0.9)
    expect(target.x + (node.x + node.width / 2) * target.zoom).toBe(856.5)
    expect(target.y + (node.y + 90) * target.zoom + 22).toBe(389)
  })

  it('raises only a card narrower than 160 screen pixels to 100%', () => {
    const node = { x: 50, y: 40, width: 150, height: 100 + 22 / 0.9 }
    expect(locateCanvasNode(stage, node, 0.9, 72).zoom).toBe(1)
    expect(locateCanvasNode(stage, { ...node, width: 180 }, 0.9, 72).zoom).toBe(
      0.9,
    )
  })

  it('shrinks a card and its chrome to the available height', () => {
    const node = { x: 50, y: 40, width: 600, height: 300 + 22 }
    const target = locateCanvasNode({ width: 600, height: 500 }, node, 1, 72)
    expect(target.zoom).toBeCloseTo(190 / 300)
  })
})

/** 卡面（含卡名）落在屏幕上的那一块。 */
function onScreen(
  view: { x: number; y: number; zoom: number },
  nodes: readonly { x: number; y: number; width: number; height: number }[],
) {
  return {
    left: Math.min(...nodes.map((node) => view.x + node.x * view.zoom)),
    top: Math.min(...nodes.map((node) => view.y + node.y * view.zoom)),
    right: Math.max(
      ...nodes.map((node) => view.x + (node.x + node.width) * view.zoom),
    ),
    // 量到的高里有 22 是卡名行，它不跟缩放。
    bottom: Math.max(
      ...nodes.map(
        (node) => view.y + 22 + (node.y + node.height - 22) * view.zoom,
      ),
    ),
  }
}

describe('fitCanvasProject', () => {
  const board = [
    { x: 0, y: 0, width: 320, height: 202 },
    { x: 1680, y: 820, width: 320, height: 202 },
  ]

  it('整张项目落在看得见的那一块里：顶栏、底栏、左侧面板都扣掉，最大 100%', () => {
    const target = fitCanvasProject(stage, board, 1)
    const box = onScreen(target, board)
    expect(target.zoom).toBeCloseTo((1383 - 16 * 2 - 24 * 2) / 2000)
    expect(box.left).toBeCloseTo(16 + 24)
    expect(box.right).toBeCloseTo(1383 - 16 - 24)
    expect(box.top).toBeGreaterThanOrEqual(64 + 24)
    expect(box.bottom).toBeLessThanOrEqual(900 - 76 - 24)

    const narrow = onScreen(fitCanvasProject(stage, board, 1, 294), board)
    expect(narrow.left).toBeGreaterThanOrEqual(294 + 24)
    expect(narrow.right).toBeLessThanOrEqual(1383 - 16 - 24)

    const single = fitCanvasProject(
      stage,
      [{ x: 100, y: 100, width: 320, height: 202 }],
      1,
    )
    expect(single.zoom).toBe(1)
  })

  it('卡名行不跟缩放：缩小之后最上面那张的名字仍在顶栏下面', () => {
    const tall = [{ x: 0, y: 0, width: 200, height: 2022 }]
    const target = fitCanvasProject({ width: 1000, height: 600 }, tall, 1)
    expect(target.zoom).toBe(NODE_STUDIO_CANVAS.minZoom)
    expect(onScreen(target, tall).top).toBeCloseTo(64 + 24)
  })

  it('空项目停在 100% 正中；太宽的图停在手动缩放的下限，从左上对齐而不是两头各切一半', () => {
    expect(fitCanvasProject(stage, [], 1)).toEqual({
      x: 691.5,
      y: 450,
      zoom: 1,
    })
    const strip = [
      { x: 0, y: 0, width: 320, height: 202 },
      { x: 5680, y: 0, width: 320, height: 202 },
    ]
    const wide = fitCanvasProject(stage, strip, 1)
    // 2026-11-18 之前这里是 1183/5000≈0.24（打开项目 13% 的来源）；现在与底栏「适应」
    // 同一个下限 NODE_STUDIO_CANVAS.minZoom。
    expect(wide.zoom).toBe(NODE_STUDIO_CANVAS.minZoom)
    expect(onScreen(wide, strip).left).toBeCloseTo(16 + 24)
  })

  it('caps at fitViewMaxZoom for a lone small card', () => {
    const tiny = fitCanvasProject(
      stage,
      [{ x: 0, y: 0, width: 100, height: 80 }],
      1,
    )
    expect(tiny.zoom).toBe(NODE_STUDIO_CANVAS.fitViewMaxZoom)
  })

  it('够到右下角小地图的往上让；上面放不下就往左让 —— 缩放不变', () => {
    // 1440 的屏、对话栏开着：画布 976 宽，小地图让到底栏上方。
    const bench = { width: 976, height: 884 }
    const minimap = canvasMinimapScreenRect(bench)
    expect(minimap.y).toBe(884 - 72 - 128 - 12)

    // 一张镜头卡 + 下面 1180 宽的镜头表。
    const table = [
      { x: 0, y: 0, width: 320, height: 202 },
      { x: 0, y: 480, width: 1180, height: 187 },
    ]
    const wide = fitCanvasProject(bench, table, 1)
    expect(wide.zoom).toBeCloseTo((976 - 16 * 2 - 24 * 2) / 1180)
    expect(onScreen(wide, table).bottom).toBeLessThanOrEqual(minimap.y)
    expect(onScreen(wide, table).top).toBeGreaterThanOrEqual(64 + 24)

    const column = [{ x: 0, y: 0, width: 600, height: 1022 }]
    const tall = fitCanvasProject(bench, column, 1)
    expect(tall.zoom).toBeCloseTo((884 - 64 - 76 - 24 * 2 - 22) / 1000)
    expect(onScreen(tall, column).right).toBeLessThanOrEqual(minimap.x)
    expect(onScreen(tall, column).left).toBeGreaterThanOrEqual(16 + 24)
  })
})

describe('isCanvasContentLost（「回到内容」出不出）', () => {
  const card = { x: 100, y: 100, width: 320, height: 202 }

  it('空画布不算丢', () => {
    expect(isCanvasContentLost(stage, { x: 0, y: 0, zoom: 1 }, [])).toBe(false)
  })

  it('有一张在视口里（含贴边一像素）就不算丢', () => {
    expect(isCanvasContentLost(stage, { x: 0, y: 0, zoom: 1 }, [card])).toBe(
      false,
    )
    // 卡右边缘正好落在 x=0
    expect(isCanvasContentLost(stage, { x: -420, y: 0, zoom: 1 }, [card])).toBe(
      false,
    )
  })

  it('全部平移 / 缩放出视口 = 丢了', () => {
    expect(
      isCanvasContentLost(stage, { x: -5000, y: 0, zoom: 1 }, [card]),
    ).toBe(true)
    expect(
      isCanvasContentLost(stage, { x: 0, y: 2000, zoom: 0.5 }, [card]),
    ).toBe(true)
  })
})

it('moves pan and zoom together, then settles before selection', () => {
  const events: string[] = []
  const onUpdate = vi.fn(() => events.push('viewport'))
  const onSelected = vi.fn(() => events.push('selected'))
  const controls = animateCanvasMove(
    { x: 0, y: 20, zoom: 0.9 },
    { x: 100, y: 200, zoom: 1 },
    onUpdate,
    onSelected,
  )

  expect(motion.options?.duration).toBe(0.32)
  expect(motion.options?.ease).toEqual([0.22, 1, 0.36, 1])
  expect(onSelected).not.toHaveBeenCalled()
  motion.options?.onUpdate(0.5)
  expect(onUpdate).toHaveBeenLastCalledWith({ x: 50, y: 110, zoom: 0.95 })
  expect(onSelected).not.toHaveBeenCalled()
  motion.options?.onComplete()
  expect(onUpdate).toHaveBeenLastCalledWith({ x: 100, y: 200, zoom: 1 })
  expect(events).toEqual(['viewport', 'viewport', 'selected'])
  controls.stop()
  expect(motion.stop).toHaveBeenCalledOnce()
})
