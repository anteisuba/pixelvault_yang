import 'server-only'

import { after } from 'next/server'

import { ASSISTANT_REASONING_EFFORT_IDS } from '@/constants/assistant-persona'
import { CHAT_MOOD } from '@/constants/chat-voice'
import type { AssistantPromptCharacter } from '@/types/assistant-persona'
import type { ChatMoodState, ChatPlan } from '@/types/chat-mood'
import {
  chatMoodFromPlan,
  fadeChatMood,
  parseChatPlan,
  readChatMood,
  settleChatPlan,
  silentRunOf,
} from '@/lib/chat-mood'
import { db } from '@/lib/db'
import type { Prisma } from '@/lib/generated/prisma/client'
import { logger } from '@/lib/logger'
import { timeContextFor } from '@/lib/memory-until'
import type { AssistantRoute } from '@/services/kernel/assistant-route.service'
import { llmTextCompletion } from '@/services/llm-text.service'

/**
 * **回之前先想一步 → 轻认知前哨（System 1）**（10-31 三层 + 2026-12-01 方案 B 切片 4）：
 *
 * 一次同厂商快档调用（2.5s 硬超时，超时优雅降级不卡主回复）同时产出：
 * - `intent`: `chat` / `lookup` / `craft` / `mixed`（供 L3 按态投影与懒挂草稿，⛔ 不剥夺 L1 工具）；
 * - `memoryQuery`: 对「上次那个 / 之前说过的」等指代做语义检索重写词；
 * - 情绪潜台词：`mood`、`intensity`、`why`、`stance`、`reply`（结合本地时段与距上次发言间隔）。
 *
 * ⭐ 心情全由聊天内容与时间间隔判断，⛔ 卡上预设；⛔ 给你看原始心情与分数。
 * ⚠ 存回卡上用 `after`（⛔ 拖慢这一轮），⛔ 碰 `updatedAt`。
 */

export const CHAT_PLAN_SYSTEM_PROMPT = `You run a fast pre-turn cognitive check before a character replies to the creator in ANTEI (an AI art studio + private chat). You do not write the reply.

You get who she is, the local time and gap since the last message, whether a picture draft is active, how she felt before this message, how many messages she left unanswered in a row, the recent chat and the latest message.

Decide as this person really would — not as a helpful assistant who must keep the creator happy:
- intent: classify what this turn needs:
  · "chat": everyday conversation, feelings, reactions, greetings, banter, or talking about her day/life (no request to generate, edit, or search).
  · "lookup": asking to check/search/recall something (earlier pictures, chats, tags, LoRAs, characters, web info) without asking to draw or edit a form.
  · "craft": directly asking to generate/draw/edit a picture, tweak prompt/specs/model/references/LoRAs, review generated images, or open a workbench.
  · "mixed": personal banter/conversation combined with a picture idea, generation, or edit request.
- memoryQuery: if the latest message refers vaguely to past context ("上次那个", "之前说过的", "that character", "the style I liked"), rewrite it into a short concrete search phrase in the creator's language using clues from RECENT CHAT so semantic memory search finds it. Otherwise "".
- mood: one or two words for how she feels after reading it, strictly in the language of LATEST MESSAGE FROM THE CREATOR (even if CHARACTER is written in another language).
- intensity: 0 calm, 1 a little, 2 clearly, 3 strongly. Moods fade on their own: unless something in the chat keeps it alive, let it drop a step.
- why: one short line — what in the chat (or time/gap, like texting late at night or returning after days away) made her feel this, written in the language of LATEST MESSAGE FROM THE CREATOR.
- stance: one short line on how she treats this message (warm, playful, curt, brushes it off, pushes back, sulks, teases, earnest…), written in the language of LATEST MESSAGE FROM THE CREATOR.
- reply: "full" a normal reply; "brief" only a word or a few; "none" she leaves it unanswered — ONLY when intent is "chat", she is genuinely upset (intensity 2 or more), and silence is what this person would do. Never return "none" when intent is "craft", "lookup", or "mixed".
She reacts to what is said about her, being compared or replaced, ignored, teased, praised, apologised to — the way this person would, and an apology does not have to fix things at once. Most messages get a normal reply in a calm mood; never invent drama the chat does not support.
Output ONLY JSON: {"intent":"chat","memoryQuery":"","mood":"","intensity":0,"why":"","stance":"","reply":"full"}`

function clip(text: string, max: number): string {
  const trimmed = text.trim().replace(/\s+/g, ' ')
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function hoursLabel(hours: number): string {
  if (hours < 1) return 'just now'
  return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago`
}

export function chatPlanPrompt(input: {
  character: AssistantPromptCharacter
  name: string
  before: (ChatMoodState & { hoursAgo: number }) | null
  silentRun: number
  messages: readonly { role: string; content: string }[]
  timeContext?: string
  outputLanguage?: string
  hasActiveDraft?: boolean
  hasAttachments?: boolean
}): string {
  const { character } = input
  const traits = [
    character.identity && `Who she is: ${character.identity}`,
    character.behavior && `How she acts: ${character.behavior}`,
    character.speech && `How she talks: ${character.speech}`,
    character.boundaries && `What she won't do: ${character.boundaries}`,
    character.relationship &&
      `Between her and the creator now: ${character.relationship}`,
  ]
    .filter((line): line is string => Boolean(line))
    .map((line) => `- ${clip(line, CHAT_MOOD.traitChars)}`)
  const said = input.messages.filter((message) => message.content.trim())
  const latest = said.at(-1)
  const recent = said
    .slice(0, -1)
    .slice(-CHAT_MOOD.recentLines)
    .map(
      (message) =>
        `${message.role === 'user' ? 'creator' : input.name}: ${clip(message.content, CHAT_MOOD.lineChars)}`,
    )
  const before = input.before
    ? `${input.before.mood} (intensity ${input.before.intensity}, ${hoursLabel(input.before.hoursAgo)}) — ${input.before.why}`
    : 'calm'
  const contextLines = [
    input.outputLanguage
      ? `REQUIRED OUTPUT LANGUAGE FOR mood / why / stance: ${input.outputLanguage}`
      : null,
    input.timeContext ? `TIME CONTEXT: ${input.timeContext}` : null,
    input.hasActiveDraft
      ? 'PICTURE DRAFT STATUS: active (has prompt/references/results in progress)'
      : 'PICTURE DRAFT STATUS: empty',
    input.hasAttachments
      ? 'LATEST MESSAGE HAS ATTACHED PICTURES/MEDIA: yes'
      : null,
  ].filter((line): line is string => Boolean(line))
  return [
    `CHARACTER: ${input.name}`,
    ...traits,
    '',
    ...contextLines,
    `HOW SHE FELT BEFORE THIS MESSAGE: ${before}`,
    `MESSAGES SHE LEFT UNANSWERED IN A ROW: ${input.silentRun}`,
    '',
    'RECENT CHAT:',
    recent.length ? recent.join('\n') : '(none)',
    '',
    `LATEST MESSAGE FROM THE CREATOR: ${latest ? clip(latest.content, CHAT_MOOD.lineChars * 3) : ''}`,
  ].join('\n')
}

function saveChatMood(input: {
  userId: string
  cardId: string
  state: ChatMoodState | null
}) {
  const save = async () => {
    try {
      const card = await db.characterCard.findFirst({
        where: { id: input.cardId, userId: input.userId, isDeleted: false },
        select: { id: true, extensions: true, updatedAt: true },
      })
      if (!card) return
      const extensions = {
        ...((card.extensions as Record<string, unknown> | null) ?? {}),
      }
      if (input.state) extensions[CHAT_MOOD.extensionKey] = input.state
      else if (CHAT_MOOD.extensionKey in extensions)
        delete extensions[CHAT_MOOD.extensionKey]
      else return
      await db.characterCard.update({
        where: { id: card.id },
        data: {
          extensions: extensions as Prisma.InputJsonObject,
          updatedAt: card.updatedAt,
        },
      })
    } catch (error) {
      logger.warn('Saving chat mood failed', {
        cardId: input.cardId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  // 立即启动非阻塞落库，再用 after() 兜底保活：主模型还在流式生成（3–8s）期间心情就已写完，
  // 客户端随后调 `/api/assistant/speak` 时一定能读到本轮最新心情。
  const pending = save()
  try {
    after(() => pending)
  } catch {
    // 不在请求里（单测 / 脚本）：已经在跑了。
  }
}

/**
 * 这一轮她怎么对你。`save: false` = 隐身（想照想，⛔ 记下来）。没想出来 = `null`。
 */
export async function planChatTurn(input: {
  userId: string
  cardId: string
  name: string
  character: AssistantPromptCharacter
  messages: readonly { role: string; content: string }[]
  assistant: Pick<AssistantRoute, 'route' | 'modelId'>
  signal: AbortSignal
  save: boolean
  cacheKey?: string
  timeZone?: string
  outputLanguage?: string
  lastMessageAt?: Date | string | null | Promise<Date | string | null>
  hasActiveDraft?: boolean
  hasAttachments?: boolean
  now?: Date
}): Promise<{ plan: ChatPlan; silentRun: number } | null> {
  const now = input.now ?? new Date()
  try {
    const [card, resolvedLastAt] = await Promise.all([
      db.characterCard.findFirst({
        where: { id: input.cardId, userId: input.userId, isDeleted: false },
        select: { extensions: true },
      }),
      Promise.resolve(input.lastMessageAt ?? null).catch(() => null),
    ])
    if (!card) return null
    const before = fadeChatMood(readChatMood(card.extensions), now)
    const silentRun = silentRunOf(input.messages)
    const timeContext = timeContextFor({
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      lastMessageAt: resolvedLastAt ?? before?.at ?? null,
      now,
    }).line
    const raw = await llmTextCompletion({
      purpose: 'character-chat-mood',
      systemPrompt: CHAT_PLAN_SYSTEM_PROMPT,
      userPrompt: chatPlanPrompt({
        character: input.character,
        name: input.name,
        before,
        silentRun,
        messages: input.messages,
        timeContext,
        ...(input.outputLanguage
          ? { outputLanguage: input.outputLanguage }
          : {}),
        ...(input.hasActiveDraft !== undefined
          ? { hasActiveDraft: input.hasActiveDraft }
          : {}),
        ...(input.hasAttachments !== undefined
          ? { hasAttachments: input.hasAttachments }
          : {}),
      }),
      promptGuardMaxLength: CHAT_MOOD.promptChars,
      responseFormat: 'json_object',
      reasoningEffort: ASSISTANT_REASONING_EFFORT_IDS.low,
      ...(input.cacheKey ? { cacheKey: input.cacheKey } : {}),
      adapterType: input.assistant.route.adapterType,
      apiKey: input.assistant.route.apiKey,
      providerConfig: input.assistant.route.providerConfig,
      modelId: input.assistant.modelId,
      signal: AbortSignal.any([
        input.signal,
        AbortSignal.timeout(CHAT_MOOD.timeoutMs),
      ]),
    })
    const parsed = parseChatPlan(raw)
    if (!parsed) return null
    const plan = settleChatPlan(parsed, silentRun)
    if (input.save && plan.intent !== 'craft')
      saveChatMood({
        userId: input.userId,
        cardId: input.cardId,
        state: chatMoodFromPlan(plan, now),
      })
    return { plan, silentRun }
  } catch (error) {
    input.signal.throwIfAborted()
    logger.warn('Chat plan failed, replying as usual', {
      cardId: input.cardId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
