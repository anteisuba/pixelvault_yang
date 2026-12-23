import { z } from 'zod'

/**
 * Civitai 官方公开 REST（https://developer.civitai.com）。匿名可读，不用 key——
 * ⛔ 不再借 civitai.com 自家搜索框的 key：2026-12-03 它开始轮换，整座库停在前一天。
 */
const MODELS_API = 'https://civitai.com/api/v1/models'
const MODEL_TYPES = ['LORA', 'LoCon', 'DoRA']

/** 列表一页、`ids=` 一次最多都是 100（官方上限）。 */
export const PAGE_SIZE = 100
/** 下载榜上的模型版本多、图多，100 个有 6.5 MB（2026-12-23 实测）——按 50 拿。 */
export const POPULAR_PAGE_SIZE = 50

const REQUEST_TIMEOUT_MS = 30_000
/** 现查上游的单次时限：搜索时用，慢了就当没有，⛔ 拖住整个搜索。 */
const LIVE_TIMEOUT_MS = 4000

/** 上游带着 Retry-After 说「等会儿再来」。同步按它给的时间等，进度不丢。 */
export class CivitaiBusyError extends Error {
  constructor(
    status: number,
    readonly waitMs: number,
  ) {
    super(
      `Civitai asked us to slow down (HTTP ${status}, retry in ${Math.ceil(waitMs / 1000)} s)`,
    )
  }
}

export interface ModelPage {
  models: unknown[]
  /** 下一页的游标；null = 列表到头了 */
  nextCursor: string | null
}

export type PopularPeriod = 'AllTime' | 'Month'

export interface Upstream {
  /** 按「最新一版的发布时刻」从新到旧：新模型和出了新版本的老模型都在里面。 */
  newestPage(cursor: string | null): Promise<ModelPage>
  /** 按总下载量从高到低；`Month` 只收近一个月出过版本的。 */
  popularPage(period: PopularPeriod, cursor: string | null): Promise<ModelPage>
  /** 指定 id 的模型；上游没有的直接不在结果里。 */
  modelsByIds(ids: readonly number[]): Promise<unknown[]>
  /** 单独问一个 id：上游明说没有（或已下架）才是 true。 */
  isGone(id: number): Promise<boolean>
}

const ListSchema = z.object({
  items: z.array(z.unknown()),
  metadata: z
    .object({
      nextCursor: z.union([z.string(), z.number()]).nullable().optional(),
    })
    .loose(),
})
const DetailSchema = z
  .object({ id: z.number().int(), mode: z.string().nullable().optional() })
  .loose()
const ErrorBodySchema = z
  .object({ error: z.string().optional(), message: z.string().optional() })
  .loose()

function retryAfterMs(header: string | null): number | null {
  if (!header) return null
  const seconds = Number(header)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(header) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : null
}

/** 错误体里那句话。它会进报警 issue，只留普通字符（⛔ 让 `@某人` 混进去）。 */
async function errorReason(response: Response): Promise<string> {
  const body = ErrorBodySchema.safeParse(
    await response.json().catch(() => null),
  )
  const text = body.data?.error ?? body.data?.message ?? ''
  return text
    .replace(/[^\w.,:()'-]+/g, ' ')
    .trim()
    .slice(0, 200)
}

async function request(
  url: string,
  what: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw new Error(
      `Could not reach Civitai while reading ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
    )
  }
  if (response.status === 429 || response.status === 503) {
    const waitMs = retryAfterMs(response.headers.get('Retry-After'))
    if (waitMs !== null) throw new CivitaiBusyError(response.status, waitMs)
  }
  return response
}

async function refusal(response: Response, what: string): Promise<Error> {
  const reason = await errorReason(response)
  return new Error(
    `Civitai refused ${what} (HTTP ${response.status}${reason ? `: ${reason}` : ''})`,
  )
}

/** ⚠ 读不懂的 200 必须抛错：当成空页的话，同步会以为列表到头了。 */
async function readBody<T>(
  response: Response,
  schema: z.ZodType<T>,
  what: string,
): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) {
    throw new Error(
      `Civitai sent an answer we cannot read for ${what} (cut off, or a new format)`,
    )
  }
  return parsed.data
}

async function listModels(
  query: Record<string, string>,
  what: string,
  timeoutMs?: number,
): Promise<ModelPage> {
  // ⚠ `nsfw=true` 必须带：不带时成人内容的模型悄悄不在结果里，`ids=` 会像是被删了。
  const params = new URLSearchParams({ ...query, nsfw: 'true' })
  for (const type of MODEL_TYPES) params.append('types', type)
  const response = await request(`${MODELS_API}?${params}`, what, timeoutMs)
  if (!response.ok) throw await refusal(response, what)
  const { items, metadata } = await readBody(response, ListSchema, what)
  return {
    models: items,
    nextCursor:
      metadata.nextCursor === null || metadata.nextCursor === undefined
        ? null
        : String(metadata.nextCursor),
  }
}

/**
 * 按文字现查上游（上游自己的相关度）。本地索引一个都没搜到时用：今天刚发布的、
 * 以及中文不带标点这类本地字面对不上的（上游会切词）。
 */
export async function searchCivitaiLive(
  q: string,
  limit: number,
): Promise<unknown[]> {
  const { models } = await listModels(
    { query: q, limit: String(limit) },
    'a live search',
    LIVE_TIMEOUT_MS,
  )
  return models
}

export const civitaiUpstream: Upstream = {
  newestPage: (cursor) =>
    listModels(
      {
        sort: 'Newest',
        limit: String(PAGE_SIZE),
        ...(cursor === null ? {} : { cursor }),
      },
      'the newest LoRA list',
    ),
  popularPage: (period, cursor) =>
    listModels(
      {
        sort: 'Most Downloaded',
        period,
        limit: String(POPULAR_PAGE_SIZE),
        ...(cursor === null ? {} : { cursor }),
      },
      'the most downloaded LoRA list',
    ),
  modelsByIds: async (ids) => {
    const { models } = await listModels(
      { ids: ids.join(','), limit: String(PAGE_SIZE) },
      'known LoRAs by id',
    )
    return models
  },
  isGone: async (id) => {
    const what = `model ${id}`
    const response = await request(`${MODELS_API}/${id}`, what)
    if (response.status === 404) {
      // 只认它亲口说的「没有这个模型」；别的 404（地址变了、网关页）不算。
      const reason = await errorReason(response)
      if (/^No model with id/i.test(reason)) return true
      throw new Error(
        `Civitai answered 404 for ${what} without saying the model is gone`,
      )
    }
    if (!response.ok) throw await refusal(response, what)
    const detail = await readBody(response, DetailSchema, what)
    return detail.mode === 'TakenDown'
  },
}
