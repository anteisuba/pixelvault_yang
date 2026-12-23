'use client'

import * as Sentry from '@sentry/nextjs'
import { useAuth } from '@clerk/nextjs'
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'

import { AlertTriangle, RotateCcw } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Spinner } from '@/components/ui/spinner'
import { ROUTES } from '@/constants/routes'
import { useErrorRecoveryReveal } from '@/hooks/use-error-recovery-reveal'

interface RouteErrorStateProps {
  error: Error & { digest?: string }
  /** Next 16 error.js 的 `retry`：重新取数并重画这一段。 */
  retry: () => void
}

/**
 * 一块代码没下载下来（断网、刚换了新版本）。运行时会记住这次失败，重画多少遍结果都一样，
 * 只有整页重开才会重新去拿。
 */
const CODE_DOWNLOAD_ERROR_NAME = 'ChunkLoadError'

/**
 * 路由段出错（`error.tsx`）的唯一长相（ui-spec §9「空状态」）：与空态同一张白卡，
 * ⛔ 整块不变红，只在图标角放一颗红点。第二颗键：登录了回工作台，没登录回首页。
 *
 * 「重试」：键里转圈、字换成「重试中」（owner 2026-10-08 加载中），重试成功出错块被换下，内容由糊变清地
 * 回来（`useErrorRecoveryReveal`）；又失败了，转圈停下。
 */
export function RouteErrorState({ error, retry }: RouteErrorStateProps) {
  const t = useTranslations('ErrorBoundary')
  const { isSignedIn } = useAuth()
  const signedOut = isSignedIn === false
  const { ref, markRetrying, clearRetrying } =
    useErrorRecoveryReveal<HTMLDivElement>()
  const [retrying, setRetrying] = useState(false)
  // 换了一个错误 = 这次重试没救回来：转圈停下（「存上一次的值」写法）。
  const [seenError, setSeenError] = useState(error)
  if (seenError !== error) {
    setSeenError(error)
    setRetrying(false)
  }

  useEffect(() => {
    Sentry.captureException(error)
    clearRetrying()
  }, [error, clearRetrying])

  return (
    <div
      ref={ref}
      className="flex min-h-full flex-1 items-center justify-center px-4 py-16 lg:px-6"
    >
      <EmptyState
        tone="error"
        icon={<AlertTriangle />}
        title={t('title')}
        description={t('description')}
        action={
          <Button
            className="rounded-full"
            aria-busy={retrying || undefined}
            onClick={() => {
              // ⛔ 不 disabled：键变灰读成「不能点」，这里只是正在做。
              if (retrying) return
              setRetrying(true)
              markRetrying()
              if (error.name === CODE_DOWNLOAD_ERROR_NAME) {
                window.location.reload()
                return
              }
              retry()
            }}
          >
            {retrying ? (
              <Spinner size="md" />
            ) : (
              <RotateCcw className="size-4" aria-hidden />
            )}
            {retrying ? t('retrying') : t('retry')}
          </Button>
        }
        secondaryAction={
          // ⛔ `Link`：整页重开才走得出坏掉的客户端状态。
          <Button asChild variant="secondary" className="rounded-full">
            <a href={signedOut ? ROUTES.HOME : ROUTES.STUDIO}>
              {signedOut ? t('home') : t('studio')}
            </a>
          </Button>
        }
      />
    </div>
  )
}
