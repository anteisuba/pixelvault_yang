'use client'

import { useCallback, useContext } from 'react'

import { StudioLibraryTargetContext } from '@/components/business/studio/shell/StudioLibraryOverlay'
import {
  queueOperatorMention,
  requestOperatorAttachment,
} from '@/hooks/use-studio-operator-store'
import { toOperatorAttachment } from '@/features/assistant/hooks/use-studio-operator-upload'
import type { GenerationRecord } from '@/types'
import type { AssistantMention } from '@/types/assistant-mention'

/**
 * 库里的「交给助手」（ui-spec §9「图格」「库 + 助手」）：把这一样挂进助手输入框，再把库右上
 * 的助手叫出来。**只挂不发**：要问什么用户自己打字。同一样只落一次。
 *
 * 图和片子落在字上面那一排，和上传的同一处（owner 2026-12-25）；一位角色、一个 LoRA 没有
 * 可挂的文件，走统一引用那条管线 → 正文末尾一枚 `<@kind:id>` 胶囊。
 *
 * 不在库整页里（外壳没给落点）就返回 `null` —— 那里没有可以叫出来的助手，⛔ 画这颗键。
 */
function useHandOver<Item>(
  deliver: (item: Item) => void,
): ((item: Item) => void) | null {
  const slot = useContext(StudioLibraryTargetContext)
  const setAssistantOpen = slot?.setAssistantOpen
  const hand = useCallback(
    (item: Item) => {
      deliver(item)
      setAssistantOpen?.(true)
    },
    [deliver, setAssistantOpen],
  )
  return setAssistantOpen ? hand : null
}

/** 角色 / LoRA 的格子：递一条引用。 */
export function useHandMentionToAssistant():
  | ((mention: AssistantMention) => void)
  | null {
  return useHandOver(queueOperatorMention)
}

const handGeneration = (generation: GenerationRecord) =>
  requestOperatorAttachment(toOperatorAttachment(generation))

/** 素材 / 画廊的格子：递一张生成记录。 */
export function useHandToAssistant():
  | ((generation: GenerationRecord) => void)
  | null {
  return useHandOver(handGeneration)
}
