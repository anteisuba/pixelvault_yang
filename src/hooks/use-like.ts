'use client'

import { useCallback, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { setLikeAPI } from '@/lib/api-client'
import { useSignInGate } from '@/hooks/use-sign-in-gate'

export interface UseLikeReturn {
  /** 说清要不要（`liked`），⛔ 让服务端自己反着来。落库了返回 `true`。 */
  toggle: (generationId: string, liked: boolean) => Promise<boolean>
  isPending: boolean
}

/**
 * 收藏 / 取消收藏一件。界面上的状态归调用方，落库后经 `onSuccess` 交回；
 * 没登录去登录页，其余失败说一句为什么（`useSignInGate`）。
 */
export function useLike(
  onSuccess?: (generationId: string, liked: boolean, likeCount: number) => void,
): UseLikeReturn {
  const t = useTranslations('GalleryCard')
  const { ensureSignedIn, reportFailure } = useSignInGate()
  const [isPending, setIsPending] = useState(false)
  const pendingIdsRef = useRef(new Set<string>())

  const toggle = useCallback(
    async (generationId: string, liked: boolean) => {
      if (pendingIdsRef.current.has(generationId)) return false
      if (!ensureSignedIn()) return false
      pendingIdsRef.current.add(generationId)
      setIsPending(true)
      try {
        const response = await setLikeAPI(generationId, liked)
        if (response.success && response.data) {
          onSuccess?.(
            generationId,
            response.data.liked,
            response.data.likeCount,
          )
          return true
        }
        reportFailure(response, t('likeFailed'))
        return false
      } finally {
        pendingIdsRef.current.delete(generationId)
        setIsPending(pendingIdsRef.current.size > 0)
      }
    },
    [ensureSignedIn, onSuccess, reportFailure, t],
  )

  return { toggle, isPending }
}
