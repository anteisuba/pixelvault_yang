'use client'

import { useCallback, useEffect, useState } from 'react'
import { useReducedMotionConfig } from 'motion/react'

import {
  EDIT_DESK_MODE_PARAM,
  EDIT_DESK_MODE_VALUE,
} from '@/constants/edit-desk'
import { DURATION_MS } from '@/constants/motion'
import { studioShellRouteKind } from '@/lib/studio-shell-route'

/**
 * - `opening`：刚点开，台面从「剪辑台」那颗键长出来；
 * - `open`：开着。带着 `?mode=edit` 进来、库收起后露出来的都直接是它，不演；
 * - `closing`：正在退。台面还画着、助手还挂在台面里，但键盘与点按已经还给画布。
 */
export type EditDeskPhase = 'closed' | 'opening' | 'open' | 'closing'

interface EditDeskModeState {
  readonly phase: EditDeskPhase
  /** 从哪儿长出来、退回哪儿去（CSS `transform-origin`）；找不到那颗键就从正中。 */
  readonly origin: string | undefined
}

const NO_SEED: readonly string[] = []

/** 「剪辑台」那颗键的中心（视口坐标 = 台面坐标：台面是 `fixed inset-0`）。 */
function editDeskKeyOrigin(): string | undefined {
  const rect = document
    .querySelector('[data-edit-desk-key]')
    ?.getBoundingClientRect()
  return rect
    ? `${rect.left + rect.width / 2}px ${rect.top + rect.height / 2}px`
    : undefined
}

/**
 * ⚠ 地址只用 `history.replaceState` 改参，⛔ 不走 `router.push`：Next 的导航会让画布
 * 这棵树重挂，视口与选中就没了 —— 而「退出即回到刚才那个地方」正是剪辑台做成模式
 * 而不是新页的全部理由。URL 上仍然有 `?mode=edit`，刷新 / 分享都还在。
 */
function writeModeParam(mode: string | null): void {
  const url = new URL(window.location.href)
  if (mode) url.searchParams.set(EDIT_DESK_MODE_PARAM, mode)
  else url.searchParams.delete(EDIT_DESK_MODE_PARAM)
  window.history.replaceState(null, '', url.toString())
}

/** 剪辑台全屏模式的开合（S8 · spec §6）。 */
export function useEditDeskMode({
  initiallyOpen,
  pathname,
}: {
  readonly initiallyOpen: boolean
  readonly pathname: string
}) {
  const [mode, setMode] = useState<EditDeskModeState>({
    phase: initiallyOpen ? 'open' : 'closed',
    origin: undefined,
  })
  /** 「进剪辑台」带进来的那几张卡（台面开起来就先追加进 V 轨）。 */
  const [seed, setSeed] = useState(NO_SEED)
  const reduceMotion = useReducedMotionConfig()

  /**
   * ⚠ 演完没演完**只认定时器**（与角色页详情层同一条）：后台标签页里动画帧会停，
   * 动画的完成回调可能永远不来 —— 会留一层透明台面盖住画布。
   */
  const { phase } = mode
  useEffect(() => {
    if (phase !== 'opening' && phase !== 'closing') return undefined
    const full = phase === 'opening' ? DURATION_MS.slow : DURATION_MS.base
    const timer = window.setTimeout(
      () =>
        setMode((current) => ({
          ...current,
          phase: phase === 'opening' ? 'open' : 'closed',
        })),
      reduceMotion ? DURATION_MS.fast : full,
    )
    return () => window.clearTimeout(timer)
  }, [phase, reduceMotion])

  const open = useCallback((nodeIds: readonly string[] = NO_SEED) => {
    setSeed(nodeIds)
    // 还没退完又点开：同一层接着往回走，⛔ 重新挂一次。
    const origin = editDeskKeyOrigin()
    setMode((current) =>
      current.phase === 'open' ? current : { phase: 'opening', origin },
    )
    writeModeParam(EDIT_DESK_MODE_VALUE)
  }, [])

  const close = useCallback(() => {
    setSeed(NO_SEED)
    const origin = editDeskKeyOrigin()
    setMode((current) =>
      current.phase === 'closed' ? current : { phase: 'closing', origin },
    )
    writeModeParam(null)
  }, [])

  const consumeSeed = useCallback(() => setSeed(NO_SEED), [])

  /**
   * 台面此刻是否真的画出来。从外壳里点开库（画廊 / 素材 / 我的主页…）是软跳转 + 拦截
   * 路由：画布留在 `children` 里**不卸载**，库在 `@library` 那一格叠上来（见
   * `(shell)/layout.tsx`）。而台面是 portal 到 body 的 `fixed inset-0
   * z-canvas-workspace` —— 不卸掉它就盖在库上面，地址栏已经是 /library/… 屏幕上还是
   * 剪辑台（2026-11-17 生产实测）。所以库叠着时当场卸掉、不演退场；模式不清，后退回
   * 画布时那条历史记录本来就带 `?mode=edit`，台面原样回来。
   */
  const covered = studioShellRouteKind(pathname) === 'library'

  return {
    ...mode,
    /** 模式还占着（正在退也算）：助手只挂在台面里那一份，⛔ 画布同时再挂一份。 */
    active: phase !== 'closed',
    visible: phase !== 'closed' && !covered,
    /** 键盘归台面管（正在退就已经还给画布）。 */
    ownsKeyboard: (phase === 'opening' || phase === 'open') && !covered,
    seed,
    open,
    close,
    consumeSeed,
  }
}
