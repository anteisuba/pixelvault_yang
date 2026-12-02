import 'server-only'

import { ASSISTANT_AUTO_REVIEW_MARK } from '@/constants/assistant-operator'
import { ASSISTANT_REASONING_EFFORT_IDS } from '@/constants/assistant-persona'
import { CHAT_MOOD, type AssistantTurnIntent } from '@/constants/chat-voice'
import { planChatTurn } from '@/features/cards/server'
import { parseHomeTriage } from '@/lib/chat-mood'
import { logger } from '@/lib/logger'
import { timeContextFor } from '@/lib/memory-until'
import type { AssistantRoute } from '@/services/kernel/assistant-route.service'
import { llmTextCompletion } from '@/services/llm-text.service'
import type { AssistantOperatorSnapshot } from '@/types/assistant-operator'
import type { AssistantPromptCharacter } from '@/types/assistant-persona'
import type { ChatPlan, HomeTriage } from '@/types/chat-mood'

/**
 * **轻认知前哨（System 1）与场景投影判定**（方案 B 切片 4）：
 *
 * - 具体工作台（图/视频/LoRA/画布/角色页）与自动复核消息确定性直通 `craft`，零额外延迟；
 * - 首页有角色：复用 `planChatTurn`，一次同厂商快档调用合并产出 `intent` + `memoryQuery` + 情绪潜台词（2.5s 超时降级）；
 * - 首页无角色：轻量版前哨只判 `intent` + `memoryQuery`（无情绪 / 不走已读不回，同样 2.5s 超时降级）；
 * - ⛔ 前哨只裁剪 L3 上下文配比（是否展开 `THE DRAFT` / 模型方言 / 审美记忆），绝不剥夺 L1 工具权限。
 */

export const HOME_TRIAGE_SYSTEM_PROMPT = `You run a fast pre-turn intent classifier for ANTEI's home assistant (an AI art studio + chat). You do not write the reply.

Decide:
- intent:
  · "chat": casual conversation, questions/discussion, opinions, brainstorming without asking to draw/edit a form or search workspace/web.
  · "lookup": asking to search or recall workspace assets, earlier conversations, tags, LoRAs, characters, or web facts without asking to generate/edit a picture.
  · "craft": asking to generate/draw/edit a picture, change prompt/aspect ratio/model/references/LoRAs, review generated results, or open a workbench.
  · "mixed": casual chat combined with a picture generation or edit request.
- memoryQuery: if the latest message refers vaguely to past context ("上次那个", "之前说过的", "that character", "the style I liked"), rewrite it into a short concrete search phrase in the creator's language using RECENT CHAT clues; otherwise "".

Output ONLY JSON: {"intent":"chat","memoryQuery":""}`

function clip(text: string, max: number): string {
  const trimmed = text.trim().replace(/\s+/g, ' ')
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

/** 首页那份小配方是否已经有内容或进行中的草稿/参考图/出图结果。 */
export function isHomeDraftActive(
  snapshot: AssistantOperatorSnapshot,
): boolean {
  if (snapshot.prompt.trim().length > 0) return true
  if ((snapshot.negativePrompt ?? '').trim().length > 0) return true
  if ((snapshot.references?.items.length ?? 0) > 0) return true
  if ((snapshot.results?.length ?? 0) > 0) return true
  if ((snapshot.novelAiPreciseReferences?.items.length ?? 0) > 0) return true
  if ((snapshot.novelAiCharacters?.layout?.characters.length ?? 0) > 0)
    return true
  if (snapshot.specs?.resolution && snapshot.specs.resolution !== 'auto')
    return true
  return false
}

/** 工作台明确操作 / 自动复核走确定性直通，零延迟进入 `craft`。 */
export function resolveDeterministicIntent(input: {
  isHome: boolean
  latestUserText: string
}): AssistantTurnIntent | null {
  if (!input.isHome) return 'craft'
  if (input.latestUserText.trim().startsWith(ASSISTANT_AUTO_REVIEW_MARK))
    return 'craft'
  return null
}

/**
 * 首页是否应在 L3 展开完整 `THE DRAFT` + 模型方言 + 价格行。
 * - 纯 `chat` / `lookup` 且草稿为空 → 折叠草稿，消除 40 模型表单噪音（L1 工具权限仍完好）；
 * - `craft` / `mixed` 或草稿已有内容或自动复核或超时兜底且附了图 → 展开草稿。
 */
export function shouldProjectHomeDraft(input: {
  intent: AssistantTurnIntent
  draftActive: boolean
  isAutoReview: boolean
  fallbackWithAttachments?: boolean
}): boolean {
  if (input.isAutoReview || input.draftActive) return true
  if (input.intent === 'craft' || input.intent === 'mixed') return true
  return Boolean(input.fallbackWithAttachments)
}

export function homeTriagePrompt(input: {
  messages: readonly { role: string; content: string }[]
  timeContext?: string
  hasActiveDraft: boolean
  hasAttachments: boolean
}): string {
  const said = input.messages.filter((message) => message.content.trim())
  const latest = said.at(-1)
  const recent = said
    .slice(0, -1)
    .slice(-CHAT_MOOD.recentLines)
    .map(
      (message) =>
        `${message.role === 'user' ? 'creator' : 'assistant'}: ${clip(message.content, CHAT_MOOD.lineChars)}`,
    )
  const meta = [
    input.timeContext ? `TIME CONTEXT: ${input.timeContext}` : null,
    input.hasActiveDraft
      ? 'PICTURE DRAFT STATUS: active (has prompt/references/results)'
      : 'PICTURE DRAFT STATUS: empty',
    input.hasAttachments
      ? 'LATEST MESSAGE HAS ATTACHED PICTURES/MEDIA: yes'
      : null,
  ].filter((line): line is string => Boolean(line))
  return [
    ...meta,
    '',
    'RECENT CHAT:',
    recent.length ? recent.join('\n') : '(none)',
    '',
    `LATEST MESSAGE FROM THE CREATOR: ${latest ? clip(latest.content, CHAT_MOOD.lineChars * 3) : ''}`,
  ].join('\n')
}

export async function triageHomeTurn(input: {
  messages: readonly { role: string; content: string }[]
  assistant: Pick<AssistantRoute, 'route' | 'modelId'>
  signal: AbortSignal
  cacheKey?: string
  timeZone?: string
  lastMessageAt?: Date | string | null | Promise<Date | string | null>
  hasActiveDraft: boolean
  hasAttachments: boolean
  now?: Date
}): Promise<HomeTriage | null> {
  const now = input.now ?? new Date()
  try {
    const resolvedLastAt = await Promise.resolve(
      input.lastMessageAt ?? null,
    ).catch(() => null)
    const timeContext = timeContextFor({
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      lastMessageAt: resolvedLastAt,
      now,
    }).line
    const raw = await llmTextCompletion({
      purpose: 'home-turn-triage',
      systemPrompt: HOME_TRIAGE_SYSTEM_PROMPT,
      userPrompt: homeTriagePrompt({
        messages: input.messages,
        timeContext,
        hasActiveDraft: input.hasActiveDraft,
        hasAttachments: input.hasAttachments,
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
    return parseHomeTriage(raw)
  } catch (error) {
    input.signal.throwIfAborted()
    logger.warn('Home turn triage failed, falling back to default', {
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

export interface TurnTriageResult {
  readonly intent: AssistantTurnIntent
  readonly memoryQuery: string
  readonly mood: { plan: ChatPlan; silentRun: number } | null
  readonly source: 'deterministic' | 'character' | 'home' | 'fallback'
}

export async function runTurnTriage(input: {
  userId: string
  isHome: boolean
  latestUserText: string
  messages: readonly { role: string; content: string }[]
  character: {
    cardId: string
    name: string
    prompt: AssistantPromptCharacter
  } | null
  assistant: Pick<AssistantRoute, 'route' | 'modelId'>
  signal: AbortSignal
  save: boolean
  cacheKey?: string
  timeZone?: string
  outputLanguage?: string
  lastMessageAt?: Date | string | null | Promise<Date | string | null>
  hasActiveDraft: boolean
  hasAttachments: boolean
}): Promise<TurnTriageResult> {
  const deterministic = resolveDeterministicIntent({
    isHome: input.isHome,
    latestUserText: input.latestUserText,
  })
  if (deterministic) {
    return {
      intent: deterministic,
      memoryQuery: '',
      mood: null,
      source: 'deterministic',
    }
  }
  if (input.character) {
    const mood = await planChatTurn({
      userId: input.userId,
      cardId: input.character.cardId,
      name: input.character.name,
      character: input.character.prompt,
      messages: input.messages,
      assistant: input.assistant,
      signal: input.signal,
      save: input.save,
      ...(input.cacheKey ? { cacheKey: input.cacheKey } : {}),
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      ...(input.outputLanguage ? { outputLanguage: input.outputLanguage } : {}),
      ...(input.lastMessageAt !== undefined
        ? { lastMessageAt: input.lastMessageAt }
        : {}),
      hasActiveDraft: input.hasActiveDraft,
      hasAttachments: input.hasAttachments,
    })
    if (mood) {
      return {
        intent: mood.plan.intent,
        memoryQuery: mood.plan.memoryQuery,
        mood,
        source: 'character',
      }
    }
    return {
      intent: input.hasActiveDraft ? 'mixed' : 'chat',
      memoryQuery: '',
      mood: null,
      source: 'fallback',
    }
  }
  const home = await triageHomeTurn({
    messages: input.messages,
    assistant: input.assistant,
    signal: input.signal,
    ...(input.cacheKey ? { cacheKey: input.cacheKey } : {}),
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
    ...(input.lastMessageAt !== undefined
      ? { lastMessageAt: input.lastMessageAt }
      : {}),
    hasActiveDraft: input.hasActiveDraft,
    hasAttachments: input.hasAttachments,
  })
  if (home) {
    return {
      intent: home.intent,
      memoryQuery: home.memoryQuery,
      mood: null,
      source: 'home',
    }
  }
  return {
    intent: input.hasActiveDraft ? 'craft' : 'chat',
    memoryQuery: '',
    mood: null,
    source: 'fallback',
  }
}
