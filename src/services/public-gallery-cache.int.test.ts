/**
 * L2a 真库：公开读口的缓存 —— 存得进去、新公开的不清、收回的立刻看不见。
 * 只假 `next/cache`（照 Next 的做法按 JSON 存、按标签清）；服务与库全真。
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

vi.mock('server-only', () => ({}))

const { stored } = vi.hoisted(() => {
  // `cache-tags.ts` 在测试里不走缓存；这一份测的就是缓存，得让它照线上那样走。
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('VITEST', 'false')
  return { stored: new Map<string, { body: string; tags: string[] }>() }
})
vi.mock('next/cache', () => ({
  unstable_cache:
    (
      run: (...args: unknown[]) => Promise<unknown>,
      keyParts: string[],
      { tags }: { tags: string[] },
    ) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args])
      const hit = stored.get(key)
      if (hit) return JSON.parse(hit.body)
      const result = await run(...args)
      stored.set(key, { body: JSON.stringify(result), tags })
      return result
    },
  revalidateTag: (tag: string) => {
    for (const [key, entry] of stored) {
      if (entry.tags.includes(tag)) stored.delete(key)
    }
  },
}))

import sitemap from '@/app/sitemap'
import { HOME_V6_WALL, type HomeV6WallShot } from '@/constants/homepage-v6'
import { db } from '@/lib/db'
import {
  batchDeleteGenerations,
  batchUpdateVisibility,
  deleteGeneration,
  getAnonymousPublicGalleryPage,
  setGenerationVisibility,
  toggleGenerationVisibility,
} from '@/services/generation.service'
import { getHomeV6WallShots } from '@/services/homepage-showcase.service'
import { closeUserAccount, updateProfile } from '@/services/user.service'
import { createTestUser, resetDatabase } from '@/test/int/db'
import { recordSql } from '@/test/int/queries'
import { seedGeneration } from '@/test/int/seed-generation'

const wall = HOME_V6_WALL as (string | HomeV6WallShot)[]
const originalWall = [...wall]

let me: Awaited<ReturnType<typeof createTestUser>>

beforeEach(async () => {
  stored.clear()
  await resetDatabase()
  me = await createTestUser()
  // 注销只在正式站受理。
  vi.stubEnv('VERCEL_ENV', 'production')
})
afterEach(() => {
  wall.splice(0, wall.length, ...originalWall)
})
afterAll(() => {
  vi.unstubAllEnvs()
})

const seedPublic = (extra: Parameters<typeof seedGeneration>[1] = {}) =>
  seedGeneration(me.id, { isPublic: true, isPromptPublic: true, ...extra })
const readGallery = async () =>
  (await getAnonymousPublicGalleryPage({ page: 1, limit: 20, sort: 'newest' }))
    .generations
const idsOf = (rows: { id: string }[]) => rows.map((row) => row.id)

describe('匿名画廊的缓存（真库）', () => {
  it('带种子的作品也存得进去：第二次不再查库', async () => {
    const work = await seedPublic({ seed: BigInt('1234567890123456789') })
    await readGallery()

    const { result, sql } = await recordSql(readGallery)

    expect(sql).toEqual([])
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      id: work.id,
      seed: '1234567890123456789',
    })
  })

  it('新公开一件：不清，等缓存自己过期才出现', async () => {
    const first = await seedPublic()
    const next = await seedGeneration(me.id)
    await readGallery()

    await toggleGenerationVisibility(next.id, me.id, 'isPublic', true)
    expect(idsOf(await readGallery())).toEqual([first.id])

    stored.clear()
    expect(idsOf(await readGallery())).toEqual([next.id, first.id])
  })

  it.each([
    [
      '开关',
      (id: string) => toggleGenerationVisibility(id, me.id, 'isPublic', false),
    ],
    [
      '一次改几个',
      (id: string) => setGenerationVisibility(id, me.id, { isPublic: false }),
    ],
    [
      '批量撤下',
      (id: string) => batchUpdateVisibility([id], me.id, 'isPublic', false),
    ],
    ['删除', (id: string) => deleteGeneration(id, me.id)],
    ['批量删除', (id: string) => batchDeleteGenerations([id], me.id)],
    ['注销', () => closeUserAccount(me.clerkId)],
  ])('收回公开作品（%s）：下一次就看不见', async (_way, withdraw) => {
    const work = await seedPublic()
    expect(idsOf(await readGallery())).toEqual([work.id])

    await withdraw(work.id)

    expect(await readGallery()).toEqual([])
  })

  it.each([
    [
      '开关',
      (id: string) =>
        toggleGenerationVisibility(id, me.id, 'isPromptPublic', false),
    ],
    [
      '一次改几个',
      (id: string) =>
        setGenerationVisibility(id, me.id, { isPromptPublic: false }),
    ],
    [
      '批量收起',
      (id: string) =>
        batchUpdateVisibility([id], me.id, 'isPromptPublic', false),
    ],
  ])('收起提示词（%s）：下一次就没有提示词', async (_way, hide) => {
    const work = await seedPublic({ prompt: 'shown for now' })
    expect((await readGallery())[0]!.prompt).toBe('shown for now')

    await hide(work.id)

    expect((await readGallery())[0]).toMatchObject({ id: work.id, prompt: '' })
  })

  it('动的是私密作品：缓存留着', async () => {
    await seedPublic()
    const [one, two] = [
      await seedGeneration(me.id),
      await seedGeneration(me.id),
    ]
    await readGallery()

    await deleteGeneration(one.id, me.id)
    await batchDeleteGenerations([two.id], me.id)

    expect((await recordSql(readGallery)).sql).toEqual([])
  })
})

describe('首页作品墙与 sitemap 的缓存（真库）', () => {
  it('墙：只有名单里的那件被收回才重读', async () => {
    const thumbnailUrl = 'https://cdn.test/thumb.webp'
    const shot = { outputType: 'IMAGE', status: 'COMPLETED', thumbnailUrl }
    const picked = await seedPublic(shot as Parameters<typeof seedPublic>[0])
    const elsewhere = await seedPublic()
    wall.splice(0, wall.length, picked.id)
    expect(idsOf(await getHomeV6WallShots())).toEqual([picked.id])

    await deleteGeneration(elsewhere.id, me.id)
    expect((await recordSql(getHomeV6WallShots)).sql).toEqual([])

    await toggleGenerationVisibility(picked.id, me.id, 'isPublic', false)
    expect(await getHomeV6WallShots()).toEqual([])
  })

  it('sitemap：抓第二次不再走表；收起主页后立刻没有这个人', async () => {
    await seedPublic()
    const creators = async () =>
      (await sitemap()).filter((entry) =>
        entry.url.endsWith(`/u/${me.username}`),
      )
    expect(await creators()).toHaveLength(3)
    expect((await recordSql(creators)).sql).toEqual([])

    await updateProfile(me.id, { isPublic: false })

    expect(await creators()).toEqual([])
  })

  it('sitemap：注销后立刻没有这个人和他的作品', async () => {
    const work = await seedPublic()
    const urls = async () => (await sitemap()).map((entry) => entry.url)
    expect((await urls()).filter((url) => url.endsWith(work.id))).toHaveLength(
      3,
    )

    await closeUserAccount(me.clerkId)

    const left = (await urls()).filter(
      (url) => url.endsWith(work.id) || url.endsWith(`/u/${me.username}`),
    )
    expect(left).toEqual([])
    expect(await db.generation.count({ where: { isPublic: true } })).toBe(0)
  })
})
