import 'server-only'

import { randomUUID } from 'node:crypto'

import { after } from 'next/server'
import {
  APICallError,
  RetryError,
  streamText,
  type ModelMessage,
  type ToolResultPart,
} from 'ai'

import {
  assistantAdapterSupportsImage,
  resolveAssistantFastModelId,
} from '@/constants/assistant'
import {
  ASSISTANT_AUTO_REVIEW_MARK,
  ASSISTANT_OPERATOR_CANVAS_LIMITS,
  ASSISTANT_OPERATOR_EVENTS,
  ASSISTANT_OPERATOR_INTERNAL_ERROR_CODE,
  ASSISTANT_OPERATOR_LIMITS,
  ASSISTANT_OPERATOR_STEP_STATUS_IDS as STATUS,
  ASSISTANT_OPERATOR_STOP_REASONS,
  ASSISTANT_OPERATOR_THOUGHT_LIMITS,
  ASSISTANT_OPERATOR_TOOL_IDS,
  ASSISTANT_OPERATOR_TOOL_VERBS,
} from '@/constants/assistant-operator'
import type { AssistantRouteModel } from '@/constants/assistant-persona'
import { ASSISTANT_PROTOCOL_DOMAIN_IDS } from '@/constants/assistant-protocol'
import {
  ASSISTANT_TURN_RECORD_LIMITS,
  ASSISTANT_TURN_RECORD_OUTCOME_IDS as TURN_OUTCOME,
} from '@/constants/assistant-turn-record'
import {
  ASSISTANT_V3_CLIP_LIMITS,
  ASSISTANT_V3_FACE_IDS,
  ASSISTANT_V3_LIMITS,
  ASSISTANT_V3_TOOL_IDS,
  ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS,
  type AssistantV3Tool,
} from '@/constants/assistant-v3'
import { getGenerationErrorI18nKey } from '@/constants/generation-errors'
import { EXECUTION_WORKER } from '@/constants/execution'
import type { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  AssistantModelCallError,
  isGenerationError,
  ProviderError,
} from '@/lib/errors'
import { CHARACTER_REFLECTION } from '@/constants/cards'
import { CHAT_LEARN_PHRASES } from '@/constants/chat-voice'
import { logger } from '@/lib/logger'
import { type AiFetchTrace, withAiFetchTrace } from '@/lib/ai-gateway'
import { voiceCallRules } from '@/lib/chat-voice'
import { openCharacterImages } from '@/lib/assistant-v3-cards-board'
import { carriedWebFinds } from '@/lib/assistant-web-finds'
import {
  assistantV3HistoryMessages,
  pinnedAssistantV3History,
  planAssistantV3History,
  splitAssistantV3History,
} from '@/lib/assistant-v3-history'
import type { PromptAssistantResponseLanguage } from '@/types'
import type {
  AssistantOperatorEvent,
  AssistantOperatorRequest,
  AssistantOperatorWebSearchResult,
} from '@/types/assistant-operator'
import type { AssistantTurnRecordOutcome } from '@/types/assistant-turn-record'
import type {
  AssistantV3ClipRef,
  AssistantV3PictureRef,
  AssistantV3Transcript,
} from '@/types/assistant-v3'
import {
  recordAssistantTurn,
  type AssistantTurnDraft,
} from '@/features/assistant/services/assistant-turn-record.service'
import { listNextAssistantMemoriesForPrompt } from '@/features/assistant/services/assistant-memory.service'
import {
  chatPlanThoughts,
  createReasoningLines,
} from '@/features/assistant/thought-stream'
import {
  planToolBatches,
  runConcurrently,
} from '@/features/assistant/concurrent-tools'
import {
  LLM_TEXT_PROVIDER_ERROR_CODES,
  isLlmTextNetworkError,
  isLlmTextUpstreamTimeoutMessage,
  toLlmTextProviderError,
  toLlmTextUnreachableError,
  toLlmTextUpstreamTimeoutError,
} from '@/services/llm-text.service'
import {
  getHomeChatCharacterId,
  sanitizePromptCharacter,
} from '@/features/assistant/services/assistant-persona.service'
import { recordNativeSearches } from '@/services/research/assistant-evidence-book.service'
import { maybeDistillTaste } from '@/features/assistant/services/assistant-taste.service'
import {
  recallFindings,
  recallOutingDigests,
  renderFindingsRecall,
  renderOutingDigestsRecall,
} from '@/features/cards/server'
import { loadChatStickers, resolveStickerTokens } from '@/features/cards/server'
import { timeContextFor } from '@/lib/memory-until'
import {
  loadAssistantLastTime,
  loadConversationLastMessageAt,
  renderAssistantLastTime,
} from '@/features/assistant/services/assistant-last-time.service'
import {
  isHomeDraftActive,
  runTurnTriage,
  shouldProjectHomeDraft,
} from '@/features/assistant/services/assistant-triage.service'
import {
  bumpCharacterChatCounters,
  distillConversationEpisodeIfNeeded,
  hydrateCrossSessionCharacterMessages,
  learnCreatorPhrases,
  reflectOnChat,
} from '@/features/cards/server'
import { loadAssistantSkills } from '@/features/assistant/services/assistant-skill.service'
import {
  logAssistantTurnEnd,
  startCallLog,
} from '@/services/kernel/assistant-completion.service'
import {
  loadAssistantV3HistorySummaries,
  scheduleAssistantV3HistorySummary,
} from '@/features/assistant/services/assistant-v3-history.service'
import {
  prepareOperatorTurn,
  runWithOperatorTimeBudget,
  toStepEvent,
  type AssistantOperatorRunOptions,
  type OperatorTurnOptions,
} from '@/features/assistant/services/assistant-operator-turn.service'
import {
  closeRoundV3,
  closeRoundV3BeforeStop,
} from '@/features/assistant/services/assistant-operator-round.service'
import { requestProjectId } from '@/features/assistant/services/assistant-operator-memory.service'
import {
  operatorCacheKey,
  resolveResponseLanguage,
  RESPONSE_LANGUAGE_LABELS,
} from '@/features/assistant/services/assistant-operator-prompt.service'
import { isFatalOperatorToolError } from '@/features/assistant/services/assistant-operator-run.service'
import { loadPicture } from '@/features/assistant/services/assistant-v3-look.service'
import { viewClips } from '@/features/assistant/services/assistant-v3-watch.service'
import { refused } from '@/features/assistant/services/assistant-v3-bench.service'
import {
  priorFindsText,
  seedV3WebFinds,
} from '@/features/assistant/services/assistant-v3-finds.service'
import {
  joinPhrases,
  planSafely,
  settlePlan,
  TITLE_TEXT,
  type V3Context,
} from '@/features/assistant/services/assistant-v3-steps.service'
import {
  landedCanvasResult,
  type CanvasBatch,
} from '@/features/assistant/canvas'
import {
  benchContext,
  benchFaceOf,
  benchReadbackOutput,
  isHomeDraftSnapshot,
  boardEntry,
  renderBench,
  runAsk,
  runEdit,
  runGenerate,
  runFind,
  runLook,
  type BenchResult,
} from '@/features/assistant/bench'
import { benchAliases } from '@/features/assistant/workspace.service'
import {
  ASSISTANT_NEXT_LIMITS,
  ASSISTANT_NEXT_PROMPT_VERSION,
  ASSISTANT_NEXT_TOOL_IDS,
} from '@/features/assistant/constants'
import {
  ASK_ONLY_REFUSAL,
  ASK_ONLY_TURN_REMINDER,
  FINDS_SHOWN,
  findsShownRefusal,
  isAllowedInAskOnlyTurn,
  NO_BENCH_EDIT_REFUSAL,
  NO_BENCH_EDIT_TURN_REMINDER,
  NO_GENERATE_REFUSAL,
  NO_GENERATE_TURN_REMINDER,
  wantsAskOnlyTurn,
  wantsNoBenchEditTurn,
  wantsNoGenerateTurn,
} from '@/features/assistant/ask-gate'
import {
  clearOldToolResults,
  historyMessages,
  hydratePictures,
  isUnpairedToolError,
  lookedPicturesMessage,
  openingUserMessage,
  pairProviderToolParts,
  stripForFallback,
} from '@/features/assistant/messages'
import { isLibraryOp } from '@/features/assistant/library'
import { resolveNextModel, type NextModel } from '@/features/assistant/models'
import {
  buildNextSystemPrompt,
  chatReminder,
  detectMessageLanguage,
  playedCharacterOf,
  turnFactsSection,
  worldNotesSection,
} from '@/features/assistant/prompt'
import { tutorialContext } from '@/features/tutorials/core'
import {
  BUILTIN_SKILLS,
  renderCalledSkills,
  skillsSettingsNote,
} from '@/features/assistant/skills'
import {
  loadTurnState,
  saveTurnState,
  type NextTurnState,
  type PendingBenchEdit,
  type PendingCanvasEdit,
} from '@/features/assistant/state'
import type { BenchReadbackRequest } from '@/features/assistant/bench-readback'
import {
  AskInputSchema,
  assistantNextTools,
  EditInputSchema,
  GenerateInputSchema,
  FindInputSchema,
  LookInputSchema,
  OpenInputSchema,
  parseToolInput,
} from '@/features/assistant/tools'
import {
  openedOutput,
  planOpen,
  type BenchOpening,
} from '@/features/assistant/open'

/**
 * 助手新内核的主循环（总设计第一节的流程图）：
 *
 *   调模型 → 模型要用工具就执行 → 结果原样接在后面 → 再调模型 …… 直到模型不再要工具（说完了）、
 *   停在卡上（问你 / 出图确认）、或创作者按停。⛔ 没有步数上限、⛔ 没有「同一错 N 次就停」。
 *
 * 一次请求最多跑到软线（约 2 分钟）：在两步之间把这一轮的样子存到服务端（`state.ts`），交给浏览器
 * 一张只带轮号的接力条，浏览器自动接着发下一次，从这里接着跑（所有台都接力）。
 *
 * 和 v3 不同的几处（都为了不绊住模型，见 model-interfaces.md）：
 *  · 每一步把模型的**完整回复**原样接回去（思考、签名、自带联网的结果），思路接得上；
 *  · 各家**自带的联网 / 读网页**直接挂上，搜不搜、搜几次模型自己定；
 *  · 看过的图一直留在眼前（超过上限才把最早的换成一行字）；
 *  · 思考档整轮用创作者选的那一档；
 *  · 工具入参宽进（`parseToolInput`），读不懂才回一句哪一格不对，⛔ 不按家族判死。
 *
 * ⛔ 钱闸不变：`generate` 只出确认卡，扳机在创作者手上（owner 11-10：所有台都不替你按）。
 *   出完图助手自己看一轮再说下一步。
 */

const EMPTY_REPLY: Record<PromptAssistantResponseLanguage, string> = {
  chinese: '这一步模型没有给出任何回复。再说一次，或者换个说法。',
  japanese:
    'このステップではモデルから返答がありませんでした。もう一度、または言い方を変えてお願いします。',
  english:
    'The model gave no reply this time. Say it again, or put it another way.',
}

const CONTENT_FILTERED: Record<PromptAssistantResponseLanguage, string> = {
  chinese:
    '这一步被模型服务商的内容审核拦下了。换一个助手模型再试，或者告诉我先避开哪些内容。',
  japanese:
    'このステップはモデル提供元のコンテンツ審査で止められました。モデルを切り替えるか、避けたい内容を教えてください。',
  english:
    "This step was stopped by the model provider's content filter. Switch the assistant to another model, or tell me what to leave out.",
}

const NOT_RUN_AFTER_STOP =
  'Not run: this turn stopped on a card to wait for the creator.'
/** 画布：同一步里前面的 edit 还在落，板子还不是新的样子。 */
const NOT_RUN_WHILE_BOARD_CHANGES =
  'Not run: an edit earlier in this step is still landing on the board. Call it again in your next step if you still need it.'
/** 工作台：同一步里 edit 之后的别的调用 —— 等表单读回了再说（出图更不能拿没读回的配方出）。 */
const NOT_RUN_WHILE_BENCH_LANDS =
  'Not run: an edit earlier in this step is still landing on the bench; its result will read back what the form really shows. Call it again in your next step if you still need it.'
/** 工作台那一批交出去了、接力条没存下：落没落这一跳不知道。 */
const BENCH_LANDING_UNKNOWN =
  'Sent to the bench; whether the form took these values is NOT known yet. Do not tell the creator they changed — say you set them and ask them to check, or look at the bench again in the next step.'
/** 画布那一批交出去了、接力条没存下：落没落这一跳不知道。 */
const LANDING_UNKNOWN =
  'BOARD — sent to the board; whether it landed is not known yet. Look at the cards you changed before you build on them.'
/** 同一步里改动没落下还出图，确认卡上就是旧配方（评测里撞见过）。 */
/** 开台（第 9e 步）：同一步里排在 `open` 后面的调用 —— 到了新台再做。 */
const NOT_RUN_AFTER_OPEN =
  'Not run: you opened another bench in this step. Do it there, after the result shows the new bench.'
/** 没台却要改表单 / 出图（`benchlessRefusal`）：引模型自己开台，到了接着做。 */
const BENCHLESS_REFUSAL =
  'Not run: no bench is open, so there is no form to change and nothing to generate here. Open the bench this belongs on yourself with open (image, tags, video, lora or canvas) — the result is the new bench, and you carry on there in this same turn: make the change, and generate if they asked for a picture. Do not tell the creator to go there and ask again. If it is unclear which bench (an aspect ratio exists on both image and video), ask once with an ask card first. Library, settings and memory edits work without a bench: send those in an edit of their own.'
/** 接力条没存下：这一次开不了台。 */
const OPEN_NOT_KEPT =
  'Could not open it right now. Tell the creator which bench to switch to, or carry on here.'
/**
 * 同一调用原样再来、而且上次失败之后**一步都没做成**（台上没变）→ 不跑（owner「同类失败两次停」，
 * 10-27 标签台真机：同样的设选项被拒了还连发两轮）。⚠ 中间有一步做成就放行：选完模型再设规格
 * 是对的重试（`REJECT.repeatedStep` 头注同一条理由）。软拦：不记红行、不断回合，只把话说给模型。
 */
const NOT_RUN_REPEATED_FAILURE =
  'Not run: you made this exact call already this turn, it failed, and nothing has gone through since — it would fail the same way. Do not repeat it: change what the failure points at, or tell the creator plainly what did not work. It failed with: '

/**
 * 这一轮里创作者要的表单值有没落成的（规划器拒了 / 浏览器落下后读回对不上）→ 这一轮不发起生成
 * 确认（11-18 真机：「比例 7:3、9 张，准备生成」两格都被拒，她一句话没说就弹了确认卡，卡上是旧值）。
 * ⭐ 确定性的闸，⛔ 不只靠提示词：没落成的先讲清、问按哪个可选值来，创作者答了（下一轮）再出图。
 * 软拦：不记红行（那几格的红行已经在了），只把话说给模型。
 */
const NOT_RUN_UNLANDED_REQUEST =
  'Not shown: earlier this turn a value the creator asked for did not land on the bench, so the confirmation would show old values. Do not call generate again this turn. Reply now: for each refused field say what they asked for, what it still is, and which options it takes (display names, never ids), and ask which option to use.'

const NOT_RUN_AFTER_FAILED_EDIT =
  'Not shown: an edit earlier in this step did not land, so the bench is not what you meant to generate. Fix that edit first, then call generate again.'

const NEXT_HISTORY_WINDOW = {
  maxChars: ASSISTANT_NEXT_LIMITS.maxHistoryChars,
  maxMessages: ASSISTANT_NEXT_LIMITS.maxHistoryMessages,
  blockTurns: ASSISTANT_NEXT_LIMITS.historyBlockTurns,
} as const

/**
 * 记得的事（第 6 步，owner 10-23）：「关于你」+ 角色页上开着的那位自己那份。隐身不读；读不出来就当没有
 * （记忆是锦上添花，⛔ 掀翻这一轮）。
 */
async function nextMemories(
  userId: string,
  clerkId: string,
  request: AssistantOperatorRequest,
  chatCharacterId: string | null,
  options: { query?: string | null; craft: boolean },
) {
  if (request.incognito === true) return []
  try {
    return await listNextAssistantMemoriesForPrompt(userId, {
      // 和角色聊天：读的是正在聊的那位那份（第 7a 步 D）；否则角色页上开着的那位。
      characterCardId:
        chatCharacterId ?? request.snapshot.cards?.open?.id ?? null,
      // 画布：这个项目自己那份（第 9a 步）。
      projectId:
        request.domain === ASSISTANT_V3_FACE_IDS.canvas
          ? requestProjectId(request)
          : null,
      query: options.query ?? null,
      craft: options.craft,
      limit: ASSISTANT_NEXT_LIMITS.maxMemoriesInPrompt,
    })
  } catch (error) {
    logger.warn('assistant next memories not loaded', {
      userId: clerkId,
      error: error instanceof Error ? error.message : String(error),
    })
    return []
  }
}

/** 模型「开始出东西」的那几种分片（量第一个分片等了多久）。 */
const OPENING_PARTS: ReadonlySet<string> = new Set([
  'reasoning-delta',
  'text-delta',
  'tool-input-start',
  'tool-call',
])

/**
 * 调用日志里的 HTTP 那两格：`httpStatuses` 不止一格 = SDK 被拒后退避重发过（看是 429 还是 5xx）；
 * `headersMs` 远小于 `ttftMs` = 厂商早就接了单、慢在出第一个分片（11-18「首页首句等两分钟」）。
 * ⚠ worker 一行最多收 24 格（`LLM_CALL_LOG_MAX_FIELDS`），这里只加两格。
 */
function fetchTraceNote(
  trace: AiFetchTrace | null,
): Record<string, string | number> {
  if (!trace || trace.statuses.length === 0) return {}
  return {
    httpStatuses: trace.statuses
      .join(',')
      .slice(0, EXECUTION_WORKER.LLM_CALL_LOG_MAX_STRING),
    ...(trace.headersMs === null ? {} : { headersMs: trace.headersMs }),
  }
}

interface NextTurnRecording {
  turn?: Omit<AssistantTurnDraft, 'request' | 'outcome' | 'errorCode'>
  ending?: AssistantTurnRecordOutcome
  /**
   * 这一跳的计时与规模（11-11「等第一个字太久」）：收尾时打一行 `turnEnd`，线上才看得到
   * 「准备 / 先想一步 / 第一个字」各花了多久（原来只有每次模型调用的总时长）。
   */
  timing: {
    startedAt: number
    /** 开跑到第一次模型调用发出去（含下面的先想一步）。 */
    prepMs?: number
    /** 没台和角色聊时回之前想的那一步（没想 = 缺席）。 */
    planMs?: number
    /** 开跑到第一段正文发给浏览器。 */
    firstTextMs?: number
    calls: number
    inputTokens: number
    turn?: string
    hop?: number
    domain?: string
    adapterType?: string
    modelId?: string
    chat?: boolean
  }
}

export async function* runAssistantNext(
  clerkId: string,
  request: AssistantOperatorRequest,
  options: AssistantOperatorRunOptions = {},
): AsyncIterable<AssistantOperatorEvent> {
  const recording: NextTurnRecording = {
    timing: { startedAt: Date.now(), calls: 0, inputTokens: 0 },
  }
  let outcome: AssistantTurnRecordOutcome = TURN_OUTCOME.aborted
  let errorCode: string | undefined
  try {
    for await (const event of runWithOperatorTimeBudget(
      options,
      (turnOptions) =>
        runNextTurn(
          clerkId,
          request,
          turnOptions,
          recording,
          options.routeModel,
          options.turnId,
        ),
    )) {
      outcome = turnOutcomeOf(event, recording, outcome)
      if (event.type === ASSISTANT_OPERATOR_EVENTS.error)
        errorCode = event.errorCode
      yield event
    }
  } catch (error) {
    outcome = TURN_OUTCOME.error
    errorCode = isGenerationError(error)
      ? error.errorCode
      : ASSISTANT_OPERATOR_INTERNAL_ERROR_CODE
    throw error
  } finally {
    // 每一跳收尾都记一笔（过程记录表，与 v3 同一张）：⛔ 不等、不抛；隐身那一轮不记。
    const turn = recording.turn
    if (turn && !request.incognito)
      recordAssistantTurn({
        ...turn,
        request,
        outcome,
        ...(errorCode ? { errorCode } : {}),
      })
    // 只有数，没有内容：隐身那一轮也打。还没走到模型那一步就收了的（请求坏了）不打。
    const { startedAt, ...timing } = recording.timing
    if (timing.domain)
      logAssistantTurnEnd({
        ...timing,
        outcome,
        wallMs: Date.now() - startedAt,
      })
  }
}

function turnOutcomeOf(
  event: AssistantOperatorEvent,
  recording: NextTurnRecording,
  current: AssistantTurnRecordOutcome,
): AssistantTurnRecordOutcome {
  if (event.type === ASSISTANT_OPERATOR_EVENTS.done)
    return recording.ending ?? TURN_OUTCOME.done
  if (event.type === ASSISTANT_OPERATOR_EVENTS.error) return TURN_OUTCOME.error
  if (event.type !== ASSISTANT_OPERATOR_EVENTS.stopped) return current
  switch (event.reason) {
    case ASSISTANT_OPERATOR_STOP_REASONS.timeBudget:
    case ASSISTANT_OPERATOR_STOP_REASONS.canvasSync:
    case ASSISTANT_OPERATOR_STOP_REASONS.benchSync:
      return TURN_OUTCOME.relay
    case ASSISTANT_OPERATOR_STOP_REASONS.awaitingConfirm:
      return TURN_OUTCOME.awaitingConfirm
    case ASSISTANT_OPERATOR_STOP_REASONS.tokenBudget:
      return TURN_OUTCOME.tokenBudget
    default:
      return TURN_OUTCOME.aborted
  }
}

/** 浏览器带回来的接力条：v3 形状的本轮记录，只有板子那一条、只带轮号。 */
/** 这一跳接的是哪一轮（浏览器带回来的接力条上的轮号）；新开的一轮回 `null`。 */
export function relayTurnIdOf(
  request: AssistantOperatorRequest,
): string | null {
  return relayTokenOf(request)?.id ?? null
}

function relayTokenOf(request: AssistantOperatorRequest) {
  const head = request.v3?.transcript?.[0]
  return head?.type === ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.board && head.turn
    ? head.turn
    : null
}

function relayToken(turnId: string, hop: number): AssistantV3Transcript {
  return [
    {
      type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.board,
      text: '',
      images: [],
      turn: { id: turnId, hop },
    },
  ]
}

/**
 * SDK 自己重发（`maxRetries`）后抛的是 `RetryError`（「Failed after 3 attempts. Last error: …」）：
 * 它**没有状态码、没有 cause**，下面每一道认原因的闸都认不出它 —— 过载 503 / 限流 429 连发三次失败，
 * 一律落成兜底的「AI 提供商错误」（11-19 Gemini 4 Argon 想了 165 秒后报的就是这一句）。
 * ⭐ 认原因一律看最后那一次的真错。
 */
function unwrapSdkRetry(error: unknown): unknown {
  return RetryError.isInstance(error) ? error.lastError : error
}

/** 第一次调用就被厂商拒掉（参数、工具、接口不认）：值得换成保守接法再试。key / 额度 / 限流不算。 */
function isRejectedByProvider(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false
  const status = error.statusCode
  return (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    ![401, 402, 403, 408, 429].includes(status)
  )
}

/**
 * 厂商的真话在 responseBody 里（`message` 往往只有一句 `Forbidden`）：拿它按出图同一张
 * 码表认原因，认出来就带上对应文案（余额 / key / 限流…），⛔ 不再一律「模型调用失败」。
 */
function providerReasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (!APICallError.isInstance(error) || !error.responseBody) return message
  try {
    const body = JSON.parse(error.responseBody) as unknown
    const reason =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).error
        : undefined
    if (typeof reason === 'string') return `${message}: ${reason}`
    if (typeof reason === 'object' && reason !== null) {
      const inner = (reason as Record<string, unknown>).message
      if (typeof inner === 'string') return `${message}: ${inner}`
    }
  } catch {
    // 不是 JSON：原样截一段。
  }
  return `${message}: ${error.responseBody.slice(0, 300)}`
}

function toProviderError(
  provider: AI_ADAPTER_TYPES,
  modelId: string,
  error: unknown,
): unknown {
  if (error instanceof ProviderError || isFatalOperatorToolError(error))
    return error
  const status = APICallError.isInstance(error) ? error.statusCode : undefined
  const message = providerReasonOf(error)
  logger.warn('assistant next model call failed', { provider, status, message })
  // 认得出原因（余额 / key / 限流 / 暂时不可用 …）：照 llm-text 同一张码表记，并带上是哪一家，
  // 过程记录与界面都分得开。认不出的照旧带厂商原话（原话常是唯一的线索）。
  if (status !== undefined) {
    const classified = toLlmTextProviderError(status, message, {
      adapterType: provider,
      modelId,
    })
    if (classified.errorCode !== LLM_TEXT_PROVIDER_ERROR_CODES.failed)
      return new AssistantModelCallError(classified, provider, modelId)
  }
  // 没状态码的两类（11-05：别再一律落成「AI 提供商超时」）：
  //   · 连不上 / 流读到一半连接断了 → 「和 X 的连接断了」，不是 key 的问题；
  //   · 厂商原话写着超时（流里的 error 事件）→ 「X 那边超时」。
  // 我们自己的时限（`hardMs`）不走这里：那一层在 `runWithOperatorTimeBudget` 单独报。
  if (status === undefined && isLlmTextNetworkError(error))
    return new AssistantModelCallError(
      toLlmTextUnreachableError({
        adapterType: provider,
        modelId,
        cause: message,
      }),
      provider,
      modelId,
    )
  if (status === undefined && isLlmTextUpstreamTimeoutMessage(message))
    return new AssistantModelCallError(
      toLlmTextUpstreamTimeoutError({
        adapterType: provider,
        modelId,
        detail: message,
      }),
      provider,
      modelId,
    )
  const i18nKey = getGenerationErrorI18nKey(message, {
    hasReferenceImage: false,
  })
  return new ProviderError(provider, message, {
    ...(status === undefined ? {} : { status }),
    ...(i18nKey ? { i18nKey } : {}),
  })
}

interface ClientCall {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: unknown
}

interface SearchStep {
  readonly id: string
  readonly title: string
  readonly query: string
}

function queryOf(input: unknown): string {
  if (typeof input === 'string') {
    try {
      return queryOf(JSON.parse(input) as unknown)
    } catch {
      return input
    }
  }
  if (typeof input === 'object' && input !== null) {
    const record = input as Record<string, unknown>
    if (typeof record.query === 'string') return record.query
    if (typeof record.url === 'string') return record.url
    if (typeof record.action === 'object') return queryOf(record.action)
  }
  return ''
}

/**
 * 入参读不懂的调用，SDK 会自己在回复里补一条报错结果；我们随后还要交回自己的那条（说清哪里
 * 不对），两条同 id 的结果厂商会拒收（Claude：each tool_use must have a single result）。
 * 所以 SDK 补的那条拿掉，只留我们的。
 */
function withoutSdkResults(
  messages: readonly ModelMessage[],
  calls: readonly { toolCallId: string }[],
): ModelMessage[] {
  const ours = new Set(calls.map((call) => call.toolCallId))
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role !== 'tool') return [message]
    const content = message.content.filter(
      (part) => part.type !== 'tool-result' || !ours.has(part.toolCallId),
    )
    return content.length > 0 ? [{ ...message, content }] : []
  })
}

const KNOWN_TOOLS: ReadonlySet<string> = new Set(
  Object.values(ASSISTANT_NEXT_TOOL_IDS),
)

/** 本轮记录那一列用 v3 的工具枚举（线格式不变）：`find` 记成 `search_library`，认不出的记成 `read`。 */
function transcriptTool(name: string): AssistantV3Tool {
  if (name === ASSISTANT_NEXT_TOOL_IDS.find)
    return ASSISTANT_V3_TOOL_IDS.searchLibrary
  return (
    KNOWN_TOOLS.has(name) ? name : ASSISTANT_V3_TOOL_IDS.read
  ) as AssistantV3Tool
}

/**
 * 按角色跨会话累计发言计数（方案 B 切片 2）：响应发完后在 `after` 里原子推进 `pv.chatCounters`，
 * 跨短会话攒够间隔即触发学说法（每 8 句）或反思（每 20 句），并自动往前补读该角色最近几段会话的原料。
 * ⛔ 不拖慢当前轮，失败只记日志。
 */
function trackCharacterGrowthAfterTurn(input: {
  userId: string
  cardId: string
  messages: AssistantOperatorRequest['messages']
  assistant: Parameters<typeof reflectOnChat>[0]['assistant']
  conversationId?: string | undefined
}) {
  const work = async () => {
    const bumped = await bumpCharacterChatCounters({
      userId: input.userId,
      cardId: input.cardId,
    })
    if (!bumped || (!bumped.shouldLearn && !bumped.shouldReflect)) return
    const targetMessages = bumped.shouldReflect
      ? CHARACTER_REFLECTION.readMessages
      : CHAT_LEARN_PHRASES.readUserLines * 2
    const hydrated = await hydrateCrossSessionCharacterMessages({
      userId: input.userId,
      cardId: input.cardId,
      ...(input.conversationId
        ? { currentConversationId: input.conversationId }
        : {}),
      currentMessages: input.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      targetMessages,
    })
    if (bumped.shouldLearn) {
      const said = hydrated
        .filter((message) => message.role === 'user')
        .map((message) => message.content)
      await learnCreatorPhrases({
        userId: input.userId,
        cardId: input.cardId,
        said,
        assistant: input.assistant,
      })
    }
    if (bumped.shouldReflect) {
      await reflectOnChat({
        userId: input.userId,
        cardId: input.cardId,
        messages: hydrated,
        assistant: input.assistant,
        ...(input.conversationId
          ? { conversationId: input.conversationId }
          : {}),
      })
    }
  }
  try {
    after(work)
  } catch (error) {
    // 不在请求里（单测 / 脚本）：不阻塞当前轮。
    logger.warn('assistant next character growth not scheduled', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 新会话首句在后台懒收口上一段与该角色的对话为跨会话 Episode（方案 B 切片 2）。 */
function distillEpisodeAfterTurn(
  input: Parameters<typeof distillConversationEpisodeIfNeeded>[0],
) {
  try {
    after(() => distillConversationEpisodeIfNeeded(input))
  } catch (error) {
    logger.warn('assistant next character episode not scheduled', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 响应发完之后看一眼要不要提炼口味（`maybeDistillTaste` 自己判攒够没有）。 */
function distillTasteAfterTurn(input: Parameters<typeof maybeDistillTaste>[0]) {
  try {
    after(() => maybeDistillTaste(input))
  } catch (error) {
    logger.warn('assistant next taste distill not scheduled', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/**
 * 没台的那一轮 = 和现在这位聊（用户 10-26 / 11-18：开台能干活、没台聊天，⛔ 开关）：把设置里那位记成这一轮的
 * 会话角色，记忆按她记、按故事摘要。会话自己盖过章的旧聊天照它自己的。读不出来就照默认助手答（⛔ 掀翻这一轮）。
 */
async function homeChatCharacter(clerkId: string): Promise<string | null> {
  try {
    return await getHomeChatCharacterId(clerkId)
  } catch (error) {
    logger.warn('assistant next home chat character not loaded', {
      userId: clerkId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

async function* runNextTurn(
  clerkId: string,
  initialRequest: AssistantOperatorRequest,
  options: OperatorTurnOptions,
  recording: NextTurnRecording,
  routeModel?: AssistantRouteModel,
  requestedTurnId?: string,
): AsyncIterable<AssistantOperatorEvent> {
  const signal = options.signal
  if (signal.aborted) {
    yield {
      type: ASSISTANT_OPERATOR_EVENTS.stopped,
      reason: ASSISTANT_OPERATOR_STOP_REASONS.aborted,
    }
    return
  }
  // 片子由浏览器抽好帧随 `videoClips` 上来；附件里的视频不交给准备那一步（同 v3）。
  /**
   * 首页带着一份小配方（第 9g 步）：对话里直接出图。台上那一套（改法、确认卡、出图那一枪）照图片台走，
   * 会话仍记在首页（`workspaceKey` 不变）；系统提示那一段按首页写。
   */
  const isHome = initialRequest.domain === ASSISTANT_PROTOCOL_DOMAIN_IDS.home
  const homeDraft = isHome && isHomeDraftSnapshot(initialRequest.snapshot)
  /**
   * ⭐ 这一轮能做什么只有一条规则（owner 11-18 去掉「聊天 / 工作」手动切换）：有可操作的台（图片 / 标签 /
   *   视频 / LoRA 台、画布、角色页、首页带小配方）= 那台允许的全部工具；没有台 = 除了改表单和出图（没有台可改）
   *   都照旧，要台就自己开台、到了接着做（`benchlessRefusal`；首页带小配方照图片台跑，所以工具那一头「脸是首页」
   *   就是没台）。选没选角色都一样 —— 角色只管口吻与设定段。
   *   ⚠ 请求里的 `chatMode` 已废弃，一律不读。
   * ⭐ 「有没有台可操作」（`onBench`）与「是不是在首页和角色聊天」（`isHome`）分开：首页默认挂着小配方
   *   （`HomeDraftBench`）方便随时在对话里出图，但不该短路首页的角色聊天栈（心情、多气泡、见闻、故事摘要、
   *   角色记忆读写）。人设在工作台上照旧由 `playSettingsCharacter` 读。
   */
  const onBench = homeDraft || !isHome
  const homeChatCharacterId =
    isHome && !initialRequest.chatCharacterId
      ? await homeChatCharacter(clerkId)
      : null
  const audioMediaAttachments = (initialRequest.mediaAttachments ?? []).filter(
    (item) => item.kind === 'audio',
  )
  const benchAcceptsAudioRef =
    initialRequest.domain === ASSISTANT_PROTOCOL_DOMAIN_IDS.video ||
    initialRequest.domain === ASSISTANT_PROTOCOL_DOMAIN_IDS.canvas
  const request: AssistantOperatorRequest = {
    ...initialRequest,
    ...(homeChatCharacterId ? { chatCharacterId: homeChatCharacterId } : {}),
    ...(homeDraft ? { domain: ASSISTANT_PROTOCOL_DOMAIN_IDS.image } : {}),
    ...(initialRequest.mediaAttachments
      ? {
          mediaAttachments: initialRequest.mediaAttachments.filter(
            (item) =>
              item.kind !== 'video' &&
              !(benchAcceptsAudioRef && item.kind === 'audio'),
          ),
        }
      : {}),
  }
  const prepared = await prepareOperatorTurn(clerkId, request, signal, {
    skipPriorRounds: true,
    homeDraft,
    playSettingsCharacter: !isHome,
    ...(routeModel ? { routeModel } : {}),
  })
  // 视频台 / 画布附上的音频用于挂参考音（add_audio 等），跳过 Gemini 媒体理解闸后还原回请求供板子与执行器认领。
  if (benchAcceptsAudioRef && audioMediaAttachments.length > 0) {
    request.mediaAttachments = audioMediaAttachments
  }
  const { user, persona, rules, route, run, modelId } = prepared
  /** 她是哪位角色（有没有台都一样）：卡、世界书、表情包、每轮末尾那句提醒、她那份记忆都跟着。 */
  const character = playedCharacterOf(persona)
  /**
   * 首页（没进具体工作台）、又用着角色 = 和她聊的那一轮：回之前先想一步（`planChatTurn`）、想起见闻与话题小结、
   * 一行一个气泡、故事向摘要、记忆默认记在她身上。进具体工作台的那一轮 ⛔ 这些（每改一次比例多等一次模型）。
   */
  const chat = isHome ? character : null
  /**
   * 她说的那几段带记号（②c-2）：在聊天 = 界面拆成一行一个气泡；用着角色 = 🔊 开着时念出来
   * （聊天整段念、开着台只念首尾段）。
   */
  const chatReply = {
    ...(chat ? { chat: true as const } : {}),
    ...(persona.characterCardId ? { spoken: true as const } : {}),
  }
  const face = benchFaceOf(request.domain)
  const resolved = modelId
    ? resolveNextModel(route, modelId, { extendedCache: Boolean(chat) })
    : null
  // 板子画不出来（LoRA 台没带 LoRA 那一块、角色页没带角色、画布没带画面）：各台宿主都会带，缺了是请求坏了。
  const benchReady =
    face === ASSISTANT_V3_FACE_IDS.lora
      ? Boolean(request.snapshot.loras)
      : face === ASSISTANT_V3_FACE_IDS.cards
        ? Boolean(request.snapshot.cards)
        : face === ASSISTANT_V3_FACE_IDS.canvas
          ? Boolean(request.snapshot.canvas)
          : true
  if (!face || !resolved || !modelId || !benchReady) {
    // 旧内核第 9c 步已删，⛔ 没有退路：说清是哪一样没对上（厂商都在 `resolveNextModel` 里）。
    logger.warn('assistant next cannot run this request', {
      userId: clerkId,
      domain: request.domain,
      face,
      adapterType: route.adapterType,
      benchReady,
    })
    yield {
      type: ASSISTANT_OPERATOR_EVENTS.error,
      error: 'The assistant cannot work on this page yet',
      errorCode: ASSISTANT_OPERATOR_INTERNAL_ERROR_CODE,
    }
    return
  }
  run.skipReferenceReview = true
  run.mainModelLooks = true
  run.nextKernel = true
  const language = resolveResponseLanguage(request, persona)
  /** 同厂商快档（owner 2026-12-01 授权）：用于聊天前哨 / 摘要 / 反思 / 学说法 / 口味提炼，⛔ 跨厂商。 */
  const fastModelId = resolveAssistantFastModelId(route.adapterType, modelId)
  const promptFace = homeDraft ? ASSISTANT_V3_FACE_IDS.home : face

  const token = relayTokenOf(request)
  const { turns, latest } = splitAssistantV3History(request.messages)
  /** 当轮明确检测到的回复语种（仅 `language === 'ui'` 时按用户刚发这句覆盖，供 L3 贴脸锚定与前哨同语种输出）。 */
  const turnReplyLanguage =
    persona.language === 'ui' ? detectMessageLanguage(latest) : language
  // 新对话的第一句（第 3 批「人味」）：读一次上次停在哪，她跟你这句有关才提。
  const firstMessage =
    !token &&
    request.incognito !== true &&
    request.messages.filter((message) => message.role === 'user').length === 1
  const draftActive = homeDraft && isHomeDraftActive(request.snapshot)
  const hasAttachments =
    (request.mentionedAssets?.length ?? 0) > 0 ||
    (request.mediaAttachments?.length ?? 0) > 0 ||
    (request.videoClips?.length ?? 0) > 0
  const lastTimePromise = firstMessage
    ? loadAssistantLastTime(user.id, request.conversationId, chat?.id ?? null)
    : Promise.resolve(null)
  const convLastAtPromise =
    !token && !firstMessage && request.incognito !== true
      ? loadConversationLastMessageAt(user.id, request.conversationId)
      : Promise.resolve(null)
  const lastMessageAtPromise: Promise<Date | string | null> = firstMessage
    ? lastTimePromise.then((lt) => lt?.updatedAt ?? null)
    : convLastAtPromise
  lastMessageAtPromise.catch(() => undefined)
  /**
   * 轻认知前哨（System 1，方案 B 切片 4）：
   * - 具体工作台与自动复核确定性直通 `craft`，零延迟；
   * - 首页有角色：复用 `planChatTurn`，一次同厂商快档（2.5s 超时降级）产出 `intent + memoryQuery + 情绪潜台词`；
   * - 首页无角色：轻量前哨判 `intent + memoryQuery`；
   * - 新开一轮立刻起，和 Wave 1 数据库读取并发跑；Wave 2（语义记忆 / 见闻 / 话题小结）吃前哨重写后的 query 与意图态。
   */
  const promptCharacter = chat ? sanitizePromptCharacter(persona) : null
  const planStartedAt = Date.now()
  const startTriage = () =>
    runTurnTriage({
      userId: user.id,
      isHome,
      latestUserText: latest,
      messages: request.messages,
      character:
        chat && promptCharacter
          ? {
              cardId: chat.id,
              name: persona.name ?? promptCharacter.name,
              prompt: promptCharacter,
            }
          : null,
      assistant: { route, modelId: fastModelId },
      signal,
      save: request.incognito !== true,
      cacheKey: operatorCacheKey(run, 'chatMood'),
      ...(request.timeZone ? { timeZone: request.timeZone } : {}),
      ...(turnReplyLanguage
        ? { outputLanguage: RESPONSE_LANGUAGE_LABELS[turnReplyLanguage] }
        : {}),
      lastMessageAt: lastMessageAtPromise,
      hasActiveDraft: draftActive,
      hasAttachments,
    }).finally(() => {
      recording.timing.planMs = Date.now() - planStartedAt
    })
  const earlyTriage = token ? null : startTriage()
  // 下面的读取先抛了的话这个 promise 没人等：接住，⛔ 冒成未处理的拒绝（真等它时照样抛）。
  earlyTriage?.catch(() => undefined)
  const historyOwner = {
    userId: user.id,
    clerkId,
    conversationId: request.conversationId,
    incognito: request.incognito === true,
  }
  /**
   * Wave 1：不依赖前哨结果的读取全部并发（并与前哨并行），消除串行等待。
   */
  const [saved, skills, aliases, summaries, lastTime, stickers, lastMessageAt] =
    await Promise.all([
      token ? loadTurnState(user.id, token.id) : null,
      // 这个人眼前的技能（内置 + 改版 / 关掉 + 自己写的，第 7b 步）；读不出来就只有内置的。
      loadAssistantSkills(user.id).catch((error) => {
        logger.warn('assistant skills load failed, using built-ins', {
          userId: clerkId,
          error: error instanceof Error ? error.message : String(error),
        })
        return [...BUILTIN_SKILLS]
      }),
      // 台上的参考图 / 结果各自是哪一张（ref-N / result-N ↔ 图_N），每一跳现读。
      benchAliases(user.id, request.snapshot).catch(() => ''),
      token ? null : loadAssistantV3HistorySummaries(historyOwner),
      lastTimePromise,
      // 4d：她手上能发的表情包（用着角色就带，有没有台都一样；一次库读，与前哨并着跑）。
      character && request.incognito !== true
        ? loadChatStickers(user.id, character.id).catch(() => null)
        : null,
      lastMessageAtPromise,
    ])
  if (token && !saved)
    logger.warn('assistant next relay state missing, starting the turn again', {
      userId: clerkId,
      turnId: token.id,
    })
  const turnId = saved?.turnId ?? requestedTurnId ?? randomUUID()
  const hop = saved
    ? Math.min(saved.hop + 1, ASSISTANT_TURN_RECORD_LIMITS.maxHops)
    : 1
  Object.assign(recording.timing, {
    turn: turnId.slice(0, 8),
    hop,
    domain: request.domain,
    adapterType: route.adapterType,
    modelId,
    chat: Boolean(chat),
  })

  const latestUserText = saved?.latestUserText ?? latest
  // 前哨收口（上面已经和 Wave 1 并行跑了）；接力条丢了的那一跳在这里补跑。
  const triage = earlyTriage
    ? await earlyTriage
    : saved
      ? null
      : await startTriage()
  const mood = triage?.mood ?? null
  // 她决定不回（owner 10-31：界面上什么都不显示，你再发一句她连着前面一起看；纯 chat 态且真不高兴才作数）。
  if (mood?.plan.reply === 'none') {
    recording.ending = TURN_OUTCOME.quiet
    yield { type: ASSISTANT_OPERATOR_EVENTS.done }
    return
  }
  const turnIntent =
    triage?.intent ?? (isHome ? (draftActive ? 'mixed' : 'chat') : 'craft')
  const isAutoReview = latestUserText
    .trim()
    .startsWith(ASSISTANT_AUTO_REVIEW_MARK)
  const projectDraft =
    !homeDraft ||
    shouldProjectHomeDraft({
      intent: turnIntent,
      draftActive,
      isAutoReview,
      fallbackWithAttachments: triage?.source === 'fallback' && hasAttachments,
    })
  const hideHomeDraft = homeDraft && !projectDraft
  const craftMemories = !isHome || projectDraft
  const recallQuery = triage?.memoryQuery || latestUserText
  const includeChatRecalls =
    Boolean(chat) &&
    !saved &&
    request.incognito !== true &&
    turnIntent !== 'craft'

  /**
   * Wave 2（方案 B 切片 3 + 4）：吃到前哨的 `memoryQuery` 指代重写与 `intent` 后并发召回记忆 / 见闻 / 话题小结；
   * 接力跳（`saved` 存在）直接复用首跳冻住的开场消息，不再重复查库与向量索引。
   */
  const [memories, findings, digests] = saved
    ? [[], [], []]
    : await Promise.all([
        nextMemories(
          user.id,
          clerkId,
          request,
          chat?.id ?? request.snapshot.cards?.open?.id ?? character?.id ?? null,
          { query: recallQuery, craft: craftMemories },
        ),
        includeChatRecalls && chat
          ? recallFindings({
              userId: user.id,
              cardId: chat.id,
              text: recallQuery,
            })
          : [],
        includeChatRecalls && chat
          ? recallOutingDigests({
              userId: user.id,
              cardId: chat.id,
              text: recallQuery,
            })
          : [],
      ])
  /**
   * 用着角色：按角色跨会话累计计数推进学说法 / 后台反思（响应发完后在 `after` 里跑，⛔ 拖慢这一轮）；
   * 新会话首句同时在后台懒收口上一段与该角色的对话为跨会话 Episode。
   */
  if (character && !saved && request.incognito !== true) {
    trackCharacterGrowthAfterTurn({
      userId: user.id,
      cardId: character.id,
      messages: request.messages,
      assistant: { route, modelId: fastModelId },
      conversationId: request.conversationId,
    })
  }
  if (
    firstMessage &&
    chat &&
    lastTime?.conversationId &&
    !saved &&
    request.incognito !== true
  ) {
    distillEpisodeAfterTurn({
      userId: user.id,
      cardId: chat.id,
      characterName: persona.name ?? chat.name,
      conversationId: lastTime.conversationId,
      assistant: { route, modelId: fastModelId },
      cacheKey: operatorCacheKey(run, 'episode'),
    })
  }
  // 没台和她聊的「我的想法」= 刚才想的那一步（`chatPlanThoughts` 头注），纯 craft/lookup 时不抢原生思考。
  const chatThoughts = mood ? chatPlanThoughts(mood.plan, language) : []
  if (chatThoughts.length > 0)
    for (const line of chatThoughts.slice(
      0,
      ASSISTANT_OPERATOR_THOUGHT_LIMITS.maxLinesPerCall,
    ))
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.thought,
        line: line.slice(0, ASSISTANT_OPERATOR_THOUGHT_LIMITS.maxLineChars),
      }
  // 口味提炼（第 2 批）：攒够了新的「留下 / 否掉」才真的跑；隐身、不让记都不跑。
  if (!saved && request.incognito !== true && persona.memoryCapture) {
    const tasteModelId = assistantAdapterSupportsImage(
      route.adapterType,
      fastModelId,
    )
      ? fastModelId
      : modelId
    distillTasteAfterTurn({
      userId: user.id,
      assistant: { route, modelId: tasteModelId },
    })
  }
  const mentioned = (request.mentionedAssets ?? []).slice(
    0,
    ASSISTANT_V3_LIMITS.maxLookCards,
  )
  const attachedNames =
    saved?.attachedNames ?? mentioned.map((asset) => asset.label ?? asset.id)
  const context: V3Context = benchContext({
    face,
    clerkId,
    prepared,
    request,
    language,
    stepPrefix: `n${hop}`,
    board: boardEntry('', []),
    modelId,
  })
  run.stepSeq = saved?.stepSeq ?? 0
  /** 这一轮到此为止喂给模型的输入 token（接力各跳累计，到 `maxTurnInputTokens` 就停下）。 */
  let turnInputTokens = saved?.inputTokens ?? 0

  let model: NextModel = resolved
  while (saved && model.path !== saved.modelPath && model.fallback)
    model = model.fallback

  /**
   * ⭐ 之前几轮（第 6 步）：按块开窗，滑出去的那几轮用后台写好的摘要接在这一轮的开场消息里（11-17 起
   *   ⛔ 进系统提示）；缺口交给后台补（这一轮回完才跑，用这一轮的型号与 key、低档思考）。接力那几跳照第一跳
   *   定下的窗口与摘要，逐字不变。⚠ 排在开场消息之前：摘要要拼进去。
   */
  const historyPlan = saved?.history
    ? pinnedAssistantV3History(turns, saved.history)
    : planAssistantV3History({
        turns,
        ...(summaries ?? (await loadAssistantV3HistorySummaries(historyOwner))),
        window: NEXT_HISTORY_WINDOW,
      })
  if (!saved)
    scheduleAssistantV3HistorySummary({
      owner: historyOwner,
      plan: historyPlan,
      turns,
      route,
      modelId: fastModelId,
      domain: request.domain,
      cacheKey: operatorCacheKey(run, 'historySummary'),
      ...(chat ? { kind: 'story' as const, characterCardId: chat.id } : {}),
    })
  const pinnedHistory = {
    turns: turns.length - historyPlan.start,
    ...(historyPlan.summary ? { summary: historyPlan.summary } : {}),
  }

  const transcript: AssistantV3Transcript = saved ? [...saved.transcript] : []
  let messages: ModelMessage[]
  if (saved) {
    // 做到一半换了型号（或换了接法）：旧型号的思考块与它自己跑的联网，新型号多半读不懂、
    // 厂商会拒收 —— 先拿掉，只留说的话与改动记录，⛔ 不等报错再退。
    const switched =
      model.path !== saved.modelPath ||
      (saved.modelId !== undefined && saved.modelId !== modelId)
    messages = switched ? stripForFallback(saved.messages) : [...saved.messages]
  } else {
    const bench = renderBench(context, attachedNames, latestUserText, aliases, {
      hideHomeDraft,
    })
    const pictures: AssistantV3PictureRef[] = context.seesImages
      ? [
          ...(face === ASSISTANT_V3_FACE_IDS.lora &&
          request.snapshot.viewingRecipe
            ? [
                {
                  url: request.snapshot.viewingRecipe.recipe.imageUrl,
                  label: 'sample',
                },
              ]
            : []),
          // 角色页：打开那位的图跟着板子给模型看（card-1 …），与 v3 同一个叫法。
          ...(face === ASSISTANT_V3_FACE_IDS.cards
            ? openCharacterImages(request.snapshot.cards?.open)
                .slice(0, ASSISTANT_V3_LIMITS.maxLookCards)
                .map((url, index) => ({ url, label: `card-${index + 1}` }))
            : []),
          ...mentioned.map((asset) => ({
            url: asset.url,
            label: asset.label ?? asset.id,
          })),
        ]
      : []
    /**
     * 「别出戏」放在这一轮的消息里（⛔ 进系统提示：每轮都变会废掉缓存）；用着角色就带。
     * 纯 `craft` / `lookup` 态不带情绪潜台词（保持角色口吻但不被「不想理人/只回几个字」干扰干活）。
     */
    const reminderMood =
      mood && (mood.plan.intent === 'chat' || mood.plan.intent === 'mixed')
        ? mood
        : null
    const reminder = character
      ? chatReminder(persona, reminderMood, turnReplyLanguage)
      : null
    // 会被念出来（聊天页开着声音）：只收口语节奏，⛔ 塞 43 个英文配音标记（情绪统一由 TTS 侧声学导演处理，⛔ 进 L1 缓存）。
    const voice = request.chatVoice ? voiceCallRules(Boolean(chat)) : null
    // 「/」点名的技能：全文直接进这一轮的消息，不等模型自己去读。
    const called = renderCalledSkills(latestUserText, skills)
    // 上一轮在网上找到的（`#n`）：冻进板子，「交给她」交回来的号才认得出（11-06）。
    const priorFinds = carriedWebFinds(request.priorFinds ?? [])
    const timeContext = timeContextFor({
      ...(request.timeZone ? { timeZone: request.timeZone } : {}),
      lastMessageAt,
    }).line
    /**
     * 这一轮才有的几段（11-10 / 11-17 从系统提示挪过来 + 方案 B 切片 4 按态投影）：时间与间隔感知、
     * 记得的事、滑出窗口那几轮的摘要（`turnFactsSection`）、新对话第一句「上次停在哪」、
     * 聊天时想起的见闻与话题小结、这几句碰到的世界书条目。
     * ⛔ 放进系统提示：它们会变，一变就连带后面整段历史的缓存作废。开场消息存在接力条里，一轮之内逐字不变。
     */
    const turnContext = [
      turnFactsSection({
        face: promptFace,
        request,
        persona,
        memories,
        historySummary: historyPlan.summary,
        bench: onBench,
        chat: Boolean(chat),
        includeModelDialect: onBench && !hideHomeDraft,
        timeContext,
        stickers: stickers?.section ?? '',
      }),
      renderAssistantLastTime(lastTime),
      renderFindingsRecall(findings) + renderOutingDigestsRecall(digests),
      character ? worldNotesSection(persona) : '',
    ]
      .map((part) => part.trim())
      .filter(Boolean)
    const pointedClips: AssistantV3ClipRef[] = context.seesImages
      ? (request.videoClips ?? [])
          .filter((clip) => !clip.mounted)
          .slice(0, ASSISTANT_V3_CLIP_LIMITS.maxClips)
          .map((clip) => ({
            url: clip.sourceUrl,
            label: clip.label,
            ...(clip.nodeId ? { nodeId: clip.nodeId } : {}),
          }))
      : []
    messages = [
      openingUserMessage(
        [
          ...turnContext,
          bench,
          priorFindsText(priorFinds),
          tutorialContext(request.tutorialReferences),
          called,
          // ⭐ 创作者这一句由内核统一贴在这里（与上面的 splitAssistantV3History 成对）：
          // ⛔ 散落到各台板子渲染器里，之前首页（#502）与画布都因此把用户刚发的话整句弄丢。
          `CREATOR SAID: ${latestUserText}`,
          voice,
          reminder,
          wantsAskOnlyTurn(latestUserText)
            ? ASK_ONLY_TURN_REMINDER
            : wantsNoBenchEditTurn(latestUserText)
              ? NO_BENCH_EDIT_TURN_REMINDER
              : null,
          wantsNoGenerateTurn(latestUserText)
            ? NO_GENERATE_TURN_REMINDER
            : null,
        ]
          .filter(Boolean)
          .join('\n\n'),
        pictures,
        pointedClips,
      ),
    ]
    transcript.push({
      type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.board,
      text: bench.slice(0, ASSISTANT_V3_LIMITS.maxBoardChars),
      images: pictures.slice(0, ASSISTANT_V3_LIMITS.maxLookCards * 2),
      ...(pointedClips.length ? { clips: pointedClips } : {}),
      ...(priorFinds.length ? { finds: priorFinds } : {}),
      turn: { id: turnId, hop },
    })
  }
  const opening = transcript[0]
  if (opening?.type === ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.board) {
    transcript[0] = { ...opening, turn: { id: turnId, hop } }
    context.transcript[0] = { ...opening, turn: { id: turnId, hop } }
  }
  // 接力：前几跳找到的、查证过的也接回这一跳的对照表，号接着往下排、图回到准入名单。
  for (const entry of transcript.slice(1))
    if (
      entry.type === ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result &&
      (entry.finds?.length || entry.sources?.length)
    )
      context.transcript.push(entry)
  seedV3WebFinds(run, transcript)
  /** 这一轮里创作者要的表单值有没落成的（接力那几跳接着记，见 `NOT_RUN_UNLANDED_REQUEST`）。 */
  let unlanded = saved?.unlanded === true
  // 画布：上一跳交给浏览器落的那一批，这一跳按落没落、新画面补上结果，再接着跑。
  if (saved?.pending) {
    const landed: ToolResultPart[] = saved.pending.canvas.map((edit) => {
      const result = landedCanvasResult({
        context,
        priorSteps: request.priorSteps ?? [],
        callId: edit.toolCallId,
        batchInput: edit.input,
        ...(edit.knownIds ? { knownIds: edit.knownIds } : {}),
      })
      const output = `${edit.lines}\nBOARD — ${result.output}`
      transcript.push({
        type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
        id: edit.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
        tool: transcriptTool(edit.toolName),
        output: output.slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
        error: result.error,
      })
      return {
        type: 'tool-result',
        toolCallId: edit.toolCallId,
        toolName: edit.toolName,
        output: result.error
          ? { type: 'error-text', value: output }
          : { type: 'text', value: output },
      }
    })
    // 工作台：上一跳交给浏览器落表单的那几次 edit，这一跳按落下之后的真实快照读回再交结果。
    const readBack: ToolResultPart[] = (saved.pending.bench ?? []).map(
      (edit) => {
        const read = benchReadbackOutput(context, edit.requested)
        const output = `${edit.lines}\n${read.output}`
        const error = edit.error || read.mismatched > 0
        if (read.mismatched > 0) unlanded = true
        transcript.push({
          type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
          id: edit.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
          tool: transcriptTool(edit.toolName),
          output: output.slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
          error,
        })
        return {
          type: 'tool-result',
          toolCallId: edit.toolCallId,
          toolName: edit.toolName,
          output: error
            ? { type: 'error-text', value: output }
            : { type: 'text', value: output },
        }
      },
    )
    // 开台（第 9e 步）：到了新台，这次 open 的结果就是新台的板子。
    const opened: ToolResultPart[] = []
    const open = saved.pending.open
    if (open) {
      const result = openedOutput(context, open.opening, () =>
        renderBench(context, attachedNames, latestUserText, aliases),
      )
      transcript.push({
        type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
        id: open.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
        tool: transcriptTool(open.toolName),
        output: result.output.slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
        error: result.error,
      })
      opened.push({
        type: 'tool-result',
        toolCallId: open.toolCallId,
        toolName: open.toolName,
        output: result.error
          ? { type: 'error-text', value: result.output }
          : { type: 'text', value: result.output },
      })
    }
    messages = clearOldToolResults([
      ...messages,
      {
        role: 'tool',
        content: [...saved.pending.results, ...landed, ...readBack, ...opened],
      },
      ...((saved.pending.looked.length || saved.pending.lookedClips?.length) &&
      context.seesImages
        ? [
            lookedPicturesMessage(
              saved.pending.looked,
              saved.pending.lookedClips ?? [],
            ),
          ]
        : []),
    ])
  }

  const history = historyMessages(
    assistantV3HistoryMessages(turns, historyPlan.start),
  )
  const system = buildNextSystemPrompt({
    face: promptFace,
    bench: onBench,
    chat: Boolean(chat),
    persona,
    rules,
    accountName: user.displayName ?? user.username ?? null,
    language,
    skillsNote: skillsSettingsNote(skills),
  })
  recording.turn = {
    userId: user.id,
    turnId,
    hop,
    transcript,
    adapterType: route.adapterType,
    modelId,
    routeModel: persona.routeModel,
    apiKeyId: run.apiKeyId ?? null,
    systemPrompt: system.text,
    promptVersion: ASSISTANT_NEXT_PROMPT_VERSION,
  }
  const cacheKey = saved?.cacheKey ?? operatorCacheKey(run, 'next')
  const loadBytes = async (url: string) => {
    const picture = await loadPicture(context.pictures, url, signal)
    if (!picture) return null
    const bytes = { data: picture.data, mediaType: picture.mediaType }
    // 有的厂商只收部分格式（Grok：jpg / png）：交出去之前由那条接法换格式（11-18）。
    return model.preparePicture ? model.preparePicture(bytes) : bytes
  }
  const loadClipForModel = async (ref: AssistantV3ClipRef) => {
    const [view] = await viewClips(context, [ref])
    if (!view || view.kind !== 'frames' || !model.preparePicture) return view!
    const prepare = model.preparePicture
    const frames = await Promise.all(
      view.frames.map(async (frame) => {
        const prepared = await prepare({
          data: frame.picture.data,
          mediaType: frame.picture.mediaType,
        })
        return {
          ...frame,
          picture: {
            ...frame.picture,
            data: Buffer.from(prepared.data),
            mediaType: prepared.mediaType,
          },
        }
      }),
    )
    return { ...view, frames }
  }
  const text = TITLE_TEXT[language]
  const keepState = (pending?: NextTurnState['pending']) =>
    saveTurnState(user.id, {
      turnId,
      hop,
      messages,
      transcript,
      modelPath: model.path,
      modelId,
      cacheKey,
      attachedNames,
      latestUserText,
      stepSeq: run.stepSeq,
      inputTokens: turnInputTokens,
      history: pinnedHistory,
      ...(pending ? { pending } : {}),
      ...(unlanded ? { unlanded: true as const } : {}),
    })
  let emptyRetried = false
  let unpairedRetried = false
  let succeededOnce = Boolean(saved)
  /** 这一跳里失败过的调用（工具名 + 原样参数）→ 失败说明与当时做成过几步。 */
  const failedCalls = new Map<string, { output: string; okCount: number }>()
  let okCount = 0
  /**
   * 网上找到的东西摆出来了（`FINDS_SHOWN`）：之后几步再调工具一律拒（`findsShownRefusal`）。
   * ⛔ 切 `toolChoice`（11-18）：一切换整段消息的缓存就作废。
   */
  let findsShown = false

  for (let step = 0; ; step += 1) {
    if (signal.aborted) {
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.stopped,
        reason: ASSISTANT_OPERATOR_STOP_REASONS.aborted,
      }
      return
    }
    /**
     * 花费上限（owner 11-10）：这一轮喂给模型的输入 token 到顶就停在这里，出「继续 / 先到这里」，
     * ⛔ 不自动续跑。查的是**下一步之前**：已经说完、做完的那几步都留着。
     */
    if (turnInputTokens >= ASSISTANT_NEXT_LIMITS.maxTurnInputTokens) {
      logger.warn('assistant turn reached its input budget', {
        userId: user.id,
        turnId,
        hop,
        inputTokens: turnInputTokens,
      })
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.stopped,
        reason: ASSISTANT_OPERATOR_STOP_REASONS.tokenBudget,
      }
      return
    }
    if (step > 0 && options.pastSoftBudget()) {
      // 先存好这一轮的样子，再交接力条：浏览器接着发下一次，从这里接着跑。
      const kept = await keepState()
      if (kept)
        yield {
          type: ASSISTANT_OPERATOR_EVENTS.transcript,
          transcript: relayToken(turnId, hop),
        }
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.stopped,
        reason: ASSISTANT_OPERATOR_STOP_REASONS.timeBudget,
      }
      return
    }

    const callStartedAt = Date.now()
    recording.timing.prepMs ??= callStartedAt - recording.timing.startedAt
    recording.timing.calls += 1
    /** 模型这一次什么时候开始出东西（思考摘要 / 字 / 工具调用，谁先到算谁）。 */
    let firstChunkAt: number | null = null
    const callLog = startCallLog(
      {
        callLog: {
          purpose: 'next',
          domain: request.domain,
          step,
          effort: persona.reasoningEffort,
        },
        route,
        modelId,
      },
      1,
    )
    let reply = ''
    let restart = true
    let filtered = false
    let chunks = 0
    const calls: ClientCall[] = []
    const searches = new Map<string, SearchStep>()
    const sources: AssistantOperatorWebSearchResult[] = []
    /**
     * 这一段从什么时候开始想（10-27「流出思考摘要」）：调用一开始就算在想，开口（第一个字 / 第一个
     * 工具调用）那一刻收成一帧 `thinking.ms`；开口之后又想（联网查完接着想）从那一刻重新数。
     */
    let thinkingSince: number | null = Date.now()
    const thoughtFrame = () => {
      if (thinkingSince === null) return null
      const ms = Date.now() - thinkingSince
      thinkingSince = null
      return { type: ASSISTANT_OPERATOR_EVENTS.thinking, ms }
    }
    /**
     * 「我的想法」（助手思考过程 C，11-17 起）= 原生思考摘要切成的一句一句（`createReasoningLines`）：
     * 想的时候写完一句交一句，开口 / 调工具 / 流结束时把攒着的收尾。有台的轮（以及没台的默认助手）都走这条 ——
     * 没台和角色聊的那一轮，想法是回复前想的那一步（上面 `chatPlanThoughts`），⛔ 两份混在一起。没有原生思考的接法这里什么都不出。
     * `thinking` 帧照旧（摘要原文 + 想了几秒，另起一条消息的判断也靠它）。
     */
    const reasoning =
      chat && chatThoughts.length > 0
        ? null
        : chat && (turnIntent === 'chat' || turnIntent === 'mixed')
          ? null
          : createReasoningLines({
              maxLineChars: ASSISTANT_OPERATOR_THOUGHT_LIMITS.maxLineChars,
            })
    let thoughtLines = 0
    const thoughtsOut = function* (
      lines: readonly string[],
    ): Generator<AssistantOperatorEvent> {
      for (const line of lines) {
        if (thoughtLines >= ASSISTANT_OPERATOR_THOUGHT_LIMITS.maxLinesPerCall)
          return
        thoughtLines += 1
        yield { type: ASSISTANT_OPERATOR_EVENTS.thought, line }
      }
    }
    /** 想完这一段（开口 / 调工具 / 流结束）：攒着的想法先交，再交「想了几秒」那一帧。 */
    const closeThinking = function* (): Generator<AssistantOperatorEvent> {
      if (reasoning) yield* thoughtsOut(reasoning.end())
      const thought = thoughtFrame()
      if (thought) yield thought
    }
    let response: { messages: ModelMessage[] }
    /** 这一次真正发了几次 HTTP、各回了什么（SDK 的重发 / 退避都在这里现形，11-18）。 */
    let fetchTrace: AiFetchTrace | null = null
    try {
      const hydrated = await hydratePictures(
        pairProviderToolParts(messages),
        loadBytes,
        undefined,
        undefined,
        { loadClip: loadClipForModel },
      )
      const { result, trace } = withAiFetchTrace(() =>
        streamText({
          model: model.model,
          system: model.system(system),
          messages: model.messages([...history, ...hydrated], history.length),
          tools: {
            ...assistantNextTools(model.strictTools),
            ...model.nativeTools,
          },
          toolChoice: 'auto',
          maxRetries: 2,
          ...(model.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: model.maxOutputTokens }),
          /**
           * ⛔ 这一次调用**不设静默时限**（owner 11-05：思考过程不许被打断）。推理模型想完之前、厂商
           * 自己联网 / 读网页 / 跑整理代码的时候，流上可以很久一个分片都没有（Claude 的 `ping` 被 SDK
           * 吞掉），按「多久没分片」掐一定误杀 —— 11-05 让角色去推特查热点，第二轮联网被 90 秒看门狗
           * 掐掉、原样重问又被掐，报成「AI 提供商超时」。真卡死的连接交给整次请求的时间预算（`hardMs`）
           * 收尾、接力重做。
           */
          abortSignal: signal,
          ...(model.headers ? { headers: model.headers(cacheKey) } : {}),
          providerOptions: model.providerOptions(
            cacheKey,
            persona.reasoningEffort,
          ),
        }),
      )
      fetchTrace = trace
      for await (const part of result.fullStream) {
        chunks += 1
        if (firstChunkAt === null && OPENING_PARTS.has(part.type))
          firstChunkAt = Date.now()
        switch (part.type) {
          case 'reasoning-delta':
            if (!part.text) break
            thinkingSince ??= Date.now()
            yield {
              type: ASSISTANT_OPERATOR_EVENTS.thinking,
              delta: part.text.slice(
                0,
                ASSISTANT_OPERATOR_LIMITS.maxMessageChars,
              ),
            }
            if (reasoning) yield* thoughtsOut(reasoning.push(part.text))
            break
          case 'reasoning-end':
            if (reasoning) yield* thoughtsOut(reasoning.end())
            break
          case 'tool-input-start':
            yield* closeThinking()
            break
          case 'text-delta': {
            if (!part.text) break
            yield* closeThinking()
            reply += part.text
            recording.timing.firstTextMs ??=
              Date.now() - recording.timing.startedAt
            yield {
              type: ASSISTANT_OPERATOR_EVENTS.messageDelta,
              delta: part.text,
              ...(restart ? { restart: true as const } : {}),
              ...chatReply,
            }
            restart = false
            break
          }
          case 'tool-call': {
            yield* closeThinking()
            if (part.providerExecuted) {
              // 厂商自己跑的联网 / 读网页：时间线上一行「联网查 …」，结果由模型自己读。
              // 没有查询词也没有网址的（Claude 联网时自己跑的整理代码）不出行。
              const query = queryOf(part.input)
              if (!query) break
              run.stepSeq += 1
              const search: SearchStep = {
                id: `${context.stepPrefix}-${run.stepSeq}`,
                title: `${text.searchWeb} ${query}`.slice(
                  0,
                  ASSISTANT_OPERATOR_LIMITS.maxTitleChars,
                ),
                query,
              }
              searches.set(part.toolCallId, search)
              yield searchStepEvent(search, STATUS.running)
            } else {
              calls.push({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: part.input,
              })
            }
            break
          }
          case 'tool-error':
            // SDK 认不出的入参（不是合法 JSON）：它先发一条 `invalid` 的 tool-call、再发这条
            // tool-error —— 同一个调用只收一次，交给我们自己的解析再判。
            if (
              !part.providerExecuted &&
              !calls.some((call) => call.toolCallId === part.toolCallId)
            ) {
              calls.push({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: part.input,
              })
            }
            break
          case 'source':
            if (
              part.sourceType === 'url' &&
              sources.length < ASSISTANT_OPERATOR_LIMITS.maxWebSearchResults
            )
              sources.push({
                title: (part.title ?? part.url).slice(
                  0,
                  ASSISTANT_OPERATOR_LIMITS.maxTitleChars,
                ),
                url: part.url,
                snippet: '',
              })
            break
          case 'error':
            throw part.error
          case 'finish':
            yield* closeThinking()
            if (!reply && calls.length === 0)
              filtered = part.finishReason === 'content-filter'
            break
          default:
            break
        }
      }
      response = await result.response
      const usage = await result.usage
      callLog.onUsage({
        ...(usage.inputTokens === undefined
          ? {}
          : { inputTokens: usage.inputTokens }),
        ...(usage.outputTokens === undefined
          ? {}
          : { outputTokens: usage.outputTokens }),
        ...(usage.outputTokenDetails.reasoningTokens === undefined
          ? {}
          : { reasoningTokens: usage.outputTokenDetails.reasoningTokens }),
        ...(usage.inputTokenDetails.cacheReadTokens === undefined
          ? {}
          : { cachedInputTokens: usage.inputTokenDetails.cacheReadTokens }),
        ...(usage.inputTokenDetails.cacheWriteTokens === undefined
          ? {}
          : { cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens }),
      })
      turnInputTokens += usage.inputTokens ?? 0
      recording.timing.inputTokens += usage.inputTokens ?? 0
      // 这一步要了几个工具、哪几种：只读工具要不要并行跑，先量一周再定（owner 11-10）。
      // 11-11 加：第一个分片等了多久、属于哪一轮哪一跳（按轮归拢，原来只能按时间猜）。
      callLog.note({
        turn: turnId.slice(0, 8),
        hop,
        ...(firstChunkAt === null
          ? {}
          : { ttftMs: firstChunkAt - callStartedAt }),
        ...fetchTraceNote(fetchTrace),
        toolCalls: calls.length,
        webSearches: searches.size,
        ...(calls.length
          ? {
              tools: [...new Set(calls.map((call) => call.toolName))]
                .join(',')
                .slice(0, EXECUTION_WORKER.LLM_CALL_LOG_MAX_STRING),
            }
          : {}),
      })
      callLog.finish('ok')
    } catch (caught) {
      const error = unwrapSdkRetry(caught)
      callLog.note(fetchTraceNote(fetchTrace))
      callLog.finish(signal.aborted ? 'aborted' : 'error')
      if (signal.aborted) {
        yield {
          type: ASSISTANT_OPERATOR_EVENTS.stopped,
          reason: ASSISTANT_OPERATOR_STOP_REASONS.aborted,
        }
        return
      }
      // 厂商说某个联网调用没有对应结果：前面几步的厂商调用整对拿掉，同一接法重来一次。
      if (!unpairedRetried && isUnpairedToolError(providerReasonOf(error))) {
        unpairedRetried = true
        logger.warn('assistant next dropped unpaired provider tool parts', {
          userId: clerkId,
          step,
          modelId,
        })
        messages = pairProviderToolParts(messages, { drop: true })
        continue
      }
      // 新接法被厂商拒了（参数 / 工具不认）：整轮换成保守接法，从这一步重来。
      if (
        model.fallback &&
        isRejectedByProvider(error) &&
        (!succeededOnce || chunks === 0)
      ) {
        logger.warn('assistant next falling back to the plain path', {
          userId: clerkId,
          from: model.path,
          to: model.fallback.path,
          status: APICallError.isInstance(error) ? error.statusCode : undefined,
          message:
            error instanceof Error
              ? error.message.slice(0, 300)
              : String(error),
        })
        model = model.fallback
        messages = stripForFallback(messages)
        continue
      }
      // 已知注定被拒的接法（OpenAI 代理没开 Responses，11-18）：报那一句看得懂的话。
      if (model.rejectedI18nKey && isRejectedByProvider(error))
        throw new ProviderError(route.adapterType, providerReasonOf(error), {
          ...(APICallError.isInstance(error)
            ? { status: error.statusCode }
            : {}),
          i18nKey: model.rejectedI18nKey,
        })
      throw toProviderError(route.adapterType, modelId, error)
    }
    succeededOnce = true
    unpairedRetried = false

    for (const search of searches.values())
      yield searchStepEvent(search, STATUS.done, sources)
    if (searches.size === 0 && sources.length > 0) {
      // Gemini 的联网不出调用分片，只出来源：补一行，让创作者看得到它查过。
      run.stepSeq += 1
      yield searchStepEvent(
        {
          id: `${context.stepPrefix}-${run.stepSeq}`,
          title: text.searchWeb,
          query: 'web',
        },
        STATUS.done,
        sources,
      )
    }

    // 模型的完整回复原样接上（思考、签名、联网结果都在里面），下一步原样交回。
    messages = [...messages, ...withoutSdkResults(response.messages, calls)]
    transcript.push({
      type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.assistant,
      text: reply.slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
      // 我们的工具调用排前面：一步里联网多了也不会把它们挤出记录。
      calls: [
        ...calls.map((call) => ({
          id: call.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
          tool: transcriptTool(call.toolName),
          input: JSON.stringify(call.input ?? {}).slice(
            0,
            ASSISTANT_V3_LIMITS.maxEntryChars,
          ),
        })),
        ...[...searches.entries()].map(([id, search]) => ({
          id: id.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
          tool: ASSISTANT_V3_TOOL_IDS.searchWeb as AssistantV3Tool,
          input: JSON.stringify({ query: search.query }).slice(
            0,
            ASSISTANT_V3_LIMITS.maxEntryChars,
          ),
        })),
      ].slice(0, ASSISTANT_V3_LIMITS.maxCallsPerMessage),
    })
    for (const [id] of searches)
      transcript.push({
        type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
        id: id.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
        tool: ASSISTANT_V3_TOOL_IDS.searchWeb,
        // 标题也记上：过程记录与评测判分只看得到这一行（摘要是厂商加密的，读不到）。
        output: sources
          .map((source) => `${source.title} — ${source.url}`)
          .join('\n')
          .slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
        error: false,
      })

    // 自带联网搜到的记进证据本：换个会话翻记忆时也看得到「以前搜过什么」。隐身不记。
    if (searches.size > 0 && request.conversationId && !historyOwner.incognito)
      await recordNativeSearches({
        userId: user.id,
        workspaceKey: request.workspaceKey,
        domain: request.domain,
        conversationId: request.conversationId,
        model: modelId,
        queries: [...searches.values()].map((search) => search.query),
        sources,
      })

    if (calls.length === 0) {
      const closing = reply.trim()
      if (!closing) {
        if (filtered) {
          recording.ending = TURN_OUTCOME.contentFilter
          yield {
            type: ASSISTANT_OPERATOR_EVENTS.message,
            text: CONTENT_FILTERED[language],
          }
          yield { type: ASSISTANT_OPERATOR_EVENTS.done }
          return
        }
        // 一个字都没回：原样再问一次（只多问一次）；还是空就如实说。
        if (!emptyRetried && run.ledgerSteps === 0) {
          emptyRetried = true
          messages = messages.slice(
            0,
            messages.length - response.messages.length,
          )
          transcript.pop()
          continue
        }
        recording.ending =
          run.ledgerSteps > 0 ? TURN_OUTCOME.quiet : TURN_OUTCOME.empty
        if (run.ledgerSteps === 0)
          yield {
            type: ASSISTANT_OPERATOR_EVENTS.message,
            text: EMPTY_REPLY[language],
          }
      } else {
        yield {
          type: ASSISTANT_OPERATOR_EVENTS.message,
          text: stickers
            ? await resolveStickerTokens(closing, stickers)
            : closing,
          ...chatReply,
        }
      }
      const roundSummary = await closeRoundV3(run, {
        clerkId,
        userId: user.id,
        ...(closing ? { closingMessage: closing } : {}),
      })
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.done,
        ...(roundSummary ? { roundSummary } : {}),
      }
      return
    }

    if (reply.trim())
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.message,
        text: stickers
          ? await resolveStickerTokens(reply.trim(), stickers)
          : reply.trim(),
        ...chatReply,
      }
    context.replyText.current = reply

    const results: ToolResultPart[] = []
    const looked: AssistantV3PictureRef[] = []
    const lookedClips: AssistantV3ClipRef[] = []
    let stopped = false
    let editFailed = false
    /** 画布：这一步里交给浏览器落的那几次 edit（合成一批，落完再接着跑）。 */
    const boardEdits: {
      call: ClientCall
      lines: string
      batch: CanvasBatch
    }[] = []
    /** 工作台：这一步里交给浏览器落表单的那几次 edit（落完按真实快照读回再交结果）。 */
    const benchEdits: {
      call: ClientCall
      result: BenchResult
      requested: readonly BenchReadbackRequest[]
    }[] = []
    /** 开台（第 9e 步）：这一步里那次 open（排在最后跑，存好再停）。 */
    // ⚠ 写成 `as`：它在 `land` 里被赋值，按声明的 null 收窄后面就读不到了。
    let opening = null as { call: ClientCall; opening: BenchOpening } | null
    /** 上一步把找到的摆出来了：这一步的调用一律拒（11-18 取代切 `toolChoice`）。 */
    const afterFinds = findsShownRefusal(findsShown)
    const settle = (call: ClientCall, result: BenchResult) => {
      // 角色页搜完要接着看、接着提议（propose_images 自己就是停在卡上），⛔ 在这里停。
      const shown =
        face !== ASSISTANT_V3_FACE_IDS.cards &&
        !result.error &&
        Boolean(result.finds?.length)
      if (shown) {
        findsShown = true
        // 看得见图的模型：缩略图跟着下一步摆到它眼前，说哪几张好要凭看到的。
        if (context.seesImages)
          for (const find of result.finds ?? [])
            if (
              find.kind === 'image' &&
              looked.length < ASSISTANT_V3_LIMITS.maxLookCards
            )
              looked.push({
                url: find.thumbnailUrl ?? find.imageUrl,
                label: `#${find.n}`,
              })
      }
      const output = shown ? `${result.output}\n${FINDS_SHOWN}` : result.output
      results.push({
        type: 'tool-result',
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: result.error
          ? { type: 'error-text', value: output }
          : { type: 'text', value: output },
      })
      transcript.push({
        type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
        id: call.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
        tool: transcriptTool(call.toolName),
        output: output.slice(0, ASSISTANT_V3_LIMITS.maxEntryChars),
        error: result.error,
        ...(result.pictures?.length
          ? {
              images: result.pictures.slice(
                0,
                ASSISTANT_V3_LIMITS.maxLookCards,
              ),
            }
          : {}),
        ...(result.clips?.length
          ? {
              clips: result.clips.slice(0, ASSISTANT_V3_CLIP_LIMITS.maxClips),
            }
          : {}),
        ...(result.finds?.length ? { finds: [...result.finds] } : {}),
      })
      // 画布出图前的核对按本轮记录认「已经报过」；联网找到的 `#n` 也按它换回那一张
      // （v3 执行函数读 context 那一份）。
      if (face === ASSISTANT_V3_FACE_IDS.canvas || result.finds?.length)
        context.transcript.push(transcript[transcript.length - 1]!)
    }
    const keyOf = (call: ClientCall) =>
      `${call.toolName}:${JSON.stringify(call.input)}`
    /** 跑之前那几道闸：拦下 = 拒的那句；能跑 = null。 */
    const blocked = (call: ClientCall): BenchResult | null => {
      if (stopped) return { output: NOT_RUN_AFTER_STOP, error: true }
      if (opening) return { output: NOT_RUN_AFTER_OPEN, error: true }
      if (afterFinds) return { output: afterFinds, error: true }
      if (unlanded && call.toolName === ASSISTANT_NEXT_TOOL_IDS.generate)
        return { output: NOT_RUN_UNLANDED_REQUEST, error: true }
      if (editFailed && call.toolName === ASSISTANT_NEXT_TOOL_IDS.generate)
        return { output: NOT_RUN_AFTER_FAILED_EDIT, error: true }
      if (
        boardEdits.length > 0 &&
        call.toolName !== ASSISTANT_NEXT_TOOL_IDS.edit
      )
        return { output: NOT_RUN_WHILE_BOARD_CHANGES, error: true }
      if (
        benchEdits.length > 0 &&
        call.toolName !== ASSISTANT_NEXT_TOOL_IDS.edit
      )
        return { output: NOT_RUN_WHILE_BENCH_LANDS, error: true }
      const failedBefore = failedCalls.get(keyOf(call))
      if (failedBefore && failedBefore.okCount === okCount)
        return {
          output: `${NOT_RUN_REPEATED_FAILURE}${failedBefore.output}`,
          error: true,
        }
      return null
    }
    /** 跑完一个：收结果、记账（失败过的、做成几步、看到的图、停没停）。 */
    const land = (call: ClientCall, result: BenchResult) => {
      if (result.canvas) {
        boardEdits.push({ call, lines: result.output, batch: result.canvas })
        return
      }
      if (result.opening) {
        opening = { call, opening: result.opening }
        return
      }
      // 工作台改了表单：结果等浏览器落完、按真实快照读回再交（停在 `bench_sync`）。
      if (result.readback?.length && !result.stop)
        benchEdits.push({ call, result, requested: result.readback })
      else if (result.readback?.length)
        // 停在卡上（等创作者）：这一轮不再接下一跳，落没落如实说不知道。
        settle(call, {
          ...result,
          output: `${result.output}\n${BENCH_LANDING_UNKNOWN}`,
        })
      else settle(call, result)
      if (result.error)
        failedCalls.set(keyOf(call), { output: result.output, okCount })
      else okCount += 1
      if (result.pictures?.length) looked.push(...result.pictures)
      if (result.clips?.length) lookedClips.push(...result.clips)
      if (result.stop) stopped = true
      if (result.error && call.toolName === ASSISTANT_NEXT_TOOL_IDS.edit)
        editFailed = true
      if ((result.unlanded ?? 0) > 0) unlanded = true
    }
    /**
     * 连着的 find / look 一起跑（`concurrent-tools.ts` 头注）；其余照原顺序一个一个跑。
     * 结果一律按调用顺序收。⚠ 一起跑的那一串闸在开跑前一起判（只读调用不改闸里那几样，
     * 只差「同一串里前一个做成了，重复失败的那个本来能再试」—— 这一串里它照旧被拦）。
     */
    for (const batch of planToolBatches(calls, isReadOnlyCall)) {
      if (!batch.concurrent || batch.items.length === 1) {
        for (const call of batch.items) {
          const refused = blocked(call)
          if (refused) {
            settle(call, refused)
            continue
          }
          land(
            call,
            yield* runTool(
              context,
              call,
              attachedNames,
              latestUserText,
              aliases,
            ),
          )
        }
        continue
      }
      const gated = batch.items.map((call) => ({
        call,
        refused: blocked(call),
      }))
      const ran = yield* runConcurrently(
        gated
          .filter((item) => !item.refused)
          .map((item) =>
            runTool(context, item.call, attachedNames, latestUserText, aliases),
          ),
      )
      let next = 0
      for (const item of gated)
        if (item.refused) settle(item.call, item.refused)
        else land(item.call, ran[next++]!)
    }
    if (benchEdits.length > 0) {
      const pending: PendingBenchEdit[] = benchEdits.map((edit) => ({
        toolCallId: edit.call.toolCallId,
        toolName: edit.call.toolName,
        lines: edit.result.output,
        // 半成（有几格被拒）也算失败：结果按 error-text 交，模型不会当成「都改好了」。
        error: edit.result.error || (edit.result.unlanded ?? 0) > 0,
        requested: edit.requested,
      }))
      // 交给浏览器落：存好这一步（结果待补），交接力条，停在 bench_sync；下一跳按真实快照读回。
      const kept =
        !stopped && !opening
          ? await keepState({
              results,
              looked,
              ...(lookedClips.length ? { lookedClips } : {}),
              canvas: [],
              bench: pending,
            })
          : false
      if (kept) {
        yield {
          type: ASSISTANT_OPERATOR_EVENTS.transcript,
          transcript: relayToken(turnId, hop),
        }
        yield {
          type: ASSISTANT_OPERATOR_EVENTS.stopped,
          reason: ASSISTANT_OPERATOR_STOP_REASONS.benchSync,
        }
        return
      }
      // 存不下 / 这一步停在卡上：浏览器照样落，结果写「还不知道」。
      for (const edit of benchEdits)
        settle(edit.call, {
          ...edit.result,
          output: `${edit.result.output}\n${BENCH_LANDING_UNKNOWN}`,
        })
    }
    if (boardEdits.length > 0) {
      const settleBoard = (
        edit: (typeof boardEdits)[number],
        board: BenchResult,
      ) => {
        results.push({
          type: 'tool-result',
          toolCallId: edit.call.toolCallId,
          toolName: edit.call.toolName,
          output: board.error
            ? { type: 'error-text', value: `${edit.lines}\n${board.output}` }
            : { type: 'text', value: `${edit.lines}\n${board.output}` },
        })
        transcript.push({
          type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
          id: edit.call.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
          tool: transcriptTool(edit.call.toolName),
          output: `${edit.lines}\n${board.output}`.slice(
            0,
            ASSISTANT_V3_LIMITS.maxEntryChars,
          ),
          error: board.error,
        })
      }
      if (stopped) {
        for (const edit of boardEdits)
          settleBoard(edit, {
            output: `BOARD — ${NOT_RUN_AFTER_STOP}`,
            error: true,
          })
      } else {
        const ops = boardEdits.flatMap((edit) => edit.batch.ops)
        const title = joinPhrases(
          context,
          boardEdits.map((edit) => edit.batch.title),
        )
        const outcome =
          ops.length > ASSISTANT_OPERATOR_CANVAS_LIMITS.maxBatchOps
            ? yield* refused(
                context,
                ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch,
                title,
                `That is ${ops.length} board changes at once; at most ${ASSISTANT_OPERATOR_CANVAS_LIMITS.maxBatchOps} land together. Split them over two edits.`,
              )
            : yield* settlePlan(
                context,
                ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch,
                title,
                await planSafely(
                  context,
                  ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch,
                  { ops },
                ),
              )
        if (outcome.kind === 'pending') {
          // 交给浏览器落：存好这一步（结果待补），交接力条，停在 canvas_sync。
          const knownIds = context.nodes.map((node) => node.id)
          const pending: PendingCanvasEdit[] = boardEdits.map((edit) => ({
            toolCallId: edit.call.toolCallId,
            toolName: edit.call.toolName,
            lines: edit.lines,
            input: edit.batch.input,
            ...(edit.batch.createsCards ? { knownIds } : {}),
          }))
          const kept = await keepState({
            results,
            looked,
            ...(lookedClips.length ? { lookedClips } : {}),
            canvas: pending,
          })
          if (kept) {
            yield {
              type: ASSISTANT_OPERATOR_EVENTS.transcript,
              transcript: relayToken(turnId, hop),
            }
            yield {
              type: ASSISTANT_OPERATOR_EVENTS.stopped,
              reason: ASSISTANT_OPERATOR_STOP_REASONS.canvasSync,
            }
            return
          }
          // 存不下：浏览器照样落，这一跳接着跑，结果写「还不知道」。
          for (const edit of boardEdits)
            settleBoard(edit, { output: LANDING_UNKNOWN, error: false })
        } else if (outcome.kind === 'stop') {
          stopped = true
          for (const edit of boardEdits)
            settleBoard(edit, {
              output: `BOARD — waiting for the creator: ${outcome.todo}`,
              error: false,
            })
        } else {
          const output = outcome.kind === 'result' ? outcome.output : ''
          const error = outcome.kind === 'result' && outcome.error
          for (const edit of boardEdits)
            settleBoard(edit, { output: `BOARD — ${output}`, error })
        }
      }
    }

    if (opening) {
      const openCall = opening.call
      const settleOpen = (output: string) => {
        results.push({
          type: 'tool-result',
          toolCallId: openCall.toolCallId,
          toolName: openCall.toolName,
          output: { type: 'error-text', value: output },
        })
        transcript.push({
          type: ASSISTANT_V3_TRANSCRIPT_ENTRY_IDS.result,
          id: openCall.toolCallId.slice(0, ASSISTANT_V3_LIMITS.maxCallIdChars),
          tool: transcriptTool(openCall.toolName),
          output,
          error: true,
        })
      }
      if (stopped) settleOpen(NOT_RUN_AFTER_STOP)
      else {
        // 交给浏览器换台：存好这一步（open 的结果待补），交接力条，停在 bench_open。
        const kept = await keepState({
          results,
          looked,
          ...(lookedClips.length ? { lookedClips } : {}),
          canvas: [],
          open: {
            toolCallId: opening.call.toolCallId,
            toolName: opening.call.toolName,
            opening: opening.opening,
          },
        })
        if (kept) {
          yield {
            type: ASSISTANT_OPERATOR_EVENTS.transcript,
            transcript: relayToken(turnId, hop),
          }
          yield {
            type: ASSISTANT_OPERATOR_EVENTS.stopped,
            reason: ASSISTANT_OPERATOR_STOP_REASONS.benchOpen,
            open: opening.opening.target,
          }
          return
        }
        settleOpen(OPEN_NOT_KEPT)
      }
    }

    // 工具结果攒多了就清掉旧的长结果（一次清到底，之后前缀不动）；要细节模型自己再查。
    messages = clearOldToolResults([
      ...messages,
      { role: 'tool', content: results },
      ...((looked.length || lookedClips.length) && context.seesImages
        ? [lookedPicturesMessage(looked, lookedClips)]
        : []),
    ])

    if (stopped) {
      const roundSummary = await closeRoundV3BeforeStop(run, {
        clerkId,
        userId: user.id,
      })
      yield {
        type: ASSISTANT_OPERATOR_EVENTS.stopped,
        reason: ASSISTANT_OPERATOR_STOP_REASONS.awaitingConfirm,
        ...(roundSummary ? { roundSummary } : {}),
      }
      return
    }
  }
}

function searchStepEvent(
  search: SearchStep,
  status: typeof STATUS.running | typeof STATUS.done,
  results: readonly AssistantOperatorWebSearchResult[] = [],
): AssistantOperatorEvent {
  return toStepEvent({
    id: search.id,
    tool: ASSISTANT_OPERATOR_TOOL_IDS.searchWeb,
    verb: ASSISTANT_OPERATOR_TOOL_VERBS[ASSISTANT_OPERATOR_TOOL_IDS.searchWeb],
    title: search.title || 'web',
    status,
    payload: {
      query:
        search.query.slice(
          0,
          ASSISTANT_OPERATOR_LIMITS.maxWebSearchQueryChars,
        ) || 'web',
      limit: ASSISTANT_OPERATOR_LIMITS.maxWebSearchResults,
    },
    result:
      status === STATUS.done
        ? { totalFound: results.length, results: [...results] }
        : null,
  })
}

/**
 * 没台的那一轮（owner 11-18，⛔ 手动开关；选没选角色都一样）：唯一做不了的是改台上的表单和出图 —— 没有台可改。
 * 改库 / 设置 / 记忆、开库、开台换台照旧。拒的那句回给模型，引她自己开对应的台、到了同一轮接着做
 * （开台走 `bench_open` 接力，浏览器换好台自动续跳），⛔ 让创作者「去那个台再说一遍」。
 */
function changesBenchForm(call: ClientCall): boolean {
  if (call.toolName === ASSISTANT_NEXT_TOOL_IDS.generate) return true
  if (call.toolName !== ASSISTANT_NEXT_TOOL_IDS.edit) return false
  const parsed = EditInputSchema.safeParse(call.input)
  return (
    parsed.success &&
    parsed.data.changes.some((change) => !isLibraryOp(change.op))
  )
}

function benchlessRefusal(call: ClientCall): BenchResult | null {
  if (!changesBenchForm(call)) return null
  return { output: BENCHLESS_REFUSAL, error: true }
}

/** 只读、能和同一步里别的只读调用一起跑的（`concurrent-tools.ts`）。 */
function isReadOnlyCall(call: ClientCall): boolean {
  return (
    call.toolName === ASSISTANT_NEXT_TOOL_IDS.find ||
    call.toolName === ASSISTANT_NEXT_TOOL_IDS.look
  )
}

async function* runTool(
  context: V3Context,
  call: ClientCall,
  attachedNames: readonly string[],
  latestUserText: string,
  aliases: string,
): AsyncGenerator<AssistantOperatorEvent, BenchResult> {
  // 没台（首页带小配方照图片台跑，脸不是首页）：只拦改表单与出图，引她自己开台。有台 = 那台允许的全部。
  if (context.face === ASSISTANT_V3_FACE_IDS.home) {
    const refused = benchlessRefusal(call)
    if (refused) return refused
  }
  if (
    wantsAskOnlyTurn(latestUserText) &&
    !isAllowedInAskOnlyTurn(call.toolName)
  ) {
    return { output: ASK_ONLY_REFUSAL, error: true }
  }
  if (
    wantsNoBenchEditTurn(latestUserText) &&
    (changesBenchForm(call) || call.toolName === ASSISTANT_NEXT_TOOL_IDS.open)
  ) {
    return { output: NO_BENCH_EDIT_REFUSAL, error: true }
  }
  if (
    call.toolName === ASSISTANT_NEXT_TOOL_IDS.generate &&
    wantsNoGenerateTurn(latestUserText)
  ) {
    return { output: NO_GENERATE_REFUSAL, error: true }
  }
  switch (call.toolName) {
    case ASSISTANT_NEXT_TOOL_IDS.find: {
      const parsed = parseToolInput(FindInputSchema, call.input, call.toolName)
      if (!parsed.ok) return { output: parsed.error, error: true }
      return yield* runFind(context, parsed.value)
    }
    case ASSISTANT_NEXT_TOOL_IDS.look: {
      const parsed = parseToolInput(LookInputSchema, call.input, call.toolName)
      if (!parsed.ok) return { output: parsed.error, error: true }
      return yield* runLook(
        context,
        parsed.value,
        attachedNames,
        latestUserText,
        aliases,
      )
    }
    case ASSISTANT_NEXT_TOOL_IDS.edit: {
      const parsed = parseToolInput(EditInputSchema, call.input, call.toolName)
      if (!parsed.ok) return { output: parsed.error, error: true }
      return yield* runEdit(context, parsed.value.changes)
    }
    case ASSISTANT_NEXT_TOOL_IDS.ask: {
      const parsed = parseToolInput(AskInputSchema, call.input, call.toolName)
      if (!parsed.ok) return { output: parsed.error, error: true }
      return yield* runAsk(context, parsed.value)
    }
    case ASSISTANT_NEXT_TOOL_IDS.generate: {
      const parsed = parseToolInput(
        GenerateInputSchema,
        call.input,
        call.toolName,
      )
      if (!parsed.ok) return { output: parsed.error, error: true }
      return yield* runGenerate(context, parsed.value)
    }
    case ASSISTANT_NEXT_TOOL_IDS.open: {
      const parsed = parseToolInput(OpenInputSchema, call.input, call.toolName)
      if (!parsed.ok) return { output: parsed.error, error: true }
      return await planOpen(context, parsed.value)
    }
    default:
      return {
        output: `There is no tool called ${call.toolName}. The tools are find, look, edit, ask, generate and open.`,
        error: true,
      }
  }
}
