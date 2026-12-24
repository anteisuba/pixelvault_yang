import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CivitaiIndexSyncWorkflow, type Env } from './index'
import {
  searchIndex,
  warmBrowseCounts,
  SearchInputSchema,
  TOTAL_CAP,
  type SearchInput,
} from './search'
import {
  clearMeaningCache,
  embedPending,
  loraMeaningText,
  type SemanticIndexBinding,
} from './meaning'
import {
  EMPTY_TOTALS,
  MAX_LOOKUPS,
  RECHECK_DAYS,
  recheckSlice,
  recordSyncCompleted,
  recordSyncError,
  syncNewest,
  syncPopular,
  writeLiveModels,
  type SyncProgress,
  type SyncTotals,
} from './sync'
import { createTestDb } from './test/d1'
import {
  FakeCivitai,
  imageUuid,
  jsonResponse,
  restModel,
  type FakeModel,
} from './test/fake-civitai'
import { civitaiUpstream, PAGE_SIZE, POPULAR_PAGE_SIZE } from './upstream'
import {
  buildWordSegment,
  editDistance,
  finishWordDictionary,
  WORD_SEGMENTS,
} from './words'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
/** 这一轮同步开始的时刻，和上一次同步完的时刻（隔了三周）。 */
const NOW = Date.parse('2026-12-23T19:00:00.000Z')
const LAST_SYNC = Date.parse('2026-12-02T19:30:00.000Z')

const iso = (ms: number) => new Date(ms).toISOString()

/** 不走同步，直接把这些模型写进索引（搜索那几组只要库里有东西）。 */
async function load(db: D1Database, models: readonly FakeModel[]) {
  for (let index = 0; index < models.length; index += 200) {
    const part = models.slice(index, index + 200)
    await writeLiveModels(db, part.map(restModel), 1_000)
  }
}

/** 一段同步走到底，返回合计与走了几步。 */
async function runToEnd(
  advance: (cursor: string | null, sofar: SyncTotals) => Promise<SyncProgress>,
) {
  const totals = { ...EMPTY_TOTALS, steps: 0 }
  let cursor: string | null = null
  while (totals.steps < 50) {
    const progress = await advance(cursor, totals)
    totals.steps += 1
    for (const key of Object.keys(EMPTY_TOTALS) as (keyof SyncTotals)[]) {
      totals[key] += progress[key]
    }
    cursor = progress.cursor
    if (progress.done) return totals
  }
  throw new Error('phase did not finish')
}

const newest = (cursor: string | null, lastCompletedAt: number | null) =>
  syncNewest(db, civitaiUpstream, cursor, { lastCompletedAt, now: NOW })
const recheck = (cursor: string | null = null, lookups = 0) =>
  recheckSlice(db, civitaiUpstream, cursor, { lookups, now: NOW })

/** 换一份假的上游目录；返回它，好看发了哪些请求。 */
function serve(catalog: FakeModel[]): FakeCivitai {
  const civitai = new FakeCivitai(catalog, NOW)
  vi.stubGlobal('fetch', civitai.fetch)
  return civitai
}

async function localRows() {
  const { results } = await db
    .prepare(
      'SELECT model_id, name, light_fp, download_count, creator_image, created_at FROM lora ORDER BY model_id',
    )
    .all<{
      model_id: number
      name: string
      light_fp: string
      download_count: number
      creator_image: string | null
      created_at: number
    }>()
  return results
}

function search(db: D1Database, input: Partial<SearchInput>) {
  return searchIndex(
    db,
    SearchInputSchema.parse({ sort: 'downloads', pageSize: 50, ...input }),
  )
}

let db: D1Database
let dispose: () => Promise<void>

beforeEach(async () => {
  ;({ db, dispose } = await createTestDb())
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await dispose()
})

describe('syncNewest', () => {
  /** 从 `newestAt` 往回每 20 分钟一个；隔一个带成人内容，和真目录一样混着。 */
  const published = (count: number, newestAt: number, firstId = 1) =>
    Array.from({ length: count }, (_, index) => ({
      id: firstId + index,
      name: `model ${firstId + index}`,
      nsfwLevel: index % 2 === 0 ? [1] : [8],
      publishedAt: iso(newestAt - index * 20 * MINUTE_MS),
    }))

  it('catches up everything since the last good sync, and stops there', async () => {
    // 三周里 1,512 个，再往前还有 1,000 个更老的。
    const catalog = published(2_512, NOW - MINUTE_MS)
    const civitai = serve(catalog)

    const first = await runToEnd((cursor) => newest(cursor, LAST_SYNC))
    expect(first.steps).toBeGreaterThan(1)
    const local = new Set((await localRows()).map((row) => row.model_id))
    const missed = catalog.filter(
      (model) =>
        Date.parse(model.publishedAt) >= LAST_SYNC - 2 * DAY_MS &&
        !local.has(model.id),
    )
    expect(missed).toEqual([])
    expect(civitai.requests.length).toBeLessThan(catalog.length / PAGE_SIZE - 5)

    // 第二天：只翻最近几页，没变的一行都不写。
    civitai.requests = []
    const second = await runToEnd((cursor) => newest(cursor, NOW))
    expect(second).toMatchObject({ steps: 1, written: 0, countsUpdated: 0 })
    expect(civitai.requests.length).toBeLessThanOrEqual(3)
  })

  it('reads an empty index from the newest model to the very end', async () => {
    serve(published(650, NOW))
    const totals = await runToEnd((cursor) => newest(cursor, null))
    expect(totals.written).toBe(650)
    expect(await localRows()).toHaveLength(650)
  })

  it('picks up an old model with a new version, keeping its first listing date', async () => {
    const old: FakeModel = {
      id: 5,
      name: 'old',
      publishedAt: '2024-05-01T00:00:00.000Z',
    }
    await load(db, [old])
    serve([
      {
        ...old,
        publishedAt: iso(NOW - DAY_MS),
        otherVersions: [{ baseModel: 'Anima', publishedAt: iso(NOW) }],
      },
      { id: 4, name: 'older', publishedAt: '2024-01-01T00:00:00.000Z' },
      ...published(PAGE_SIZE, LAST_SYNC - 30 * DAY_MS, 100),
    ])

    await runToEnd((cursor) => newest(cursor, LAST_SYNC))
    const row = (await localRows()).find((entry) => entry.model_id === 5)
    expect(row?.created_at).toBe(Date.parse('2024-05-01T00:00:00.000Z'))
    const { rows } = await search(db, { baseModels: ['Anima'] })
    expect(rows.map((entry) => entry.modelId)).toEqual([5])
  })

  it('leaves rows from the old sync alone when nothing really changed', async () => {
    const model: FakeModel = {
      id: 1,
      name: 'alpha',
      tags: ['style', 'anime'],
      downloadCount: 10,
      publishedAt: iso(NOW),
    }
    await load(db, [model])
    // 旧同步写的：指纹算法不同、标签先后不同、没有作者头像。
    await db
      .prepare(
        `UPDATE lora SET light_fp = 'legacy', embedded_fp = 'legacy',
           tags = '["anime","style"]', creator_image = NULL`,
      )
      .run()

    serve([{ ...model, downloadCount: 99 }])
    const totals = await runToEnd((cursor) => newest(cursor, null))
    expect(totals).toMatchObject({ written: 0, countsUpdated: 1 })
    expect(await localRows()).toMatchObject([
      { light_fp: 'legacy', download_count: 99, creator_image: 'avatar-1' },
    ])
  })

  it('skips a model that has no published version yet', async () => {
    serve([
      { id: 1, name: 'draft', noVersion: true },
      { id: 2, name: 'ready' },
    ])
    await runToEnd((cursor) => newest(cursor, null))
    expect((await localRows()).map((row) => row.model_id)).toEqual([2])
  })

  it('keeps its place and reports the wait when Civitai asks to slow down', async () => {
    const civitai = serve(published(450, NOW))
    civitai.overrides.set(2, () =>
      jsonResponse({}, 429, { 'Retry-After': '45' }),
    )

    const stopped = await newest(null, null)
    expect(stopped).toMatchObject({ pages: 2, done: false, waitMs: 45_000 })
    expect(await localRows()).toHaveLength(200)

    const rest = await newest(stopped.cursor, null)
    expect(rest).toMatchObject({ pages: 3, done: true, written: 250 })
    expect(await localRows()).toHaveLength(450)
  })

  it.each([
    [
      'the list breaks off before the last good sync',
      () => ({
        items: published(PAGE_SIZE, NOW).map(restModel),
        metadata: {},
      }),
      /broke off/,
    ],
    [
      'the answer is not a list',
      () => ({ error: 'invalid_api_key' }),
      /cannot read/,
    ],
    [
      'the list is empty',
      () => ({ items: [], metadata: {} }),
      /without a single usable LoRA/,
    ],
    [
      'the models changed shape',
      () => ({
        items: published(PAGE_SIZE, NOW).map((model) => ({
          ...restModel(model),
          modelVersions: undefined,
        })),
        metadata: { nextCursor: 'x' },
      }),
      /changed its format/,
    ],
    [
      'only safe models come back',
      () => ({
        items: published(PAGE_SIZE, NOW).map((model) =>
          restModel({ ...model, nsfwLevel: [1, 2] }),
        ),
        metadata: { nextCursor: 'x' },
      }),
      /safe-for-work/,
    ],
  ])('fails instead of calling it the end when %s', async (_, body, reason) => {
    await load(db, [{ id: 9_999, name: 'kept' }])
    serve([]).overrides.set(0, () => jsonResponse(body()))
    await expect(newest(null, LAST_SYNC)).rejects.toThrow(reason)
    expect((await localRows()).map((row) => row.name)).toContain('kept')
  })
})

describe('syncPopular', () => {
  const popular = (cursor: string | null, sofar: SyncTotals) =>
    syncPopular(db, civitaiUpstream, cursor, {
      period: 'AllTime',
      pagesRead: sofar.pages,
      now: NOW,
    })
  const ranked = (count: number): FakeModel[] =>
    Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      name: `model ${index + 1}`,
      nsfwLevel: index % 2 === 0 ? [1] : [8],
      downloadCount: 10_000 - index,
    }))

  it('refreshes the counts of the thousand most downloaded and nothing further', async () => {
    const catalog = ranked(1_100)
    await load(
      db,
      catalog.map((model) => ({ ...model, downloadCount: 1 })),
    )
    const civitai = serve(catalog)

    const totals = await runToEnd(popular)
    expect(civitai.requests).toHaveLength(1_000 / POPULAR_PAGE_SIZE)
    expect(totals).toMatchObject({ written: 0, countsUpdated: 1_000 })
    const rows = await localRows()
    expect(rows[999]?.download_count).toBe(9_001)
    expect(rows[1_000]?.download_count).toBe(1)
  })

  it('fails when the list breaks off early', async () => {
    serve(ranked(120))
    await expect(runToEnd(popular)).rejects.toThrow(/broke off after 3 of 20/)
  })
})

describe('recheckSlice', () => {
  const slice = Math.floor(NOW / DAY_MS) % RECHECK_DAYS
  /** 第 n 个今天轮到的 id。 */
  const due = (n: number) => slice + RECHECK_DAYS * (n + 1)

  it('removes only models Civitai says are gone, and only from today’s share', async () => {
    const kept: FakeModel = { id: due(0), name: 'kept' }
    const adult: FakeModel = { id: due(1), name: 'adult', nsfwLevel: [16] }
    const unlisted: FakeModel = { id: due(2), name: 'unlisted' }
    const takenDown: FakeModel = { id: due(3), name: 'taken down' }
    await load(db, [
      kept,
      adult,
      unlisted,
      takenDown,
      { id: due(4), name: 'deleted' },
      { id: due(5) + 1, name: 'deleted, but not due today' },
    ])
    serve([
      kept,
      adult,
      { ...unlisted, unlisted: true },
      { ...takenDown, takenDown: true },
    ])

    expect(await recheck()).toMatchObject({
      done: true,
      lookups: 3,
      deleted: 2,
    })
    expect((await localRows()).map((row) => row.name)).toEqual([
      'kept',
      'adult',
      'unlisted',
      'deleted, but not due today',
    ])
    const terms = await db
      .prepare('SELECT count(*) AS count FROM lora_term WHERE model_id = ?1')
      .bind(due(4))
      .first<{ count: number }>()
    expect(terms?.count).toBe(0)
  })

  it('goes through every due row once in 28 days and picks up silent edits', async () => {
    const catalog = Array.from({ length: 1_200 }, (_, index) => ({
      id: due(index),
      name: `model ${index}`,
    }))
    await load(db, catalog)
    serve(
      catalog.map((model, index) =>
        index === 1_199 ? { ...model, name: 'renamed' } : model,
      ),
    )
    const totals = await runToEnd((cursor) => recheck(cursor))
    expect(totals).toMatchObject({ models: 1_200, written: 1, deleted: 0 })
    expect((await search(db, { q: 'renamed' })).rows).toHaveLength(1)
  })

  it('removes nothing when Civitai suddenly knows none of them', async () => {
    const catalog = Array.from({ length: PAGE_SIZE }, (_, index) => ({
      id: due(index),
      name: `model ${index}`,
    }))
    await load(db, catalog)
    serve([])
    await expect(recheck()).rejects.toThrow(/knew none of 100/)
    expect(await localRows()).toHaveLength(PAGE_SIZE)
  })

  it('removes nothing on a 404 that does not name the model', async () => {
    await load(db, [{ id: due(0), name: 'kept' }])
    serve([]).overrides.set(1, () => jsonResponse({ message: 'moved' }, 404))
    await expect(recheck()).rejects.toThrow(/without saying the model is gone/)
    expect(await localRows()).toHaveLength(1)
  })

  it('gets through a page with more missing models than Civitai answers in one go', async () => {
    await load(
      db,
      Array.from({ length: 12 }, (_, index) => ({
        id: due(index),
        name: `deleted ${index}`,
      })),
    )
    const civitai = serve([{ id: due(12), name: 'kept' }])
    // 每次重来只答得了 1 次列表 + 4 次单独问，第 6 次请求就叫停。
    for (let n = 5; n < 60; n += 6) {
      civitai.overrides.set(n, () =>
        jsonResponse({}, 429, { 'Retry-After': '60' }),
      )
    }

    expect(await recheck()).toMatchObject({
      done: false,
      waitMs: 60_000,
      lookups: 4,
      deleted: 4,
    })
    expect(await localRows()).toHaveLength(8)

    const rest = await runToEnd((cursor, sofar) =>
      recheck(cursor, sofar.lookups),
    )
    expect(rest).toMatchObject({ lookups: 8, deleted: 8 })
    expect(await localRows()).toHaveLength(0)
  })

  it('stops asking one by one when far too many are left out', async () => {
    await load(db, [{ id: due(0), name: 'kept' }])
    const civitai = serve([])
    await expect(recheck(null, MAX_LOOKUPS)).rejects.toThrow(/incomplete/)
    expect(civitai.requests).toHaveLength(1)
  })
})

describe('daily workflow', () => {
  function run(sleeps: number[] = []) {
    const workflow = new CivitaiIndexSyncWorkflow({} as never, {} as never)
    Object.assign(workflow, {
      env: {
        DB: db,
        SEMANTIC: { upsert: async () => 0, query: async () => [] },
      } as unknown as Env,
    })
    const step = {
      do: async (_name: string, ...rest: unknown[]) =>
        (rest.at(-1) as () => unknown)(),
      sleep: async (_name: string, ms: number) => {
        sleeps.push(ms)
      },
    }
    return workflow.run(
      { payload: {}, timestamp: new Date(NOW), instanceId: 'daily' },
      step as never,
    )
  }
  const syncState = () =>
    db
      .prepare(
        'SELECT last_completed_at, last_error, row_count FROM sync_state',
      )
      .first<{
        last_completed_at: number | null
        last_error: string | null
        row_count: number | null
      }>()

  it('runs all phases, waits when told to, and clears the last error', async () => {
    await recordSyncCompleted(db, LAST_SYNC)
    await recordSyncError(db, 'yesterday went wrong')
    const catalog: FakeModel[] = Array.from({ length: 1_400 }, (_, index) => ({
      id: index + 1,
      name: `model ${index + 1}`,
      nsfwLevel: index % 2 === 0 ? [1] : [8],
      downloadCount: index,
      publishedAt: iso(NOW - index * 30 * MINUTE_MS),
    }))
    const civitai = serve(catalog)
    civitai.overrides.set(3, () =>
      jsonResponse({}, 503, { 'Retry-After': '2' }),
    )

    const sleeps: number[] = []
    const result = await run(sleeps)
    expect(sleeps).toEqual([30_000])
    expect(result).toMatchObject({
      'popular-AllTime': { pages: 20 },
      'popular-Month': { pages: 20 },
      recheck: { deleted: 0 },
    })
    const state = await syncState()
    expect(state?.last_error).toBeNull()
    expect(state?.last_completed_at).toBeGreaterThan(LAST_SYNC)
    expect(state?.row_count).toBeGreaterThan(1_000)
  }, 60_000)

  it('records why it failed and keeps the last good time, so tomorrow catches up', async () => {
    await recordSyncCompleted(db, LAST_SYNC)
    serve([]).overrides.set(0, () =>
      jsonResponse({ error: 'invalid_api_key' }, 403),
    )
    await expect(run()).rejects.toThrow()
    expect(await syncState()).toMatchObject({
      last_completed_at: LAST_SYNC,
      last_error:
        'Civitai refused the newest LoRA list (HTTP 403: invalid_api_key)',
    })
  })

  it('gives up when Civitai keeps asking to slow down for hours', async () => {
    const civitai = serve([])
    for (let index = 0; index < 10; index += 1) {
      civitai.overrides.set(index, () =>
        jsonResponse({}, 429, { 'Retry-After': '3600' }),
      )
    }
    const sleeps: number[] = []
    await expect(run(sleeps)).rejects.toThrow(/more than 6 hours/)
    expect(sleeps).toHaveLength(6)
    expect((await syncState())?.last_error).toMatch(/slow down/)
  })
})

const SEARCH_FIXTURE: FakeModel[] = [
  {
    id: 1,
    name: '银发少女 Silver Hair',
    tags: ['character'],
    downloadCount: 500,
    thumbsUpCount: 5,
  },
  {
    id: 2,
    name: 'Silver',
    tags: ['style'],
    downloadCount: 10,
    thumbsUpCount: 50,
    baseModel: 'Pony',
  },
  {
    id: 3,
    name: 'Lifestyle photo',
    tags: ['lifestyle'],
    downloadCount: 300,
    trainedWords: ['silverlight'],
  },
  {
    id: 4,
    name: 'Spicy outfit',
    tags: ['clothing'],
    nsfwLevel: [1, 16],
    downloadCount: 900,
  },
  { id: 5, name: 'My OC maker', downloadCount: 50 },
  { id: 6, name: 'Rococo palace', downloadCount: 60 },
  { id: 7, name: 'Explicit study', nsfwLevel: [8, 16], downloadCount: 70 },
]

describe('searchIndex', () => {
  beforeEach(async () => {
    await load(db, SEARCH_FIXTURE)
  })

  it('finds substrings in names, trigger words and CJK names', async () => {
    const silver = await search(db, { q: 'silver' })
    expect(silver.rows.map((row) => row.modelId).sort()).toEqual([1, 2, 3])
    expect(silver.total).toBe(3)
    expect(
      (await search(db, { q: '银发少' })).rows.map((row) => row.modelId),
    ).toEqual([1])
    // 两个字的中文词不够 trigram，查整词表。
    expect(
      (await search(db, { q: '银发' })).rows.map((row) => row.modelId),
    ).toEqual([1])
  })

  it('ranks an exact name match above prefix and contains matches', async () => {
    const { rows } = await search(db, { q: 'silver', sort: 'relevance' })
    expect(rows.map((row) => row.modelId)).toEqual([2, 1, 3])
  })

  it('ranks names containing every query word above tag-only matches', async () => {
    await load(db, [
      ...SEARCH_FIXTURE,
      {
        id: 8,
        name: 'Popular pack',
        tags: ['silver', 'hair'],
        downloadCount: 10_000,
      },
    ])
    const { rows } = await search(db, { q: 'hair silver', sort: 'relevance' })
    expect(rows.map((row) => row.modelId)).toEqual([1, 8])
  })

  // owner 2026-09-27：安全 = 至少一张 ≤ Soft，仅 NSFW = 至少一张 > Soft，两档不互斥。
  it('applies the existence-based safe and NSFW-only filters', async () => {
    const safe = await search(db, { nsfw: { someImageAtMost: 2 } })
    expect(safe.rows.map((row) => row.modelId)).toContain(4)
    expect(safe.rows.map((row) => row.modelId)).not.toContain(7)
    const nsfwOnly = await search(db, { nsfw: { someImageAbove: 2 } })
    expect(nsfwOnly.rows.map((row) => row.modelId)).toEqual([4, 7])
  })

  it('matches content-type tags exactly and short keywords as whole words', async () => {
    const style = await search(db, {
      contentType: { tags: ['style'], nameKeywords: [] },
    })
    expect(style.rows.map((row) => row.modelId)).toEqual([2])

    const character = await search(db, {
      contentType: { tags: ['character'], nameKeywords: ['oc'] },
    })
    expect(character.rows.map((row) => row.modelId).sort()).toEqual([1, 5])
  })

  it('matches long content-type keywords at the start of a name word', async () => {
    await load(db, [
      ...SEARCH_FIXTURE,
      { id: 8, name: 'Characters pack', downloadCount: 1 },
      { id: 9, name: 'Mycharacter study', downloadCount: 1 },
    ])
    const result = await search(db, {
      contentType: { tags: [], nameKeywords: ['character'] },
    })
    expect(result.rows.map((row) => row.modelId)).toEqual([8])
  })

  it('treats underscores, punctuation and full-width letters like plain words', async () => {
    for (const q of ['silver_hair', 'Silver-Hair!', 'ｓｉｌｖｅｒ　ｈａｉｒ']) {
      expect((await search(db, { q })).rows.map((row) => row.modelId)).toEqual([
        1,
      ])
    }
  })

  it('does not require generic words, but still ranks by them', async () => {
    await load(db, [
      ...SEARCH_FIXTURE,
      { id: 8, name: 'Silver style', downloadCount: 1 },
    ])
    const { rows } = await search(db, {
      q: 'silver style lora',
      sort: 'relevance',
    })
    // 名字里连 style 都有的排最前，其余照「名字含 silver」→「只在触发词里」。
    expect(rows.map((row) => row.modelId)).toEqual([8, 1, 2, 3])
    // 整句都是通用词：照常当条件（Lifestyle 的名字、Silver 的标签里都有 style）。
    expect(
      (await search(db, { q: 'style' })).rows.map((row) => row.modelId).sort(),
    ).toEqual([2, 3, 8])
  })

  it('matches short Latin terms as whole words', async () => {
    expect(
      (await search(db, { q: 'oc' })).rows.map((row) => row.modelId),
    ).toEqual([5])
  })

  it("finds a model by another version's base model and shows that version", async () => {
    await load(db, [
      ...SEARCH_FIXTURE,
      {
        id: 8,
        name: 'Multi base style',
        baseModel: 'Krea 2',
        trainedWords: ['krea_tag'],
        otherVersions: [
          { baseModel: 'Anima', trainedWords: ['@anima_tag'] },
          { baseModel: 'Illustrious', trainedWords: ['il_tag'] },
        ],
      },
    ])
    const anima = await search(db, { baseModels: ['Anima'] })
    expect(anima.rows).toHaveLength(1)
    expect(anima.rows[0]).toMatchObject({
      modelId: 8,
      versionId: 81,
      baseModel: 'Anima',
      trainedWords: ['@anima_tag'],
      hashAutoV3: 'av3-8-1',
    })

    // 不筛底模时还是默认版；别的版本的触发词也搜得到。
    const byTrigger = await search(db, { q: 'anima_tag' })
    expect(byTrigger.rows[0]).toMatchObject({
      modelId: 8,
      versionId: 80,
      baseModel: 'Krea 2',
      trainedWords: ['krea_tag'],
    })

    // 「其他」= 任一版本不属于具名家族。
    const other = await search(db, {
      excludeBaseModels: ['Illustrious', 'Pony', 'Anima'],
    })
    expect(other.rows.map((row) => row.modelId)).toEqual([8])
    expect(other.rows[0]?.baseModel).toBe('Krea 2')
  })

  it('filters by base model and pages through results with an exact total', async () => {
    expect(
      (await search(db, { baseModels: ['Pony'] })).rows.map(
        (row) => row.modelId,
      ),
    ).toEqual([2])
    expect(
      (await search(db, { excludeBaseModels: ['Illustrious'] })).rows.map(
        (row) => row.modelId,
      ),
    ).toEqual([2])

    const page2 = await search(db, { pageSize: 3, page: 2 })
    expect(page2.total).toBe(7)
    expect(page2.rows.map((row) => row.modelId)).toEqual([7, 6, 5])
  })

  it('combines a search word with base model, rating and content filters', async () => {
    await load(db, [
      ...SEARCH_FIXTURE,
      {
        id: 8,
        name: 'Silver armor',
        tags: ['clothing'],
        nsfwLevel: [16],
        downloadCount: 800,
      },
      {
        id: 9,
        name: 'Silver dress',
        tags: ['clothing'],
        baseModel: 'Pony',
        otherVersions: [{ baseModel: 'Illustrious' }],
        downloadCount: 5,
      },
    ])
    const filters: Partial<SearchInput> = {
      q: 'silver',
      baseModels: ['Illustrious'],
      nsfw: { someImageAtMost: 2 },
      sort: 'relevance',
    }
    // 8 只有 NSFW 图、2 只有 Pony 版：筛掉。9 凭另一个版本进来，名字以词开头排第一。
    const result = await search(db, filters)
    expect(result.total).toBe(3)
    expect(result.rows.map((row) => row.modelId)).toEqual([9, 1, 3])
    expect(result.rows[0]?.baseModel).toBe('Illustrious')
    expect(
      (await search(db, { ...filters, pageSize: 2, page: 2 })).rows.map(
        (row) => row.modelId,
      ),
    ).toEqual([3])

    const clothing = await search(db, {
      q: 'silver',
      contentType: { tags: ['clothing'], nameKeywords: [] },
    })
    expect(clothing.total).toBe(2)
    expect(clothing.rows.map((row) => row.modelId)).toEqual([8, 9])
  })

  it('walks the sort index for large result sets and keeps the same order', async () => {
    const catalog = Array.from({ length: 2_600 }, (_, index) => ({
      id: 100 + index,
      name: `bulk ${index}`,
      baseModel: index % 2 === 0 ? 'Pony' : 'Illustrious',
      downloadCount: (index * 7919) % 5000,
      thumbsUpCount: (index * 104729) % 300,
    }))
    await db.prepare('DELETE FROM lora').run()
    await load(db, catalog)

    const ponies = catalog.filter((model) => model.baseModel === 'Pony')
    const expected = [...catalog]
      .sort(
        (a, b) =>
          b.thumbsUpCount - a.thumbsUpCount ||
          b.downloadCount - a.downloadCount ||
          a.id - b.id,
      )
      .slice(24, 48)
      .map((model) => model.id)
    const page2 = await search(db, { sort: 'thumbs', page: 2, pageSize: 24 })
    expect(page2.total).toBeGreaterThanOrEqual(2_000)
    expect(page2.rows.map((row) => row.modelId)).toEqual(expected)

    // 少于切换线的结果集走另一条路，顺序规则不变。
    const smallPage = await search(db, {
      baseModels: ['Pony'],
      sort: 'downloads',
      pageSize: 5,
    })
    expect(smallPage.total).toBe(ponies.length)
    expect(smallPage.rows.map((row) => row.modelId)).toEqual(
      [...ponies]
        .sort((a, b) => b.downloadCount - a.downloadCount || a.id - b.id)
        .slice(0, 5)
        .map((model) => model.id),
    )
  })

  it('ranks relevance inside the most-downloaded pool, then continues by downloads', async () => {
    const catalog: FakeModel[] = Array.from({ length: 2_400 }, (_, index) => ({
      id: 100 + index,
      name: index % 3 === 0 ? `bulk ${index}` : `pack bulk ${index}`,
      downloadCount: 10_000 - index,
    }))
    await load(db, catalog)

    const byDownloads = [...catalog].sort(
      (a, b) => (b.downloadCount ?? 0) - (a.downloadCount ?? 0) || a.id - b.id,
    )
    const pool = byDownloads.slice(0, 1000)
    const expected = [
      // 名字以 bulk 开头（第 1 档）在前，含 bulk（第 2 档）在后。
      ...pool.filter((model) => model.name.startsWith('bulk')),
      ...pool.filter((model) => !model.name.startsWith('bulk')),
      ...byDownloads.slice(1000),
    ].map((model) => model.id)

    const first = await search(db, {
      q: 'bulk',
      sort: 'relevance',
      pageSize: 24,
    })
    expect(first.total).toBe(2_400)
    expect(first.rows.map((row) => row.modelId)).toEqual(expected.slice(0, 24))
    // 跨过候选池边界的那一页（offset 984–1008）。
    const straddle = await search(db, {
      q: 'bulk',
      sort: 'relevance',
      page: 42,
      pageSize: 24,
    })
    expect(straddle.rows.map((row) => row.modelId)).toEqual(
      expected.slice(984, 1008),
    )
  })

  it('stops counting at the cap', async () => {
    const catalog = Array.from({ length: TOTAL_CAP + 5 }, (_, index) => ({
      id: index + 1,
      name: `capped ${index}`,
    }))
    await load(db, catalog)
    const result = await search(db, { q: 'capped', pageSize: 1 })
    expect(result).toMatchObject({ total: TOTAL_CAP, totalCapped: true })
    expect((await search(db, { q: 'capped 1234' })).totalCapped).toBe(false)
  }, 60_000)

  it('reuses a browse total until the next completed sync, but never a search total', async () => {
    await recordSyncCompleted(db, 10)
    expect((await search(db, {})).total).toBe(7)
    expect((await search(db, { q: 'silver' })).total).toBe(3)

    // 同步跑到一半：浏览的总数还是上一轮的，搜索照实算。
    await load(db, [
      ...SEARCH_FIXTURE,
      { id: 9, name: 'Silver extra', downloadCount: 1 },
    ])
    expect((await search(db, {})).total).toBe(7)
    expect((await search(db, { q: 'silver' })).total).toBe(4)

    await recordSyncCompleted(db, 20)
    expect((await search(db, {})).total).toBe(8)
  })

  it('serves a stale browse total right away and recounts it in the background', async () => {
    await recordSyncCompleted(db, 10)
    expect((await search(db, {})).total).toBe(7)

    await load(db, [
      ...SEARCH_FIXTURE,
      { id: 9, name: 'Silver extra', downloadCount: 1 },
    ])
    await recordSyncCompleted(db, 20)

    const deferred: Promise<unknown>[] = []
    const input = SearchInputSchema.parse({ sort: 'downloads', pageSize: 50 })
    const stale = await searchIndex(db, input, {
      defer: (work) => deferred.push(work),
    })
    expect(stale.total).toBe(7)
    expect(deferred).toHaveLength(1)
    await Promise.all(deferred)

    const fresh = await searchIndex(db, input, {
      defer: (work) => deferred.push(work),
    })
    expect(fresh.total).toBe(8)
    expect(deferred).toHaveLength(1)
  })

  it('warms every cached browse total after a sync', async () => {
    await recordSyncCompleted(db, 10)
    await search(db, {})
    await search(db, { nsfw: { someImageAtMost: 2 } })

    await load(db, [
      ...SEARCH_FIXTURE,
      { id: 9, name: 'Silver extra', downloadCount: 1 },
    ])
    await recordSyncCompleted(db, 20)
    expect(await warmBrowseCounts(db)).toBe(2)
    expect(await warmBrowseCounts(db)).toBe(0)

    const deferred: Promise<unknown>[] = []
    const result = await searchIndex(
      db,
      SearchInputSchema.parse({ sort: 'downloads', pageSize: 50 }),
      { defer: (work) => deferred.push(work) },
    )
    expect(result.total).toBe(8)
    expect(deferred).toHaveLength(0)
  })

  it('returns parsed arrays and the last sync time', async () => {
    await recordSyncCompleted(db, 1234)
    const result = await search(db, { q: 'lifestyle' })
    expect(result.syncedAt).toBe(1234)
    expect(result.rows[0]).toMatchObject({
      tags: ['lifestyle'],
      trainedWords: ['silverlight'],
      images: [{ id: 300, url: imageUuid(30), nsfwLevel: 1 }],
      hashAutoV3: 'av3-3',
      baseModel: 'Illustrious',
      creatorImage: 'avatar-3',
      nsfw: false,
      permissions: {
        allowCommercialUse: ['Image'],
        allowDerivatives: true,
        allowNoCredit: false,
      },
    })
  })
})

/** 假的 semantic-index：记下存进来的文字；查询按事先给好的「这句话 → [id, 分数]」回。 */
function fakeSemantic(answers: Record<string, [number, number][]> = {}) {
  const stored = new Map<string, string>()
  const queries: string[] = []
  const binding: SemanticIndexBinding = {
    async upsert({ items }) {
      for (const item of items) stored.set(item.key, item.text)
      return items.length
    },
    async query({ text }) {
      queries.push(text)
      return (answers[text] ?? []).map(([id, score]) => ({
        key: String(id),
        score,
      }))
    },
  }
  return { binding, stored, queries }
}

describe('按意思搜', () => {
  beforeEach(async () => {
    clearMeaningCache()
    await load(db, SEARCH_FIXTURE)
  })

  it('embeds every row once, then only rows whose name / tags / versions changed', async () => {
    const semantic = fakeSemantic()
    expect(await embedPending(db, semantic.binding, 5)).toEqual({
      embedded: 5,
      done: false,
    })
    expect(await embedPending(db, semantic.binding, 5)).toEqual({
      embedded: 2,
      done: true,
    })
    expect(semantic.stored.size).toBe(SEARCH_FIXTURE.length)
    expect(semantic.stored.get('3')).toBe(
      'Lifestyle photo / tags: lifestyle / triggers: silverlight / base: Illustrious',
    )
    expect(await embedPending(db, semantic.binding)).toEqual({
      embedded: 0,
      done: true,
    })

    semantic.stored.clear()
    await load(
      db,
      SEARCH_FIXTURE.map((model) =>
        model.id === 2 ? { ...model, name: 'Silver watercolor' } : model,
      ),
    )
    expect(await embedPending(db, semantic.binding)).toEqual({
      embedded: 1,
      done: true,
    })
    expect([...semantic.stored.keys()]).toEqual(['2'])
  })

  it('caps the text and falls back when a model has no name', () => {
    const text = loraMeaningText({
      modelId: 9,
      name: ' ',
      tags: Array.from({ length: 30 }, (_, i) => `tag${i}`),
      trainedWords: ['x'.repeat(200), '', 'b', 'c', 'd', 'e', 'f'],
      baseModel: null,
    })
    expect(text.startsWith('LoRA 9 / tags: tag0, ')).toBe(true)
    expect(text).toContain('tag11')
    expect(text).not.toContain('tag12')
    expect(text).toContain(`triggers: ${'x'.repeat(60)}, b, c, d, e`)
    expect(text).not.toContain(', f')
  })

  it('puts meaning matches after the literal ones, skipping duplicates and weak scores', async () => {
    const { binding } = fakeSemantic({
      silver: [
        [2, 0.9],
        [6, 0.8],
        [5, 0.3],
      ],
    })
    const run = (page: number) =>
      searchIndex(
        db,
        SearchInputSchema.parse({
          q: 'Silver',
          sort: 'downloads',
          pageSize: 2,
          page,
        }),
        { semantic: binding },
      )
    const first = await run(1)
    expect(first.total).toBe(4)
    expect(first.rows.map((row) => row.modelId)).toEqual([1, 3])
    expect((await run(2)).rows.map((row) => row.modelId)).toEqual([2, 6])
    expect((await run(3)).rows).toEqual([])
  })

  it('finds by meaning alone when nothing matches literally, with the same filters', async () => {
    const { binding, queries } = fakeSemantic({
      水彩风: [
        [6, 0.7],
        [2, 0.66],
      ],
    })
    const run = (input: Partial<SearchInput>) =>
      searchIndex(
        db,
        SearchInputSchema.parse({ q: '水彩风', sort: 'relevance', ...input }),
        { semantic: binding },
      )
    const all = await run({})
    expect(all.rows.map((row) => row.modelId)).toEqual([6, 2])
    expect(all.total).toBe(2)
    const pony = await run({ baseModels: ['Pony'] })
    expect(pony.rows.map((row) => row.modelId)).toEqual([2])
    // 同一句话第二次不再查向量库。
    expect(queries).toEqual(['水彩风'])
  })

  it('does not hold a page of literal results for a slow semantic side, and uses it on the next page', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const deferred: Promise<unknown>[] = []
    const binding: SemanticIndexBinding = {
      upsert: async () => 0,
      query: async () => {
        await gate
        return [{ key: '6', score: 0.8 }]
      },
    }
    const run = (page: number) =>
      searchIndex(
        db,
        SearchInputSchema.parse({
          q: 'silver',
          sort: 'downloads',
          pageSize: 2,
          page,
        }),
        { semantic: binding, defer: (work) => deferred.push(work) },
      )
    const first = await run(1)
    expect(first.rows.map((row) => row.modelId)).toEqual([1, 3])
    expect(first.total).toBe(3)
    expect(deferred).toHaveLength(1)
    release()
    await Promise.all(deferred)
    // 排到字面最后一条的那一页照等，总数是真的。
    const second = await run(2)
    expect(second.rows.map((row) => row.modelId)).toEqual([2, 6])
    expect(second.total).toBe(4)
  })

  it('keeps the literal results when the semantic side fails', async () => {
    const binding: SemanticIndexBinding = {
      upsert: async () => 0,
      query: async () => {
        throw new Error('down')
      },
    }
    const result = await searchIndex(
      db,
      SearchInputSchema.parse({ q: 'silver', sort: 'downloads' }),
      { semantic: binding },
    )
    expect(result.rows.map((row) => row.modelId)).toEqual([1, 3, 2])
  })
})

describe('字面搜不到时', () => {
  const ENDFIELD: FakeModel[] = [
    {
      id: 11,
      name: 'Endfield Perlica',
      baseModel: 'Anima',
      downloadCount: 900,
    },
    { id: 12, name: 'Endfield Chen', downloadCount: 800, nsfwLevel: [8] },
    { id: 13, name: 'Endfield screencap', downloadCount: 700 },
    { id: 14, name: 'Endfield squad', downloadCount: 600 },
    {
      id: 15,
      name: 'Pack',
      tags: ['endfield'],
      baseModel: 'Pony',
      downloadCount: 5000,
    },
  ]

  beforeEach(async () => {
    await load(db, [...SEARCH_FIXTURE, ...ENDFIELD])
    for (const first of WORD_SEGMENTS) await buildWordSegment(db, first)
    await finishWordDictionary(db)
  })

  const run = (input: Partial<SearchInput>, live?: () => Promise<unknown[]>) =>
    searchIndex(
      db,
      SearchInputSchema.parse({ sort: 'relevance', pageSize: 2, ...input }),
      live ? { live } : {},
    )

  it('counts adjacent swaps as one edit', () => {
    expect(editDistance('endfeild', 'endfield')).toBe(1)
    expect(editDistance('endfeld', 'endfield')).toBe(1)
    expect(editDistance('silver', 'sliver')).toBe(1)
  })

  it('searches the corrected word when a typo matches nothing', async () => {
    const result = await run({ q: 'endfeild squad' })
    expect(result.literalTotal).toBe(0)
    expect(result.fallback).toEqual({
      kind: 'corrected',
      query: 'endfield squad',
      total: 1,
    })
    expect(result.rows.map((row) => row.modelId)).toEqual([14])
    // 词表里本来就有的词不纠：一个都没有就是没有。
    expect((await run({ q: 'endfield zzzz' })).fallback).toBeNull()
  })

  it('looks Civitai up live when nothing matches, writes them back, and pages through them', async () => {
    const queries: string[] = []
    const live = async () => {
      queries.push('called')
      return [
        restModel({ id: 21, name: '明日方舟：终末地 Rossi', downloadCount: 3 }),
        restModel({
          id: 22,
          name: '明日方舟：终末地 Yvonne',
          baseModel: 'Pony',
        }),
        restModel({ id: 23, name: '明日方舟：终末地 Chen' }),
      ]
    }
    const first = await run({ q: '明日方舟终末地' }, live)
    expect(first.fallback).toEqual({ kind: 'live', total: 3 })
    expect(first.total).toBe(3)
    expect(first.rows.map((row) => row.modelId)).toEqual([21, 22])
    expect(
      (await run({ q: '明日方舟终末地', page: 2 }, live)).rows.map(
        (row) => row.modelId,
      ),
    ).toEqual([23])
    // 现查的照样过筛选。
    const pony = await run({ q: '明日方舟终末地', baseModels: ['Pony'] }, live)
    expect(pony.rows.map((row) => row.modelId)).toEqual([22])
    // 写回了索引：之后本地就搜得到。
    const local = await run({ q: 'Rossi' })
    expect(local.rows.map((row) => row.modelId)).toEqual([21])
    // 字面有结果时不现查。
    queries.length = 0
    await run({ q: 'endfield' }, live)
    expect(queries).toEqual([])
  })

  it('ignores a failing live lookup', async () => {
    const result = await run({ q: 'nothinghere' }, async () => {
      throw new Error('down')
    })
    expect(result.fallback).toBeNull()
    expect(result.rows).toEqual([])
  })
})
