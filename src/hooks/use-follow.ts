'use client'

import { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'

import { toggleFollowAPI } from '@/lib/api-client'
import { useSignInGate } from '@/hooks/use-sign-in-gate'

export interface UseFollowReturn {
  toggle: (targetUserId: string) => Promise<void>
  isPending: boolean
}

/** 关注 / 取消关注。没登录去登录页，其余失败说一句为什么（`useSignInGate`）。 */
export function useFollow(
  onSuccess?: (
    targetUserId: string,
    following: boolean,
    followerCount: number,
  ) => void,
): UseFollowReturn {
  const t = useTranslations('CreatorProfile')
  const { ensureSignedIn, reportFailure } = useSignInGate()
  const [isPending, setIsPending] = useState(false)

  const toggle = useCallback(
    async (targetUserId: string) => {
      if (isPending || !ensureSignedIn()) return
      setIsPending(true)
      try {
        const response = await toggleFollowAPI(targetUserId)
        if (response.success && response.data) {
          onSuccess?.(
            targetUserId,
            response.data.following,
            response.data.followerCount,
          )
        } else {
          reportFailure(response, t('followFailed'))
        }
      } finally {
        setIsPending(false)
      }
    },
    [ensureSignedIn, isPending, onSuccess, reportFailure, t],
  )

  return { toggle, isPending }
}
