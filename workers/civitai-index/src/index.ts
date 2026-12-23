import {
  WorkflowEntrypoint,
  type Workflow,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from 'cloudflare:workers'

import { embedPending, type SemanticIndexBinding } from './meaning'
import {
  SearchInputSchema,
  searchIndex,
  warmBrowseCounts,
  type SearchTimings,
} from './search'
import {
  EMPTY_TOTALS,
  readLastCompletedAt,
  recheckSlice,
  recordSyncCompleted,
  recordSyncError,
  syncNewest,
  syncPopular,
  type SyncProgress,
  type SyncTotals,
} from './sync'
import { civitaiUpstream, searchCivitaiLive } from './upstream'
import {
  buildWordSegment,
  finishWordDictionary,
  resetWordDictionary,
  WORD_SEGMENTS,
} from './words'

export interface Env {
  DB: D1Database
  SYNC_WORKFLOW: Workflow<SyncParams>
  /** wrangler secret；与 Vercel 的 CIVITAI_INDEX_TOKEN 同值 */
  INDEX_TOKEN: string
  /** semantic-index 的 SemanticIndex 入口（service binding），见 src/meaning.ts */
  SEMANTIC: SemanticIndexBinding
}

interface SyncParams {
  /** 只补算向量、不同步（首灌、或排查时） */
  embedOnly?: boolean
  /** 只重建纠错词表、不同步（首灌、或排查时） */
  wordsOnly?: boolean
}

/** 同步的一段最多走多少个 step（每步 500 个模型）——一百万个的余量，防死循环。 */
const MAX_PHASE_STEPS = 2000
/**
 * 上游让等的时候：每次至少等 30 秒（它说 0 秒也不立刻回去），一轮总共最多等 6 小时，
 * 再多就算这一轮失败——明天从同一个地方补，不丢。
 */
const MIN_WAIT_MS = 30_000
const MAX_TOTAL_WAIT_MS = 6 * 60 * 60 * 1000
/** 算向量最多走多少个 step（每步 5 千行）：首灌 68 万行约 140 步。 */
const MAX_EMBED_STEPS = 300

const SYNC_STEP_CONFIG: WorkflowStepConfig = {
  retries: { limit: 5, delay: '1 minute', backoff: 'exponential' },
  timeout: '15 minutes',
}

/**
 * 慢于它的搜索在 Workers Logs 里留一行 `slow_search`（条件 + 各段耗时）。应用侧
 * 每次等 8 秒，这条线远低于它，变慢的苗头在超时之前就看得见。
 */
const SLOW_SEARCH_MS = 2000

/** 保温（与 wrangler.jsonc 的第二条 cron 同一串）：读一行，让 D1 别睡过去。 */
const KEEP_WARM_CRON = '*/3 * * * *'

function json(body: unknown, status = 200, serverTiming?: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(serverTiming === undefined ? {} : { 'Server-Timing': serverTiming }),
    },
  })
}

function isAuthorized(request: Request, env: Env): boolean {
  const header = request.headers.get('Authorization') ?? ''
  const expected = `Bearer ${env.INDEX_TOKEN}`
  if (!env.INDEX_TOKEN || header.length !== expected.length) return false
  let diff = 0
  for (let index = 0; index < expected.length; index += 1) {
    diff |= header.charCodeAt(index) ^ expected.charCodeAt(index)
  }
  return diff === 0
}

async function startSync(
  env: Env,
  id: string,
  params: SyncParams = {},
): Promise<string> {
  const instance = await env.SYNC_WORKFLOW.create({ id, params })
  return instance.id
}

const civitaiIndexWorker = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    if (!isAuthorized(request, env)) {
      return json({ error: 'Unauthorized' }, 401)
    }
    const { pathname } = new URL(request.url)

    if (request.method === 'POST' && pathname === '/search') {
      const parsed = SearchInputSchema.safeParse(
        await request.json().catch(() => null),
      )
      if (!parsed.success) {
        return json({ error: 'Invalid search input' }, 400)
      }
      const startedAt = Date.now()
      const timings: SearchTimings = { countMs: 0, pageMs: 0, meaningMs: 0 }
      const search = searchIndex(env.DB, parsed.data, {
        timings,
        semantic: env.SEMANTIC,
        live: searchCivitaiLive,
        defer: (work) => ctx.waitUntil(work.catch(() => undefined)),
      }).finally(() => {
        const totalMs = Date.now() - startedAt
        if (totalMs < SLOW_SEARCH_MS) return
        console.log(
          JSON.stringify({
            event: 'slow_search',
            totalMs,
            ...timings,
            input: parsed.data,
          }),
        )
      })
      // 应用侧超时断开后照样跑完、留下日志：最慢的那些正是要看的。
      ctx.waitUntil(search.catch(() => undefined))
      const result = await search
      return json(
        result,
        200,
        `index;dur=${Date.now() - startedAt}, count;dur=${timings.countMs}, page;dur=${timings.pageMs}, meaning;dur=${timings.meaningMs}`,
      )
    }

    if (request.method === 'GET' && pathname === '/status') {
      const state = await env.DB.prepare(
        'SELECT last_completed_at, last_error, row_count FROM sync_state WHERE id = 1',
      ).first()
      return json(state)
    }

    // 手动开一轮（首灌、或排查时不想等到明天）。
    if (request.method === 'POST' && pathname === '/sync') {
      return json({ id: await startSync(env, `manual-${Date.now()}`) })
    }

    // 只重建纠错词表（迁移 0008 首灌、或排查时）。
    if (request.method === 'POST' && pathname === '/words') {
      return json({
        id: await startSync(env, `words-${Date.now()}`, { wordsOnly: true }),
      })
    }

    // 只补算向量（首灌按意思搜、或换了拼文字的口径之后）。
    if (request.method === 'POST' && pathname === '/embed') {
      return json({
        id: await startSync(env, `embed-${Date.now()}`, { embedOnly: true }),
      })
    }

    return json({ error: 'Not found' }, 404)
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (controller.cron === KEEP_WARM_CRON) {
      ctx.waitUntil(
        env.DB.prepare('SELECT 1 FROM sync_state WHERE id = 1')
          .first()
          .catch(() => undefined),
      )
      return
    }
    const day = new Date(controller.scheduledTime).toISOString().slice(0, 10)
    // 同一天只开一轮：cron 重投时 id 撞车，create 抛错，吞掉即可。
    ctx.waitUntil(startSync(env, `daily-${day}`).catch(() => undefined))
  },
}

export default civitaiIndexWorker

export class CivitaiIndexSyncWorkflow extends WorkflowEntrypoint<
  Env,
  SyncParams
> {
  async run(event: WorkflowEvent<SyncParams>, step: WorkflowStep) {
    if (event.payload.embedOnly) return { embedded: await this.embedAll(step) }
    if (event.payload.wordsOnly) return { words: await this.buildWords(step) }

    // 用实例创建时刻当这一轮写入的 refreshed_at：重放时值不变。
    const now = event.timestamp.getTime()
    const { DB: db } = this.env
    const wait = { totalMs: 0 }
    const synced: Record<string, SyncTotals> = {}

    try {
      const lastCompletedAt = await step.do('last-completed', () =>
        readLastCompletedAt(db),
      )
      synced.newest = await this.runPhase(step, wait, 'newest', (cursor) =>
        syncNewest(db, civitaiUpstream, cursor, { lastCompletedAt, now }),
      )
      for (const period of ['AllTime', 'Month'] as const) {
        const name = `popular-${period}`
        synced[name] = await this.runPhase(step, wait, name, (cursor, sofar) =>
          syncPopular(db, civitaiUpstream, cursor, {
            period,
            pagesRead: sofar.pages,
            now,
          }),
        )
      }
      synced.recheck = await this.runPhase(
        step,
        wait,
        'recheck',
        (cursor, sofar) =>
          recheckSlice(db, civitaiUpstream, cursor, {
            lookups: sofar.lookups,
            now,
          }),
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown'
      await step.do('record-error', () => recordSyncError(db, message))
      throw error
    }

    const rowCount = await step.do('complete', () =>
      recordSyncCompleted(this.env.DB, Date.now()),
    )
    // 失败不算这一轮失败：数据已经同步完，没热到的组合由搜索时的后台重数兜住。
    const warmedCounts = await step
      .do('warm-counts', SYNC_STEP_CONFIG, () => warmBrowseCounts(this.env.DB))
      .catch(() => 0)
    // 同上：没算完的行明天这一轮接着算，期间只是按意思搜不到它们。
    const embedded = await this.embedAll(step).catch(() => -1)
    // 同上：失败就照用昨天的词表，只是今天新出现的词纠不到。
    const words = await this.buildWords(step).catch(() => -1)
    return { ...synced, rowCount, warmedCounts, embedded, words }
  }

  /** 一段同步：一步接一步走到底，上游让等就睡够了再接着。返回这一段的合计。 */
  private async runPhase(
    step: WorkflowStep,
    wait: { totalMs: number },
    name: string,
    advance: (
      cursor: string | null,
      sofar: SyncTotals,
    ) => Promise<SyncProgress>,
  ): Promise<SyncTotals> {
    const totals = { ...EMPTY_TOTALS }
    let cursor: string | null = null
    for (let index = 0; index < MAX_PHASE_STEPS; index += 1) {
      const progress: SyncProgress = await step.do(
        `${name}-${index}`,
        SYNC_STEP_CONFIG,
        () => advance(cursor, totals),
      )
      cursor = progress.cursor
      for (const key of Object.keys(totals) as (keyof SyncTotals)[]) {
        totals[key] += progress[key]
      }
      if (progress.done) return totals
      if (progress.waitMs > 0) {
        const waitMs = Math.max(progress.waitMs, MIN_WAIT_MS)
        wait.totalMs += waitMs
        if (wait.totalMs > MAX_TOTAL_WAIT_MS) {
          throw new Error(
            'Civitai kept asking us to slow down for more than 6 hours, so this run stopped',
          )
        }
        await step.sleep(`${name}-wait-${index}`, waitMs)
      }
    }
    throw new Error(`${name} did not finish within ${MAX_PHASE_STEPS} steps`)
  }

  /** 按首字分段重建纠错词表（见 src/words.ts），返回词表里有几个词。 */
  private async buildWords(step: WorkflowStep): Promise<number> {
    await step.do('words-reset', SYNC_STEP_CONFIG, () =>
      resetWordDictionary(this.env.DB),
    )
    for (const first of WORD_SEGMENTS) {
      await step.do(`words-${first}`, SYNC_STEP_CONFIG, () =>
        buildWordSegment(this.env.DB, first),
      )
    }
    return step.do('words-index', SYNC_STEP_CONFIG, () =>
      finishWordDictionary(this.env.DB),
    )
  }

  /** 把今天新出现 / 变过的行算成向量，直到没有剩下的。返回算了几行。 */
  private async embedAll(step: WorkflowStep): Promise<number> {
    let embedded = 0
    for (let index = 0; index < MAX_EMBED_STEPS; index += 1) {
      const progress = await step.do(`embed-${index}`, SYNC_STEP_CONFIG, () =>
        embedPending(this.env.DB, this.env.SEMANTIC),
      )
      embedded += progress.embedded
      if (progress.done) return embedded
    }
    throw new Error(`Embedding did not finish within ${MAX_EMBED_STEPS} steps`)
  }
}
