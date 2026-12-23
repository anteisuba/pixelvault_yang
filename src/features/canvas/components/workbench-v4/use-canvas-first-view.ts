'use client'

/**
 * 打开项目后的第一眼：整张项目（含镜头表）放进看得见的那一块（`fitCanvasProject`）。
 *
 * 刚打开时布局还在落定 —— 对话栏的宽从本地读回来、卡逐张量出尺寸、镜头表最后才到。所以
 * 每变一次就重新适应一次，直到用户第一次按下 / 滚动 / 敲键。那之后视口是他的，⛔ 再动
 * （拖分隔线、收放对话栏都不重新适应）。
 *
 * ⚠ 工作台（`NodeWorkbenchV4`）自己也有一发，但它等「ReactFlow 里的节点 = 项目里的卡」：
 *   镜头表在画布上时多出一张，永远等不到，画布就停在原点、卡名压在项目胶囊底下。两边是
 *   同一个算式，没有镜头表时落在同一个视口上。
 */

import { useEffect, useEffectEvent } from 'react'
import { useReactFlow, useStoreApi, type Viewport } from '@xyflow/react'

import { fitCanvasProject, readCanvasCameraNodes } from './node-canvas-camera'

const INPUT_EVENTS = ['pointerdown', 'wheel', 'keydown'] as const

/** 差不到一个像素就算没动（卡高是取整量出来的）。 */
function sameTopAndZoom(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.y - b.y) <= 1 && Math.abs(a.zoom - b.zoom) <= 0.001
}

export function useCanvasFirstView(
  /** 换了项目 = 重新来一次。 */
  projectId: string | undefined,
  /** 安全区左界（`canvasShellSafeLeftPx`）。 */
  safeLeftPx: number | undefined,
): void {
  const store = useStoreApi()
  const { getViewport, setViewport } = useReactFlow()
  const readSafeLeft = useEffectEvent(() => safeLeftPx)

  useEffect(() => {
    const settling = new AbortController()
    const { signal } = settling
    let frame: number | null = null
    let placed = false
    let known = getViewport()

    const place = () => {
      frame = null
      const { width, height, nodeLookup, panZoom } = store.getState()
      const nodes = readCanvasCameraNodes(nodeLookup)
      if (!panZoom || width <= 0 || height <= 0 || !nodes) return
      const view = getViewport()
      const target = fitCanvasProject(
        { width, height },
        nodes,
        view.zoom,
        readSafeLeft(),
      )
      const there =
        sameTopAndZoom(view, target) && Math.abs(view.x - target.x) <= 1
      // 别处已经把镜头带走了（交接过来定位到某张卡）：⛔ 不抢。x 不比 —— 助手让位会
      // 自己平移它（`useKeepCanvasCenterOnYield`）。
      if (!there && !sameTopAndZoom(view, known)) {
        settling.abort()
        return
      }
      placed = true
      known = target
      if (!there) void setViewport(target)
    }
    const schedule = () => {
      frame ??= window.requestAnimationFrame(place)
    }

    const unsubscribe = store.subscribe((state, previous) => {
      if (
        state.width !== previous.width ||
        state.height !== previous.height ||
        state.nodes !== previous.nodes ||
        state.panZoom !== previous.panZoom
      ) {
        schedule()
      }
    })
    signal.addEventListener('abort', () => {
      unsubscribe()
      if (frame !== null) window.cancelAnimationFrame(frame)
    })
    for (const type of INPUT_EVENTS) {
      window.addEventListener(
        type,
        // 第一次还没落下之前的输入不算：项目还在读，人已经在对话里打字了。
        () => {
          if (placed) settling.abort()
        },
        { capture: true, passive: true, signal },
      )
    }
    schedule()
    return () => settling.abort()
  }, [projectId, store, getViewport, setViewport])
}
