import 'server-only'

import { db } from '@/lib/db'
import { ApiRequestError } from '@/lib/errors'
import {
  AUDIO_KIND,
  TTS_SPEED_RANGE,
  type AudioKind,
} from '@/constants/audio-options'
import {
  SPEAK_SOURCE,
  VOICE_BENCH,
  type SpeakSource,
} from '@/constants/studio-operator-voice'
import { AI_MODELS, getAvailableAudioModels } from '@/constants/models'
import { resolveAudioKind } from '@/constants/models/audio'
import { characterCoverUrl } from '@/lib/card-bus'
import { readChatMood } from '@/lib/chat-mood'
import { spokenVoiceText, withoutThoughtMarkup } from '@/lib/chat-voice'
import type { VoiceEmotionMode } from '@/lib/voice-direction'
import {
  CHARACTER_LOOKS_INCLUDE,
  mapCharacterLookRow,
} from '@/features/cards/server'
import { submitAudioGeneration } from '@/services/generate-audio.service'
import { ensureUser } from '@/services/user.service'
import { directAssistantReplySpeech } from '@/services/voice-direction.service'
import type {
  AssistantSpeakRequest,
  AssistantSpeakResponseData,
} from '@/types/assistant-speak'
import type { VoiceBenchData } from '@/types/voice-bench'

/**
 * 用一副音色卡念一段话（对话里 🔊 念回复，②c-2）。
 * 生成本身走 `submitAudioGeneration`（和音频工作台同一条链路），这里只管「谁的嗓子、念什么」。
 */

/** 没选过型号时挑目录里第一个可用的（顶栏显示的也是它）。 */
export function resolveAudioModelId(kind: AudioKind): string {
  const model = getAvailableAudioModels().find(
    (candidate) => resolveAudioKind(candidate) === kind,
  )
  if (!model) {
    throw new ApiRequestError(
      'AUDIO_MODEL_UNAVAILABLE',
      503,
      'errors.assistantVoice.modelUnavailable',
      `No available audio model for ${kind}`,
    )
  }
  return model.id
}

/** 只有 http(s) 的封面能进 `coverImageUrl`——那个字段是 `.url()` 校验的。 */
function toCoverUrl(cover: string | null | undefined): string | undefined {
  if (!cover) return undefined
  return /^https?:\/\//i.test(cover) ? cover : undefined
}

function readCharacterSpeech(persona: unknown): string | null {
  if (!persona || typeof persona !== 'object') return null
  const speech = (persona as Record<string, unknown>).speech
  return typeof speech === 'string' && speech.trim() ? speech.trim() : null
}

/**
 * 派一段话去念，返回 jobId。
 *
 * ⚠ `voiceId` 是**实时**从 VoiceCard 查的：快照里存的名字 / 封面漂了无所谓，voiceId 漂了会发错声音。
 */
export async function speakWithVoiceCard(params: {
  clerkId: string
  userId: string
  voiceCardId: string
  text: string
  /** 不给 = 目录里第一个可用的。 */
  modelId?: string
  /** 语速（Fish `prosody.speed`）；不给 = 不传，Fish 按 1.0 念。 */
  speed?: number
  /** 谁要念的 → `snapshot.speakSource`（素材库默认视图挡掉助手念的回复）。 */
  speakSource: SpeakSource
  /** 对话念回复的情绪模式（`auto` 走前哨基调 / Drama 3 轻导演，`plain` 纯平实）。 */
  emotionMode?: VoiceEmotionMode
  /** 明确知道是哪张角色卡在说话时传进来，避免同嗓子多角色读错心情。 */
  characterCardId?: string | null
  /** 提交去重给的任务 id（`submitOnce`）。 */
  jobId?: string
}): Promise<string> {
  const {
    clerkId,
    userId,
    voiceCardId,
    modelId,
    speed,
    speakSource,
    emotionMode,
    characterCardId,
  } = params
  // 「我的想法」`<thought>…</thought>` 只给想法栏看：服务端只截开头那一段，写在别处的会漏进正文 ——
  // 送 TTS 之前整段拿掉（11-17），⛔ 念出来、⛔ 存进素材库的字里。语气标记 `[xxx]` 照留照发。
  const text = withoutThoughtMarkup(params.text).trim()
  if (!text) {
    throw new ApiRequestError(
      'ASSISTANT_VOICE_NOTHING_TO_SAY',
      400,
      'errors.assistantVoice.nothingToSay',
      'Nothing to read aloud',
    )
  }
  const [card, character] = await Promise.all([
    db.voiceCard.findFirst({
      where: { id: voiceCardId, userId, isDeleted: false },
      select: { voiceId: true, name: true, coverImage: true },
    }),
    // 头像与情绪规则：优先按当前角色卡读，其次按嗓子归属取最近改过的那位。
    db.characterCard.findFirst({
      where: characterCardId
        ? { id: characterCardId, userId, isDeleted: false }
        : { userId, voiceCardId, isDeleted: false },
      orderBy: { updatedAt: 'desc' },
      select: {
        name: true,
        extensions: true,
        persona: true,
        ...CHARACTER_LOOKS_INCLUDE,
      },
    }),
  ])
  if (!card?.voiceId) {
    throw new ApiRequestError(
      'VOICE_CARD_UNAVAILABLE',
      400,
      'errors.assistantVoice.voiceCardUnavailable',
      'That voice is no longer available',
    )
  }

  // 选过就用它，没选过退回目录里第一个可用的。
  const resolvedModelId = modelId ?? resolveAudioModelId(AUDIO_KIND.SPEECH)
  const cleanedPrompt = spokenVoiceText(
    text,
    resolvedModelId === AI_MODELS.FISH_AUDIO_DRAMA_3,
  )
  // 只有对话念回复才走自动情绪导演；配音台（voice_bench）完全尊重用户手插的 `[标记]`。
  const directed =
    speakSource === SPEAK_SOURCE.ASSISTANT_REPLY
      ? await directAssistantReplySpeech({
          userId,
          text: cleanedPrompt,
          modelId: resolvedModelId,
          mood: readChatMood(character?.extensions),
          characterName: character?.name ?? null,
          speech: readCharacterSpeech(character?.persona),
          ...(emotionMode ? { emotionMode } : {}),
        })
      : { text: cleanedPrompt, temperature: undefined }

  const { jobId } = await submitAudioGeneration(
    clerkId,
    {
      prompt: directed.text,
      modelId: resolvedModelId,
      ...(speed !== undefined ? { speed } : {}),
      ...(directed.temperature !== undefined
        ? { temperature: directed.temperature }
        : {}),
      voiceId: card.voiceId,
      // 素材库靠这两个把音频卡画成「头像 + 名字」。
      voiceName: character?.name ?? card.name,
      coverImageUrl:
        toCoverUrl(
          character &&
            characterCoverUrl({
              looks: character.looks.map(mapCharacterLookRow),
            }),
        ) ?? toCoverUrl(card.coverImage),
    },
    { speakSource, jobId: params.jobId },
  )
  return jobId
}

/** 设置里那位角色及其绑的音色卡；默认助手 / 角色已删 / 没绑 = null。 */
async function boundPersonaVoice(userId: string): Promise<{
  characterCardId: string
  voiceCardId: string
} | null> {
  const persona = await db.assistantPersona.findUnique({
    where: { userId },
    select: {
      characterCard: {
        select: { id: true, voiceCardId: true, isDeleted: true },
      },
    },
  })
  const card = persona?.characterCard
  return card && !card.isDeleted && card.voiceCardId
    ? { characterCardId: card.id, voiceCardId: card.voiceCardId }
    : null
}

/**
 * 用设置里那位角色绑的嗓子念（对话里 🔊 念回复 ②c-2 / 配音台念台词 ③）。
 * 语气是台词里的 `[标记]`（配音台「语气」菜单插的，句首句中都行），素材库里那条的字也带着它——配音台靠它显示、重录照念。
 * 默认助手 / 角色没绑嗓子 = 念不了（界面上先让人挑一副）。
 */
export async function speakAsPersona(
  clerkId: string,
  request: AssistantSpeakRequest,
  submitJobId?: string,
): Promise<AssistantSpeakResponseData> {
  const user = await ensureUser(clerkId)
  // 配音台的临时音色：直接用那副（归属在 `speakWithVoiceCard` 里按 userId 查，查不到 = 不可用）。
  const bound = request.voiceCardId ? null : await boundPersonaVoice(user.id)
  const voiceCardId = request.voiceCardId ?? bound?.voiceCardId ?? null
  if (!voiceCardId) {
    throw new ApiRequestError(
      'ASSISTANT_VOICE_UNBOUND',
      400,
      'errors.assistantVoice.unbound',
      'This persona has no voice yet',
    )
  }
  const jobId = await speakWithVoiceCard({
    clerkId,
    userId: user.id,
    voiceCardId,
    characterCardId: bound?.characterCardId ?? null,
    jobId: submitJobId,
    text: request.text,
    ...(request.modelId ? { modelId: request.modelId } : {}),
    // 不给 / 不认识 = 配音台（用户作品）：保守，宁可在素材库多显示一条。
    speakSource: request.source ?? SPEAK_SOURCE.VOICE_BENCH,
    ...(request.emotionMode ? { emotionMode: request.emotionMode } : {}),
    // 1.0 = 默认念法：不传，和没有语速控件时一模一样。
    ...(request.speed !== undefined && request.speed !== TTS_SPEED_RANGE.default
      ? { speed: request.speed }
      : {}),
  })
  return { jobId }
}

/**
 * 配音台（③）上的台词：⛔ 另建台词表（用户 10-26）—— 就是素材库里她这副嗓子念过的音频
 * （`snapshot.voiceId` 认嗓子，对话里 🔊 念的也在里面），最近 `VOICE_BENCH.listLimit` 条，旧的在前。
 *
 * `tempVoiceCardId` = 配音台本次的临时音色：台词按那副嗓子读；返回的 `voiceCardId` 照旧是角色绑的那副
 * （台上靠它说「这不是角色绑的那副」）。
 */
export async function listVoiceBenchLines(
  clerkId: string,
  tempVoiceCardId?: string,
): Promise<VoiceBenchData> {
  const user = await ensureUser(clerkId)
  const persona = await db.assistantPersona.findUnique({
    where: { userId: user.id },
    select: {
      characterCard: {
        select: { id: true, voiceCardId: true, isDeleted: true },
      },
    },
  })
  const card =
    persona?.characterCard && !persona.characterCard.isDeleted
      ? persona.characterCard
      : null
  const empty = {
    characterCardId: card?.id ?? null,
    voiceCardId: card?.voiceCardId ?? null,
    lines: [],
  }
  const voiceCardId = tempVoiceCardId ?? empty.voiceCardId
  if (!voiceCardId) return empty
  const voice = await db.voiceCard.findFirst({
    where: { id: voiceCardId, userId: user.id, isDeleted: false },
    select: { voiceId: true },
  })
  if (!voice?.voiceId) return empty

  const rows = await db.generation.findMany({
    where: {
      userId: user.id,
      outputType: 'AUDIO',
      snapshot: { path: ['voiceId'], equals: voice.voiceId },
    },
    orderBy: { createdAt: 'desc' },
    take: VOICE_BENCH.listLimit,
    select: {
      id: true,
      prompt: true,
      url: true,
      duration: true,
      createdAt: true,
    },
  })
  return {
    ...empty,
    lines: rows.reverse().map((row) => ({
      id: row.id,
      text: row.prompt,
      url: row.url,
      duration: row.duration,
      createdAt: row.createdAt.toISOString(),
    })),
  }
}
