'use client'

import { useState, useCallback, useEffect } from 'react'
import { useTranslations } from 'next-intl'

import type { CreatorProfilePageData } from '@/types'
import { getCreatorProfileAPI } from '@/lib/api-client'
import { deferEffectTask } from '@/lib/defer-effect-task'
import { useErrorText } from '@/hooks/use-error-text'

export interface UseCreatorProfileReturn {
  profile: CreatorProfilePageData | null
  isLoading: boolean
  error: string | null
  hasMore: boolean
  loadMore: () => Promise<void>
  isLoadingMore: boolean
  refresh: () => Promise<void>
}

export function useCreatorProfile(username: string): UseCreatorProfileReturn {
  const t = useTranslations('CreatorProfile')
  const errText = useErrorText()
  const [profile, setProfile] = useState<CreatorProfilePageData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)

  const fetchProfile = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    const response = await getCreatorProfileAPI(username, 1)
    if (response.success && response.data) {
      setProfile(response.data)
      setPage(1)
      setNextCursor(response.data.nextCursor)
    } else {
      setNextCursor(null)
      setError(errText.api(response, t('loadFailed')))
    }
    setIsLoading(false)
  }, [errText, username, t])

  const loadMore = useCallback(async () => {
    if (!profile || !profile.hasMore || !nextCursor || isLoadingMore) return
    setIsLoadingMore(true)
    const nextPage = page + 1
    const response = await getCreatorProfileAPI(
      username,
      nextPage,
      undefined,
      nextCursor,
    )
    if (response.success && response.data) {
      const next = response.data
      // 往下翻只接作品；资料和那几个数沿用第一页的（翻页的响应里不数）。
      setProfile(
        (prev) =>
          prev && {
            ...prev,
            generations: [...prev.generations, ...next.generations],
            hasMore: next.hasMore,
            nextCursor: next.nextCursor,
          },
      )
      setPage(nextPage)
      setNextCursor(next.nextCursor)
    }
    setIsLoadingMore(false)
  }, [profile, nextCursor, page, username, isLoadingMore])

  useEffect(() => {
    return deferEffectTask(() => {
      void fetchProfile()
    })
  }, [fetchProfile])

  return {
    profile,
    isLoading,
    error,
    hasMore: profile?.hasMore ?? false,
    loadMore,
    isLoadingMore,
    refresh: fetchProfile,
  }
}
