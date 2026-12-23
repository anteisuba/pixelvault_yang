import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CreatorProfileView } from '@/components/business/CreatorProfileView'
import { message, renderWithApp } from '@/test/app-harness'

const api = vi.hoisted(() => ({
  getCreatorProfileAPI: vi.fn(),
  setLikeAPI: vi.fn(),
  toggleFollowAPI: vi.fn(),
  toggleGenerationVisibility: vi.fn(),
  uploadBannerAPI: vi.fn(),
}))

vi.mock('@/lib/api-client', () => api)
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
  useClerk: () => ({ signOut: vi.fn() }),
}))

const T = (key: string) => message(key, 'en')

type Profile = NonNullable<
  ComponentProps<typeof CreatorProfileView>['initialData']
>

const work = (id: string) => ({
  id,
  url: `https://cdn.test.com/${id}.png`,
  mimeType: 'image/png',
  outputType: 'IMAGE',
  prompt: id,
  model: 'm',
  createdAt: new Date('2026-09-28'),
  width: 100,
  height: 100,
  likeCount: 0,
  isLiked: false,
  isFeatured: false,
  isPromptPublic: false,
})

const PROFILE = {
  userId: 'user_1',
  username: 'alice',
  displayName: 'Alice',
  avatarUrl: null,
  bannerUrl: null,
  bio: null,
  isPublic: true,
  createdAt: new Date('2026-01-01'),
  publicImageCount: 2,
  likeCount: 3,
  followerCount: 4,
  followingCount: 0,
  generations: [work('g1')],
  total: 2,
  hasMore: true,
  nextCursor: 'c1',
  viewerRelation: { isFollowing: false, isOwnProfile: false },
} as unknown as Profile

const cards = () => document.querySelectorAll('[data-gallery-tile-id]')

describe('CreatorProfileView', () => {
  beforeEach(() => vi.clearAllMocks())

  it('翻出更多之后关注、收藏，列表都不缩回第一页', async () => {
    api.getCreatorProfileAPI.mockResolvedValue({
      success: true,
      data: {
        ...PROFILE,
        generations: [work('g2')],
        hasMore: false,
        nextCursor: null,
      },
    })
    api.toggleFollowAPI.mockResolvedValue({
      success: true,
      data: { following: true, followerCount: 5 },
    })
    api.setLikeAPI.mockResolvedValue({
      success: true,
      data: { liked: true, likeCount: 1 },
    })
    renderWithApp(
      <CreatorProfileView username="alice" initialData={PROFILE} />,
      {
        locale: 'en',
      },
    )
    // 服务端已经给了第一页，进来不再取。
    expect(api.getCreatorProfileAPI).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: T('CreatorProfile.loadMore') }),
    )
    await waitFor(() => expect(cards()).toHaveLength(2))

    fireEvent.click(
      screen.getByRole('button', { name: T('CreatorProfile.follow') }),
    )
    expect(
      await screen.findByRole('button', {
        name: T('CreatorProfile.following'),
      }),
    ).toBeInTheDocument()

    fireEvent.click(cards()[0])
    fireEvent.click(
      await screen.findByRole('button', { name: T('GalleryCard.like') }),
    )
    expect(
      await screen.findByRole('button', { name: T('GalleryCard.unlike') }),
    ).toBeInTheDocument()

    expect(cards()).toHaveLength(2)
    expect(api.getCreatorProfileAPI).toHaveBeenCalledTimes(1)
  })

  it('没加载出来给一颗重试', async () => {
    api.getCreatorProfileAPI.mockResolvedValueOnce({ success: false })
    renderWithApp(<CreatorProfileView username="alice" />, { locale: 'en' })
    const retry = await screen.findByRole('button', {
      name: T('Feedback.retry'),
    })
    api.getCreatorProfileAPI.mockResolvedValueOnce({
      success: true,
      data: PROFILE,
    })
    fireEvent.click(retry)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
  })
})
