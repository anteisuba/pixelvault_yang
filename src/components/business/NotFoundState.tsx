'use client'

import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'

import { Compass } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ROUTES } from '@/constants/routes'
import { useHasHydrated } from '@/hooks/use-has-hydrated'
import { Link } from '@/i18n/navigation'

/**
 * 404 的唯一长相（ui-spec §9「空状态」）：和空态同一张白卡，⛔ 红点（404 不是出错）。
 * 登录了回工作台，没登录回首页。
 */
export function NotFoundState() {
  const t = useTranslations('NotFound')
  const { isSignedIn } = useAuth()
  const signedOut = useHasHydrated() && isSignedIn === false

  return (
    <div className="flex min-h-page items-center justify-center px-4 py-16">
      <EmptyState
        icon={<Compass />}
        title={t('title')}
        description={t('description')}
        action={
          <Button asChild className="rounded-full">
            <Link href={signedOut ? ROUTES.HOME : ROUTES.STUDIO}>
              {signedOut ? t('backHome') : t('backToStudio')}
            </Link>
          </Button>
        }
      />
    </div>
  )
}
