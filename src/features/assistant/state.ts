import 'server-only'

import { gunzipSync, gzipSync } from 'node:zlib'

import { Redis } from '@upstash/redis'
import type { ModelMessage, ToolResultPart } from 'ai'

import { logger } from '@/lib/logger'
import type {
  AssistantV3ClipRef,
  AssistantV3HistorySummary,
  AssistantV3PictureRef,
  AssistantV3Transcript,
} from '@/types/assistant-v3'
import type { BenchReadbackRequest } from '@/features/assistant/bench-readback'
import type { CanvasBatch } from '@/features/assistant/canvas'
import type { BenchOpening } from '@/features/assistant/open'

/**
 * 一轮跑到一半的样子（服务端存，接力时按轮号取回）。
 *
 * ── 为什么不再整份交给浏览器 ───────────────────────────────────────
 * 新内核每一步都把模型的**完整回复**原样接回去（思考、签名、联网结果）—— 思路才接得上。
 * 这一份动辄几百 KB，浏览器来回搬既慢又超请求上限；所以存在服务端（Redis，压缩，1 小时过期），
 * 接力时浏览器只带轮号（v3 本轮记录那条板子上的 `turn`）。
 * ⚠ 图在这里只存地址（`image` 是网址字符串），每一跳现下字节 —— 存字节就太大了。
 * ⚠ 取不回来（过期 / Redis 挂了）就从这一句重新开一轮，⛔ 不报错卡死。
 */
export interface NextTurnState {
  readonly turnId: string
  readonly hop: number
  /** 发给模型的整段：这一轮的用户消息 + 每一步的完整回复与工具结果。⛔ 不含系统提示与之前几轮的对白。 */
  readonly messages: ModelMessage[]
  /** v3 形状的本轮记录（过程记录表与评测读它）。 */
  readonly transcript: AssistantV3Transcript
  /** 这一轮用的是哪条接法（第一次被拒时换过就记着，接力那一跳不再试一遍）。 */
  readonly modelPath: string
  /** 这一轮用的型号。接力时创作者换了型号，旧型号的思考与联网记录不交给新型号。 */
  readonly modelId?: string
  /** 首跳定下的缓存键（接力各跳原样沿用，避免首轮建出会话 id 后键漂移导致前缀重算）。 */
  readonly cacheKey?: string
  /** 开轮时附在消息里的图的名字（look 认名字用）。 */
  readonly attachedNames: readonly string[]
  readonly latestUserText: string
  /** 时间线上的步号接着往下排。 */
  readonly stepSeq: number
  /** 这一轮到上一跳为止喂给模型的输入 token（花费上限按它累计，`maxTurnInputTokens`）。 */
  readonly inputTokens?: number
  /** 第一跳定下的之前几轮：带最后几轮、接哪一份摘要（第 6 步）。接力那几跳照它，逐字不变。 */
  readonly history?: {
    readonly turns: number
    readonly summary?: AssistantV3HistorySummary
  }
  /**
   * 画布（第 9a 步）：停在 `canvas_sync` 时那一步还没交回的工具结果。`results` 是当场就有结果的
   * 那几次调用，`canvas` 是交给浏览器落的那几次 edit（下一跳按落没落补上），`looked` 是那一步看过的图。
   * 开台（第 9e 步）：停在 `bench_open` 时 `open` 是那次调用，下一跳在新台上补上它的结果（新台的板子）。
   */
  readonly pending?: {
    readonly results: ToolResultPart[]
    readonly looked: AssistantV3PictureRef[]
    readonly lookedClips?: AssistantV3ClipRef[]
    readonly canvas: readonly PendingCanvasEdit[]
    readonly open?: PendingOpen
    /** 工作台：停在 `bench_sync` 时交给浏览器落表单的那几次 edit（下一跳按真实快照读回）。 */
    readonly bench?: readonly PendingBenchEdit[]
  }
  /**
   * 这一轮里创作者要的表单值有没落成的（被拒 / 读回对不上）：接力那几跳照旧不发起生成确认
   * （`kernel.ts` 的 `NOT_RUN_UNLANDED_REQUEST`）。⛔ 只记在跳里会在 `bench_sync` 那一停丢掉。
   */
  readonly unlanded?: true
}

export interface PendingBenchEdit {
  readonly toolCallId: string
  readonly toolName: string
  /** 服务端当场那几行（每一条改动规划成了什么、被拒的为什么）。 */
  readonly lines: string
  /** 这几行里有没有被拒的（读回全对上也照旧算失败）。 */
  readonly error: boolean
  readonly requested: readonly BenchReadbackRequest[]
}

export interface PendingOpen {
  readonly toolCallId: string
  readonly toolName: string
  readonly opening: BenchOpening
}

export interface PendingCanvasEdit {
  readonly toolCallId: string
  readonly toolName: string
  /** 当场落下的那几条（改库等）与「交给画布」那几行。 */
  readonly lines: string
  readonly input: CanvasBatch['input']
  /** 落之前板子上已有的卡（加了卡的那一批才记，接力时认出哪几张是新建的）。 */
  readonly knownIds?: readonly string[]
}

const KEY_PREFIX = 'antei:assistant-next:turn'
const TTL_SECONDS = 60 * 60
/** 压缩后超过这个数就不存了（Upstash 单条请求上限 1MB，留余量）。 */
const MAX_STORED_BYTES = 900_000
const MAX_MEMORY_ENTRIES = 50

const memory = new Map<string, { value: string; expiresAt: number }>()

let client: Redis | null = null
let identity = ''

/** 助手这一层共用的 Upstash 客户端（轮状态、回合事件日志）；没配就是 `null`，调用方退回进程内存。 */
export function assistantRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  const next = `${url}\u0000${token}`
  if (!client || identity !== next) {
    client = new Redis({ url, token })
    identity = next
  }
  return client
}

function keyOf(userId: string, turnId: string): string {
  return `${KEY_PREFIX}:${userId}:${turnId}`
}

export function encodeTurnState(state: NextTurnState): string {
  return gzipSync(Buffer.from(JSON.stringify(state), 'utf8')).toString('base64')
}

export function decodeTurnState(value: string): NextTurnState | null {
  try {
    const parsed = JSON.parse(
      gunzipSync(Buffer.from(value, 'base64')).toString('utf8'),
    ) as NextTurnState
    return Array.isArray(parsed.messages) && typeof parsed.turnId === 'string'
      ? parsed
      : null
  } catch {
    return null
  }
}

export async function saveTurnState(
  userId: string,
  state: NextTurnState,
): Promise<boolean> {
  const value = encodeTurnState(state)
  if (value.length > MAX_STORED_BYTES) {
    logger.warn('assistant next turn state too large to keep', {
      userId,
      turnId: state.turnId,
      bytes: value.length,
    })
    return false
  }
  const key = keyOf(userId, state.turnId)
  const store = assistantRedis()
  if (store) {
    try {
      await store.set(key, value, { ex: TTL_SECONDS })
      return true
    } catch (error) {
      logger.warn('assistant next turn state not saved', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }
  const now = Date.now()
  for (const [entry, held] of memory)
    if (held.expiresAt <= now || memory.size >= MAX_MEMORY_ENTRIES)
      memory.delete(entry)
  memory.set(key, { value, expiresAt: now + TTL_SECONDS * 1000 })
  return true
}

export async function loadTurnState(
  userId: string,
  turnId: string,
): Promise<NextTurnState | null> {
  const key = keyOf(userId, turnId)
  const store = assistantRedis()
  if (store) {
    try {
      const value = await store.get<string>(key)
      return typeof value === 'string' ? decodeTurnState(value) : null
    } catch (error) {
      logger.warn('assistant next turn state not loaded', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }
  const held = memory.get(key)
  if (!held || held.expiresAt <= Date.now()) return null
  return decodeTurnState(held.value)
}
