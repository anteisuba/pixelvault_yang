import { z } from 'zod'

/**
 * 每档最多存几张图——与 CIVITAI_ITEM_MAX_IMAGES 对齐。安全档（≤ Soft）与其余
 * 各存一份：只存前 6 张的话，前 6 张全是 NSFW 的模型在安全档里会没有封面。
 */
const MAX_IMAGES_PER_TIER = 6

/** 中日韩：汉字、假名、谚文。 */
const CJK_RUN =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g
const SAFE_IMAGE_MAX_LEVEL = 2
/** 每个模型最多存几个版本（照上游顺序，作者排的，多半新到旧）。 */
const MAX_VERSIONS = 40
/** 每个模型最多写几个精确词——防超长名字把词表撑大。 */
const MAX_TERMS = 64

/** 图片地址里的 uuid 目录段——索引只存它，完整地址由应用侧拼。 */
const IMAGE_UUID = /^https:\/\/image\.civitai\.com\/[^/]+\/([0-9a-f-]{36})\//i

// 上游对「没有值」可能写 null 而不是省略字段，所以可有可无的都放行 null。
const VersionSchema = z
  .object({
    id: z.number().int(),
    name: z.string().nullable().optional(),
    baseModel: z.string().nullable().optional(),
    publishedAt: z.string().nullable().optional(),
    trainedWords: z.array(z.string()).nullable().optional(),
    files: z
      .array(
        z
          .object({
            type: z.string().nullable().optional(),
            primary: z.boolean().nullable().optional(),
            hashes: z
              .object({ AutoV3: z.string().nullable().optional() })
              .loose()
              .nullable()
              .optional(),
          })
          .loose(),
      )
      .nullable()
      .optional(),
    images: z
      .array(
        z
          .object({
            id: z.number(),
            url: z.string(),
            type: z.string().nullable().optional(),
            nsfwLevel: z.number().nullable().optional(),
            hash: z.string().nullable().optional(),
          })
          .loose(),
      )
      .nullable()
      .optional(),
  })
  .loose()

const ModelSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    type: z.string(),
    nsfw: z.boolean(),
    // 位掩码：1 PG、2 PG-13、4 R、8 X、16 XXX、32 封禁，几档都有就相加。
    nsfwLevel: z.number().int(),
    tags: z.array(z.string()),
    allowCommercialUse: z.array(z.string()).nullable().optional(),
    allowDerivatives: z.boolean().nullable().optional(),
    allowNoCredit: z.boolean().nullable().optional(),
    creator: z
      .object({
        username: z.string().nullable().optional(),
        image: z.string().nullable().optional(),
      })
      .loose()
      .nullable()
      .optional(),
    stats: z
      .object({
        downloadCount: z.number().nullable().optional(),
        thumbsUpCount: z.number().nullable().optional(),
      })
      .loose()
      .nullable()
      .optional(),
    modelVersions: z.array(VersionSchema),
  })
  .loose()

type RestVersion = z.infer<typeof VersionSchema>

export interface IndexImage {
  id: number
  url: string
  type?: string
  nsfwLevel?: number
  hash?: string
}

export interface IndexPermissions {
  allowCommercialUse: string[]
  allowDerivatives: boolean
  allowNoCredit: boolean
}

export interface IndexVersion {
  id: number
  name: string | null
  baseModel: string | null
  trainedWords: string[]
  hashAutoV3: string | null
}

export interface IndexRow {
  modelId: number
  /** 内容指纹（见 `contentKey`）：变了 = 向量要重算（src/meaning.ts）。 */
  lightFp: string
  downloadCount: number
  thumbsUpCount: number
  versionId: number
  versionName: string | null
  name: string
  creator: string | null
  creatorImage: string | null
  modelType: string
  nsfw: boolean
  nsfwLevelMin: number
  nsfwLevelMax: number
  /** 默认展示那一版的底模 */
  baseModel: string | null
  tags: string[]
  /** 所有版本的触发词（去重）——进全文索引；展示用的是 `versions` 里各版自己的。 */
  trainedWords: string[]
  hashAutoV3: string | null
  /** 全部版本，上游顺序，第一个就是默认展示那一版。 */
  versions: IndexVersion[]
  images: IndexImage[]
  permissions: IndexPermissions
  createdAt: number
  lastVersionAt: number
  refreshedAt: number
  /** 写进 lora_term 的精确词（见 `indexTerms`）。 */
  terms: string[]
}

/**
 * trigram 至少要 3 个字，「鸣潮」「银发」这类两个字的词全靠这份：名字里每一段
 * 中日韩字切成单字 + 相邻两字，查询时按整词匹配。
 */
export function cjkGrams(name: string): string {
  const grams = new Set<string>()
  for (const run of name.match(CJK_RUN) ?? []) {
    const chars = [...run]
    chars.forEach((char, index) => {
      grams.add(char)
      if (index + 1 < chars.length) grams.add(char + chars[index + 1])
    })
  }
  return [...grams].join(' ')
}

/**
 * lora_term 的精确词：非默认版本的底模（`b:`）、标签（`t:`）、名字里的整词与
 * 中日韩单字 / 相邻两字（`w:`）。前两类排前面，超出上限时先舍名字里的词。
 */
export function indexTerms(
  name: string,
  tags: readonly string[],
  extraBaseModels: readonly string[],
): string[] {
  const terms = new Set<string>()
  for (const baseModel of extraBaseModels) terms.add(`b:${baseModel}`)
  for (const tag of tags) terms.add(`t:${tag.toLowerCase()}`)
  const words = name
    .toLowerCase()
    .replace(CJK_RUN, ' ')
    .match(/[\p{L}\p{N}]+/gu)
  for (const word of words ?? []) terms.add(`w:${word}`)
  for (const gram of cjkGrams(name).split(' ')) if (gram) terms.add(`w:${gram}`)
  return [...terms].slice(0, MAX_TERMS)
}

function toIndexVersion(version: RestVersion): IndexVersion {
  const file =
    version.files?.find((entry) => entry.primary) ??
    version.files?.find((entry) => entry.type === 'Model')
  return {
    id: version.id,
    name: version.name ?? null,
    baseModel: version.baseModel?.trim() || null,
    trainedWords: version.trainedWords ?? [],
    hashAutoV3: file?.hashes?.AutoV3?.toLowerCase() ?? null,
  }
}

/**
 * 一个模型「变没变」看什么：名字、分级、标签、每一版的底模与触发词。下载量与点赞
 * 天天在变，不算在内；标签和版本的先后也不算（两次请求的顺序不保证一样）。
 */
export function contentKey(content: {
  name: string
  nsfw: boolean
  nsfwLevelMin: number
  nsfwLevelMax: number
  tags: readonly string[]
  versions: readonly IndexVersion[]
}): string {
  return JSON.stringify([
    content.name,
    content.nsfw,
    content.nsfwLevelMin,
    content.nsfwLevelMax,
    [...content.tags].sort(),
    [...content.versions]
      .sort((a, b) => a.id - b.id)
      .map((version) => [version.id, version.baseModel, version.trainedWords]),
  ])
}

/** FNV-1a 32 位，十六进制。只用来判「变没变」，不做安全用途。 */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** 位掩码里最低与最高的那一档。 */
function nsfwLevelRange(mask: number): { min: number; max: number } {
  return mask > 0
    ? { min: mask & -mask, max: 2 ** (31 - Math.clz32(mask)) }
    : { min: 0, max: 0 }
}

/** 默认版的图在前（第一张是作者选的封面），两档各留前几张。 */
function pickImages(versions: readonly RestVersion[]): IndexImage[] {
  const images = new Map<number, IndexImage>()
  for (const image of versions.flatMap((version) => version.images ?? [])) {
    const url = IMAGE_UUID.exec(image.url)?.[1]
    // 还没评级的图不收：存进来会被安全档当成安全图。
    if (!url || !image.nsfwLevel || images.has(image.id)) continue
    images.set(image.id, {
      id: image.id,
      url,
      ...(image.type ? { type: image.type } : {}),
      nsfwLevel: image.nsfwLevel,
      ...(image.hash ? { hash: image.hash } : {}),
    })
  }
  const left = { safe: MAX_IMAGES_PER_TIER, other: MAX_IMAGES_PER_TIER }
  return [...images.values()].filter((image) => {
    const tier =
      (image.nsfwLevel ?? 0) <= SAFE_IMAGE_MAX_LEVEL ? 'safe' : 'other'
    left[tier] -= 1
    return left[tier] >= 0
  })
}

/**
 * REST 的一个模型 → 索引行。`unreadable` = 形状对不上（上游改了字段）；
 * `no-version` = 模型在、但没有公开的版本（刚建好还没发布），没有东西可挂。
 */
export function mapModel(
  model: unknown,
  refreshedAt: number,
): IndexRow | 'unreadable' | 'no-version' {
  const parsed = ModelSchema.safeParse(model)
  if (!parsed.success) return 'unreadable'
  const data = parsed.data
  const versions = data.modelVersions.slice(0, MAX_VERSIONS).map(toIndexVersion)
  const [current] = versions
  if (!current) return 'no-version'
  // 模型本身没有时间，只有每一版的发布时刻：最早的当上架时间，最晚的当更新时间。
  const publishedAt = data.modelVersions
    .map((version) => Date.parse(version.publishedAt ?? ''))
    .filter(Number.isFinite)
  if (publishedAt.length === 0) return 'unreadable'

  const levels = nsfwLevelRange(data.nsfwLevel)
  const content = {
    name: data.name,
    nsfw: data.nsfw,
    nsfwLevelMin: levels.min,
    nsfwLevelMax: levels.max,
    tags: data.tags,
    versions,
  }
  const extraBaseModels = [
    ...new Set(
      versions
        .map((entry) => entry.baseModel)
        .filter(
          (baseModel): baseModel is string =>
            baseModel !== null && baseModel !== current.baseModel,
        ),
    ),
  ]

  return {
    ...content,
    modelId: data.id,
    lightFp: fingerprint(contentKey(content)),
    downloadCount: data.stats?.downloadCount ?? 0,
    thumbsUpCount: data.stats?.thumbsUpCount ?? 0,
    versionId: current.id,
    versionName: current.name,
    creator: data.creator?.username ?? null,
    creatorImage: data.creator?.image ?? null,
    modelType: data.type,
    baseModel: current.baseModel,
    trainedWords: [...new Set(versions.flatMap((entry) => entry.trainedWords))],
    hashAutoV3: current.hashAutoV3,
    images: pickImages(data.modelVersions),
    // 没写就当「不许商用 / 不许二创 / 可免署名」。
    permissions: {
      allowCommercialUse: data.allowCommercialUse ?? [],
      allowDerivatives: data.allowDerivatives ?? false,
      allowNoCredit: data.allowNoCredit ?? true,
    },
    createdAt: Math.min(...publishedAt),
    lastVersionAt: Math.max(...publishedAt),
    refreshedAt,
    terms: indexTerms(data.name, data.tags, extraBaseModels),
  }
}
