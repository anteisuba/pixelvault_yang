/** L2a 真库：导出我的数据下载成一个 JSON 文件，里面只有自己的东西。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createTestUser, resetDatabase } from '@/test/int/db'
import { seedGeneration } from '@/test/int/seed-generation'
import { createGET, mockAuthenticated } from '@/test/api-helpers'

import { GET } from './route'

vi.mock('server-only', () => ({}))

beforeEach(resetDatabase)

describe('GET /api/account/export', () => {
  it('downloads a JSON file with only my own works', async () => {
    const me = await createTestUser()
    const mine = await seedGeneration(me.id)
    await seedGeneration((await createTestUser()).id)
    mockAuthenticated(me.clerkId)

    const response = await GET(createGET('/api/account/export'))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="antei-data-\d{4}-\d{2}-\d{2}\.json"$/,
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const data = (await response.json()) as { works: { id: string }[] }
    expect(data.works.map((work) => work.id)).toEqual([mine.id])
  })
})
