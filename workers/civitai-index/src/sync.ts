import { contentKey, mapModel, type IndexRow, type IndexVersion } from './rows'
import {
  CivitaiBusyError,
  PAGE_SIZE,
  type PopularPeriod,
  type Upstream,
} from './upstream'

/**
 * 每日同步，三段都走官方 REST，每段逐页写、写完才往下翻：
 *
 * 1. `syncNewest`：「最新」列表从头翻到上次同步完的时刻——新模型、出了新版本的
 *    老模型都在里面。隔了多久没同步就多翻多少页，不用另外补。
 * 2. `syncPopular`：下载榜前一千，刷新大家真的会看到的那些下载量。
 * 3. `recheckSlice`：本地的行分成 28 份，每天按 id 核对一份——改名、改标签、改分级
 *    这类不出新版本的变化，和被删掉的模型，都靠它，四周轮完一遍。
 *
 * 内容没变的行只更新计数（不碰全文索引与向量），D1 的写入量跟目录总量无关。
 */

/** 一个 workflow step 处理几页。 */
const PAGES_PER_STEP = 5
const DAY_MS = 24 * 60 * 60 * 1000
/**
 * 「最新」列表往回多翻两天：同步开始后才发布的、上次还没发布好（没有版本）的，
 * 这一轮补上。
 */
const NEWEST_OVERLAP_MS = 2 * DAY_MS
/** 下载榜翻几页（每页 50 个）。 */
const POPULAR_PAGES = 20
/** 全部本地行多少天按 id 核对完一遍。 */
export const RECHECK_DAYS = 28
/**
 * 一轮最多单独问多少个「按 id 查不到」的模型（一份约 2.5 万行）。真被删的远没有这么
 * 多，超过它就是按 id 查的接口漏得厉害，⛔ 一个个问下去。
 */
export const MAX_LOOKUPS = 4000
/** 一页里读不懂的模型超过这个比例 = 上游改了字段形状，停下而不是静默跳过。 */
const UNREADABLE_ABORT_RATIO = 0.5
/**
 * 正常一页里总有三成以上带成人内容；这么多个模型一个都没有，就是上游按地区只给了
 * 安全内容（官方文档写明会这样，且不报错）。
 */
const MIXED_PAGE_MIN = 40
const SAFE_LEVEL_MAX = 2
/** 每条写入 SQL 带多少行（整批作为一个 JSON 参数，压在 D1 单值 2 MB 之下）。 */
const WRITE_CHUNK_SIZE = 200

export interface SyncTotals {
  pages: number
  /** 上游给了多少个模型 */
  models: number
  /** 新的或内容变了的：整行重写 */
  written: number
  /** 只有下载量 / 点赞 / 作者头像变了 */
  countsUpdated: number
  /** 按 id 查不到、单独问过的 */
  lookups: number
  deleted: number
  unreadable: number
}

export interface SyncProgress extends SyncTotals {
  /** 下一步从哪儿接着；null = 从头 */
  cursor: string | null
  done: boolean
  /** 上游让等多久再来（毫秒）；0 = 不用等 */
  waitMs: number
}

export const EMPTY_TOTALS: SyncTotals = {
  pages: 0,
  models: 0,
  written: 0,
  countsUpdated: 0,
  lookups: 0,
  deleted: 0,
  unreadable: 0,
}

const UPSERT_SQL = `
INSERT INTO lora (
  model_id, version_id, version_name, name, creator, creator_image, model_type,
  nsfw, nsfw_level_min, nsfw_level_max, base_model, tags, trained_words,
  hash_autov3, download_count, thumbs_up_count, versions, images, permissions,
  created_at, last_version_at, light_fp, refreshed_at
)
SELECT
  json_extract(value, '$.modelId'),
  json_extract(value, '$.versionId'),
  json_extract(value, '$.versionName'),
  json_extract(value, '$.name'),
  json_extract(value, '$.creator'),
  json_extract(value, '$.creatorImage'),
  json_extract(value, '$.modelType'),
  json_extract(value, '$.nsfw'),
  json_extract(value, '$.nsfwLevelMin'),
  json_extract(value, '$.nsfwLevelMax'),
  json_extract(value, '$.baseModel'),
  json_extract(value, '$.tags'),
  json_extract(value, '$.trainedWords'),
  json_extract(value, '$.hashAutoV3'),
  json_extract(value, '$.downloadCount'),
  json_extract(value, '$.thumbsUpCount'),
  json_extract(value, '$.versions'),
  json_extract(value, '$.images'),
  json_extract(value, '$.permissions'),
  json_extract(value, '$.createdAt'),
  json_extract(value, '$.lastVersionAt'),
  json_extract(value, '$.lightFp'),
  json_extract(value, '$.refreshedAt')
FROM json_each(?1)
WHERE true
ON CONFLICT (model_id) DO UPDATE SET
  version_id = excluded.version_id,
  version_name = excluded.version_name,
  name = excluded.name,
  creator = excluded.creator,
  creator_image = excluded.creator_image,
  model_type = excluded.model_type,
  nsfw = excluded.nsfw,
  nsfw_level_min = excluded.nsfw_level_min,
  nsfw_level_max = excluded.nsfw_level_max,
  base_model = excluded.base_model,
  tags = excluded.tags,
  trained_words = excluded.trained_words,
  hash_autov3 = excluded.hash_autov3,
  download_count = excluded.download_count,
  thumbs_up_count = excluded.thumbs_up_count,
  versions = excluded.versions,
  images = excluded.images,
  permissions = excluded.permissions,
  created_at = excluded.created_at,
  last_version_at = excluded.last_version_at,
  light_fp = excluded.light_fp,
  refreshed_at = excluded.refreshed_at`

const COUNTS_SQL = `
UPDATE lora SET
  download_count = json_extract(j.value, '$.downloadCount'),
  thumbs_up_count = json_extract(j.value, '$.thumbsUpCount'),
  creator_image = json_extract(j.value, '$.creatorImage')
FROM json_each(?1) AS j
WHERE lora.model_id = json_extract(j.value, '$.modelId')`

const DELETE_SQL = `DELETE FROM lora WHERE model_id IN (SELECT value FROM json_each(?1))`

const LOCAL_SQL = `
SELECT model_id, name, creator_image, nsfw, nsfw_level_min, nsfw_level_max,
  tags, versions, download_count, thumbs_up_count, created_at
FROM lora WHERE model_id IN (SELECT value FROM json_each(?1))`

// 只要 id，走只含筛选列的覆盖索引（迁移 0006），不把 1.3 KB 的大行读进来。
const SLICE_SQL = `
SELECT model_id FROM lora INDEXED BY lora_filter
WHERE model_id > ?1 AND model_id % ${RECHECK_DAYS} = ?2
ORDER BY model_id LIMIT ${PAGE_SIZE}`

// 精确词表跟着完整数据一起重写：先删掉这批模型的旧词，再写新的。
const TERM_DELETE_SQL = `DELETE FROM lora_term WHERE model_id IN (SELECT value FROM json_each(?1))`
const TERM_INSERT_SQL = `
INSERT OR IGNORE INTO lora_term (term, model_id)
SELECT json_extract(value, '$.term'), json_extract(value, '$.modelId')
FROM json_each(?1)`
/** 一条写入 SQL 带多少个词（词很短，比行宽松得多）。 */
const TERM_CHUNK_SIZE = 2000

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

/** 数组列存成 JSON 文本：json_extract 取出来就是 TEXT，原样落库。 */
function toWritableRow(row: IndexRow) {
  return {
    ...row,
    terms: undefined,
    nsfw: row.nsfw ? 1 : 0,
    tags: JSON.stringify(row.tags),
    trainedWords: JSON.stringify(row.trainedWords),
    versions: JSON.stringify(row.versions),
    images: JSON.stringify(row.images),
    permissions: JSON.stringify(row.permissions),
  }
}

/** 写入（或覆盖）完整行与它们的精确词。 */
function fullRowStatements(
  db: D1Database,
  fullRows: readonly IndexRow[],
): D1PreparedStatement[] {
  const termRows = fullRows.flatMap((row) =>
    row.terms.map((term) => ({ term, modelId: row.modelId })),
  )
  return [
    ...chunk(fullRows.map(toWritableRow), WRITE_CHUNK_SIZE).map((rows) =>
      db.prepare(UPSERT_SQL).bind(JSON.stringify(rows)),
    ),
    ...chunk(
      fullRows.map((row) => row.modelId),
      WRITE_CHUNK_SIZE,
    ).map((ids) => db.prepare(TERM_DELETE_SQL).bind(JSON.stringify(ids))),
    ...chunk(termRows, TERM_CHUNK_SIZE).map((rows) =>
      db.prepare(TERM_INSERT_SQL).bind(JSON.stringify(rows)),
    ),
  ]
}

interface LocalRow {
  model_id: number
  name: string
  creator_image: string | null
  nsfw: number
  nsfw_level_min: number
  nsfw_level_max: number
  tags: string
  versions: string
  download_count: number
  thumbs_up_count: number
  created_at: number
}

function sameContent(local: LocalRow, row: IndexRow): boolean {
  return (
    contentKey(row) ===
    contentKey({
      name: local.name,
      nsfw: local.nsfw === 1,
      nsfwLevelMin: local.nsfw_level_min,
      nsfwLevelMax: local.nsfw_level_max,
      tags: JSON.parse(local.tags) as string[],
      versions: JSON.parse(local.versions) as IndexVersion[],
    })
  )
}

/** 上游给的模型 → 索引行；没有公开版本的跳过，多半读不懂就抛错。 */
function readModels(
  models: readonly unknown[],
  now: number,
): { rows: IndexRow[]; unreadable: number } {
  const mapped = models.map((model) => mapModel(model, now))
  const unreadable = mapped.filter((row) => row === 'unreadable').length
  if (unreadable > models.length * UNREADABLE_ABORT_RATIO) {
    throw new Error(
      `Civitai changed its format: ${unreadable} of ${models.length} models on one page could not be read`,
    )
  }
  return {
    rows: mapped.filter((row): row is IndexRow => typeof row === 'object'),
    unreadable,
  }
}

/** 与本地逐行比对着写：没有的、内容变了的写整行，其余只更新变了的计数。 */
async function writeRows(
  db: D1Database,
  rows: readonly IndexRow[],
): Promise<Pick<SyncTotals, 'written' | 'countsUpdated'>> {
  if (rows.length === 0) return { written: 0, countsUpdated: 0 }
  const { results } = await db
    .prepare(LOCAL_SQL)
    .bind(JSON.stringify(rows.map((row) => row.modelId)))
    .all<LocalRow>()
  const local = new Map(results.map((row) => [row.model_id, row]))

  const full: IndexRow[] = []
  const counts: Pick<
    IndexRow,
    'modelId' | 'downloadCount' | 'thumbsUpCount' | 'creatorImage'
  >[] = []
  for (const row of rows) {
    const existing = local.get(row.modelId)
    if (!existing) full.push(row)
    else if (!sameContent(existing, row)) {
      // 上架时间第一次记下就不改：删掉旧版本会让「最早一版」的时刻往后跳。
      full.push({ ...row, createdAt: existing.created_at })
    } else if (
      existing.download_count !== row.downloadCount ||
      existing.thumbs_up_count !== row.thumbsUpCount ||
      existing.creator_image !== row.creatorImage
    ) {
      const { modelId, downloadCount, thumbsUpCount, creatorImage } = row
      counts.push({ modelId, downloadCount, thumbsUpCount, creatorImage })
    }
  }

  const statements = [
    ...fullRowStatements(db, full),
    ...chunk(counts, WRITE_CHUNK_SIZE).map((part) =>
      db.prepare(COUNTS_SQL).bind(JSON.stringify(part)),
    ),
  ]
  if (statements.length > 0) await db.batch(statements)
  return { written: full.length, countsUpdated: counts.length }
}

/**
 * 搜索时现查上游拿到的模型写回索引（下次就不用再查），返回能用的模型 id，顺序
 * 照上游。
 */
export async function writeLiveModels(
  db: D1Database,
  models: readonly unknown[],
  now: number,
): Promise<number[]> {
  const { rows } = readModels(models, now)
  await writeRows(db, rows)
  return rows.map((row) => row.modelId)
}

/**
 * 从 `cursor` 往后最多走 `PAGES_PER_STEP` 页。上游让等一会儿时，带着已经走到的
 * 位置返回，由 workflow 睡够了再接着走。
 */
async function walk(
  cursor: string | null,
  readPage: (progress: SyncProgress) => Promise<void>,
): Promise<SyncProgress> {
  const progress: SyncProgress = {
    ...EMPTY_TOTALS,
    cursor,
    done: false,
    waitMs: 0,
  }
  while (!progress.done && progress.pages < PAGES_PER_STEP) {
    try {
      await readPage(progress)
    } catch (error) {
      if (!(error instanceof CivitaiBusyError)) throw error
      progress.waitMs = error.waitMs
      return progress
    }
    progress.pages += 1
  }
  return progress
}

/** 读进来的一页列表：先确认它是完整的，再写库。 */
async function applyListPage(
  db: D1Database,
  models: readonly unknown[],
  now: number,
  progress: SyncProgress,
): Promise<IndexRow[]> {
  const { rows, unreadable } = readModels(models, now)
  if (rows.length === 0) {
    throw new Error('Civitai sent a list page without a single usable LoRA')
  }
  if (
    rows.length >= MIXED_PAGE_MIN &&
    rows.every((row) => row.nsfwLevelMax <= SAFE_LEVEL_MAX)
  ) {
    throw new Error(
      'Civitai only sent safe-for-work LoRAs (it does this for some regions), so the list is incomplete',
    )
  }
  const { written, countsUpdated } = await writeRows(db, rows)
  progress.models += models.length
  progress.unreadable += unreadable
  progress.written += written
  progress.countsUpdated += countsUpdated
  return rows
}

/** 翻到下一页；游标原地不动就是列表坏了，⛔ 一直转圈。 */
function advance(progress: SyncProgress, nextCursor: string): void {
  if (nextCursor === progress.cursor) {
    throw new Error('Civitai kept sending the same list page')
  }
  progress.cursor = nextCursor
}

/**
 * 「最新」列表：翻到整页都早于上次同步完的时刻（再往回两天）为止。
 * `lastCompletedAt` 是 null（空库）时翻到列表结束。
 */
export function syncNewest(
  db: D1Database,
  upstream: Upstream,
  cursor: string | null,
  options: { lastCompletedAt: number | null; now: number },
): Promise<SyncProgress> {
  const { lastCompletedAt, now } = options
  return walk(cursor, async (progress) => {
    const page = await upstream.newestPage(progress.cursor)
    const rows = await applyListPage(db, page.models, now, progress)
    // 列表偶尔有几个先后颠倒，看整页最新的那个，不看最后一个。
    const newestAt = Math.max(...rows.map((row) => row.lastVersionAt))
    if (
      lastCompletedAt !== null &&
      newestAt < lastCompletedAt - NEWEST_OVERLAP_MS
    ) {
      progress.done = true
    } else if (page.nextCursor !== null) {
      advance(progress, page.nextCursor)
    } else if (lastCompletedAt === null) {
      progress.done = true
    } else {
      throw new Error(
        `Civitai's newest list broke off at ${new Date(newestAt).toISOString()}, before the last good sync (${new Date(lastCompletedAt).toISOString()})`,
      )
    }
  })
}

/** 下载榜的前 `POPULAR_PAGES` 页。`pagesRead` = 前几步已经翻过的页数。 */
export function syncPopular(
  db: D1Database,
  upstream: Upstream,
  cursor: string | null,
  options: { period: PopularPeriod; pagesRead: number; now: number },
): Promise<SyncProgress> {
  const { period, pagesRead, now } = options
  return walk(cursor, async (progress) => {
    const page = await upstream.popularPage(period, progress.cursor)
    await applyListPage(db, page.models, now, progress)
    const read = pagesRead + progress.pages + 1
    if (read >= POPULAR_PAGES) {
      progress.done = true
    } else if (page.nextCursor !== null) {
      advance(progress, page.nextCursor)
    } else {
      throw new Error(
        `Civitai's most downloaded list broke off after ${read} of ${POPULAR_PAGES} pages`,
      )
    }
  })
}

/**
 * 核对今天轮到的那一份本地行。按 id 查不到的逐个单独问，上游明说没有了才删；还在的
 * （只是不进列表）留着。`lookups` = 前几步已经单独问过的个数。
 */
export function recheckSlice(
  db: D1Database,
  upstream: Upstream,
  cursor: string | null,
  options: { lookups: number; now: number },
): Promise<SyncProgress> {
  const { lookups, now } = options
  const slice = Math.floor(now / DAY_MS) % RECHECK_DAYS
  return walk(cursor, async (progress) => {
    const { results } = await db
      .prepare(SLICE_SQL)
      .bind(Number(progress.cursor ?? 0), slice)
      .all<{ model_id: number }>()
    const ids = results.map((row) => row.model_id)
    if (ids.length === 0) {
      progress.done = true
      return
    }

    const models = await upstream.modelsByIds(ids)
    if (models.length === 0 && ids.length === PAGE_SIZE) {
      throw new Error(
        `Civitai knew none of ${ids.length} LoRAs we asked for by id, so nothing was removed`,
      )
    }
    const found = new Set(
      models.map((model) => (model as { id?: unknown } | null)?.id),
    )
    const missing = ids.filter((id) => !found.has(id))
    const gone: number[] = []
    if (lookups + progress.lookups + missing.length > MAX_LOOKUPS) {
      throw new Error(
        `Civitai left out more than ${MAX_LOOKUPS} LoRAs we asked for by id, so its answers look incomplete`,
      )
    }
    try {
      for (const id of missing) {
        const isGone = await upstream.isGone(id)
        progress.lookups += 1
        if (isGone) gone.push(id)
      }
    } finally {
      // 问到一半被叫停，这一页下次要重来：已确认没有的先删掉，⛔ 每次从头问同一批。
      if (gone.length > 0) {
        await db.prepare(DELETE_SQL).bind(JSON.stringify(gone)).run()
        progress.deleted += gone.length
      }
    }

    const { rows, unreadable } = readModels(models, now)
    const { written, countsUpdated } = await writeRows(db, rows)
    progress.models += models.length
    progress.unreadable += unreadable
    progress.written += written
    progress.countsUpdated += countsUpdated
    progress.cursor = String(ids.at(-1))
    progress.done = ids.length < PAGE_SIZE
  })
}

export async function readLastCompletedAt(
  db: D1Database,
): Promise<number | null> {
  const state = await db
    .prepare('SELECT last_completed_at FROM sync_state WHERE id = 1')
    .first<{ last_completed_at: number | null }>()
  return state?.last_completed_at ?? null
}

export async function recordSyncCompleted(
  db: D1Database,
  now: number,
): Promise<number> {
  const total = await db
    .prepare('SELECT count(*) AS count FROM lora')
    .first<{ count: number }>()
  const rowCount = total?.count ?? 0
  await db
    .prepare(
      'UPDATE sync_state SET last_completed_at = ?1, last_error = NULL, row_count = ?2 WHERE id = 1',
    )
    .bind(now, rowCount)
    .run()
  // count_cache 不清：过期的旧总数照用、后台重数（见 search.ts 的 countMatches /
  // warmBrowseCounts）。
  // 让规划器的统计跟上当天的数据（只在需要时重算，通常几百毫秒）。
  await db.prepare('PRAGMA optimize').run()
  return rowCount
}

export async function recordSyncError(
  db: D1Database,
  message: string,
): Promise<void> {
  await db
    .prepare('UPDATE sync_state SET last_error = ?1 WHERE id = 1')
    .bind(message.slice(0, 1000))
    .run()
}
