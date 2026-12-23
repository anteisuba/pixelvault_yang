/**
 * L2a 真库：`/sitemap.xml` —— 公开作品与公开创作者，三语各一条；分批走表，短批即停，
 * 超过单文件上限截断。读者全真（`listPublicGenerationRefs` / `listPublicCreatorUsernames`）。
 *
 * ⏱ 截断那一例要真建 1.67 万行、走 17 批，约 3 秒（真库就得这么多行才到上限）。
 * 少了旧测试那一例「走到一半某批出错、前面的留着」：真库没法只让第二批失败。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { SITEMAP_MAX_URLS, SITEMAP_QUERY_BATCH_SIZE } from '@/constants/config'
import { db } from '@/lib/db'
import { createTestUser, resetDatabase } from '@/test/int/db'
import { recordSql } from '@/test/int/queries'
import { seedGeneration } from '@/test/int/seed-generation'
import sitemap from './sitemap'

const LOCALE_COUNT = 3
const STATIC_ROUTES_PER_LOCALE = 2
const STATIC = LOCALE_COUNT * STATIC_ROUTES_PER_LOCALE

let creator: Awaited<ReturnType<typeof createTestUser>>

beforeEach(async () => {
  await resetDatabase()
  // 作品的主人自己不公开主页：创作者那一栏只数各例自己建的公开用户。
  creator = await createTestUser()
  await db.user.update({ where: { id: creator.id }, data: { isPublic: false } })
})

/** 一条 SQL 批量建作品（1.67 万行用 Prisma 逐批建太慢）。 */
async function seedGenerations(count: number, isPublic = true) {
  await db.$executeRaw`
    INSERT INTO "Generation"
      ("id", "userId", "url", "storageKey", "outputType", "prompt", "model", "provider", "isPublic")
    SELECT gen_random_uuid()::text, ${creator.id}, 'https://cdn.test/' || n || '.png', 'k/' || n,
      'IMAGE', 'p', 'm', 'fal', ${isPublic}
    FROM generate_series(1, ${count}::int) AS n
  `
}

const generationUrls = (entries: Awaited<ReturnType<typeof sitemap>>) =>
  entries.filter((entry) => entry.url.includes('/gallery/'))
const creatorUrls = (entries: Awaited<ReturnType<typeof sitemap>>) =>
  entries.filter((entry) => entry.url.includes('/u/'))

/** 一个公开主页的创作者，发过一件公开作品。 */
async function seedCreator() {
  const user = await createTestUser()
  await seedGeneration(user.id, { isPublic: true })
  return user
}

describe('sitemap', () => {
  it('emits the static routes for every locale', async () => {
    const entries = await sitemap()
    expect(entries).toHaveLength(STATIC)
  })

  it('lists public generations in every locale, ⛔ never private ones', async () => {
    await seedGenerations(2)
    await seedGenerations(3, false)
    const [mine] = await db.generation.findMany({
      where: { isPublic: true },
      take: 1,
    })

    const entries = await sitemap()

    expect(entries).toHaveLength(STATIC + 2 * LOCALE_COUNT)
    expect(
      generationUrls(entries).filter((entry) => entry.url.endsWith(mine!.id)),
    ).toHaveLength(LOCALE_COUNT)
  })

  it('keeps paging while batches come back full, without skipping rows', async () => {
    // 一条 SQL 建的，时间全一样：翻页只能靠 id 接着走，不重不漏。
    await seedGenerations(SITEMAP_QUERY_BATCH_SIZE + 1)

    const { result: entries, sql } = await recordSql(() => sitemap())

    const urls = generationUrls(entries).map((entry) => entry.url)
    expect(new Set(urls).size).toBe(
      (SITEMAP_QUERY_BATCH_SIZE + 1) * LOCALE_COUNT,
    )
    // 每批只取这一批，⛔ 顺手把点赞表归组一遍
    expect(sql.filter((text) => text.includes('"UserLike"'))).toEqual([])
  })

  it('still emits the static routes when both readers fail', async () => {
    // 真让库出错：两张表暂时改名，两个读者的查询都会报「表不存在」。
    await db.$executeRawUnsafe(
      'ALTER TABLE "Generation" RENAME TO "Generation_off"',
    )
    await db.$executeRawUnsafe('ALTER TABLE "User" RENAME TO "User_off"')
    try {
      const entries = await sitemap()
      expect(entries).toHaveLength(STATIC)
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "User_off" RENAME TO "User"')
      await db.$executeRawUnsafe(
        'ALTER TABLE "Generation_off" RENAME TO "Generation"',
      )
    }
  })

  it('includes creators with public work, ⛔ not private, deleted or empty profiles', async () => {
    const alice = await seedCreator()
    const bob = await seedCreator()
    const hidden = await seedCreator()
    const gone = await seedCreator()
    const empty = await createTestUser()
    const draftsOnly = await createTestUser()
    await seedGeneration(draftsOnly.id, { isPublic: false })
    await db.user.update({ where: { id: gone.id }, data: { isDeleted: true } })
    await db.user.update({
      where: { id: hidden.id },
      data: { isPublic: false },
    })

    const urls = creatorUrls(await sitemap()).map((entry) => entry.url)

    expect(urls).toHaveLength(2 * LOCALE_COUNT)
    const listed = (user: typeof alice) =>
      urls.some((url) => url.endsWith(`/u/${user.username}`))
    expect([alice, bob].map(listed)).toEqual([true, true])
    expect([hidden, gone, empty, draftsOnly].map(listed)).toEqual([
      false,
      false,
      false,
      false,
    ])
  })

  it('truncates at the single-file URL ceiling and keeps the creators', async () => {
    // 三语各一条：1.67 万张公开作品就超过 5 万条上限。
    await seedGenerations(Math.ceil(SITEMAP_MAX_URLS / LOCALE_COUNT) + 10)
    await seedCreator()

    const entries = await sitemap()

    // 每件都三语齐全：放不下就整件不放，⛔ 只留一两种语言
    expect(entries).toHaveLength(
      Math.floor(SITEMAP_MAX_URLS / LOCALE_COUNT) * LOCALE_COUNT,
    )
    expect(creatorUrls(entries)).toHaveLength(LOCALE_COUNT)
  }, 30_000)
})
