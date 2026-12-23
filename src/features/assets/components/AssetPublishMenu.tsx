'use client'

import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Check } from '@/components/icons'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuLabel,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import type {
  AssetDetailActions,
  AssetPublishScope,
} from '@/features/assets/hooks/use-asset-detail-actions'

const PUBLIC_SCOPES = [
  { scope: 'asset', label: 'detailPublishScopeAsset' },
  { scope: 'assetAndPrompt', label: 'detailPublishScopeAssetAndPrompt' },
] as const satisfies readonly { scope: AssetPublishScope; label: string }[]

const PRIVATE_SCOPE = {
  scope: 'private',
  label: 'detailPublishScopePrivate',
} as const satisfies { scope: AssetPublishScope; label: string }

/**
 * 「发布」键点开的公开范围（就地查看器与 `/assets/<id>` 整页共用）：三个名字，当前那个打勾，
 * ⛔ 每项再配一句说明。私密的作品点「复制链接」也开它：顶上写「公开后才能分享」、只列公开的
 * 两项；选完黑条上带「复制链接」。
 */
export function AssetPublishMenu({
  actions,
  children,
}: {
  actions: AssetDetailActions
  /** 「发布」那颗键。 */
  children: ReactNode
}) {
  const t = useTranslations('AssetsPage')
  const { publishMenu, openPublishMenu, closePublishMenu } = actions
  const sharing = publishMenu.reason === 'share'
  const scopes = sharing ? PUBLIC_SCOPES : [...PUBLIC_SCOPES, PRIVATE_SCOPE]

  return (
    <ResponsiveMenu
      open={publishMenu.open}
      onOpenChange={(open) => (open ? openPublishMenu() : closePublishMenu())}
    >
      <ResponsiveMenuTrigger asChild>{children}</ResponsiveMenuTrigger>
      <ResponsiveMenuContent label={t('detailPublishScope')} align="start">
        {sharing ? (
          <ResponsiveMenuLabel>
            {t('detailShareNeedsPublic')}
          </ResponsiveMenuLabel>
        ) : null}
        {scopes.map(({ scope, label }) => {
          const current = scope === actions.currentPublishScope
          return (
            <ResponsiveMenuItem
              key={scope}
              role="menuitemradio"
              aria-checked={current}
              onSelect={() => void actions.applyPublishScope(scope)}
            >
              {t(label)}
              {current ? <Check className="ml-auto" aria-hidden /> : null}
            </ResponsiveMenuItem>
          )
        })}
      </ResponsiveMenuContent>
    </ResponsiveMenu>
  )
}
