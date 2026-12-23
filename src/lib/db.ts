import { PrismaPg } from '@prisma/adapter-pg'

import { DATABASE_POOL } from '@/constants/config'
import { PrismaClient } from '@/lib/generated/prisma/client'
import { normalizeDatabaseConnectionString } from '@/lib/database-utils'

function createPrismaClient() {
  const adapter = new PrismaPg({
    connectionString: normalizeDatabaseConnectionString(
      process.env.DATABASE_URL!,
    ),
    max: DATABASE_POOL.MAX_CONNECTIONS,
    connectionTimeoutMillis: DATABASE_POOL.CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: DATABASE_POOL.IDLE_TIMEOUT_MS,
  })
  return new PrismaClient({
    adapter,
    omit: RETIRED_COLUMNS,
    // Prisma 默认只等 2 秒、只跑 5 秒：连接一紧，已付费的结果落库会先被它掐断。
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  })
}

/**
 * 已停读停写、下一次部署删掉的列：先从默认查询里拿掉，删列那次迁移跑起来时
 * 还在线的这一版就不会去查一个已经没有的列。删列那次把对应条目一起删，平时为空。
 * 形如 `{ recipe: { visibility: true } }`。
 */
const RETIRED_COLUMNS = {} as const

const globalForPrisma = globalThis as typeof globalThis & {
  prisma?: ReturnType<typeof createPrismaClient>
}

export const db = globalForPrisma.prisma ?? createPrismaClient()

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = db
}

/**
 * 这个错是不是「撞了唯一约束」（Prisma 的 P2002）。
 *
 * ⚠ **别改成匹配错误文案**：那串字受 Prisma 版本和数据库语言影响，换个版本就
 * 静默失效 —— 而失效的表现是「本该幂等的写变成了 500」，很难查。code 是契约，
 * 文案不是。
 *
 * 用途：并发下两个请求同时通过「先查有没有」的检查、都去写，其中一个必然撞约束。
 * 那一个应当**回查并返回既有行**（对用户就是幂等），而不是把 500 甩出去。
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

/** 连不上、等不到连接、事务超时或写冲突：事务已整个回滚，原样重来一次就可能成。 */
const TRANSIENT_DATABASE_ERROR_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
  'P2034',
  'P2037',
])

/** ⚠ 按文案认是躲不开的：连接池等不到连接时抛的是 pg-pool 的裸 Error，没有错误码。 */
const TRANSIENT_POOL_ERROR_MESSAGE =
  /timeout exceeded when trying to connect|Connection terminated/i

/** 值装不下（太长、超出范围）、关联的行已经没了、要改的行不在了：数据本身的问题，原样重来还是这个结果。 */
const PERMANENT_DATABASE_ERROR_CODES = new Set([
  'P2000',
  'P2003',
  'P2020',
  'P2025',
])

/** 重来也不会成（不是数据库一时不可用）：调用方应该当场给出结果，⛔ 别让人一直等重试。 */
export function isPermanentDatabaseError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' && PERMANENT_DATABASE_ERROR_CODES.has(code)) {
    return true
  }
  return error instanceof Error && error.name === 'PrismaClientValidationError'
}

/** 数据库一时不可用（不是数据本身有问题）：调用方应该抛出去等重试，⛔ 别当成最终失败。 */
export function isTransientDatabaseError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' && TRANSIENT_DATABASE_ERROR_CODES.has(code)) {
    return true
  }
  return (
    error instanceof Error && TRANSIENT_POOL_ERROR_MESSAGE.test(error.message)
  )
}
