import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// ─── Mocks ──────────────────────────────────────────────────────

const mockAuth = vi.fn<() => Promise<{ userId: string | null }>>()

vi.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
}))

vi.mock('@/services/user.service', () => ({
  getCreatorProfile: vi.fn(),
  getUserByClerkId: vi.fn(),
}))

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { GET } from '@/app/api/users/[username]/route'
import { getCreatorProfile, getUserByClerkId } from '@/services/user.service'

const mockGetCreatorProfile = vi.mocked(getCreatorProfile)
const mockGetUserByClerkId = vi.mocked(getUserByClerkId)

// ─── Fixtures ───────────────────────────────────────────────────

const PUBLIC_PROFILE = {
  username: 'alice',
  displayName: 'Alice',
  avatarUrl: 'https://r2.example.com/alice.png',
  bannerUrl: null,
  bio: 'Hello!',
  isPublic: true,
  createdAt: new Date(),
  publicImageCount: 10,
  likeCount: 50,
  followerCount: 5,
  followingCount: 3,
  generations: [],
  total: 10,
  hasMore: false,
  nextCursor: null,
  userId: 'db_alice',
  viewerRelation: { isFollowing: false, isOwnProfile: false },
}

const PRIVATE_PROFILE = {
  private: true as const,
  username: 'secret_user',
  displayName: 'Secret',
  avatarUrl: null,
}

// ─── Helpers ────────────────────────────────────────────────────

function createRequest(
  username: string,
  query?: Record<string, string>,
  headers?: Record<string, string>,
) {
  const url = new URL(`http://localhost:3000/api/users/${username}`)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v)
    }
  }
  return new NextRequest(url, { headers })
}

function makeParams(username: string) {
  return { params: Promise.resolve({ username }) }
}

// ─── Tests ──────────────────────────────────────────────────────

describe('GET /api/users/[username]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue({ userId: null })
    mockGetUserByClerkId.mockResolvedValue(null)
  })

  it('returns 200 with public profile', async () => {
    mockGetCreatorProfile.mockResolvedValue(PUBLIC_PROFILE)

    const res = await GET(createRequest('alice'), makeParams('alice'))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.data.username).toBe('alice')
    expect(json.data.publicImageCount).toBe(10)
  })

  it('returns 404 when profile not found', async () => {
    mockGetCreatorProfile.mockResolvedValue(null)

    const res = await GET(createRequest('nobody'), makeParams('nobody'))
    const json = await res.json()

    expect(res.status).toBe(404)
    expect(json.success).toBe(false)
  })

  it('returns 403 for private profile with limited data', async () => {
    mockGetCreatorProfile.mockResolvedValue(PRIVATE_PROFILE)

    const res = await GET(
      createRequest('secret_user'),
      makeParams('secret_user'),
    )
    const json = await res.json()

    expect(res.status).toBe(403)
    expect(json.success).toBe(false)
    expect(json.error).toBe('private')
    expect(json.data.username).toBe('secret_user')
    expect(json.data).not.toHaveProperty('bio')
  })

  it('passes viewer userId when authenticated', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_viewer' })
    mockGetUserByClerkId.mockResolvedValue({ id: 'db_viewer' } as never)
    mockGetCreatorProfile.mockResolvedValue(PUBLIC_PROFILE)

    await GET(createRequest('alice'), makeParams('alice'))

    expect(mockGetCreatorProfile).toHaveBeenCalledWith(
      'alice',
      'db_viewer',
      1,
      expect.any(Number),
      undefined,
    )
  })

  it('passes cursor through for load-more requests', async () => {
    mockGetCreatorProfile.mockResolvedValue(PUBLIC_PROFILE)

    await GET(
      createRequest('alice', { cursor: 'cursor-1', page: '2' }),
      makeParams('alice'),
    )

    expect(mockGetCreatorProfile).toHaveBeenCalledWith(
      'alice',
      null,
      2,
      expect.any(Number),
      'cursor-1',
    )
  })

  it('returns 500 with a fixed text when service throws', async () => {
    mockGetCreatorProfile.mockRejectedValue(new Error('DB error'))

    const res = await GET(createRequest('alice'), makeParams('alice'))

    expect(res.status).toBe(500)
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Failed to load profile',
    })
  })

  it.each([
    ['page', 'abc'],
    ['page', '0'],
    ['limit', '51'],
    ['cursor', 'x'.repeat(257)],
  ])('returns 400 when %s is invalid', async (key, value) => {
    const res = await GET(
      createRequest('alice', { [key]: value }),
      makeParams('alice'),
    )

    expect(res.status).toBe(400)
    expect(mockGetCreatorProfile).not.toHaveBeenCalled()
  })

  it('limits signed-out visitors per IP', async () => {
    mockGetCreatorProfile.mockResolvedValue(PUBLIC_PROFILE)
    const visit = (ip: string) =>
      GET(
        createRequest('alice', undefined, { 'x-real-ip': ip }),
        makeParams('alice'),
      )

    for (let i = 0; i < RATE_LIMIT_CONFIGS.anonymousRead.limit; i++) {
      await visit('203.0.113.20')
    }

    expect((await visit('203.0.113.20')).status).toBe(429)
    expect((await visit('203.0.113.21')).status).toBe(200)
  })
})
