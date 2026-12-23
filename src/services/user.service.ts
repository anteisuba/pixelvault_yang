import 'server-only'

import { cache } from 'react'
import { randomBytes } from 'node:crypto'
import { clerkClient } from '@clerk/nextjs/server'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { clerkAvatarToStore } from '@/lib/account-avatar'
import {
  invalidatePublicGalleryCache,
  invalidateSitemapCache,
} from '@/lib/cache-tags'
import { redactHiddenPrompt } from '@/lib/hidden-prompt'
import { closedAccountEmail, purgedAccountEmail } from '@/constants/account'
import { PAGINATION, PROFILE } from '@/constants/config'
import { countLikes, getUserLikes } from '@/services/like.service'
import {
  deleteFromR2,
  deleteManyFromR2,
  fetchAsBuffer,
  uploadToR2,
} from '@/services/storage/r2'
import type { Prisma, User } from '@/lib/generated/prisma/client'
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

  if (cursor.isFeatured) {
    return {
      OR: [
        { isFeatured: false },
        sameFeaturedOlder,
        sameFeaturedSameTimeLowerId,
      ],
    }
  }
  return {
    AND: [
      // 单靠下面的 OR 走不成索引范围，每翻一页都要从头数过前面所有页；这一条给它起点。
      { isFeatured: false, createdAt: { lte: cursor.createdAt } },
      { OR: [sameFeaturedOlder, sameFeaturedSameTimeLowerId] },
    ],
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
  /**
   * 来自 Clerk 的通知，不是本人此刻的登录。通知可能迟到、重发，证明不了这个 id 现在还有人在用：
   * ⛔ 凭它把别的 id 正连着的行改挂过来，等本人登录时再接（`ensureUser`）。
   */
  fromNotice?: boolean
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
 * 注销不可逆，只在正式站受理。本机开发连的是同一个库，登录走的却是 Clerk 开发实例：那里的账号
 * 是按邮箱借来的正式行（上面那条），在那里注销 = 关掉真人的号，一天后连文件一起删。
 */
export function allowsAccountClosing(): boolean {
  return process.env.VERCEL_ENV === 'production'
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

  if (!params.fromNotice && allowsVerifiedEmailRelink()) {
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
    if (params.fromNotice) return existingByEmail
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

  if (data.isPublic === false) invalidateSitemapCache()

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

/** 按用户名找主页的主人；注销的当作没有。标题和正文各问一遍，一次请求只查一次库。 */
const findCreator = cache(async (username: string) =>
  db.user.findUnique({
    where: { username: username.toLowerCase(), isDeleted: false },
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
  }),
)

/** 主页的标题和简介：只读用户这一行，⛔ 为一个标题去数作品、取作品。 */
export async function getCreatorHeading(
  username: string,
): Promise<
  | { username: string; displayName: string | null; bio: string | null }
  | { private: true }
  | null
> {
  const user = await findCreator(username)
  if (!user?.username) return null
  if (!user.isPublic) return { private: true }
  return {
    username: user.username,
    displayName: user.displayName,
    bio: user.bio,
  }
}

/** 主页上一件作品要的列。⛔ 不加 `userId` 和任何 `*StorageKey`：这一页谁都能看。 */
const CREATOR_WORK_SELECT = {
  id: true,
  createdAt: true,
  outputType: true,
  status: true,
  url: true,
  mimeType: true,
  thumbnailUrl: true,
  previewUrl: true,
  width: true,
  height: true,
  duration: true,
  referenceImageUrl: true,
  prompt: true,
  negativePrompt: true,
  model: true,
  provider: true,
  requestCount: true,
  isPublic: true,
  isPromptPublic: true,
  isFeatured: true,
} as const satisfies Prisma.GenerationSelect

interface CreatorCounts {
  publicImageCount: number
  likeCount: number
  followerCount: number
  followingCount: number
}

/** 主页上那四个数，一条查询数完。 */
async function countCreator(userId: string): Promise<CreatorCounts> {
  const [counts] = await db.$queryRaw<CreatorCounts[]>`
    SELECT
      (SELECT COUNT(*)::int FROM "Generation"
        WHERE "userId" = ${userId} AND "isPublic") AS "publicImageCount",
      (SELECT COUNT(*)::int FROM "UserLike" l
         JOIN "Generation" g ON g."id" = l."generationId"
        WHERE g."userId" = ${userId} AND g."isPublic") AS "likeCount",
      (SELECT COUNT(*)::int FROM "UserFollow"
        WHERE "followingId" = ${userId}) AS "followerCount",
      (SELECT COUNT(*)::int FROM "UserFollow"
        WHERE "followerId" = ${userId}) AS "followingCount"
  `
  return counts
}

/**
 * Get a public creator profile by username with paginated public generations.
 * 别人的主页不公开时只回「不公开」，⛔ 不带名字和头像。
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
  | { private: true }
  | null
> {
  const user = await findCreator(username)
  if (!user?.username) return null

  // Allow owner to view their own profile even if not public
  const isOwnProfile = viewerUserId === user.id
  if (!user.isPublic && !isOwnProfile) return { private: true }

  // Keep `page` for first-load compatibility, but use cursor predicates for
  // load-more calls.
  const decodedCursor = decodeCreatorProfileCursor(cursor)
  const baseWhere = { userId: user.id, isPublic: true }
  const cursorWhere = buildCreatorProfileCursorWhere(decodedCursor)
  const offset = decodedCursor ? 0 : (page - 1) * limit

  const [counts, rows, follow] = await Promise.all([
    decodedCursor ? null : countCreator(user.id),
    db.generation.findMany({
      where: cursorWhere ? { AND: [baseWhere, cursorWhere] } : baseWhere,
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      // 页码翻过上限就回空页，⛔ 让人凭一个大页码把前面的行全数一遍。
      take: offset > PAGINATION.MAX_OFFSET ? 0 : limit + 1,
      select: CREATOR_WORK_SELECT,
    }),
    viewerUserId && !isOwnProfile
      ? db.userFollow.findUnique({
          where: {
            followerId_followingId: {
              followerId: viewerUserId,
              followingId: user.id,
            },
          },
          select: { id: true },
        })
      : null,
  ])

  const hasMore = rows.length > limit
  const works = rows.slice(0, limit)
  const lastWork = works.at(-1)
  const workIds = works.map((work) => work.id)
  const [likeCounts, likedIds] = await Promise.all([
    countLikes(workIds),
    viewerUserId ? getUserLikes(viewerUserId, workIds) : new Set<string>(),
  ])
  const creator = {
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  }

  return {
    userId: user.id,
    ...creator,
    bannerUrl: user.bannerUrl,
    bio: user.bio,
    isPublic: user.isPublic,
    createdAt: user.createdAt,
    publicImageCount: counts?.publicImageCount ?? null,
    likeCount: counts?.likeCount ?? null,
    followerCount: counts?.followerCount ?? null,
    followingCount: counts?.followingCount ?? null,
    generations: works.map((work) =>
      redactHiddenPrompt({
        ...work,
        likeCount: likeCounts.get(work.id) ?? 0,
        isLiked: likedIds.has(work.id),
        creator,
      }),
    ),
    total: counts?.publicImageCount ?? null,
    hasMore,
    nextCursor:
      hasMore && lastWork ? encodeCreatorProfileCursor(lastWork) : null,
    viewerRelation: {
      isFollowing: follow !== null,
      isOwnProfile,
    },
  }
}

/**
 * 给 sitemap：公开主页的用户名，按字母一批；`after` 是上一批的最后一个。
 *
 * 只列真的公开过作品的人：没发过东西的主页是空页，也没有理由替他登到搜索引擎里。
 */
export async function listPublicCreatorUsernames(
  limit: number,
  after?: string,
): Promise<string[]> {
  const users = await db.user.findMany({
    where: {
      isPublic: true,
      isDeleted: false,
      username: after ? { gt: after } : { not: null },
      generations: { some: { isPublic: true } },
    },
    select: { username: true },
    orderBy: { username: 'asc' },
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
  if (!allowsAccountClosing()) {
    logger.warn('closeUserAccount: only handled on the production site', {
      clerkId,
    })
    return
  }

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
  invalidateSitemapCache()

  const profileImages = [user.avatarStorageKey, user.bannerStorageKey].filter(
    (key): key is string => key !== null,
  )
  await deleteManyFromR2(profileImages)

  logger.info('User account closed', {
    clerkId,
    userId: user.id,
  })
}
