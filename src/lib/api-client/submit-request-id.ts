import { z } from 'zod'

import { TRANSPORT_ERROR_CODES } from '@/constants/transport-errors'
import { apiFetch } from '@/lib/api-client/api-fetch'
import { getThrownErrorFields } from '@/lib/api-client/error-fields'
import { getErrorPayload } from '@/lib/api-client/shared'

/**
 * 提交生成的编号：没等到明确答复的那次（断网、超时、刷新），同样内容再点一次沿用同一个编号，
 * 服务端认得出是同一次、交回已经在跑的任务，⛔ 再付一次钱。等到了答复就作废：再点就是新的一次。
 */
const STORAGE_KEY = 'pv:submit-request-ids'
/** 过了这么久再点，多半是真想再来一张。 */
const REUSE_WINDOW_MS = 10 * 60 * 1000

const StoredIdsSchema = z.array(
  z.object({ key: z.string(), id: z.string(), at: z.number() }),
)
type StoredId = z.infer<typeof StoredIdsSchema>[number]

/** 这几种都说不准服务端有没有收下。 */
const UNCLEAR_CODES: ReadonlySet<string> = new Set([
  TRANSPORT_ERROR_CODES.NETWORK,
  TRANSPORT_ERROR_CODES.TIMEOUT,
  TRANSPORT_ERROR_CODES.UNAVAILABLE,
  TRANSPORT_ERROR_CODES.BAD_RESPONSE,
  'ABORTED',
  'CLIENT_ERROR',
  'INTERNAL_ERROR',
])

/** 本页正等着答复的编号：同时发几份一样的（一次念三遍）各算各的，⛔ 并成一次。 */
const inFlight = new Set<string>()

function readIds(): StoredId[] {
  try {
    const parsed = StoredIdsSchema.safeParse(
      JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]'),
    )
    return parsed.success
      ? parsed.data.filter(({ at }) => Date.now() - at < REUSE_WINDOW_MS)
      : []
  } catch {
    return []
  }
}

/** 存不进去（隐私模式、满了）就退回普通提交，⛔ 拦住生成。 */
function writeIds(ids: readonly StoredId[]): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(ids))
  } catch {}
}

/** 内容指纹：参考图可能是几 MB 的内联图，只存指纹，⛔ 存原文。 */
function fingerprint(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}:${text.length}`
}

/** 批次号每点一次都换新的，对话编号可能刚建好：都不算内容。 */
const NOT_CONTENT: ReadonlySet<string> = new Set([
  'runGroupId',
  'conversationId',
])
const requestKey = (endpoint: string, params: object) =>
  `${endpoint}:${fingerprint(
    JSON.stringify(params, (name, value: unknown) =>
      NOT_CONTENT.has(name) ? undefined : value,
    ),
  )}`

export async function withSubmitRequestId<
  TParams extends object,
  TResult extends { success: boolean; errorCode?: string },
>(
  endpoint: string,
  params: TParams,
  send: (params: TParams & { clientRequestId: string }) => Promise<TResult>,
): Promise<TResult> {
  const key = requestKey(endpoint, params)
  const stored = readIds()
  const unanswered = stored.find(
    (entry) => entry.key === key && !inFlight.has(entry.id),
  )
  const clientRequestId = unanswered?.id ?? crypto.randomUUID()
  if (!unanswered) {
    writeIds([...stored, { key, id: clientRequestId, at: Date.now() }])
  }
  inFlight.add(clientRequestId)
  try {
    const result = await send({ ...params, clientRequestId })
    if (result.success || !UNCLEAR_CODES.has(result.errorCode ?? '')) {
      writeIds(readIds().filter((entry) => entry.id !== clientRequestId))
    }
    return result
  } finally {
    inFlight.delete(clientRequestId)
  }
}

interface SubmitResponse<TData> {
  success: boolean
  data?: TData
  error?: string
  errorCode?: string
  i18nKey?: string
}

/** 几个提交口共用：带上去重编号发出去，失败归成统一的错误字段。 */
export function postSubmit<TData>(
  endpoint: string,
  params: object,
): Promise<SubmitResponse<TData>> {
  return withSubmitRequestId(endpoint, params, async (body) => {
    try {
      const response = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (response.ok) {
        const answer: SubmitResponse<TData> = await response.json()
        return answer
      }
      const { error, errorCode, i18nKey } = await getErrorPayload(response)
      return { success: false, error, errorCode, i18nKey }
    } catch (error) {
      return { success: false, ...getThrownErrorFields(error) }
    }
  })
}
