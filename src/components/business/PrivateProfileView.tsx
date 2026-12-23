'use client'

import { useTranslations } from 'next-intl'

import { Lock } from '@/components/icons'

/** 主人把主页收起来了：只说「不公开」，⛔ 不露名字和头像。 */
export function PrivateProfileView() {
  const t = useTranslations('CreatorProfile')

  return (
    <div className="min-h-svh bg-background">
      <div className="max-w-content mx-auto flex flex-col items-center gap-3 px-4 py-24 text-center sm:px-6">
        <div className="flex size-14 items-center justify-center rounded-full bg-muted/60">
          <Lock className="size-6 text-muted-foreground" />
        </div>
        <h1 className="font-heading text-xl font-semibold text-foreground">
          {t('privateProfile')}
        </h1>
        <p className="max-w-xs text-2sm text-muted-foreground">
          {t('privateProfileHint')}
        </p>
      </div>
    </div>
  )
}
