'use client'

import { useEffect, useSyncExternalStore } from 'react'

import {
  MOBILE_NAV_LAST_CHAT_STORAGE_KEY,
  MOBILE_NAV_LAST_TOOL_STORAGE_KEY,
  MOBILE_NAV_RETURN_STORAGE_KEY,
  activeShellTool,
  isStudioBenchPath,
  isStudioChatPath,
} from '@/constants/navigation'

/**
 * 手机导航的本地记忆：**上次用的工具**（抽屉「工作台」那一行右边写着它）、**上次那段对话**
 * （抽屉「对话」回到它）、**进工作台之前站在哪页**。
 *
 * 纯本地偏好，不上服务端。读写全裹 try/catch：隐私窗口里 localStorage 会直接抛。
 */

const listeners = new Set<() => void>()

function read(key: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  if (read(key) === value) return
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 记不住而已，不影响导航。
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 上次用的工具 id（`SHELL_NAV_TOOLS` 的 id）；没用过 / 服务端渲染 = null。 */
export function useLastStudioToolId(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => read(MOBILE_NAV_LAST_TOOL_STORAGE_KEY),
    () => null,
  )
}

/** 工作台 ← 回到哪：进工作台之前最后站的那一页；没有记录 = null。 */
export function useMobileReturnPath(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => read(MOBILE_NAV_RETURN_STORAGE_KEY),
    () => null,
  )
}

/**
 * 抽屉「对话」回到哪：上次停在的那段对话（`/studio/c/<编号>`）；没有 = null（去 `/studio`
 * 开新的）。⛔ 每点一次就开一段新对话、刚才聊到哪找不回来；新对话有自己那颗键。
 */
export function useLastChatPath(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => read(MOBILE_NAV_LAST_CHAT_STORAGE_KEY),
    () => null,
  )
}

/** 跟着路由记：在工作台就记工具，不在就记这一页（工作台 ← 的去处）；对话页另记一份。 */
export function useRecordMobileNav(pathname: string): void {
  useEffect(() => {
    if (isStudioBenchPath(pathname)) {
      const tool = activeShellTool(pathname)
      if (tool) write(MOBILE_NAV_LAST_TOOL_STORAGE_KEY, tool.id)
      return
    }
    if (isStudioChatPath(pathname))
      write(MOBILE_NAV_LAST_CHAT_STORAGE_KEY, pathname)
    write(MOBILE_NAV_RETURN_STORAGE_KEY, pathname)
  }, [pathname])
}
