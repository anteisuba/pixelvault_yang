import 'server-only'

import { randomUUID } from 'node:crypto'

import { db } from '@/lib/db'
import { Prisma } from '@/lib/generated/prisma/client'
import { logger } from '@/lib/logger'
import {
  CACHE_TAGS,
  cacheableFn,
  invalidatePublicGalleryCache,
} from '@/lib/cache-tags'
import { getPublishBlockedErrorCode } from '@/lib/content-safety'
import { buildGenerationDisplayName } from '@/lib/generation-name'
import { redactHiddenPrompt } from '@/lib/hidden-prompt'
import { normalizeReferenceImages } from '@/lib/reference-image-compat'
import { matchesAnyWord } from '@/lib/search-words'
import {
  ASSISTANT_REPLY_SPEECH_WHERE,
  EXCLUDE_ASSISTANT_REPLY_SPEECH_WHERE,
  excludeAssistantReplySpeechSql,
} from '@/lib/speak-source-where'
import type {
  AssetSectionCounts,
  GenerationRecord,
  GallerySortOption,
  GalleryTimeRange,
  GenerationSourceSurface,
  OutputType,
  OutputTypeValue,
} from '@/types'
import { PAGINATION, PUBLIC_SCAN_MAX_WORKS } from '@/constants/config'
import { SEARCH_EXPANSION } from '@/constants/semantic-search'
import {
  GENERATION_REVIEW_STATES,
  GENERATION_REVIEW_STATE_IDS,
  type GenerationReviewState,
} from '@/constants/assistant-operator'
import { USER_UPLOAD_PROVIDER } from '@/constants/uploads'
import { countFolderItems, folderScopeWhere } from '@/features/assets/server'
import { countLikes } from '@/services/like.service'
import { updatePreferenceOnDeleted } from '@/services/user-preference.service'
import { expandSearchQuery } from '@/services/search-expansion.service'

// ─── Input Types ──────────────────────────────────────────────────

/**
 * ⚠ 带上 `$queryRaw` 是因为**取号必须走原生 SQL**：Prisma 没有「锁一行」的
 * API，而取号的正确性全靠那把锁（见 `allocateGenerationSeq`）。
 */
type GenerationMutationClient = Pick<
  typeof db,
  | 'characterCard'
  | 'generation'
  | 'generationCharacterCard'
  | 'generationLayer'
  | 'project'
  | 'projectItem'
  | '$queryRaw'
>

interface GenerationStorageKeyFields {
  storageKey: string | null
  thumbnailStorageKey?: string | null
  previewStorageKey?: string | null
  modelStorageKey?: string | null
}

function getGenerationStorageKeys(
  generation: GenerationStorageKeyFields,
): string[] {
  return Array.from(
    new Set(
      [
        generation.storageKey,
        generation.thumbnailStorageKey,
        generation.previewStorageKey,
        generation.modelStorageKey,
      ].filter((key): key is string => typeof key === 'string' && key !== ''),
    ),
  )
}

export interface CreateGenerationInput {
  url: string
  storageKey: string
  mimeType: string
  thumbnailUrl?: string
  thumbnailStorageKey?: string
  previewUrl?: string
  previewStorageKey?: string
  width: number
  height: number
  duration?: number
  referenceImageUrl?: string
  /** GLB file URL for MODEL_3D outputs (null for other types) */
  modelUrl?: string
  /** R2 storage key for the GLB file */
  modelStorageKey?: string
  prompt: string
  negativePrompt?: string
  model: string
  provider: string
  requestCount: number
  outputType?: OutputType
  isFreeGeneration?: boolean
  isPublic?: boolean
  isPromptPublic?: boolean
  /** 「先搜再画」出的图：按 Gemini API 条款不能公开。 */
  searchGrounded?: boolean
  userId?: string
  /** Character card IDs to link via join table (multi-card) */
  characterCardIds?: string[]
  /** 每位角色用的哪套造型（角色④），记进关联行。 */
  characterLookIds?: Record<string, string>
  /** 落进哪个文件夹（生成台当前夹 / 上传目标夹）。只认这个用户自己的活夹。 */
  projectId?: string
  /** B0: Full input parameter snapshot (JSON) */
  snapshot?: Prisma.InputJsonValue
  /** Prompt template / card recipe lineage snapshot (JSON) */
  recipeSnapshot?: Prisma.InputJsonValue
  /** 生成配方（p-auto-recipe），形状见 `@/types/generation-recipe`。 */
  recipe?: Prisma.InputJsonValue
  /** B0: Seed for reproducibility */
  seed?: bigint
  /** B0: Run group ID for compare/variant */
  runGroupId?: string
  /** B0: Run group type */
  runGroupType?: string
  /** B0: Position within run group */
  runGroupIndex?: number
  /** 产物来源 surface（缺省 IMAGE_STUDIO）。 */
  sourceSurface?: GenerationSourceSurface
  /**
   * 助手给这条产物起的名字（切片 N1）——覆盖名字里的**摘要**那一段
   * （`图_012·主视觉`），⛔ 覆盖不了身份段（那一段只由 id 决定）。
   * 不给就取提示词头几个字。
   */
  displayLabel?: string
  /**
   * 图层拆分产物（进度表 62）。**只放 z_index ≥ 1 的图层** —— 底图是这条
   * Generation 本身。与 Generation 在同一个事务里写，因为 provider 侧就是
   * 「任一图层失败整体报错，不支持部分成功」。
   */
  layers?: CreateGenerationLayerInput[]
}

export interface CreateGenerationLayerInput {
  zIndex: number
  url: string
  storageKey: string
  mimeType: string
  width: number
  height: number
  name?: string
  description?: string
  boundingBox?: Prisma.InputJsonValue
}

export interface ListGenerationsOptions {
  page?: number
  limit?: number
}

export interface GalleryQueryOptions {
  includeTotal?: boolean
  page?: number
  limit?: number
  cursor?: string
  search?: string
  model?: string[]
  sort?: GallerySortOption
  type?: OutputTypeValue[]
  timeRange?: GalleryTimeRange
  /** When set, query this user's own generations (including private) */
  userId?: string
  /** When set, only return generations liked by this user */
  likedByUserId?: string
  published?: boolean
  /** 画廊「提示词」看法：只要提示词公开的作品，且一段提示词只出一张卡（见 `getPromptGroupSlice`）。 */
  promptPublic?: boolean
  /** 只要和这件作品提示词一字不差的公开作品（画廊提示词卡点开后的那一组）。 */
  samePromptAs?: string
  /** When set, include isLiked for this viewer */
  viewerUserId?: string
  /**
   * Optional folder filter:
   * - undefined  → no folder filter
   * - "none"     → 未归档（一个活夹都不在）
   * - "<uuid>"   → 在这个夹或它的子夹里
   */
  projectId?: string
  /**
   * Filter by Generation.provider. Used by the asset browser's "Local
   * assets" sidebar entry to scope to `USER_UPLOAD_PROVIDER` rows.
   */
  provider?: string
  /**
   * 本人视角下**默认不含**助手念的回复（`snapshot.speakSource = 'assistant_reply'`，11-19）：
   * 素材库各视图、文件夹、picker、助手找素材都靠这条不被朗读刷屏。
   * 只有素材库「音频」分段打开「含助手朗读」开关时给 `true`；那时这几条会带 `isAssistantSpeech`。
   * 公开画廊（没有 `userId`）不受影响。
   */
  includeAssistantSpeech?: boolean
}

export interface GalleryGenerationPage {
  generations: GenerationRecord[]
  total: number | null
  hasMore: boolean
  nextCursor: string | null
}

// ─── Helpers ──────────────────────────────────────────────────────

/**
 * Fields included in list-style queries. Deliberately excludes the
 * heavy JSON columns (`snapshot`, `recipeSnapshot`, `evaluation`) — a
 * single generation row can be 7 MB when the user uploaded base64
 * dataURL reference images, so a 24-item page balloons to 30 MB+.
 * Detail-style queries (`getOwnedGenerationWithSnapshot`, studio remix)
 * still load the full row.
 *
 * 这一份给别人看：⛔ 不加 `userId` 和任何 `*StorageKey`，那些只进下面本人那份。
 */
const PUBLIC_GENERATION_SELECT = {
  id: true,
  createdAt: true,
  outputType: true,
  status: true,
  url: true,
  mimeType: true,
  thumbnailUrl: true,
  previewUrl: true,
  width: true,
  height: true,
  duration: true,
  referenceImageUrl: true,
  modelUrl: true,
  prompt: true,
  negativePrompt: true,
  model: true,
  provider: true,
  requestCount: true,
  isFreeGeneration: true,
  isPublic: true,
  isPromptPublic: true,
  isFeatured: true,
  /** 素材库要在列表态就把「发布」置灰（「先搜再画」出的图不能公开）。 */
  searchGrounded: true,
  runGroupId: true,
  runGroupType: true,
  runGroupIndex: true,
  isWinner: true,
  seed: true,
  /**
   * 产物序号（切片 N1 改真计数器）。⭐ 它**能**进列表口正是因为它是一个 Int：
   * 名字过去只能从 id 派生，就是因为唯一存得下计数器的地方是那份 7 MB 的
   * `snapshot`，而列表口拉不起它。一列整数把这条约束解掉了。
   */
  seq: true,
  /**
   * 图层拆分产物（进度表 62）。⚠ 它**能**进列表口，是因为绝大多数产物一行都
   * 没有 —— Prisma 把它做成一条 `IN (...)` 子查询，空集几乎不要钱，而单条最多
   * 16 行短记录。⛔ 别照着 `snapshot` 的教训把它也排除掉：没有它，结果卡就画
   * 不出「底图 + N 图层」那枚角标，而角标正是用户知道有图层可看的唯一入口。
   */
  layers: {
    select: {
      id: true,
      zIndex: true,
      url: true,
      mimeType: true,
      width: true,
      height: true,
      name: true,
      description: true,
      boundingBox: true,
    },
    orderBy: { zIndex: 'asc' },
  },
} as const satisfies Prisma.GenerationSelect

/** 本人自己的列表：比公开那份多出归属和 R2 路径。 */
const LIST_GENERATION_SELECT = {
  ...PUBLIC_GENERATION_SELECT,
  userId: true,
  storageKey: true,
  thumbnailStorageKey: true,
  previewStorageKey: true,
  modelStorageKey: true,
  layers: {
    ...PUBLIC_GENERATION_SELECT.layers,
    select: { ...PUBLIC_GENERATION_SELECT.layers.select, storageKey: true },
  },
} as const satisfies Prisma.GenerationSelect

const OUTPUT_TYPE_ENUM_BY_VALUE: Record<OutputTypeValue, OutputType> = {
  image: 'IMAGE',
  video: 'VIDEO',
  audio: 'AUDIO',
  model_3d: 'MODEL_3D',
}

/** 空数组 = 不限类型（分面「不选就是全部」）。 */
function outputTypesToEnums(types?: OutputTypeValue[]): OutputType[] {
  if (!types?.length) return []
  return types.map((type) => OUTPUT_TYPE_ENUM_BY_VALUE[type])
}

/**
 * 时间分面 → 起点。契约 §3.1 的四档：今天 / 7 天 / 30 天 / 今年。
 * 「今年」是自然年（1 月 1 日起），不是「过去 365 天」。
 */
function getTimeRangeStart(timeRange?: GalleryTimeRange): Date | null {
  if (!timeRange || timeRange === 'all') return null
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  if (timeRange === 'today') return start
  if (timeRange === 'week') {
    start.setDate(start.getDate() - 7)
    return start
  }
  if (timeRange === 'month') {
    start.setDate(start.getDate() - 30)
    return start
  }
  start.setMonth(0, 1)
  return start
}

/** 提示词的三元组索引要连着三个字母或数字才用得上（「猫」「雨夜」用不上）。 */
const INDEXABLE_SEARCH = /[\p{L}\p{N}]{3}/u

/**
 * 公开范围里没有索引可走、只能一件件翻的读法：按提示词归组、一两个字的搜索。
 * 自己的库、赞过的、同一段提示词的那一组本来就不大，不算。
 */
function isUnindexedPublicScan(
  options: Pick<
    GalleryQueryOptions,
    'userId' | 'likedByUserId' | 'samePromptAs' | 'promptPublic' | 'search'
  >,
): boolean {
  if (options.userId || options.likedByUserId || options.samePromptAs) {
    return false
  }
  return Boolean(
    options.promptPublic ||
    (options.search && !INDEXABLE_SEARCH.test(options.search)),
  )
}

/** 第 `PUBLIC_SCAN_MAX_WORKS` 新的公开作品的时间；还没这么多件时为 null（全都翻）。 */
const findPublicScanFloor = cacheableFn(
  async (): Promise<string | null> => {
    const row = await db.generation.findFirst({
      where: { isPublic: true },
      orderBy: { createdAt: 'desc' },
      skip: PUBLIC_SCAN_MAX_WORKS - 1,
      select: { createdAt: true },
    })
    return row ? row.createdAt.toISOString() : null
  },
  ['gallery:public:scan-floor:v1'],
  { tags: [], revalidate: 3600 },
)

async function buildGalleryWhere(options: {
  search?: string
  model?: string[]
  type?: OutputTypeValue[]
  timeRange?: GalleryTimeRange
  userId?: string
  likedByUserId?: string
  published?: boolean
  promptPublic?: boolean
  samePromptAs?: string
  projectId?: string
  provider?: string
  includeAssistantSpeech?: boolean
}) {
  const where: Record<string, unknown> = {}

  if (options.userId) {
    where.userId = options.userId
  } else {
    where.isPublic = true
  }

  if (options.published) {
    where.isPublic = true
  }

  if (options.promptPublic) {
    where.isPromptPublic = true
  }

  // 文件夹范围：夹 id（连所有层子孙夹）/ "none"（未归档）/ 不传 = 不限。
  // ⚠ 只在本人视角生效：夹是私有的，没有 userId 时不拿它收窄公开画廊。
  if (options.projectId && options.userId) {
    Object.assign(
      where,
      await folderScopeWhere(
        options.userId,
        options.projectId === 'none' ? null : options.projectId,
      ),
    )
  }

  if (options.search) {
    if (options.userId) {
      // Owner can search all their own prompts
      where.prompt = { contains: options.search, mode: 'insensitive' }
    } else {
      // Public gallery: only search prompt-public generations
      where.AND = [
        { isPromptPublic: true },
        { prompt: { contains: options.search, mode: 'insensitive' } },
      ]
    }
  }
  // 模型 / 类型都是可叠加分面：多选 = 组内 OR（`in`），空 = 不限。
  if (options.model?.length) {
    where.model = { in: options.model }
  }
  if (options.provider) {
    where.provider = options.provider
  }
  const outputTypes = outputTypesToEnums(options.type)
  if (outputTypes.length) {
    where.outputType = { in: outputTypes }
  }

  // 时间下限：选的时间范围，和「只翻最新一批」那条线，取更晚的。
  const scanFloor = isUnindexedPublicScan(options)
    ? await findPublicScanFloor()
    : null
  const floors = [
    getTimeRangeStart(options.timeRange),
    scanFloor === null ? null : new Date(scanFloor),
  ].filter((floor): floor is Date => floor !== null)
  if (floors.length > 0) {
    where.createdAt = {
      gte: new Date(Math.max(...floors.map((floor) => floor.getTime()))),
    }
  }

  // Liked-by filter
  if (options.likedByUserId) {
    where.likes = { some: { userId: options.likedByUserId } }
  }

  // 提示词卡点开：同一段提示词（一字不差、不分作者）出的、图和提示词都公开的作品
  // （owner 2026-10-23）。那件本身不公开 = 一件都不给。
  if (options.samePromptAs) {
    const anchor = await db.generation.findFirst({
      where: { id: options.samePromptAs, isPublic: true, isPromptPublic: true },
      select: { prompt: true },
    })
    where.isPublic = true
    where.isPromptPublic = true
    where.prompt = anchor ? anchor.prompt : { in: [] }
  }

  // 本人视角默认挡掉助手念的回复（见 `speak-source-where.ts`）。判据里有 OR，
  // ⚠ 只能进 AND 数组，⛔ 直接摊进 where（会和别的 OR 互相覆盖）。
  if (options.userId && !options.includeAssistantSpeech) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : []),
      EXCLUDE_ASSISTANT_REPLY_SPEECH_WHERE,
    ]
  }

  return where
}

function getGalleryOrderBy(
  sort: GallerySortOption = 'newest',
): Prisma.GenerationOrderByWithRelationInput[] {
  const direction = sort === 'newest' ? 'desc' : 'asc'
  return [{ createdAt: direction }, { id: direction }]
}

interface DecodedGalleryCursor {
  id: string
  createdAt: Date
}

function encodeGalleryCursor(row: Pick<GenerationRecord, 'id' | 'createdAt'>) {
  const createdAt =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString()
  return Buffer.from(JSON.stringify({ id: row.id, createdAt })).toString(
    'base64url',
  )
}

function decodeGalleryCursor(cursor?: string): DecodedGalleryCursor | null {
  if (!cursor) return null

  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown
    if (!isRecord(parsed)) return null
    if (typeof parsed.id !== 'string') return null
    if (typeof parsed.createdAt !== 'string') return null

    const createdAt = new Date(parsed.createdAt)
    if (Number.isNaN(createdAt.getTime())) return null

    return { id: parsed.id, createdAt }
  } catch {
    return null
  }
}

/** 提示词组没有 (createdAt, id) 可当游标，翻页记的是「已经给了几组」。 */
function encodePromptGroupCursor(offset: number) {
  return Buffer.from(JSON.stringify({ offset })).toString('base64url')
}

function decodePromptGroupCursor(cursor?: string): number | null {
  if (!cursor) return null
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown
    if (!isRecord(parsed)) return null
    const { offset } = parsed
    return typeof offset === 'number' && Number.isInteger(offset) && offset >= 0
      ? offset
      : null
  } catch {
    return null
  }
}

function buildGalleryCursorWhere(
  cursor: DecodedGalleryCursor | null,
  sort: GallerySortOption,
): Record<string, unknown> | null {
  if (!cursor) return null

  const direction = sort === 'newest' ? 'lt' : 'gt'

  return {
    AND: [
      // 单靠下面的 OR 走不成索引范围，每翻一页都要从头数过前面所有页；这一条给它起点。
      {
        createdAt: { [sort === 'newest' ? 'lte' : 'gte']: cursor.createdAt },
      },
      {
        OR: [
          { createdAt: { [direction]: cursor.createdAt } },
          {
            AND: [
              { createdAt: cursor.createdAt },
              { id: { [direction]: cursor.id } },
            ],
          },
        ],
      },
    ],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getSnapshotReferenceImages(snapshot: unknown): unknown {
  if (!isRecord(snapshot)) {
    return null
  }

  return snapshot.referenceAssets ?? snapshot.referenceImages ?? null
}

function normalizeGenerationReferenceImages(
  generation: GenerationRecord,
): GenerationRecord {
  const snapshotReferenceImages = getSnapshotReferenceImages(
    generation.snapshot,
  )
  const fallbackReferenceImages = generation.referenceImageUrl
    ? [generation.referenceImageUrl]
    : null
  const rawReferenceImages = snapshotReferenceImages ?? fallbackReferenceImages

  return {
    ...generation,
    referenceImages: normalizeReferenceImages(rawReferenceImages),
  }
}

// ─── Service Functions ────────────────────────────────────────────

/**
 * 这个用户的**下一个产物序号**（切片 N1）。
 *
 * ── 判据：为什么并发下不撞号 ──────────────────────────────────────
 * 撞号只有一个窗口：两个事务都读到同一个 `max(seq)`，然后各写各的。所以先对
 * **`User` 那一行**加 `FOR NO KEY UPDATE`：
 *   · 行锁把**同一个用户**的取号串行化 —— 第二个事务卡在这条 `SELECT` 上，
 *     直到第一个提交；那时它读 `max(seq)` 已经看得见第一个插进去的行。
 *   · ⛔ 别换成 `FOR UPDATE`：它连外键检查也挡，这个人的点赞、任务、会话在取号
 *     那会儿就都插不进来。
 *   · 锁到**事务提交**才释放，而插入与取号在同一个事务里（`createGeneration`
 *     整个包在 `$transaction` 中），中间不存在「号发了但行还没进去」的缝。
 *   · 锁的是用户自己那一行，**不同用户互不阻塞** —— ⛔ 没有全表锁。
 * ⚠ 之所以不锁 `Generation` 的行：`SELECT ... FOR UPDATE` 锁不住**还不存在的
 * 行**（幻读），两个事务在一个空用户上会同时拿到 0。锁父行才是那把真锁。
 *
 * ⚠ 匿名行（`userId` 缺席）不取号：没有「谁的第几件」这回事，返回 `undefined`，
 * 名字退化成只有摘要（见 `lib/generation-name.ts`）。
 * ⚠ `User` 那一行不存在时锁不到任何东西 —— 但那种输入本来就会在插入时被外键
 * 打回，⛔ 不在这里额外造一个报错。
 */
async function allocateGenerationSeq(
  client: GenerationMutationClient,
  userId: string | null | undefined,
): Promise<number | undefined> {
  if (!userId) return undefined
  await client.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`
  const rows = await client.$queryRaw<{ next: number }[]>`
    SELECT COALESCE(MAX("seq"), 0) + 1 AS "next"
    FROM "Generation"
    WHERE "userId" = ${userId}
  `
  return Number(rows[0]?.next ?? 1)
}

/**
 * 落库前把**产物名**塞进 snapshot（切片 N1）。
 *
 * ── 为什么还要存一份 ──────────────────────────────────────────────
 * 序号本身已经是列（`seq`），列表口读得到，名字随时现算得出。存这一份只为
 * **摘要**：助手给的 `label` 只在写入这一跳有，之后任何列表口都读不回来。
 *
 * ⚠ 存下来的这份⛔ 不是唯一事实：没存到的路径按同一条纯函数现算，身份段一定
 * 相同（都只看 `seq` + `outputType`，见 `lib/generation-name.ts` 头注）。
 *
 * ⚠ snapshot 不是对象时（历史上有调用方塞过数组/标量）**不动它** —— 名字照旧
 * 现算，⛔ 不把一份别人的数据结构改形状。
 */
function withGenerationDisplayName(
  seq: number | undefined,
  input: CreateGenerationInput,
): Prisma.InputJsonValue {
  const displayName = buildGenerationDisplayName({
    seq,
    outputType: input.outputType ?? 'IMAGE',
    prompt: input.prompt,
    label: input.displayLabel,
  })
  const snapshot = input.snapshot
  if (snapshot === undefined || snapshot === null) return { displayName }
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot
  const omitted: string[] = []
  const cleaned = omitInlineDataUris(snapshot, '', omitted)
  if (omitted.length > 0) {
    logger.warn('Generation snapshot carried inline data URIs; omitted', {
      paths: omitted,
    })
  }
  return { ...(cleaned as Record<string, unknown>), displayName }
}

/**
 * 快照只存链接，⛔ 一个 base64 字节都不落库。2026-04～06 有 56 张作品把参考图整张
 * 以 `data:` 原文写进了快照（51 MB，是作品表的三分之二），10-21 已转存 R2。这里是
 * 那件事的闸：调用方漏传了原文，宁可在快照里丢掉这一格并记一条警告，也不让它进库。
 */
const INLINE_DATA_URI_PLACEHOLDER = '[inline data omitted]'

function omitInlineDataUris(
  value: unknown,
  path: string,
  omitted: string[],
): unknown {
  if (typeof value === 'string') {
    if (!value.startsWith('data:')) return value
    omitted.push(path || '(root)')
    return INLINE_DATA_URI_PLACEHOLDER
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      omitInlineDataUris(item, `${path}[${index}]`, omitted),
    )
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        omitInlineDataUris(item, path ? `${path}.${key}` : key, omitted),
      ]),
    )
  }
  return value
}

/**
 * Persist a completed generation to the database.
 * Called after the AI provider returns a result and R2 upload completes.
 *
 * ⭐ **取号与插入必须同一个事务**（切片 N1）：`seq` 是「这个用户的第几件」，
 * 中间断开就等于把号发出去而行还没落地，下一个取号会拿到同一个数。所以
 * 调用方没给事务客户端时，这里**自己开一个**。
 * ⚠ 调用方给了 `client` 就当它已经在事务里（`execution-callback.service` /
 * `generate-audio.service` 都是这么调的）—— ⛔ 不在事务里再开一个事务。
 */
export async function createGeneration(
  input: CreateGenerationInput,
  client?: GenerationMutationClient,
): Promise<GenerationRecord> {
  if (!client) {
    return db.$transaction((tx) => createGenerationWithin(input, tx))
  }
  return createGenerationWithin(input, client)
}

async function createGenerationWithin(
  input: CreateGenerationInput,
  client: GenerationMutationClient,
): Promise<GenerationRecord> {
  const seq = await allocateGenerationSeq(client, input.userId)
  /**
   * ⭐ id 在这里现取而不是交给 `@default(uuid())`：名字要在插入的同一次写里
   * 落进 snapshot，插入之后再回写一次就是两次写、两个可以不一致的状态。
   */
  const id = randomUUID()
  const generation = await client.generation.create({
    data: {
      id,
      seq,
      snapshot: withGenerationDisplayName(seq, input),
      url: input.url,
      storageKey: input.storageKey,
      mimeType: input.mimeType,
      thumbnailUrl: input.thumbnailUrl,
      thumbnailStorageKey: input.thumbnailStorageKey,
      previewUrl: input.previewUrl,
      previewStorageKey: input.previewStorageKey,
      width: input.width,
      height: input.height,
      duration: input.duration,
      referenceImageUrl: input.referenceImageUrl,
      modelUrl: input.modelUrl,
      modelStorageKey: input.modelStorageKey,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      model: input.model,
      provider: input.provider,
      requestCount: input.requestCount,
      outputType: input.outputType ?? 'IMAGE',
      isFreeGeneration: input.isFreeGeneration ?? false,
      isPublic: input.isPublic ?? false,
      isPromptPublic: input.isPromptPublic ?? false,
      searchGrounded: input.searchGrounded ?? false,
      userId: input.userId,
      recipeSnapshot: input.recipeSnapshot,
      recipe: input.recipe,
      seed: input.seed,
      runGroupId: input.runGroupId,
      runGroupType: input.runGroupType ?? 'single',
      runGroupIndex: input.runGroupIndex ?? 0,
      sourceSurface: input.sourceSurface ?? 'IMAGE_STUDIO',
    },
  })

  if (input.layers && input.layers.length > 0) {
    await client.generationLayer.createMany({
      data: input.layers.map((layer) => ({
        generationId: generation.id,
        zIndex: layer.zIndex,
        url: layer.url,
        storageKey: layer.storageKey,
        mimeType: layer.mimeType,
        width: layer.width,
        height: layer.height,
        name: layer.name,
        description: layer.description,
        boundingBox: layer.boundingBox,
      })),
    })
  }

  // 落夹。⚠ 陈旧或别人的夹 id 静默不放 —— ⛔ 不因此让整件产物落库失败。
  if (input.projectId && input.userId) {
    const folder = await client.project.findFirst({
      where: { id: input.projectId, userId: input.userId, isDeleted: false },
      select: { id: true },
    })
    if (folder) {
      await client.projectItem.create({
        data: { projectId: folder.id, generationId: generation.id },
      })
    }
  }

  // 挂角色卡。⚠ 出图途中造型可能已被删掉：造型没了留空、卡没了不挂 —— ⛔ 不因此让整件产物落库失败。
  if (input.characterCardIds && input.characterCardIds.length > 0) {
    const cards = await client.characterCard.findMany({
      where: { id: { in: input.characterCardIds } },
      select: {
        id: true,
        looks: {
          where: { id: { in: Object.values(input.characterLookIds ?? {}) } },
          select: { id: true },
        },
      },
    })
    await client.generationCharacterCard.createMany({
      data: cards.map((card) => ({
        generationId: generation.id,
        characterCardId: card.id,
        lookId:
          card.looks.find(({ id }) => id === input.characterLookIds?.[card.id])
            ?.id ?? null,
      })),
    })
  }

  return generation
}

/**
 * 这条来源地址**是不是已经在这个用户的库里了**（联网导入的幂等键，2026-09-07）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────
 * 同一张候选图有**两条**导入路：用户按候选行上的「选用 / 挂上 N 张」，以及助手
 * 拿着 `import_user_url` 自己挂（两者 2026-09-06 同一轮落地）。两条路各自调一次
 * `POST /api/studio/web-image-import`，谁都不知道对方 —— 用户库里于是长出**成对**
 * 的重复。⭐ 幂等只能落在服务端：那是两条路唯一的交汇点。
 *
 * ── 判据为什么是 snapshot 而不是新字段 ────────────────────────────
 * 来源已经写在 `Generation.snapshot` 里（策略 C，`imageUrl` = 真正取到字节的地址、
 * `pageUrl` = 那一页）。⛔ 不加列、不写迁移：一条可空列换不到任何这里没有的东西，
 * 而 `snapshot` 里那两条**存量行也有**，于是历史导入立刻就能被复用。
 * ⚠ 两条都比：用户递来的可能是网页（那时它落在 `pageUrl`），也可能是原图直链。
 *
 * ⚠ `provider` 收窄到本地素材那一档 —— 真正的生成不走这条链，别让一次 generation
 * 的 snapshot 里碰巧同名的字段把导入去重带偏。
 */
export async function findImportedGenerationBySourceUrl(
  userId: string,
  sourceUrls: readonly string[],
): Promise<GenerationRecord | null> {
  const urls = [...new Set(sourceUrls.filter((url) => url.length > 0))]
  if (urls.length === 0) return null
  return db.generation.findFirst({
    where: {
      userId,
      provider: USER_UPLOAD_PROVIDER,
      OR: urls.flatMap((url) => [
        { snapshot: { path: ['imageUrl'], equals: url } },
        { snapshot: { path: ['pageUrl'], equals: url } },
      ]),
    },
    // 重复里**留最早的那条**：后来那些是这个 bug 造出来的。
    orderBy: { createdAt: 'asc' },
  })
}

/**
 * Get all generations belonging to a specific user, newest first.
 */
export async function getUserGenerations(
  userId: string,
  {
    page = PAGINATION.DEFAULT_PAGE,
    limit = PAGINATION.DEFAULT_LIMIT,
  }: ListGenerationsOptions = {},
): Promise<GenerationRecord[]> {
  const generations = await db.generation.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * limit,
    take: limit,
    select: LIST_GENERATION_SELECT,
  })

  return generations as GenerationRecord[]
}

export async function countUserGenerations(userId: string): Promise<number> {
  return db.generation.count({
    where: { userId },
  })
}

export async function countUserPublicGenerations(
  userId: string,
): Promise<number> {
  return db.generation.count({
    where: {
      userId,
      isPublic: true,
    },
  })
}

async function getPublicGenerationSlice({
  page = PAGINATION.DEFAULT_PAGE,
  limit = PAGINATION.DEFAULT_LIMIT,
  cursor,
  search,
  model,
  sort = 'newest',
  type,
  timeRange,
  userId,
  likedByUserId,
  published,
  promptPublic,
  samePromptAs,
  viewerUserId,
  projectId,
  provider,
  includeAssistantSpeech,
}: GalleryQueryOptions = {}): Promise<
  Pick<GalleryGenerationPage, 'generations' | 'hasMore' | 'nextCursor'> & {
    /** 最后一页后面按意思补了几条（总数要加上）。 */
    searchExtraCount?: number
  }
> {
  const decodedCursor = promptPublic ? null : decodeGalleryCursor(cursor)
  const offset = promptPublic
    ? (decodePromptGroupCursor(cursor) ?? (page - 1) * limit)
    : decodedCursor
      ? 0
      : (page - 1) * limit
  if (offset > PAGINATION.MAX_OFFSET) {
    return { generations: [], hasMore: false, nextCursor: null }
  }

  const isOwnerView = !!userId
  // 心标要知道「这个人赞没赞过」；看自己的库时，这个人就是本人。
  const likeViewerId = viewerUserId ?? userId
  const select = {
    ...(isOwnerView ? LIST_GENERATION_SELECT : PUBLIC_GENERATION_SELECT),
    user: {
      select: { username: true, displayName: true, avatarUrl: true },
    },
    ...(likeViewerId
      ? {
          likes: {
            where: { userId: likeViewerId },
            take: 1,
            select: { id: true },
          },
        }
      : {}),
  }

  const baseWhere = await buildGalleryWhere({
    search,
    model,
    type,
    timeRange,
    userId,
    likedByUserId,
    published,
    promptPublic,
    samePromptAs,
    projectId,
    provider,
    includeAssistantSpeech,
  })
  // Map creator info + like data onto records.
  // Owner sees full data; public viewers get redacted prompts.
  // No referenceImage normalization in list paths — that's derived from
  // the (intentionally excluded) snapshot column. Detail views still go
  // through getOwnedGenerationWithSnapshot which keeps the full row.
  const toRecords = async (rows: unknown[]): Promise<GenerationRecord[]> => {
    const records = rows as (GenerationRecord & {
      user?: {
        username: string
        displayName: string | null
        avatarUrl: string | null
      } | null
      likes?: { id: string }[]
    })[]
    // 自己的库不显示赞数，不数。
    const likeCounts = isOwnerView
      ? null
      : await countLikes(records.map((record) => record.id))
    const mapped = records.map(({ user, likes, ...rest }) => ({
      ...rest,
      creator: user?.username
        ? {
            username: user.username,
            displayName: user.displayName,
            avatarUrl: user.avatarUrl,
          }
        : null,
      likeCount: likeCounts?.get(rest.id) ?? 0,
      isLiked: likeViewerId ? (likes?.length ?? 0) > 0 : undefined,
    }))
    return isOwnerView ? mapped : mapped.map(redactHiddenPrompt)
  }

  if (promptPublic) {
    return getPromptGroupSlice({
      where: baseWhere,
      select,
      sort,
      offset,
      limit,
      toRecords,
    })
  }

  const cursorWhere = buildGalleryCursorWhere(decodedCursor, sort)
  const where = cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere

  const results = await db.generation.findMany({
    where,
    orderBy: getGalleryOrderBy(sort),
    skip: offset,
    take: limit + 1,
    select,
  })

  const hasMore = results.length > limit
  const pageResults = hasMore ? results.slice(0, limit) : results
  const lastPageResult = pageResults[pageResults.length - 1]
  const nextCursor =
    hasMore && lastPageResult ? encodeGalleryCursor(lastPageResult) : null

  // 自己的东西按意思补（语义检索第 3 块）：字面那几页翻完了，最后一页后面接上
  // 「搜索词翻成标签后对得上」的那些（下雨 → rain）。只在最后一页等，前面几页不受影响。
  const extras =
    isOwnerView && search && !hasMore
      ? await searchExtraRows({ where: baseWhere, search, sort, select })
      : []

  const generations = await toRecords([...pageResults, ...extras])
  return {
    generations:
      isOwnerView && includeAssistantSpeech
        ? await markAssistantSpeech(userId, generations)
        : generations,
    hasMore,
    nextCursor,
    searchExtraCount: extras.length,
  }
}

/**
 * 「含助手朗读」打开时给这一页里助手念的那几条打上 `isAssistantSpeech`（格子上的小标记）。
 * 列表不取 `snapshot`（整份快照太重），所以按 id 再问一次库，只回 id。
 */
async function markAssistantSpeech(
  userId: string,
  generations: GenerationRecord[],
): Promise<GenerationRecord[]> {
  const audioIds = generations
    .filter((generation) => generation.outputType === 'AUDIO')
    .map((generation) => generation.id)
  if (audioIds.length === 0) return generations
  const rows = await db.generation.findMany({
    where: {
      userId,
      id: { in: audioIds },
      ...ASSISTANT_REPLY_SPEECH_WHERE,
    },
    select: { id: true },
  })
  if (rows.length === 0) return generations
  const speechIds = new Set(rows.map((row) => row.id))
  return generations.map((generation) =>
    speechIds.has(generation.id)
      ? { ...generation, isAssistantSpeech: true }
      : generation,
  )
}

/**
 * 字面没对上、但搜索词翻成的标签整词对得上的那些（同样的筛选、同样的排序）。
 * 先按包含粗筛一批（空格、下划线两种写法），再按整词筛：`rain` ⛔ 算进 `training`。
 */
async function searchExtraRows({
  where,
  search,
  sort,
  select,
}: {
  where: Record<string, unknown>
  search: string
  sort: GallerySortOption
  select: Prisma.GenerationSelect
}): Promise<unknown[]> {
  const words = await expandSearchQuery(search)
  if (words.length === 0) return []
  // 字面那一条（`prompt contains`）换成下面的「没对上字面、对上了翻出来的词」。
  const rest = { ...where }
  delete rest.prompt
  const variants = [
    ...new Set(words.flatMap((word) => [word, word.replace(/ /g, '_')])),
  ]
  const candidates = await db.generation.findMany({
    where: {
      AND: [
        rest,
        { NOT: { prompt: { contains: search, mode: 'insensitive' } } },
        {
          OR: variants.map((word) => ({
            prompt: { contains: word, mode: 'insensitive' as const },
          })),
        },
      ],
    },
    orderBy: getGalleryOrderBy(sort),
    take: SEARCH_EXPANSION.CANDIDATE_LIMIT,
    select,
  })
  return (candidates as unknown as { prompt: string }[])
    .filter((row) => matchesAnyWord(row.prompt, words))
    .slice(0, SEARCH_EXPANSION.EXTRA_LIMIT)
}

/**
 * 画廊「提示词」看法：一段提示词一张卡（owner 2026-10-23：同一段提示词只出一张卡，
 * 不分作者）。按提示词文字一字不差归组；卡面是组里最新的一件（「最早」排序取最早的），
 * `promptWorkCount` 是这组有几件。点开后翻的那一组走 `samePromptAs`。
 */
async function getPromptGroupSlice({
  where,
  select,
  sort,
  offset,
  limit,
  toRecords,
}: {
  where: Record<string, unknown>
  select: Prisma.GenerationSelect
  sort: GallerySortOption
  offset: number
  limit: number
  toRecords: (rows: unknown[]) => Promise<GenerationRecord[]>
}): Promise<
  Pick<GalleryGenerationPage, 'generations' | 'hasMore' | 'nextCursor'>
> {
  const newest = sort === 'newest'
  const groups = await db.generation.groupBy({
    by: ['prompt'],
    where,
    _count: { _all: true },
    _max: { createdAt: true },
    _min: { createdAt: true },
    orderBy: newest
      ? [{ _max: { createdAt: 'desc' } }, { prompt: 'asc' }]
      : [{ _min: { createdAt: 'asc' } }, { prompt: 'asc' }],
    skip: offset,
    take: limit + 1,
  })

  const hasMore = groups.length > limit
  const pageGroups = hasMore ? groups.slice(0, limit) : groups
  if (pageGroups.length === 0) {
    return { generations: [], hasMore: false, nextCursor: null }
  }

  const covers = await db.generation.findMany({
    where: {
      AND: [
        where,
        {
          OR: pageGroups.map((group) => ({
            prompt: group.prompt,
            createdAt: newest ? group._max.createdAt : group._min.createdAt,
          })),
        },
      ],
    },
    orderBy: getGalleryOrderBy(sort),
    select,
  })

  const coverByPrompt = new Map<string, unknown>()
  for (const cover of covers as unknown as { prompt: string }[]) {
    if (!coverByPrompt.has(cover.prompt)) coverByPrompt.set(cover.prompt, cover)
  }
  const countByPrompt = new Map(
    pageGroups.map((group) => [group.prompt, group._count._all]),
  )
  const ordered = pageGroups
    .map((group) => coverByPrompt.get(group.prompt))
    .filter((cover) => cover !== undefined)

  return {
    generations: (await toRecords(ordered)).map((generation) => ({
      ...generation,
      promptWorkCount: countByPrompt.get(generation.prompt) ?? 1,
    })),
    hasMore,
    nextCursor: hasMore
      ? encodePromptGroupCursor(offset + pageGroups.length)
      : null,
  }
}

/**
 * One page of the gallery with optional search/filter.
 * When userId is provided, returns that user's own generations (including private).
 */
export async function getPublicGenerationPage(
  options: GalleryQueryOptions = {},
): Promise<GalleryGenerationPage> {
  // 总数只有自己的库要显示。公开范围不数，给 null：数一遍就是走完全部公开作品；
  // 提示词看法数的是「几段提示词」，同样要全部归组。
  const shouldFetchTotal =
    options.userId !== undefined &&
    options.includeTotal !== false &&
    !options.promptPublic &&
    !decodeGalleryCursor(options.cursor)
  const [page, total] = await Promise.all([
    getPublicGenerationSlice(options),
    shouldFetchTotal
      ? countPublicGenerations({
          search: options.search,
          model: options.model,
          type: options.type,
          timeRange: options.timeRange,
          userId: options.userId,
          likedByUserId: options.likedByUserId,
          published: options.published,
          promptPublic: options.promptPublic,
          samePromptAs: options.samePromptAs,
          projectId: options.projectId,
          provider: options.provider,
          includeAssistantSpeech: options.includeAssistantSpeech,
        })
      : Promise.resolve(null),
  ])

  const { searchExtraCount = 0, ...rest } = page
  return {
    ...rest,
    total: total === null ? null : total + searchExtraCount,
  }
}

/**
 * Owner-scoped fetch of the **full** generation row, heavy JSON columns
 * (`snapshot`, `recipeSnapshot`, `evaluation`) included.
 *
 * The snapshot is what the Studio remix flow rebuilds the original preset
 * from, so this is the one detail query that can't use
 * `LIST_GENERATION_SELECT`. Ownership is part of the query — there is
 * deliberately no unscoped `findUnique({ where: { id } })` variant to
 * reach for, because every caller that had one ended up re-checking
 * `userId` / `isPublic` by hand afterwards. Public reads go through
 * `getPublicGenerationById`.
 */
export async function getOwnedGenerationWithSnapshot(
  id: string,
  userId: string,
): Promise<GenerationRecord | null> {
  const generation = await db.generation.findFirst({
    where: { id, userId },
  })

  return generation ? normalizeGenerationReferenceImages(generation) : null
}

export async function getGenerationByIdForUser(
  id: string,
  userId: string,
): Promise<GenerationRecord | null> {
  const generation = await db.generation.findFirst({
    where: { id, userId },
    select: {
      ...LIST_GENERATION_SELECT,
      user: {
        select: {
          username: true,
          displayName: true,
          avatarUrl: true,
        },
      },
      _count: { select: { likes: true } },
      likes: { where: { userId }, take: 1, select: { id: true } },
    },
  })

  if (!generation) return null

  const { user, _count, likes, ...rest } = generation
  return {
    ...rest,
    creator: user?.username
      ? {
          username: user.username,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
        }
      : null,
    likeCount: _count.likes,
    isLiked: likes.length > 0,
  }
}

/**
 * Slim, public-facing detail fetch for the gallery detail page.
 *
 * Skips the heavy JSON columns (`snapshot`, `recipeSnapshot`, `evaluation`) —
 * a single Generation row can be 7 MB when the original snapshot included
 * base64 reference images, which dominates server response time on the
 * `/gallery/[id]` route. The detail page only needs the columns covered by
 * `PUBLIC_GENERATION_SELECT` — it does not read `referenceImages` from the
 * snapshot.
 *
 * Returns null when the row doesn't exist OR it isn't public, so callers
 * can short-circuit straight to `notFound()` without re-checking visibility.
 */
export async function getPublicGenerationById(
  id: string,
): Promise<GenerationRecord | null> {
  const row = await db.generation.findFirst({
    where: { id, isPublic: true },
    select: {
      ...PUBLIC_GENERATION_SELECT,
      user: { select: { username: true, displayName: true, avatarUrl: true } },
    },
  })

  if (!row) return null

  // 作者进标题与 JSON-LD（提示词没公开时标题靠它）；形状与列表口的 `creator` 一致。
  const { user, ...generation } = row
  const creator = user?.username
    ? {
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      }
    : null

  // No snapshot column was loaded — `normalizeGenerationReferenceImages`
  // would just fall back to `referenceImageUrl`.
  return redactHiddenPrompt(
    normalizeGenerationReferenceImages({
      ...(generation as unknown as GenerationRecord),
      creator,
    }),
  )
}

/** Fields that can be toggled on a generation */
export type ToggleableField = 'isPublic' | 'isPromptPublic' | 'isFeatured'
export type VisibilityFieldValues = Partial<Record<ToggleableField, boolean>>

/** Maximum number of featured generations per user */
const MAX_FEATURED_PER_USER = 9

/**
 * Toggle a boolean flag on a generation that belongs to the given user.
 * Supports isPublic, isPromptPublic, and isFeatured.
 * Returns the updated record, or null if not found / not owned.
 * Returns an error string if the featured limit is exceeded, or if the prompt
 * fails the publish check (`lib/content-safety.ts`) when turning isPublic on.
 */
export async function toggleGenerationVisibility(
  id: string,
  userId: string,
  field: ToggleableField = 'isPublic',
  value?: boolean,
): Promise<
  | (Pick<GenerationRecord, 'id' | 'isPublic' | 'isPromptPublic'> & {
      isFeatured?: boolean
    })
  | { error: string }
  | null
> {
  const generation = await db.generation.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      prompt: true,
      recipe: true,
      isPublic: true,
      isPromptPublic: true,
      isFeatured: true,
      searchGrounded: true,
    },
  })

  if (!generation || generation.userId !== userId) {
    return null
  }

  const nextValue = value ?? !generation[field]

  if (field === 'isPublic' && nextValue) {
    const blocked = getPublishBlockedErrorCode(generation)
    if (blocked) return { error: blocked }
  }

  // Enforce featured limit when turning ON
  if (field === 'isFeatured' && nextValue && !generation.isFeatured) {
    const featuredCount = await db.generation.count({
      where: { userId, isFeatured: true },
    })
    if (featuredCount >= MAX_FEATURED_PER_USER) {
      return { error: `MAX_FEATURED_EXCEEDED` }
    }
  }

  const updated = await db.generation.update({
    where: { id },
    data: { [field]: nextValue },
    select: {
      id: true,
      isPublic: true,
      isPromptPublic: true,
      isFeatured: true,
    },
  })

  if (generation.isPublic && field !== 'isFeatured' && !nextValue) {
    invalidatePublicGalleryCache([id])
  }

  return updated
}

export async function setGenerationVisibility(
  id: string,
  userId: string,
  values: VisibilityFieldValues,
): Promise<
  | (Pick<GenerationRecord, 'id' | 'isPublic' | 'isPromptPublic'> & {
      isFeatured?: boolean
    })
  | { error: string }
  | null
> {
  const generation = await db.generation.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      prompt: true,
      recipe: true,
      isPublic: true,
      isFeatured: true,
      searchGrounded: true,
    },
  })

  if (!generation || generation.userId !== userId) {
    return null
  }

  if (values.isPublic === true) {
    const blocked = getPublishBlockedErrorCode(generation)
    if (blocked) return { error: blocked }
  }

  if (values.isFeatured === true && !generation.isFeatured) {
    const featuredCount = await db.generation.count({
      where: { userId, isFeatured: true },
    })
    if (featuredCount >= MAX_FEATURED_PER_USER) {
      return { error: `MAX_FEATURED_EXCEEDED` }
    }
  }

  const data = Object.fromEntries(
    Object.entries(values).filter(([, value]) => typeof value === 'boolean'),
  ) as VisibilityFieldValues

  if (Object.keys(data).length === 0) {
    return null
  }

  const updated = await db.generation.update({
    where: { id },
    data,
    select: {
      id: true,
      isPublic: true,
      isPromptPublic: true,
      isFeatured: true,
    },
  })

  if (
    generation.isPublic &&
    (data.isPublic === false || data.isPromptPublic === false)
  ) {
    invalidatePublicGalleryCache([id])
  }

  return updated
}

/**
 * Set (or replace) the cover image of an AUDIO asset. The cover is stored in
 * the existing `previewUrl` column — audio rows don't otherwise use it, and the
 * asset browser already reads `previewUrl` as the audio preview/cover (see
 * `getAudioPreviewCandidates`). Ownership-checked; only AUDIO generations are
 * eligible. Returns null when the row is missing, not owned, or not audio so
 * the route surfaces a not-found.
 */
export async function setAudioCoverImage(
  id: string,
  userId: string,
  coverImageUrl: string,
): Promise<Pick<GenerationRecord, 'id' | 'previewUrl'> | null> {
  const generation = await db.generation.findUnique({
    where: { id },
    select: { id: true, userId: true, outputType: true },
  })

  if (
    !generation ||
    generation.userId !== userId ||
    generation.outputType !== 'AUDIO'
  ) {
    return null
  }

  const updated = await db.generation.update({
    where: { id },
    // The cover is an external R2/image URL, so there is no paired storage key.
    data: { previewUrl: coverImageUrl, previewStorageKey: null },
    select: { id: true, previewUrl: true },
  })

  return updated
}

// ─── 审核态（切片 X · `Generation.snapshot.reviewState`）─────────────

/**
 * 一批产物**此刻的审核态**，按 id 索引。
 *
 * ── 为什么是一条裸 SQL，而不是在 select 里多带一个字段 ────────────
 * 列表口（`LIST_GENERATION_SELECT`）**故意不带 `snapshot`** —— 单行快照能到 7 MB，
 * 一页 24 条就是 30 MB+（那段头注写在上面）。而审核态住在 snapshot 里（零迁移，
 * 判据同产物名）。Prisma 的 `select` 取不出 JSON 里的一个标量，于是这里只能
 * **单独取那一格**：`snapshot->>'reviewState'` 出来的是一个短字符串，整份 JSON
 * 一个字节都没过网。
 * ⛔ 别改成「顺手把 snapshot 也 select 出来反正只有几条」：`search_assets` 一次
 * 最多 12 条，12 × 7 MB 是同一个事故的十二分之一，不是一个不同的事故。
 *
 * ⚠ 按 `userId` 收敛：这是**别人的库读不到**那道闸，不是一次性能优化。
 * ⚠ 查不到的 id 就是不在结果里（缺席 = `pending`，⛔ 不回落成任何别的值）。
 */
export async function readGenerationReviewStates(
  userId: string,
  ids: readonly string[],
): Promise<Map<string, GenerationReviewState>> {
  const states = new Map<string, GenerationReviewState>()
  if (ids.length === 0) return states

  const rows = await db.$queryRaw<
    { id: string; reviewState: string | null }[]
  >`SELECT "id", "snapshot"->>'reviewState' AS "reviewState"
      FROM "Generation"
     WHERE "userId" = ${userId} AND "id" = ANY(${[...ids]})`

  for (const row of rows) {
    const value = row.reviewState
    if (
      value &&
      (GENERATION_REVIEW_STATES as readonly string[]).includes(value)
    ) {
      states.set(row.id, value as GenerationReviewState)
    }
  }
  return states
}

/**
 * 标一张产物的审核态（切片 X）—— owner 的「禁止用失败的旧图」的落点。
 *
 * ⚠ **零迁移**：写的是 `snapshot` 里的两格（`reviewState` / `reviewReason`），
 * 判据与产物名（`withGenerationDisplayName`）逐字同源。
 * ⚠ 写法是 `snapshot || patch` 的**浅合并**，⛔ 不是读出来改完写回去：后者要把
 * 整份 7 MB 快照拉进 Node 再推回去，而且两次并发写会互相抹掉。合并发生在库里，
 * 一次 UPDATE。
 * ⚠ `jsonb_typeof = 'object'` 那道守卫是有意的：历史上有调用方往 snapshot 里塞过
 * 数组 / 标量，`||` 碰上数组会**追加一个元素**而不是合并 —— 那是在改别人的数据
 * 结构。这种行改不动，返回 `false`，⛔ 不悄悄把它重写成对象。
 * ⚠ 返回**旧值**（缺席时是 `pending`）：`set_review_state` 的 `inverse` 要它，
 * 撤销 = 写回去。
 *
 * ⛔ 这条路径不建 generation、不扣 credit、不调 provider —— 它写的是用户自己对
 * 自己产物的一句判断。
 */
export async function setGenerationReviewState(
  userId: string,
  id: string,
  state: GenerationReviewState,
  reason?: string,
): Promise<{
  id: string
  state: GenerationReviewState
  previous: GenerationReviewState
} | null> {
  /**
   * ⚠ 先问归属：下面那条读按 userId 收敛，于是「不是他的」与「是他的但没标过」
   * 读出来长得一样 —— 而前者该是 404，后者该是 `pending`。这一问只取两个标量列，
   * ⛔ 不碰 snapshot。
   */
  const owned = await db.generation.findUnique({
    where: { id },
    select: { id: true, userId: true },
  })
  if (!owned || owned.userId !== userId) return null

  const existing = await readGenerationReviewStates(userId, [id])

  const patch: Record<string, string | null> = {
    reviewState: state,
    // ⚠ 没给理由就**清掉旧理由**，⛔ 不留着上一次的：一条说着「手指糊了」的
    //    理由挂在一张刚被改成 approved 的图上，比没有理由坏得多。
    reviewReason: reason?.trim() ? reason.trim() : null,
  }

  const updated = await db.$executeRaw`
    UPDATE "Generation"
       SET "snapshot" = COALESCE("snapshot", '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
     WHERE "id" = ${id}
       AND "userId" = ${userId}
       AND jsonb_typeof(COALESCE("snapshot", '{}'::jsonb)) = 'object'`

  if (updated === 0) return null

  return {
    id,
    state,
    previous: existing.get(id) ?? GENERATION_REVIEW_STATE_IDS.pending,
  }
}

/**
 * Count total public generations (for pagination hasMore calculation)
 * When userId is provided, counts that user's own generations.
 */
export async function countPublicGenerations(
  options: Pick<
    GalleryQueryOptions,
    | 'search'
    | 'model'
    | 'type'
    | 'timeRange'
    | 'userId'
    | 'likedByUserId'
    | 'published'
    | 'promptPublic'
    | 'samePromptAs'
    | 'projectId'
    | 'provider'
    | 'includeAssistantSpeech'
  > = {},
): Promise<number> {
  return db.generation.count({
    where: await buildGalleryWhere(options),
  })
}

/**
 * Cached variant for the **anonymous public gallery only**. Routes must call
 * this only when there is no viewer/owner/liked-by filter (i.e. the response
 * is identical for every anonymous visitor). On any user-scoped path, call
 * the un-cached `getPublicGenerationPage` directly.
 *
 * 新公开的作品等这 30 秒过期自己出现；收回的（取消公开、收起提示词、删除、注销）
 * 靠 `invalidatePublicGalleryCache()` 立刻清掉。
 */
type PublicGalleryCacheKey = {
  page: number
  limit: number
  cursor?: string
  search?: string
  model?: string[]
  sort: GallerySortOption
  type?: OutputTypeValue[]
  timeRange?: GalleryTimeRange
  published?: boolean
  promptPublic?: boolean
  samePromptAs?: string
  projectId?: string
  provider?: string
}

const fetchAnonymousPublicGalleryUncached = async (
  key: PublicGalleryCacheKey,
): Promise<GalleryGenerationPage> => {
  const page = await getPublicGenerationPage(key)
  return {
    ...page,
    // 缓存按 JSON 存，bigint 会抛错：一页里有一件带种子，这一页就永远存不进去。
    generations: page.generations.map((generation) =>
      typeof generation.seed === 'bigint'
        ? { ...generation, seed: generation.seed.toString() }
        : generation,
    ),
  }
}

const cachedAnonymousPublicGallery = cacheableFn(
  fetchAnonymousPublicGalleryUncached,
  ['gallery:public:anon:v3'],
  { tags: [CACHE_TAGS.galleryPublic], revalidate: 30 },
)

export async function getAnonymousPublicGalleryPage(
  key: PublicGalleryCacheKey,
): Promise<GalleryGenerationPage> {
  return cachedAnonymousPublicGallery(key)
}

/** 一件公开作品的地址与时间。时间存成字符串：这一批会进缓存，读回来时形状不变。 */
export interface PublicGenerationRef {
  id: string
  createdAt: string
}

/** 给 sitemap：公开作品从新到旧一批；`after` 是上一批的最后一件。 */
export async function listPublicGenerationRefs(
  limit: number,
  after?: PublicGenerationRef,
): Promise<PublicGenerationRef[]> {
  const baseWhere = { isPublic: true }
  const cursorWhere = buildGalleryCursorWhere(
    after ? { id: after.id, createdAt: new Date(after.createdAt) } : null,
    'newest',
  )
  const rows = await db.generation.findMany({
    where: cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere,
    orderBy: getGalleryOrderBy('newest'),
    take: limit,
    select: { id: true, createdAt: true },
  })
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt.toISOString(),
  }))
}

/**
 * Count user generations by output type.
 */
export async function countUserGenerationsByType(
  userId: string,
): Promise<{ images: number; videos: number }> {
  const [images, videos] = await Promise.all([
    db.generation.count({ where: { userId, outputType: 'IMAGE' } }),
    db.generation.count({ where: { userId, outputType: 'VIDEO' } }),
  ])
  return { images, videos }
}

/**
 * Aggregate counts powering the /assets toolbar facets and folder column.
 *
 * 除了 `byProject`（连子夹去重，走归属表），其余维度都在**一趟**里数完：每个数各扫
 * 一遍，等于每开一次素材库就把这个人的全部作品翻好几遍。
 * ⛔ 不缓存：自己刚删、刚收藏、刚归档的，数字当场就要对。
 */
export async function getAssetSectionCounts(
  userId: string,
  type?: OutputTypeValue[],
  /** 和网格同一口径：默认不数助手念的回复；「含助手朗读」打开时才数（见 `GalleryQueryOptions`）。 */
  includeAssistantSpeech = false,
): Promise<AssetSectionCounts> {
  // The grid is filtered by the active type facet, so the view + folder badges
  // must be scoped to the same types or they over-count (e.g. "Favorites 3"
  // while the image grid shows 2 because one favorite is a video). byType
  // stays unscoped — it powers the type facet's own per-type counts.
  const outputTypes = outputTypesToEnums(type)

  const [groups, byProject] = await Promise.all([
    db.$queryRaw<
      {
        outputType: OutputType
        model: string
        isPublic: boolean
        n: number
        liked: number
        filed: number
      }[]
    >`
      SELECT g."outputType"::text AS "outputType", g."model", g."isPublic",
             COUNT(*)::int AS "n",
             COUNT(l."generationId")::int AS "liked",
             COUNT(f."generationId")::int AS "filed"
        FROM "Generation" AS g
        LEFT JOIN "UserLike" AS l
          ON l."generationId" = g."id" AND l."userId" = ${userId}
        LEFT JOIN (
          SELECT DISTINCT pi."generationId"
            FROM "ProjectItem" AS pi
            JOIN "Project" AS p ON p."id" = pi."projectId"
           WHERE p."userId" = ${userId} AND p."isDeleted" = false
        ) AS f ON f."generationId" = g."id"
       WHERE g."userId" = ${userId}
         ${includeAssistantSpeech ? Prisma.empty : excludeAssistantReplySpeechSql('g')}
       GROUP BY 1, 2, 3
    `,
    countFolderItems(userId, outputTypes, { includeAssistantSpeech }),
  ])

  const counts: AssetSectionCounts = {
    all: 0,
    favorites: 0,
    published: 0,
    image: 0,
    video: 0,
    audio: 0,
    model_3d: 0,
    unassigned: 0,
    byProject,
    byModel: {},
  }

  for (const row of groups) {
    const { n } = row
    if (row.outputType === 'IMAGE') counts.image += n
    else if (row.outputType === 'VIDEO') counts.video += n
    else if (row.outputType === 'AUDIO') counts.audio += n
    else if (row.outputType === 'MODEL_3D')
      counts.model_3d = (counts.model_3d ?? 0) + n

    if (outputTypes.length && !outputTypes.includes(row.outputType)) continue
    counts.all += n
    counts.favorites += row.liked
    counts.unassigned += n - row.filed
    if (row.isPublic) counts.published += n
    if (row.model)
      counts.byModel[row.model] = (counts.byModel[row.model] ?? 0) + n
  }

  return counts
}

/**
 * Hard-delete a generation: remove from DB and return storage keys for R2 cleanup.
 * Returns null if not found or not owned by the user.
 */
export async function deleteGeneration(
  id: string,
  userId: string,
): Promise<{ storageKeys: string[] } | null> {
  const generation = await db.generation.findUnique({
    where: { id },
  })

  if (!generation || generation.userId !== userId) {
    return null
  }

  updatePreferenceOnDeleted(userId, generation).catch((error) => {
    logger.warn('Generation deletion preference update failed', {
      generationId: generation.id,
      userId,
      error: error instanceof Error ? error.message : String(error),
    })
  })

  await db.generation.delete({ where: { id } })

  if (generation.isPublic) {
    invalidatePublicGalleryCache([id])
  }

  return { storageKeys: getGenerationStorageKeys(generation) }
}

/**
 * Batch delete generations owned by the user.
 * Returns storage keys for R2 cleanup.
 */
export async function batchDeleteGenerations(
  ids: string[],
  userId: string,
): Promise<{ deletedCount: number; storageKeys: string[] }> {
  const generations = await db.generation.findMany({
    where: { id: { in: ids }, userId },
    select: {
      id: true,
      isPublic: true,
      storageKey: true,
      thumbnailStorageKey: true,
      previewStorageKey: true,
      modelStorageKey: true,
    },
  })

  if (generations.length === 0) return { deletedCount: 0, storageKeys: [] }

  const ownedIds = generations.map((g) => g.id)
  await db.generation.deleteMany({ where: { id: { in: ownedIds } } })

  const withdrawnIds = generations
    .filter((generation) => generation.isPublic)
    .map((generation) => generation.id)
  if (withdrawnIds.length > 0) {
    invalidatePublicGalleryCache(withdrawnIds)
  }

  return {
    deletedCount: generations.length,
    storageKeys: generations.flatMap(getGenerationStorageKeys),
  }
}

/**
 * Batch update visibility for generations owned by the user.
 */
/**
 * 批量改可见性。批量公开时逐条过公开闸（`getPublishBlockedErrorCode`）：
 * 拦下的不改，id 原样回给调用方，前端据此只把放行的那些标成已公开。
 */
export async function batchUpdateVisibility(
  ids: string[],
  userId: string,
  field: 'isPublic' | 'isPromptPublic',
  value: boolean,
): Promise<{ updatedCount: number; blockedIds: string[] }> {
  let allowedIds = ids
  let blockedIds: string[] = []

  if (field === 'isPublic' && value) {
    const owned = await db.generation.findMany({
      where: { id: { in: ids }, userId },
      select: { id: true, prompt: true, recipe: true, searchGrounded: true },
    })
    blockedIds = owned
      .filter((row) => getPublishBlockedErrorCode(row) !== null)
      .map((row) => row.id)
    if (blockedIds.length > 0) {
      const blocked = new Set(blockedIds)
      allowedIds = ids.filter((id) => !blocked.has(id))
    }
  }

  if (allowedIds.length === 0) {
    return { updatedCount: 0, blockedIds }
  }

  const result = await db.generation.updateMany({
    where: { id: { in: allowedIds }, userId },
    data: { [field]: value },
  })
  if (!value && result.count > 0) {
    invalidatePublicGalleryCache(allowedIds)
  }
  return { updatedCount: result.count, blockedIds }
}

// ─── Character Card Gallery Queries ──────────────────────────────

export interface CharacterCardGalleryOptions {
  page?: number
  limit?: number
  cursor?: string
}

export interface CharacterCardGenerationPage {
  generations: GenerationRecord[]
  total: number | null
  hasMore: boolean
  nextCursor: string | null
}

/**
 * Get all generations linked to a single character card (via join table).
 */
export async function getGenerationsByCharacterCard(
  characterCardId: string,
  userId: string,
  { page = 1, limit = 20, cursor }: CharacterCardGalleryOptions = {},
): Promise<CharacterCardGenerationPage> {
  const baseWhere = {
    characterCards: { some: { characterCardId } },
    userId,
  }
  const decodedCursor = decodeGalleryCursor(cursor)
  const cursorWhere = buildGalleryCursorWhere(decodedCursor, 'newest')
  const where = cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere

  const [results, total] = await Promise.all([
    db.generation.findMany({
      where,
      orderBy: getGalleryOrderBy('newest'),
      ...(decodedCursor ? {} : { skip: (page - 1) * limit }),
      take: limit + 1,
      select: LIST_GENERATION_SELECT,
    }),
    decodedCursor ? Promise.resolve(null) : db.generation.count({ where }),
  ])
  const hasMore = results.length > limit
  const generations = hasMore ? results.slice(0, limit) : results
  const lastGeneration = generations[generations.length - 1]
  const nextCursor =
    hasMore && lastGeneration ? encodeGalleryCursor(lastGeneration) : null

  return {
    generations: generations as GenerationRecord[],
    total,
    hasMore,
    nextCursor,
  }
}

// ── B5: Variant Winner Selection ──────────────────────────────────

export async function selectVariantWinner(
  userId: string,
  runGroupId: string,
  generationId: string,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const target = await tx.generation.findFirst({
      where: { id: generationId, userId, runGroupId },
      select: { id: true },
    })
    if (!target) {
      throw new Error('Generation not found or not part of this run group')
    }

    await tx.generation.updateMany({
      where: { runGroupId, userId },
      data: { isWinner: false },
    })

    await tx.generation.update({
      where: { id: generationId },
      data: { isWinner: true },
    })
  })
}
