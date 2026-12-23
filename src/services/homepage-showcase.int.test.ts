/**
 * L2a 真库：首页作品墙取数（homepage-showcase.service）。作品走真库；名单是常量，
 * 测试里临时换成这次种的 id、用完换回去（不假模块）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { HOME_V6_WALL, type HomeV6WallShot } from '@/constants/homepage-v6'
import { db } from '@/lib/db'
import { getHomeV6WallShots } from '@/services/homepage-showcase.service'
import { createTestUser, resetDatabase } from '@/test/int/db'
import { seedGeneration } from '@/test/int/seed-generation'

const wall = HOME_V6_WALL as (string | HomeV6WallShot)[]
const original = [...wall]
const bundled = original.filter((item) => typeof item !== 'string')

let me: Awaited<ReturnType<typeof createTestUser>>

beforeEach(async () => {
  await resetDatabase()
  me = await createTestUser()
})
afterEach(() => {
  wall.splice(0, wall.length, ...original)
})

const thumb = (id: string) => `https://cdn.test/${id}-thumb.webp`

async function seedShot(
  extra: Parameters<typeof seedGeneration>[1] = {},
): Promise<string> {
  const gen = await seedGeneration(me.id, {
    isPublic: true,
    outputType: 'IMAGE',
    status: 'COMPLETED',
    width: 1920,
    height: 1080,
    ...extra,
  })
  await db.generation.update({
    where: { id: gen.id },
    data: { thumbnailUrl: thumb(gen.id) },
  })
  return gen.id
}

describe('getHomeV6WallShots（真库）', () => {
  it('⭐ 只有名单里的上墙：别人刚公开的一张进不来', async () => {
    const picked = await seedShot()
    const stranger = await seedShot()
    wall.splice(0, wall.length, bundled[0], picked, bundled[1])

    const shots = await getHomeV6WallShots()
    expect(shots.map((shot) => shot.id)).toEqual([
      bundled[0].id,
      picked,
      bundled[1].id,
    ])
    expect(shots.map((shot) => shot.id)).not.toContain(stranger)
    expect(shots[1]).toEqual({
      id: picked,
      src: thumb(picked),
      w: 1920,
      h: 1080,
    })
  })

  it('挑过的作品后来被撤下 / 没完成 / 不是图 / 没缩略图：跳过，其余照旧', async () => {
    const gone = [
      await seedShot({ isPublic: false }),
      await seedShot({ status: 'FAILED' }),
      await seedShot({ outputType: 'VIDEO' }),
      (await seedGeneration(me.id, { isPublic: true })).id,
      '00000000-0000-0000-0000-000000000000',
    ]
    wall.splice(0, wall.length, ...gone, bundled[0])
    expect((await getHomeV6WallShots()).map((shot) => shot.id)).toEqual([
      bundled[0].id,
    ])
  })

  it('库挂了：整面墙用自带素材，不抛', async () => {
    vi.spyOn(db.generation, 'findMany').mockRejectedValueOnce(
      new Error('ECONNREFUSED'),
    )
    expect(await getHomeV6WallShots()).toEqual(bundled)
    expect(bundled.length).toBeGreaterThanOrEqual(12)
  })
})
