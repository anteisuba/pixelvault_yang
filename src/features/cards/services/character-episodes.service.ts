import 'server-only'

import { z } from 'zod'

import { ASSISTANT_REASONING_EFFORT_IDS } from '@/constants/assistant-persona'
import { CARD_EXTENSIONS, CHARACTER_EPISODES } from '@/constants/cards'
import { readStoredAssistantV3HistorySummaries } from '@/features/assistant/server'
import { db } from '@/lib/db'
import { Prisma } from '@/lib/generated/prisma/client'
import { logger } from '@/lib/logger'
import type { AssistantRoute } from '@/services/kernel/assistant-route.service'
import { llmTextCompletion } from '@/services/llm-text.service'
import type { AssistantV3HistorySummary } from '@/types/assistant-v3'
import { StudioOperatorHistoryEntrySchema } from '@/types/studio-operator-history'

/**
 * **跨会话情景摘要（Episodes）**（方案 B 切片 2）：
 *
 * 短对话既不会滑出 40 轮窗口、又未必触发反思，开新对话后容易只剩最后一句截断尾句。
 * 每段与角色的非空对话（≥3 句用户发言）在新会话开启时懒收口（或在长对话故事摘要/反思时同步更新）
 * 为 1 条紧凑 Episode，存在 `CharacterCard.extensions['pv.episodes']`（保留最近 8 条、按 conversationId 去重、
 * 不碰 `CharacterCard.updatedAt`），并在角色聊天时注入 L3。
 */

export const CharacterEpisodeSchema = z.object({
  conversationId: z.string().min(1),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summary: z.string().trim().min(1).max(CHARACTER_EPISODES.summaryChars),
  aftermath: z
    .string()
    .trim()
    .max(CHARACTER_EPISODES.aftermathChars)
    .optional(),
  openLoops: z
    .array(z.string().trim().min(1).max(CHARACTER_EPISODES.openLoopChars))
    .max(CHARACTER_EPISODES.maxOpenLoops)
    .optional(),
})

export type CharacterEpisode = z.infer<typeof CharacterEpisodeSchema>

const EpisodeDraftSchema = z.object({
  summary: z.string().trim().min(1),
  aftermath: z.string().trim().optional(),
  openLoops: z.array(z.string().trim()).optional(),
})

const EPISODE_SYSTEM_PROMPT = `You distill one finished private chat between the creator and a character into a compact episodic memory so the character naturally remembers it in future conversations. Write in the language the creator used.

Output ONLY JSON:
{"summary": "...", "aftermath": "...", "openLoops": ["..."]}
- summary: 1-2 short sentences (at most ${CHARACTER_EPISODES.summaryChars} chars) on what actually happened or was talked about.
- aftermath: optional short note (at most ${CHARACTER_EPISODES.aftermathChars} chars) on emotional tone or how things felt between them at the end. Omit if neutral/routine.
- openLoops: at most ${CHARACTER_EPISODES.maxOpenLoops} short items (each at most ${CHARACTER_EPISODES.openLoopChars} chars) for unresolved promises, plans, or lingering questions. Omit or [] if none.
Never invent details not present in the transcript.`

function clip(text: string, max: number): string {
  const cleaned = text.trim().replace(/\s+/g, ' ')
  return cleaned.length > max
    ? `${cleaned.slice(0, Math.max(0, max - 1))}…`
    : cleaned
}

/** 从 `CharacterCard.extensions` 读出所有合法 Episode（旧的在前、新的在后）。 */
export function readCharacterEpisodes(extensions: unknown): CharacterEpisode[] {
  if (
    !extensions ||
    typeof extensions !== 'object' ||
    Array.isArray(extensions)
  )
    return []
  const raw = (extensions as Record<string, unknown>)[
    CARD_EXTENSIONS.KEYS.episodes
  ]
  if (!Array.isArray(raw)) return []
  return raw
    .flatMap((item) => {
      const parsed = CharacterEpisodeSchema.safeParse(item)
      return parsed.success ? [parsed.data] : []
    })
    .slice(-CHARACTER_EPISODES.keep)
}

/** 按 `conversationId` 覆盖更新并挪到末尾，最多保留 `CHARACTER_EPISODES.keep` 条。 */
export function upsertEpisodeList(
  current: readonly CharacterEpisode[],
  incoming: CharacterEpisode,
): CharacterEpisode[] {
  return [
    ...current.filter((ep) => ep.conversationId !== incoming.conversationId),
    incoming,
  ].slice(-CHARACTER_EPISODES.keep)
}

export function parseEpisodeDraft(
  raw: string,
): { summary: string; aftermath?: string; openLoops?: string[] } | null {
  const cleaned = raw.replace(/```(?:json)?/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = EpisodeDraftSchema.safeParse(
      JSON.parse(cleaned.slice(start, end + 1)),
    )
    if (!parsed.success) return null
    const summary = clip(parsed.data.summary, CHARACTER_EPISODES.summaryChars)
    if (!summary) return null
    const aftermath = parsed.data.aftermath
      ? clip(parsed.data.aftermath, CHARACTER_EPISODES.aftermathChars)
      : undefined
    const openLoops = (parsed.data.openLoops ?? [])
      .map((item) => clip(item, CHARACTER_EPISODES.openLoopChars))
      .filter(Boolean)
      .slice(0, CHARACTER_EPISODES.maxOpenLoops)
    return {
      summary,
      ...(aftermath ? { aftermath } : {}),
      ...(openLoops.length > 0 ? { openLoops } : {}),
    }
  } catch {
    return null
  }
}

/** 已有故事摘要时零成本确定性转成 Episode（不额外调模型）。 */
export function episodeFromStorySummary(
  conversationId: string,
  day: string,
  summary: AssistantV3HistorySummary,
): CharacterEpisode | null {
  const main = summary.decisions.slice(-2).join('; ').trim()
  if (!main) return null
  const aftermath = summary.preferences.slice(-1)[0]?.trim()
  const openLoops = summary.openItems
    .slice(-CHARACTER_EPISODES.maxOpenLoops)
    .map((item) => clip(item, CHARACTER_EPISODES.openLoopChars))
    .filter(Boolean)
  const parsed = CharacterEpisodeSchema.safeParse({
    conversationId,
    day,
    summary: clip(main, CHARACTER_EPISODES.summaryChars),
    ...(aftermath
      ? { aftermath: clip(aftermath, CHARACTER_EPISODES.aftermathChars) }
      : {}),
    ...(openLoops.length > 0 ? { openLoops } : {}),
  })
  return parsed.success ? parsed.data : null
}

/** 行锁更新 `CharacterCard.extensions['pv.episodes']`，⛔ 不碰 `updatedAt`。 */
export async function saveCharacterEpisode(input: {
  userId: string
  cardId: string
  episode: CharacterEpisode
}): Promise<void> {
  const checked = CharacterEpisodeSchema.safeParse(input.episode)
  if (!checked.success) return
  await db.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<{ extensions: unknown }[]>(Prisma.sql`
        SELECT "extensions" FROM "CharacterCard"
        WHERE "id" = ${input.cardId} AND "userId" = ${input.userId} AND "isDeleted" = false
        FOR UPDATE
      `)
      const row = rows[0]
      if (!row) return
      const existing =
        row.extensions &&
        typeof row.extensions === 'object' &&
        !Array.isArray(row.extensions)
          ? { ...(row.extensions as Record<string, unknown>) }
          : {}
      const next = upsertEpisodeList(
        readCharacterEpisodes(existing),
        checked.data,
      )
      existing[CARD_EXTENSIONS.KEYS.episodes] = next
      await tx.$executeRaw(Prisma.sql`
        UPDATE "CharacterCard"
        SET "extensions" = ${JSON.stringify(existing)}::jsonb
        WHERE "id" = ${input.cardId} AND "userId" = ${input.userId}
      `)
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  )
}

/** 同一会话并发防重入。 */
const inFlight = new Set<string>()

/**
 * 新会话首句在 `after()` 里懒收口上一段与该角色的对话为 1 条 Episode：
 * - 已存在则跳过（零费用）；
 * - 用户发言少于 `minUserLines`（3）则跳过；
 * - 已有 `historySummary` 则零调用直接转化；否则用同厂商快档压缩。
 */
export async function distillConversationEpisodeIfNeeded(input: {
  userId: string
  cardId: string
  characterName: string
  conversationId: string
  assistant: Pick<AssistantRoute, 'route' | 'modelId'>
  cacheKey?: string
}): Promise<CharacterEpisode | null> {
  const flightKey = `${input.userId}:${input.cardId}:${input.conversationId}`
  if (inFlight.has(flightKey)) return null
  inFlight.add(flightKey)
  try {
    const [card, conversation] = await Promise.all([
      db.characterCard.findFirst({
        where: { id: input.cardId, userId: input.userId, isDeleted: false },
        select: { extensions: true },
      }),
      db.assistantConversation.findFirst({
        where: { id: input.conversationId, userId: input.userId },
        select: { messages: true, historySummary: true, updatedAt: true },
      }),
    ])
    if (!card || !conversation) return null
    const existing = readCharacterEpisodes(card.extensions)
    if (existing.some((ep) => ep.conversationId === input.conversationId))
      return null

    const day = conversation.updatedAt.toISOString().slice(0, 10)
    const storedSummaries = readStoredAssistantV3HistorySummaries(
      conversation.historySummary,
    )
    const latestSummary = storedSummaries.at(-1)
    if (latestSummary) {
      const derived = episodeFromStorySummary(
        input.conversationId,
        day,
        latestSummary,
      )
      if (derived) {
        await saveCharacterEpisode({
          userId: input.userId,
          cardId: input.cardId,
          episode: derived,
        })
        return derived
      }
    }

    const lines: { role: 'user' | 'assistant'; text: string }[] = []
    let userLines = 0
    for (const raw of Array.isArray(conversation.messages)
      ? conversation.messages
      : []) {
      const entry = StudioOperatorHistoryEntrySchema.safeParse(raw).data
      if (entry?.kind === 'user' && entry.text.trim()) {
        userLines += 1
        lines.push({ role: 'user', text: entry.text })
      } else if (entry?.kind === 'message' && entry.text.trim()) {
        lines.push({ role: 'assistant', text: entry.text })
      }
    }
    if (userLines < CHARACTER_EPISODES.minUserLines) return null

    const transcript = lines
      .slice(-CHARACTER_EPISODES.readMessages)
      .map(
        (line) =>
          `${line.role === 'user' ? 'Creator' : input.characterName}: ${clip(line.text, CHARACTER_EPISODES.messageChars)}`,
      )
      .join('\n')

    const raw = await llmTextCompletion({
      purpose: 'character-episode',
      reasoningEffort: ASSISTANT_REASONING_EFFORT_IDS.low,
      systemPrompt: EPISODE_SYSTEM_PROMPT,
      userPrompt: `CHARACTER: ${input.characterName}\nDATE: ${day}\n\nTRANSCRIPT:\n${transcript}`,
      adapterType: input.assistant.route.adapterType,
      apiKey: input.assistant.route.apiKey,
      providerConfig: input.assistant.route.providerConfig,
      modelId: input.assistant.modelId,
      responseFormat: 'json_object',
      ...(input.cacheKey ? { cacheKey: input.cacheKey } : {}),
      signal: AbortSignal.timeout(CHARACTER_EPISODES.timeoutMs),
    })
    const draft = parseEpisodeDraft(raw)
    if (!draft) return null
    const episode: CharacterEpisode = {
      conversationId: input.conversationId,
      day,
      ...draft,
    }
    await saveCharacterEpisode({
      userId: input.userId,
      cardId: input.cardId,
      episode,
    })
    return episode
  } catch (error) {
    logger.warn('Character episode distillation failed', {
      cardId: input.cardId,
      conversationId: input.conversationId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  } finally {
    inFlight.delete(flightKey)
  }
}
