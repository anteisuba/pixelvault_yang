import 'server-only'

import { ASSISTANT_MEMORY_RECALL } from '@/constants/assistant-memory'
import {
  characterNamespace,
  SEMANTIC_SEARCH,
  userNamespace,
} from '@/constants/semantic-search'
import { logger } from '@/lib/logger'
import {
  forgetByMeaning,
  isSemanticSearchConfigured,
  searchByMeaning,
  storeByMeaning,
  type SemanticMatch,
} from '@/services/semantic-search.service'
import type { AssistantMemory } from '@/types/assistant-memory'

/**
 * **助手记忆的 Vectorize 语义索引与三段融合**（方案 B 切片 3）：
 *
 * - 角色记忆存 `card-<characterCardId>`，全局 / 工作台 / 画布项目记忆存 `user-<userId>`；
 * - 写入 / 修改 / 删除 / 沉睡均 best-effort 同步（失败只记日志，绝不阻塞主库）；
 * - 查回来的 ID 一律由调用方回 Postgres 按 `userId + 作用域 + liveWhere` 二次校验，绝不单信索引。
 */

const KIND = SEMANTIC_SEARCH.KINDS.ASSISTANT_MEMORY

export interface MemoryVectorRecord {
  id: string
  userId: string
  characterCardId?: string | null
  text: string
  scope?: string
  kind?: string
}

export interface MemoryVectorKey {
  id: string
  userId: string
  characterCardId?: string | null
}

export function memoryVectorNamespace(
  userId: string,
  characterCardId?: string | null,
): string {
  return characterCardId
    ? characterNamespace(characterCardId)
    : userNamespace(userId)
}

export async function indexAssistantMemories(
  items: readonly MemoryVectorRecord[],
): Promise<void> {
  if (items.length === 0 || !isSemanticSearchConfigured()) return
  const byNamespace = new Map<string, MemoryVectorRecord[]>()
  for (const item of items) {
    if (!item.text.trim()) continue
    const ns = memoryVectorNamespace(item.userId, item.characterCardId)
    const list = byNamespace.get(ns) ?? []
    list.push(item)
    byNamespace.set(ns, list)
  }
  await Promise.all(
    [...byNamespace.entries()].map(async ([namespace, batch]) => {
      try {
        await storeByMeaning(
          batch.map((item) => ({
            kind: KIND,
            key: item.id,
            text: item.text,
            meta: {
              ...(item.scope ? { scope: item.scope } : {}),
              ...(item.kind ? { memoryKind: item.kind } : {}),
            },
          })),
          namespace,
        )
      } catch (error) {
        logger.warn('assistant memories not indexed', {
          namespace,
          count: batch.length,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }),
  )
}

export async function forgetAssistantMemories(
  items: readonly MemoryVectorKey[],
): Promise<void> {
  if (items.length === 0 || !isSemanticSearchConfigured()) return
  const byNamespace = new Map<string, string[]>()
  for (const item of items) {
    const ns = memoryVectorNamespace(item.userId, item.characterCardId)
    const list = byNamespace.get(ns) ?? []
    list.push(item.id)
    byNamespace.set(ns, list)
  }
  await Promise.all(
    [...byNamespace.entries()].map(async ([namespace, ids]) => {
      try {
        await forgetByMeaning(
          [...new Set(ids)].map((key) => ({ kind: KIND, key })),
          namespace,
        )
      } catch (error) {
        logger.warn('assistant memories not removed from index', {
          namespace,
          count: ids.length,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }),
  )
}

/** 按意思捞候选记忆 ID（按 score 倒序去重）；索引未配 / 查失败时回空数组。 */
export async function recallAssistantMemoryIds(input: {
  userId: string
  characterCardId: string | null
  query: string
  topK: number
  minScore: number
  /** 为 true 时在角色命名空间外同时查用户命名空间（例如新内核注入或翻记忆含全局规矩）。 */
  includeUserNamespace?: boolean
}): Promise<string[]> {
  const query = input.query.trim().slice(0, ASSISTANT_MEMORY_RECALL.queryChars)
  if (!query || !isSemanticSearchConfigured()) return []
  const namespaces: string[] = []
  if (input.characterCardId) {
    namespaces.push(characterNamespace(input.characterCardId))
    if (input.includeUserNamespace) namespaces.push(userNamespace(input.userId))
  } else {
    namespaces.push(userNamespace(input.userId))
  }
  const results = await Promise.all(
    namespaces.map((namespace) =>
      searchByMeaning({
        kind: KIND,
        text: query,
        topK: input.topK,
        namespace,
        minScore: input.minScore,
      }),
    ),
  )
  const bestByKey = new Map<string, SemanticMatch>()
  for (const matches of results) {
    for (const match of matches) {
      const prev = bestByKey.get(match.key)
      if (!prev || match.score > prev.score) bestByKey.set(match.key, match)
    }
  }
  return [...bestByKey.values()]
    .sort((a, b) => b.score - a.score)
    .map((match) => match.key)
    .slice(0, input.topK)
}

/**
 * 三段记忆融合（方案 B 切片 3）：钉选优先（≤ pinnedQuota）→ 高置信语义命中（≤ semanticQuota）→
 * 近期补满（空缺自动顺延，绝不浪费预算、绝不重复、短句无语义命中时优雅退回纯近期）。
 */
export function selectThreeTierMemories(input: {
  pinned: readonly AssistantMemory[]
  semantic: readonly AssistantMemory[]
  recent: readonly AssistantMemory[]
  limit: number
  pinnedQuota?: number
  semanticQuota?: number
}): AssistantMemory[] {
  if (input.limit <= 0) return []
  const pinnedCap = Math.min(
    input.pinnedQuota ?? ASSISTANT_MEMORY_RECALL.pinnedQuota,
    input.limit,
  )
  const semanticCap = Math.min(
    input.semanticQuota ?? ASSISTANT_MEMORY_RECALL.semanticQuota,
    input.limit,
  )
  const seen = new Set<string>()
  const picked: AssistantMemory[] = []
  const push = (memory: AssistantMemory, cap: number): boolean => {
    if (picked.length >= input.limit || seen.has(memory.id)) return false
    if (cap <= 0) return false
    seen.add(memory.id)
    picked.push(memory)
    return true
  }

  let pinnedCount = 0
  for (const memory of input.pinned) {
    if (pinnedCount >= pinnedCap) break
    if (push(memory, pinnedCap - pinnedCount)) pinnedCount += 1
  }

  let semanticCount = 0
  for (const memory of input.semantic) {
    if (semanticCount >= semanticCap) break
    if (push(memory, semanticCap - semanticCount)) semanticCount += 1
  }

  for (const memory of input.recent) {
    if (picked.length >= input.limit) break
    push(memory, input.limit - picked.length)
  }

  // 若近期不足且仍有剩余钉选，补齐剩余槽位。
  for (const memory of input.pinned) {
    if (picked.length >= input.limit) break
    push(memory, input.limit - picked.length)
  }

  return picked
}
