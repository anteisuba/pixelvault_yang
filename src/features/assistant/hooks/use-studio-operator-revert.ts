'use client'

/**
 * **每轮的「撤销」**—— 撤回的唯一入口（owner 2026-09-24：「只留一个入口」）。
 *
 * 过程行上那一颗「撤销」把这一轮改的几格按 `inverse` 逆序退回去，线程里插一行
 * 系统行通报助手（拍板 18 的后半句）。⛔ 逐步撤销、字段还原、全部还原、连对话一起回、
 * 恢复到这一步 —— 都已删除。
 * ⚠ 这个 hook **不碰流**：表单按 `inverse` 还原，库写操作等待服务端撤销回执。
 */

import { useCallback, useRef } from 'react'

import {
  isRevertibleAssistantOperatorTool,
  ASSISTANT_OPERATOR_STEP_STATUS_IDS,
} from '@/constants/assistant-operator'
import {
  STUDIO_OPERATOR_FIELD_IDS,
  STUDIO_OPERATOR_FIELDS,
  studioOperatorChangeSubject,
  type StudioOperatorField,
} from '@/constants/studio-assistant-operator'
import { useStudioOperatorHost } from '@/contexts/studio-operator-host'
import { useStudioOperatorThread } from '@/features/assistant/hooks/use-studio-operator-thread'
import {
  appendOperatorEntry,
  clearOperatorChange,
  getOperatorState,
  markOperatorStepUndone,
  nextOperatorEntryId,
} from '@/hooks/use-studio-operator-store'
import {
  getOperatorStepField,
  revertOperatorStep,
  type StudioOperatorApplyContext,
} from '@/lib/studio-operator-apply'
import { flashAssistantTouchedField } from '@/lib/studio-operator-flash'
import type {
  StudioOperatorStepEntry,
  StudioOperatorThreadEntry,
} from '@/types/studio-assistant-operator'

/**
 * 落笔的那几只手 —— **由宿主提供**（P4-C）。
 *
 * ⭐ 实现搬到了两个宿主各自的文件里：工作台在
 * `features/assistant/hooks/use-studio-workbench-operator-host.ts`，LoRA 装配台在
 * `features/lora/hooks/use-lora-operator-host.ts`。这里只保留取用口，理由见
 * `contexts/studio-operator-host.tsx` 的头注 —— 撤销这条链原本 `useStudioForm()`，
 * 而 `/studio/lora` 故意不挂 `<StudioProvider>`，那条路上它会直接抛。
 *
 * ⚠ 留着这个名字（而不是让调用方直接 `useStudioOperatorHost().apply`）是因为它有
 * 两个调用方，而「应用与撤销共用同一份判据的两侧」这句话该在名字上看得见。
 */
export function useStudioOperatorApplyContext(): StudioOperatorApplyContext {
  return useStudioOperatorHost().apply
}

export interface UseStudioOperatorRevertResult {
  /**
   * 还原**这一轮**（P3-C，评价卡上那颗「还原这轮」）。
   * 收的是那一轮的 token（`StudioOperatorStepEntry.runKey`）。
   */
  revertRound(runKey: string): Promise<void>
  /** 那一轮有几处可还原 —— 按钮上写的那个数；0 时按钮不该出现。 */
  countRoundChanges(runKey: string): number
  /**
   * checkpoint 薄卡上「已改 3 项：模型 · 提示词 · 参考图」后半句的**词表 key**（2026-09-12 实测第 9 步）。
   *
   * ⚠ 去重且表单那几格按 `STUDIO_OPERATOR_FIELDS` 排：同一轮里同一个字段被改两次
   * 时列两遍，用户会以为助手动了四处。
   *
   * ⭐ 它取代了原来只读登记簿的 `roundFields`，病根就是那次实测：薄卡上的数来自
   * `countRoundChanges`（数**可撤的步**），名字来自 `roundFields`（读**登记簿**），
   * 而记规则 / 标审核态 / 素材库四条按设计不进登记簿 —— 冒号后面因此是空的。
   * 这一条把两边合到一处：有登记簿那一格的走 `field.*`，后果落在库里的走
   * `changeSubject.*`（见 `STUDIO_OPERATOR_CHANGE_SUBJECT_BY_TOOL`）。
   * ⚠ 返回的是 key 不是人话：翻译在组件里做，hook 不碰 `useTranslations`。
   */
  roundChangeLabelKeys(runKey: string): readonly string[]
}

/**
 * 一条日志**能不能撤**。
 *
 * ⚠ 判据是 `isRevertibleAssistantOperatorTool`（切片 3a 换的），⛔ 不再是
 * 「不是读类」：花钱档出现之后两者不再是同一件事 —— `request_generation` 既不是
 * 读类，也没有任何东西可撤（钱已经花出去了，服务端那一步什么都没应用）。用旧判据
 * 的表现是那条日志上挂着一颗撤销钮，点下去什么都不会发生。
 * 与 `StudioOperatorLogItem` 里 `canUndo` 的判据逐字同源。
 */
function isRevertableStepEntry(entry: StudioOperatorThreadEntry): boolean {
  return (
    entry.kind === 'step' &&
    !entry.undone &&
    entry.step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.done &&
    isRevertibleAssistantOperatorTool(entry.step.tool)
  )
}

export function useStudioOperatorRevert(): UseStudioOperatorRevertResult {
  const applyContext = useStudioOperatorApplyContext()
  const operatorState = useStudioOperatorThread()
  const revertingRounds = useRef(new Set<string>())
  const { threadScope, localThreadId } = operatorState
  const isCurrentThread = useCallback(() => {
    const current = getOperatorState()
    return (
      threadScope !== null &&
      current.threadScope === threadScope &&
      current.localThreadId === localThreadId
    )
  }, [threadScope, localThreadId])

  /**
   * 还原**这一轮**（P3-C，评价卡上那颗「还原这轮」）。
   *
   * ⭐ 复用的是同一条撤销机制（`revertOperatorStep` + 同一份 `inverse`），
   * ⛔ 没有第二套 —— 区别只在「选哪几条」和「插几行系统行」。
   *
   * ⚠ **倒着撤**：同一个字段这一轮被改过两次时，正序撤会先回到第一次改之前、
   * 再被第二条的 inverse 覆盖成中间版本。逆序是唯一能落回起点的顺序
   * （与 `revertAll` 里那条「倒着还原」同源，只是那边分的是字段、这边分的是步）。
   *
   * ⚠ 成功项合在一行通报，未能撤销的步骤另留失败行；`priorSteps` 从划线里知道
   * 已撤掉了哪些。
   */
  const revertRound = useCallback(
    async (runKey: string) => {
      if (!isCurrentThread()) return
      const entries = getOperatorState().entries
      const round = entries.filter(
        (entry): entry is StudioOperatorStepEntry =>
          entry.kind === 'step' &&
          entry.runKey === runKey &&
          isRevertableStepEntry(entry),
      )
      if (round.length === 0) return
      const revertKey = `${localThreadId}:${runKey}`
      if (revertingRounds.current.has(revertKey)) return
      revertingRounds.current.add(revertKey)
      const revertedEntries: StudioOperatorStepEntry[] = []
      let failed = false
      try {
        for (const entry of [...round].reverse()) {
          if (!isCurrentThread()) return
          // ⚠ `status === 'done'` 同时把类型收窄成「应用过的那一支」。
          if (entry.step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.done) {
            continue
          }
          let reverted: boolean
          try {
            const result = revertOperatorStep(entry.step, applyContext)
            reverted = typeof result === 'boolean' ? result : await result
          } catch {
            reverted = false
          }
          if (!isCurrentThread()) return
          if (!reverted) {
            failed = true
            break
          }
          markOperatorStepUndone(entry.id)
          revertedEntries.push(entry)
        }

        /**
         * 登记簿按字段收尾：这个字段在**别的轮**还有没撤的步就留着 ✦，
         * 否则清掉。⛔ 别无脑 `clearOperatorChange` —— 那会让「标记没了、值还在」。
         * ⚠ `firstInverse` 有意不动：它记的是助手第一次碰这个字段之前的原文，
         * 而这一轮只撤了这一轮，字段可能仍停在上一轮的值上。
         */
        const touched = new Set(
          revertedEntries
            .map((entry) => getOperatorStepField(entry.step))
            .filter((field): field is StudioOperatorField => field !== null),
        )
        for (const field of touched) {
          const stillChanged = getOperatorState().entries.some(
            (entry) =>
              isRevertableStepEntry(entry) &&
              entry.kind === 'step' &&
              getOperatorStepField(entry.step) === field,
          )
          if (!stillChanged) clearOperatorChange(field)
        }

        /**
         * 撤销也让助手的光标**倒着**走一遍（owner 2026-10-07 动效第 2 批）：
         * 改的时候一格一格走过去，撤的时候按相反的顺序一格一格改回去。
         * ⚠ 排到下一帧：这一刻表单刚落回去、那几格正在重渲染（与应用那一侧同源）。
         * ⚠ 画布那一格不走这里（画布有自己的节点闪）。
         */
        const revisit = [...touched].filter(
          (field) => field !== STUDIO_OPERATOR_FIELD_IDS.canvasNodes,
        )
        if (revisit.length > 0 && typeof window !== 'undefined') {
          window.requestAnimationFrame(() => {
            for (const field of revisit) flashAssistantTouchedField(field)
          })
        }

        if (revertedEntries.length > 0) {
          appendOperatorEntry({
            kind: 'system',
            id: nextOperatorEntryId('sys'),
            code: 'revertRound',
            count: revertedEntries.length,
          })
        }
        if (failed) {
          appendOperatorEntry({
            kind: 'system',
            id: nextOperatorEntryId('sys'),
            code: 'revertFailed',
          })
        }
      } finally {
        revertingRounds.current.delete(revertKey)
      }
    },
    [applyContext, isCurrentThread, localThreadId],
  )

  /**
   * ⚠ 从 `operatorState` 现算而不是从 `getOperatorState()`：这个数印在按钮上，
   * 要跟着渲染走。（`revertRound` 里读的是「此刻」，那是事件处理器，两者不同。）
   */
  const countRoundChanges = useCallback(
    (runKey: string) =>
      operatorState.entries.filter(
        (entry) =>
          entry.kind === 'step' &&
          entry.runKey === runKey &&
          isRevertableStepEntry(entry),
      ).length,
    [operatorState.entries],
  )

  const roundChangeLabelKeys = useCallback(
    (runKey: string) => {
      const steps = operatorState.entries.filter(
        (entry): entry is StudioOperatorStepEntry =>
          entry.kind === 'step' &&
          entry.runKey === runKey &&
          isRevertableStepEntry(entry),
      )
      const touched = new Set(
        steps
          .map((entry) => getOperatorStepField(entry.step))
          .filter((field): field is StudioOperatorField => field !== null),
      )
      // ⚠ 表单那几格在前且按登记簿顺序（与参数栏上的 ✦ 同序），两处对不上会让人
      //   以为它们说的是两件事。库里那几档按发生顺序跟在后面 —— 它们没有第二处
      //   顺序要对齐。
      const keys = STUDIO_OPERATOR_FIELDS.filter((field) =>
        touched.has(field),
      ).map((field) => `field.${field}`)
      for (const entry of steps) {
        if (getOperatorStepField(entry.step) !== null) continue
        const subject = studioOperatorChangeSubject(entry.step.tool)
        if (!subject) continue
        const key = `changeSubject.${subject}`
        if (!keys.includes(key)) keys.push(key)
      }
      return keys
    },
    [operatorState.entries],
  )

  return {
    revertRound,
    countRoundChanges,
    roundChangeLabelKeys,
  }
}
