'use client'

import { useCallback } from 'react'

import { toast } from 'sonner'
import { useTranslations } from 'next-intl'

import { toggleGenerationVisibility } from '@/lib/api-client'
import { useCreatorProfile } from '@/hooks/use-creator-profile'
import { useLike } from '@/hooks/use-like'
import { useFollow } from '@/hooks/use-follow'
import { invalidateMyProfile } from '@/hooks/use-my-profile'
import { PageLoadError } from '@/components/business/PageLoadError'
import { ProfileHeader } from '@/components/business/ProfileHeader'
import { PolaroidGrid } from '@/components/business/PolaroidGrid'
import { Spinner } from '@/components/ui/spinner'
import type { CreatorProfilePageData } from '@/types'

interface CreatorProfileViewProps {
  username: string
  /** 服务端取好的第一页（含「我」与他的关系）。 */
  initialData?: CreatorProfilePageData
}

export function CreatorProfileView({
  username,
  initialData,
}: CreatorProfileViewProps) {
  const tToasts = useTranslations('Toasts')
  const tCommon = useTranslations('Common')

  const {
    profile: data,
    isLoading,
    error,
    hasMore,
    loadMore,
    isLoadingMore,
    refresh,
    patchProfile,
    patchWork,
  } = useCreatorProfile(username, initialData)

  const handleLikeSuccess = useCallback(
    (generationId: string, liked: boolean, likeCount: number) => {
      patchWork(generationId, { isLiked: liked, likeCount })
      patchProfile((prev) => ({
        likeCount:
          prev.likeCount === null
            ? null
            : Math.max(0, prev.likeCount + (liked ? 1 : -1)),
      }))
    },
    [patchProfile, patchWork],
  )

  const { toggle: toggleLike, isPending: isLikePending } =
    useLike(handleLikeSuccess)

  const handleFollowSuccess = useCallback(
    (_userId: string, isFollowing: boolean, followerCount: number) =>
      patchProfile((prev) => ({
        followerCount,
        viewerRelation: { ...prev.viewerRelation, isFollowing },
      })),
    [patchProfile],
  )

  const { toggle: toggleFollow, isPending: isFollowPending } =
    useFollow(handleFollowSuccess)

  const handleFollow = useCallback(() => {
    if (data?.viewerRelation.isOwnProfile) return
    if (data) {
      toggleFollow((data as { userId?: string }).userId ?? '')
    }
  }, [data, toggleFollow])

  const handleLike = useCallback(
    (generationId: string) => {
      const work = data?.generations.find((item) => item.id === generationId)
      if (work && !isLikePending) {
        toggleLike(generationId, !work.isLiked)
      }
    },
    [data, toggleLike, isLikePending],
  )

  const handlePin = useCallback(
    async (generationId: string) => {
      const result = await toggleGenerationVisibility(
        generationId,
        'isFeatured',
      )
      if (!result.success) {
        const msg =
          result.error === 'MAX_FEATURED_EXCEEDED'
            ? tToasts('featuredLimitReached')
            : tToasts('featuredFailed')
        toast.error(msg)
      } else {
        patchWork(generationId, {
          isFeatured: result.data?.isFeatured ?? false,
        })
        toast.success(
          tToasts(
            result.data?.isFeatured ? 'featuredAdded' : 'featuredRemoved',
          ),
        )
      }
    },
    [patchWork, tToasts],
  )

  if (isLoading && !data) {
    return (
      <div className="flex min-h-page flex-col items-center justify-center gap-2">
        <Spinner size="lg" className="text-muted-foreground" />
        <p className="text-2sm text-muted-foreground">{tCommon('loading')}</p>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="flex min-h-page items-center px-4">
        <PageLoadError
          className="w-full"
          title={error}
          onRetry={() => void refresh()}
        />
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="min-h-svh bg-background">
      <ProfileHeader
        profile={data}
        onFollow={handleFollow}
        isFollowPending={isFollowPending}
        onProfileUpdate={() => {
          invalidateMyProfile()
          refresh()
        }}
      />

      {/* Subtle divider */}
      <div className="max-w-content mx-auto px-4 sm:px-6">
        <div className="border-t border-border/40" />
      </div>

      <PolaroidGrid
        generations={data.generations}
        totalImages={data.total ?? data.generations.length}
        hasMore={hasMore}
        isLoadingMore={isLoadingMore}
        onLoadMore={loadMore}
        onLike={handleLike}
        isOwnProfile={data.viewerRelation.isOwnProfile}
        onPin={data.viewerRelation.isOwnProfile ? handlePin : undefined}
        isEmpty={data.generations.length === 0}
      />
    </div>
  )
}
