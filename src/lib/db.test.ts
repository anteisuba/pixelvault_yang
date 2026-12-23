import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/test'
})

import { isPermanentDatabaseError, isTransientDatabaseError } from '@/lib/db'

describe('isTransientDatabaseError', () => {
  it.each(['P1001', 'P1008', 'P1017', 'P2024', 'P2028', 'P2034', 'P2037'])(
    '%s：一时不可用，值得重来',
    (code) => {
      expect(
        isTransientDatabaseError(Object.assign(new Error('db'), { code })),
      ).toBe(true)
    },
  )

  it.each([
    'timeout exceeded when trying to connect',
    'Connection terminated unexpectedly',
    'Connection terminated due to connection timeout',
  ])('连接池抛的裸错误没有错误码，按文案认：%s', (message) => {
    expect(isTransientDatabaseError(new Error(message))).toBe(true)
  })

  it.each([
    Object.assign(new Error('unique'), { code: 'P2002' }),
    Object.assign(new Error('foreign key'), { code: 'P2003' }),
    new Error('Failed to fetch video for upload (404)'),
    'timeout exceeded when trying to connect',
    null,
  ])('数据本身的问题和别的错误不算：%s', (error) => {
    expect(isTransientDatabaseError(error)).toBe(false)
  })
})

describe('isPermanentDatabaseError', () => {
  it.each(['P2000', 'P2003', 'P2020', 'P2025'])(
    '%s 是数据本身的问题：重来还是这个结果',
    (code) => {
      expect(
        isPermanentDatabaseError(Object.assign(new Error('db'), { code })),
      ).toBe(true)
    },
  )

  it('Prisma 说参数不对也算', () => {
    const error = new Error('Argument `userId` is missing.')
    error.name = 'PrismaClientValidationError'
    expect(isPermanentDatabaseError(error)).toBe(true)
  })

  it.each(['P1001', 'P2028', 'P2034'])('%s 是一时不可用，不算', (code) => {
    expect(
      isPermanentDatabaseError(Object.assign(new Error('db'), { code })),
    ).toBe(false)
  })
})
