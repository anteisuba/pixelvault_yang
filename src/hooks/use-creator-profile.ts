'use client'

import { useState, useCallback, useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import type { CreatorProfilePageData } from '@/types'
import { getCreatorProfileAPI } from '@/lib/api-client'
import { deferEffectTask } from '@/lib/defer-effect-task'
import { useErrorText } from '@/hooks/use-error-text'

type ProfileWork = CreatorProfilePageData['generations'][number]

export interface UseCreatorProfileReturn {
  profile: CreatorProfilePageData | null
  isLoading: boolean
  error: string | null
  hasMore: boolean
  loadMore: () => Promise<void>
  isLoadingMore: boolean
  /** 重新取头部（资料、数字、关注）。已经翻出来的作品原样留着，⛔ 缩回第一页。 */
  refresh: () => Promise<void>
  /** 只改头部几格（关注之后的人数……）。 */
  patchProfile: (
    patch: (profile: CreatorProfilePageData) => Partial<CreatorProfilePageData>,
  ) => void
  /** 只改这一件（收藏、置顶），列表与正在看的大图都不动。 */
  patchWork: (id: string, patch: Partial<ProfileWork>) => void
}

/** 创作者主页的数据。服务端已经给了第一页（`initialData`）就从它接着走，⛔ 再取一遍。 */
export function useCreatorProfile(
  username: string,
  initialData?: CreatorProfilePageData,
): UseCreatorProfileReturn {
  const t = useTranslations('CreatorProfile')
  const errText = useErrorText()
  const [profile, setProfile] = useState<CreatorProfilePageData | null>(
    initialData ?? null,
  )
  const [isLoading, setIsLoading] = useState(!initialData)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [isLoadingMore, setIsLoadingMore] = useState(false)

  const refresh = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    const response = await getCreatorProfileAPI(username, 1)
    if (response.success && response.data) {
      const fresh = response.data
      setProfile((prev) =>
        prev
          ? {
              ...fresh,
              generations: prev.generations,
              hasMore: prev.hasMore,
              nextCursor: prev.nextCursor,
            }
          : fresh,
      )
    } else {
      setError(errText.api(response, t('loadFailed')))
    }
    setIsLoading(false)
  }, [errText, username, t])

  const loadMore = useCallback(async () => {
    if (!profile?.hasMore || !profile.nextCursor || isLoadingMore) return
    setIsLoadingMore(true)
    const nextPage = page + 1
    const response = await getCreatorProfileAPI(
      username,
      nextPage,
      undefined,
      profile.nextCursor,
    )
    if (response.success && response.data) {
      const next = response.data
      // 往下翻只接作品；资料和那几个数沿用第一页的（翻页的响应里不数）。
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              generations: [...prev.generations, ...next.generations],
              hasMore: next.hasMore,
              nextCursor: next.nextCursor,
            }
          : next,
      )
      setPage(nextPage)
    } else {
      // 「加载更多」那颗键还在，再点一次就是重试。
      toast.error(errText.api(response, t('loadFailed')))
    }
    setIsLoadingMore(false)
  }, [errText, isLoadingMore, page, profile, t, username])

  useEffect(() => {
    if (initialData) return
    return deferEffectTask(() => {
      void refresh()
    })
  }, [initialData, refresh])

  const patchProfile = useCallback<UseCreatorProfileReturn['patchProfile']>(
    (patch) =>
      setProfile((prev) => (prev ? { ...prev, ...patch(prev) } : prev)),
    [],
  )

  const patchWork = useCallback<UseCreatorProfileReturn['patchWork']>(
    (id, patch) =>
      patchProfile((prev) => ({
        generations: prev.generations.map((work) =>
          work.id === id ? { ...work, ...patch } : work,
        ),
      })),
    [patchProfile],
  )

  return {
    profile,
    isLoading,
    error,
    hasMore: profile?.hasMore ?? false,
    loadMore,
    isLoadingMore,
    refresh,
    patchProfile,
    patchWork,
  }
}
