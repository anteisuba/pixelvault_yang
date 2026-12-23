import type {
  MultiViewGenerateRequest,
  MultiViewGenerateResponse,
  MultiViewGenerateResponseData,
  MultiViewStatusResponse,
} from '@/types'
import { API_ENDPOINTS } from '@/constants/config'

import { getErrorPayload } from '@/lib/api-client/shared'
import { getThrownErrorFields } from '@/lib/api-client/error-fields'
import { apiFetch } from '@/lib/api-client/api-fetch'
import { postSubmit } from '@/lib/api-client/submit-request-id'

export async function generateMultiViewAPI(
  params: MultiViewGenerateRequest,
): Promise<MultiViewGenerateResponse> {
  return postSubmit<MultiViewGenerateResponseData>(
    API_ENDPOINTS.GENERATE_MULTIVIEW,
    params,
  )
}

export async function checkMultiViewStatusAPI(
  batchId: string,
  jobIds: string[],
): Promise<MultiViewStatusResponse> {
  try {
    const params = new URLSearchParams({
      batchId,
      jobIds: jobIds.join(','),
    })
    const response = await apiFetch(
      `${API_ENDPOINTS.GENERATE_MULTIVIEW_STATUS}?${params.toString()}`,
    )

    if (!response.ok) {
      const payload = await getErrorPayload(response)
      return {
        success: false,
        error: payload.error,
      }
    }

    return await response.json()
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}
