import { parseSseStream } from '@/lib/sse'
import { API_ENDPOINTS, IMAGE_GENERATION } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import type {
  GenerationRecord,
  InpaintRequest,
  ObjectReplaceRequest,
} from '@/types'

import { getErrorPayload } from './shared'
import { getThrownErrorFields } from './error-fields'
import {
  cancelGenerationsAPI,
  checkImageGenerationStatusAPI,
} from './generation'
import { apiFetch } from '@/lib/api-client/api-fetch'
import { postSubmit } from '@/lib/api-client/submit-request-id'
import { pollGenerationStatus } from '@/lib/poll-generation-status'

export interface ImageEditApiResult {
  imageUrl: string
  width: number
  height: number
  generation: GenerationRecord
}

export interface ImageEditApiResponse {
  success: boolean
  data?: ImageEditApiResult
  error?: string
  errorCode?: string
  i18nKey?: string
  /**
   * 我们的轮询窗口用完而任务还在 worker 里跑：不是失败，也没有错误码（⛔ 别再编
   * `callback_timeout`——那是服务端 sweeper 对「久未回调」的判定）。结果会进素材库。
   */
  pending?: true
}

export interface ImageEditStreamOptions {
  onPreview?: (url: string) => void
  signal?: AbortSignal
}

/** 等一张异步修图出完；中途取消就真的把那个任务停掉。 */
async function waitForImageEdit(
  jobId: string,
  signal?: AbortSignal,
): Promise<ImageEditApiResponse> {
  const outcome = await pollGenerationStatus(
    jobId,
    async (id) => {
      const response = await checkImageGenerationStatusAPI(id, signal)
      const { httpStatus } = response
      // 4xx（问得太勤除外）再问也是这句：当场收场。
      return httpStatus && httpStatus < 500 && httpStatus !== 429
        ? {
            success: true,
            data: {
              status: 'FAILED',
              error: response.error,
              errorCode: response.errorCode,
              i18nKey: response.i18nKey,
            },
          }
        : response
    },
    {
      maxAttempts: IMAGE_GENERATION.MAX_POLL_ATTEMPTS,
      intervalMs: IMAGE_GENERATION.POLL_INTERVAL_MS,
      fallbackError: 'Image edit failed',
      signal,
    },
  )
  if (signal?.aborted) {
    void cancelGenerationsAPI([jobId])
    return { success: false, error: 'Image edit cancelled' }
  }
  if (outcome.status === 'completed') {
    const { generation } = outcome
    return {
      success: true,
      data: {
        imageUrl: generation.url,
        width: generation.width,
        height: generation.height,
        generation,
      },
    }
  }
  if (outcome.status === 'failed') {
    return outcome.cancelled
      ? { success: false, error: 'Image edit cancelled' }
      : {
          success: false,
          error: outcome.error,
          errorCode: outcome.errorCode,
          i18nKey: outcome.i18nKey,
        }
  }
  return {
    success: false,
    error: 'Image edit is still running. Check the gallery for its result.',
    i18nKey: 'errors.provider.callbackTimeout',
    pending: true,
  }
}

/** Ideogram 修图走任务队列：先交上去拿任务号，再等它出完。 */
async function submitQueuedImageEdit(
  endpoint: string,
  params: InpaintRequest | ObjectReplaceRequest,
  signal?: AbortSignal,
): Promise<ImageEditApiResponse> {
  const { data, ...failure } = await postSubmit<{ jobId: string }>(
    endpoint,
    params,
  )
  return data ? waitForImageEdit(data.jobId, signal) : failure
}

async function postImageEdit(
  endpoint: string,
  params: InpaintRequest | ObjectReplaceRequest,
  streamOptions?: ImageEditStreamOptions,
): Promise<ImageEditApiResponse> {
  if (params.modelId === AI_MODELS.IDEOGRAM_45) {
    return submitQueuedImageEdit(endpoint, params, streamOptions?.signal)
  }
  try {
    const streaming =
      params.options?.preview === true &&
      params.modelId?.startsWith('gpt-image-')
    const response = await apiFetch(
      streaming ? API_ENDPOINTS.IMAGE_EDIT_STREAM : endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          streaming
            ? {
                ...params,
                action:
                  endpoint === API_ENDPOINTS.IMAGE_INPAINT
                    ? 'inpaint'
                    : 'object-replace',
              }
            : params,
        ),
        signal: streamOptions?.signal,
      },
    )

    if (!response.ok) {
      const payload = await getErrorPayload(response)
      return {
        success: false,
        error: payload.error,
        errorCode: payload.errorCode,
        i18nKey: payload.i18nKey,
      }
    }

    if (streaming) {
      if (!response.body)
        return { success: false, error: 'Empty image edit stream' }
      for await (const frame of parseSseStream(response.body)) {
        if (frame.event === 'preview') {
          const payload: { url?: unknown } = JSON.parse(frame.data)
          if (
            typeof payload.url === 'string' &&
            payload.url.startsWith('data:image/png;base64,')
          )
            streamOptions?.onPreview?.(payload.url)
        } else if (frame.event === 'completed') {
          return JSON.parse(frame.data) as ImageEditApiResponse
        } else if (frame.event === 'error') {
          return {
            ...(JSON.parse(frame.data) as ImageEditApiResponse),
            success: false,
          }
        }
      }
      return {
        success: false,
        error: 'Image edit stream ended before completion',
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

export async function inpaintImageAPI(
  params: InpaintRequest,
  streamOptions?: ImageEditStreamOptions,
): Promise<ImageEditApiResponse> {
  return await postImageEdit(API_ENDPOINTS.IMAGE_INPAINT, params, streamOptions)
}

export async function objectReplaceAPI(
  params: ObjectReplaceRequest,
  streamOptions?: ImageEditStreamOptions,
): Promise<ImageEditApiResponse> {
  return await postImageEdit(
    API_ENDPOINTS.IMAGE_OBJECT_REPLACE,
    params,
    streamOptions,
  )
}
