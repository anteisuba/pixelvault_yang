import 'server-only'

import { db } from '@/lib/db'

/**
 * Make the current user's like on one generation match `liked`, whatever the
 * database held before (repeating the call changes nothing). Returns the state
 * + count.
 */
export async function setLike(
  userId: string,
  generationId: string,
  liked: boolean,
): Promise<{ liked: boolean; likeCount: number }> {
  // Verify generation exists; allow owner to like their own private generations
  const generation = await db.generation.findUnique({
    where: { id: generationId },
    select: { id: true, isPublic: true, userId: true },
  })

  if (!generation) {
    throw new Error('Generation not found')
  }

  if (!generation.isPublic && generation.userId !== userId) {
    throw new Error('Cannot like a private generation')
  }

  if (liked) {
    // An already-liked row hits the unique constraint and is a no-op.
    await db.userLike.createMany({
      data: [{ userId, generationId }],
      skipDuplicates: true,
    })
  } else {
    await db.userLike.deleteMany({ where: { userId, generationId } })
  }

  const likeCount = await db.userLike.count({
    where: { generationId },
  })

  return { liked, likeCount }
}

/**
 * Check if a user has liked specific generations.
 */
export async function getUserLikes(
  userId: string,
  generationIds: string[],
): Promise<Set<string>> {
  const likes = await db.userLike.findMany({
    where: {
      userId,
      generationId: { in: generationIds },
    },
    select: { generationId: true },
  })

  return new Set(likes.map((l) => l.generationId))
}

/**
 * 这一页每件作品的赞数。⛔ 列表 `select` 里别写 `_count: { likes }`：Prisma 会把整张点赞表
 * 归组一遍再挑出这一页。
 */
export async function countLikes(
  generationIds: string[],
): Promise<Map<string, number>> {
  if (generationIds.length === 0) return new Map()
  const rows = await db.userLike.groupBy({
    by: ['generationId'],
    where: { generationId: { in: generationIds } },
    _count: { _all: true },
  })
  return new Map(rows.map((row) => [row.generationId, row._count._all]))
}

/**
 * Bulk add or remove likes for the current user across many generations.
 * Mirrors `batchUpdateVisibility` / `batchDeleteGenerations` — callers
 * pass the ids they've selected in the asset browser plus the desired
 * end state, and the service makes the DB match.
 *
 * Returns the number of rows actually inserted (liked=true) or removed
 * (liked=false). Generations the user can't reach (private + not owner)
 * are silently skipped so a stale selection set can't 500 the whole call.
 */
export async function batchSetLike(
  userId: string,
  generationIds: string[],
  liked: boolean,
): Promise<{ updatedCount: number }> {
  if (generationIds.length === 0) return { updatedCount: 0 }

  // Only operate on generations the user is allowed to like — their own
  // (regardless of visibility) plus anything already public. Matches the
  // permission check in setLike, just expressed as a set query.
  const allowed = await db.generation.findMany({
    where: {
      id: { in: generationIds },
      OR: [{ userId }, { isPublic: true }],
    },
    select: { id: true },
  })
  const allowedIds = allowed.map((g) => g.id)
  if (allowedIds.length === 0) return { updatedCount: 0 }

  if (liked) {
    // createMany + skipDuplicates because the unique constraint on
    // (userId, generationId) means already-liked rows are no-ops.
    const result = await db.userLike.createMany({
      data: allowedIds.map((generationId) => ({ userId, generationId })),
      skipDuplicates: true,
    })
    return { updatedCount: result.count }
  }

  const result = await db.userLike.deleteMany({
    where: {
      userId,
      generationId: { in: allowedIds },
    },
  })
  return { updatedCount: result.count }
}
