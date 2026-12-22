import type {
  AssistantModelMessage,
  FilePart,
  ImagePart,
  ModelMessage,
  TextPart,
  ToolContent,
  UserContent,
} from 'ai'

import { ASSISTANT_V3_CLIP_LIMITS } from '@/constants/assistant-v3'
import { ASSISTANT_NEXT_LIMITS } from '@/features/assistant/constants'
import { skillBlocksIn } from '@/features/assistant/skills'
import type { V3ClipView } from '@/features/assistant/services/assistant-v3-watch.service'
import type {
  AssistantV3ClipRef,
  AssistantV3PictureRef,
} from '@/types/assistant-v3'
import { withoutStageDirections, withoutThoughtMarkup } from '@/lib/chat-voice'

/**
 * 发给模型的那一串消息怎么拼、怎么存（纯函数，循环与测试共用）。
 *
 * ⭐ 图：存的时候只存地址（`image` 是网址字符串），发之前现下字节换进去；一轮里留在眼前的图
 *   超过 `maxPicturesInContext` 时，最早的那几张换成一行字（「看过的图 X，要再看就 look」）。
 *   ⛔ 不再像 v3 那样「看完一步就撤」—— 模型后面还要拿它比对。
 */

export interface PictureBytes {
  readonly data: Uint8Array
  readonly mediaType: string
}

export type PictureLoader = (url: string) => Promise<PictureBytes | null>

export type ClipLoader = (ref: AssistantV3ClipRef) => Promise<V3ClipView>

/** 存进 `NextTurnState` 时的视频占位类型：只存地址，发给模型前再现水合成原生视频或抽帧。 */
export const CLIP_PLACEHOLDER_MIME = 'application/x-antei-clip'

/** 一张图在消息里的样子：先一行称呼，再图本身（存的时候 `image` 是地址）。 */
export function pictureParts(
  pictures: readonly AssistantV3PictureRef[],
): (TextPart | ImagePart)[] {
  return pictures.flatMap((picture) => [
    { type: 'text' as const, text: `[picture: ${picture.label}]` },
    { type: 'image' as const, image: picture.url },
  ])
}

/** 一段片子在消息里的样子：先一行称呼，再片子占位（存的时候 `data` 是地址，发前现水合）。 */
export function clipParts(
  clips: readonly AssistantV3ClipRef[],
): (TextPart | FilePart)[] {
  return clips.flatMap((clip) => [
    { type: 'text' as const, text: `[clip: ${clip.label}]` },
    {
      type: 'file' as const,
      data: clip.url,
      mediaType: CLIP_PLACEHOLDER_MIME,
    },
  ])
}

export function openingUserMessage(
  bench: string,
  pictures: readonly AssistantV3PictureRef[],
  clips: readonly AssistantV3ClipRef[] = [],
): ModelMessage {
  if (pictures.length === 0 && clips.length === 0)
    return { role: 'user', content: bench }
  return {
    role: 'user',
    content: [
      { type: 'text', text: bench },
      ...(pictures.length > 0
        ? [
            {
              type: 'text' as const,
              text: 'PICTURES ATTACHED TO THIS MESSAGE (they stay in front of you all turn):',
            },
            ...pictureParts(pictures),
          ]
        : []),
      ...(clips.length > 0
        ? [
            {
              type: 'text' as const,
              text: 'CLIPS ATTACHED TO THIS MESSAGE (they stay in front of you all turn):',
            },
            ...clipParts(clips),
          ]
        : []),
    ],
  }
}

export function lookedPicturesMessage(
  pictures: readonly AssistantV3PictureRef[],
  clips: readonly AssistantV3ClipRef[] = [],
): ModelMessage {
  return {
    role: 'user',
    content: [
      ...(pictures.length > 0
        ? [
            { type: 'text' as const, text: 'PICTURES FROM YOUR look:' },
            ...pictureParts(pictures),
          ]
        : []),
      ...(clips.length > 0
        ? [
            { type: 'text' as const, text: 'CLIPS FROM YOUR look:' },
            ...clipParts(clips),
          ]
        : []),
    ],
  }
}

function isStoredPicture(part: unknown): part is ImagePart & { image: string } {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: unknown }).type === 'image' &&
    typeof (part as { image?: unknown }).image === 'string'
  )
}

function isStoredClip(part: unknown): part is FilePart & { data: string } {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: unknown }).type === 'file' &&
    (part as { mediaType?: unknown }).mediaType === CLIP_PLACEHOLDER_MIME &&
    typeof (part as { data?: unknown }).data === 'string'
  )
}

export function unloadedClipText(label: string, note?: string): string {
  const which = label ? `「${label}」` : 'this clip'
  const reason = note ? ` (${note})` : ''
  return `(${which} did NOT load${reason} — you have not seen or heard it. Do not describe its visuals, motion or audio from its name or prompt; tell the creator plainly it did not load on our side.)`
}

/**
 * 图没下载下来时放在原位的那行字。⭐ 写死「你没看到」：只写「could not be loaded」时，模型
 * 常照着图名或前文把画风、画师串、外观编出来（评测 r-eval-fabrication 11-02 的主要一类编造）。
 * ⛔ 不叫创作者「再 @ 一次」（owner 11-17）：样图、LoRA 封面、她的库和最近出的图都是助手自己开的，
 *   下不来是我们这边下载的事，她 @ 了走的还是同一条下载路。
 */
export function unloadedPictureText(label: string): string {
  const which = label ? `「${label}」` : 'this picture'
  return `(${which} did NOT load — you have not seen it. Do not describe it or guess its look, style, artists or tags from its name; tell the creator plainly it would not load on our side. Do not ask them to @ or attach it: you open their pictures, LoRAs, tags and library yourself, so attaching it changes nothing.)`
}

/**
 * 留在眼前的图：超过 `max` 张就把最早的那几张换成一行字。
 * ⭐ 按块换（11-10）：一次换掉最早的 `chunk` 张的整数倍，之后每攒满 `chunk` 张新图才再换一块。
 *   原来是「永远留最后 `max` 张」，每多一张新图那条线就往后挪一张，前面那条消息跟着变，每一步都把
 *   缓存前缀打断；现在块与块之间前缀不动，眼前始终留 `max - chunk + 1` 到 `max` 张。
 */
export async function hydratePictures(
  messages: readonly ModelMessage[],
  load: PictureLoader,
  max: number = ASSISTANT_NEXT_LIMITS.maxPicturesInContext,
  chunk: number = ASSISTANT_NEXT_LIMITS.pictureClearChunk,
  options?: {
    readonly loadClip?: ClipLoader
    readonly maxClips?: number
  },
): Promise<ModelMessage[]> {
  const total = messages.reduce(
    (count, message) =>
      count +
      (message.role === 'user' && Array.isArray(message.content)
        ? message.content.filter(isStoredPicture).length
        : 0),
    0,
  )
  const totalClips = messages.reduce(
    (count, message) =>
      count +
      (message.role === 'user' && Array.isArray(message.content)
        ? message.content.filter(isStoredClip).length
        : 0),
    0,
  )
  const step = Math.max(1, Math.min(chunk, max))
  const dropped =
    total <= max ? 0 : (Math.floor((total - max - 1) / step) + 1) * step
  const maxClips = options?.maxClips ?? ASSISTANT_V3_CLIP_LIMITS.maxClips
  const droppedClips = Math.max(0, totalClips - maxClips)
  let seen = 0
  let seenClips = 0
  const out: ModelMessage[] = []
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      out.push(message)
      continue
    }
    const content: Exclude<UserContent, string> = []
    /** 图 / 片前面那行称呼（`[picture: …]` / `[clip: …]`）：没加载出来或抽帧标时间戳时用。 */
    let label = ''
    let clipLabel = ''
    for (const part of message.content) {
      if (isStoredClip(part)) {
        const kept = seenClips >= droppedClips
        seenClips += 1
        if (!kept) {
          content.push({
            type: 'text',
            text: '(an earlier clip — no longer in front of you; look again if you need it)',
          })
          continue
        }
        if (!options?.loadClip) {
          content.push({
            type: 'text',
            text: unloadedClipText(clipLabel),
          })
          continue
        }
        const view = await options.loadClip({
          url: part.data,
          label: clipLabel || 'clip',
        })
        if (view.kind === 'video') {
          content.push({
            type: 'file',
            data: new Uint8Array(view.clip.data),
            mediaType: view.clip.mediaType,
          })
        } else if (view.kind === 'frames') {
          for (const frame of view.frames) {
            const stamp = `${Number(frame.timestampSeconds.toFixed(1))} s`
            content.push(
              {
                type: 'text',
                text: `[clip: ${clipLabel || 'clip'} · ${stamp}]`,
              },
              {
                type: 'image',
                image: new Uint8Array(frame.picture.data),
                mediaType: frame.picture.mediaType,
              },
            )
          }
        } else {
          content.push({
            type: 'text',
            text: unloadedClipText(clipLabel, view.note),
          })
        }
        continue
      }
      if (!isStoredPicture(part)) {
        if (part.type === 'text') {
          label = part.text.match(/^\[picture: (.+)\]$/)?.[1] ?? ''
          clipLabel = part.text.match(/^\[clip: (.+)\]$/)?.[1] ?? ''
        }
        content.push(part)
        continue
      }
      const kept = seen >= dropped
      seen += 1
      if (!kept) {
        content.push({
          type: 'text',
          text: '(an earlier picture — no longer in front of you; look again if you need it)',
        })
        continue
      }
      const bytes = await load(part.image)
      content.push(
        bytes
          ? { type: 'image', image: bytes.data, mediaType: bytes.mediaType }
          : { type: 'text', text: unloadedPictureText(label) },
      )
    }
    out.push({ ...message, content })
  }
  return out
}

function isProviderExecuted(part: unknown): boolean {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { providerExecuted?: unknown }).providerExecuted === true
  )
}

type AssistantPart = Exclude<AssistantModelMessage['content'], string>[number]

/** Claude 联网时自己跑的整理代码可能「由某个调用发起」（`caller.toolId`），那一条没了它也得走。 */
function callerIdOf(part: AssistantPart): string | undefined {
  if (!('providerOptions' in part)) return undefined
  const caller = (
    part.providerOptions?.anthropic as
      | { caller?: { toolId?: unknown } }
      | undefined
  )?.caller
  return typeof caller?.toolId === 'string' ? caller.toolId : undefined
}

/**
 * 厂商自己跑的调用（联网、读网页、Claude 联网时的整理代码）和它的结果必须在同一条回复里成对出现，
 * 否则 Claude 整轮 400（`code_execution` tool use … without a corresponding result，10-27 线上 2 次）。
 * SDK 认不出的结果形状会被它丢掉、只留下调用，所以发之前把落单的那一半拿掉；`drop` 给了就连成对的
 * 一起拿掉（被拒后的兜底）。被拿掉的调用发起的东西一并拿掉。没变就原样返回同一个数组。
 */
export function pairProviderToolParts(
  messages: readonly ModelMessage[],
  { drop = false }: { drop?: boolean } = {},
): ModelMessage[] {
  let changed = false
  const out = messages.flatMap((message): ModelMessage[] => {
    if (message.role !== 'assistant' || typeof message.content === 'string')
      return [message]
    const calls = new Set<string>()
    const results = new Set<string>()
    for (const part of message.content) {
      if (part.type === 'tool-call' && isProviderExecuted(part))
        calls.add(part.toolCallId)
      if (part.type === 'tool-result') results.add(part.toolCallId)
    }
    if (calls.size === 0 && results.size === 0) return [message]
    const gone = new Set<string>()
    for (const id of calls) if (drop || !results.has(id)) gone.add(id)
    for (const id of results) if (drop || !calls.has(id)) gone.add(id)
    if (gone.size === 0) return [message]
    // 被拿掉的调用发起的调用也要拿掉；一层层传下去。
    let grew = true
    while (grew) {
      grew = false
      for (const part of message.content) {
        const caller = callerIdOf(part)
        if (
          (part.type === 'tool-call' || part.type === 'tool-result') &&
          caller &&
          gone.has(caller) &&
          !gone.has(part.toolCallId)
        ) {
          gone.add(part.toolCallId)
          grew = true
        }
      }
    }
    const content = message.content.filter(
      (part) =>
        !(
          (part.type === 'tool-call' || part.type === 'tool-result') &&
          gone.has(part.toolCallId)
        ),
    )
    changed = true
    return content.length > 0 ? [{ ...message, content }] : []
  })
  return changed ? out : (messages as ModelMessage[])
}

/** 厂商说某个调用没有对应结果（或反过来）：只认这一类 400，别的照旧。 */
export function isUnpairedToolError(message: string): boolean {
  return /tool[ _]use.*without a corresponding|tool_result.*without a corresponding|unexpected .*tool_use_id/i.test(
    message,
  )
}

/**
 * 换成保守接法（`NextModel.fallback`）时：前面几步里只有原接法才认得的东西（思考块与签名、
 * 厂商自己跑的联网调用与结果）拿掉，只留说的话与我们的工具调用 / 结果。
 */
export function stripForFallback(
  messages: readonly ModelMessage[],
): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role !== 'assistant' || typeof message.content === 'string')
      return [message]
    const content = message.content.filter(
      (part) => part.type !== 'reasoning' && !isProviderExecuted(part),
    )
    if (content.length === 0) return []
    const stripped: AssistantModelMessage = {
      role: 'assistant',
      content: content.map((part) =>
        'providerOptions' in part
          ? { ...part, providerOptions: undefined }
          : part,
      ),
    }
    return [stripped]
  })
}

export interface HistoryLine {
  readonly role: 'user' | 'assistant'
  readonly content: string
}

/**
 * 之前几轮的对白（只有说的话）。取哪几轮由 `planAssistantV3History` 开窗（第 6 步：按块滑、滑出去的写成
 * 摘要），这里只把那一段排成消息。⚠ 开头那条必须是创作者说的（几家都要求先 user 后 assistant）。
 * ⭐ 她先开的口（聊天里卡上的开场白，酒馆 first_mes）：那几句排在 `CHAT_START_LINE` 后面照留 ——
 *   这串对话只有真从头开始时开头才会是助手行（客户端截历史、开窗都从创作者那句起）。
 */
export const CHAT_START_LINE = '[Start of the chat]'

export function historyMessages(lines: readonly HistoryLine[]): ModelMessage[] {
  // 她以前漏出来的动作（`*光翼暗了一点*`）不进历史：留着下一轮会照着学（owner 10-30）。
  // 旧消息里手写的 `<thought>`（11-17 前）也不进：留着它会照着接着写，想法改用原生思考摘要。
  // ⚠ 先洗再判空：只剩想法的那条洗完是空的，空消息厂商会拒收。
  const kept = lines
    .map((line) =>
      line.role === 'assistant'
        ? {
            role: line.role,
            content: withoutStageDirections(
              line.content.includes('thought>')
                ? withoutThoughtMarkup(line.content).trimStart()
                : line.content,
            ),
          }
        : line,
    )
    .filter((line) => line.content.trim())
  if (kept.length === 0) return []
  const lead: HistoryLine[] =
    kept[0]!.role === 'assistant'
      ? [{ role: 'user', content: CHAT_START_LINE }]
      : []
  return [...lead, ...kept].map((line) => ({
    role: line.role,
    content: line.content,
  }))
}

/** 读过的技能全文原样留下（第 7a 步「读过的这一轮一直在」），其余换成一行。 */
const CLEARED = '(cleared to save room;'

function clearedNote(value: string): string {
  if (value.startsWith(CLEARED)) return value
  const head = value.replace(/\s+/g, ' ').trim().slice(0, 120)
  const note = `${CLEARED} it began: "${head}…". Call the same tool again if you need it.)`
  const skills = skillBlocksIn(value)
  return skills.length ? `${note}\n\n${skills.join('\n\n')}` : note
}

/**
 * 清旧工具结果（第 6 步「先清、不花钱」）：一轮里还在原样的工具结果加起来超过 `clearToolResultsChars`
 * 字时，最近 `keepToolSteps` 步之前、长于 `clearableResultChars` 的那些换成一行。能重新查到的才清
 * （查、看、改的回话），模型自己的话、思考、联网结果原样不动；看过的旧图由 `hydratePictures` 管。
 * 没超就原样返回同一个数组。
 */
export function clearOldToolResults(
  messages: ModelMessage[],
  limits: {
    readonly clearToolResultsChars: number
    readonly keepToolSteps: number
    readonly clearableResultChars: number
  } = ASSISTANT_NEXT_LIMITS,
): ModelMessage[] {
  let chars = 0
  const toolSteps: number[] = []
  messages.forEach((message, index) => {
    if (message.role !== 'tool') return
    toolSteps.push(index)
    for (const part of message.content)
      if (part.type === 'tool-result' && part.output.type === 'text')
        chars += part.output.value.length
  })
  if (
    chars <= limits.clearToolResultsChars ||
    toolSteps.length <= limits.keepToolSteps
  )
    return messages
  const keepFrom = toolSteps[toolSteps.length - limits.keepToolSteps]!
  return messages.map((message, index): ModelMessage => {
    if (message.role !== 'tool' || index >= keepFrom) return message
    const content: ToolContent = message.content.map((part) =>
      part.type === 'tool-result' &&
      part.output.type === 'text' &&
      part.output.value.length > limits.clearableResultChars
        ? {
            ...part,
            output: {
              type: 'text' as const,
              value: clearedNote(part.output.value),
            },
          }
        : part,
    )
    return { ...message, content }
  })
}
