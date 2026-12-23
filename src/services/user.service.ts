import 'server-only'

import { cache } from 'react'
import { randomBytes } from 'node:crypto'
import { clerkClient } from '@clerk/nextjs/server'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { clerkAvatarToStore } from '@/lib/account-avatar'
import { invalidatePublicGalleryCache } from '@/lib/cache-tags'
import { redactHiddenPrompt } from '@/lib/hidden-prompt'
import { closedAccountEmail, purgedAccountEmail } from '@/constants/account'
import { PAGINATION, PROFILE } from '@/constants/config'
import {
  deleteFromR2,
  deleteManyFromR2,
  fetchAsBuffer,
  uploadToR2,
} from '@/services/storage/r2'
import type { User } from '@/lib/generated/prisma/client'
import type {
  CreatorProfileWithImages,
  UpdateProfileRequest,
  ViewerRelation,
} from '@/types'

export type { User }

interface DecodedCreatorProfileCursor {
  id: string
  createdAt: Date
  isFeatured: boolean
}

// ─── Username Helpers ────────────────────────────────────────────

function isReservedUsername(username: string): boolean {
  return PROFILE.RESERVED_USERNAMES.includes(username.toLowerCase())
}

function isValidUsernameFormat(username: string): boolean {
  return (
    username.length >= PROFILE.USERNAME_MIN_LENGTH &&
    username.length <= PROFILE.USERNAME_MAX_LENGTH &&
    PROFILE.USERNAME_PATTERN.test(username)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeCreatorProfileCursor(row: {
  id: string
  createdAt: Date
  isFeatured: boolean
}): string {
  return Buffer.from(
    JSON.stringify({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      isFeatured: row.isFeatured,
    }),
  ).toString('base64url')
}

function decodeCreatorProfileCursor(
  cursor?: string,
): DecodedCreatorProfileCursor | null {
  if (!cursor) return null

  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown
    if (!isRecord(parsed)) return null
    if (typeof parsed.id !== 'string') return null
    if (typeof parsed.createdAt !== 'string') return null
    if (typeof parsed.isFeatured !== 'boolean') return null

    const createdAt = new Date(parsed.createdAt)
    if (Number.isNaN(createdAt.getTime())) return null

    return {
      id: parsed.id,
      createdAt,
      isFeatured: parsed.isFeatured,
    }
  } catch {
    return null
  }
}

function buildCreatorProfileCursorWhere(
  cursor: DecodedCreatorProfileCursor | null,
): Record<string, unknown> | null {
  if (!cursor) return null

  const sameFeaturedOlder = {
    AND: [
      { isFeatured: cursor.isFeatured },
      { createdAt: { lt: cursor.createdAt } },
    ],
  }
  const sameFeaturedSameTimeLowerId = {
    AND: [
      { isFeatured: cursor.isFeatured },
      { createdAt: cursor.createdAt },
      { id: { lt: cursor.id } },
    ],
  }

  return {
    OR: cursor.isFeatured
      ? [{ isFeatured: false }, sameFeaturedOlder, sameFeaturedSameTimeLowerId]
      : [sameFeaturedOlder, sameFeaturedSameTimeLowerId],
  }
}

/**
 * Derive a username from the Clerk username, or make up a neutral one.
 * Appends random 4-digit suffix on collision.
 *
 * ⛔ 别拿邮箱前缀凑：用户名是公开的（主页地址、作者署名），邮箱不是。
 */
async function deriveUsername(clerkUsername: string | null): Promise<string> {
  let base = (clerkUsername ?? `user-${randomBytes(4).toString('hex')}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')

  // Ensure it starts with a letter
  if (!/^[a-z]/.test(base)) base = `u${base}`

  // Clamp length
  base = base.slice(0, PROFILE.USERNAME_MAX_LENGTH - 5) // leave room for suffix

  if (base.length < PROFILE.USERNAME_MIN_LENGTH) {
    base = base.padEnd(PROFILE.USERNAME_MIN_LENGTH, '0')
  }

  // Check reservation + uniqueness
  let candidate = base
  if (isReservedUsername(candidate)) {
    candidate = `${base}${Math.floor(1000 + Math.random() * 9000)}`
  }

  const existing = await db.user.findUnique({
    where: { username: candidate },
  })
  if (existing) {
    candidate = `${base}${Math.floor(1000 + Math.random() * 9000)}`
  }

  return candidate
}

// ─── Core User Functions ─────────────────────────────────────────

export async function getUserByClerkId(clerkId: string): Promise<User | null> {
  return db.user.findUnique({
    where: { clerkId },
  })
}

interface ProvisionVerifiedClerkUserParams {
  clerkId: string
  email: string
  emailVerificationStatus: string | null | undefined
  displayName?: string | null
  avatarUrl?: string | null
}

/**
 * Whether this runtime may remap `User.clerkId` for an existing verified email.
 *
 * - Production Vercel: yes — Clerk instance migrations keep the internal User.id.
 * - Local (no VERCEL_ENV): yes — Clerk *development* keys re-issue IDs and must
 *   attach to the existing local/shared DB row, otherwise every ensureUser API
 *   hard-500s with "relinking only allowed in Production".
 * - Vercel Preview / Vercel Development: no — must not steal production rows.
 */
export function allowsVerifiedEmailRelink(): boolean {
  const vercelEnv = process.env.VERCEL_ENV
  return vercelEnv === 'production' || vercelEnv == null || vercelEnv === ''
}

/**
 * Provision a Clerk user from a verified primary email.
 *
 * When relinking is allowed, an existing email is atomically remapped to the
 * new Clerk instance ID while preserving the internal User.id and every
 * relation attached to it. Preview deploys never take that mapping path.
 */
export async function provisionVerifiedClerkUser(
  params: ProvisionVerifiedClerkUserParams,
): Promise<User> {
  if (params.emailVerificationStatus !== 'verified') {
    throw new Error(
      'A verified primary email is required to provision a Clerk user',
    )
  }

  const email = params.email.trim().toLowerCase()
  const existingByClerkId = await db.user.findUnique({
    where: { clerkId: params.clerkId },
  })

  if (existingByClerkId) {
    // 晚到的 `user.updated`：已注销的号，⛔ 把邮箱和名字写回来（那样清理也找不到它了）。
    if (existingByClerkId.isDeleted) return existingByClerkId

    const updates: Partial<Pick<User, 'email' | 'displayName' | 'avatarUrl'>> =
      {}

    if (existingByClerkId.email !== email) updates.email = email
    if (
      existingByClerkId.displayName === null &&
      params.displayName !== undefined
    ) {
      updates.displayName = params.displayName
    }
    if (!existingByClerkId.avatarUrl && params.avatarUrl !== undefined) {
      updates.avatarUrl = params.avatarUrl
    }

    if (Object.keys(updates).length === 0) return existingByClerkId

    return db.user.update({
      where: { id: existingByClerkId.id },
      data: updates,
    })
  }

  const createData = {
    clerkId: params.clerkId,
    email,
    ...(params.displayName !== undefined && {
      displayName: params.displayName,
    }),
    ...(params.avatarUrl !== undefined && { avatarUrl: params.avatarUrl }),
  }

  if (allowsVerifiedEmailRelink()) {
    return db.user.upsert({
      where: { email },
      // This is the migration: update only the external identity pointer.
      // Profile fields and the internal User.id remain untouched.
      update: { clerkId: params.clerkId },
      create: createData,
    })
  }

  const existingByEmail = await db.user.findUnique({ where: { email } })
  if (existingByEmail) {
    throw new Error(
      'Verified email relinking is only allowed in Production (and local dev); blocked on Vercel Preview',
    )
  }

  return db.user.create({ data: createData })
}

/**
 * Get or create a DB user for the given Clerk ID (JIT provisioning).
 * Now also syncs displayName, avatarUrl, and derives username on first visit.
 */
export const ensureUser = cache(async (clerkId: string): Promise<User> => {
  const existing = await db.user.findUnique({ where: { clerkId } })

  if (existing) {
    // 有用户名 = 已经同步过一次。⛔ 别再等 displayName 也有：邮箱验证码注册的人在 Clerk
    // 那边没有名字，那样他每个请求都要问一次 Clerk、写一次库。之后改名走 webhook。
    if (existing.username) return existing

    // Sync missing fields from Clerk
    const client = await clerkClient()
    const clerkUser = await client.users.getUser(clerkId)

    const updates: Partial<
      Pick<User, 'username' | 'displayName' | 'avatarUrl'>
    > = { username: await deriveUsername(clerkUser.username) }

    if (existing.displayName === null) {
      updates.displayName =
        clerkUser.fullName ?? clerkUser.firstName ?? clerkUser.username ?? null
    }
    if (!existing.avatarUrl) {
      updates.avatarUrl = clerkAvatarToStore(
        clerkUser.imageUrl,
        clerkUser.hasImage,
      )
    }

    return db.user.update({ where: { id: existing.id }, data: updates })
  }

  // New user — create with Clerk data
  const client = await clerkClient()
  const clerkUser = await client.users.getUser(clerkId)
  const primaryEmail = clerkUser.emailAddresses.find(
    (emailAddress) => emailAddress.id === clerkUser.primaryEmailAddressId,
  )
  if (!primaryEmail) throw new Error('No email found for Clerk user')

  const provisionedUser = await provisionVerifiedClerkUser({
    clerkId,
    email: primaryEmail.emailAddress,
    emailVerificationStatus: primaryEmail.verification?.status,
    displayName:
      clerkUser.fullName ?? clerkUser.firstName ?? clerkUser.username ?? null,
    avatarUrl: clerkAvatarToStore(clerkUser.imageUrl, clerkUser.hasImage),
  })

  const updates: Partial<Pick<User, 'username' | 'displayName' | 'avatarUrl'>> =
    {}

  if (!provisionedUser.username) {
    updates.username = await deriveUsername(clerkUser.username)
  }
  if (provisionedUser.displayName === null) {
    updates.displayName =
      clerkUser.fullName ?? clerkUser.firstName ?? clerkUser.username ?? null
  }
  if (!provisionedUser.avatarUrl) {
    updates.avatarUrl = clerkAvatarToStore(
      clerkUser.imageUrl,
      clerkUser.hasImage,
    )
  }

  if (Object.keys(updates).length > 0) {
    return db.user.update({
      where: { id: provisionedUser.id },
      data: updates,
    })
  }

  return provisionedUser
})

// ─── Profile Functions ───────────────────────────────────────────

/**
 * Validate a username for update (format + reserved + unique).
 * Returns error message or null if valid.
 */
export async function validateUsername(
  username: string,
  currentUserId: string,
): Promise<string | null> {
  if (!isValidUsernameFormat(username)) {
    return 'Username must be 3-30 characters, start with a letter, and contain only letters, numbers, and hyphens'
  }

  if (isReservedUsername(username)) {
    return 'This username is reserved'
  }

  const existing = await db.user.findUnique({
    where: { username: username.toLowerCase() },
  })

  if (existing && existing.id !== currentUserId) {
    return 'This username is already taken'
  }

  return null
}

/**
 * Update the current user's profile.
 */
export async function updateProfile(
  userId: string,
  data: UpdateProfileRequest,
): Promise<Pick<User, 'username' | 'displayName' | 'bio' | 'isPublic'>> {
  if (data.username) {
    const error = await validateUsername(data.username, userId)
    if (error) throw new Error(error)
    data.username = data.username.toLowerCase()
  }

  const updated = await db.user.update({
    where: { id: userId },
    data: {
      ...(data.username !== undefined && { username: data.username }),
      ...(data.displayName !== undefined && { displayName: data.displayName }),
      ...(data.bio !== undefined && { bio: data.bio }),
      ...(data.isPublic !== undefined && { isPublic: data.isPublic }),
    },
    select: {
      username: true,
      displayName: true,
      bio: true,
      isPublic: true,
    },
  })

  return updated as Pick<User, 'username' | 'displayName' | 'bio' | 'isPublic'>
}

// ─── Profile Image Upload ────────────────────────────────────────

function generateProfileImageKey(
  userId: string,
  type: 'avatar' | 'banner',
  mimeType: string,
): string {
  const date = new Date().toISOString().slice(0, 10)
  const random = randomBytes(8).toString('hex')
  const ext = mimeType.includes('webp')
    ? 'webp'
    : mimeType.includes('png')
      ? 'png'
      : 'jpg'
  return `profiles/${userId}/${type}/${date}_${random}.${ext}`
}

/**
 * Upload a new avatar image to R2 and update the user record.
 * Deletes the previous custom avatar if one exists.
 */
export async function uploadAvatar(
  userId: string,
  imageData: string,
): Promise<{ url: string }> {
  const { buffer, mimeType } = await fetchAsBuffer(imageData)

  if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(mimeType)) {
    throw new Error('Unsupported image type. Use JPEG, PNG, or WebP.')
  }
  if (buffer.length > PROFILE.AVATAR_MAX_SIZE_BYTES) {
    throw new Error('Avatar image must be under 5 MB')
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { avatarStorageKey: true },
  })

  // Delete old custom avatar from R2
  if (user?.avatarStorageKey) {
    await deleteFromR2(user.avatarStorageKey).catch(() => {})
  }

  const key = generateProfileImageKey(userId, 'avatar', mimeType)
  const url = await uploadToR2({ data: buffer, key, mimeType })

  await db.user.update({
    where: { id: userId },
    data: { avatarUrl: url, avatarStorageKey: key },
  })

  return { url }
}

/**
 * Upload a new banner image to R2 and update the user record.
 * Deletes the previous banner if one exists.
 */
export async function uploadBanner(
  userId: string,
  imageData: string,
): Promise<{ url: string }> {
  const { buffer, mimeType } = await fetchAsBuffer(imageData)

  if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(mimeType)) {
    throw new Error('Unsupported image type. Use JPEG, PNG, or WebP.')
  }
  if (buffer.length > PROFILE.BANNER_MAX_SIZE_BYTES) {
    throw new Error('Banner image must be under 10 MB')
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { bannerStorageKey: true },
  })

  // Delete old banner from R2
  if (user?.bannerStorageKey) {
    await deleteFromR2(user.bannerStorageKey).catch(() => {})
  }

  const key = generateProfileImageKey(userId, 'banner', mimeType)
  const url = await uploadToR2({ data: buffer, key, mimeType })

  await db.user.update({
    where: { id: userId },
    data: { bannerUrl: url, bannerStorageKey: key },
  })

  return { url }
}

/**
 * Get a public creator profile by username with paginated public generations.
 */
export async function getCreatorProfile(
  username: string,
  viewerUserId: string | null,
  page: number = 1,
  limit: number = PROFILE.POLAROID_PAGE_SIZE,
  cursor?: string,
): Promise<
  | (CreatorProfileWithImages & {
      viewerRelation: ViewerRelation
      userId: string
    })
  | {
      private: true
      username: string
      displayName: string | null
      avatarUrl: string | null
    }
  | null
> {
  const user = await db.user.findUnique({
    where: { username: username.toLowerCase() },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      bannerUrl: true,
      bio: true,
      isPublic: true,
      createdAt: true,
    },
  })

  if (!user || !user.username) return null

  // Allow owner to view their own profile even if not public
  const isOwnProfile = viewerUserId === user.id
  if (!user.isPublic && !isOwnProfile) {
    return {
      private: true as const,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
    }
  }

  // Fetch counts in parallel
  const [publicImageCount, likeCount, followerCount, followingCount] =
    await Promise.all([
      db.generation.count({
        where: { userId: user.id, isPublic: true },
      }),
      db.userLike.count({
        where: {
          generation: { userId: user.id, isPublic: true },
        },
      }),
      db.userFollow.count({ where: { followingId: user.id } }),
      db.userFollow.count({ where: { followerId: user.id } }),
    ])

  // Fetch public generations with like info. Keep `page` for first-load
  // compatibility, but use cursor predicates for load-more calls.
  const decodedCursor = decodeCreatorProfileCursor(cursor)
  const baseWhere = { userId: user.id, isPublic: true }
  const cursorWhere = buildCreatorProfileCursorWhere(decodedCursor)
  const generationWhere = cursorWhere
    ? { AND: [baseWhere, cursorWhere] }
    : baseWhere
  const generations = await db.generation.findMany({
    where: generationWhere,
    orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    ...(decodedCursor ? {} : { skip: (page - 1) * limit }),
    take: limit + 1,
    include: {
      _count: { select: { likes: true } },
      ...(viewerUserId
        ? {
            likes: {
              where: { userId: viewerUserId },
              select: { id: true },
            },
          }
        : {}),
    },
  })
  const hasMore = generations.length > limit
  const pageGenerations = hasMore ? generations.slice(0, limit) : generations
  const lastGeneration = pageGenerations[pageGenerations.length - 1]
  const nextCursor =
    hasMore && lastGeneration
      ? encodeCreatorProfileCursor(lastGeneration)
      : null

  // Viewer relation
  let isFollowing = false
  if (viewerUserId && !isOwnProfile) {
    const follow = await db.userFollow.findUnique({
      where: {
        followerId_followingId: {
          followerId: viewerUserId,
          followingId: user.id,
        },
      },
    })
    isFollowing = !!follow
  }

  const mappedGenerations = pageGenerations.map((g) =>
    redactHiddenPrompt({
      id: g.id,
      createdAt: g.createdAt,
      outputType: g.outputType,
      status: g.status,
      url: g.url,
      storageKey: g.storageKey,
      mimeType: g.mimeType,
      thumbnailUrl: g.thumbnailUrl,
      thumbnailStorageKey: g.thumbnailStorageKey,
      previewUrl: g.previewUrl,
      previewStorageKey: g.previewStorageKey,
      width: g.width,
      height: g.height,
      duration: g.duration,
      referenceImageUrl: g.referenceImageUrl,
      prompt: g.prompt,
      negativePrompt: g.negativePrompt,
      model: g.model,
      provider: g.provider,
      requestCount: g.requestCount,
      isPublic: g.isPublic,
      isPromptPublic: g.isPromptPublic,
      userId: g.userId,
      likeCount: g._count.likes,
      isLiked: 'likes' in g ? (g.likes as { id: string }[]).length > 0 : false,
      isFeatured: g.isFeatured,
      creator: {
        username: user.username!,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
    }),
  ) as CreatorProfileWithImages['generations']

  return {
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bannerUrl: user.bannerUrl,
    bio: user.bio,
    isPublic: user.isPublic,
    createdAt: user.createdAt,
    publicImageCount,
    likeCount,
    followerCount,
    followingCount,
    generations: mappedGenerations,
    total: publicImageCount,
    hasMore,
    nextCursor,
    viewerRelation: {
      isFollowing,
      isOwnProfile,
    },
  }
}

/**
 * List usernames of public, non-deleted creators for sitemap generation.
 * Username-only select, offset-paginated — no profile or generation data.
 *
 * 只列真的公开过作品的人：没发过东西的主页是空页，也没有理由替他登到搜索引擎里。
 */
export async function listPublicCreatorUsernames({
  page = PAGINATION.DEFAULT_PAGE,
  limit = PAGINATION.DEFAULT_LIMIT,
}: {
  page?: number
  limit?: number
} = {}): Promise<string[]> {
  const users = await db.user.findMany({
    where: {
      isPublic: true,
      isDeleted: false,
      username: { not: null },
      generations: { some: { isPublic: true } },
    },
    select: { username: true },
    orderBy: { username: 'asc' },
    skip: (page - 1) * limit,
    take: limit,
  })

  return users
    .map((user) => user.username)
    .filter((username): username is string => username !== null)
}

/**
 * Force-sync the current user's avatar from Clerk.
 * Call after the user edits their profile in Clerk's UI.
 */
export async function refreshAvatarFromClerk(
  clerkId: string,
): Promise<User | null> {
  const user = await db.user.findUnique({ where: { clerkId } })
  if (!user) return null

  const client = await clerkClient()
  const clerkUser = await client.users.getUser(clerkId)
  const newAvatarUrl = clerkAvatarToStore(
    clerkUser.imageUrl,
    clerkUser.hasImage,
  )

  if (newAvatarUrl !== user.avatarUrl) {
    return db.user.update({
      where: { id: user.id },
      data: { avatarUrl: newAvatarUrl },
    })
  }

  return user
}

/**
 * 账号在 Clerk 那边关掉之后（设置里注销、或 `user.deleted`，两边都会来一次）：作品和分享出去的
 * 对话全部下架，密钥与连接作废，公开资料与邮箱清空。文件和记录由每日清理删
 * （`purgeClosedAccounts`）。
 * 行留着只为外键；邮箱换成占位，他以后用同一个邮箱回来是一个全新的号，⛔ 接回旧资料。
 */
export async function closeUserAccount(clerkId: string): Promise<void> {
  const user = await db.user.findUnique({
    where: { clerkId },
    select: {
      id: true,
      email: true,
      avatarStorageKey: true,
      bannerStorageKey: true,
    },
  })

  if (!user) {
    logger.warn('closeUserAccount: user not found, skipping', { clerkId })
    return
  }
  // 迟到的重复通知：已经删干净的号，⛔ 改回「等着删」。
  if (user.email === purgedAccountEmail(user.id)) return

  const owned = { userId: user.id }
  await db.$transaction([
    db.user.update({
      where: { id: user.id },
      data: {
        isDeleted: true,
        isPublic: false,
        email: closedAccountEmail(user.id),
        username: null,
        displayName: null,
        bio: null,
        avatarUrl: null,
        avatarStorageKey: null,
        bannerUrl: null,
        bannerStorageKey: null,
        civitaiToken: null,
      },
    }),
    db.generation.updateMany({
      where: { ...owned, OR: [{ isPublic: true }, { isPromptPublic: true }] },
      data: { isPublic: false, isPromptPublic: false },
    }),
    db.loraAsset.updateMany({
      where: { ...owned, isPublic: true },
      data: { isPublic: false },
    }),
    db.assistantConversationShare.deleteMany({
      where: { conversation: owned },
    }),
    db.userApiKey.deleteMany({ where: owned }),
    db.mcpToken.deleteMany({ where: owned }),
  ])
  invalidatePublicGalleryCache()

  const profileImages = [user.avatarStorageKey, user.bannerStorageKey].filter(
    (key): key is string => key !== null,
  )
  await deleteManyFromR2(profileImages)

  logger.info('User account closed', {
    clerkId,
    userId: user.id,
  })
}
