import { API_ENDPOINTS } from '@/constants/config'
import type {
  AssistantConversationDetail,
  AssistantConversationPage,
  AssistantConversationRecord,
  SharedAssistantConversationRecord,
  AssistantConversationRoundStored,
  UpdateAssistantConversationRoundRequest,
  UpsertAssistantConversationRequest,
} from '@/types/assistant-conversation'

import type { StudioConversationActivity } from '@/types/studio-conversation-activity'
import { parseApiResult } from '@/lib/api-client/shared'
import { getThrownErrorFields } from '@/lib/api-client/error-fields'
import { apiFetch } from '@/lib/api-client/api-fetch'

type ApiResult<T> =
  | { success: true; data: T }
  | {
      success: false
      error: string
      errorCode?: string
      i18nKey?: string
    }

export async function listAssistantConversationsAPI(args: {
  operatorOnly?: boolean
  limit?: number
  /** 搜标题。 */
  q?: string
  /** 上一页给的 `nextCursor`。 */
  cursor?: string | null
}): Promise<ApiResult<AssistantConversationPage>> {
  try {
    const params = new URLSearchParams({ list: '1' })
    if (args.operatorOnly !== undefined)
      params.set('operatorOnly', args.operatorOnly ? '1' : '0')
    if (args.limit) params.set('limit', String(args.limit))
    if (args.q) params.set('q', args.q)
    if (args.cursor) params.set('cursor', args.cursor)

    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_CONVERSATION}?${params.toString()}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
    )
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function getAssistantConversationAPI(args: {
  id?: string
  operatorOnly?: boolean
}): Promise<ApiResult<AssistantConversationDetail | null>> {
  try {
    const params = new URLSearchParams()
    if (args.id) params.set('id', args.id)
    if (args.operatorOnly !== undefined)
      params.set('operatorOnly', args.operatorOnly ? '1' : '0')

    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_CONVERSATION}?${params.toString()}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
    )
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function upsertAssistantConversationAPI(
  body: UpsertAssistantConversationRequest,
): Promise<ApiResult<AssistantConversationRecord>> {
  try {
    const response = await apiFetch(API_ENDPOINTS.ASSISTANT_CONVERSATION, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function deleteAssistantConversationAPI(
  id: string,
): Promise<ApiResult<null>> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function getSharedAssistantConversationAPI(
  token: string,
): Promise<ApiResult<SharedAssistantConversationRecord>> {
  try {
    const params = new URLSearchParams({ token })
    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_SHARE}?${params.toString()}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
    )
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function renameAssistantConversationAPI(
  id: string,
  title: string,
): Promise<ApiResult<{ title: string }>> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      },
    )
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

/** 左边列表那几段对话的封面 / 进度 / 最近出完的时间（第 9f 步 9f-3）。 */
export async function getStudioConversationActivityAPI(
  ids: readonly string[],
): Promise<ApiResult<StudioConversationActivity[]>> {
  try {
    const params = new URLSearchParams({ ids: ids.join(',') })
    const response = await apiFetch(
      `${API_ENDPOINTS.STUDIO_CONVERSATION_ACTIVITY}?${params}`,
    )
    return parseApiResult(response)
  } catch {
    return { success: false, error: 'Failed to load conversation activity' }
  }
}

/** 记下这段对话最后开着的台（第 9f 步 9f-3）；null = 收起了台。 */
export async function setAssistantConversationBenchAPI(
  id: string,
  bench: string | null,
): Promise<ApiResult<{ bench: string | null }>> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/${encodeURIComponent(id)}/bench`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bench }),
      },
    )
    return parseApiResult(response)
  } catch {
    return { success: false, error: 'Failed to save conversation bench' }
  }
}

/**
 * 结论记录的**就地编辑**回写（v2 §7.7，commit #13）。
 *
 * ⚠ 走的是**会话那条既有路由**的 PATCH：结论记录是那一行里的一列，
 * ⛔ 不为它新开端点（见 route 的头注）。
 */
export async function updateAssistantConversationRoundAPI(
  body: UpdateAssistantConversationRoundRequest,
): Promise<ApiResult<AssistantConversationRoundStored>> {
  try {
    const response = await apiFetch(API_ENDPOINTS.ASSISTANT_CONVERSATION, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return parseApiResult(response)
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}
