import { isDeepStrictEqual } from 'node:util'

import type { AssistantConversationMessageStored } from '@/types/assistant-conversation'

/**
 * 两份消息里**聊的东西**一样不一样 —— 一样就不算「用过这段对话」，日期不动
 *（切一下台，前端会把整段再存一遍，⛔ 让它跳到历史最上面）。
 *
 * 两样不算内容，比之前两边都去掉：
 *  · 换台细线（`domainMark`）：去过哪个台，不是说了什么；
 *  · `operatorPending`：还没决定的那一下挂在**最后一条**上，多一条换台细线它就搬家。
 *
 * ⚠ 两边都要先过同一套整理（`sanitizeMessages` + 两道盖戳）再传进来。
 * ⚠ 库里取回来的 JSON 键序会变、`undefined` 会消失：过一趟 JSON 再逐格比，⛔ 比字符串。
 */
export function sameConversationContent(
  before: readonly AssistantConversationMessageStored[],
  after: readonly AssistantConversationMessageStored[],
): boolean {
  return isDeepStrictEqual(contentOf(before), contentOf(after))
}

function contentOf(
  messages: readonly AssistantConversationMessageStored[],
): unknown {
  return JSON.parse(
    JSON.stringify(
      messages
        .filter((message) => message.operator?.kind !== 'domainMark')
        .map((message) => ({ ...message, operatorPending: undefined })),
    ),
  )
}
