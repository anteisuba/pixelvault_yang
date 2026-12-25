'use client'

import { useQuery } from '@tanstack/react-query'

import { QUERY_KEYS } from '@/constants/query'
import { STUDIO_ASSISTANT_RECENT_ASSETS } from '@/constants/studio'
import { fetchGalleryImages } from '@/lib/api-client'
import { queryClient } from '@/lib/query-client'
import type { GenerationRecord } from '@/types'

/**
 * 你最近的图（新的在前）—— 每个台「＋」顶上那一排与挑图弹层共用一份。用它的地方开着才挂：
 * 先给缓存里的、同时再取一次，刚出的那张这次打开就在。
 */
export function useRecentImages(): {
  /** null = 头一次还没取到。 */
  images: readonly GenerationRecord[] | null
  failed: boolean
} {
  const { data, isError } = useQuery(
    {
      queryKey: QUERY_KEYS.recentImages,
      queryFn: async () => {
        const result = await fetchGalleryImages(
          1,
          STUDIO_ASSISTANT_RECENT_ASSETS,
          { mine: true, type: ['image'], sort: 'newest' },
        )
        if (!result.success) throw new Error(result.error)
        return (result.data?.generations ?? []).filter((item) => item.url)
      },
      refetchOnMount: 'always',
    },
    queryClient,
  )
  return { images: data ?? null, failed: isError && data === undefined }
}
