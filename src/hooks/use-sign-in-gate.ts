'use client'

import { useCallback } from 'react'
import { useAuth } from '@clerk/nextjs'
import { toast } from 'sonner'

import { ROUTES } from '@/constants/routes'
import { TRANSPORT_ERROR_CODES } from '@/constants/transport-errors'
import { useErrorText } from '@/hooks/use-error-text'
import { useRouter } from '@/i18n/navigation'

interface FailedResult {
  error?: string
  errorCode?: string
  i18nKey?: string
}

/**
 * 登录了才做得成的一下（收藏、关注）：没登录就去登录页，登完回到这一页；
 * 其余没做成的说一句为什么。
 */
export function useSignInGate() {
  const { isSignedIn } = useAuth()
  const router = useRouter()
  const errText = useErrorText()

  const goToSignIn = useCallback(() => {
    const params = new URLSearchParams({ redirect_url: window.location.href })
    router.push(`${ROUTES.SIGN_IN}?${params.toString()}`)
  }, [router])

  /** 没登录 → 去登录页并返回 `false`。登录状态还没读出来时先放行，由服务端判。 */
  const ensureSignedIn = useCallback(() => {
    if (isSignedIn !== false) return true
    goToSignIn()
    return false
  }, [goToSignIn, isSignedIn])

  /** 失败结果：登录过期 → 去登录页；其余底部黑条一句原因（没有就用 `fallback`）。 */
  const reportFailure = useCallback(
    (result: FailedResult, fallback: string) => {
      if (
        result.errorCode === 'UNAUTHORIZED' ||
        result.errorCode === TRANSPORT_ERROR_CODES.SESSION_EXPIRED
      ) {
        goToSignIn()
        return
      }
      toast.error(errText.api(result, fallback))
    },
    [errText, goToSignIn],
  )

  return { ensureSignedIn, reportFailure }
}
