'use client'

/**
 * 助手会话的读法：**正在写的那一条自己跟着字走，其余的都不动**。
 *
 * 流式时 store 每帧写一次正文。整块面板跟着重画，长对话里一帧要 20 毫秒上下，字就发涩。
 * 所以面板读 `useStudioOperatorThread`（同一条只多写了几个字时，拿到的还是上一份），
 * 那一行自己用 `useLiveOperatorMessage` 读最新的字。
 */

import {
  useStudioOperatorSelector,
  type StudioOperatorState,
} from '@/hooks/use-studio-operator-store'
import type {
  StudioOperatorMessageEntry,
  StudioOperatorThreadEntry,
} from '@/types/studio-assistant-operator'

/** 除了 `except` 里那几格，两份逐格相同（只比引用）。 */
function sameExcept<T extends object>(
  before: T,
  after: T,
  except: readonly (keyof T)[],
): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<
    keyof T
  >
  for (const key of keys) {
    if (!except.includes(key) && before[key] !== after[key]) return false
  }
  return true
}

/** 同一条还在写的话只多了几个字。⚠ 从没字到有字不算：排版（占位行、折叠）要跟着变。 */
function onlyWroteMore(
  before: StudioOperatorThreadEntry,
  after: StudioOperatorThreadEntry,
): boolean {
  if (before === after) return true
  if (before.kind !== 'message' || after.kind !== 'message') return false
  return (
    Boolean(before.streaming) &&
    Boolean(before.text.trim()) === Boolean(after.text.trim()) &&
    Boolean(before.thinking) === Boolean(after.thinking) &&
    sameExcept(before, after, ['text', 'thinking'])
  )
}

let held: StudioOperatorState | null = null

/** 与手上那份比，只是同一条多写了几个字 → 还给手上那份；其余一律换新。 */
export function heldOperatorThread(
  state: StudioOperatorState,
): StudioOperatorState {
  if (held === state) return held
  const same =
    held !== null &&
    held.entries.length === state.entries.length &&
    sameExcept(held, state, ['entries']) &&
    held.entries.every((entry, index) =>
      onlyWroteMore(entry, state.entries[index]),
    )
  if (!same || held === null) held = state
  return held
}

/** 会话的全部状态，逐字增量除外。⛔ 拿它读正在写的那条的字（会停在开头那几个字）。 */
export function useStudioOperatorThread(): StudioOperatorState {
  return useStudioOperatorSelector(heldOperatorThread)
}

function liveMessage(
  state: StudioOperatorState,
  entry: StudioOperatorMessageEntry,
): StudioOperatorMessageEntry {
  if (!entry.streaming) return entry
  const live = state.entries.find(
    (item) => item.kind === 'message' && item.id === entry.id,
  )
  return live?.kind === 'message' ? live : entry
}

/** 这一条此刻的样子：还在写就跟着字走，写完了就是传进来的那份。 */
export function useLiveOperatorMessage(
  entry: StudioOperatorMessageEntry,
): StudioOperatorMessageEntry {
  return useStudioOperatorSelector((state) => liveMessage(state, entry))
}

/** 只跟着「想」的那段走（正文在长时不动）。 */
export function useLiveOperatorThinking(
  entry: StudioOperatorMessageEntry | null,
): string | undefined {
  return useStudioOperatorSelector((state) =>
    entry ? liveMessage(state, entry).thinking : undefined,
  )
}
