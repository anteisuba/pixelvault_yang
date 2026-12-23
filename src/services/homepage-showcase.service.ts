import 'server-only'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { CACHE_TAGS, cacheableFn } from '@/lib/cache-tags'
import { HOME_V6_WALL, type HomeV6WallShot } from '@/constants/homepage-v6'

async function fetchWall(): Promise<HomeV6WallShot[]> {
  const ids = HOME_V6_WALL.filter((item) => typeof item === 'string')
  // 挑进名单的作品之后仍可能被作者撤下来：公开、图片、已完成、有缩略图，四条照查。
  const rows = await db.generation.findMany({
    where: {
      id: { in: ids },
      isPublic: true,
      outputType: 'IMAGE',
      status: 'COMPLETED',
      thumbnailUrl: { not: null },
    },
    select: { id: true, thumbnailUrl: true, width: true, height: true },
  })
  const byId = new Map(rows.map((row) => [row.id, row]))

  return HOME_V6_WALL.flatMap((item) => {
    if (typeof item !== 'string') return [item]
    const row = byId.get(item)
    if (!row?.thumbnailUrl) return []
    return [{ id: row.id, src: row.thumbnailUrl, w: row.width, h: row.height }]
  })
}

const cachedWall = cacheableFn(fetchWall, ['home:showcase:v3'], {
  tags: [CACHE_TAGS.galleryPublic],
  revalidate: 300,
})

/**
 * 首页第一屏那面墙：照 `HOME_V6_WALL` 的名单和顺序，画廊里那几张取缩略图，被撤下来的就跳过。
 *
 * ⚠ 首页有 `generateStaticParams`，这里会在**构建期**被调用：库连不上时只用自带图，⛔ 抛错。
 */
export async function getHomeV6WallShots(): Promise<HomeV6WallShot[]> {
  try {
    return await cachedWall()
  } catch (error) {
    logger.warn('Home showcase query failed, showing bundled images only', {
      error: error instanceof Error ? error.message : String(error),
    })
    return HOME_V6_WALL.filter((item) => typeof item !== 'string')
  }
}
