import { ASSISTANT_MEMORY_LIFECYCLE } from '@/constants/assistant-memory'

/**
 * 记忆「到哪天为止」⇄ 库里的 `expiresAt`（角色大项目第 ⑦ 步）。客户端与服务端共用。
 *
 * 存的是那天 0 点（UTC）再往后 `graceDays` 天：那天过完、第二天她还记得，再往后就不提了。
 */
const DAY_MS = 24 * 60 * 60 * 1000

export function expiresAtFromUntil(until: string): Date {
  return new Date(
    Date.parse(`${until}T00:00:00Z`) +
      ASSISTANT_MEMORY_LIFECYCLE.graceDays * DAY_MS,
  )
}

/** `expiresAt`（ISO / Date）→ 当初给的那个日子 `YYYY-MM-DD`。 */
export function untilFromExpiresAt(expiresAt: string | Date): string {
  const time =
    typeof expiresAt === 'string' ? Date.parse(expiresAt) : expiresAt.getTime()
  return new Date(time - ASSISTANT_MEMORY_LIFECYCLE.graceDays * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/** 创作者那边今天是几号、星期几（给模型定「到哪天为止」用）。时区认不得就按 UTC。 */
export function todayFor(
  timeZone: string | undefined,
  now = new Date(),
): string {
  const format = (zone: string | undefined) => {
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'long',
    }).format(now)
    return `${date} (${weekday})`
  }
  try {
    return format(timeZone ?? 'UTC')
  } catch {
    return format('UTC')
  }
}

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const MIN_GAP_MS = 5 * MINUTE_MS

function timeOfDayBucket(hour: number): string {
  if (hour < 5) return 'late night'
  if (hour < 8) return 'early morning'
  if (hour < 12) return 'morning'
  if (hour < 14) return 'midday'
  if (hour < 18) return 'afternoon'
  if (hour < 22) return 'evening'
  return 'late evening'
}

/** 距上一条消息过了多久；小于 5 分钟不单列（连续对话），避免刷屏。 */
export function formatMessageGap(
  lastMessageAt: Date | string | null | undefined,
  now = new Date(),
): string | null {
  if (!lastMessageAt) return null
  const at =
    typeof lastMessageAt === 'string'
      ? Date.parse(lastMessageAt)
      : lastMessageAt.getTime()
  if (!Number.isFinite(at)) return null
  const elapsed = now.getTime() - at
  if (elapsed < MIN_GAP_MS) return null
  if (elapsed < HOUR_MS) {
    const minutes = Math.round(elapsed / MINUTE_MS)
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  }
  if (elapsed < DAY_MS) {
    const hours = Math.round(elapsed / HOUR_MS)
    return `${hours} hour${hours === 1 ? '' : 's'} ago`
  }
  const days = Math.round(elapsed / DAY_MS)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  if (days < 30) {
    const weeks = Math.round(days / 7)
    return `${weeks} week${weeks === 1 ? '' : 's'} ago`
  }
  const months = Math.max(1, Math.round(days / 30))
  return `${months} month${months === 1 ? '' : 's'} ago`
}

export interface TurnTimeContext {
  readonly dateLine: string
  readonly localClock: string | null
  readonly timeOfDay: string | null
  readonly gapLabel: string | null
  /** 写进 L3 `turnFactsSection` 的完整一行（以 `TODAY: ` 开头，兼容已有工具说明）。 */
  readonly line: string
}

/**
 * 本轮时间与间隔感知（方案 B 切片 4）：
 * - 只有客户端传了合法 `timeZone` 时才拼本地时刻与时段（避免缺时区时拿 UTC 错判成凌晨）；
 * - 距上次发言超过 5 分钟才附 `Last message: ...`（时区无关，跨会话/同会话均适用）。
 */
export function timeContextFor(input: {
  timeZone?: string
  lastMessageAt?: Date | string | null
  now?: Date
}): TurnTimeContext {
  const now = input.now ?? new Date()
  const dateLine = todayFor(input.timeZone, now)
  let localClock: string | null = null
  let timeOfDay: string | null = null
  if (input.timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: input.timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now)
      const hourPart = parts.find((part) => part.type === 'hour')?.value
      const minutePart = parts.find((part) => part.type === 'minute')?.value
      const hour = hourPart !== undefined ? Number.parseInt(hourPart, 10) : NaN
      if (Number.isFinite(hour) && minutePart !== undefined) {
        const normalizedHour = hour % 24
        localClock = `${String(normalizedHour).padStart(2, '0')}:${minutePart}`
        timeOfDay = timeOfDayBucket(normalizedHour)
      }
    } catch {
      // 无效时区：不猜本地时刻。
    }
  }
  const gapLabel = formatMessageGap(input.lastMessageAt, now)
  const segments = [
    `TODAY: ${dateLine}`,
    localClock && timeOfDay ? `${localClock} (${timeOfDay})` : null,
    gapLabel ? `Last message: ${gapLabel}` : null,
  ].filter((segment): segment is string => Boolean(segment))
  return {
    dateLine,
    localClock,
    timeOfDay,
    gapLabel,
    line: segments.join(' · '),
  }
}
