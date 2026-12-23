import { z } from 'zod'

import { logger } from '@/lib/logger'
import { GenerateVideoRequestSchema, StudioGenerateSchema } from '@/types'

/**
 * 各台在跑的任务记在这台设备上：刷新、离开再回来都接着看，⛔ 不恢复「正在提交」的那一下
 * （还没拿到任务号就不算交出去了）。按账号和台分开记；落定就删，结果本身在素材库里。
 */
export const GENERATION_RUNS_PREFIX = 'pv:generation-runs:'
const MAX_AGE_MS = 24 * 60 * 60 * 1000
/** 带涂抹遮罩的请求能到几 MB：这种不记，⛔ 别拿它占满这台设备的存储。 */
const MAX_ENTRY_CHARS = 256 * 1024
/** 等上一页放手的时间：刷新时旧页面还没拆完；一直不放就是另一个标签页正看着。 */
const CLAIM_WAIT_MS = 3_000

interface RememberedEntry {
  id: string
  startedAt: number
}

const StoredEntriesSchema = z.array(
  z.looseObject({ id: z.string(), startedAt: z.number() }),
)

/** 没登录就不记（返回 null）。 */
export function generationMemoryKey(
  bench: string,
  userId: string | null | undefined,
): string | null {
  return userId ? `${GENERATION_RUNS_PREFIX}${bench}:${userId}` : null
}

function readStored(key: string): RememberedEntry[] {
  try {
    const parsed = StoredEntriesSchema.safeParse(
      JSON.parse(localStorage.getItem(key) ?? '[]'),
    )
    return parsed.success
      ? parsed.data.filter((entry) => Date.now() - entry.startedAt < MAX_AGE_MS)
      : []
  } catch {
    return []
  }
}

function writeStored(key: string, entries: readonly RememberedEntry[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(entries))
  } catch (error) {
    logger.warn('Generation run memory save failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

const claims = new Map<string, Promise<boolean>>()
const releases = new Map<string, () => void>()

/** 同一个任务同一时刻只有一页跟着：⛔ 第二个标签页把别人在跑的接过去、占住自己的台面。 */
function claim(id: string): Promise<boolean> {
  const known = claims.get(id)
  if (known) return known
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) return Promise.resolve(true)
  const claimed = new Promise<boolean>((resolve) => {
    locks
      .request(
        `pv:generation-run:${id}`,
        { signal: AbortSignal.timeout(CLAIM_WAIT_MS) },
        () => {
          resolve(true)
          return new Promise<void>((release) => releases.set(id, release))
        },
      )
      .catch(() => {
        claims.delete(id)
        resolve(false)
      })
  })
  claims.set(id, claimed)
  return claimed
}

export function remember<Entry extends RememberedEntry>(
  key: string,
  entry: Entry,
): void {
  const others = readStored(key).filter((stored) => stored.id !== entry.id)
  const fits = JSON.stringify(entry).length <= MAX_ENTRY_CHARS
  writeStored(key, fits ? [...others, entry] : others)
  void claim(entry.id)
}

export function forget(key: string, id: string): void {
  writeStored(
    key,
    readStored(key).filter((stored) => stored.id !== id),
  )
  releases.get(id)?.()
  releases.delete(id)
  claims.delete(id)
}

/** 这一页能接着看的那些，新的在前。 */
export async function claimRemembered<T extends RememberedEntry>(
  key: string,
  schema: z.ZodType<T>,
): Promise<T[]> {
  const ids = readStored(key).map((entry) => entry.id)
  const mine = await Promise.all(ids.map(claim))
  // 等的那一会儿别的页可能已经看完删掉了：以现在存着的为准。
  return readStored(key)
    .filter((entry) => mine[ids.indexOf(entry.id)])
    .flatMap((entry) => {
      const parsed = schema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
    .sort((a, b) => b.startedAt - a.startedAt)
}

// ── 图片 / 视频 / 音频那几轮（`useUnifiedGenerate`）──────────────

const RememberedRunItemSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  modelId: z.string(),
  startedAt: z.number(),
  index: z.number().optional(),
  operatorResultOwner: z
    .object({
      threadScope: z.string(),
      localThreadId: z.string(),
      pendingResultId: z.string(),
    })
    .optional(),
  /** 失败了要能原样再来一次。 */
  imageRequest: StudioGenerateSchema.optional(),
  videoRequest: GenerateVideoRequestSchema.optional(),
  /** 已有结果。同一轮里还有别的在跑时留着：回来时整面图墙一起重新读出来。 */
  settled: z.boolean().optional(),
})

const RememberedRunSchema = z.object({
  id: z.string(),
  mode: z.enum(['single', 'compare', 'variant']),
  outputType: z.enum(['IMAGE', 'VIDEO', 'AUDIO']),
  prompt: z.string(),
  startedAt: z.number(),
  items: z.array(RememberedRunItemSchema).min(1),
})

export type RememberedRunItem = z.infer<typeof RememberedRunItemSchema>
export type RememberedRun = z.infer<typeof RememberedRunSchema>

function readRun(key: string, runId: string): RememberedRun | undefined {
  const parsed = RememberedRunSchema.safeParse(
    readStored(key).find((entry) => entry.id === runId),
  )
  return parsed.success ? parsed.data : undefined
}

export function claimRememberedRuns(key: string): Promise<RememberedRun[]> {
  return claimRemembered(key, RememberedRunSchema)
}

/** 一条拿到了任务号。 */
export function rememberRunItem(
  key: string,
  run: Omit<RememberedRun, 'items'>,
  item: RememberedRunItem,
): void {
  const others = (readRun(key, run.id)?.items ?? []).filter(
    (stored) => stored.id !== item.id,
  )
  remember(key, { ...run, items: [...others, item] } satisfies RememberedRun)
}

/** 一条有了结果（或被取消）；整轮都有了就不用再记。视频逐条完成、逐条报，看过的不留。 */
export function settleRunItem(
  key: string,
  runId: string,
  itemId: string,
): void {
  const run = readRun(key, runId)
  if (!run) return
  const items =
    run.outputType === 'VIDEO'
      ? run.items.filter((item) => item.id !== itemId)
      : run.items.map((item) =>
          item.id === itemId ? { ...item, settled: true } : item,
        )
  if (items.every((item) => item.settled)) forget(key, runId)
  else remember(key, { ...run, items } satisfies RememberedRun)
}
