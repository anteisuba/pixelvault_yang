import 'server-only'

import { z } from 'zod'

import { CARD_EXTENSIONS, CHARACTER_REFLECTION } from '@/constants/cards'
import { CHAT_LEARN_PHRASES } from '@/constants/chat-voice'
import { db } from '@/lib/db'
import { Prisma } from '@/lib/generated/prisma/client'
import { logger } from '@/lib/logger'
import { StudioOperatorHistoryEntrySchema } from '@/types/studio-operator-history'

import type { ReflectionMessage } from './character-reflection.service'

/**
 * **按角色累计互动计数**（方案 B 切片 2）：
 *
 * 此前学口头禅（每 8 句）与后台反思（每 20 句）只数当前单段会话的用户句数，
 * 习惯每次聊 5–15 句的短对话用户永远触发不了成长。
 * 改为在 `CharacterCard.extensions['pv.chatCounters']` 上原子累计，不碰 `CharacterCard.updatedAt`；
 * 触发时若当前会话消息不足阅读窗口，自动往前补读该角色最近几段会话的对话。
 */

export const CharacterChatCountersSchema = z.object({
  userLines: z.number().int().min(0).default(0),
  lastLearnAtLine: z.number().int().min(0).default(0),
  lastReflectAtLine: z.number().int().min(0).default(0),
})

export type CharacterChatCounters = z.infer<typeof CharacterChatCountersSchema>

export const EMPTY_CHARACTER_CHAT_COUNTERS: CharacterChatCounters = {
  userLines: 0,
  lastLearnAtLine: 0,
  lastReflectAtLine: 0,
}

export function readCharacterChatCounters(
  extensions: unknown,
): CharacterChatCounters {
  if (
    !extensions ||
    typeof extensions !== 'object' ||
    Array.isArray(extensions)
  )
    return { ...EMPTY_CHARACTER_CHAT_COUNTERS }
  const raw = (extensions as Record<string, unknown>)[
    CARD_EXTENSIONS.KEYS.chatCounters
  ]
  const parsed = CharacterChatCountersSchema.safeParse(raw ?? {})
  return parsed.success ? parsed.data : { ...EMPTY_CHARACTER_CHAT_COUNTERS }
}

export function advanceCharacterChatCounters(
  current: CharacterChatCounters,
  options: {
    learnEvery?: number
    reflectEvery?: number
  } = {},
): {
  next: CharacterChatCounters
  shouldLearn: boolean
  shouldReflect: boolean
} {
  const learnEvery = options.learnEvery ?? CHAT_LEARN_PHRASES.everyUserLines
  const reflectEvery =
    options.reflectEvery ?? CHARACTER_REFLECTION.everyUserLines
  const userLines = current.userLines + 1
  const shouldLearn = userLines - current.lastLearnAtLine >= learnEvery
  const shouldReflect = userLines - current.lastReflectAtLine >= reflectEvery
  return {
    next: {
      userLines,
      lastLearnAtLine: shouldLearn ? userLines : current.lastLearnAtLine,
      lastReflectAtLine: shouldReflect ? userLines : current.lastReflectAtLine,
    },
    shouldLearn,
    shouldReflect,
  }
}

/** 行锁把该角色的累计用户发言数 +1，并判定本次是否触发学口头禅 / 反思；⛔ 不碰 `updatedAt`。 */
export async function bumpCharacterChatCounters(input: {
  userId: string
  cardId: string
}): Promise<{
  userLines: number
  shouldLearn: boolean
  shouldReflect: boolean
} | null> {
  try {
    return await db.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ extensions: unknown }[]>(Prisma.sql`
          SELECT "extensions" FROM "CharacterCard"
          WHERE "id" = ${input.cardId} AND "userId" = ${input.userId} AND "isDeleted" = false
          FOR UPDATE
        `)
        const row = rows[0]
        if (!row) return null
        const existing =
          row.extensions &&
          typeof row.extensions === 'object' &&
          !Array.isArray(row.extensions)
            ? { ...(row.extensions as Record<string, unknown>) }
            : {}
        const { next, shouldLearn, shouldReflect } =
          advanceCharacterChatCounters(readCharacterChatCounters(existing))
        existing[CARD_EXTENSIONS.KEYS.chatCounters] = next
        await tx.$executeRaw(Prisma.sql`
          UPDATE "CharacterCard"
          SET "extensions" = ${JSON.stringify(existing)}::jsonb
          WHERE "id" = ${input.cardId} AND "userId" = ${input.userId}
        `)
        return { userLines: next.userLines, shouldLearn, shouldReflect }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    )
  } catch (error) {
    logger.warn('Character chat counter bump failed', {
      cardId: input.cardId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

const PRIOR_CONVERSATIONS_LIMIT = 5

/**
 * 若当前会话消息数少于目标窗口，往前补读该角色最近几段 `AssistantConversation`（按 `chatCharacterId` 隔离），
 * 拼成旧→新的连续对话流，让跨短会话触发的反思与学说法也能看到完整上下文。
 */
export async function hydrateCrossSessionCharacterMessages(input: {
  userId: string
  cardId: string
  currentConversationId?: string
  currentMessages: readonly ReflectionMessage[]
  targetMessages: number
}): Promise<ReflectionMessage[]> {
  if (input.currentMessages.length >= input.targetMessages) {
    return input.currentMessages.slice(-input.targetMessages)
  }
  try {
    const rows = await db.$queryRaw<{ messages: unknown }[]>(Prisma.sql`
      SELECT "messages"
      FROM "AssistantConversation"
      WHERE "userId" = ${input.userId}
        AND "messages"->0->>'chatCharacterId' = ${input.cardId}
        ${input.currentConversationId ? Prisma.sql`AND "id" <> ${input.currentConversationId}` : Prisma.empty}
      ORDER BY "updatedAt" DESC
      LIMIT ${PRIOR_CONVERSATIONS_LIMIT}
    `)
    const needed = input.targetMessages - input.currentMessages.length
    const priorChunks: ReflectionMessage[][] = []
    let collected = 0
    for (const row of rows) {
      if (collected >= needed) break
      const parsed: ReflectionMessage[] = []
      for (const entry of Array.isArray(row.messages) ? row.messages : []) {
        const item = StudioOperatorHistoryEntrySchema.safeParse(entry).data
        if (item?.kind === 'user' && item.text.trim()) {
          parsed.push({ role: 'user', content: item.text })
        } else if (item?.kind === 'message' && item.text.trim()) {
          parsed.push({ role: 'assistant', content: item.text })
        }
      }
      if (parsed.length === 0) continue
      const slice = parsed.slice(-Math.max(0, needed - collected))
      priorChunks.push(slice)
      collected += slice.length
    }
    // `rows` 是由新到旧，反转为旧→新再拼在当前会话前面。
    return [...priorChunks.reverse().flat(), ...input.currentMessages].slice(
      -input.targetMessages,
    )
  } catch (error) {
    logger.warn('Cross-session character messages hydrate failed', {
      cardId: input.cardId,
      error: error instanceof Error ? error.message : String(error),
    })
    return [...input.currentMessages]
  }
}
