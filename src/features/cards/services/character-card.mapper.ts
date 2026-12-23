import 'server-only'

import { CARD_EXTENSIONS } from '@/constants/cards/character-card'
import {
  CHARACTER_PINNABLE_FIELDS,
  type CharacterPinnableField,
} from '@/constants/cards/character-revision'
import { TAVERN_CARD } from '@/constants/cards/tavern-card'
import type { Prisma } from '@/lib/generated/prisma/client'
import {
  CharacterLookTagsSchema,
  CharacterPersonaSchema,
  CharacterReferenceSlotsSchema,
  type CharacterReferenceSlot,
  type CharacterCardRecord,
  type CharacterLookRecord,
  type CharacterPersona,
  type CharacterVoiceProfile,
} from '@/types'
import { TavernCardKeptSchema, type TavernCardKept } from '@/types/tavern-card'
import { z } from 'zod'

type JsonPrimitive = string | number | boolean | null
type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue | undefined }

export interface DbCharacterLookRow {
  id: string
  label: string | null
  isDefault: boolean
  description: string | null
  tags: string[]
  referenceSlots: unknown
}

export interface DbCharacterCardRow {
  id: string
  name: string
  tags: string[]
  createdAt: Date
  updatedAt: Date
  looks: DbCharacterLookRow[]
  handle?: string | null
  persona?: unknown
  extensions?: unknown
  summary?: string | null
  voiceCardId?: string | null
  isFavorite?: boolean
}

/** 读卡时一起读造型：默认在前，其余按顺序。所有返回 `CharacterCardRecord` 的查询都用它。 */
export const CHARACTER_LOOKS_INCLUDE = {
  looks: {
    orderBy: [
      { isDefault: 'desc' as const },
      { sortOrder: 'asc' as const },
      { createdAt: 'asc' as const },
    ],
  },
}

function parseWithFallback<T>(
  schema: z.ZodType<T>,
  value: unknown,
  fallback: T,
): T {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

function cloneJsonValue<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function toPrismaJson<T extends JsonValue>(value: T): Prisma.InputJsonValue {
  return cloneJsonValue(value) as Prisma.InputJsonValue
}

export function serializeReferenceSlots(
  slots: CharacterReferenceSlot[],
): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(slots)) as Prisma.InputJsonValue
}

/** 参考槽坏了给空数组，⛔ 不让列表失败。 */
export function readReferenceSlots(value: unknown): CharacterReferenceSlot[] {
  const stored = CharacterReferenceSlotsSchema.safeParse(value)
  return stored.success ? stored.data : []
}

export function mapCharacterLookRow(
  row: DbCharacterLookRow,
): CharacterLookRecord {
  const tags = CharacterLookTagsSchema.safeParse(row.tags)
  return {
    id: row.id,
    label: row.label,
    isDefault: row.isDefault,
    description: row.description,
    tags: tags.success ? tags.data : [],
    referenceSlots: readReferenceSlots(row.referenceSlots),
  }
}

function readTavernKept(extensions: unknown): TavernCardKept | null {
  const value =
    extensions && typeof extensions === 'object'
      ? (extensions as Record<string, unknown>)[TAVERN_CARD.EXTENSION_KEY]
      : undefined
  if (value === undefined) return null
  const parsed = TavernCardKeptSchema.safeParse(value)
  if (!parsed.success) return null
  // 原卡 ⛔ 下发（卡列表一次几十张，每张最多 256 KB）；写回时由 `mergeCardExtensions` 替客户端留着。
  const kept: TavernCardKept = { ...parsed.data }
  delete kept.raw
  return kept
}

/** 和这个角色聊天时你在故事里是谁；没写 / 不是字符串 = 空串。 */
export function readChatUserRole(extensions: unknown): string {
  const value =
    extensions && typeof extensions === 'object'
      ? (extensions as Record<string, unknown>)[
          CARD_EXTENSIONS.KEYS.chatUserRole
        ]
      : undefined
  return typeof value === 'string' ? value.trim() : ''
}

/** 钉住的设定格；认不出的名字丢掉。 */
export function readPinnedFields(
  extensions: unknown,
): CharacterPinnableField[] {
  const value =
    extensions && typeof extensions === 'object'
      ? (extensions as Record<string, unknown>)[
          CARD_EXTENSIONS.KEYS.pinnedFields
        ]
      : undefined
  if (!Array.isArray(value)) return []
  return CHARACTER_PINNABLE_FIELDS.filter((field) => value.includes(field))
}

function readWorkOverride(extensions: unknown): string | null {
  const value =
    extensions && typeof extensions === 'object'
      ? (extensions as Record<string, unknown>)[CARD_EXTENSIONS.KEYS.work]
      : undefined
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** `generationCount` 只有列表数（角色页按张数排名）；单张不数，为 0。 */
export function mapCharacterCardRow(
  row: DbCharacterCardRow,
  generationCount = 0,
): CharacterCardRecord {
  return {
    id: row.id,
    name: row.name,
    tags: row.tags,
    handle: row.handle ?? null,
    looks: row.looks.map(mapCharacterLookRow),
    persona: parseWithFallback(
      CharacterPersonaSchema.nullable(),
      row.persona ?? null,
      null,
    ),
    workOverride: readWorkOverride(row.extensions),
    summary: row.summary ?? null,
    tavern: readTavernKept(row.extensions),
    chatUserRole: readChatUserRole(row.extensions),
    voiceCardId: row.voiceCardId ?? null,
    pinnedFields: readPinnedFields(row.extensions),
    generationCount,
    isFavorite: row.isFavorite ?? false,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * `st.card` 里只住在服务端的那几格（导入时的原卡 `raw` / `rawTruncated`）：浏览器拿到的卡上
 * 没有它们（`readTavernKept` 摘掉了），编辑器整键写回 `st.card` 时替它留着；写回里自己带了就听写回的。
 */
function keepServerOnlyTavernKeys(existing: unknown, next: unknown): unknown {
  if (
    !existing ||
    typeof existing !== 'object' ||
    Array.isArray(existing) ||
    !next ||
    typeof next !== 'object' ||
    Array.isArray(next)
  )
    return next
  const before = existing as Record<string, unknown>
  const after = { ...(next as Record<string, unknown>) }
  for (const key of ['raw', 'rawTruncated'] as const) {
    if (!(key in after) && key in before) after[key] = before[key]
  }
  return after
}

/**
 * 扩展键袋按键合并：本次给了哪几个键就改哪几个，值为 `null` 的键删掉，
 * ⛔ 其余键（包括认不出的）原样保留 —— 任何服务端路径都不得丢掉它们。
 */
export function mergeCardExtensions(
  existing: unknown,
  patch: Record<string, unknown>,
): Prisma.InputJsonValue {
  const merged: Record<string, unknown> =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key]
    else
      merged[key] =
        key === TAVERN_CARD.EXTENSION_KEY
          ? keepServerOnlyTavernKeys(merged[key], value)
          : value
  }
  return JSON.parse(JSON.stringify(merged)) as Prisma.InputJsonValue
}

/**
 * 角色卡字段 v2 的**透传**序列化（2026-09-17，cards.md「角色卡字段 v2」）。
 *
 * 只做两件事：`undefined` 的键根本不出现在返回值里（Prisma 的「这次不改这一格」），
 * `null` 原样传下去（「清空这一格」）。⛔ 不合并、不补默认、不校验引用存在性——
 * 那些是编译期那一片的事，这里多做一步就成了藏在 service 里的业务规则。
 */
export function serializeCharacterCardV2Fields(input: {
  voiceCardId?: string | null
  voiceProfile?: CharacterVoiceProfile | null
  persona?: CharacterPersona | null
}): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  if (input.voiceCardId !== undefined) data.voiceCardId = input.voiceCardId
  if (input.voiceProfile !== undefined)
    data.voiceProfile = input.voiceProfile
      ? toPrismaJson(input.voiceProfile)
      : null
  if (input.persona !== undefined)
    data.persona = input.persona ? toPrismaJson(input.persona) : null
  return data
}
