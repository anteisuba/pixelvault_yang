import 'server-only'

import {
  assistantAdapterSupportsImage,
  assistantAdapterVideoTier,
} from '@/constants/assistant'
import {
  ASSISTANT_OPERATOR_EVENTS,
  ASSISTANT_OPERATOR_LIMITS,
  ASSISTANT_OPERATOR_REJECT_REASON_IDS,
  ASSISTANT_OPERATOR_STEP_STATUS_IDS,
  ASSISTANT_OPERATOR_TOOL_IDS,
  type AssistantOperatorRejectReason,
} from '@/constants/assistant-operator'
import {
  ASSISTANT_V3_CARDS_EDIT_OP_IDS,
  ASSISTANT_V3_EDIT_OP_IDS,
  ASSISTANT_V3_CARDS_PROFILE_PARTS,
  ASSISTANT_V3_CLIP_LIMITS,
  ASSISTANT_V3_FACE_IDS,
  ASSISTANT_V3_IMAGE_EDIT_OP_IDS,
  ASSISTANT_V3_LORA_EDIT_OP_IDS,
  ASSISTANT_V3_LORA_WRITE_FIELD_IDS,
  ASSISTANT_V3_PRECISE_REFERENCE_PREFIX,
  ASSISTANT_V3_TOOL_IDS,
  ASSISTANT_V3_RESULT_PREFIX,
  ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS,
  ASSISTANT_V3_WEB_IMAGES_SEARCH_KIND,
  ASSISTANT_V3_WEB_VIDEOS_SEARCH_KIND,
} from '@/constants/assistant-v3'
import {
  assistantV3CanvasNodes,
  buildAssistantV3Handles,
} from '@/lib/assistant-v3-board'
import {
  buildAssistantV3CardsHandles,
  renderAssistantV3CardsBoard,
  renderAssistantV3CardsItem,
} from '@/lib/assistant-v3-cards-board'
import { renderAssistantV3ImageBoard } from '@/lib/assistant-v3-image-board'
import {
  buildAssistantV3LoraHandles,
  renderAssistantV3LoraBoard,
} from '@/lib/assistant-v3-lora-board'
import { assistantWorkspaceFromKey } from '@/lib/assistant-workspace'
import { resolveClosestStudioAspectRatio } from '@/lib/studio-remix'
import type { PromptAssistantResponseLanguage } from '@/types'
import type {
  AssistantOperatorEvent,
  AssistantOperatorRequest,
  AssistantOperatorSnapshot,
} from '@/types/assistant-operator'
import type {
  AssistantV3ClipRef,
  AssistantV3PictureRef,
  AssistantV3Transcript,
} from '@/types/assistant-v3'
import type { AssistantWebFind } from '@/types/assistant-web-finds'
import {
  normalizePlanQuestions,
  type PreparedOperatorTurn,
} from '@/features/assistant/services/assistant-operator-turn.service'
import {
  refused,
  runOldTool,
  runWebFind,
} from '@/features/assistant/services/assistant-v3-bench.service'
import {
  executeAssistantV3CardsCall,
  executeAssistantV3CardsMutation,
} from '@/features/assistant/services/assistant-v3-cards.service'
import {
  executeAssistantV3ImageCall,
  executeAssistantV3ImageMutation,
} from '@/features/assistant/services/assistant-v3-image.service'
import {
  executeAssistantV3LoraCall,
  executeAssistantV3LoraMutation,
} from '@/features/assistant/services/assistant-v3-lora.service'
import { createPictureCache } from '@/features/assistant/services/assistant-v3-look.service'
import {
  planSafely,
  TITLE_TEXT,
  type V3Context,
  type V3Outcome,
} from '@/features/assistant/services/assistant-v3-steps.service'
import { createClipCache } from '@/features/assistant/services/assistant-v3-watch.service'
import { executeCall as executeAssistantV3CanvasCall } from '@/features/assistant/services/assistant-v3.service'
import { searchMemoriesStep } from '@/features/assistant/services/assistant-v3-memories.service'
import {
  ASSISTANT_NEXT_EDIT_OP_IDS as OP,
  ASSISTANT_NEXT_FIND_KIND_IDS,
  ASSISTANT_NEXT_FIND_DEFAULT_KINDS,
  ASSISTANT_NEXT_HANDLE_PREFIXES,
  ASSISTANT_NEXT_LIMITS,
  ASSISTANT_NEXT_LORA_PARAM_KEYS,
  ASSISTANT_NEXT_RECIPE_PART_IDS as PART,
  ASSISTANT_NEXT_RECIPE_PARTS,
  type AssistantNextEditOp,
  type AssistantNextFindKind,
  type AssistantNextRecipePart,
} from '@/features/assistant/constants'
import {
  CANVAS_OPS,
  renderCanvasBoard,
  splitCanvasLook,
  toCanvasPiece,
  translateCanvasPieces,
  type CanvasBatch,
} from '@/features/assistant/canvas'
import { isLibraryChange, runLibraryChange } from '@/features/assistant/library'
import { isH3RunnerModel } from '@/constants/models'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import {
  VideoLoraChangeSchema,
  type VideoLoraChange,
  type VideoLoraMount,
} from '@/types/video-lora'
import { changeVideoLoras } from './services/assistant-video-lora.service'
import { readTaggerFor } from '@/features/assistant/tagger'
import {
  imageBenchPriceLine,
  renderImageBenchNow,
} from '@/features/assistant/bench-state'
import {
  isBenchReadbackStep,
  readBackBench,
  toBenchReadbackRequest,
  type BenchReadbackRequest,
} from '@/features/assistant/bench-readback'
import { renderLibraryView } from '@/features/assistant/library-view'
import { renderVoiceBenchView } from '@/features/assistant/voice-bench-view'
import {
  buildBenchScreenSheet,
  buildScreenSheet,
  type BenchScreenPicture,
} from '@/features/assistant/screen.service'
import type { BenchOpening } from '@/features/assistant/open'
import type {
  AskInput,
  EditChange,
  FindInput,
  GenerateInput,
  LookInput,
} from '@/features/assistant/tools'
import {
  findInWorkspace,
  openWorkspaceHandle,
  parseWorkspaceHandle,
  readPictureRecipe,
  type WorkspaceOwner,
  type WorkspacePicture,
} from '@/features/assistant/workspace.service'

/**
 * 工作台那一层：新内核的四个工具 → 台上真正的改动。
 *
 * ── 为什么借 v3 的执行函数 ───────────────────────────────────────
 * 台上每一格怎么改（换模型认名字、规格补齐、LoRA 认句柄、找句换句、确认卡过闸）是面板认的
 * 「线上协议」，v3 与旧执行器已经磨过一遍；新内核只换掉它们**外面**那一圈（工具契约、循环、
 * 上下文、搜索）。所以这里只做翻译：新工具的一条改动 → v3 那一条的入参，交给同一个执行函数。
 * ⚠ 第 8 步删旧内核时，这几个执行函数搬进 `features/assistant/`，⛔ 不是跟着删。
 */

export type BenchFace =
  | typeof ASSISTANT_V3_FACE_IDS.image
  | typeof ASSISTANT_V3_FACE_IDS.lora
  | typeof ASSISTANT_V3_FACE_IDS.video
  | typeof ASSISTANT_V3_FACE_IDS.cards
  | typeof ASSISTANT_V3_FACE_IDS.canvas
  | typeof ASSISTANT_V3_FACE_IDS.home

const BENCH_FACES: readonly string[] = [
  ASSISTANT_V3_FACE_IDS.image,
  ASSISTANT_V3_FACE_IDS.lora,
  ASSISTANT_V3_FACE_IDS.video,
  ASSISTANT_V3_FACE_IDS.cards,
  ASSISTANT_V3_FACE_IDS.canvas,
  ASSISTANT_V3_FACE_IDS.home,
]

/** 每台 `edit` 能用哪几种改法（台上没有的那一格回一句说明，列出这台有的）。 */
const OPS_BY_FACE: Record<BenchFace, readonly AssistantNextEditOp[]> = {
  [ASSISTANT_V3_FACE_IDS.image]: [
    OP.prompt,
    OP.negative,
    OP.model,
    OP.specs,
    OP.count,
    OP.option,
    OP.addReference,
    OP.removeReference,
    OP.importUrl,
    OP.people,
    OP.sceneTexts,
    OP.preciseReferences,
    OP.promptBlocks,
    OP.applyRecipe,
  ],
  [ASSISTANT_V3_FACE_IDS.video]: [
    OP.prompt,
    OP.negative,
    OP.model,
    OP.specs,
    OP.option,
    OP.addReference,
    OP.removeReference,
    OP.importUrl,
    OP.addAudio,
    OP.sound,
    OP.addLora,
    OP.replaceLora,
    OP.loraWeight,
    OP.removeLora,
    OP.applyRecipe,
  ],
  [ASSISTANT_V3_FACE_IDS.lora]: [
    OP.prompt,
    OP.negative,
    OP.model,
    OP.count,
    OP.removeReference,
    OP.addLora,
    OP.loraWeight,
    OP.removeLora,
    OP.loraParam,
    OP.applyRecipe,
  ],
  [ASSISTANT_V3_FACE_IDS.cards]: [OP.proposeProfile, OP.proposeImages],
  [ASSISTANT_V3_FACE_IDS.canvas]: CANVAS_OPS,
  // 首页没有台：只有到哪儿都能用的改库 / 设置 / 记忆那几种（`isLibraryOp`）。
  [ASSISTANT_V3_FACE_IDS.home]: [],
}

/**
 * 首页带着一份小配方时（第 9g 步，owner 10-24）能改的那几格：提示词、模型、比例、张数、参考图
 * （+ 照某张图的配方，套不上的照实说）。负面词、模型专属参数、标签台的人物分栏都在图片台上。
 */
const HOME_DRAFT_OPS: readonly AssistantNextEditOp[] = [
  OP.prompt,
  OP.model,
  OP.specs,
  OP.count,
  OP.addReference,
  OP.removeReference,
  OP.applyRecipe,
]

/**
 * 首页的板子（第 9f 步）：没有台（小配方还没挂上），说清能做什么。⚠ 11-18 起没台唯一做不了的是改表单与出图
 * （`kernel.ts` 的 `benchlessRefusal`）：要台就自己开台、到了同一轮接着做，⛔ 叫创作者「去那个台再说一遍」。
 */
const HOME_BOARD = `HOME — no bench is open: the creator is on the home page. There is no form here to change and nothing to generate. Talk the idea through; find and look work as usual, and library / settings / memory edits work here too. When they want something made or changed that belongs on a bench, open it yourself (image, tags, video, lora or canvas) and carry on there in this same turn. A character's profile and looks are not a bench: change them with edit right here.`

/**
 * 首页那份小配方的开头（第 9g 步）：这份小配方就是台（11-18：有台 = 那台全部工具），下面接图片台那块板子，
 * 只是能改的格子少。
 */
const HOME_DRAFT_BOARD = `HOME — the draft is the bench: the creator is on the home page, and a simple picture is made right here in the conversation. Below is the small draft it is made from (the confirm card shows it as a little form the creator can change). edit ops on the draft: ${HOME_DRAFT_OPS.join(', ')}. Library / settings / memory edits (a character's profile and looks, saved prompts, LoRAs in their library…) work here too. Anything more for the picture (negative prompt, model options, LoRAs, the tag bench's people, video, canvas) belongs on a bigger bench: open it and carry on there.`

/** 方案 B 切片 4：首页纯聊 / 检索且草稿为空时折叠 40 模型草稿表单，消除 L3 噪音，同时保留全部工具权限。 */
const HOME_FOLDED_DRAFT_BOARD = `HOME — conversing with the creator on the home page (the empty picture draft is folded out of the way; if they want a picture made or changed, you still have full tools — call look to inspect the draft, edit it directly, or open a full bench).`

export interface BenchResult {
  readonly output: string
  readonly error: boolean
  /** look 摆到模型眼前的图（地址 + 称呼）；字节由循环现下。 */
  readonly pictures?: readonly AssistantV3PictureRef[]
  /** look 摆到模型眼前的片子（地址 + 称呼）；Gemini 下本体（含声音），别家用浏览器抽帧。 */
  readonly clips?: readonly AssistantV3ClipRef[]
  /** 联网找到的图 / 视频（`#n`）—— 循环记进本轮记录，后面的 look / 挂卡按号换回那一张。 */
  readonly finds?: readonly AssistantWebFind[]
  /** 停在问题卡 / 确认卡上：这一轮到此为止。 */
  readonly stop?: boolean
  /** 画布：这次 edit 里要交给浏览器落的那一批（循环合成一批再落，落完再接着跑）。 */
  readonly canvas?: CanvasBatch
  /** 开台（第 9e 步）：去哪。循环存好这一跳、停在 `bench_open`，到了新台再补结果。 */
  readonly opening?: BenchOpening
  /**
   * 工作台：这次 edit 交给浏览器落到表单上的那几格（`bench-readback.ts`）。循环存好这一跳、停在
   * `bench_sync`，下一跳按落下之后的真实快照读回再补结果。⛔ 别当场按服务端那份说「改好了」。
   */
  readonly readback?: readonly BenchReadbackRequest[]
  /**
   * 工作台：这次 edit 里**创作者要的表单值被拒了几格**（不在档位里 / 没这个模型 / 没这一格）。
   * 循环据此这一轮不再发起生成确认（`NOT_RUN_UNLANDED_REQUEST`）—— ⛔ 只靠 `error`（全军覆没才
   * 是 true）就会漏掉「提示词写成了、比例被拒」这种半成（11-18 真机：7:3 / 9 张被拒照样弹了卡）。
   */
  readonly unlanded?: number
}

/** 附图全名（`图_1553·masterpi`）和模型写的名字是不是同一张：全名一样，或只写了「·」前的编号。 */
export function isAttachedName(attachedName: string, name: string): boolean {
  const full = attachedName.trim().toLowerCase()
  const asked = name.trim().toLowerCase()
  return full === asked || (asked.length > 0 && full.startsWith(`${asked}·`))
}

export function benchFaceOf(domain: string): BenchFace | null {
  return BENCH_FACES.includes(domain) ? (domain as BenchFace) : null
}

/** 首页的快照带着一份图片配方（规格 + 张数那两节，第 9g 步）：对话里直接出图。 */
export function isHomeDraftSnapshot(snapshot: AssistantOperatorSnapshot) {
  return snapshot.specs !== undefined && snapshot.count !== undefined
}

/** 这一轮是首页那份小配方：照图片台跑，会话仍在首页（第 9g 步）。 */
function isHomeDraft(context: V3Context): boolean {
  return (
    context.face === ASSISTANT_V3_FACE_IDS.image &&
    assistantWorkspaceFromKey(context.request.workspaceKey)?.workspace ===
      'home'
  )
}

/** 这一轮 `edit` 能用哪几种改法。 */
function opsOf(context: V3Context): readonly AssistantNextEditOp[] {
  return isHomeDraft(context)
    ? HOME_DRAFT_OPS
    : OPS_BY_FACE[context.face as BenchFace]
}

/** v3 执行函数要的那一份上下文。`board` 是 v3 形状的板子那一条（找图 `#n`、被指着的片子从这里读）。 */
export function benchContext(input: {
  face: BenchFace
  clerkId: string
  prepared: PreparedOperatorTurn
  request: AssistantOperatorRequest
  language: PromptAssistantResponseLanguage
  stepPrefix: string
  board: AssistantV3Transcript[number]
  modelId: string
}): V3Context {
  const { prepared, request } = input
  const adapterType = prepared.route.adapterType
  const seesImages = assistantAdapterSupportsImage(adapterType, input.modelId)
  // 附在消息里的音频（📎 或 `@` 素材库）登记进本轮音频准入名单，视频台 `add_audio` 才能按名字挂载。
  const attachedAudios = (request.mediaAttachments ?? []).filter(
    (item) => item.kind === 'audio',
  )
  for (const [index, audio] of attachedAudios.entries()) {
    const mention = (request.mentions ?? []).find(
      (item) =>
        item.kind === 'audio' &&
        item.label.trim().toLowerCase() === audio.label.trim().toLowerCase(),
    )
    const assetId =
      mention?.generationId ?? mention?.id ?? `attached-audio-${index + 1}`
    if (!prepared.run.searchIndex.has(assetId)) {
      prepared.run.searchIndex.set(assetId, {
        assetId,
        displayName: audio.label,
        prompt: audio.label,
        url: audio.url,
        kind: 'audio',
      })
    }
  }
  // 画布：每一跳按这一跳的快照现读（浏览器落完带回来的新画面，新卡这时才有 id）。
  const nodes =
    input.face === ASSISTANT_V3_FACE_IDS.canvas && request.snapshot.canvas
      ? assistantV3CanvasNodes(request.snapshot.canvas)
      : []
  return {
    face: input.face,
    clerkId: input.clerkId,
    prepared,
    request,
    nodes,
    handles:
      input.face === ASSISTANT_V3_FACE_IDS.lora
        ? buildAssistantV3LoraHandles(request.snapshot)
        : input.face === ASSISTANT_V3_FACE_IDS.cards
          ? buildAssistantV3CardsHandles(request.snapshot)
          : buildAssistantV3Handles(nodes.map((node) => node.id)),
    language: input.language,
    stepPrefix: input.stepPrefix,
    transcript: [input.board],
    replyText: { current: '' },
    seesImages,
    pictures: createPictureCache(adapterType),
    clipTier: seesImages
      ? assistantAdapterVideoTier(adapterType, input.modelId)
      : false,
    clips: createClipCache(),
  }
}

/** 台上现在的样子：开轮的快照叠上这一轮已经落下的提示词 / 负面词 / LoRA 权重。 */
function currentSnapshot(context: V3Context): AssistantOperatorSnapshot {
  const { snapshot } = context.request
  const state = context.prepared.run.state
  return {
    ...snapshot,
    prompt: state.prompt,
    ...(state.videoLoras ? { videoLoras: state.videoLoras } : {}),
    ...(snapshot.negativePrompt === undefined
      ? {}
      : { negativePrompt: state.negativePrompt ?? '' }),
    ...(snapshot.loras
      ? { loras: { ...snapshot.loras, items: state.loras } }
      : {}),
    // 比例 / 清晰度 / 张数也按落下之后的读（11-17：改完再 look，板子上还是开轮那份 1:1）。
    ...(snapshot.specs && state.aspectRatio
      ? {
          specs: {
            ...snapshot.specs,
            aspectRatio: state.aspectRatio,
            resolution: state.resolution,
          },
        }
      : {}),
    ...(snapshot.count && typeof state.count === 'number'
      ? { count: { ...snapshot.count, value: state.count } }
      : {}),
    ...(state.novelAiCharacters
      ? { novelAiCharacters: state.novelAiCharacters }
      : { novelAiCharacters: undefined }),
    ...(state.novelAiSceneTexts
      ? { novelAiSceneTexts: state.novelAiSceneTexts }
      : { novelAiSceneTexts: undefined }),
    ...(state.novelAiPreciseReferences
      ? { novelAiPreciseReferences: state.novelAiPreciseReferences }
      : { novelAiPreciseReferences: undefined }),
    ...(state.tagPromptBlocks !== undefined
      ? { tagPromptBlocks: state.tagPromptBlocks }
      : { tagPromptBlocks: undefined }),
  }
}

/**
 * 给模型读的那块板子。⭐ 第 2 步沿用 v3 的板子文字，只把开头那句与里面的旧工具名换成新内核的说法；
 * 工作区编号与「查」是第 3 步的事。
 */
export function renderBench(
  context: V3Context,
  attachedNames: readonly string[],
  latestUserText: string,
  aliases = '',
  options?: { hideHomeDraft?: boolean },
): string {
  return renderBenchBody(
    context,
    attachedNames,
    latestUserText,
    aliases,
    options,
  )
    .concat(options?.hideHomeDraft ? '' : benchScreenHint(context))
    .concat(renderLibraryView(context.request.libraryView))
    .concat(renderVoiceBenchView(context.request.voiceBench))
}

export { renderLibraryView }

/** 台上此刻的参考图（按现在台上那几张，与 `look ref-N` 同一份）与最新一批结果。 */
function benchScreenPictures(context: V3Context): {
  references: BenchScreenPicture[]
  results: BenchScreenPicture[]
} {
  const opening = context.request.snapshot.references?.items ?? []
  const baseReferences = (
    context.prepared.run.state?.referenceUrls ?? []
  ).flatMap((url, index) => {
    if (!url) return []
    const label =
      opening[index]?.url === url ? opening[index]?.label : undefined
    return [{ name: `ref-${index + 1}`, url, ...(label ? { label } : {}) }]
  })
  const preciseReferences = (
    context.prepared.run.state?.novelAiPreciseReferences?.items ?? []
  ).map((item, index) => ({
    name: `${ASSISTANT_V3_PRECISE_REFERENCE_PREFIX}${index + 1}`,
    url: item.url,
    label: `${item.kind} @ ${item.strength}`,
  }))
  const references = [...baseReferences, ...preciseReferences]
  const results = (context.request.snapshot.results ?? []).map(
    (result, index) => ({
      name: `${ASSISTANT_V3_RESULT_PREFIX}${index + 1}`,
      url: result.url,
      ...(result.label ? { label: result.label } : {}),
      ...(result.selected ? { selected: true } : {}),
    }),
  )
  return { references, results }
}

/** 板子底下那一句：台上有两张以上的图时，提醒它能一眼看完。 */
function benchScreenHint(context: V3Context): string {
  if (
    context.request.libraryView ||
    context.face === ASSISTANT_V3_FACE_IDS.canvas
  )
    return ''
  const { references, results } = benchScreenPictures(context)
  return references.length + results.length >= 2
    ? `\nTo see every picture on the bench at once (references on top, results below, numbered), look ${ASSISTANT_NEXT_HANDLE_PREFIXES.screen}. When they point at the bench without naming one ("左边那张 / 这几张 / which one"), look ${ASSISTANT_NEXT_HANDLE_PREFIXES.screen} first.`
    : ''
}

function isScreenName(name: string): boolean {
  const key = name.trim().toLowerCase()
  return key === ASSISTANT_NEXT_HANDLE_PREFIXES.screen || key === 'screen'
}

/** 生成一律等创作者自己按（owner 11-10：「生成前需要用户确认」，原「出图上限」钱闸已删）。 */
const SPENDING_LINE =
  '\nSPENDING: every batch waits on a confirm card that shows the price; nothing is generated or spent until the creator presses it.'

function renderBenchBody(
  context: V3Context,
  attachedNames: readonly string[],
  latestUserText: string,
  aliases: string,
  options?: { hideHomeDraft?: boolean },
): string {
  if (context.face === ASSISTANT_V3_FACE_IDS.home)
    return [
      HOME_BOARD,
      aliases || null,
      attachedNames.length
        ? `Pictures attached to this message (attached below; use these names with look): ${attachedNames.map((name) => `"${name}"`).join(', ')}`
        : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n')
  if (isHomeDraft(context) && options?.hideHomeDraft)
    return [
      HOME_FOLDED_DRAFT_BOARD,
      aliases || null,
      attachedNames.length
        ? `Pictures attached to this message (attached below; use these names with look): ${attachedNames.map((name) => `"${name}"`).join(', ')}`
        : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n')
  if (isHomeDraft(context))
    return `${HOME_DRAFT_BOARD}\n\n${renderAssistantV3ImageBoard({
      snapshot: currentSnapshot(context),
      attachedNames,
    })
      .replace(
        /^IMAGE WORKBENCH — this is the form\.[^\n]*/,
        'THE DRAFT — what is in it right now. Change it with edit.',
      )
      .replace(
        /use these names with look and mount_reference/g,
        'use these names with look and edit add_reference',
      )}`
      .concat(aliases ? `\n${aliases}` : '')
      .concat(SPENDING_LINE)
      .concat(priceLineOf(context))
  if (context.face === ASSISTANT_V3_FACE_IDS.canvas)
    return renderCanvasBoard(context, attachedNames, latestUserText)
      .concat(aliases ? `\n${aliases}` : '')
      .concat(SPENDING_LINE)
  const snapshot = currentSnapshot(context)
  const text =
    context.face === ASSISTANT_V3_FACE_IDS.lora
      ? renderAssistantV3LoraBoard({
          snapshot,
          handles: context.handles,
          attachedNames,
        })
      : context.face === ASSISTANT_V3_FACE_IDS.cards
        ? renderAssistantV3CardsBoard({
            snapshot,
            handles: context.handles,
            attachedNames,
          })
        : renderAssistantV3ImageBoard({
            snapshot,
            attachedNames,
            attachedAudioNames: (context.request.mediaAttachments ?? [])
              .filter((item) => item.kind === 'audio')
              .map((item) => item.label),
          })
  return text
    .replace(
      /^(IMAGE|VIDEO|LORA) WORKBENCH — this is the form\.[^\n]*/,
      (_match, kind: string) =>
        `${kind} WORKBENCH — what is on it right now. Change it with edit.`,
    )
    .replace(
      /use these names with look and mount_reference/g,
      'use these names with look and edit add_reference',
    )
    .concat(aliases ? `\n${aliases}` : '')
    .concat(SPENDING_LINE)
    .concat(priceLineOf(context))
}

/** 图片台 / 标签台 / 首页配方：板子末尾那一行价钱（与出图键旁同一个数，11-17）。别的台还没接。 */
function priceLineOf(context: V3Context): string {
  if (context.face !== ASSISTANT_V3_FACE_IDS.image) return ''
  const line = imageBenchPriceLine(context.prepared.run.state)
  return line ? `\n${line}` : ''
}

const NOTHING_TO_DO = 'Nothing was changed.'

function outcomeOf(outcome: V3Outcome): BenchResult {
  if (outcome.kind === 'stop')
    return {
      output: `Waiting for the creator: ${outcome.todo}`,
      error: false,
      stop: true,
    }
  if (outcome.kind === 'pending') return { output: NOTHING_TO_DO, error: false }
  return {
    output: outcome.output,
    error: outcome.error,
    ...(outcome.images?.length ? { pictures: outcome.images } : {}),
    ...(outcome.clips?.length ? { clips: outcome.clips } : {}),
    ...(outcome.finds?.length ? { finds: outcome.finds } : {}),
  }
}

type V3Mutation =
  | { tool: 'write'; input: unknown }
  | { tool: 'edit'; input: unknown }
  | { tool: null; error: string }

const need = (op: string, field: string): V3Mutation => ({
  tool: null,
  error: `${op} needs ${field}.`,
})

/** 新工具的一条改动 → v3 的 write / edit 入参（一条一条交，结果按条回）。 */
export function toV3Mutation(
  face: BenchFace,
  change: EditChange,
  ops: readonly AssistantNextEditOp[] = OPS_BY_FACE[face],
): V3Mutation {
  if (!ops.includes(change.op as AssistantNextEditOp))
    return {
      tool: null,
      error: `"${change.op}" is not a control on this ${face === ASSISTANT_V3_FACE_IDS.cards ? 'page' : 'bench'}. It has: ${ops.join(', ')} (and the library ops, which work everywhere).`,
    }
  const lora = face === ASSISTANT_V3_FACE_IDS.lora
  const video = face === ASSISTANT_V3_FACE_IDS.video
  const edit = (op: Record<string, unknown>): V3Mutation => ({
    tool: 'edit',
    input: { ops: [op] },
  })
  switch (change.op) {
    case OP.prompt:
    case OP.negative:
      return {
        tool: 'write',
        input: {
          writes: [
            {
              field:
                change.op === OP.prompt
                  ? ASSISTANT_V3_LORA_WRITE_FIELD_IDS.prompt
                  : ASSISTANT_V3_LORA_WRITE_FIELD_IDS.negative,
              mode: change.mode ?? (change.edits?.length ? 'edit' : 'replace'),
              text: change.text ?? null,
              edits: change.edits ?? null,
            },
          ],
        },
      }
    case OP.model:
      if (!change.model) return need(change.op, 'model')
      return edit(
        lora
          ? { op: ASSISTANT_V3_LORA_EDIT_OP_IDS.setModel, model: change.model }
          : {
              op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setModel,
              model: change.model,
              channel: change.channel ?? null,
            },
      )
    case OP.removeReference:
      if (!change.picture) return need(change.op, 'picture ("ref-N")')
      return edit({
        op: lora
          ? ASSISTANT_V3_LORA_EDIT_OP_IDS.unmountReference
          : ASSISTANT_V3_IMAGE_EDIT_OP_IDS.unmountReference,
        ref: change.picture,
      })
    case OP.removeLora:
      if (!change.lora) return need(change.op, 'lora')
      return edit({
        op: ASSISTANT_V3_LORA_EDIT_OP_IDS.unmount,
        lora: change.lora,
      })
    case OP.loraWeight:
      if (!change.lora) return need(change.op, 'lora')
      if (typeof change.weight !== 'number') return need(change.op, 'weight')
      return edit({
        op: ASSISTANT_V3_LORA_EDIT_OP_IDS.setWeight,
        lora: change.lora,
        weight: change.weight,
      })
    case OP.loraParam: {
      const field = change.key
        ? ASSISTANT_NEXT_LORA_PARAM_KEYS[change.key.trim().toLowerCase()]
        : undefined
      if (!field)
        return {
          tool: null,
          error: `lora_param key must be one of: ${Object.keys(ASSISTANT_NEXT_LORA_PARAM_KEYS).join(', ')}.`,
        }
      if (change.value === null || change.value === undefined)
        return need(change.op, 'value')
      const numeric = ['steps', 'cfg', 'width', 'height'].includes(field)
      const value = numeric ? Number(change.value) : String(change.value)
      if (numeric && Number.isNaN(value))
        return { tool: null, error: `${change.key} must be a number.` }
      return edit({
        op: ASSISTANT_V3_LORA_EDIT_OP_IDS.setParams,
        steps: null,
        cfg: null,
        seed: null,
        width: null,
        height: null,
        sampler: null,
        scheduler: null,
        [field]: value,
      })
    }
    case OP.specs:
      return edit(
        video
          ? {
              op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setSpecs,
              duration:
                typeof change.duration === 'number'
                  ? Math.round(change.duration)
                  : null,
              aspectRatio: change.aspectRatio ?? null,
              resolution: change.resolution ?? null,
            }
          : {
              op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setSpecs,
              aspectRatio: change.aspectRatio ?? null,
              resolution: change.resolution ?? null,
              quality: change.quality ?? null,
              background: change.background ?? null,
              complexity: change.complexity ?? null,
            },
      )
    case OP.count:
      if (typeof change.count !== 'number') return need(change.op, 'count')
      return edit({
        op: lora
          ? ASSISTANT_V3_LORA_EDIT_OP_IDS.setCount
          : ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setCount,
        count: Math.round(change.count),
      })
    case OP.option:
      if (!change.key) return need(change.op, 'key')
      if (change.value === null || change.value === undefined)
        return need(change.op, 'value')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setOption,
        key: change.key,
        value: change.value,
      })
    case OP.addReference:
      if (!change.picture) return need(change.op, 'picture')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.mountReference,
        asset: change.picture,
        ...(video ? { slot: change.slot ?? null } : {}),
      })
    case OP.importUrl:
      if (!change.url) return need(change.op, 'url')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.importUrl,
        url: change.url,
      })
    case OP.addAudio:
      if (!change.audio) return need(change.op, 'audio')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.mountAudio,
        asset: change.audio,
        owner: change.owner ?? null,
      })
    case OP.sound:
      if (typeof change.enabled !== 'boolean') return need(change.op, 'enabled')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setSound,
        enabled: change.enabled,
      })
    case OP.people:
      if (!change.people) return need(change.op, 'people')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setPeople,
        positioning: change.positioning ?? 'auto',
        people: change.people.map((person) => ({
          prompt: person.prompt,
          negative: person.negative ?? null,
          x: person.x ?? null,
          y: person.y ?? null,
          interactions:
            person.interactions?.map((interaction) => ({
              ...interaction,
              mutual: interaction.mutual ?? false,
            })) ?? null,
          dialogue: person.dialogue ?? null,
        })),
      })
    case OP.sceneTexts:
      if (!change.items) return need(change.op, 'items')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setSceneTexts,
        items: change.items,
      })
    case OP.preciseReferences:
      if (!change.preciseReferences) return need(change.op, 'preciseReferences')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setPreciseReferences,
        items: change.preciseReferences.map((item) => ({
          picture: item.picture,
          kind: item.kind,
          strength: item.strength ?? null,
          fidelity: item.fidelity ?? null,
          preferSameOutfit: item.preferSameOutfit ?? null,
        })),
      })
    case OP.promptBlocks:
      if (!change.promptBlocks) return need(change.op, 'promptBlocks')
      return edit({
        op: ASSISTANT_V3_IMAGE_EDIT_OP_IDS.setPromptBlocks,
        blocks: change.promptBlocks.map((block) => ({
          id: block.id ?? null,
          name: block.name,
          target: block.target ?? null,
          position: block.position ?? null,
          mode: block.mode ?? null,
          enabled: block.enabled ?? null,
          locked: block.locked ?? null,
          weight: block.weight ?? null,
          items: block.items,
        })),
      })
    case OP.proposeProfile:
      if (!change.character) return need(change.op, 'character')
      if (!change.fields?.length) return need(change.op, 'fields')
      {
        // 勾选卡只认设定五格；开场白、示例这些直接写（character_profile）。
        const proposable = change.fields.flatMap((field) => {
          const part = ASSISTANT_V3_CARDS_PROFILE_PARTS.find(
            (entry) => entry === field.field,
          )
          return part ? [{ ...field, field: part }] : []
        })
        if (proposable.length !== change.fields.length)
          return {
            tool: null,
            error: `propose_profile only takes ${ASSISTANT_V3_CARDS_PROFILE_PARTS.join(' / ')}; write the other parts with character_profile.`,
          }
        return edit({
          op: ASSISTANT_V3_CARDS_EDIT_OP_IDS.proposeProfile,
          character: change.character,
          say: change.say ?? '',
          fields: proposable.map((field) => ({
            field: field.field,
            text: field.text,
            source: field.source ?? '',
            sourceUrl: field.sourceUrl ?? null,
            added: field.added ?? null,
          })),
        })
      }
    case OP.proposeImages:
      if (!change.character) return need(change.op, 'character')
      if (!change.images?.length) return need(change.op, 'images')
      return edit({
        op: ASSISTANT_V3_CARDS_EDIT_OP_IDS.proposeImages,
        character: change.character,
        say: change.say ?? '',
        images: change.images.map((image) => ({
          asset: image.picture ?? null,
          find: image.find ?? null,
          reason: image.reason ?? '',
        })),
      })
    default:
      // add_lora / apply_recipe 由 `runEdit` 自己展开，走不到这里。
      return { tool: null, error: `There is no edit op "${change.op}".` }
  }
}

/** 图的编号（`图_1624`）→ 那一张的 generationId（记进准入名单，旧执行器只认名单里的）。附图的全名照旧。 */
async function pictureIdOf(context: V3Context, name: string): Promise<string> {
  const key = name.trim().toLowerCase()
  const attached = (context.request.mentionedAssets ?? []).some(
    (asset) => asset.label?.trim().toLowerCase() === key,
  )
  const handle = parseWorkspaceHandle(name)
  if (attached || handle?.kind !== 'picture') return name
  const opened = await openWorkspaceHandle(ownerOf(context), handle).catch(
    () => null,
  )
  const picture = opened?.pictures[0]
  if (!picture?.generationId) return name
  admitPictures(context, [picture])
  return picture.generationId
}

/** `角色·马尔福` → 页上那位的句柄（`char-b27ce8`）；本来就是句柄或认不出的原样交给执行器。 */
function characterHandleOf(context: V3Context, name: string): string {
  const handle = parseWorkspaceHandle(name)
  if (handle?.kind !== 'character') return name
  const wanted = handle.name.toLowerCase()
  const character = context.request.snapshot.cards?.characters.find(
    (entry) => entry.name.trim().toLowerCase() === wanted,
  )
  return character ? context.handles.handleOf(character.id) : name
}

/** 附在这条消息上的声音按名字认（旧执行器要素材 id）。 */
function attachedIdOf(context: V3Context, name: string): string {
  const key = name.trim().toLowerCase()
  const mentioned = (context.request.mentionedAssets ?? []).find(
    (asset) => asset.label?.trim().toLowerCase() === key,
  )
  if (mentioned) return mentioned.id
  for (const [assetId, asset] of context.prepared.run.searchIndex.entries()) {
    if (asset.kind !== 'audio') continue
    if (
      assetId.toLowerCase() === key ||
      asset.displayName?.trim().toLowerCase() === key ||
      asset.url.toLowerCase() === key
    )
      return assetId
  }
  return name
}

/** 一条改动里的编号与名字换成执行器认的那一种（图 → generationId、角色 → 句柄、附件 → id）。 */
async function withResolvedNames(
  context: V3Context,
  change: EditChange,
): Promise<EditChange> {
  switch (change.op) {
    case OP.addReference:
      return change.picture
        ? { ...change, picture: await pictureIdOf(context, change.picture) }
        : change
    case OP.preciseReferences:
      return change.preciseReferences
        ? {
            ...change,
            preciseReferences: await Promise.all(
              change.preciseReferences.map(async (item) => ({
                ...item,
                picture: await pictureIdOf(context, item.picture),
              })),
            ),
          }
        : change
    case OP.addAudio:
      return change.audio
        ? { ...change, audio: attachedIdOf(context, change.audio) }
        : change
    case OP.proposeImages:
      return {
        ...change,
        ...(change.character
          ? { character: characterHandleOf(context, change.character) }
          : {}),
        ...(change.images
          ? {
              images: await Promise.all(
                change.images.map(async (image) =>
                  image.picture
                    ? {
                        ...image,
                        picture: await pictureIdOf(context, image.picture),
                      }
                    : image,
                ),
              ),
            }
          : {}),
      }
    case OP.proposeProfile:
      return change.character
        ? { ...change, character: characterHandleOf(context, change.character) }
        : change
    default:
      return change
  }
}

/** `LoRA·malfoid` / `malfoid` → 名字本身（搜的时候用）。 */
function loraNameOf(raw: string): string {
  const handle = parseWorkspaceHandle(raw)
  return handle?.kind === 'lora' ? handle.name : raw.trim()
}

function videoLoraChange(change: EditChange) {
  const action =
    change.op === OP.addLora
      ? 'add'
      : change.op === OP.replaceLora
        ? 'replace'
        : change.op === OP.loraWeight
          ? 'weight'
          : change.op === OP.removeLora
            ? 'remove'
            : null
  if (!action) return null
  return VideoLoraChangeSchema.safeParse({
    action,
    name: loraNameOf(change.lora ?? ''),
    replacement: change.replacement
      ? loraNameOf(change.replacement)
      : undefined,
    pass: change.pass ?? undefined,
    weight: change.weight ?? undefined,
  })
}

function loraStepTitle(context: V3Context, change: VideoLoraChange) {
  const { action, name, replacement, pass, weight } = change
  const titles = TITLE_TEXT[context.language]
  const labels = {
    chinese: { both: '全程', pass1: '一采', pass2: '二采' },
    japanese: { both: '両方', pass1: '1回目', pass2: '2回目' },
    english: { both: 'Both', pass1: 'Pass 1', pass2: 'Pass 2' },
  }[context.language]
  const verb = {
    add: titles.mountLora,
    replace: titles.edit,
    remove: titles.unmount,
    weight: titles.weight,
  }[action]
  const subject = action === 'replace' ? name + ' → ' + replacement : name
  return [
    'H3 LoRA',
    verb,
    subject,
    pass && labels[pass],
    weight !== undefined && action !== 'remove' ? '×' + weight : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * add_lora：按名字在 LoRA 库页上搜（与「找 LoRA」同一条检索，⛔ 不出过程行、不翻库页），挑名字
 * 对得上的那一把（没有就挑第一把），交给旧执行器的 `mount_lora`（新内核才开，见 `run.nextKernel`）。
 */
async function* mountLoraByName(
  context: V3Context,
  change: EditChange,
): AsyncGenerator<AssistantOperatorEvent, V3Outcome> {
  const tool = ASSISTANT_OPERATOR_TOOL_IDS.mountLora
  const name = change.lora ? loraNameOf(change.lora) : ''
  const title = `${TITLE_TEXT[context.language].mountLora}「${name}」`
  if (!name) return yield* refused(context, tool, title, 'add_lora needs lora.')
  const search = await planSafely(
    context,
    ASSISTANT_OPERATOR_TOOL_IDS.searchLoras,
    { query: name },
  )
  if (search.kind !== 'read')
    return yield* refused(
      context,
      tool,
      title,
      (search.kind === 'rejected' && search.detail) ||
        'LoRAs cannot be searched here.',
    )
  await search.run()
  const found = [...context.prepared.run.loraIndex.values()]
  const wanted = name.toLowerCase()
  /**
   * ⚠ 只挂名字对得上的那一把（11-03 线上：没对上就挑第一把，挂上了一把创作者没要的、还进了收藏）。
   * 包含匹配只在唯一时算数；对不上 / 有好几把时把名字列回去，让它照抄一个再挂。
   */
  const partial = found.filter((entry) =>
    entry.name.toLowerCase().includes(wanted),
  )
  const candidate =
    found.find((entry) => entry.name.trim().toLowerCase() === wanted) ??
    (partial.length === 1 ? partial[0] : undefined)
  if (!candidate) {
    const names = (partial.length ? partial : found)
      .slice(0, 6)
      .map((entry) => `"${entry.name}"`)
    return yield* refused(
      context,
      tool,
      title,
      names.length
        ? `No LoRA is named exactly "${name}". Found: ${names.join(', ')}. Pass one of these names verbatim.`
        : `No LoRA called "${name}" was found. Use find (kinds ["loras"]) to see the library.`,
    )
  }
  return yield* runOldTool(context, tool, title, {
    candidateId: candidate.candidateId,
    ...(typeof change.weight === 'number' ? { weight: change.weight } : {}),
  })
}

/**
 * apply_recipe：把那张图的配方拆成这台有的那几种改法，按顺序交给同一条路（每一格各自一行、
 * 各自能撤销）。先换模型（换模型会重置参数），再写词、尺寸、参数、参考图、LoRA。
 * 这台没有的那几格不套，回一句说清楚（跨台切换是第 9 步「开台」）。
 */
async function recipeChanges(
  context: V3Context,
  change: EditChange,
): Promise<
  | { ok: true; tag: string; changes: EditChange[]; notes: string[] }
  | { ok: false; error: string }
> {
  if (!change.picture)
    return { ok: false, error: 'apply_recipe needs picture.' }
  const recipe = await readPictureRecipe(
    ownerOf(context),
    change.picture,
  ).catch(() => null)
  if (!recipe)
    return {
      ok: false,
      error: `${change.picture}: no such picture of the creator's. Give its number (图_1624); find can look it up.`,
    }
  const face = context.face as BenchFace
  const wanted = new Set<AssistantNextRecipePart>(
    (change.parts?.length
      ? change.parts
      : ASSISTANT_NEXT_RECIPE_PARTS) as AssistantNextRecipePart[],
  )
  const snapshot = context.request.snapshot
  const changes: EditChange[] = []
  const notes: string[] = []
  const add = (next: Omit<EditChange, 'op'> & { op: AssistantNextEditOp }) =>
    changes.push(next as EditChange)
  const lora = face === ASSISTANT_V3_FACE_IDS.lora

  if (
    wanted.has(PART.model) &&
    recipe.model &&
    snapshot.model?.catalogId !== recipe.model &&
    snapshot.model?.id !== recipe.model
  )
    add({ op: OP.model, model: recipe.model })
  if (wanted.has(PART.prompt) && recipe.prompt.trim())
    add({ op: OP.prompt, mode: 'replace', text: recipe.prompt })
  if (wanted.has(PART.negative) && recipe.negative.trim())
    add({ op: OP.negative, mode: 'replace', text: recipe.negative })
  if (wanted.has(PART.specs)) {
    if (lora) {
      add({ op: OP.loraParam, key: 'width', value: recipe.width })
      add({ op: OP.loraParam, key: 'height', value: recipe.height })
    } else
      add({
        op: OP.specs,
        aspectRatio:
          recipe.aspectRatio ??
          resolveClosestStudioAspectRatio(recipe.width, recipe.height),
      })
  }
  if (wanted.has(PART.options)) {
    if (lora) {
      for (const [key, value] of Object.entries(recipe.options))
        if (ASSISTANT_NEXT_LORA_PARAM_KEYS[key.toLowerCase()])
          add({ op: OP.loraParam, key, value })
    } else {
      const onBench = new Set(
        (snapshot.capabilities ?? []).map((capability) => capability.key),
      )
      for (const [key, value] of Object.entries(recipe.options))
        if (onBench.has(key)) add({ op: OP.option, key, value })
    }
  }
  if (wanted.has(PART.references) && recipe.references.length > 0) {
    if (lora) notes.push('references: not on this bench')
    else {
      for (const tag of recipe.references)
        if (tag) add({ op: OP.addReference, picture: tag })
      const uploads = recipe.references.filter((tag) => !tag).length
      if (uploads)
        notes.push(
          `references: ${uploads} uploaded picture(s) that are not in the creator's library, so they cannot be mounted again`,
        )
    }
  }
  if (wanted.has(PART.loras) && recipe.loras.length > 0) {
    if (lora)
      for (const entry of recipe.loras)
        add({ op: OP.addLora, lora: entry.name, weight: entry.weight })
    else
      notes.push(
        `LoRAs (${recipe.loras.map((entry) => `${entry.name} @ ${entry.weight}`).join(', ')}): they only go on the LoRA bench`,
      )
  }
  // 首页那份小配方只有几格（第 9g 步）：没有的那几样照实说，⛔ 一条条报「不是这里的控件」。
  const ops = opsOf(context)
  const kept = changes.filter((next) =>
    ops.includes(next.op as AssistantNextEditOp),
  )
  const dropped = [
    ...new Set(
      changes
        .filter((next) => !ops.includes(next.op as AssistantNextEditOp))
        .map((next) => next.op),
    ),
  ]
  if (dropped.length)
    notes.push(
      `${dropped.join(', ')}: not in this draft (open the image bench for them)`,
    )
  return { ok: true, tag: recipe.tag, changes: kept, notes }
}

/** 一条改动交给这台的执行函数（编号先换好）。 */
/** `lora_param` 的 width / height（它俩只能一起设，见 `checkLoraParameters`）。 */
function loraSizeKey(change: EditChange): 'width' | 'height' | null {
  if (change.op !== OP.loraParam || !change.key) return null
  const field = ASSISTANT_NEXT_LORA_PARAM_KEYS[change.key.trim().toLowerCase()]
  return field === 'width' || field === 'height' ? field : null
}

/**
 * 同一次 edit 里一条 width、一条 height → 并成一步落（11-03 线上：两条各自落，各撞一次
 * 「宽高必须一起设」，用户看到两行「这个值不在可选档位里」；套配方也是这么拆的，从来没套上过尺寸）。
 * 返回每一条要落的改法和它的搭档（搭档那一条从列表里拿掉）。
 */
function pairLoraSize(
  changes: readonly EditChange[],
): { at: number; change: EditChange; partner?: EditChange }[] {
  const out: { at: number; change: EditChange; partner?: EditChange }[] = []
  const used = new Set<number>()
  changes.forEach((change, index) => {
    if (used.has(index)) return
    const key = loraSizeKey(change)
    if (!key) return void out.push({ at: index, change })
    const other = key === 'width' ? 'height' : 'width'
    const partnerIndex = changes.findIndex(
      (candidate, at) =>
        at > index && !used.has(at) && loraSizeKey(candidate) === other,
    )
    if (partnerIndex < 0) return void out.push({ at: index, change })
    used.add(partnerIndex)
    out.push({ at: index, change, partner: changes[partnerIndex] })
  })
  return out
}

/** 把搭档那一条的非空字段并进同一个 set_params。 */
function withPartner(
  mutation: V3Mutation,
  partner: V3Mutation | null,
): V3Mutation {
  if (!partner || mutation.tool !== 'edit' || partner.tool !== 'edit')
    return partner?.tool === null ? partner : mutation
  const [op] = (mutation.input as { ops: Record<string, unknown>[] }).ops
  const [extra] = (partner.input as { ops: Record<string, unknown>[] }).ops
  const merged = { ...op }
  for (const [key, value] of Object.entries(extra ?? {}))
    if (value !== null && value !== undefined) merged[key] = value
  return { tool: 'edit', input: { ops: [merged] } }
}

async function* applyChange(
  context: V3Context,
  given: EditChange,
  partner?: EditChange,
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  const video = videoLoraChange(given)
  if (video && context.face === ASSISTANT_V3_FACE_IDS.video) {
    if (!video.success)
      return {
        output: 'Specify the LoRA name and a weight from 0 to 2.',
        error: true,
      }
    return outcomeOf(
      yield* runOldTool(
        context,
        ASSISTANT_OPERATOR_TOOL_IDS.setVideoLoras,
        loraStepTitle(context, video.data),
        video.data,
      ),
    )
  }
  if (video && (given.pass || given.op === OP.replaceLora)) {
    return {
      output:
        'Per-pass LoRA edits require a self-hosted H3 video or canvas card.',
      error: true,
    }
  }
  if (given.op === OP.addLora) {
    if (context.face !== ASSISTANT_V3_FACE_IDS.lora)
      return {
        output: `"add_lora" is not a control on this bench. LoRAs go on the LoRA bench.`,
        error: true,
      }
    return outcomeOf(yield* mountLoraByName(context, given))
  }
  if (isLibraryChange(context, given.op))
    return outcomeOf(yield* runLibraryChange(context, given))
  const change = await withResolvedNames(context, given)
  const mutation = withPartner(
    toV3Mutation(context.face as BenchFace, change, opsOf(context)),
    partner
      ? toV3Mutation(context.face as BenchFace, partner, opsOf(context))
      : null,
  )
  if (mutation.tool === null) return { output: mutation.error, error: true }
  const tool =
    mutation.tool === 'write'
      ? ASSISTANT_V3_TOOL_IDS.write
      : ASSISTANT_V3_TOOL_IDS.edit
  return outcomeOf(
    context.face === ASSISTANT_V3_FACE_IDS.lora
      ? yield* executeAssistantV3LoraMutation(context, tool, mutation.input)
      : context.face === ASSISTANT_V3_FACE_IDS.cards
        ? yield* executeAssistantV3CardsMutation(context, mutation.input)
        : yield* executeAssistantV3ImageMutation(context, tool, mutation.input),
  )
}

/** 有表单可读回的那几张脸（画布有自己的 `canvas_sync`，角色页 / 首页聊天没有表单）。 */
const READBACK_FACES: ReadonlySet<string> = new Set([
  ASSISTANT_V3_FACE_IDS.image,
  ASSISTANT_V3_FACE_IDS.video,
  ASSISTANT_V3_FACE_IDS.lora,
])

/** 有被拒的那几格时，edit 结果最后一行（与循环里那道生成闸同一件事，先说给模型）。 */
export const ASK_ABOUT_UNLANDED =
  'Generate is OFF for the rest of this turn: a value the creator asked for was refused. In your reply, name each refused field with the value they asked for, the value it still has, and the options it does take (use the display names shown above, never ids), then ask which option to use. Do not pick a substitute yourself and do not call generate — wait for their answer.'

/** 这几种拒绝 = 创作者要的那一格没改成（要的值不在档位里 / 没有这个模型 / 台上没这一格）。 */
const UNLANDED_REJECT_REASONS: ReadonlySet<AssistantOperatorRejectReason> =
  new Set([
    ASSISTANT_OPERATOR_REJECT_REASON_IDS.unknownValue,
    ASSISTANT_OPERATOR_REJECT_REASON_IDS.unknownModel,
    ASSISTANT_OPERATOR_REJECT_REASON_IDS.noSuchControl,
  ])

/**
 * 原样转发一段步骤流，顺手记下交给浏览器落表单的那几步（读回用），和被拒的那几格（`unlanded`）。
 * ⚠ 退回重写的草稿（`draft`）不算：那是同一步里换个写法再来，不是创作者要的值落不下。
 */
async function* tapReadback<T>(
  steps: AsyncGenerator<AssistantOperatorEvent, T>,
  into: BenchReadbackRequest[],
  refused: { count: number },
): AsyncGenerator<AssistantOperatorEvent, T> {
  for (;;) {
    const next = await steps.next()
    if (next.done) return next.value
    const event = next.value
    if (event.type === ASSISTANT_OPERATOR_EVENTS.step) {
      const step = event.step
      if (
        step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.done &&
        isBenchReadbackStep(step)
      )
        into.push(toBenchReadbackRequest(step))
      else if (
        step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error &&
        !step.draft &&
        UNLANDED_REJECT_REASONS.has(step.error.reason)
      )
        refused.count += 1
    }
    yield event
  }
}

/**
 * edit：按顺序一条一条落，每条当场就有结果；一条不成不拦后面的（各自说清哪一条怎么了）。
 * 停在卡上（角色页的提议卡、LoRA 台的搭配卡等）就不再往下。
 * ⭐ 工作台上交给浏览器落表单的那几格记进 `readback`：循环停在 `bench_sync`，下一跳按落下之后的
 *   真实快照读回（`bench-readback.ts`），⛔ 这里不替表单说「现在是什么样」。
 */
export async function* runEdit(
  context: V3Context,
  changes: readonly EditChange[],
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  if (context.face === ASSISTANT_V3_FACE_IDS.canvas)
    return yield* runCanvasEdit(context, changes)
  const readback: BenchReadbackRequest[] = []
  const refused = { count: 0 }
  const tapping = READBACK_FACES.has(context.face)
  const apply = (change: EditChange, partner?: EditChange) =>
    tapping
      ? tapReadback(applyChange(context, change, partner), readback, refused)
      : applyChange(context, change, partner)
  const unlanded = () => (refused.count > 0 ? { unlanded: refused.count } : {})
  const lines: string[] = []
  let failed = 0
  let total = 0
  for (const { at, change, partner } of pairLoraSize(changes)) {
    const label = `${at + 1}. ${change.op}${partner ? ` + ${partner.key ?? ''}` : ''}`
    if (change.op !== OP.applyRecipe) {
      total += 1
      const result = yield* apply(change, partner)
      if (result.error) failed += 1
      lines.push(
        `${label} — ${result.error ? 'not done: ' : ''}${result.output}`,
      )
      if (result.stop)
        return {
          output: lines.join('\n'),
          error: false,
          stop: true,
          ...(readback.length ? { readback } : {}),
          ...unlanded(),
        }
      continue
    }
    if (!opsOf(context).includes(OP.applyRecipe)) {
      total += 1
      failed += 1
      lines.push(
        `${label} — not done: there is no recipe to apply on this page.`,
      )
      continue
    }
    const recipe = await recipeChanges(context, change)
    if (!recipe.ok) {
      total += 1
      failed += 1
      lines.push(`${label} — not done: ${recipe.error}`)
      continue
    }
    lines.push(`${label} ${recipe.tag}:`)
    for (const { change: part, partner } of pairLoraSize(recipe.changes)) {
      total += 1
      const result = yield* apply(part, partner)
      if (result.error) failed += 1
      lines.push(
        `   · ${part.op} — ${result.error ? 'not done: ' : ''}${result.output}`,
      )
    }
    if (recipe.notes.length)
      lines.push(`   · not applied: ${recipe.notes.join('; ')}`)
    if (recipe.changes.length === 0 && recipe.notes.length === 0)
      lines.push('   · nothing to change: the bench already matches.')
  }
  // 图片台 / 标签台：有没落成的先点名（11-17 真机）。
  if (context.face === ASSISTANT_V3_FACE_IDS.image && failed > 0)
    lines.unshift(
      `NOT everything landed: ${failed} of ${total} change${total === 1 ? '' : 's'} did not happen (lines marked "not done" below). Tell the creator which ones did not change and why; never say they did.`,
    )
  // 创作者要的值被拒了：这一轮不再出图（循环那道闸），先问清按哪个可选值来。
  if (refused.count > 0) lines.push(ASK_ABOUT_UNLANDED)
  // 交给浏览器落表单的：「现在是什么样」等下一跳按真实快照读回（循环停在 `bench_sync`）。
  if (readback.length)
    return {
      output: lines.join('\n'),
      error: total > 0 && failed === total,
      readback,
      ...unlanded(),
    }
  // 一格表单都没动（全被拒 / 只改了库）：台上就是这一跳的快照，当场写。
  if (context.face === ASSISTANT_V3_FACE_IDS.image)
    lines.push(
      renderImageBenchNow(context.prepared.run.state, context.request.snapshot),
    )
  return {
    output: lines.join('\n'),
    error: total > 0 && failed === total,
    ...unlanded(),
  }
}

/**
 * `bench_sync` 下一跳补上的那一段：按落下之后的真实快照读回（实际值、对不上的原因），图片台再写
 * 「BENCH NOW」与价钱（`run.state` 这一跳由新快照起的，就是表单此刻的样子）。
 */
export function benchReadbackOutput(
  context: V3Context,
  requested: readonly BenchReadbackRequest[],
): { output: string; mismatched: number } {
  const read = readBackBench({
    requested,
    snapshot: context.request.snapshot,
    priorSteps: context.request.priorSteps ?? [],
  })
  const now =
    context.face === ASSISTANT_V3_FACE_IDS.image
      ? `\n${renderImageBenchNow(context.prepared.run.state, context.request.snapshot)}`
      : ''
  return { output: `${read.text}${now}`, mismatched: read.mismatched }
}

/**
 * 画布上的 edit：改库 / 设置 / 记忆照旧当场落；交接当场出卡；画布那几种合成一批交给循环
 * （同一步里几次 edit 再合成一批，浏览器一次落完再接着跑）。
 */
async function* runCanvasEdit(
  context: V3Context,
  changes: readonly EditChange[],
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  const lines: string[] = []
  const ops: Parameters<typeof translateCanvasPieces>[1][number][] = []
  const writes: Parameters<typeof translateCanvasPieces>[2][number][] = []
  const mounts = new Map<string, { card: string; items: VideoLoraMount[] }>()
  const run = context.prepared.run
  let failed = 0
  let total = 0
  for (const [index, change] of changes.entries()) {
    const label = `${index + 1}. ${change.op}`
    total += 1
    if (isLibraryChange(context, change.op)) {
      const result = outcomeOf(yield* runLibraryChange(context, change))
      if (result.error) failed += 1
      lines.push(
        `${label} — ${result.error ? 'not done: ' : ''}${result.output}`,
      )
      // 角色库开着时的提议卡：停在卡上等创作者（同 `runEdit`）。
      if (result.stop)
        return { output: lines.join('\n'), error: false, stop: true }
      continue
    }
    const video = videoLoraChange(change)
    if (video) {
      const card = change.card
      const id = card && context.handles.idOf(card)
      const node = context.nodes.find((candidate) => candidate.id === id)
      if (
        !card ||
        !id ||
        node?.kind !== 'video' ||
        !isH3RunnerModel(node.model) ||
        !node.parameters
      )
        return {
          output:
            'Choose an existing self-hosted H3 video card by its handle. No board changes applied.',
          error: true,
        }
      if (!video.success)
        return {
          output: 'Specify the LoRA name and a weight from 0 to 2.',
          error: true,
        }
      const result = await changeVideoLoras(
        run.userId,
        mounts.get(id)?.items ??
          run.canvasVideoLoras?.get(id)?.at(-1) ??
          node.parameters.values.loras ??
          [],
        video.data,
      )
      if (!result.ok) return { output: result.error, error: true }
      mounts.set(id, { card, items: result.items })
      lines.push(label + ' — ' + loraStepTitle(context, video.data))
      continue
    }
    const piece = toCanvasPiece(context, change)
    if (piece.kind === 'error') {
      failed += 1
      lines.push(`${label} — not done: ${piece.error}`)
      continue
    }
    if (piece.kind === 'edit') ops.push(piece.op)
    else writes.push(piece.entry)
    lines.push(`${label} — sent to the board (see BOARD below).`)
  }
  if (ops.length === 0 && writes.length === 0 && mounts.size === 0)
    return { output: lines.join('\n'), error: total > 0 && failed === total }
  const translated = translateCanvasPieces(context, ops, writes)
  if (!translated.ok) {
    const outcome = outcomeOf(
      yield* refused(
        context,
        ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch,
        TITLE_TEXT[context.language].edit,
        translated.error,
      ),
    )
    lines.push(
      `BOARD — not done, nothing on the board changed: ${outcome.output}`,
    )
    return { output: lines.join('\n'), error: true }
  }
  const batch = translated.batch
  for (const [target, { card, items }] of mounts) {
    // 只让服务端解析出的挂载进入图操作。接力记录只存卡句柄，不把下载地址交给模型。
    run.canvasVideoLoras ??= new Map()
    run.canvasVideoLoras.set(target, [
      ...(run.canvasVideoLoras.get(target) ?? []),
      items,
    ])
    batch.ops.push({
      op: NODE_ASSISTANT_OP_V4_IDS.setParams,
      target,
      params: { loras: items },
    })
    batch.input.ops.push({
      op: ASSISTANT_V3_EDIT_OP_IDS.set,
      card,
      name: null,
      model: null,
      params: null,
    })
  }
  return {
    output: lines.join('\n'),
    error: false,
    canvas: {
      ...batch,
      title: [batch.title, mounts.size ? 'H3 LoRA' : '']
        .filter(Boolean)
        .join(' · '),
    },
  }
}

/** 查到 / 打开的图记进本轮的准入名单：之后 `add_reference 图_N` 才挂得上（旧执行器只认名单里的）。 */
function admitPictures(
  context: V3Context,
  pictures: readonly WorkspacePicture[],
): void {
  for (const picture of pictures)
    if (picture.generationId)
      context.prepared.run.searchIndex.set(picture.generationId, {
        assetId: picture.generationId,
        displayName: picture.label,
        url: picture.url,
        kind: 'image',
      })
}

function ownerOf(context: V3Context): WorkspaceOwner {
  return {
    userId: context.prepared.user.id,
    clerkId: context.clerkId,
    incognito: context.request.incognito === true,
  }
}

/**
 * look：不给名字 = 读板子；给了就逐个打开。认得出的编号（图_N、角色·…、LoRA·…、提示词·…、
 * 对话·…、设置）由工作区打开，其余（ref-N、result-N、sample、附图的名字）交给台上那一套。
 */
export async function* runLook(
  context: V3Context,
  input: LookInput,
  attachedNames: readonly string[],
  latestUserText: string,
  aliases = '',
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  const names = input.names ?? []
  const bench = renderBench(context, attachedNames, latestUserText, aliases)
  if (names.length === 0) return { output: bench, error: false }
  const parts: string[] = []
  const pictures: AssistantV3PictureRef[] = []
  const clips: AssistantV3ClipRef[] = []
  /** 认图要认的：眼前摆上来的之外，还有已在眼前的附图（不再附第二遍，但要认）。 */
  const toTag: AssistantV3PictureRef[] = []
  const benchNames: string[] = []
  let failed = 0
  for (const name of names) {
    // 看屏（10-30）：你眼前那一屏拼成的一张带编号小样图，先看个大概。
    if (isScreenName(name)) {
      // 库开着 = 看库那一屏；没开 = 看台（参考图 + 结果，10-30 owner「整个台一起拼」）。
      const sheet = context.request.libraryView
        ? await buildScreenSheet({
            userId: context.prepared.user.id,
            view: context.request.libraryView,
            signal: context.prepared.run.signal,
          })
        : context.face === ASSISTANT_V3_FACE_IDS.canvas
          ? {
              text: `${ASSISTANT_NEXT_HANDLE_PREFIXES.screen}: on the canvas, look the cards by name (their pictures and clips come with them).`,
              picture: null,
            }
          : await buildBenchScreenSheet({
              userId: context.prepared.user.id,
              ...benchScreenPictures(context),
              signal: context.prepared.run.signal,
            })
      parts.push(sheet.text)
      if (sheet.picture) pictures.push(sheet.picture)
      else failed += 1
      continue
    }
    // 角色页：打开那位的设定全文（look / identity / … / tags）。
    const profilePart =
      context.face === ASSISTANT_V3_FACE_IDS.cards
        ? renderAssistantV3CardsItem(name, context.request.snapshot)
        : null
    if (profilePart) {
      parts.push(profilePart)
      continue
    }
    const handle = parseWorkspaceHandle(name)
    // 附图的名字本身就长得像编号（`图_1588·摘要`）：台上认得的先给台上。
    // ⭐ 只写编号（`图_1553`）也认：附图全名带摘要（`图_1553·masterpi`），模型常只抄前半段。
    const attached = attachedNames.some((attachedName) =>
      isAttachedName(attachedName, name),
    )
    if (!handle || attached) {
      benchNames.push(name)
      // 附着的库图（`图_1610`）：图已在眼前，配方照样读出来（只要文字，⛔ 不再附第二遍）。
      if (handle?.kind === 'picture') {
        const recipe = await openWorkspaceHandle(
          ownerOf(context),
          handle,
        ).catch(() => null)
        if (recipe) {
          parts.push(recipe.text)
          toTag.push(...recipe.pictures)
        }
      } else if (attached && input.tagger) {
        const asset = context.request.mentionedAssets?.find((item) =>
          isAttachedName(item.label ?? item.id, name),
        )
        if (asset) toTag.push({ url: asset.url, label: name })
      }
      continue
    }
    const opened = await openWorkspaceHandle(ownerOf(context), handle).catch(
      () => null,
    )
    if (!opened) {
      failed += 1
      parts.push(
        `${name}: not found. Use find to look it up (numbers look like 图_1624; names like 角色·Name, LoRA·name).`,
      )
      continue
    }
    admitPictures(context, opened.pictures)
    pictures.push(...opened.pictures)
    parts.push(opened.text)
  }
  if (benchNames.length > 0 && context.face === ASSISTANT_V3_FACE_IDS.canvas) {
    // 画布：卡的全文（与镜头带、型号写法）读出来；有图 / 有片的卡、附图、#n 摆到眼前。
    const split = splitCanvasLook(context, benchNames)
    if (split.read.length) {
      const read = outcomeOf(
        yield* executeAssistantV3CanvasCall(
          context,
          ASSISTANT_V3_TOOL_IDS.read,
          { cards: split.read },
        ),
      )
      if (read.error) failed += 1
      parts.unshift(read.output)
    }
    if (split.see.length) {
      const seen = outcomeOf(
        yield* executeAssistantV3CanvasCall(
          context,
          ASSISTANT_V3_TOOL_IDS.look,
          { cards: split.see, question: input.question ?? '' },
        ),
      )
      pictures.push(...(seen.pictures ?? []))
      clips.push(...(seen.clips ?? []))
      parts.push(seen.output)
    }
  } else if (benchNames.length > 0) {
    const call =
      context.face === ASSISTANT_V3_FACE_IDS.lora
        ? executeAssistantV3LoraCall
        : context.face === ASSISTANT_V3_FACE_IDS.cards
          ? executeAssistantV3CardsCall
          : executeAssistantV3ImageCall
    const looked = outcomeOf(
      yield* call(context, ASSISTANT_V3_TOOL_IDS.look, {
        images: benchNames,
        question: input.question ?? '',
      }),
    )
    if (looked.error) failed += 1
    pictures.push(...(looked.pictures ?? []))
    clips.push(...(looked.clips ?? []))
    parts.unshift(looked.output)
  }
  if (input.tagger)
    parts.push(
      await readTaggerFor(context.prepared.user.id, [...pictures, ...toTag]),
    )
  return {
    output: `${parts.join('\n\n')}\n\n${bench}`,
    error: failed === names.length,
    ...(pictures.length
      ? { pictures: pictures.slice(0, ASSISTANT_NEXT_LIMITS.maxLookPictures) }
      : {}),
    ...(clips.length
      ? { clips: clips.slice(0, ASSISTANT_V3_CLIP_LIMITS.maxClips) }
      : {}),
  }
}

const WEB_FIND_KINDS: readonly AssistantNextFindKind[] = [
  ASSISTANT_NEXT_FIND_KIND_IDS.webImages,
  ASSISTANT_NEXT_FIND_KIND_IDS.webVideos,
]

/**
 * find：工作区一次查几类；记忆走 v3 那条（隐身与作用域都在那里）；联网找图 / 找视频走旧执行器
 * 那两步（步骤事件里带整卡，面板把图网格 / 视频卡摆在回答底下，模型只拿 `#n` 那一行）。
 */
export async function* runFind(
  context: V3Context,
  input: FindInput,
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  const query = input.query?.trim() ?? ''
  const kinds = (
    input.kinds?.length ? input.kinds : ASSISTANT_NEXT_FIND_DEFAULT_KINDS
  ) as AssistantNextFindKind[]
  const parts: string[] = []
  const finds: AssistantWebFind[] = []
  let webFailed = 0
  const workspaceKinds = kinds.filter(
    (kind) =>
      kind !== ASSISTANT_NEXT_FIND_KIND_IDS.memories &&
      !WEB_FIND_KINDS.includes(kind),
  )
  if (workspaceKinds.length > 0) {
    const found = await findInWorkspace(ownerOf(context), query, workspaceKinds)
    admitPictures(context, found.pictures)
    parts.push(found.text)
  }
  if (kinds.includes(ASSISTANT_NEXT_FIND_KIND_IDS.memories)) {
    const memories = outcomeOf(yield* searchMemoriesStep(context, query))
    parts.push(`MEMORIES\n${memories.output}`)
  }
  const webKinds = WEB_FIND_KINDS.filter((kind) => kinds.includes(kind))
  for (const kind of webKinds) {
    if (!query) {
      parts.push(`${kind}: needs a query (what to look for on the web).`)
      webFailed += 1
      continue
    }
    const found = outcomeOf(
      yield* runWebFind(
        context,
        kind === ASSISTANT_NEXT_FIND_KIND_IDS.webVideos
          ? ASSISTANT_V3_WEB_VIDEOS_SEARCH_KIND
          : ASSISTANT_V3_WEB_IMAGES_SEARCH_KIND,
        query,
        input.subject ?? null,
      ),
    )
    if (found.error) webFailed += 1
    finds.push(...(found.finds ?? []))
    parts.push(found.output)
  }
  return {
    output: `${parts.join('\n\n')}\n\n${
      finds.length
        ? 'The creator already sees these web finds as cards under your reply; refer to them by #n, never paste their links or image addresses. '
        : ''
    }Open any of these with look (by its number or name).`,
    error: webKinds.length === kinds.length && webFailed === webKinds.length,
    ...(finds.length ? { finds } : {}),
  }
}

export async function* runGenerate(
  context: V3Context,
  input: GenerateInput,
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  if (context.face === ASSISTANT_V3_FACE_IDS.home)
    return {
      output:
        'Nothing is generated on the home page. Open the bench the picture belongs on (open image / tags / video / lora / canvas), set it up there, then generate.',
      error: true,
    }
  if (context.face === ASSISTANT_V3_FACE_IDS.cards)
    return {
      output:
        'The character page does not generate. To make a picture for a character, open the image bench and set it up there.',
      error: true,
    }
  if (context.face === ASSISTANT_V3_FACE_IDS.canvas) {
    if (!input.cards?.length)
      return {
        output:
          'generate on the canvas needs cards: every card to generate, by handle.',
        error: true,
      }
    return outcomeOf(
      yield* executeAssistantV3CanvasCall(
        context,
        input.upscale
          ? ASSISTANT_V3_TOOL_IDS.upscale
          : ASSISTANT_V3_TOOL_IDS.generate,
        { cards: input.cards },
      ),
    )
  }
  const call =
    context.face === ASSISTANT_V3_FACE_IDS.lora
      ? executeAssistantV3LoraCall
      : executeAssistantV3ImageCall
  return outcomeOf(
    yield* call(context, ASSISTANT_V3_TOOL_IDS.generate, {
      label: input.label ?? null,
      say: input.say ?? '',
    }),
  )
}

/** ask：一张问题卡，这一轮停在卡上，答复作为创作者的下一句回来。 */
export async function* runAsk(
  context: V3Context,
  input: AskInput,
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  const references = context.request.snapshot.references?.items ?? []
  const mentioned = context.request.mentionedAssets ?? []
  const pictureUrl = (name: string | null | undefined) => {
    const key = name?.trim().toLowerCase()
    if (!key) return undefined
    const reference = /^ref-(\d+)$/.exec(key)
    if (reference) return references[Number(reference[1]) - 1]?.url
    return mentioned.find(
      (asset) => asset.id === name || asset.label?.trim().toLowerCase() === key,
    )?.url
  }
  const questions = normalizePlanQuestions(
    {
      questions: [
        {
          header: input.header?.trim() || input.question.slice(0, 12),
          question: input.question.slice(
            0,
            ASSISTANT_OPERATOR_LIMITS.maxMessageChars,
          ),
          multiSelect: input.multiSelect ?? false,
          allowOther: input.allowOther ?? true,
          options: input.options.map((option) => {
            const assetUrl = pictureUrl(option.picture)
            return {
              label: option.label,
              description: option.description ?? '',
              recommended: option.recommended ?? false,
              ...(assetUrl ? { assetUrl } : {}),
            }
          }),
        },
      ],
    },
    context.clerkId,
  )
  if (questions.length === 0)
    return {
      output:
        'The question was not shown: it needs at least two options, each with a one-line description.',
      error: true,
    }
  yield { type: ASSISTANT_OPERATOR_EVENTS.ask, questions }
  return {
    output: 'Waiting for the creator to answer.',
    error: false,
    stop: true,
  }
}

/** v3 形状的板子那一条（v3 执行函数从它读找到的图与被指着的片子）。 */
export function boardEntry(
  text: string,
  images: readonly AssistantV3PictureRef[],
): AssistantV3Transcript[number] {
  return {
    type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.board,
    text,
    images: [...images],
  }
}
