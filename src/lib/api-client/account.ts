import { API_ENDPOINTS } from '@/constants/config'
import type { CloseAccountRequest } from '@/types/account'

import { apiFetch } from '@/lib/api-client/api-fetch'
import {
  getErrorPayload,
  parseApiResult,
  toApiFailure,
  triggerBlobDownload,
  type ApiResult,
} from '@/lib/api-client/shared'

/** 导出我的数据。整份收完才存盘：半路断了算失败，⛔ 留下半个文件。 */
export async function downloadAccountDataAPI(): Promise<ApiResult<null>> {
  try {
    const response = await apiFetch(API_ENDPOINTS.ACCOUNT_EXPORT)
    if (!response.ok) {
      return { success: false, ...(await getErrorPayload(response)) }
    }
    const fileName = response.headers
      .get('content-disposition')
      ?.match(/filename="(.+)"/)?.[1]
    triggerBlobDownload(await response.blob(), fileName ?? 'antei-data.json')
    return { success: true, data: null }
  } catch (error) {
    return toApiFailure(error)
  }
}

export async function closeAccountAPI(email: string): Promise<ApiResult<null>> {
  try {
    const body: CloseAccountRequest = { email }
    return await parseApiResult<null>(
      await apiFetch(API_ENDPOINTS.ACCOUNT, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  } catch (error) {
    return toApiFailure(error)
  }
}
