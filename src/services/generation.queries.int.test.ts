/**
 * L2a 真库：作品的读口 —— 自己的列表、画廊分页 / 搜索 / 提示词看法、详情、计数、素材库分面。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { PUBLIC_SCAN_MAX_WORKS } from '@/constants/config'
import { db } from '@/lib/db'
import {
  countPublicGenerations,
  countUserGenerationsByType,
  getAssetSectionCounts,
  getGenerationByIdForUser,
  getGenerationsByCharacterCard,
  getOwnedGenerationWithSnapshot,
  getPublicGenerationById,
  getPublicGenerationPage,
  getUserGenerations,
} from '@/services/generation.service'
import { clearSearchExpansionCache } from '@/services/search-expansion.service'
import { createTestCard } from '@/test/int/cards'
import { createTestUser, resetDatabase } from '@/test/int/db'
import { createTestFolder, createTestGeneration } from '@/test/int/generations'
import { recordSql } from '@/test/int/queries'

let me: Awaited<ReturnType<typeof createTestUser>>
let other: Awaited<ReturnType<typeof createTestUser>>

/** 第 n 天出的图（越大越新）。 */
const day = (n: number) => new Date(Date.UTC(2026, 0, n))
const ids = (rows: { id: string }[]) => rows.map((row) => row.id)
/** 只给本人看的列：归属与 R2 路径（图层里的也算）。 */
const ownerOnlyFields = (value: unknown) => [
  ...new Set(JSON.stringify(value).match(/"(userId|\w*storageKey)"/gi) ?? []),
]
const decodeCursor = (cursor: string | null) =>
  JSON.parse(Buffer.from(cursor ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >

beforeEach(async () => {
  await resetDatabase()
  clearSearchExpansionCache()
  // 语义检索没配：搜索扩展只走词库。
  vi.stubEnv('SEMANTIC_INDEX_URL', '')
  me = await createTestUser()
  other = await createTestUser()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('getUserGenerations', () => {
  it('只看自己的，新的在前按页切；列表口 ⛔ 带 snapshot', async () => {
    for (let n = 1; n <= 25; n += 1) {
      await createTestGeneration(me.id, {
        id: `mine-${String(n).padStart(2, '0')}`,
        createdAt: day(n),
        snapshot: { referenceImages: ['https://example.com/ref.png'] },
      })
    }
    await createTestGeneration(other.id, { createdAt: day(30) })

    const page = await getUserGenerations(me.id, { page: 3, limit: 10 })

    expect(ids(page)).toEqual([
      'mine-05',
      'mine-04',
      'mine-03',
      'mine-02',
      'mine-01',
    ])
    expect(page[0]).not.toHaveProperty('snapshot')
    expect(page[0]!.referenceImages).toBeUndefined()
  })
})

describe('getPublicGenerationPage · 画廊', () => {
  beforeEach(async () => {
    await createTestGeneration(other.id, {
      id: 'open-cat',
      prompt: 'a cat',
      isPublic: true,
      isPromptPublic: true,
      createdAt: day(3),
    })
    await createTestGeneration(other.id, {
      id: 'secret-cat',
      prompt: 'secret cat',
      negativePrompt: 'negative',
      referenceImageUrl: 'https://example.com/secret-ref.png',
      isPublic: true,
      isPromptPublic: false,
      createdAt: day(2),
    })
    await createTestGeneration(other.id, {
      id: 'private-cat',
      prompt: 'private cat',
      createdAt: day(1),
    })
    await db.userLike.create({
      data: { userId: me.id, generationId: 'secret-cat' },
    })
  })

  it('访客：只见公开的；提示词没公开的抹掉提示词，带作者与点赞', async () => {
    const { generations: result } = await getPublicGenerationPage({
      viewerUserId: me.id,
    })

    expect(ids(result)).toEqual(['open-cat', 'secret-cat'])
    expect(result[1]).toMatchObject({
      prompt: '',
      negativePrompt: null,
      referenceImageUrl: null,
      creator: { username: other.username, displayName: other.displayName },
      likeCount: 1,
      isLiked: true,
    })
    expect(result[0]).toMatchObject({ prompt: 'a cat', isLiked: false })
  })

  it('赞数只数这一页的几件，⛔ 把整张点赞表归组；公开范围不数总数', async () => {
    await db.userLike.createMany({
      data: [
        { userId: other.id, generationId: 'secret-cat' },
        { userId: other.id, generationId: 'open-cat' },
        { userId: other.id, generationId: 'private-cat' },
      ],
    })

    const { result: page, sql } = await recordSql(() =>
      getPublicGenerationPage(),
    )

    expect(page.generations.map((g) => [g.id, g.likeCount])).toEqual([
      ['open-cat', 1],
      ['secret-cat', 2],
    ])
    expect(page.total).toBeNull()
    const counting = sql.filter((text) => /count\(/i.test(text))
    expect(counting).toHaveLength(1)
    expect(counting[0]).toMatch(/"UserLike"[\s\S]*"generationId" IN \(/)
  })

  it('给别人看的读口不带归属和 R2 路径；本人自己的列表照带', async () => {
    await db.generation.update({
      where: { id: 'open-cat' },
      data: {
        thumbnailStorageKey: 'thumb.webp',
        previewStorageKey: 'preview.webp',
        layers: {
          create: {
            zIndex: 0,
            url: 'https://cdn.test/layer.png',
            storageKey: 'layer.png',
            width: 10,
            height: 10,
          },
        },
      },
    })

    const list = await getPublicGenerationPage({ viewerUserId: me.id })
    const byPrompt = await getPublicGenerationPage({ promptPublic: true })
    const detail = await getPublicGenerationById('open-cat')
    const own = await getPublicGenerationPage({ userId: other.id })

    expect(byPrompt.generations).toHaveLength(1)
    expect(detail!.layers).toHaveLength(1)
    expect(ownerOnlyFields([list, byPrompt, detail])).toEqual([])
    expect(own.generations[0]).toMatchObject({
      userId: other.id,
      thumbnailStorageKey: 'thumb.webp',
      layers: [{ storageKey: 'layer.png' }],
    })
  })

  it('访客搜索只搜得到公开了提示词的', async () => {
    const { generations: result } = await getPublicGenerationPage({
      search: 'CAT',
      viewerUserId: me.id,
    })

    expect(ids(result)).toEqual(['open-cat'])
  })

  it('自己的库：标得出自己赞过哪几张', async () => {
    await db.userLike.createMany({
      data: [
        { userId: other.id, generationId: 'private-cat' },
        { userId: me.id, generationId: 'open-cat' },
      ],
    })

    const { generations: result } = await getPublicGenerationPage({
      userId: other.id,
    })

    expect(result.map((g) => [g.id, g.isLiked])).toEqual([
      ['open-cat', false],
      ['secret-cat', false],
      ['private-cat', true],
    ])
  })

  it('本人查自己的：私密的也在，提示词原样', async () => {
    const { generations: result } = await getPublicGenerationPage({
      userId: other.id,
      search: 'private',
    })

    expect(ids(result)).toEqual(['private-cat'])
    expect(result[0]).toMatchObject({ prompt: 'private cat' })
  })

  it('samePromptAs：同一句提示词的公开作品，谁画的都算', async () => {
    await createTestGeneration(me.id, {
      id: 'my-cat',
      prompt: 'a cat',
      isPublic: true,
      isPromptPublic: true,
    })
    await createTestGeneration(me.id, { prompt: 'a cat' })

    const page = await getPublicGenerationPage({
      samePromptAs: 'open-cat',
      limit: 50,
    })

    expect(ids(page.generations).sort()).toEqual(['my-cat', 'open-cat'])
  })

  it('samePromptAs 的锚点提示词没公开：什么都不给', async () => {
    const page = await getPublicGenerationPage({
      samePromptAs: 'secret-cat',
      limit: 50,
    })

    expect(page.generations).toEqual([])
  })
})

describe('getPublicGenerationPage · 本人搜索的翻译补充', () => {
  beforeEach(async () => {
    await db.danbooruTagName.createMany({
      data: [
        {
          tag: 'rain',
          category: 0,
          count: 100,
          zh: '下雨',
          searchText: '下雨',
        },
        {
          tag: 'cat_ears',
          category: 0,
          count: 50,
          zh: '猫耳',
          searchText: '下雨猫耳',
        },
      ],
    })
  })

  it('字面结果翻完了，再补上翻成英文标签后整词对得上的', async () => {
    await createTestGeneration(me.id, {
      id: 'literal',
      prompt: '下雨的街道',
      createdAt: day(4),
    })
    await createTestGeneration(me.id, {
      id: 'rain',
      prompt: '1girl, rain, street',
      createdAt: day(3),
    })
    await createTestGeneration(me.id, {
      id: 'training',
      prompt: 'training ground',
      createdAt: day(2),
    })
    await createTestGeneration(me.id, {
      id: 'ears',
      prompt: '1girl, cat_ears',
      createdAt: day(1),
    })

    const page = await getPublicGenerationPage({
      userId: me.id,
      search: '下雨',
    })

    expect(ids(page.generations)).toEqual(['literal', 'rain', 'ears'])
    expect(page.total).toBe(3)
    expect(page.hasMore).toBe(false)
  })

  it('字面结果还有下一页：先不补翻译的', async () => {
    for (let n = 1; n <= 3; n += 1) {
      await createTestGeneration(me.id, {
        prompt: `下雨 ${n}`,
        createdAt: day(n),
      })
    }
    await createTestGeneration(me.id, { id: 'rain', prompt: 'rain' })

    const page = await getPublicGenerationPage({
      userId: me.id,
      search: '下雨',
      limit: 2,
    })

    expect(page.hasMore).toBe(true)
    expect(page.generations).toHaveLength(2)
    expect(ids(page.generations)).not.toContain('rain')
  })
})

describe('getPublicGenerationPage · 分页', () => {
  beforeEach(async () => {
    for (let n = 1; n <= 4; n += 1) {
      await createTestGeneration(me.id, {
        id: `gen-${n}`,
        createdAt: day(n),
        isPublic: true,
      })
    }
  })

  it('首页带总数；游标页 ⛔ 再数，接着上一页往下', async () => {
    const first = await getPublicGenerationPage({ userId: me.id, limit: 2 })

    expect(ids(first.generations)).toEqual(['gen-4', 'gen-3'])
    expect(first).toMatchObject({ total: 4, hasMore: true })
    expect(decodeCursor(first.nextCursor).id).toBe('gen-3')

    const second = await getPublicGenerationPage({
      userId: me.id,
      cursor: first.nextCursor!,
      limit: 2,
    })

    expect(ids(second.generations)).toEqual(['gen-2', 'gen-1'])
    expect(second).toMatchObject({
      total: null,
      hasMore: false,
      nextCursor: null,
    })
  })

  it('选图器不要总数：total 为 null', async () => {
    const page = await getPublicGenerationPage({
      userId: me.id,
      includeTotal: false,
      limit: 24,
    })

    expect(page.generations).toHaveLength(4)
    expect(page.total).toBeNull()
  })

  it('最旧的在前', async () => {
    const page = await getPublicGenerationPage({ limit: 2, sort: 'oldest' })

    expect(ids(page.generations)).toEqual(['gen-1', 'gen-2'])
  })

  it.each(['newest', 'oldest'] as const)(
    '同一刻的几件（%s）：翻页不重不漏',
    async (sort) => {
      for (const id of ['tie-a', 'tie-b', 'tie-c', 'tie-d', 'tie-e']) {
        await createTestGeneration(me.id, {
          id,
          isPublic: true,
          createdAt: day(2),
        })
      }

      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = await getPublicGenerationPage({ sort, cursor, limit: 2 })
        seen.push(...ids(page.generations))
        cursor = page.nextCursor ?? undefined
      } while (cursor)

      const oldestFirst = [
        'gen-1',
        'gen-2',
        'tie-a',
        'tie-b',
        'tie-c',
        'tie-d',
        'tie-e',
        'gen-3',
        'gen-4',
      ]
      expect(seen).toEqual(
        sort === 'oldest' ? oldestFirst : [...oldestFirst].reverse(),
      )
    },
  )

  it('页码翻过上限：空页，一句都不问库', async () => {
    for (const promptPublic of [false, true]) {
      const { result: page, sql } = await recordSql(() =>
        getPublicGenerationPage({ page: 1_000_000, limit: 20, promptPublic }),
      )
      expect(page).toMatchObject({
        generations: [],
        hasMore: false,
        nextCursor: null,
      })
      expect(sql).toEqual([])
    }
  })
})

describe('getPublicGenerationPage · 没有索引可走的读法只翻最新一批', () => {
  it('一两个字的搜索与提示词看法：作品没超过上限时一件不漏，超过了只看最新的', async () => {
    const shared = { isPublic: true, isPromptPublic: true }
    await createTestGeneration(other.id, {
      ...shared,
      id: 'oldest',
      prompt: '猫',
      createdAt: day(1),
    })
    await createTestGeneration(other.id, {
      ...shared,
      id: 'newest',
      prompt: '猫',
      createdAt: day(300),
    })
    const search = async (query: string) =>
      ids((await getPublicGenerationPage({ search: query })).generations)
    const promptCards = async () =>
      (await getPublicGenerationPage({ promptPublic: true })).generations.find(
        (card) => card.id === 'newest',
      )?.promptWorkCount
    const fill = (from: number, to: number) => db.$executeRaw`
      INSERT INTO "Generation"
        ("id", "userId", "url", "storageKey", "outputType", "prompt", "model", "provider",
         "isPublic", "isPromptPublic", "createdAt")
      SELECT 'filler-' || n, ${other.id}, 'https://cdn.test/f.png', 'f.png',
        'IMAGE', 'filler words', 'm', 'fal', true, true, ${day(100)}
      FROM generate_series(${from}::int, ${to}::int) AS n
    `

    // 正好到上限：最旧的那件还在这一批里
    await fill(3, PUBLIC_SCAN_MAX_WORKS)
    expect(await search('猫')).toEqual(['newest', 'oldest'])
    expect(await promptCards()).toBe(2)

    await fill(PUBLIC_SCAN_MAX_WORKS + 1, PUBLIC_SCAN_MAX_WORKS + 1)
    expect(await search('猫')).toEqual(['newest'])
    expect(await promptCards()).toBe(1)
    // 自己的库不受影响
    const own = await getPublicGenerationPage({
      userId: other.id,
      search: '猫',
    })
    expect(ids(own.generations)).toEqual(['newest', 'oldest'])
  }, 60_000)
})

describe('getPublicGenerationPage · 提示词看法', () => {
  it('一段提示词一张卡，最新那张当封面并带作品数；下一页按组偏移接着来', async () => {
    const work = (id: string, prompt: string, n: number) =>
      createTestGeneration(other.id, {
        id,
        prompt,
        createdAt: day(n),
        isPublic: true,
        isPromptPublic: true,
      })
    await work('cat-1', 'cat', 1)
    await work('cat-2', 'cat', 2)
    await work('cat-new', 'cat', 5)
    await work('dog-1', 'dog', 4)
    await work('bird-1', 'bird', 2)
    await work('bird-2', 'bird', 3)
    // 提示词没公开的不进这个看法。
    await createTestGeneration(other.id, {
      prompt: 'hidden',
      createdAt: day(9),
      isPublic: true,
    })

    const first = await getPublicGenerationPage({
      promptPublic: true,
      limit: 2,
    })

    expect(first.generations.map((g) => [g.id, g.promptWorkCount])).toEqual([
      ['cat-new', 3],
      ['dog-1', 1],
    ])
    expect(first).toMatchObject({ total: null, hasMore: true })
    expect(decodeCursor(first.nextCursor)).toEqual({ offset: 2 })

    const second = await getPublicGenerationPage({
      promptPublic: true,
      cursor: first.nextCursor!,
      limit: 2,
    })

    expect(second.generations.map((g) => [g.id, g.promptWorkCount])).toEqual([
      ['bird-2', 2],
    ])
    expect(second.hasMore).toBe(false)
  })
})

describe('详情', () => {
  it('getOwnedGenerationWithSnapshot：只给本人；旧快照的参考图补成带角色的记录', async () => {
    await createTestGeneration(me.id, {
      id: 'legacy',
      snapshot: { referenceImages: ['https://example.com/ref.png'] },
    })
    await createTestGeneration(me.id, {
      id: 'assets',
      snapshot: {
        referenceAssets: [
          { url: 'https://example.com/style.png', role: 'style', weight: 0.8 },
        ],
      },
    })
    await createTestGeneration(me.id, {
      id: 'single',
      referenceImageUrl: 'https://example.com/single-ref.png',
    })
    await createTestGeneration(me.id, { id: 'plain' })

    const refs = async (id: string) =>
      (await getOwnedGenerationWithSnapshot(id, me.id))?.referenceImages

    expect(await refs('legacy')).toEqual([
      { url: 'https://example.com/ref.png', role: 'identity' },
    ])
    expect(await refs('assets')).toEqual([
      { url: 'https://example.com/style.png', role: 'style', weight: 0.8 },
    ])
    expect(await refs('single')).toEqual([
      { url: 'https://example.com/single-ref.png', role: 'identity' },
    ])
    expect(await refs('plain')).toEqual([])
    await expect(
      getOwnedGenerationWithSnapshot('legacy', other.id),
    ).resolves.toBeNull()
    await expect(
      getOwnedGenerationWithSnapshot('missing', me.id),
    ).resolves.toBeNull()
  })

  it('getGenerationByIdForUser：带作者、点赞数与自己赞没赞；别人的拿不到', async () => {
    await createTestGeneration(me.id, { id: 'mine' })
    await db.userLike.createMany({
      data: [
        { userId: me.id, generationId: 'mine' },
        { userId: other.id, generationId: 'mine' },
      ],
    })

    expect(await getGenerationByIdForUser('mine', me.id)).toMatchObject({
      id: 'mine',
      creator: {
        username: me.username,
        displayName: me.displayName,
        avatarUrl: null,
      },
      likeCount: 2,
      isLiked: true,
    })
    await expect(getGenerationByIdForUser('mine', other.id)).resolves.toBeNull()
  })
})

describe('计数', () => {
  it('countPublicGenerations：按模型 / 类型 / 谁赞过筛公开作品', async () => {
    const liked = await createTestGeneration(other.id, {
      model: 'sdxl',
      isPublic: true,
    })
    await createTestGeneration(other.id, { model: 'sdxl', isPublic: true })
    await createTestGeneration(other.id, {
      model: 'sdxl',
      isPublic: true,
      outputType: 'VIDEO',
    })
    const privateOne = await createTestGeneration(other.id, { model: 'sdxl' })
    await db.userLike.createMany({
      data: [
        { userId: me.id, generationId: liked.id },
        { userId: me.id, generationId: privateOne.id },
      ],
    })

    await expect(
      countPublicGenerations({ model: ['sdxl'], type: ['image'] }),
    ).resolves.toBe(2)
    await expect(
      countPublicGenerations({
        model: ['sdxl'],
        type: ['image'],
        likedByUserId: me.id,
        published: true,
      }),
    ).resolves.toBe(1)
  })

  it('countUserGenerationsByType：图与视频各几张', async () => {
    for (const outputType of ['IMAGE', 'IMAGE', 'VIDEO', 'AUDIO'] as const) {
      await createTestGeneration(me.id, { outputType })
    }
    await createTestGeneration(other.id)

    await expect(countUserGenerationsByType(me.id)).resolves.toEqual({
      images: 2,
      videos: 1,
    })
  })
})

describe('getAssetSectionCounts · 素材库分面', () => {
  beforeEach(async () => {
    const make = async (
      n: number,
      data: Parameters<typeof createTestGeneration>[1],
    ) => {
      const rows = []
      for (let i = 0; i < n; i += 1)
        rows.push(await createTestGeneration(me.id, data))
      return rows
    }
    const privateImages = await make(4, { model: 'sdxl' })
    const publicImages = await make(3, { model: 'sdxl', isPublic: true })
    const videos = await make(3, {
      model: 'video-model',
      outputType: 'VIDEO',
      isPublic: true,
    })
    await make(2, {
      model: 'audio-model',
      outputType: 'AUDIO',
      isPublic: true,
    })
    await createTestGeneration(other.id, { model: 'sdxl' })

    // 夹 a 放 5 张图，夹 b 放 3 个视频；删掉的夹不算归档。
    await createTestFolder(me.id, 'a', {
      generationIds: [...privateImages, publicImages[0]!].map((g) => g.id),
    })
    await createTestFolder(me.id, 'b', { generationIds: ids(videos) })
    const gone = await createTestFolder(me.id, 'gone', {
      generationIds: [publicImages[1]!.id],
    })
    await db.project.update({
      where: { id: gone.id },
      data: { isDeleted: true },
    })
    // 收藏：两张图一个视频。
    await db.userLike.createMany({
      data: [privateImages[0]!, publicImages[2]!, videos[0]!].map((g) => ({
        userId: me.id,
        generationId: g.id,
      })),
    })
  })

  const folderIdsByName = async () =>
    Object.fromEntries(
      (await db.project.findMany({ where: { userId: me.id } })).map((p) => [
        p.name,
        p.id,
      ]),
    )

  it('不筛类型：各维度合计，夹按成员表数，未归档 = 一个活夹都不在', async () => {
    const folders = await folderIdsByName()

    expect(await getAssetSectionCounts(me.id)).toEqual({
      all: 12,
      favorites: 3,
      published: 8,
      image: 7,
      video: 3,
      audio: 2,
      model_3d: 0,
      unassigned: 4,
      byProject: { [folders.a!]: 5, [folders.b!]: 3 },
      byModel: { sdxl: 7, 'video-model': 3, 'audio-model': 2 },
    })
  })

  it.each([
    {
      types: ['image'],
      all: 7,
      favorites: 2,
      published: 3,
      unassigned: 2,
      folders: ['a'],
      byModel: { sdxl: 7 },
    },
    {
      types: ['image', 'video'],
      all: 10,
      favorites: 3,
      published: 6,
      unassigned: 2,
      folders: ['a', 'b'],
      byModel: { sdxl: 7, 'video-model': 3 },
    },
  ] as const)(
    '筛到 $types：导航计数跟着收窄，各类型总数不变',
    async ({
      types,
      all,
      favorites,
      published,
      unassigned,
      folders,
      byModel,
    }) => {
      const folderIds = await folderIdsByName()
      const counts = { a: 5, b: 3 } as const

      expect(await getAssetSectionCounts(me.id, [...types])).toEqual({
        all,
        favorites,
        published,
        image: 7,
        video: 3,
        audio: 2,
        model_3d: 0,
        unassigned,
        byProject: Object.fromEntries(
          folders.map((name) => [folderIds[name]!, counts[name]]),
        ),
        byModel,
      })
    },
  )

  it('这个人的作品只翻一趟，夹另数一条', async () => {
    const { sql } = await recordSql(() => getAssetSectionCounts(me.id))

    expect(sql).toHaveLength(2)
  })

  it('一张都没有：全是 0', async () => {
    const empty = await createTestUser()

    expect(await getAssetSectionCounts(empty.id)).toEqual({
      all: 0,
      favorites: 0,
      published: 0,
      image: 0,
      video: 0,
      audio: 0,
      model_3d: 0,
      unassigned: 0,
      byProject: {},
      byModel: {},
    })
  })
})

describe('getGenerationsByCharacterCard', () => {
  it('首页数总数；游标页 ⛔ 再数，只给挂了这张卡的本人作品', async () => {
    const card = await createTestCard(me.id)
    for (let n = 1; n <= 3; n += 1) {
      const generation = await createTestGeneration(me.id, {
        id: `card-gen-${n}`,
        createdAt: day(n),
      })
      await db.generationCharacterCard.create({
        data: { generationId: generation.id, characterCardId: card.id },
      })
    }
    await createTestGeneration(me.id, { createdAt: day(9) })

    const first = await getGenerationsByCharacterCard(card.id, me.id, {
      limit: 2,
    })
    expect(ids(first.generations)).toEqual(['card-gen-3', 'card-gen-2'])
    expect(first).toMatchObject({ total: 3, hasMore: true })

    const second = await getGenerationsByCharacterCard(card.id, me.id, {
      cursor: first.nextCursor!,
      limit: 2,
    })
    expect(second).toMatchObject({
      generations: [expect.objectContaining({ id: 'card-gen-1' })],
      total: null,
      hasMore: false,
      nextCursor: null,
    })
  })
})

describe('助手朗读不刷素材库（11-19，snapshot.speakSource）', () => {
  let folderId: string
  beforeEach(async () => {
    await createTestGeneration(me.id, { id: 'img', createdAt: day(1) })
    await createTestGeneration(me.id, {
      id: 'legacy-audio',
      outputType: 'AUDIO',
      createdAt: day(2),
      snapshot: { voiceId: 'v1' },
    })
    await createTestGeneration(me.id, {
      id: 'bench',
      outputType: 'AUDIO',
      createdAt: day(3),
      snapshot: { voiceId: 'v1', speakSource: 'voice_bench' },
    })
    await createTestGeneration(me.id, {
      id: 'reply',
      outputType: 'AUDIO',
      createdAt: day(4),
      snapshot: { voiceId: 'v1', speakSource: 'assistant_reply' },
    })
    const folder = await createTestFolder(me.id, 'mixed', {
      generationIds: ['img', 'bench', 'reply'],
    })
    folderId = folder.id
  })

  it('本人各视图默认不含（全部 / 音频 / 未归档 / 文件夹），总数同口径；旧行（无标记）照旧显示', async () => {
    const all = await getPublicGenerationPage({ userId: me.id })
    expect(ids(all.generations)).toEqual(['bench', 'legacy-audio', 'img'])
    expect(all.total).toBe(3)

    const audio = await getPublicGenerationPage({
      userId: me.id,
      type: ['audio'],
    })
    expect(ids(audio.generations)).toEqual(['bench', 'legacy-audio'])
    expect(audio.total).toBe(2)

    const unassigned = await getPublicGenerationPage({
      userId: me.id,
      projectId: 'none',
    })
    expect(ids(unassigned.generations)).toEqual(['legacy-audio'])

    const inFolder = await getPublicGenerationPage({
      userId: me.id,
      projectId: folderId,
    })
    expect(ids(inFolder.generations)).toEqual(['bench', 'img'])
    // 本人搜索走同一份 where。
    expect(
      await countPublicGenerations({ userId: me.id, type: ['audio'] }),
    ).toBe(2)
  })

  it('打开「含助手朗读」：列出来，并且只有那一条带 isAssistantSpeech', async () => {
    const page = await getPublicGenerationPage({
      userId: me.id,
      type: ['audio'],
      includeAssistantSpeech: true,
    })
    expect(ids(page.generations)).toEqual(['reply', 'bench', 'legacy-audio'])
    expect(page.total).toBe(3)
    expect(
      page.generations
        .filter((generation) => generation.isAssistantSpeech)
        .map((generation) => generation.id),
    ).toEqual(['reply'])
  })

  it('公开画廊不受影响（只管本人视角）', async () => {
    await db.generation.updateMany({ data: { isPublic: true } })
    const page = await getPublicGenerationPage({ type: ['audio'] })
    expect(ids(page.generations)).toEqual(['reply', 'bench', 'legacy-audio'])
  })

  it('侧栏 / 分面 / 文件夹计数与网格同口径：默认不数，开关打开才数', async () => {
    const off = await getAssetSectionCounts(me.id)
    expect(off).toMatchObject({ all: 3, audio: 2, unassigned: 1 })
    expect(off.byProject[folderId]).toBe(2)

    const on = await getAssetSectionCounts(me.id, ['audio'], true)
    expect(on).toMatchObject({ all: 3, audio: 3 })
    expect(on.byProject[folderId]).toBe(2)
  })
})
