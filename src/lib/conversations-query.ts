import type { InfiniteData } from '@tanstack/react-query'

import { QUERY_KEYS } from '@/constants/query'
import { STUDIO_OPERATOR_HISTORY } from '@/constants/studio-assistant-operator'
import { listAssistantConversationsAPI } from '@/lib/api-client'
import { ApiClientError } from '@/lib/api-client/error-fields'
import { queryClient } from '@/lib/query-client'
import type {
  AssistantConversationPage,
  AssistantConversationSummary,
} from '@/types/assistant-conversation'

/** 对话记录的一页：`q` 搜标题（空 = 全部），`cursor` 是上一页给的书签。 */
export async function fetchConversationPage(
  q: string,
  cursor: string | null,
): Promise<AssistantConversationPage> {
  const result = await listAssistantConversationsAPI({
    operatorOnly: true,
    limit: STUDIO_OPERATOR_HISTORY.listLimit,
    q,
    cursor,
  })
  if (!result.success) throw new ApiClientError(result)
  return result.data
}

/** 改名 / 删除之后，每一份缓存（全部、各个搜索词）里的那一段跟着变。 */
export function updateConversationsCache(
  update: (
    items: AssistantConversationSummary[],
  ) => AssistantConversationSummary[],
): void {
  queryClient.setQueriesData<InfiniteData<AssistantConversationPage>>(
    { queryKey: [QUERY_KEYS.conversations('')[0]] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: update(page.items),
        })),
      },
  )
}

/** 「全部」那一份只留第一页。 */
export function forgetLaterPages(): void {
  queryClient.setQueryData<InfiniteData<AssistantConversationPage>>(
    QUERY_KEYS.conversations(''),
    (data) =>
      data && {
        pages: data.pages.slice(0, 1),
        pageParams: data.pageParams.slice(0, 1),
      },
  )
}
