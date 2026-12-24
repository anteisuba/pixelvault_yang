'use client'

import { useTranslations } from 'next-intl'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'

import { DURATION, EASE_STANDARD } from '@/constants/motion'
import { PRIVACY_CONSENT_UNKNOWN } from '@/constants/privacy-consent'
import { ROUTES } from '@/constants/routes'
import { usePrivacyConsent } from '@/hooks/use-privacy-consent'
import { Link } from '@/i18n/navigation'
import { Button } from '@/components/ui/button'

/**
 * 登录门板里的隐私提示：跟在登录内容后面的一小段，⛔ 钉在屏幕边上（会压住标题或表单）。
 * 门开着时全站那张 `PrivacyConsentBanner` 收起（`auth-door.css`），两处共用同一个决定。
 */
export function AuthConsent() {
  const t = useTranslations('PrivacyConsent')
  const { status, accept, reject } = usePrivacyConsent()
  const calm = useReducedMotion()

  return (
    <AnimatePresence initial={false}>
      {status === PRIVACY_CONSENT_UNKNOWN ? (
        <motion.section
          className="auth-ask"
          aria-label={t('label')}
          exit={{ height: 0, opacity: 0 }}
          transition={{
            duration: calm ? 0 : DURATION.slow,
            ease: EASE_STANDARD,
          }}
        >
          <div>
            <p>
              {t('body')}{' '}
              <Link href={ROUTES.PRIVACY} target="_blank" rel="noreferrer">
                {t('policyLink')}
              </Link>
            </p>
            <span>
              <Button variant="secondary" size="sm" onClick={reject}>
                {t('rejectAction')}
              </Button>
              <Button variant="secondary" size="sm" onClick={accept}>
                {t('acceptAction')}
              </Button>
            </span>
          </div>
        </motion.section>
      ) : null}
    </AnimatePresence>
  )
}
