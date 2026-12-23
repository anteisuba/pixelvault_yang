/**
 * Distributed rate limiter using Upstash Redis.
 * Shared across all Vercel serverless instances.
 *
 * Falls back to in-memory limiting if Redis is unavailable or too slow.
 */

import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'
import { logger } from '@/lib/logger'

// ─── Redis Client ───────────────────────────────────────────────

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
  // 默认重试 5 次、越等越久：连不上（或本地没配）时，每次检查都会等满下面的超时。
  retry: { retries: 1, backoff: () => 50 },
})

// ─── Rate Limiter Cache ─────────────────────────────────────────
// Cache Ratelimit instances by config to avoid creating new ones each call

/**
 * 每次检查最多等 Redis 多久（毫秒）。每条路由都要过这道检查，Redis 变慢不能把整站
 * 拖住；等不到就按 Redis 不可用处理。
 */
const REDIS_TIMEOUT_MS = 800

const limiters = new Map<string, Ratelimit>()

function getLimiter(limit: number, windowSeconds: number): Ratelimit {
  const cacheKey = `${limit}:${windowSeconds}`
  let limiter = limiters.get(cacheKey)
  if (!limiter) {
    limiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s`),
      prefix: 'pv:rl',
      timeout: REDIS_TIMEOUT_MS,
    })
    limiters.set(cacheKey, limiter)
  }
  return limiter
}

// ─── In-Memory Bucket ───────────────────────────────────────────

interface MemoryEntry {
  tokens: number
  lastRefill: number
}

const memoryStore = new Map<string, MemoryEntry>()
/**
 * 键是「路由 + 人」，默认上限让每条路由都往里记。太小的话，忙的时候一个桶几秒就被挤
 * 出去、再来又是满的，等于没拦。写满约 5 MB。
 */
const MAX_MEMORY_STORE_ENTRIES = 50_000

function evictOldestMemoryEntry(): void {
  if (memoryStore.size < MAX_MEMORY_STORE_ENTRIES) return

  const oldestKey = memoryStore.keys().next().value
  if (oldestKey !== undefined) {
    memoryStore.delete(oldestKey)
  }
}

function memoryRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  cost: number,
): RateLimitResult {
  const now = Date.now()
  const windowMs = windowSeconds * 1000

  let entry = memoryStore.get(key)
  if (entry) {
    // Refresh insertion order so the hard cap behaves like an LRU cache.
    memoryStore.delete(key)
  } else {
    evictOldestMemoryEntry()
    entry = { tokens: limit, lastRefill: now }
  }
  memoryStore.set(key, entry)

  const elapsed = now - entry.lastRefill
  const refill = Math.floor((elapsed / windowMs) * limit)
  if (refill > 0) {
    entry.tokens = Math.min(limit, entry.tokens + refill)
    entry.lastRefill = now
  }

  if (entry.tokens < cost) {
    return { success: false, remaining: entry.tokens }
  }

  entry.tokens -= cost
  return { success: true, remaining: entry.tokens }
}

// ─── Public API ─────────────────────────────────────────────────

export interface RateLimitOptions {
  /** Max requests in the window */
  limit: number
  /** Window size in seconds */
  windowSeconds: number
  /** 只在本实例的内存里数，不问 Redis：给只拦失控脚本的宽松上限用，每个请求省一次往返。 */
  perInstance?: boolean
  /**
   * 花平台自己钱的动作开这个：线上 Redis 不可用时拒绝，不退回内存桶（每个实例各数
   * 各的，合起来就不是这个数了）。本地和测试环境照常走内存桶。
   */
  failClosed?: boolean
  /** 这一次算几次，默认 1。 */
  cost?: number
}

interface RateLimitResult {
  success: boolean
  remaining: number
  /** 不是超了上限，是 Redis 不可用而被 `failClosed` 拒绝：调用方别说成「请求太多」。 */
  unavailable?: true
}

/**
 * Rate limit a key using distributed Redis (Upstash).
 * Falls back to in-memory if Redis is unavailable, unless `failClosed` is set.
 */
export async function rateLimit(
  key: string,
  { limit, windowSeconds, perInstance, failClosed, cost = 1 }: RateLimitOptions,
): Promise<RateLimitResult> {
  if (perInstance) return memoryRateLimit(key, limit, windowSeconds, cost)

  try {
    if (!process.env.UPSTASH_REDIS_REST_URL) {
      throw new Error('Redis is not configured')
    }
    const limiter = getLimiter(limit, windowSeconds)
    const result = await limiter.limit(key, { rate: cost })
    // 库在超时时返回 success: true；那不是一次真的计数，按 Redis 不可用处理。
    if (result.reason === 'timeout') {
      throw new Error(`Redis did not answer within ${REDIS_TIMEOUT_MS} ms`)
    }
    return {
      success: result.success,
      remaining: result.remaining,
    }
  } catch (error) {
    const context = {
      error: error instanceof Error ? error.message : String(error),
      key,
    }
    if (failClosed && process.env.NODE_ENV === 'production') {
      logger.error('Redis rate limit unavailable, request refused', context)
      return { success: false, remaining: 0, unavailable: true }
    }
    // Redis down — fall back to in-memory (still better than no limiting)
    logger.warn(
      'Redis rate limit unavailable, using in-memory fallback',
      context,
    )
    return memoryRateLimit(key, limit, windowSeconds, cost)
  }
}
