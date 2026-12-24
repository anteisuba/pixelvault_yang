import '@/app/auth.css'
import '@/app/auth-door.css'
import '@/app/her.css'

import type { Metadata } from 'next'
import { SignIn } from '@clerk/nextjs'
import { getTranslations } from 'next-intl/server'

import { ROUTES } from '@/constants/routes'
import { AuthCard } from '@/components/business/auth/AuthCard'
import { AuthConsent } from '@/components/business/auth/AuthConsent'
import { AuthDoor } from '@/components/business/auth/AuthDoor'
import { getPathname, Link } from '@/i18n/navigation'
import type { AppLocale } from '@/i18n/routing'
import { clerkAuthAppearance } from '@/lib/clerk-appearance'

interface SignInPageProps {
  params: Promise<{ locale: AppLocale; 'sign-in'?: string[] }>
}

export async function generateMetadata({
  params,
}: SignInPageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('signIn.title'),
    description: t('signIn.description'),
    robots: 'noindex, nofollow',
  }
}

/**
 * 登录那扇门自己成一页：中间件拦下来的、邮件和 Clerk 送来的人落在这里，看到的和首页
 * 点「登录」关上的是同一扇门（`AuthDoor`）。
 *
 * 子路由（三家社交跳回来的 `sso-callback`、`factor-two`、邮件链接）仍归 Clerk 预制的
 * `<SignIn>`：它接得住进行中的那次尝试（docs/references/pages/auth.md「为什么自建」）。
 */
export default async function SignInPage({ params }: SignInPageProps) {
  const { locale, 'sign-in': subPath } = await params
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
        <SignIn
          path={signInPath}
          routing="path"
          withSignUp
          signUpUrl={signUpPath}
          fallbackRedirectUrl={studioPath}
          signUpFallbackRedirectUrl={studioPath}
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
