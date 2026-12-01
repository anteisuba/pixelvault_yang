import { z } from 'zod'

import {
  ASSISTANT_TURN_INTENTS,
  CHAT_MOOD,
  CHAT_REPLY_MODES,
} from '@/constants/chat-voice'

export const AssistantTurnIntentSchema = z.enum(ASSISTANT_TURN_INTENTS)

/** 她此刻的心情（存在卡的 `extensions['pv.chatMood']`；⛔ 回给客户端）。 */
export const ChatMoodStateSchema = z.object({
  mood: z.string().trim().min(1).max(CHAT_MOOD.moodChars),
  intensity: z.number().int().min(0).max(CHAT_MOOD.maxIntensity),
  why: z.string().trim().max(CHAT_MOOD.noteChars),
  /** 什么时候定下的（ISO）：按真实时间消。 */
  at: z.string(),
})

export type ChatMoodState = z.infer<typeof ChatMoodStateSchema>

/** 模型写长了就截，⛔ 因此丢掉整个判断。 */
function clipped(max: number) {
  return z
    .string()
    .catch('')
    .transform((text) => text.trim().slice(0, max))
}

/** 回之前想的那一步（方案 B 切片 4 升级为轻认知前哨）：意图态 + 语义重写词 + 心情 + 立场 + 回不回。 */
export const ChatPlanSchema = z.object({
  intent: AssistantTurnIntentSchema.catch('chat'),
  memoryQuery: clipped(CHAT_MOOD.queryChars),
  mood: clipped(CHAT_MOOD.moodChars).pipe(z.string().min(1)),
  intensity: z.coerce
    .number()
    .catch(0)
    .transform((value) =>
      Math.min(CHAT_MOOD.maxIntensity, Math.max(0, Math.round(value))),
    ),
  why: clipped(CHAT_MOOD.noteChars),
  stance: clipped(CHAT_MOOD.noteChars),
  reply: z.enum(CHAT_REPLY_MODES).catch('full'),
})

export type ChatPlan = z.infer<typeof ChatPlanSchema>

/** 首页无角色时的轻量前哨输出：只判意图态与记忆重写词，无情绪与已读不回。 */
export const HomeTriageSchema = z.object({
  intent: AssistantTurnIntentSchema.catch('chat'),
  memoryQuery: clipped(CHAT_MOOD.queryChars),
})

export type HomeTriage = z.infer<typeof HomeTriageSchema>
