'use client'

import { useEffect } from 'react'
import { useTranslations } from 'next-intl'

import { PRIVACY_CONSENT_UNKNOWN } from '@/constants/privacy-consent'
import { ROUTES } from '@/constants/routes'
import { usePrivacyConsent } from '@/hooks/use-privacy-consent'
import { Link } from '@/i18n/navigation'
import { enableSessionReplay } from '@/lib/sentry-session-replay'
import { Button } from '@/components/ui/button'

/**
 * 隐私提示：一张小卡，一句话 + 两颗键。挂在 `[locale]/layout.tsx`，全站都有。
 * 手机在顶上（⛔ 底部：那儿是输入条与底栏），电脑在右下角。
 *
 * It renders only while the decision is missing, and it is also the place that
 * turns Sentry Session Replay on: the effect below fires both for a fresh
 * "accept" click and for a returning visitor who accepted earlier, so consent
 * takes effect on the same page load in both cases.
 *
 * No animation on purpose — nothing to gate behind `prefers-reduced-motion`,
 * and a consent prompt should be readable the instant it appears.
 *
 * 登录的门开着时这张卡收起（`auth-door.css` 按 `privacy-consent` 认它），同一句话由门板里的
 * `AuthConsent` 问；录屏那一下仍由这里负责，两处答的是同一个决定。
 */
export function PrivacyConsentBanner() {
  const t = useTranslations('PrivacyConsent')
  const { status, accept, reject } = usePrivacyConsent()

  useEffect(() => {
    if (status === 'accepted') {
      void enableSessionReplay()
    }
  }, [status])

  if (status !== PRIVACY_CONSENT_UNKNOWN) {
    return null
  }

  return (
    <div
      role="region"
      aria-label={t('label')}
      aria-live="polite"
      className="privacy-consent fixed inset-x-3 top-16 z-50 flex flex-col gap-3 rounded-20 bg-card p-4 shadow-pop md:inset-x-auto md:top-auto md:right-4 md:bottom-4 md:w-80"
    >
      <p className="text-2sm text-ink-2 text-pretty">
        {t('body')}{' '}
        <Link
          href={ROUTES.PRIVACY}
          className="text-foreground underline underline-offset-4"
        >
          {t('policyLink')}
        </Link>
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={reject}>
          {t('rejectAction')}
        </Button>
        <Button size="sm" onClick={accept}>
          {t('acceptAction')}
        </Button>
      </div>
    </div>
  )
}
