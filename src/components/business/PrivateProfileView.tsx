'use client'

import { useTranslations } from 'next-intl'

import { ROUTES } from '@/constants/routes'
import { Lock } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Link } from '@/i18n/navigation'

/** 主人把主页收起来了：只说「不公开」，⛔ 不露名字和头像。 */
export function PrivateProfileView() {
  const t = useTranslations('CreatorProfile')
  const tGallery = useTranslations('ImageDetail')

  return (
    <div className="mx-auto flex min-h-page max-w-content flex-col items-center bg-background px-4 pt-12 pb-20">
      <EmptyState
        icon={<Lock />}
        title={t('privateProfile')}
        description={t('privateProfileHint')}
        action={
          <Button asChild size="sm">
            <Link href={ROUTES.GALLERY}>{tGallery('backToGallery')}</Link>
          </Button>
        }
      />
    </div>
  )
}
