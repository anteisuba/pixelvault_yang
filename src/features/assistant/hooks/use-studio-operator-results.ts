'use client'

/**
 * **结果卡的回流那一半**（v2 §6，commit #10）。
 *
 * 「确认生成」那一刻时间线里已经落了一张**生成中**的结果卡
 * （`confirmGeneration` → `appendOperatorPendingResult`）。这颗 hook 把宿主那条
 * 在飞回流写回那张卡上：张数（「正在出图 · 1 / 3」）→ 缩略图 + 「已入库」。
 *
 * ── ⛔ 没有新轮询器 ────────────────────────────────────────────────
 * 数据来自宿主契约的 `resultRun`（工作台那边就是 `useStudioGen` 的 `activeRun`，
 * 图片档 await 到完成、视频档后台轮询往 item 上落）。这里一个 timer 都没起 ——
 * 多一条轮询就是多一条会与既有那条抢状态的路。
 *
 * ── ⚠ 「这一批是不是那张卡的」：核对提交时的归属 ────────────────────
 * 卡落下的那一瞬间，`resultRun` 里装的多半还是**上一批**（已经跑完的那一批）。
 * 直接拿它填卡的表现是：点完「确认生成」，卡上立刻出现了上一轮的三张图。
 * 所以这里核对账号工作区、线程与 pending 卡的完整 owner；极速完成也能认账，
 * ⛔ 不按 run id 认（视频档的队列会复用同一个 run id）。
 *
 * ── ⚠ 那一枪没打出去也要有交代 ───────────────────────────────────
 * 生成键有自己的闸（模型必选 / 提示词长度 / 参考图能力 / 视频队列上限），被挡下时
 * 根本不会有新的一批。没有 TTL 的话那张卡会**永远转着** —— 本仓最讨厌的那种失败。
 * 到点了就把卡撤掉、落一行系统行说清楚。
 */

import { useEffect, useRef } from 'react'

import { STUDIO_OPERATOR_CLAIM_TTL_MS } from '@/constants/studio-assistant-operator'
import {
  appendOperatorEntry,
  clearOperatorPendingResult,
  dropOperatorPendingResult,
  getOperatorState,
  nextOperatorEntryId,
  updateOperatorResult,
  useStudioOperatorSelector,
  type StudioOperatorState,
} from '@/hooks/use-studio-operator-store'
import type { StudioOperatorResultRun } from '@/types/studio-assistant-operator'

type PendingResultBinding = Pick<
  StudioOperatorState,
  'threadScope' | 'localThreadId'
> & { pendingResultId: string }

function isCurrentPendingResult(binding: PendingResultBinding): boolean {
  const current = getOperatorState()
  return (
    binding.threadScope !== null &&
    current.threadScope === binding.threadScope &&
    current.localThreadId === binding.localThreadId &&
    current.pendingResultId === binding.pendingResultId
  )
}

function pendingResultBindingKey(binding: PendingResultBinding): string {
  return JSON.stringify([
    binding.threadScope,
    binding.localThreadId,
    binding.pendingResultId,
  ])
}

/**
 * 撤掉那张转不动的卡，并留下一行交代。
 * ⭐ 有原因就把原因说出来（2026-09-24 真机：服务商审核拦下，线程里只写「这一批
 * 没有出图」，用户不知道该改提示词还是换模型）。
 */
function failPendingResult(id: string, reason?: string): void {
  // ⭐ 撤卡之前把原参数取下来：失败行尾「重试 / 换个模型」要用（P4 第 2 项）。
  const failed = getOperatorState().entries.find(
    (entry) => entry.kind === 'result' && entry.id === id,
  )
  const retry = failed?.kind === 'result' ? failed.request : undefined
  dropOperatorPendingResult(id)
  appendOperatorEntry({
    kind: 'system',
    id: nextOperatorEntryId('sys'),
    ...(reason
      ? { code: 'generationFailedWithReason', subject: reason }
      : { code: 'generationFailed' }),
    ...(retry ? { retry } : {}),
  })
}

export function useStudioOperatorResults(
  run: StudioOperatorResultRun | undefined,
): void {
  const pendingResultId = useStudioOperatorSelector(
    (state) => state.pendingResultId,
  )
  const threadScope = useStudioOperatorSelector((state) => state.threadScope)
  const localThreadId = useStudioOperatorSelector(
    (state) => state.localThreadId,
  )
  const hasCurrentSource =
    run?.owner?.threadScope === threadScope &&
    run?.owner?.localThreadId === localThreadId &&
    run?.owner?.pendingResultId === pendingResultId
  /**
   * 已经认下批次的 pending 卡身份；切台后仍能区分回流中断与未启动。
   *
   * ⚠ 走 ref 不走 state：认账这件事**不改变任何画面**（卡上画什么全由 store 里
   * 那条条目说了算），为它多跑一轮渲染是白烧的。TTL 那条到点时同步读它就够。
   * ⚠ 同步写在 effect 里（本仓 latest-ref 的既有写法）：render 阶段改 ref 会被
   *   `react-hooks/refs` 拦下来。
   */
  const boundRef = useRef(new Set<string>())

  useEffect(() => {
    if (!pendingResultId || !run) return
    const binding = { threadScope, localThreadId, pendingResultId }
    if (!isCurrentPendingResult(binding)) return
    if (!hasCurrentSource) return
    const bindingKey = pendingResultBindingKey(binding)
    if (!run.settled) {
      boundRef.current.add(bindingKey)
      updateOperatorResult(pendingResultId, {
        total: run.total,
        completed: run.completed,
      })
      return
    }
    if (run.items.length === 0) {
      // 一张都没出来 —— ⛔ 不画一张每一格都是空的结果卡（见系统码头注）。
      failPendingResult(pendingResultId, run.failureReason)
    } else {
      /**
       * ⚠ **部分失败照样入库**：出来几张就写几张（`completed` 与 `total` 都如实
       * 写上去），⛔ 不因为掉了一张就把整批判成失败 —— 那几张是真的已经在库里了。
       */
      updateOperatorResult(pendingResultId, {
        total: run.total,
        completed: run.completed,
        items: run.items,
        storedAt: new Date().toISOString(),
      })
      clearOperatorPendingResult()
    }
    boundRef.current.delete(bindingKey)
  }, [pendingResultId, threadScope, localThreadId, hasCurrentSource, run])

  useEffect(() => {
    if (!pendingResultId) return
    const binding = { threadScope, localThreadId, pendingResultId }
    if (!isCurrentPendingResult(binding)) return
    const timer = window.setTimeout(() => {
      // ⚠ 到点了再核两件事：线程可能已经被＋新对话清了；
      //   而已经开跑的那一批**不算超时**（视频档跑几分钟是常态，等它结账）。
      if (!isCurrentPendingResult(binding)) return
      const bindingKey = pendingResultBindingKey(binding)
      if (boundRef.current.has(bindingKey)) {
        if (hasCurrentSource) return
        dropOperatorPendingResult(pendingResultId)
        appendOperatorEntry({
          kind: 'system',
          id: nextOperatorEntryId('sys'),
          code: 'generationResultInterrupted',
        })
        boundRef.current.delete(bindingKey)
        return
      }
      failPendingResult(pendingResultId)
    }, STUDIO_OPERATOR_CLAIM_TTL_MS)
    return () => window.clearTimeout(timer)
  }, [pendingResultId, threadScope, localThreadId, hasCurrentSource])
}
