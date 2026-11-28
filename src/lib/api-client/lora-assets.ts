import { API_ENDPOINTS } from '@/constants/config'
import {
  DEFAULT_LORA_CONTENT_TYPE,
  DEFAULT_LORA_NSFW_FILTER,
  HUGGINGFACE_LORA_DEFAULT_FAMILY,
  LORA_REFERENCE_AMBIGUOUS_ERROR_CODE,
  type CivitaiLoraBaseModel,
  type CivitaiLoraSort,
  type HuggingFaceLoraSort,
  type LoraContentType,
  type LoraNsfwFilter,
} from '@/constants/lora'
import type {
  CivitaiLoraLibraryResult,
  CivitaiMinedPromptsResult,
  CivitaiModelDescriptionResult,
  HuggingFaceLoraSearchResult,
  HuggingFaceRepoShowcase,
  LocalLoraUploadPrepare,
  LoraAssetType,
  RunnerUsageResult,
  FavoriteLoraRequest,
  LoraAssetRecord,
} from '@/types'

import { normalizeOptionalCivitaiHash } from '@/lib/civitai-lora-reference'
import { getErrorPayload } from '@/lib/api-client/shared'
import { getThrownErrorFields } from '@/lib/api-client/error-fields'
import { apiFetch } from '@/lib/api-client/api-fetch'

interface ListResponse {
  success: boolean
  data?: LoraAssetRecord[]
  error?: string
}

interface SingleResponse {
  success: boolean
  data?: LoraAssetRecord
  error?: string
  errorCode?: string
}

interface CivitaiListResponse {
  success: boolean
  data?: CivitaiLoraLibraryResult
  error?: string
}

interface HuggingFaceListResponse {
  success: boolean
  data?: HuggingFaceLoraSearchResult
  error?: string
}

interface HuggingFaceShowcaseResponse {
  success: boolean
  data?: HuggingFaceRepoShowcase
  error?: string
}

export async function listLoraAssetsAPI(): Promise<ListResponse> {
  try {
    const response = await apiFetch(API_ENDPOINTS.LORA_ASSETS)
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as ListResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function listDiscoverLoraAssetsAPI(): Promise<ListResponse> {
  try {
    const response = await apiFetch(`${API_ENDPOINTS.LORA_ASSETS}/discover`)
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as ListResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function listCivitaiLoraAssetsAPI(params: {
  page?: number
  pageSize?: number
  search?: string
  baseModel?: CivitaiLoraBaseModel
  sort?: CivitaiLoraSort
  nsfwFilter?: LoraNsfwFilter
  /** S2 内容类型筛选（lora-workbench.md §3）。'all'（默认）不入 URL/请求。 */
  contentType?: LoraContentType
  /** 取消被取代的请求（连切排序 / 分级时只留最后一次）。 */
  signal?: AbortSignal
}): Promise<CivitaiListResponse> {
  try {
    const query = new URLSearchParams()
    if (params.page) query.set('page', String(params.page))
    if (params.pageSize) query.set('pageSize', String(params.pageSize))
    if (params.search) query.set('search', params.search)
    if (params.baseModel) query.set('baseModel', params.baseModel)
    if (params.sort) query.set('sort', params.sort)
    if (params.nsfwFilter && params.nsfwFilter !== DEFAULT_LORA_NSFW_FILTER) {
      query.set('nsfw', params.nsfwFilter)
    }
    if (
      params.contentType &&
      params.contentType !== DEFAULT_LORA_CONTENT_TYPE
    ) {
      query.set('type', params.contentType)
    }

    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_CIVITAI}?${query.toString()}`,
      { signal: params.signal },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as CivitaiListResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

/** Search public Hugging Face LoRA repositories and their concrete files. */
export async function listHuggingFaceLoraAssetsAPI(params: {
  search?: string
  baseModelFamily?: string
  sort?: HuggingFaceLoraSort
  /** S2 内容类型筛选（lora-workbench.md §3）。'all'（默认）不入请求。 */
  contentType?: LoraContentType
  limit?: number
  page?: number
  cursor?: string
}): Promise<HuggingFaceListResponse> {
  try {
    const query = new URLSearchParams()
    if (params.search) query.set('search', params.search)
    query.set(
      'baseModelFamily',
      params.baseModelFamily ?? HUGGINGFACE_LORA_DEFAULT_FAMILY,
    )
    if (params.sort) query.set('sort', params.sort)
    if (
      params.contentType &&
      params.contentType !== DEFAULT_LORA_CONTENT_TYPE
    ) {
      query.set('type', params.contentType)
    }
    if (params.limit) query.set('limit', String(params.limit))
    if (params.page) query.set('page', String(params.page))
    if (params.cursor) query.set('cursor', params.cursor)

    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_HUGGINGFACE}?${query.toString()}`,
      {
        // Repository classification can change when Hub metadata is corrected
        // or when our server-side safety filter is tightened. Do not let a
        // browser HTTP cache keep a removed checkpoint visible as a LoRA.
        cache: 'no-store',
      },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as HuggingFaceListResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

/**
 * README showcase images for a single HF repo — library cover progressive
 * enhancement (2026-07-18 方案 B). Called lazily, client-side, only for
 * cards whose cover currently falls back to the Hub social thumbnail.
 */
export async function fetchHuggingFaceShowcaseAPI(params: {
  repoId: string
  revision: string
}): Promise<HuggingFaceShowcaseResponse> {
  try {
    const query = new URLSearchParams({
      repoId: params.repoId,
      revision: params.revision,
    })
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_HUGGINGFACE_SHOWCASE}?${query.toString()}`,
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as HuggingFaceShowcaseResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

interface CivitaiMinedPromptsResponse {
  success: boolean
  data?: CivitaiMinedPromptsResult
  error?: string
  errorCode?: string
  i18nKey?: string
}

export async function mineCivitaiLoraPromptsAPI(params: {
  modelId: number
  modelVersionId?: number
  // Optional — search-hit LoRAs (meilisearch path) never carry a file hash.
  fileHash?: string
}): Promise<CivitaiMinedPromptsResponse> {
  try {
    const query = new URLSearchParams()
    query.set('modelId', String(params.modelId))
    if (params.modelVersionId !== undefined) {
      query.set('modelVersionId', String(params.modelVersionId))
    }
    if (params.fileHash) {
      query.set('fileHash', params.fileHash)
    }

    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_CIVITAI_MINED_PROMPTS}?${query.toString()}`,
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as CivitaiMinedPromptsResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

interface CivitaiModelDescriptionResponse {
  success: boolean
  data?: CivitaiModelDescriptionResult
  error?: string
}

// 方向 A：LoRA 详情面板懒加载作者描述（strip 后的纯文本）。任何 LoRA 都可拉。
export async function fetchCivitaiModelDescriptionAPI(
  modelId: number,
  /** 各版本封面按哪一档分级限定（库 B 详情页的「版本」）；不给 = 服务端缺省「安全」。 */
  nsfwFilter?: LoraNsfwFilter,
): Promise<CivitaiModelDescriptionResponse> {
  try {
    const query = new URLSearchParams({ modelId: String(modelId) })
    if (nsfwFilter) query.set('nsfw', nsfwFilter)
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_CIVITAI_DESCRIPTION}?${query.toString()}`,
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as CivitaiModelDescriptionResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export interface CivitaiLoraDownloadPolicyResult {
  modelVersionId: number
  /** `null` = 判不了；调用方必须放行（别把上游抽风变成"这把 LoRA 不能用"）。 */
  downloadDisabled: boolean | null
  usageControl: string | null
  name: string | null
}

interface CivitaiDownloadPolicyResponse {
  success: boolean
  data?: CivitaiLoraDownloadPolicyResult
  error?: string
}

// 挂载前的闸：作者在 Civitai 关掉下载的 LoRA，谁都拉不到权重（Runner 自己下
// 和云端 API 让 provider 下，两条都会在几十秒后以 401 收场）。点「使用」时先问
// 一句，比让人等一轮生成再看到一句假的「API Key 无效」强。
export async function fetchCivitaiLoraDownloadPolicyAPI(
  modelVersionId: number,
): Promise<CivitaiDownloadPolicyResponse> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_CIVITAI_DOWNLOAD_POLICY}?modelVersionId=${modelVersionId}`,
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as CivitaiDownloadPolicyResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

interface RunnerUsageResponse {
  success: boolean
  data?: RunnerUsageResult
  error?: string
}

// 当前用户的 runner 月度额度快照（「本月剩余 N/100」主动提示）。
export async function fetchRunnerUsageAPI(): Promise<RunnerUsageResponse> {
  try {
    const response = await apiFetch(API_ENDPOINTS.RUNNER_USAGE)
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as RunnerUsageResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

interface ResolveCivitaiLoraResponse {
  success: boolean
  // 本地库命中返回 LoraAssetRecord；Civitai 命中返回其超集
  // CivitaiLoraLibraryItem — 统一按基类型消费。
  data?: LoraAssetRecord
  error?: string
  /** 404：本地库和 Civitai 都没有（多半是作者本地私有的 LoRA），与网络/上游失败分开。 */
  notFound?: boolean
  /** 409：Civitai 上有好几个作者的同名 LoRA，认不出是哪一个，故意不挂。 */
  ambiguous?: boolean
}

/**
 * 把配方里的"其它 LoRA"解析成可挂载条目（一键补挂）：本地库优先
 * （hash/versionId/名字归一），未命中再走 Civitai（by-id → by-hash →
 * 拆词搜索）。三个参数至少给一个。
 */
export async function resolveCivitaiLoraAPI(params: {
  hash?: string
  modelVersionId?: number
  name?: string
  baseModelFamily?: string
}): Promise<ResolveCivitaiLoraResponse> {
  try {
    const query = new URLSearchParams()
    const hash = normalizeOptionalCivitaiHash(params.hash)
    if (hash) query.set('hash', hash)
    if (params.modelVersionId !== undefined) {
      query.set('modelVersionId', String(params.modelVersionId))
    }
    if (params.name) query.set('name', params.name)
    if (params.baseModelFamily) {
      query.set('baseModelFamily', params.baseModelFamily)
    }

    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_CIVITAI_RESOLVE}?${query.toString()}`,
    )
    if (!response.ok) {
      const payload = await getErrorPayload(response)
      return {
        success: false,
        notFound: response.status === 404,
        ambiguous: payload.errorCode === LORA_REFERENCE_AMBIGUOUS_ERROR_CODE,
        ...payload,
      }
    }
    return (await response.json()) as ResolveCivitaiLoraResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

interface SingleAssetResponse {
  success: boolean
  data?: LoraAssetRecord
  error?: string
  errorCode?: string
}

export async function setLoraAssetVisibilityAPI(
  loraAssetId: string,
  isPublic: boolean,
): Promise<SingleAssetResponse> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS}/${encodeURIComponent(loraAssetId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublic }),
      },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as SingleAssetResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function updateLoraAssetCoverAPI(
  loraAssetId: string,
  coverImageUrl: string,
): Promise<SingleAssetResponse> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS}/${encodeURIComponent(loraAssetId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverImageUrl }),
      },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as SingleAssetResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function favoriteLoraAPI(
  input: FavoriteLoraRequest,
): Promise<SingleAssetResponse> {
  try {
    const response = await apiFetch(API_ENDPOINTS.LORA_ASSETS_FAVORITE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as SingleAssetResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function unfavoriteLoraAPI(
  assetId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS_FAVORITE}?assetId=${encodeURIComponent(assetId)}`,
      { method: 'DELETE' },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return { success: true }
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

/**
 * Permanently delete a self-trained LoRA asset.
 * Only owner + source==='trained' is allowed by the backend; UI must
 * gate the call so users never see a 403.
 */
export async function deleteLoraAssetAPI(
  assetId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSETS}/${encodeURIComponent(assetId)}`,
      { method: 'DELETE' },
    )
    if (!response.ok) {
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return { success: true }
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

export async function getLoraAssetByCodeAPI(
  code: string,
): Promise<SingleResponse> {
  try {
    const response = await apiFetch(
      `${API_ENDPOINTS.LORA_ASSET_BY_CODE}/${encodeURIComponent(code)}`,
    )
    if (!response.ok) {
      if (response.status === 404) {
        return { success: false, error: 'Not found', errorCode: 'NOT_FOUND' }
      }
      return {
        success: false,
        ...(await getErrorPayload(response)),
      }
    }
    return (await response.json()) as SingleResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}

function putFileWithProgress(
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{ ok: boolean; status: number; error?: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value)
    }
    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable || event.total <= 0) return
      onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)))
    }
    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300
      if (ok) onProgress?.(100)
      resolve({ ok, status: xhr.status })
    }
    xhr.onerror = () => {
      resolve({
        ok: false,
        status: 0,
        error: 'Could not reach model storage (network or CORS error).',
      })
    }
    xhr.onabort = () => {
      resolve({ ok: false, status: 0, error: 'Upload aborted.' })
    }
    xhr.send(file)
  })
}

/**
 * Browser-direct 3-step upload for a locally trained `.safetensors` LoRA:
 *   1. POST `/api/lora-assets/upload`          → presigned R2 PUT
 *   2. PUT  presigned URL (with progress)      → browser → R2 directly
 *   3. POST `/api/lora-assets/upload/complete` → server verifies header & registers LoraAsset
 */
export async function uploadLocalLoraWeightAPI(params: {
  file: File
  name: string
  baseModelFamily: string
  triggerWord: string
  type?: LoraAssetType
  defaultScale?: number
  onProgress?: (percent: number) => void
}): Promise<SingleAssetResponse> {
  try {
    const prepareResponse = await apiFetch(API_ENDPOINTS.LORA_ASSETS_UPLOAD, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: params.file.name,
        sizeBytes: params.file.size,
      }),
    })
    if (!prepareResponse.ok) {
      return {
        success: false,
        ...(await getErrorPayload(prepareResponse)),
      }
    }
    const prepared = (await prepareResponse.json()) as {
      success?: boolean
      data?: LocalLoraUploadPrepare
      error?: string
    }
    if (!prepared.success || !prepared.data) {
      return {
        success: false,
        error: prepared.error ?? 'Upload prepare failed',
      }
    }

    const putResult = await putFileWithProgress(
      prepared.data.uploadUrl,
      prepared.data.headers,
      params.file,
      params.onProgress,
    )
    if (!putResult.ok) {
      return {
        success: false,
        error:
          putResult.error ??
          `Storage rejected the upload (status ${putResult.status})`,
      }
    }

    const completeResponse = await apiFetch(
      API_ENDPOINTS.LORA_ASSETS_UPLOAD_COMPLETE,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storageKey: prepared.data.storageKey,
          sizeBytes: params.file.size,
          name: params.name,
          baseModelFamily: params.baseModelFamily,
          triggerWord: params.triggerWord,
          type: params.type ?? 'subject',
          defaultScale: params.defaultScale ?? 1.0,
        }),
      },
    )
    if (!completeResponse.ok) {
      return {
        success: false,
        ...(await getErrorPayload(completeResponse)),
      }
    }
    return (await completeResponse.json()) as SingleAssetResponse
  } catch (error) {
    return {
      success: false,
      ...getThrownErrorFields(error),
    }
  }
}
