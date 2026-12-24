import '@/app/auth.css'
import '@/app/auth-door.css'
import '@/app/her.css'

import type { Metadata } from 'next'
import { SignUp } from '@clerk/nextjs'
import { getTranslations } from 'next-intl/server'

import { ROUTES } from '@/constants/routes'
import { AuthCard } from '@/components/business/auth/AuthCard'
import { AuthConsent } from '@/components/business/auth/AuthConsent'
import { AuthDoor } from '@/components/business/auth/AuthDoor'
import { getPathname, Link } from '@/i18n/navigation'
import type { AppLocale } from '@/i18n/routing'
import { clerkAuthAppearance } from '@/lib/clerk-appearance'

interface SignUpPageProps {
  params: Promise<{ locale: AppLocale; 'sign-up'?: string[] }>
}

export async function generateMetadata({
  params,
}: SignUpPageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('signUp.title'),
    description: t('signUp.description'),
    robots: 'noindex, nofollow',
  }
}

/**
 * 站内没有链接指过来，留着是因为 Clerk 要一个 `signUpUrl`、邮件链接也指这里。
 * 登录注册是同一扇门，所以和 `/sign-in` 一样画 `AuthDoor`；子路由（后台要求补填的
 * `continue`、`verify-email-address`、`sso-callback`）仍归 Clerk 预制的 `<SignUp>`。
 */
export default async function SignUpPage({ params }: SignUpPageProps) {
  const { locale, 'sign-up': subPath } = await params
  if (!subPath?.length) return <AuthDoor />

  const t = await getTranslations({ locale, namespace: 'Auth' })
  const tCommon = await getTranslations({ locale, namespace: 'Common' })
  const signInPath = getPathname({ locale, href: ROUTES.SIGN_IN })
  const signUpPath = getPathname({ locale, href: ROUTES.SIGN_UP })
  const studioPath = getPathname({ locale, href: ROUTES.STUDIO_IMAGE })

  return (
    <main className="auth-surface auth-page">
      <AuthCard
        title={
          <h1 className="auth-title">
            {t('title', { brand: tCommon('brand') })}
          </h1>
        }
        description={<p className="auth-subtitle">{t('subtitle')}</p>}
      >
        <SignUp
          path={signUpPath}
          routing="path"
          signInUrl={signInPath}
          fallbackRedirectUrl={studioPath}
          signInFallbackRedirectUrl={studioPath}
          appearance={clerkAuthAppearance}
        />
      </AuthCard>
      <AuthConsent />

      <Link href={ROUTES.HOME} className="auth-page-back">
        {t('backHome')}
      </Link>
    </main>
  )
}
