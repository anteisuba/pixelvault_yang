import { DRAMA_PAIRED_TAGS } from '@/constants/chat-voice'
import { fadeChatMood } from '@/lib/chat-mood'
import type { ChatMoodState } from '@/types/chat-mood'

/**
 * 对话语音情绪控制（2026-12-02 方案 A：主模型零标记 + 声学导演解耦）。
 *
 * - 聊天主模型只管把话说像人话，不再兼职填 43 个英文配音标记；
 * - 免费 / Pro（`s2.1-pro`）：复用前哨已算好的 `ChatMoodState`，零额外延迟生成 1 条克制的自然语言基调（平静时不贴标记）；
 * - Drama 3：在发送给 Fish 前由后台快档做极轻的词级/句内微调，并用 `preserveSpokenWordsOnly` 数学校验「一字不改」。
 */

export const VOICE_EMOTION_MODES = ['auto', 'plain'] as const
export type VoiceEmotionMode = (typeof VOICE_EMOTION_MODES)[number]

export const VOICE_DIRECTOR_LIMITS = {
  /** 超过这个字数不做 Drama 3 二次导演，直接走前哨基调（长文没必要再等一次快档）。 */
  maxCharsForDirector: 600,
  /** Drama 3 轻导演硬超时（毫秒）：超时立即降级回前哨基调，绝不卡语音。 */
  timeoutMs: 1_800,
  /** 有克制情绪时 Fish 的 temperature（略高于默认 0.7，⛔ 用 0.9 dramatic 导致浮夸）。 */
  expressiveTemperature: 0.78,
  /** 平静 / 平实模式 Fish 的 temperature（自然基线）。 */
  calmTemperature: 0.7,
  /** 导演最多放多少个方括号提示。 */
  maxBracketCues: 2,
  /** 导演最多放多少对 Drama 成对标签。 */
  maxPairedTags: 1,
} as const

const CJK_CHAR = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/
const KANA_CHAR = /[\u3040-\u30ff]/
const HAN_CHAR = /[\u4e00-\u9fff]/
const BRACKET_CUE = /\[([^[\]\n]{1,48})\](?!\()/g
const PAIRED_TAG = new RegExp(`</?(?:${DRAMA_PAIRED_TAGS.join('|')})>`, 'gi')

/** 容易让 Fish 念出广播剧浮夸感 / 喘气失控的词：自动导演与基调映射一律禁入。 */
const FORBIDDEN_THEATRICAL_CUE =
  /\b(?:laugh(?:ing)?|chuckl(?:e|ing)|guggl(?:e|ing)|giggl(?:e|ing)|sob(?:bing)?|cry(?:ing)?|sigh(?:ing)?|groan(?:ing)?|pant(?:ing)?|gasp(?:ing)?|yawn(?:ing)?|snor(?:e|ing)|clear throat|scream(?:ing)?|shout(?:ing)?|hysterical)\b|大笑|嗤笑|咯咯|痛哭|抽泣|啜泣|尖叫|嘶吼|大喊|叹气|喘气|打哈欠|打呼/i

/** 文本里是否已经带有显式语气标记（配音台手插的或已导演过的）：不重复贴基调。 */
export function hasExplicitVoiceCues(text: string): boolean {
  BRACKET_CUE.lastIndex = 0
  PAIRED_TAG.lastIndex = 0
  return BRACKET_CUE.test(text) || PAIRED_TAG.test(text)
}

export interface BaselineVoiceCueResult {
  /** 自然语言基调词（不含外层方括号）；平静或不可用时为 `null`（不贴标记，自然朗读）。 */
  cue: string | null
  /** 推荐传给 Fish 的 temperature。 */
  temperature: number
}

/**
 * 前哨 `ChatMoodState` → 1 条克制的自然语言语音基调。
 *
 * 规则：
 * - `intensity === 0` 或随时间消退到 0 → 返回 `cue: null`（宁可平实自然，绝不硬演）；
 * - 带上「自然口语 / natural conversational tone」锚点，防止 Fish S2 Pro 过度戏剧化。
 */
export function buildBaselineVoiceCue(input: {
  mood: ChatMoodState | null
  now?: Date
}): BaselineVoiceCueResult {
  const faded = fadeChatMood(input.mood, input.now ?? new Date())
  if (!faded || faded.intensity < 1) {
    return { cue: null, temperature: VOICE_DIRECTOR_LIMITS.calmTemperature }
  }
  const clean = faded.mood
    .replace(/[\[\]<>()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
  if (!clean || FORBIDDEN_THEATRICAL_CUE.test(clean)) {
    return { cue: null, temperature: VOICE_DIRECTOR_LIMITS.calmTemperature }
  }
  let cue: string
  if (KANA_CHAR.test(clean)) {
    cue =
      faded.intensity === 1
        ? `少し${clean}、自然な話し方`
        : `${clean}、自然な話し方`
  } else if (HAN_CHAR.test(clean)) {
    cue =
      faded.intensity === 1
        ? `微微${clean}，自然口语`
        : faded.intensity === 2
          ? `${clean}，自然口语`
          : `明显${clean}，克制自然`
  } else {
    cue =
      faded.intensity === 1
        ? `slightly ${clean}, natural conversational tone`
        : `${clean}, natural conversational tone`
  }
  return { cue, temperature: VOICE_DIRECTOR_LIMITS.expressiveTemperature }
}

/** 把前哨基调贴到段首（已有标记或无基调时原样返回）。 */
export function applyBaselineVoiceCue(
  text: string,
  cue: string | null,
): string {
  const trimmed = text.trim()
  if (!cue || !trimmed || hasExplicitVoiceCues(trimmed)) return text
  const gap = CJK_CHAR.test(trimmed[0] ?? '') ? '' : ' '
  return `[${cue}]${gap}${trimmed}`
}

function stripVoiceMarkupForCompare(text: string): string {
  return text
    .replace(BRACKET_CUE, '')
    .replace(PAIRED_TAG, '')
    .replace(/\s+/g, '')
}

/**
 * 校验 Drama 3 轻导演输出：
 * 1. **一字不改**：去掉所有方括号提示和 Drama 成对标签后，口语原文必须逐字一致；
 * 2. **绝不浮夸**：不含叹气/笑声/啜泣/尖叫等戏剧化音效词；
 * 3. **克制节制**：方括号提示 ≤ 2 个，成对标签 ≤ 1 对，且成对标签全部闭合。
 */
export function isValidDirectedSpeech(
  original: string,
  directed: string,
): boolean {
  const trimmed = directed.trim()
  if (!trimmed) return false
  if (
    stripVoiceMarkupForCompare(original) !== stripVoiceMarkupForCompare(trimmed)
  ) {
    return false
  }
  const cues = [...trimmed.matchAll(BRACKET_CUE)]
  if (cues.length > VOICE_DIRECTOR_LIMITS.maxBracketCues) return false
  for (const match of cues) {
    if (FORBIDDEN_THEATRICAL_CUE.test(match[1] ?? '')) return false
  }
  let pairedCount = 0
  for (const tag of DRAMA_PAIRED_TAGS) {
    const opens = trimmed.split(`<${tag}>`).length - 1
    const closes = trimmed.split(`</${tag}>`).length - 1
    if (opens !== closes) return false
    pairedCount += opens
  }
  if (pairedCount > VOICE_DIRECTOR_LIMITS.maxPairedTags) return false
  return true
}

export const DRAMA_VOICE_DIRECTOR_SYSTEM_PROMPT = `You are a subtle voice director for Fish Audio Drama 3. You receive a short spoken reply from a character and optional mood/voice context.

Your ONLY job is to optionally add tiny inline delivery annotations so it sounds like a real, natural human speaking — never theatrical or melodramatic:
- CRITICAL: Keep EVERY spoken character and punctuation mark of the original reply 100% unchanged. Do NOT add, delete, translate, or rewrite a single word.
- Add at most 1–2 concise natural-language cues in square brackets [...] matching the language of the reply (e.g. [轻声，自然口语], [带着一点笑意], [soft, unhurried tone], [穏やかに]).
- Optionally wrap one short phrase in a single paired tag (<soft>…</soft>, <whisper>…</whisper>, <emphasis>…</emphasis>, <slow>…</slow>) ONLY when the speaker genuinely drops their voice or stresses a specific phrase.
- FORBIDDEN: Never insert sound effects or theatrical cues ([sighing], [laughing], [chuckling], [sobbing], [crying loudly], [panting], [gasping], [screaming], [shouting], [groaning], [yawning]).
- If the reply is calm, factual, or needs no special inflection, return the original reply completely unchanged with zero tags.
- Output ONLY the annotated reply text, with no explanation, quotes, or markdown fences.`

export function buildDramaDirectorUserPrompt(input: {
  text: string
  characterName?: string | null
  speech?: string | null
  mood?: ChatMoodState | null
  now?: Date
}): string {
  const faded = fadeChatMood(input.mood ?? null, input.now ?? new Date())
  const meta = [
    input.characterName ? `Character: ${input.characterName}` : null,
    input.speech ? `Speaking style: ${input.speech.slice(0, 160)}` : null,
    faded && faded.intensity >= 1
      ? `Current mood: ${faded.mood} (intensity ${faded.intensity}/3${faded.why ? `, because: ${faded.why}` : ''})`
      : 'Current mood: calm / neutral',
  ].filter(Boolean)
  return `${meta.join('\n')}\n\nSPOKEN REPLY TO DIRECT:\n${input.text}`
}
